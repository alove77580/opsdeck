// 作者：Lethe；创建日期：2026-12-30。
// 发布前体检器核心引擎：纯离线静态分析 SQL、Docker Compose、Dockerfile 与 ENV/YAML/Properties，
// 所有证据片段自动脱敏，确保报告与剪贴板输出不泄露明文凭据。
import { parseDocument } from 'yaml'

export type PreflightKind = 'auto' | 'sql' | 'compose' | 'dockerfile' | 'env'
export type DetectedKind = Exclude<PreflightKind, 'auto'>
export type Severity = 'critical' | 'warn' | 'info'

export interface PreflightFinding {
  id: string
  ruleId: string
  severity: Severity
  title: string
  detail: string
  advice: string
  line: number
  evidence: string
  ignored: boolean
}

export interface PreflightSummary {
  total: number
  active: number
  ignored: number
  critical: number
  warn: number
  info: number
  score: number
  verdict: 'block' | 'caution' | 'pass'
  verdictLabel: string
}

export interface PreflightResult {
  detectedKind: DetectedKind
  kindLabel: string
  lineCount: number
  findings: PreflightFinding[]
  summary: PreflightSummary
}

export interface PreflightTemplate {
  name: string
  kind: PreflightKind
  content: string
  ignoredIds: string[]
  updatedAt: string
}

const MAX_INPUT_LEN = 2 * 1024 * 1024
const STORAGE_KEY = 'templates'
const FALLBACK_KEY = 'opsdeck-release-preflight-templates'

const KIND_LABELS: Record<DetectedKind, string> = {
  sql: 'SQL 变更脚本',
  compose: 'Docker Compose',
  dockerfile: 'Dockerfile',
  env: 'ENV / 配置清单',
}

const SECRET_KEY_RE = /(?:password|passwd|pwd|secret|token|api[-_]?key|access[-_]?key|private[-_]?key|client[-_]?secret|webhook[-_]?secret|jwt[-_]?secret|auth[-_]?token|mysql_root_password|postgres_password|redis_password)/i
const SENSITIVE_PORT_RE = /^(?:3306|5432|6379|27017|9200|9300|5672|15672|2375|2376|5236|1433|1521|11211|8848|9000|9001)$/
const PLACEHOLDER_RE = /^(?:\$\{[^}]+\}|\$[A-Za-z_][A-Za-z0-9_]*|<[^>]+>|change[-_]?me|your[-_a-z0-9]*|replace[-_a-z0-9]*|example|placeholder|xxx+|\*{3,}|redacted|todo|tbd|null|none|empty)$/i
const WEAK_SECRET_RE = /^(?:123456|12345678|123456789|admin|root|password|passwd|qwerty|abc123|test|dev|demo|111111|000000|admin123|root123)$/i
const TOKEN_VALUE_PATTERNS: { label: string; re: RegExp }[] = [
  { label: '私钥内容', re: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY-----/ },
  { label: 'OpenAI / 兼容 API Key', re: /\bsk-[A-Za-z0-9_-]{20,}\b/ },
  { label: 'GitHub Token', re: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b|\bgithub_pat_[A-Za-z0-9_]{20,}\b/ },
  { label: 'AWS Access Key', re: /\bAKIA[0-9A-Z]{16}\b/ },
  { label: '阿里云 AccessKey', re: /\bLTAI[A-Za-z0-9]{12,24}\b/ },
  { label: 'Slack Token', re: /\bxox[baprs]-[A-Za-z0-9-]{16,}\b/ },
]

export const DEMO_SAMPLES: Record<DetectedKind, { label: string; content: string }> = {
  sql: {
    label: 'SQL 示例',
    content: `-- 订单库上线变更示例
DROP TABLE temp_orders_bak;
DELETE FROM order_items WHERE 1=1;
UPDATE orders SET status = 'archived';
ALTER TABLE orders DROP COLUMN legacy_flag;
CREATE TABLE audit_events (
  event_type varchar(64) NOT NULL,
  payload text
);
INSERT INTO audit_events VALUES ('init', 'ok');
SELECT * FROM orders WHERE id = 1001;
`,
  },
  compose: {
    label: 'Compose 示例',
    content: `services:
  api:
    image: myrepo/order-api:latest
    privileged: true
    ports:
      - "8080:8080"
    environment:
      SPRING_DATASOURCE_PASSWORD: "ProdPassword_2026!"
      APP_TOKEN: "\${APP_TOKEN}"
      DEBUG: "true"
    volumes:
      - /var/run/docker.sock:/var/run/docker.sock
  redis:
    image: redis:7.2-alpine
    ports:
      - "6379:6379"
    restart: unless-stopped
`,
  },
  dockerfile: {
    label: 'Dockerfile 示例',
    content: `FROM node:latest
WORKDIR /app
ENV API_SECRET=super_hardcoded_secret_8899
ADD https://example.com/tool.tar.gz /tmp/tool.tar.gz
COPY package.json ./
RUN npm install
RUN curl -fsSL https://example.com/install.sh | bash
RUN apt-get update && apt-get install -y ca-certificates curl
CMD ["node", "server.js"]
`,
  },
  env: {
    label: 'ENV 示例',
    content: `# 生产环境配置文件示例
APP_ENV=production
NODE_ENV=development
DEBUG=true
CORS_ORIGIN=*
SSL_VERIFY=false
DB_PASSWORD=123456
REDIS_PASSWORD=\${REDIS_PASSWORD}
OPENAI_API_KEY=sk-1234567890abcdefghijklmnop
WEBHOOK_URL=http://hooks.example-service.com/notify
APP_HOST=127.0.0.1
DB_PASSWORD=another_override
`,
  },
}

export function maskSecretValue(raw: string): string {
  const s = String(raw || '').trim()
  if (!s) return ''
  if (PLACEHOLDER_RE.test(s)) return s
  if (s.length <= 4) return '****'
  return `${s.slice(0, 2)}****${s.slice(-2)}`
}

export function redactText(input: string): string {
  let out = String(input || '').replace(/[\r\n]+/g, ' ').trim()
  out = out.replace(/-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY-----/g, '[私钥头已脱敏]')
  for (const rule of TOKEN_VALUE_PATTERNS.slice(1)) {
    out = out.replace(new RegExp(rule.re.source, 'g'), match => maskSecretValue(match))
  }
  out = out.replace(
    /((?:password|passwd|pwd|secret|token|api[-_]?key|access[-_]?key|private[-_]?key|client[-_]?secret|auth[-_]?token)\s*[:=]\s*["']?)([^"'\s,;]+)(["']?)/gi,
    (_all, prefix: string, val: string, suffix: string) => {
      if (PLACEHOLDER_RE.test(val)) return `${prefix}${val}${suffix}`
      return `${prefix}${maskSecretValue(val)}${suffix}`
    },
  )
  return out.length > 180 ? `${out.slice(0, 177)}...` : out
}

function makeFingerprint(ruleId: string, line: number, tag: string): string {
  const raw = `${ruleId}|${line}|${tag.trim().toLowerCase().slice(0, 48)}`
  let hash = 2166136261
  for (let i = 0; i < raw.length; i += 1) {
    hash ^= raw.charCodeAt(i)
    hash = Math.imul(hash, 16777619)
  }
  return `${ruleId}-${(hash >>> 0).toString(16)}`
}

function pushFinding(
  list: PreflightFinding[],
  ignoredSet: Set<string>,
  ruleId: string,
  severity: Severity,
  title: string,
  detail: string,
  advice: string,
  line: number,
  evidence: string,
  tag = evidence,
) {
  const id = makeFingerprint(ruleId, line, tag)
  if (list.some(item => item.id === id)) return
  list.push({
    id,
    ruleId,
    severity,
    title,
    detail,
    advice,
    line: Math.max(1, line),
    evidence: redactText(evidence),
    ignored: ignoredSet.has(id) || ignoredSet.has(`rule:${ruleId}`),
  })
}

export function detectKind(content: string, filename = ''): DetectedKind {
  const lowerName = filename.toLowerCase()
  if (lowerName.endsWith('.sql')) return 'sql'
  if (lowerName === 'dockerfile' || lowerName.endsWith('.dockerfile') || lowerName.startsWith('dockerfile.')) return 'dockerfile'
  if (lowerName.includes('compose') && /\.(?:ya?ml)$/.test(lowerName)) return 'compose'
  if (/(?:^|\.)env(?:\.|$)|\.properties$|\.ini$/.test(lowerName)) return 'env'

  const trimmed = content.trim()
  const lines = trimmed.split(/\r?\n/).filter(l => l.trim())
  const dockerfileScore = lines.filter(l => /^\s*(?:FROM|RUN|COPY|ADD|WORKDIR|EXPOSE|ENV|ARG|CMD|ENTRYPOINT|USER|HEALTHCHECK|LABEL)\s+/i.test(l)).length
  if (/^\s*FROM\s+\S+/im.test(trimmed) && dockerfileScore >= 2) return 'dockerfile'

  const hasComposeKeys = /^\s*(?:services|version)\s*:/m.test(trimmed) && /^\s*(?:image|build|ports|volumes|environment|command|restart)\s*:/m.test(trimmed)
  if (hasComposeKeys) return 'compose'

  const sqlScore = (trimmed.match(/\b(?:SELECT|INSERT\s+INTO|UPDATE|DELETE\s+FROM|ALTER\s+TABLE|CREATE\s+TABLE|DROP\s+TABLE|DROP\s+DATABASE|TRUNCATE\s+TABLE|GRANT\s+)\b/gi) || []).length
  const hasSqlTerminator = /;\s*(?:$|--|\/\*|\n)/m.test(trimmed)
  if (sqlScore >= 2 || (sqlScore >= 1 && hasSqlTerminator)) return 'sql'

  return 'env'
}

// 剥离 SQL 注释与字符串字面量内容，同时保持原始换行计数以便准确标注行号。
function stripSqlCommentsAndStrings(sql: string): string {
  let out = ''
  let i = 0
  const n = sql.length
  while (i < n) {
    const ch = sql[i]
    const next = sql[i + 1]
    if (ch === '-' && next === '-') {
      while (i < n && sql[i] !== '\n') { out += ' '; i += 1 }
      continue
    }
    if (ch === '#') {
      while (i < n && sql[i] !== '\n') { out += ' '; i += 1 }
      continue
    }
    if (ch === '/' && next === '*') {
      out += '  '; i += 2
      while (i < n && !(sql[i] === '*' && sql[i + 1] === '/')) {
        out += sql[i] === '\n' ? '\n' : ' '
        i += 1
      }
      if (i < n) { out += '  '; i += 2 }
      continue
    }
    if (ch === "'" || ch === '"') {
      const quote = ch
      out += quote; i += 1
      while (i < n) {
        const cur = sql[i]
        if (cur === '\\' && i + 1 < n) { out += '  '; i += 2; continue }
        if (cur === quote) {
          if (sql[i + 1] === quote) { out += '  '; i += 2; continue }
          out += quote; i += 1; break
        }
        out += cur === '\n' ? '\n' : ' '
        i += 1
      }
      continue
    }
    out += ch
    i += 1
  }
  return out
}

function lineNumberAt(text: string, index: number): number {
  let line = 1
  for (let i = 0; i < index && i < text.length; i += 1) {
    if (text[i] === '\n') line += 1
  }
  return line
}

function scanSql(content: string, ignored: Set<string>, out: PreflightFinding[]) {
  const cleaned = stripSqlCommentsAndStrings(content)
  const rawLines = content.split(/\r?\n/)
  let offset = 0
  const statements = cleaned.split(';')
  for (const seg of statements) {
    const startOffset = offset
    offset += seg.length + 1
    const trimmed = seg.trim()
    if (!trimmed) continue
    const leadingSpaces = seg.length - seg.trimStart().length
    const stmtLine = lineNumberAt(content, startOffset + leadingSpaces)
    const rawSnippet = rawLines.slice(stmtLine - 1, Math.min(rawLines.length, stmtLine + 2)).join(' ').trim()
    const compact = trimmed.replace(/\s+/g, ' ')

    if (/^DROP\s+(?:DATABASE|SCHEMA|TABLE)\b/i.test(compact) || /^TRUNCATE\s+(?:TABLE\s+)?\S+/i.test(compact)) {
      pushFinding(
        out, ignored, 'SQL-003', 'critical',
        '包含不可逆销毁语句（DROP / TRUNCATE）',
        '该语句会直接删除库表结构或清空整表数据，通常无法通过事务回滚恢复。',
        '确认已保留目标库表完整备份，并在变更评审中明确回滚预案或改用重命名归档过渡。',
        stmtLine, rawSnippet, compact.slice(0, 60),
      )
    }

    if (/^DELETE\s+FROM\b/i.test(compact)) {
      if (!/\bWHERE\b/i.test(compact)) {
        pushFinding(
          out, ignored, 'SQL-001', 'critical',
          'DELETE 语句缺少 WHERE 条件',
          '无条件 DELETE 将清空整张目标表的所有行。',
          '补齐精确的主键或业务索引 WHERE 条件，先用同条件 SELECT COUNT(*) 核对影响行数。',
          stmtLine, rawSnippet, compact.slice(0, 60),
        )
      } else if (/\bWHERE\s+(?:1\s*=\s*1|true)\b(?:\s*(?:ORDER|LIMIT|$))/i.test(compact)) {
        pushFinding(
          out, ignored, 'SQL-001', 'critical',
          'DELETE 语句包含恒真 WHERE 条件',
          'WHERE 1=1 或 WHERE true 等同于无条件删全表。',
          '移除恒真条件并限定明确的业务过滤范围。',
          stmtLine, rawSnippet, compact.slice(0, 60),
        )
      }
    }

    if (/^UPDATE\s+\S+/i.test(compact) && /\bSET\b/i.test(compact)) {
      if (!/\bWHERE\b/i.test(compact)) {
        pushFinding(
          out, ignored, 'SQL-002', 'critical',
          'UPDATE 语句缺少 WHERE 条件',
          '无条件 UPDATE 会覆盖整张目标表的对应字段。',
          '补齐精确 WHERE 条件，并提前备份受影响的数据行。',
          stmtLine, rawSnippet, compact.slice(0, 60),
        )
      } else if (/\bWHERE\s+(?:1\s*=\s*1|true)\b(?:\s*(?:ORDER|LIMIT|$))/i.test(compact)) {
        pushFinding(
          out, ignored, 'SQL-002', 'critical',
          'UPDATE 语句包含恒真 WHERE 条件',
          'WHERE 1=1 或 WHERE true 等同于全表更新。',
          '改为明确的业务筛选条件，必要时分批执行。',
          stmtLine, rawSnippet, compact.slice(0, 60),
        )
      }
    }

    if (/^ALTER\s+TABLE\b/i.test(compact)) {
      const destructive = /\b(?:DROP\s+COLUMN|DROP\s+PRIMARY\s+KEY|DROP\s+INDEX|MODIFY\s+(?:COLUMN\s+)?|CHANGE\s+(?:COLUMN\s+)?)\b/i.test(compact)
      pushFinding(
        out, ignored, 'SQL-004', 'warn',
        destructive ? 'ALTER TABLE 包含破坏性字段或索引变更' : 'ALTER TABLE 需评估锁表与执行时长',
        destructive
          ? '删列、改字段类型或删索引可能造成旧版应用报错、数据截断或表级阻塞。'
          : '大表执行 DDL 可能产生元数据锁或主从延迟。',
        destructive
          ? '确认先发兼容代码再清理旧列；若为大表建议评估在线 DDL（如 ALGORITHM=INPLACE 或 pt-osc）。'
          : '在预发库实测执行耗时，确认与发布窗口匹配并开启备份。',
        stmtLine, rawSnippet, compact.slice(0, 60),
      )
    }

    if (/^CREATE\s+TABLE\b/i.test(compact)) {
      if (!/\bPRIMARY\s+KEY\b/i.test(compact)) {
        pushFinding(
          out, ignored, 'SQL-005', 'warn',
          'CREATE TABLE 未显式声明 PRIMARY KEY',
          '缺少主键会影响主从复制性能、行级定位以及后续发布回滚备份。',
          '为新表补充自增或雪花 ID 等明确主键。',
          stmtLine, rawSnippet, compact.slice(0, 60),
        )
      } else if (!/\bIF\s+NOT\s+EXISTS\b/i.test(compact)) {
        pushFinding(
          out, ignored, 'SQL-005', 'info',
          'CREATE TABLE 建议添加 IF NOT EXISTS',
          '未带幂等判断时，发布重试或重跑脚本会直接报错中断。',
          '改为 CREATE TABLE IF NOT EXISTS 以提高脚本可重入性。',
          stmtLine, rawSnippet, compact.slice(0, 60),
        )
      }
    }

    if (/^GRANT\s+ALL\b/i.test(compact)) {
      pushFinding(
        out, ignored, 'SQL-006', 'warn',
        'GRANT ALL 存在过度授权风险',
        '业务账号拥有全部权限会放大 SQL 注入或误操作的影响面。',
        '按最小权限原则仅授予所需库表的 SELECT/INSERT/UPDATE/DELETE。',
        stmtLine, rawSnippet, compact.slice(0, 60),
      )
    }

    if (/^SELECT\s+\*/i.test(compact)) {
      pushFinding(
        out, ignored, 'SQL-006', 'info',
        '包含 SELECT * 全字段查询',
        '表结构新增大字段或列顺序变化时可能带来性能与反序列化隐患。',
        '生产脚本与查询建议显式列出所需列名。',
        stmtLine, rawSnippet, compact.slice(0, 60),
      )
    }

    if (/^INSERT\s+(?:IGNORE\s+)?INTO\s+[`"\w.]+\s+VALUES\s*\(/i.test(compact)) {
      pushFinding(
        out, ignored, 'SQL-007', 'info',
        'INSERT INTO 未显式指定目标列名',
        '表结构新增或调整字段顺序后，位置式 INSERT 会写错列或直接失败。',
        '改为 INSERT INTO table (col1, col2) VALUES (...)。',
        stmtLine, rawSnippet, compact.slice(0, 60),
      )
    }
  }
}

function findLineForPattern(lines: string[], re: RegExp, startLine = 0): number {
  for (let i = startLine; i < lines.length; i += 1) {
    if (re.test(lines[i])) return i + 1
  }
  return startLine + 1
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function scanRawTokenPatterns(lines: string[], ignored: Set<string>, out: PreflightFinding[]) {
  lines.forEach((rawLine, idx) => {
    for (const pattern of TOKEN_VALUE_PATTERNS) {
      if (pattern.re.test(rawLine)) {
        pushFinding(
          out, ignored, 'ENV-001', 'critical',
          `检测到疑似${pattern.label}`,
          '配置文本中出现高敏感密钥或私钥特征，提交或分发后将导致凭据泄露。',
          '立即轮换该凭据，改为环境变量注入或宿主密钥管理，切勿直接写入仓库或配置文件。',
          idx + 1, rawLine, pattern.label,
        )
      }
    }
  })
}

function isPlaceholderOrEnvRef(value: string): boolean {
  const s = value.trim().replace(/^['"]|['"]$/g, '')
  return !s || PLACEHOLDER_RE.test(s)
}

function scanCompose(content: string, ignored: Set<string>, out: PreflightFinding[]) {
  const lines = content.split(/\r?\n/)
  scanRawTokenPatterns(lines, ignored, out)

  const doc = parseDocument(content, { uniqueKeys: false })
  if (doc.errors.length) {
    const first = doc.errors[0]
    pushFinding(
      out, ignored, 'CMP-000', 'critical',
      'Compose YAML 语法解析失败',
      first.message,
      '修复缩进、引号或冒号格式后重新体检。',
      first.linePos?.[0]?.line || 1, lines[(first.linePos?.[0]?.line || 1) - 1] || first.message, 'yaml-syntax',
    )
    return
  }
  const obj = doc.toJS({ maxAliasCount: 50 }) as Record<string, any> | null
  if (!obj || typeof obj !== 'object') return

  const services = obj.services && typeof obj.services === 'object' ? obj.services : {}
  const serviceNames = Object.keys(services)
  if (!serviceNames.length) {
    pushFinding(out, ignored, 'CMP-000', 'warn', '未检测到 services 定义', '未能识别 Compose 服务列表。', '确认粘贴内容为完整的 docker-compose.yml。', 1, lines[0] || '', 'no-services')
    return
  }

  for (const name of serviceNames) {
    const svc = services[name]
    if (!svc || typeof svc !== 'object') continue
    const svcLineIdx = Math.max(0, findLineForPattern(lines, new RegExp(`^\\s*${escapeRegExp(name)}\\s*:`), 0) - 1)

    if (typeof svc.image === 'string') {
      const img = svc.image.trim()
      const line = findLineForPattern(lines, new RegExp(`image\\s*:.*${escapeRegExp(img)}`), svcLineIdx)
      const tagPart = img.includes('@sha256:') ? 'digest' : img.split('/').pop()?.includes(':') ? img.split(':').pop() || '' : ''
      if (!tagPart || tagPart.toLowerCase() === 'latest') {
        pushFinding(
          out, ignored, 'CMP-004', 'warn',
          `服务 ${name} 使用未锁定或 latest 镜像标签`,
          `镜像 "${img}" 在每次拉取时可能指向不同版本，不利于回滚与故障复现。`,
          '锁定明确版本号或镜像摘要（如 :1.26.3 或 @sha256:...）。',
          line, lines[line - 1] || `image: ${img}`, `${name}-image`,
        )
      }
    }

    if (svc.privileged === true) {
      const line = findLineForPattern(lines, /privileged\s*:\s*true/i, svcLineIdx)
      pushFinding(
        out, ignored, 'CMP-001', 'critical',
        `服务 ${name} 启用了 privileged 特权模式`,
        '特权容器几乎等同于宿主机 root，一旦被入侵将导致宿主机沦陷。',
        '移除 privileged: true，仅通过 cap_add 添加确实必要的最小 Linux 权限。',
        line, lines[line - 1] || 'privileged: true', `${name}-privileged`,
      )
    }

    if (svc.network_mode === 'host' || svc.pid === 'host') {
      const field = svc.network_mode === 'host' ? 'network_mode: host' : 'pid: host'
      const line = findLineForPattern(lines, /(?:network_mode|pid)\s*:\s*['"]?host/i, svcLineIdx)
      pushFinding(
        out, ignored, 'CMP-009', 'critical',
        `服务 ${name} 共享宿主机命名空间（${field}）`,
        '共享宿主机网络或进程空间会削弱容器隔离并增加端口冲突风险。',
        '改为独立 bridge 网络并通过端口映射或反向代理暴露。',
        line, lines[line - 1] || field, `${name}-${field}`,
      )
    }

    const volumes = Array.isArray(svc.volumes) ? svc.volumes : []
    for (const v of volumes) {
      const text = typeof v === 'string' ? v : `${v?.source || ''}:${v?.target || ''}`
      if (text.includes('/var/run/docker.sock') || text.includes('//./pipe/docker_engine')) {
        const line = findLineForPattern(lines, /docker\.sock|docker_engine/i, svcLineIdx)
        pushFinding(
          out, ignored, 'CMP-002', 'critical',
          `服务 ${name} 挂载了宿主机 Docker Socket`,
          '挂载 docker.sock 可让容器控制宿主机全部容器，等效于 root 提权入口。',
          '若非必需请立即移除；确需调用 Docker API 时使用只读代理（如 docker-socket-proxy）限权。',
          line, lines[line - 1] || text, `${name}-sock`,
        )
      }
    }

    const ports = Array.isArray(svc.ports) ? svc.ports : []
    for (const p of ports) {
      let hostIp = ''
      let hostPort = ''
      let targetPort = ''
      let display = ''
      if (typeof p === 'string' || typeof p === 'number') {
        display = String(p).trim()
        const withoutProto = display.replace(/\/(?:tcp|udp)$/i, '')
        const parts = withoutProto.split(':')
        if (parts.length === 2) { hostPort = parts[0]; targetPort = parts[1] }
        else if (parts.length === 3) { hostIp = parts[0]; hostPort = parts[1]; targetPort = parts[2] }
        else if (parts.length === 1) { targetPort = parts[0] }
      } else if (p && typeof p === 'object') {
        hostIp = String(p.host_ip || '')
        hostPort = String(p.published || '')
        targetPort = String(p.target || '')
        display = `${hostIp ? `${hostIp}:` : ''}${hostPort}:${targetPort}`
      }
      const exposedAll = !hostIp || hostIp === '0.0.0.0' || hostIp === '::'
      const line = findLineForPattern(lines, new RegExp(escapeRegExp(hostPort || targetPort || display)), svcLineIdx)
      if (exposedAll && (SENSITIVE_PORT_RE.test(targetPort) || SENSITIVE_PORT_RE.test(hostPort))) {
        pushFinding(
          out, ignored, 'CMP-005', 'critical',
          `服务 ${name} 将敏感服务端口暴露到所有网卡（${display}）`,
          '数据库、缓存、消息队列或管理端口直接监听 0.0.0.0 极易被公网扫描与爆破。',
          `绑定回环地址（如 127.0.0.1:${hostPort || targetPort}:${targetPort}）或移除端口映射仅保留容器内网互通。`,
          line, lines[line - 1] || display, `${name}-port-${display}`,
        )
      } else if (exposedAll && hostPort) {
        pushFinding(
          out, ignored, 'CMP-005', 'warn',
          `服务 ${name} 端口默认绑定 0.0.0.0（${display}）`,
          '未指定 host IP 时 Docker 会绕过部分 UFW 防火墙规则直接暴露端口。',
          `若前端走 Nginx/OpenResty 反代，建议改为 127.0.0.1:${hostPort}:${targetPort}。`,
          line, lines[line - 1] || display, `${name}-port-${display}`,
        )
      }
    }

    const envEntries: [string, string][] = []
    if (Array.isArray(svc.environment)) {
      for (const item of svc.environment) {
        const s = String(item || '')
        const eq = s.indexOf('=')
        if (eq > 0) envEntries.push([s.slice(0, eq).trim(), s.slice(eq + 1).trim()])
      }
    } else if (svc.environment && typeof svc.environment === 'object') {
      for (const [k, v] of Object.entries(svc.environment)) {
        envEntries.push([k, v == null ? '' : String(v)])
      }
    }
    for (const [key, val] of envEntries) {
      const line = findLineForPattern(lines, new RegExp(`\\b${escapeRegExp(key)}\\s*[:=]`), svcLineIdx)
      if (SECRET_KEY_RE.test(key) && !isPlaceholderOrEnvRef(val)) {
        pushFinding(
          out, ignored, 'CMP-003', 'critical',
          `服务 ${name} 存在明文敏感环境变量 ${key}`,
          '在 Compose 文件中直接写死密码或密钥，会随配置备份与仓库传播泄露。',
          `改用环境变量占位符（如 \${${key}}）或 Docker Secrets / 独立 .env 文件（切勿入库）。`,
          line, `${key}: ${maskSecretValue(val)}`, `${name}-env-${key}`,
        )
      }
      if (/^(?:DEBUG|APP_DEBUG)$/i.test(key) && /^(?:true|1|yes|on)$/i.test(val)) {
        pushFinding(
          out, ignored, 'ENV-003', 'warn',
          `服务 ${name} 开启了调试模式（${key}=${val}）`,
          '生产开启 DEBUG 可能回显堆栈、配置与内部路径。',
          '上线前设为 false。',
          line, `${key}: ${val}`, `${name}-debug-${key}`,
        )
      }
    }

    if (!svc.healthcheck) {
      pushFinding(
        out, ignored, 'CMP-006', 'warn',
        `服务 ${name} 缺少 healthcheck 健康检查`,
        '没有健康检查时，容器进程假死仍会显示 Up，发布校验也难以及时触发回滚。',
        '配置轻量的 healthcheck（如 curl/wget 探活或 TCP 检测）及合理的 start_period。',
        svcLineIdx + 1, lines[svcLineIdx] || `${name}:`, `${name}-hc`,
      )
    }

    if (!svc.restart) {
      pushFinding(
        out, ignored, 'CMP-007', 'info',
        `服务 ${name} 未设置 restart 重启策略`,
        '进程异常退出或宿主机重启后服务不会自动拉起。',
        '建议设置 restart: unless-stopped。',
        svcLineIdx + 1, lines[svcLineIdx] || `${name}:`, `${name}-restart`,
      )
    }

    const hasLimits = Boolean(svc.mem_limit || svc.cpus || svc.deploy?.resources?.limits)
    if (!hasLimits) {
      pushFinding(
        out, ignored, 'CMP-008', 'info',
        `服务 ${name} 未配置 CPU/内存资源上限`,
        '单个容器内存泄漏时可能拖垮宿主机上的其他服务。',
        '按实际峰值补充 mem_limit / deploy.resources.limits。',
        svcLineIdx + 1, lines[svcLineIdx] || `${name}:`, `${name}-limits`,
      )
    }
  }
}

function scanDockerfile(content: string, ignored: Set<string>, out: PreflightFinding[]) {
  const lines = content.split(/\r?\n/)
  scanRawTokenPatterns(lines, ignored, out)

  let lastUser = ''
  let hasHealthcheck = false
  let hasFrom = false

  lines.forEach((rawLine, idx) => {
    const trimmed = rawLine.trim()
    if (!trimmed || trimmed.startsWith('#')) return
    const lineNo = idx + 1

    const fromMatch = trimmed.match(/^FROM\s+(?:--platform=\S+\s+)?(\S+)/i)
    if (fromMatch) {
      hasFrom = true
      const img = fromMatch[1]
      if (img.toLowerCase() !== 'scratch' && !img.includes('$')) {
        const tagPart = img.includes('@sha256:') ? 'digest' : img.split('/').pop()?.includes(':') ? img.split(':').pop() || '' : ''
        if (!tagPart || tagPart.toLowerCase() === 'latest') {
          pushFinding(
            out, ignored, 'DKR-001', 'critical',
            `基础镜像未锁定版本（${img}）`,
            '使用 latest 或省略标签会导致同一 Dockerfile 在不同日期构建出不可复现的镜像。',
            '固定具体发行版标签或摘要，例如 node:22-alpine 或 python:3.12-slim。',
            lineNo, trimmed, `from-${img}`,
          )
        }
      }
    }

    const userMatch = trimmed.match(/^USER\s+(\S+)/i)
    if (userMatch) lastUser = userMatch[1]

    if (/^HEALTHCHECK\b/i.test(trimmed)) hasHealthcheck = true

    if (/^ADD\s+/i.test(trimmed)) {
      pushFinding(
        out, ignored, 'DKR-003', 'warn',
        '使用 ADD 指令拷贝文件或下载资源',
        'ADD 会自动解压归档且支持远程 URL，行为不够透明，容易引入不可校验内容。',
        '普通文件拷贝请改用 COPY；远程下载请改用 RUN curl/wget 并校验 SHA256。',
        lineNo, trimmed, `add-${lineNo}`,
      )
    }

    const envMatch = trimmed.match(/^(?:ENV|ARG)\s+(.+)$/i)
    if (envMatch) {
      const rest = envMatch[1].trim()
      const pairMatch = rest.match(/^([A-Za-z_][A-Za-z0-9_]*)\s*[=\s]\s*(.+)$/)
      if (pairMatch) {
        const [, key, val] = pairMatch
        if (SECRET_KEY_RE.test(key) && !isPlaceholderOrEnvRef(val)) {
          pushFinding(
            out, ignored, 'DKR-004', 'critical',
            `Dockerfile 在 ${key} 中硬编码了敏感值`,
            'ENV / ARG 的值会永久残留在镜像层历史中，任何能拉取镜像的人都能还原。',
            '改为运行时注入环境变量或 BuildKit secret mount（--mount=type=secret）。',
            lineNo, trimmed, `dkr-env-${key}`,
          )
        }
      }
    }

    if (/^RUN\b/i.test(trimmed)) {
      if (/(?:curl|wget)[^|]*\|\s*(?:sh|bash|zsh)\b/i.test(trimmed)) {
        pushFinding(
          out, ignored, 'DKR-006', 'warn',
          '通过管道直接执行远程脚本',
          '未做签名或摘要校验直接执行远程脚本存在供应链篡改风险。',
          '先下载到本地文件，校验 SHA256 后再执行。',
          lineNo, trimmed, `pipe-${lineNo}`,
        )
      }
      if (/apt-get\s+install\b/i.test(trimmed) && !/--no-install-recommends/i.test(trimmed)) {
        pushFinding(
          out, ignored, 'DKR-007', 'info',
          'apt-get install 建议加 --no-install-recommends 并清理缓存',
          '会安装大量非必需依赖包并增大最终镜像体积与攻击面。',
          '追加 --no-install-recommends 并在同一 RUN 层末尾执行 rm -rf /var/lib/apt/lists/*。',
          lineNo, trimmed, `apt-${lineNo}`,
        )
      }
      if (/\bnpm\s+install\b(?![^\n]*--global|\s+-g)/i.test(trimmed)) {
        pushFinding(
          out, ignored, 'DKR-007', 'info',
          '镜像构建建议使用 npm ci 替代 npm install',
          'npm ci 严格按 package-lock.json 安装，构建可复现且速度更快。',
          '确保复制 package-lock.json 后改用 npm ci --omit=dev。',
          lineNo, trimmed, `npm-${lineNo}`,
        )
      }
    }
  })

  if (hasFrom && (!lastUser || /^(?:root|0)(?::|$)/i.test(lastUser))) {
    pushFinding(
      out, ignored, 'DKR-002', 'warn',
      lastUser ? '最终运行用户仍为 root' : '未声明非 root 运行 USER',
      '容器以 root 身份运行会显著放大应用漏洞或逃逸风险。',
      '在最终阶段创建专用普通用户并添加 USER appuser。',
      lines.length, lastUser ? `USER ${lastUser}` : 'Dockerfile 末尾缺少 USER 指令', 'root-user',
    )
  }

  if (hasFrom && !hasHealthcheck) {
    pushFinding(
      out, ignored, 'DKR-005', 'info',
      'Dockerfile 未定义 HEALTHCHECK',
      '若 Compose/编排平台也未补写探活，发布后难以及时感知服务僵死。',
      '按业务端口添加轻量 HEALTHCHECK，或在 Compose 中统一声明。',
      lines.length, '未发现 HEALTHCHECK 指令', 'dkr-hc',
    )
  }
}

function scanEnv(content: string, ignored: Set<string>, out: PreflightFinding[]) {
  const lines = content.split(/\r?\n/)
  scanRawTokenPatterns(lines, ignored, out)
  const seenKeys = new Map<string, number>()

  lines.forEach((rawLine, idx) => {
    const trimmed = rawLine.trim()
    if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('!')) return
    const lineNo = idx + 1
    const eqPos = trimmed.indexOf('=')
    const colonPos = eqPos < 0 ? trimmed.indexOf(':') : -1
    const sep = eqPos >= 0 ? eqPos : colonPos
    if (sep <= 0) return

    const key = trimmed.slice(0, sep).trim().replace(/^export\s+/, '')
    let val = trimmed.slice(sep + 1).trim()
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1)
    } else {
      val = val.replace(/\s+#.*$/, '').trim()
    }

    if (seenKeys.has(key)) {
      pushFinding(
        out, ignored, 'ENV-005', 'warn',
        `配置项 ${key} 重复定义`,
        `第 ${seenKeys.get(key)} 行已定义过 ${key}，后值会覆盖前值，容易造成线上与预期不符。`,
        '合并重复项，确保每个键只保留唯一权威定义。',
        lineNo, rawLine, `dup-${key}`,
      )
    } else {
      seenKeys.set(key, lineNo)
    }

    if (SECRET_KEY_RE.test(key) && !isPlaceholderOrEnvRef(val)) {
      const isWeak = WEAK_SECRET_RE.test(val)
      pushFinding(
        out, ignored, 'ENV-002', 'critical',
        isWeak ? `敏感项 ${key} 使用了弱口令` : `敏感项 ${key} 存在明文硬编码值`,
        isWeak
          ? '弱口令极易被字典爆破，严禁用于测试外网或生产环境。'
          : '凭据值直接写入配置文本容易在传播或导出时泄露。',
        isWeak
          ? '立即替换为至少 16 位高熵随机凭据，并通过密钥变量注入。'
          : `建议改为占位符（如 \${${key}}）并交由部署平台加密保管。`,
        lineNo, `${key}=${maskSecretValue(val)}`, `secret-${key}`,
      )
    }

    if (/^(?:DEBUG|APP_DEBUG|SPRING_DEBUG)$/i.test(key) && /^(?:true|1|yes|on)$/i.test(val)) {
      pushFinding(
        out, ignored, 'ENV-003', 'warn',
        `开启了调试开关（${key}=${val}）`,
        '生产环境开启调试模式会输出敏感上下文与详细错误堆栈。',
        '上线前改为 false。',
        lineNo, rawLine, `debug-${key}`,
      )
    }

    if (/NODE_ENV/i.test(key) && /^(?:dev|development)$/i.test(val)) {
      pushFinding(
        out, ignored, 'ENV-003', 'warn',
        `NODE_ENV 设置为 ${val}`,
        '非 production 模式会导致框架关闭优化并暴露调试信息。',
        '生产环境请设置为 production。',
        lineNo, rawLine, `node-env-${val}`,
      )
    }

    if (/CORS/i.test(key) && val === '*') {
      pushFinding(
        out, ignored, 'ENV-003', 'warn',
        `CORS 允许全部来源（${key}=*）`,
        '通配符来源配合敏感接口容易引发跨站访问风险。',
        '仅放行明确的业务前端域名白名单。',
        lineNo, rawLine, `cors-${key}`,
      )
    }

    if (
      (/(?:SSL_VERIFY|VERIFY_SSL|REJECT_UNAUTHORIZED)/i.test(key) && /^(?:false|0|no|off)$/i.test(val)) ||
      (/TLS_INSECURE/i.test(key) && /^(?:true|1|yes|on)$/i.test(val))
    ) {
      pushFinding(
        out, ignored, 'ENV-003', 'warn',
        `禁用了 TLS 证书校验（${key}=${val}）`,
        '关闭证书校验会导致请求暴露在中间人劫持风险下。',
        '恢复证书校验；如为自签内网证书请导入受信任 CA。',
        lineNo, rawLine, `ssl-${key}`,
      )
    }

    if (/^http:\/\/(?!localhost\b|127\.|0\.0\.0\.0\b|10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/i.test(val)) {
      pushFinding(
        out, ignored, 'ENV-004', 'info',
        `${key} 使用了明文 HTTP 外网地址`,
        '外网请求未启用 HTTPS 传输，内容与认证头可能被明文窃听或篡改。',
        '确认目标域名已配置 TLS 并升级为 https://。',
        lineNo, rawLine, `http-${key}`,
      )
    }
  })
}

export function runPreflight(input: {
  content: string
  kind?: PreflightKind
  filename?: string
  ignoredIds?: string[]
}): PreflightResult {
  const content = String(input.content || '')
  if (content.length > MAX_INPUT_LEN) {
    throw Error('输入内容不能超过 2 MB')
  }
  const detectedKind: DetectedKind = !input.kind || input.kind === 'auto'
    ? detectKind(content, input.filename)
    : input.kind
  const ignoredSet = new Set(input.ignoredIds || [])
  const findings: PreflightFinding[] = []

  if (content.trim()) {
    if (detectedKind === 'sql') scanSql(content, ignoredSet, findings)
    else if (detectedKind === 'compose') scanCompose(content, ignoredSet, findings)
    else if (detectedKind === 'dockerfile') scanDockerfile(content, ignoredSet, findings)
    else scanEnv(content, ignoredSet, findings)
  }

  const severityWeight: Record<Severity, number> = { critical: 0, warn: 1, info: 2 }
  findings.sort((a, b) => Number(a.ignored) - Number(b.ignored) || severityWeight[a.severity] - severityWeight[b.severity] || a.line - b.line)

  let critical = 0
  let warn = 0
  let info = 0
  let ignored = 0
  for (const item of findings) {
    if (item.ignored) { ignored += 1; continue }
    if (item.severity === 'critical') critical += 1
    else if (item.severity === 'warn') warn += 1
    else info += 1
  }

  const penalty = critical * 25 + warn * 8 + info * 2
  const score = Math.max(0, 100 - penalty)
  const verdict = critical > 0 ? 'block' : warn > 0 ? 'caution' : 'pass'
  const verdictLabel = verdict === 'block' ? '建议阻断' : verdict === 'caution' ? '谨慎发布' : '可放行'

  return {
    detectedKind,
    kindLabel: KIND_LABELS[detectedKind],
    lineCount: content ? content.split(/\r?\n/).length : 0,
    findings,
    summary: {
      total: findings.length,
      active: findings.length - ignored,
      ignored,
      critical,
      warn,
      info,
      score,
      verdict,
      verdictLabel,
    },
  }
}

export function buildMarkdownReport(result: PreflightResult, title = '未命名发布变更'): string {
  const safeCell = (s: unknown) => String(s ?? '').replace(/\|/g, '\\|').replace(/[\r\n]+/g, ' ').trim()
  const sevLabel: Record<Severity, string> = { critical: '高危', warn: '警告', info: '提示' }
  const lines: string[] = [
    `# 发布前体检脱敏报告 · ${safeCell(title)}`,
    '',
    `- **识别类型**：${result.kindLabel}`,
    `- **体检结论**：${result.summary.verdictLabel}（就绪评分 ${result.summary.score}/100）`,
    `- **问题统计**：高危 ${result.summary.critical} · 警告 ${result.summary.warn} · 提示 ${result.summary.info} · 已忽略 ${result.summary.ignored}`,
    '',
  ]
  if (!result.findings.length) {
    lines.push('未发现明显风险项。')
    return lines.join('\n')
  }
  lines.push('| 级别 | 规则 | 行号 | 问题 | 状态 | 脱敏片段 | 建议 |')
  lines.push('|---|---|---|---|---|---|---|')
  for (const f of result.findings) {
    lines.push(`| ${sevLabel[f.severity]} | ${f.ruleId} | L${f.line} | ${safeCell(f.title)} | ${f.ignored ? '已忽略' : '待处理'} | \`${safeCell(redactText(f.evidence))}\` | ${safeCell(f.advice)} |`)
  }
  return lines.join('\n')
}

export async function loadTemplates(): Promise<PreflightTemplate[]> {
  const sdk = (globalThis as any).opsdeckPlugin
  try {
    if (sdk?.storage?.get) {
      const data = await sdk.storage.get(STORAGE_KEY)
      return Array.isArray(data) ? data : []
    }
  } catch { /* 独立预览回退 */ }
  try {
    const raw = globalThis.localStorage?.getItem(FALLBACK_KEY)
    const parsed = raw ? JSON.parse(raw) : []
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

export async function saveTemplates(items: PreflightTemplate[]): Promise<void> {
  const clean = items.slice(0, 40)
  const sdk = (globalThis as any).opsdeckPlugin
  try {
    if (sdk?.storage?.set) {
      await sdk.storage.set(STORAGE_KEY, clean)
      return
    }
  } catch { /* 独立预览回退 */ }
  try {
    globalThis.localStorage?.setItem(FALLBACK_KEY, JSON.stringify(clean))
  } catch { /* 忽略无权限环境 */ }
}
