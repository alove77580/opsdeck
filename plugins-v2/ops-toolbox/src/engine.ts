// 作者：Lethe；创建日期：2026-12-30。
// 运维小工具箱核心引擎：纯离线工具集，无外部网络请求。
// 所有随机密钥通过 Web Crypto 拒绝采样生成，仅存于内存，不写入存储。

export type ToolId = 'cron' | 'docker' | 'codec' | 'time' | 'cidr' | 'regex'

const STORAGE_PREFS_KEY = 'prefs'
const FALLBACK_PREFS_KEY = 'opsdeck-ops-toolbox-prefs'

export interface ToolboxPrefs {
  lastTool: ToolId
  cronPresets: { label: string; expr: string }[]
}

export const DEFAULT_CRON_PRESETS: { label: string; expr: string }[] = [
  { label: '每 5 分钟', expr: '*/5 * * * *' },
  { label: '每小时整点', expr: '0 * * * *' },
  { label: '每天凌晨 2:30', expr: '30 2 * * *' },
  { label: '工作日早 9 点', expr: '0 9 * * 1-5' },
  { label: '每周日凌晨 3 点', expr: '0 3 * * 0' },
  { label: '每月 1 日 0 点', expr: '0 0 1 * *' },
  { label: '每 30 秒（6 位）', expr: '*/30 * * * * *' },
]

// ==================== 1. Cron 解析与预测 ====================

const MONTH_NAMES: Record<string, number> = {
  JAN: 1, FEB: 2, MAR: 3, APR: 4, MAY: 5, JUN: 6,
  JUL: 7, AUG: 8, SEP: 9, OCT: 10, NOV: 11, DEC: 12,
}
const DOW_NAMES: Record<string, number> = {
  SUN: 0, MON: 1, TUE: 2, WED: 3, THU: 4, FRI: 5, SAT: 6,
}
const DOW_LABELS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']

interface CronFieldSpec {
  values: Set<number>
  raw: string
  isWildcard: boolean
}

function parseCronField(
  raw: string,
  min: number,
  max: number,
  names?: Record<string, number>,
  normalizeSunday = false,
): CronFieldSpec {
  const token = raw.trim().toUpperCase()
  if (!token) throw Error('存在空的 Cron 字段')
  if (token === '?') {
    const all = new Set<number>()
    for (let i = min; i <= max; i += 1) all.add(i)
    return { values: all, raw, isWildcard: true }
  }
  if (/[LW#]/.test(token) && !(names && /^[A-Z,/\-0-9]+$/.test(token))) {
    throw Error(`暂不支持高级 Quartz 修饰符「${raw}」，请使用标准数字、范围、列表或步长语法`)
  }
  const replaceNames = (val: string) => {
    if (!names) return val
    return names[val] !== undefined ? String(names[val]) : val
  }
  const maxInput = normalizeSunday ? 7 : max
  const addVal = (set: Set<number>, num: number) => {
    if (!Number.isInteger(num) || num < min || num > maxInput) {
      throw Error(`Cron 数值「${num}」超出允许范围 ${min}-${maxInput}`)
    }
    set.add(normalizeSunday && num === 7 ? 0 : num)
  }

  const values = new Set<number>()
  for (const part of token.split(',')) {
    const p = part.trim()
    if (!p) throw Error(`Cron 列表语法无效：${raw}`)
    const slashParts = p.split('/')
    if (slashParts.length > 2) throw Error(`Cron 步长语法无效：${p}`)
    const rangePart = slashParts[0]
    const step = slashParts.length === 2 ? Number(slashParts[1]) : 1
    if (!Number.isInteger(step) || step <= 0) throw Error(`Cron 步长必须是正整数：${p}`)

    let start = min
    let end = max
    if (rangePart === '*') {
      start = min
      end = max
    } else if (rangePart.includes('-')) {
      const bounds = rangePart.split('-')
      if (bounds.length !== 2) throw Error(`Cron 范围语法无效：${rangePart}`)
      start = Number(replaceNames(bounds[0]))
      end = Number(replaceNames(bounds[1]))
      if (!Number.isInteger(start) || !Number.isInteger(end) || start > end) {
        throw Error(`Cron 范围无效：${rangePart}`)
      }
      if (start < min || end > maxInput) throw Error(`Cron 范围超出 ${min}-${maxInput}：${rangePart}`)
    } else {
      const num = Number(replaceNames(rangePart))
      if (!Number.isInteger(num)) throw Error(`无法识别 Cron 值：${rangePart}`)
      if (slashParts.length === 2) {
        start = num
        end = max
      } else {
        addVal(values, num)
        continue
      }
    }
    for (let v = start; v <= end; v += step) addVal(values, v)
  }
  if (!values.size) throw Error(`Cron 字段未匹配任何有效值：${raw}`)
  return { values, raw, isWildcard: token === '*' || token === '?' }
}

function summarizeCronField(spec: CronFieldSpec, unit: string, labels?: string[]): string {
  if (spec.isWildcard) return `每${unit}`
  const sorted = [...spec.values].sort((a, b) => a - b)
  const format = (v: number) => (labels ? labels[v] || String(v) : String(v))
  if (spec.raw.startsWith('*/')) return `每 ${spec.raw.slice(2)} ${unit}`
  if (sorted.length <= 6) return sorted.map(format).join('、')
  return `${format(sorted[0])}–${format(sorted[sorted.length - 1])}（共 ${sorted.length} 项）`
}

function extractTzParts(date: Date, timeZone?: string) {
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone: timeZone || undefined,
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    second: 'numeric',
    weekday: 'short',
    hourCycle: 'h23',
  })
  const parts = fmt.formatToParts(date)
  const get = (t: string) => parts.find(p => p.type === t)?.value || '0'
  const wdMap: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 }
  return {
    year: Number(get('year')),
    month: Number(get('month')),
    day: Number(get('day')),
    hour: Number(get('hour')) % 24,
    minute: Number(get('minute')),
    second: Number(get('second')),
    dow: wdMap[get('weekday')] ?? 0,
  }
}

export function formatDateInTz(date: Date, timeZone?: string): string {
  const fmt = new Intl.DateTimeFormat('zh-CN', {
    timeZone: timeZone || undefined,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    weekday: 'short',
    hourCycle: 'h23',
  })
  return fmt.format(date)
}

export function formatRelative(targetMs: number, baseMs = Date.now()): string {
  const diffSec = Math.round((targetMs - baseMs) / 1000)
  const abs = Math.abs(diffSec)
  const suffix = diffSec >= 0 ? '后' : '前'
  if (abs < 60) return `${abs} 秒${suffix}`
  if (abs < 3600) return `${Math.floor(abs / 60)} 分 ${abs % 60} 秒${suffix}`
  if (abs < 86400) {
    const h = Math.floor(abs / 3600)
    const m = Math.floor((abs % 3600) / 60)
    return `${h} 小时 ${m} 分${suffix}`
  }
  const d = Math.floor(abs / 86400)
  const h = Math.floor((abs % 86400) / 3600)
  return `${d} 天 ${h} 小时${suffix}`
}

export interface CronResult {
  fields: 5 | 6
  normalized: string
  description: string
  nextRuns: { iso: string; formatted: string; relative: string; timestamp: number }[]
}

export function parseCron(
  expr: string,
  options?: { count?: number; timeZone?: string; baseTime?: Date },
): CronResult {
  const tokens = String(expr || '').trim().split(/\s+/).filter(Boolean)
  if (tokens.length !== 5 && tokens.length !== 6) {
    throw Error('仅支持标准 5 位（分 时 日 月 周）或 6 位（秒 分 时 日 月 周）Cron 表达式')
  }
  const hasSec = tokens.length === 6
  const [secRaw, minRaw, hourRaw, domRaw, monRaw, dowRaw] = hasSec ? tokens : ['0', ...tokens]
  const sec = parseCronField(secRaw, 0, 59)
  const min = parseCronField(minRaw, 0, 59)
  const hour = parseCronField(hourRaw, 0, 23)
  const dom = parseCronField(domRaw, 1, 31)
  const mon = parseCronField(monRaw, 1, 12, MONTH_NAMES)
  const dow = parseCronField(dowRaw, 0, 6, DOW_NAMES, true)

  const descParts: string[] = []
  if (!mon.isWildcard) descParts.push(`${summarizeCronField(mon, '月')}月`)
  if (!dom.isWildcard && !dow.isWildcard) {
    descParts.push(`每月 ${summarizeCronField(dom, '日')}日 或 ${summarizeCronField(dow, '周', DOW_LABELS)}`)
  } else if (!dom.isWildcard) {
    descParts.push(`每月 ${summarizeCronField(dom, '日')}日`)
  } else if (!dow.isWildcard) {
    descParts.push(summarizeCronField(dow, '周', DOW_LABELS))
  } else {
    descParts.push('每天')
  }
  if (!hour.isWildcard) descParts.push(`${summarizeCronField(hour, '小时')}时`)
  else descParts.push('每小时')
  if (!min.isWildcard) descParts.push(`${summarizeCronField(min, '分钟')}分`)
  else descParts.push('每分钟')
  if (hasSec && !sec.isWildcard) descParts.push(`${summarizeCronField(sec, '秒')}秒`)

  const count = Math.min(20, Math.max(1, options?.count ?? 10))
  const tz = options?.timeZone || undefined
  const baseMs = (options?.baseTime || new Date()).getTime()
  const startSec = Math.floor(baseMs / 1000) + 1
  const cursor = new Date(startSec * 1000)
  const nextRuns: CronResult['nextRuns'] = []

  // 最大扫描 5 年，避免如 "0 0 31 2 *" 之类永不触发的表达式卡死页面。
  const maxSteps = hasSec ? 500000 : 120000
  const limitMs = baseMs + 5 * 366 * 86400 * 1000
  let steps = 0

  while (nextRuns.length < count && cursor.getTime() <= limitMs && steps < maxSteps) {
    steps += 1
    const p = extractTzParts(cursor, tz)
    if (!mon.values.has(p.month)) {
      const daysInMonth = new Date(Date.UTC(p.year, p.month, 0)).getUTCDate()
      const skipMs = ((daysInMonth - p.day + 1) * 86400 - (p.hour * 3600 + p.minute * 60 + p.second)) * 1000
      cursor.setTime(cursor.getTime() + Math.max(3600 * 1000, skipMs))
      continue
    }
    const domMatch = dom.values.has(p.day)
    const dowMatch = dow.values.has(p.dow)
    const dayOk = !dom.isWildcard && !dow.isWildcard ? domMatch || dowMatch : domMatch && dowMatch
    if (!dayOk) {
      const skipMs = (86400 - (p.hour * 3600 + p.minute * 60 + p.second)) * 1000
      cursor.setTime(cursor.getTime() + Math.max(60 * 1000, skipMs))
      continue
    }
    if (!hour.values.has(p.hour)) {
      const skipMs = (3600 - (p.minute * 60 + p.second)) * 1000
      cursor.setTime(cursor.getTime() + Math.max(60 * 1000, skipMs))
      continue
    }
    if (!min.values.has(p.minute)) {
      const skipMs = (60 - p.second) * 1000
      cursor.setTime(cursor.getTime() + Math.max(1000, skipMs))
      continue
    }
    if (!sec.values.has(p.second)) {
      cursor.setTime(cursor.getTime() + 1000)
      continue
    }
    nextRuns.push({
      iso: cursor.toISOString(),
      formatted: formatDateInTz(cursor, tz),
      relative: formatRelative(cursor.getTime(), baseMs),
      timestamp: Math.floor(cursor.getTime() / 1000),
    })
    cursor.setTime(cursor.getTime() + (hasSec ? 1000 : 60 * 1000))
  }

  return {
    fields: hasSec ? 6 : 5,
    normalized: tokens.join(' '),
    description: descParts.join(' · '),
    nextRuns,
  }
}

// ==================== 2. Docker run 转 Compose ====================

export function tokenizeShell(cmd: string): string[] {
  const normalized = String(cmd || '').replace(/\\\r?\n/g, ' ').replace(/`\r?\n/g, ' ').trim()
  const tokens: string[] = []
  let current = ''
  let quote: '' | "'" | '"' = ''
  let hasToken = false

  for (let i = 0; i < normalized.length; i += 1) {
    const ch = normalized[i]
    if (quote) {
      if (ch === '\\' && quote === '"' && i + 1 < normalized.length) {
        current += normalized[i + 1]
        i += 1
        continue
      }
      if (ch === quote) { quote = ''; continue }
      current += ch
      continue
    }
    if (ch === "'" || ch === '"') {
      quote = ch
      hasToken = true
      continue
    }
    if (ch === '\\' && i + 1 < normalized.length) {
      current += normalized[i + 1]
      hasToken = true
      i += 1
      continue
    }
    if (/\s/.test(ch)) {
      if (hasToken || current) {
        tokens.push(current)
        current = ''
        hasToken = false
      }
      continue
    }
    current += ch
    hasToken = true
  }
  if (quote) throw Error('命令中存在未闭合的引号')
  if (hasToken || current) tokens.push(current)
  return tokens
}

function yamlScalar(raw: string): string {
  const s = String(raw)
  if (/^[a-zA-Z0-9._/:@\-]+$/.test(s) && !/^(?:true|false|null|yes|no|on|off|~)$/i.test(s) && !/^\d+(\.\d+)?$/.test(s)) {
    return s
  }
  return `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
}

export interface DockerComposeResult {
  yaml: string
  serviceName: string
  image: string
  warnings: string[]
}

export function dockerRunToCompose(rawCommand: string): DockerComposeResult {
  const tokens = tokenizeShell(rawCommand)
  if (!tokens.length) throw Error('请粘贴 docker run 命令')
  let idx = 0
  if (tokens[0] === 'sudo') idx += 1
  if (tokens[idx] === 'docker') idx += 1
  if (tokens[idx] === 'container') idx += 1
  if (tokens[idx] !== 'run') throw Error('未检测到 "docker run" 子命令')
  idx += 1

  const svc: Record<string, any> = {}
  const warnings: string[] = []
  const envMap: Record<string, string> = {}
  const ports: string[] = []
  const volumes: string[] = []
  const labels: string[] = []
  const envFiles: string[] = []
  const extraHosts: string[] = []
  const capAdd: string[] = []
  const capDrop: string[] = []
  const networks: string[] = []
  let image = ''
  let cmdArgs: string[] = []
  let containerName = ''

  const takeValue = (flag: string, inline?: string): string => {
    if (inline !== undefined) return inline
    idx += 1
    if (idx >= tokens.length) throw Error(`参数 ${flag} 缺少值`)
    return tokens[idx]
  }

  for (; idx < tokens.length; idx += 1) {
    const tok = tokens[idx]
    if (tok === '--') {
      if (idx + 1 < tokens.length) {
        image = tokens[idx + 1]
        cmdArgs = tokens.slice(idx + 2)
      }
      break
    }
    if (!tok.startsWith('-')) {
      image = tok
      cmdArgs = tokens.slice(idx + 1)
      break
    }
    const eq = tok.indexOf('=')
    const flag = eq > 0 ? tok.slice(0, eq) : tok
    const inline = eq > 0 ? tok.slice(eq + 1) : undefined

    if (flag === '-d' || flag === '--detach' || flag === '--rm' || flag === '-i' || flag === '--interactive' || flag === '-t' || flag === '--tty' || flag === '-it' || flag === '-dti' || flag === '-dit' || flag === '-tid') {
      if (flag.includes('i')) svc.stdin_open = true
      if (flag.includes('t')) svc.tty = true
      if (flag === '--rm') warnings.push('Compose 不直接支持 --rm（一次性任务建议使用 docker compose run --rm）。')
      continue
    }
    if (flag === '--privileged') { svc.privileged = true; continue }
    if (flag === '--init') { svc.init = true; continue }
    if (flag === '--read-only') { svc.read_only = true; continue }
    if (flag === '--name') { containerName = takeValue(flag, inline); svc.container_name = containerName; continue }
    if (flag === '--restart') { svc.restart = takeValue(flag, inline); continue }
    if (flag === '-p' || flag === '--publish') { ports.push(takeValue(flag, inline)); continue }
    if (flag === '-v' || flag === '--volume') { volumes.push(takeValue(flag, inline)); continue }
    if (flag === '-e' || flag === '--env') {
      const pair = takeValue(flag, inline)
      const pEq = pair.indexOf('=')
      if (pEq > 0) envMap[pair.slice(0, pEq)] = pair.slice(pEq + 1)
      else envMap[pair] = `\${${pair}}`
      continue
    }
    if (flag === '--env-file') { envFiles.push(takeValue(flag, inline)); continue }
    if (flag === '--network' || flag === '--net') {
      const net = takeValue(flag, inline)
      if (net === 'host' || net === 'none') svc.network_mode = net
      else networks.push(net)
      continue
    }
    if (flag === '-h' || flag === '--hostname') { svc.hostname = takeValue(flag, inline); continue }
    if (flag === '-w' || flag === '--workdir') { svc.working_dir = takeValue(flag, inline); continue }
    if (flag === '-u' || flag === '--user') { svc.user = takeValue(flag, inline); continue }
    if (flag === '-m' || flag === '--memory') { svc.mem_limit = takeValue(flag, inline); continue }
    if (flag === '--cpus') { svc.cpus = takeValue(flag, inline); continue }
    if (flag === '--entrypoint') { svc.entrypoint = takeValue(flag, inline); continue }
    if (flag === '-l' || flag === '--label') { labels.push(takeValue(flag, inline)); continue }
    if (flag === '--add-host') { extraHosts.push(takeValue(flag, inline)); continue }
    if (flag === '--cap-add') { capAdd.push(takeValue(flag, inline)); continue }
    if (flag === '--cap-drop') { capDrop.push(takeValue(flag, inline)); continue }
    if (flag === '--pid') { svc.pid = takeValue(flag, inline); continue }
    if (flag === '--shm-size') { svc.shm_size = takeValue(flag, inline); continue }
    warnings.push(`未自动转换参数 ${flag}，请手动补充。`)
    if (inline === undefined && idx + 1 < tokens.length && !tokens[idx + 1].startsWith('-')) {
      // 保守不吞并镜像名，仅提示人工核对。
      warnings.push(`若 ${flag} 需要参数值，请核对生成的 image 与 command。`)
    }
  }

  if (!image) throw Error('未能识别 Docker 镜像名')

  const rawName = containerName || image.split('/').pop()?.split(':')[0] || 'app'
  const serviceName = rawName.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'app'

  const lines: string[] = ['services:', `  ${serviceName}:`, `    image: ${yamlScalar(image)}`]
  if (svc.container_name) lines.push(`    container_name: ${yamlScalar(svc.container_name)}`)
  if (svc.hostname) lines.push(`    hostname: ${yamlScalar(svc.hostname)}`)
  if (svc.restart) lines.push(`    restart: ${yamlScalar(svc.restart)}`)
  if (svc.user) lines.push(`    user: ${yamlScalar(svc.user)}`)
  if (svc.working_dir) lines.push(`    working_dir: ${yamlScalar(svc.working_dir)}`)
  if (svc.entrypoint) lines.push(`    entrypoint: ${yamlScalar(svc.entrypoint)}`)
  if (svc.network_mode) lines.push(`    network_mode: ${yamlScalar(svc.network_mode)}`)
  if (svc.pid) lines.push(`    pid: ${yamlScalar(svc.pid)}`)
  if (svc.privileged) lines.push('    privileged: true')
  if (svc.init) lines.push('    init: true')
  if (svc.read_only) lines.push('    read_only: true')
  if (svc.stdin_open) lines.push('    stdin_open: true')
  if (svc.tty) lines.push('    tty: true')
  if (svc.mem_limit) lines.push(`    mem_limit: ${yamlScalar(svc.mem_limit)}`)
  if (svc.cpus) lines.push(`    cpus: ${yamlScalar(svc.cpus)}`)
  if (svc.shm_size) lines.push(`    shm_size: ${yamlScalar(svc.shm_size)}`)

  const emitList = (key: string, items: string[]) => {
    if (!items.length) return
    lines.push(`    ${key}:`)
    for (const item of items) lines.push(`      - ${yamlScalar(item)}`)
  }
  emitList('ports', ports)
  emitList('volumes', volumes)
  emitList('env_file', envFiles)
  if (Object.keys(envMap).length) {
    lines.push('    environment:')
    for (const [k, v] of Object.entries(envMap)) lines.push(`      ${k}: ${yamlScalar(v)}`)
  }
  emitList('labels', labels)
  emitList('extra_hosts', extraHosts)
  emitList('cap_add', capAdd)
  emitList('cap_drop', capDrop)
  emitList('networks', networks)
  if (cmdArgs.length) {
    lines.push(`    command: [${cmdArgs.map(yamlScalar).join(', ')}]`)
  }
  if (networks.length) {
    lines.push('')
    lines.push('networks:')
    for (const net of [...new Set(networks)]) {
      lines.push(`  ${net}:`)
      lines.push('    external: true')
    }
  }
  return { yaml: lines.join('\n') + '\n', serviceName, image, warnings }
}

// ==================== 3. 编解码与 JWT ====================

export function utf8ToBase64(input: string, urlSafe = false): string {
  const bytes = new TextEncoder().encode(input)
  let bin = ''
  for (const b of bytes) bin += String.fromCharCode(b)
  const encoded = btoa(bin)
  return urlSafe ? encoded.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '') : encoded
}

export function base64ToUtf8(input: string): string {
  let clean = String(input || '').trim().replace(/-/g, '+').replace(/_/g, '/')
  while (clean.length % 4) clean += '='
  const bin = atob(clean)
  const bytes = Uint8Array.from(bin, c => c.charCodeAt(0))
  return new TextDecoder().decode(bytes)
}

export interface JwtDecodeResult {
  header: Record<string, unknown>
  payload: Record<string, unknown>
  signature: string
  claims: { key: string; label: string; formatted: string; status?: 'ok' | 'danger' | 'warn' }[]
}

export function decodeJwt(token: string): JwtDecodeResult {
  const parts = String(token || '').trim().replace(/^Bearer\s+/i, '').split('.')
  if (parts.length !== 3) throw Error('JWT 必须包含 header.payload.signature 三段')
  const header = JSON.parse(base64ToUtf8(parts[0]))
  const payload = JSON.parse(base64ToUtf8(parts[1]))
  const nowSec = Math.floor(Date.now() / 1000)
  const claims: JwtDecodeResult['claims'] = []
  const timeFields: { key: string; label: string }[] = [
    { key: 'iat', label: '签发时间 (iat)' },
    { key: 'nbf', label: '生效时间 (nbf)' },
    { key: 'exp', label: '过期时间 (exp)' },
  ]
  for (const f of timeFields) {
    const val = payload[f.key]
    if (typeof val === 'number' && Number.isFinite(val)) {
      const status = f.key === 'exp'
        ? (val < nowSec ? 'danger' : 'ok')
        : f.key === 'nbf' && val > nowSec ? 'warn' : undefined
      const suffix = f.key === 'exp' ? (val < nowSec ? '（已过期）' : `（${formatRelative(val * 1000, nowSec * 1000)}）`) : ''
      claims.push({
        key: f.key,
        label: f.label,
        formatted: `${formatDateInTz(new Date(val * 1000))} ${suffix}`.trim(),
        status,
      })
    }
  }
  return { header, payload, signature: parts[2], claims }
}

// ==================== 4. 时间戳解析 ====================

export interface TimestampResult {
  ms: number
  seconds: number
  unit: 's' | 'ms'
  iso: string
  relative: string
  zones: { label: string; zone: string; value: string }[]
}

export function parseTimestampInput(raw: string): TimestampResult {
  const s = String(raw || '').trim()
  if (!s) throw Error('请输入 Unix 时间戳或日期时间字符串')
  let ms: number
  let unit: 's' | 'ms' = 's'
  if (/^-?\d+$/.test(s)) {
    const num = Number(s)
    if (!Number.isFinite(num)) throw Error('时间戳数值溢出')
    if (Math.abs(num) >= 1e12) { ms = num; unit = 'ms' }
    else { ms = num * 1000; unit = 's' }
  } else {
    const parsed = Date.parse(s.replace(/\//g, '-'))
    if (!Number.isFinite(parsed)) throw Error('无法识别日期时间格式，建议使用 YYYY-MM-DD HH:mm:ss 或 ISO-8601')
    ms = parsed
  }
  const date = new Date(ms)
  if (!Number.isFinite(date.getTime())) throw Error('超出有效日期范围')
  const zoneDefs = [
    { label: '本地时间', zone: '' },
    { label: 'UTC', zone: 'UTC' },
    { label: '上海 (CST)', zone: 'Asia/Shanghai' },
    { label: '东京 (JST)', zone: 'Asia/Tokyo' },
    { label: '伦敦', zone: 'Europe/London' },
    { label: '纽约', zone: 'America/New_York' },
  ]
  return {
    ms,
    seconds: Math.floor(ms / 1000),
    unit,
    iso: date.toISOString(),
    relative: formatRelative(ms),
    zones: zoneDefs.map(z => ({ label: z.label, zone: z.zone || 'local', value: formatDateInTz(date, z.zone || undefined) })),
  }
}

export function formatDurationGap(aRaw: string, bRaw: string): string {
  const a = parseTimestampInput(aRaw).ms
  const b = parseTimestampInput(bRaw).ms
  const diffSec = Math.abs(Math.round((b - a) / 1000))
  const days = Math.floor(diffSec / 86400)
  const hours = Math.floor((diffSec % 86400) / 3600)
  const mins = Math.floor((diffSec % 3600) / 60)
  const secs = diffSec % 60
  return `${days} 天 ${hours} 小时 ${mins} 分 ${secs} 秒（共 ${diffSec.toLocaleString('en-US')} 秒）`
}

// ==================== 5. IPv4 CIDR 子网计算 ====================

export function ipToInt(ip: string): number {
  const parts = String(ip || '').trim().split('.')
  if (parts.length !== 4) throw Error(`IPv4 地址格式无效：${ip}`)
  let res = 0
  for (const part of parts) {
    if (!/^\d+$/.test(part)) throw Error(`IPv4 地址包含非法字符：${ip}`)
    const num = Number(part)
    if (num < 0 || num > 255 || (part.length > 1 && part.startsWith('0'))) {
      throw Error(`IPv4 八位段无效：${part}`)
    }
    res = ((res << 8) | num) >>> 0
  }
  return res >>> 0
}

export function intToIp(num: number): string {
  const n = num >>> 0
  return `${(n >>> 24) & 255}.${(n >>> 16) & 255}.${(n >>> 8) & 255}.${n & 255}`
}

function classifyIp(num: number): string {
  const a = (num >>> 24) & 255
  const b = (num >>> 16) & 255
  if (a === 10) return '私网地址（RFC 1918 · 10.0.0.0/8）'
  if (a === 172 && b >= 16 && b <= 31) return '私网地址（RFC 1918 · 172.16.0.0/12）'
  if (a === 192 && b === 168) return '私网地址（RFC 1918 · 192.168.0.0/16）'
  if (a === 127) return '本机回环地址（Loopback）'
  if (a === 169 && b === 254) return '链路本地地址（Link-Local）'
  if (a === 100 && b >= 64 && b <= 127) return '运营商级 NAT（RFC 6598）'
  if (a === 0) return '保留网段（0.0.0.0/8）'
  if (a >= 224 && a <= 239) return '组播地址（Multicast）'
  return '公网 / 其他单播地址'
}

export interface CidrResult {
  cidr: string
  prefix: number
  network: string
  broadcast: string
  netmask: string
  wildcard: string
  firstHost: string
  lastHost: string
  totalAddresses: number
  usableHosts: number
  scope: string
  binaryMask: string
}

export function calculateCidr(input: string): CidrResult {
  const parts = String(input || '').trim().split('/')
  if (parts.length !== 2 || !/^\d+$/.test(parts[1])) {
    throw Error('请输入合法 IPv4 CIDR，例如 192.168.10.0/24')
  }
  const ipInt = ipToInt(parts[0])
  const prefix = Number(parts[1])
  if (prefix < 0 || prefix > 32) throw Error('前缀长度必须在 0–32 之间')

  const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0
  const wildcard = (~mask) >>> 0
  const network = (ipInt & mask) >>> 0
  const broadcast = (network | wildcard) >>> 0
  const totalAddresses = 2 ** (32 - prefix)
  let firstHost: string
  let lastHost: string
  let usableHosts: number
  if (prefix === 32) {
    firstHost = intToIp(network)
    lastHost = intToIp(network)
    usableHosts = 1
  } else if (prefix === 31) {
    firstHost = intToIp(network)
    lastHost = intToIp(broadcast)
    usableHosts = 2
  } else {
    firstHost = intToIp((network + 1) >>> 0)
    lastHost = intToIp((broadcast - 1) >>> 0)
    usableHosts = Math.max(0, totalAddresses - 2)
  }
  const binaryMask = [24, 16, 8, 0].map(shift => ((mask >>> shift) & 255).toString(2).padStart(8, '0')).join('.')
  return {
    cidr: `${intToIp(network)}/${prefix}`,
    prefix,
    network: intToIp(network),
    broadcast: intToIp(broadcast),
    netmask: intToIp(mask),
    wildcard: intToIp(wildcard),
    firstHost,
    lastHost,
    totalAddresses,
    usableHosts,
    scope: classifyIp(network),
    binaryMask,
  }
}

export function isIpInCidr(ip: string, cidr: string): boolean {
  const info = calculateCidr(cidr)
  const ipInt = ipToInt(ip)
  const netInt = ipToInt(info.network)
  const mask = info.prefix === 0 ? 0 : (0xffffffff << (32 - info.prefix)) >>> 0
  return ((ipInt & mask) >>> 0) === netInt
}

// ==================== 6. 正则测试 & 安全密钥生成 ====================

export const REGEX_PRESETS: { label: string; pattern: string; flags: string; sample: string }[] = [
  { label: 'IPv4 地址', pattern: '\\b(?:\\d{1,3}\\.){3}\\d{1,3}\\b', flags: 'g', sample: '节点 10.0.0.12 已连通 192.168.1.1，网关 203.0.113.10' },
  { label: '语义化版本', pattern: '\\bv?(\\d+)\\.(\\d+)\\.(\\d+)(?:-[0-9A-Za-z.-]+)?\\b', flags: 'g', sample: '升级 opsdeck v0.2.92 -> 0.2.93-beta.1' },
  { label: 'ISO 时间', pattern: '\\d{4}-\\d{2}-\\d{2}[T ]\\d{2}:\\d{2}:\\d{2}(?:\\.\\d+)?Z?', flags: 'g', sample: '[2026-12-30 09:15:02] OK\n2026-12-30T01:15:02.120Z done' },
  { label: '容器 ID', pattern: '\\b[0-9a-f]{12,64}\\b', flags: 'g', sample: 'container=a3f9c0d1e2b4 stopped; next=9b8e7d6c5a4f3210' },
  { label: '域名', pattern: '\\b(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\\.)+[a-z]{2,}\\b', flags: 'gi', sample: '反代 api.example.com 与 static-01.ops.test' },
]

export interface RegexMatchItem {
  index: number
  text: string
  groups: string[]
}

export interface RegexSegment {
  text: string
  matched: boolean
}

export function testRegex(pattern: string, flags: string, text: string): {
  matches: RegexMatchItem[]
  segments: RegexSegment[]
  truncated: boolean
} {
  if (!pattern) return { matches: [], segments: [{ text, matched: false }], truncated: false }
  const cleanFlags = [...new Set(flags.replace(/[^gimsu]/g, '').split(''))].join('')
  const re = new RegExp(pattern, cleanFlags)
  const matches: RegexMatchItem[] = []
  const segments: RegexSegment[] = []
  let cursor = 0
  let truncated = false
  const MAX_MATCHES = 500

  if (cleanFlags.includes('g')) {
    while (matches.length < MAX_MATCHES) {
      const m = re.exec(text)
      if (!m) break
      if (m.index > cursor) segments.push({ text: text.slice(cursor, m.index), matched: false })
      if (m[0].length > 0) segments.push({ text: m[0], matched: true })
      matches.push({ index: m.index, text: m[0], groups: m.slice(1).map(g => g ?? '') })
      cursor = m.index + m[0].length
      if (m[0].length === 0) {
        if (re.lastIndex >= text.length) break
        re.lastIndex += 1
      }
    }
    if (matches.length >= MAX_MATCHES && re.exec(text)) truncated = true
  } else {
    const m = re.exec(text)
    if (m) {
      if (m.index > 0) segments.push({ text: text.slice(0, m.index), matched: false })
      if (m[0].length > 0) segments.push({ text: m[0], matched: true })
      matches.push({ index: m.index, text: m[0], groups: m.slice(1).map(g => g ?? '') })
      cursor = m.index + m[0].length
    }
  }
  if (cursor < text.length) segments.push({ text: text.slice(cursor), matched: false })
  return { matches, segments, truncated }
}

function secureRandomIndex(max: number): number {
  if (max <= 0) return 0
  const range = 0x100000000
  const limit = range - (range % max)
  const buf = new Uint32Array(1)
  while (true) {
    globalThis.crypto.getRandomValues(buf)
    if (buf[0] < limit) return buf[0] % max
  }
}

export function generateSecret(options: {
  mode: 'password' | 'hex' | 'base64url' | 'uuid'
  length?: number
  upper?: boolean
  lower?: boolean
  digits?: boolean
  symbols?: boolean
  excludeAmbiguous?: boolean
}): string {
  if (options.mode === 'uuid') {
    if (typeof globalThis.crypto.randomUUID === 'function') return globalThis.crypto.randomUUID()
    const bytes = new Uint8Array(16)
    globalThis.crypto.getRandomValues(bytes)
    bytes[6] = (bytes[6] & 0x0f) | 0x40
    bytes[8] = (bytes[8] & 0x3f) | 0x80
    const hex = [...bytes].map(b => b.toString(16).padStart(2, '0')).join('')
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
  }
  const len = Math.min(128, Math.max(8, options.length ?? 24))
  if (options.mode === 'hex') {
    const bytes = new Uint8Array(Math.ceil(len / 2))
    globalThis.crypto.getRandomValues(bytes)
    return [...bytes].map(b => b.toString(16).padStart(2, '0')).join('').slice(0, len)
  }
  if (options.mode === 'base64url') {
    const bytes = new Uint8Array(Math.ceil((len * 3) / 4) + 2)
    globalThis.crypto.getRandomValues(bytes)
    let bin = ''
    for (const b of bytes) bin += String.fromCharCode(b)
    return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '').slice(0, len)
  }
  let upper = options.upper !== false ? 'ABCDEFGHIJKLMNOPQRSTUVWXYZ' : ''
  let lower = options.lower !== false ? 'abcdefghijklmnopqrstuvwxyz' : ''
  let digits = options.digits !== false ? '0123456789' : ''
  const symbols = options.symbols ? '!@#$%^&*()-_=+[]{}' : ''
  if (options.excludeAmbiguous) {
    upper = upper.replace(/[OI]/g, '')
    lower = lower.replace(/[ol]/g, '')
    digits = digits.replace(/[01]/g, '')
  }
  const alphabet = upper + lower + digits + symbols
  if (!alphabet) throw Error('请至少勾选一种字符集')
  let out = ''
  for (let i = 0; i < len; i += 1) out += alphabet[secureRandomIndex(alphabet.length)]
  return out
}

// ==================== 偏好持久化（不存任何密钥） ====================

export async function loadPrefs(): Promise<ToolboxPrefs> {
  const fallback: ToolboxPrefs = { lastTool: 'cron', cronPresets: [] }
  const sdk = (globalThis as any).opsdeckPlugin
  try {
    if (sdk?.storage?.get) {
      const saved = await sdk.storage.get(STORAGE_PREFS_KEY)
      if (saved && typeof saved === 'object') {
        return { lastTool: saved.lastTool || 'cron', cronPresets: Array.isArray(saved.cronPresets) ? saved.cronPresets : [] }
      }
    }
  } catch { /* 回退 */ }
  try {
    const raw = globalThis.localStorage?.getItem(FALLBACK_PREFS_KEY)
    const parsed = raw ? JSON.parse(raw) : null
    if (parsed && typeof parsed === 'object') {
      return { lastTool: parsed.lastTool || 'cron', cronPresets: Array.isArray(parsed.cronPresets) ? parsed.cronPresets : [] }
    }
  } catch { /* 忽略 */ }
  return fallback
}

export async function savePrefs(prefs: ToolboxPrefs): Promise<void> {
  const clean: ToolboxPrefs = {
    lastTool: prefs.lastTool,
    cronPresets: (prefs.cronPresets || []).slice(0, 20),
  }
  const sdk = (globalThis as any).opsdeckPlugin
  try {
    if (sdk?.storage?.set) {
      await sdk.storage.set(STORAGE_PREFS_KEY, clean)
      return
    }
  } catch { /* 回退 */ }
  try {
    globalThis.localStorage?.setItem(FALLBACK_PREFS_KEY, JSON.stringify(clean))
  } catch { /* 忽略 */ }
}
