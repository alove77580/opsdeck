<script setup lang="ts">
// 作者：Lethe；创建日期：2026-12-30。
// 运维小工具箱界面：复用共享 WinShun 样式与宿主浅深色/节日令牌，聚合 6 大纯离线运维高频工具。
import { computed, onMounted, onUnmounted, ref } from 'vue'
import Icon from '../../shared/Icon.vue'
import PluginWindowChrome from '../../shared/PluginWindowChrome.vue'
import '../../shared/winshun.css'
import {
  DEFAULT_CRON_PRESETS,
  REGEX_PRESETS,
  base64ToUtf8,
  calculateCidr,
  decodeJwt,
  dockerRunToCompose,
  formatDateInTz,
  formatDurationGap,
  generateSecret,
  isIpInCidr,
  loadPrefs,
  parseCron,
  parseTimestampInput,
  savePrefs,
  testRegex,
  utf8ToBase64,
  type CronResult,
  type DockerComposeResult,
  type JwtDecodeResult,
  type ToolId,
} from './engine'

const TOOLS: { id: ToolId; label: string; icon: string; desc: string }[] = [
  { id: 'cron', label: 'Cron 解析', icon: 'history', desc: '兼容 5/6 位并预测 10 次触发' },
  { id: 'docker', label: 'Run 转 Compose', icon: 'box', desc: '一键转换 docker run 命令' },
  { id: 'codec', label: '编解码 / JWT', icon: 'lock', desc: 'JWT · Base64 · URL · JSON' },
  { id: 'time', label: '时间戳换算', icon: 'activity', desc: '秒/毫秒、多时区与间隔' },
  { id: 'cidr', label: 'CIDR 子网', icon: 'globe', desc: '掩码、范围与归属检测' },
  { id: 'regex', label: '正则与密钥', icon: 'sparkles', desc: '高亮测试与 CSPRNG 生成' },
]

const activeTool = ref<ToolId>('cron')
const feedback = ref('')
const feedbackTone = ref<'ok' | 'error' | 'info'>('info')
const customCronPresets = ref<{ label: string; expr: string }[]>([])

function setFeedback(text: string, tone: 'ok' | 'error' | 'info' = 'info') {
  feedback.value = text
  feedbackTone.value = tone
}

async function copyText(text: string, label = '已复制到剪贴板') {
  if (!text) return
  try {
    await navigator.clipboard.writeText(text)
    setFeedback(label, 'ok')
  } catch {
    const area = document.createElement('textarea')
    area.value = text
    area.style.position = 'fixed'
    area.style.opacity = '0'
    document.body.appendChild(area)
    area.select()
    const ok = document.execCommand('copy')
    document.body.removeChild(area)
    setFeedback(ok ? label : '复制失败，请手动复制', ok ? 'ok' : 'error')
  }
}

async function switchTool(id: ToolId) {
  activeTool.value = id
  feedback.value = ''
  await savePrefs({ lastTool: id, cronPresets: customCronPresets.value })
}

// ---------- 1. Cron ----------
const cronExpr = ref('0 2 * * *')
const cronTz = ref('Asia/Shanghai')
const cronPresetLabel = ref('')
const cronResult = ref<CronResult | null>(null)
const cronError = ref('')

function runCron() {
  cronError.value = ''
  try {
    cronResult.value = parseCron(cronExpr.value, { count: 10, timeZone: cronTz.value || undefined })
  } catch (err) {
    cronResult.value = null
    cronError.value = (err as Error).message
  }
}

function applyCronPreset(expr: string) {
  cronExpr.value = expr
  runCron()
}

async function saveCronPreset() {
  const label = cronPresetLabel.value.trim()
  if (!label) { setFeedback('请输入预设名称', 'error'); return }
  runCron()
  if (cronError.value) { setFeedback(cronError.value, 'error'); return }
  const next = [{ label: label.slice(0, 30), expr: cronExpr.value.trim() }, ...customCronPresets.value.filter(p => p.label !== label)]
  customCronPresets.value = next
  cronPresetLabel.value = ''
  await savePrefs({ lastTool: activeTool.value, cronPresets: next })
  setFeedback(`已保存 Cron 预设「${label}」`, 'ok')
}

async function removeCronPreset(label: string) {
  customCronPresets.value = customCronPresets.value.filter(p => p.label !== label)
  await savePrefs({ lastTool: activeTool.value, cronPresets: customCronPresets.value })
}

// ---------- 2. Docker run -> Compose ----------
const dockerInput = ref(`docker run -d --name ops-api --restart unless-stopped -p 127.0.0.1:8080:8080 -e APP_ENV=production -v ./data:/app/data --network web nginx:1.27-alpine`)
const dockerResult = ref<DockerComposeResult | null>(null)
const dockerError = ref('')

function convertDocker() {
  dockerError.value = ''
  try {
    dockerResult.value = dockerRunToCompose(dockerInput.value)
  } catch (err) {
    dockerResult.value = null
    dockerError.value = (err as Error).message
  }
}

function downloadCompose() {
  if (!dockerResult.value) return
  const blob = new Blob([dockerResult.value.yaml], { type: 'text/yaml;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = 'docker-compose.yml'
  a.click()
  URL.revokeObjectURL(url)
  setFeedback('已导出 docker-compose.yml', 'ok')
}

// ---------- 3. 编解码与 JWT ----------
const codecTab = ref<'jwt' | 'base64' | 'url' | 'json'>('jwt')
const codecInput = ref('')
const codecOutput = ref('')
const codecError = ref('')
const jwtResult = ref<JwtDecodeResult | null>(null)
const base64UrlSafe = ref(false)

function runCodec(action: 'encode' | 'decode' | 'format' | 'minify') {
  codecError.value = ''
  jwtResult.value = null
  try {
    if (codecTab.value === 'jwt') {
      jwtResult.value = decodeJwt(codecInput.value)
      codecOutput.value = ''
    } else if (codecTab.value === 'base64') {
      codecOutput.value = action === 'encode'
        ? utf8ToBase64(codecInput.value, base64UrlSafe.value)
        : base64ToUtf8(codecInput.value)
    } else if (codecTab.value === 'url') {
      codecOutput.value = action === 'encode'
        ? encodeURIComponent(codecInput.value)
        : decodeURIComponent(codecInput.value)
    } else {
      const parsed = JSON.parse(codecInput.value)
      codecOutput.value = JSON.stringify(parsed, null, action === 'minify' ? 0 : 2)
    }
  } catch (err) {
    codecError.value = (err as Error).message
  }
}

function loadDemoJwt() {
  codecTab.value = 'jwt'
  const header = utf8ToBase64(JSON.stringify({ alg: 'HS256', typ: 'JWT' }), true)
  const now = Math.floor(Date.now() / 1000)
  const payload = utf8ToBase64(JSON.stringify({ sub: 'ops-user', role: 'maintainer', iat: now - 600, exp: now + 7200 }), true)
  codecInput.value = `${header}.${payload}.demo-signature-not-verified`
  runCodec('decode')
}

// ---------- 4. 时间戳 ----------
const nowMs = ref(Date.now())
const clockPaused = ref(false)
let clockTimer: ReturnType<typeof setInterval> | null = null
const timeInput = ref(String(Math.floor(Date.now() / 1000)))
const timeResult = computed(() => {
  try { return { data: parseTimestampInput(timeInput.value), error: '' } }
  catch (err) { return { data: null, error: (err as Error).message } }
})
const gapStart = ref('')
const gapEnd = ref('')
const gapOutput = computed(() => {
  if (!gapStart.value.trim() || !gapEnd.value.trim()) return ''
  try { return formatDurationGap(gapStart.value, gapEnd.value) }
  catch (err) { return `错误：${(err as Error).message}` }
})

// ---------- 5. CIDR ----------
const cidrInput = ref('192.168.10.0/24')
const checkIp = ref('192.168.10.55')
const cidrState = computed(() => {
  try {
    const info = calculateCidr(cidrInput.value)
    let contains: boolean | null = null
    let checkErr = ''
    if (checkIp.value.trim()) {
      try { contains = isIpInCidr(checkIp.value, cidrInput.value) }
      catch (err) { checkErr = (err as Error).message }
    }
    return { info, error: '', contains, checkErr }
  } catch (err) {
    return { info: null, error: (err as Error).message, contains: null, checkErr: '' }
  }
})

// ---------- 6. 正则与密钥 ----------
const regexPattern = ref(REGEX_PRESETS[0].pattern)
const regexFlags = ref(REGEX_PRESETS[0].flags)
const regexSample = ref(REGEX_PRESETS[0].sample)
const regexState = computed(() => {
  try { return { data: testRegex(regexPattern.value, regexFlags.value, regexSample.value), error: '' } }
  catch (err) { return { data: null, error: (err as Error).message } }
})

const secretMode = ref<'password' | 'hex' | 'base64url' | 'uuid'>('password')
const secretLength = ref(24)
const secretUpper = ref(true)
const secretLower = ref(true)
const secretDigits = ref(true)
const secretSymbols = ref(true)
const secretNoAmbiguous = ref(true)
const generatedSecret = ref('')
const secretError = ref('')

function makeSecret() {
  secretError.value = ''
  try {
    generatedSecret.value = generateSecret({
      mode: secretMode.value,
      length: secretLength.value,
      upper: secretUpper.value,
      lower: secretLower.value,
      digits: secretDigits.value,
      symbols: secretSymbols.value,
      excludeAmbiguous: secretNoAmbiguous.value,
    })
  } catch (err) {
    secretError.value = (err as Error).message
  }
}

onMounted(async () => {
  const prefs = await loadPrefs()
  customCronPresets.value = prefs.cronPresets
  if (TOOLS.some(t => t.id === prefs.lastTool)) activeTool.value = prefs.lastTool
  runCron()
  convertDocker()
  makeSecret()
  gapStart.value = String(Math.floor(Date.now() / 1000))
  gapEnd.value = String(Math.floor(Date.now() / 1000) + 86400)
  clockTimer = setInterval(() => {
    if (!clockPaused.value) nowMs.value = Date.now()
  }, 1000)
})

onUnmounted(() => {
  if (clockTimer) clearInterval(clockTimer)
})
</script>

<template>
  <div class="ws-shell">
    <PluginWindowChrome
      plugin-id="cn.opsdeck.ops-toolbox"
      window-id="main"
      title="运维小工具箱"
      subtitle="纯离线高频运维工具集 · 无外部请求"
      icon="settings"
    />

    <div class="tb-shell">
      <aside class="tb-nav">
        <button
          v-for="item in TOOLS"
          :key="item.id"
          type="button"
          class="ws-list-item tb-nav-item"
          :class="{ active: activeTool === item.id }"
          @click="switchTool(item.id)"
        >
          <span class="tb-nav-row">
            <Icon :name="item.icon" :size="15" />
            <strong>{{ item.label }}</strong>
          </span>
          <small class="ws-muted">{{ item.desc }}</small>
        </button>
      </aside>

      <main class="ws-body tb-main">
        <div v-if="feedback" class="ws-notice" :class="feedbackTone" role="status">{{ feedback }}</div>

        <!-- 1. Cron -->
        <template v-if="activeTool === 'cron'">
          <section class="ws-card pad tb-section">
            <div class="ws-section-title">
              <div>Cron 表达式解析<small>直接适配云舵离线定时发布与常规调度，支持 5 位 / 6 位（秒级）格式。</small></div>
              <select v-model="cronTz" class="ws-select" style="width:155px" @change="runCron()">
                <option value="Asia/Shanghai">上海 Asia/Shanghai</option>
                <option value="UTC">UTC 标准时间</option>
                <option value="">本机系统时区</option>
                <option value="Asia/Tokyo">东京 Asia/Tokyo</option>
                <option value="America/New_York">纽约 America/New_York</option>
              </select>
            </div>
            <div class="tb-row">
              <input v-model="cronExpr" class="ws-input ws-mono tb-grow" placeholder="例如：0 2 * * * 或 */30 * * * * *" @keyup.enter="runCron()" />
              <button type="button" class="ws-btn primary" @click="runCron()">解析预测</button>
              <button type="button" class="ws-btn" @click="copyText(cronExpr, '已复制 Cron 表达式')">复制</button>
            </div>
            <div class="tb-preset-row">
              <span class="ws-toolbar-label">常用</span>
              <button v-for="p in DEFAULT_CRON_PRESETS" :key="p.expr" type="button" class="ws-btn xs" @click="applyCronPreset(p.expr)">{{ p.label }}</button>
            </div>
            <div class="tb-preset-row">
              <input v-model="cronPresetLabel" class="ws-input" style="width:150px" placeholder="保存当前为预设名…" />
              <button type="button" class="ws-btn sm" @click="saveCronPreset()">收藏</button>
              <span v-for="p in customCronPresets" :key="p.label" class="ws-chip-group">
                <button type="button" @click="applyCronPreset(p.expr)">{{ p.label }}</button>
                <button type="button" class="ws-chip-del" @click="removeCronPreset(p.label)">×</button>
              </span>
            </div>
          </section>

          <div v-if="cronError" class="ws-notice error">{{ cronError }}</div>
          <section v-else-if="cronResult" class="ws-card pad tb-section">
            <div class="tb-row" style="flex-wrap:wrap">
              <span class="ws-tag accent">{{ cronResult.fields }} 位格式</span>
              <strong>{{ cronResult.description }}</strong>
            </div>
            <div class="ws-table-wrap">
              <table class="ws-table">
                <thead>
                  <tr>
                    <th style="width:60px">#</th>
                    <th>触发时间（{{ cronTz || '本机' }}）</th>
                    <th>距今</th>
                    <th>Unix 秒</th>
                  </tr>
                </thead>
                <tbody>
                  <tr v-for="(run, i) in cronResult.nextRuns" :key="run.iso">
                    <td class="ws-mono">{{ i + 1 }}</td>
                    <td class="ws-mono">{{ run.formatted }}</td>
                    <td><span class="ws-tag">{{ run.relative }}</span></td>
                    <td class="ws-mono">{{ run.timestamp }}</td>
                  </tr>
                  <tr v-if="!cronResult.nextRuns.length">
                    <td colspan="4" style="text-align:center;color:var(--ws-muted);padding:18px">未来 5 年内未找到匹配触发时间（请检查日期组合如 2 月 31 日）</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </section>
        </template>

        <!-- 2. Docker run -> Compose -->
        <template v-else-if="activeTool === 'docker'">
          <section class="ws-card pad tb-section">
            <div class="ws-section-title">
              <div>Docker run 转 docker-compose.yml<small>支持多行续行、引号参数、端口/挂载/环境变量/网络/资源限制映射。</small></div>
              <div class="tb-row">
                <button type="button" class="ws-btn" :disabled="!dockerResult" @click="downloadCompose()">下载 YAML</button>
                <button type="button" class="ws-btn" :disabled="!dockerResult" @click="copyText(dockerResult?.yaml || '', '已复制 Compose YAML')">复制 YAML</button>
                <button type="button" class="ws-btn primary" @click="convertDocker()">转换</button>
              </div>
            </div>
            <div class="ws-grid-2">
              <div class="ws-field">
                <label>原始 docker run 命令</label>
                <textarea v-model="dockerInput" class="ws-textarea tb-tall" spellcheck="false" placeholder="粘贴 docker run ... 命令"></textarea>
              </div>
              <div class="ws-field">
                <label>生成结果（docker-compose.yml）</label>
                <pre class="ws-pre tb-tall">{{ dockerResult?.yaml || dockerError || '点击「转换」生成 YAML' }}</pre>
              </div>
            </div>
            <div v-if="dockerError" class="ws-notice error">{{ dockerError }}</div>
            <div v-if="dockerResult?.warnings.length" class="ws-notice info">
              {{ dockerResult.warnings.join('\n') }}
            </div>
          </section>
        </template>

        <!-- 3. Codec / JWT -->
        <template v-else-if="activeTool === 'codec'">
          <section class="ws-card pad tb-section">
            <div class="ws-section-title">
              <div>编解码与 JWT 检视<small>JWT 仅做本地结构与过期时间解码，不校验签名。</small></div>
              <div class="ws-seg sm">
                <button type="button" :class="{ active: codecTab === 'jwt' }" @click="codecTab = 'jwt'; codecError = ''">JWT 解码</button>
                <button type="button" :class="{ active: codecTab === 'base64' }" @click="codecTab = 'base64'; jwtResult = null; codecError = ''">Base64</button>
                <button type="button" :class="{ active: codecTab === 'url' }" @click="codecTab = 'url'; jwtResult = null; codecError = ''">URL</button>
                <button type="button" :class="{ active: codecTab === 'json' }" @click="codecTab = 'json'; jwtResult = null; codecError = ''">JSON</button>
              </div>
            </div>
            <textarea v-model="codecInput" class="ws-textarea" style="min-height:140px" spellcheck="false" placeholder="在此输入需要解码、编码或格式化的内容…"></textarea>
            <div class="tb-row" style="flex-wrap:wrap">
              <template v-if="codecTab === 'jwt'">
                <button type="button" class="ws-btn primary" @click="runCodec('decode')">解析 JWT</button>
                <button type="button" class="ws-btn" @click="loadDemoJwt()">载入示例 Token</button>
              </template>
              <template v-else-if="codecTab === 'base64'">
                <button type="button" class="ws-btn primary" @click="runCodec('encode')">编码 Base64</button>
                <button type="button" class="ws-btn" @click="runCodec('decode')">解码 Base64</button>
                <button type="button" role="switch" class="ws-switch" :class="{ checked: base64UrlSafe }" :aria-checked="base64UrlSafe" @click="base64UrlSafe = !base64UrlSafe">
                  <span class="ws-switch-track"><span class="ws-switch-knob"></span></span>
                  <span>URL 安全（Base64URL）</span>
                </button>
              </template>
              <template v-else-if="codecTab === 'url'">
                <button type="button" class="ws-btn primary" @click="runCodec('encode')">URL 编码</button>
                <button type="button" class="ws-btn" @click="runCodec('decode')">URL 解码</button>
              </template>
              <template v-else>
                <button type="button" class="ws-btn primary" @click="runCodec('format')">格式化 JSON</button>
                <button type="button" class="ws-btn" @click="runCodec('minify')">压缩 JSON</button>
              </template>
              <button v-if="codecOutput" type="button" class="ws-btn" @click="copyText(codecOutput)">复制结果</button>
            </div>
            <div v-if="codecError" class="ws-notice error">{{ codecError }}</div>
            <template v-if="jwtResult">
              <div v-if="jwtResult.claims.length" class="tb-preset-row">
                <span v-for="c in jwtResult.claims" :key="c.key" class="ws-tag" :class="c.status">{{ c.label }}：{{ c.formatted }}</span>
              </div>
              <div class="ws-grid-2">
                <div class="ws-field"><label>Header</label><pre class="ws-pre">{{ JSON.stringify(jwtResult.header, null, 2) }}</pre></div>
                <div class="ws-field"><label>Payload</label><pre class="ws-pre">{{ JSON.stringify(jwtResult.payload, null, 2) }}</pre></div>
              </div>
            </template>
            <pre v-else-if="codecOutput" class="ws-pre" style="max-height:280px">{{ codecOutput }}</pre>
          </section>
        </template>

        <!-- 4. Timestamp -->
        <template v-else-if="activeTool === 'time'">
          <section class="ws-card pad tb-section">
            <div class="ws-section-title">
              <div>当前时间<small>自动区分 10 位秒级与 13 位毫秒级时间戳。</small></div>
              <div class="tb-row">
                <button type="button" class="ws-btn sm" @click="clockPaused = !clockPaused">{{ clockPaused ? '继续' : '暂停' }}</button>
                <button type="button" class="ws-btn sm" @click="copyText(String(Math.floor(nowMs / 1000)), '已复制秒级时间戳')">复制秒</button>
                <button type="button" class="ws-btn sm" @click="copyText(String(nowMs), '已复制毫秒时间戳')">复制毫秒</button>
              </div>
            </div>
            <div class="tb-clock-grid">
              <div class="ws-subpanel"><span class="ws-muted">Unix 秒</span><strong class="ws-mono tb-big">{{ Math.floor(nowMs / 1000) }}</strong></div>
              <div class="ws-subpanel"><span class="ws-muted">Unix 毫秒</span><strong class="ws-mono tb-big">{{ nowMs }}</strong></div>
              <div class="ws-subpanel"><span class="ws-muted">本地时间</span><strong class="ws-mono tb-big">{{ formatDateInTz(new Date(nowMs)) }}</strong></div>
            </div>
          </section>

          <section class="ws-card pad tb-section">
            <div class="tb-row">
              <input v-model="timeInput" class="ws-input ws-mono tb-grow" placeholder="输入秒/毫秒时间戳或 YYYY-MM-DD HH:mm:ss" />
              <button type="button" class="ws-btn" @click="timeInput = String(Math.floor(Date.now() / 1000))">填入当前</button>
            </div>
            <div v-if="timeResult.error" class="ws-notice error">{{ timeResult.error }}</div>
            <div v-else-if="timeResult.data" class="tb-kv-grid">
              <div class="ws-subpanel"><span class="ws-muted">自动识别单位</span><strong class="ws-mono">{{ timeResult.data.unit === 'ms' ? '毫秒 (ms)' : '秒 (s)' }}</strong></div>
              <div class="ws-subpanel"><span class="ws-muted">相对当前</span><strong>{{ timeResult.data.relative }}</strong></div>
              <div class="ws-subpanel"><span class="ws-muted">ISO-8601</span><strong class="ws-mono">{{ timeResult.data.iso }}</strong></div>
              <div v-for="z in timeResult.data.zones" :key="z.label" class="ws-subpanel">
                <span class="ws-muted">{{ z.label }}</span>
                <strong class="ws-mono">{{ z.value }}</strong>
              </div>
            </div>
          </section>

          <section class="ws-card pad tb-section">
            <div class="ws-section-title"><div>时间间隔计算</div></div>
            <div class="ws-grid-2">
              <input v-model="gapStart" class="ws-input ws-mono" placeholder="开始时间 / 时间戳" />
              <input v-model="gapEnd" class="ws-input ws-mono" placeholder="结束时间 / 时间戳" />
            </div>
            <div v-if="gapOutput" class="ws-notice info">{{ gapOutput }}</div>
          </section>
        </template>

        <!-- 5. CIDR -->
        <template v-else-if="activeTool === 'cidr'">
          <section class="ws-card pad tb-section">
            <div class="ws-section-title">
              <div>IPv4 CIDR 子网计算<small>支持 /0–/32 边界、私网范围识别与 IP 归属校验。</small></div>
            </div>
            <div class="ws-grid-2">
              <div class="ws-field"><label>CIDR 网段</label><input v-model="cidrInput" class="ws-input ws-mono" placeholder="192.168.10.0/24" /></div>
              <div class="ws-field"><label>归属检测 IP（可选）</label><input v-model="checkIp" class="ws-input ws-mono" placeholder="192.168.10.55" /></div>
            </div>
            <div v-if="cidrState.error" class="ws-notice error">{{ cidrState.error }}</div>
            <template v-else-if="cidrState.info">
              <div v-if="checkIp.trim()" class="ws-notice" :class="cidrState.checkErr ? 'error' : cidrState.contains ? 'ok' : 'info'">
                {{ cidrState.checkErr || (cidrState.contains ? `${checkIp} 属于网段 ${cidrState.info.cidr}` : `${checkIp} 不属于网段 ${cidrState.info.cidr}`) }}
              </div>
              <div class="tb-kv-grid">
                <div class="ws-subpanel"><span class="ws-muted">标准网段</span><strong class="ws-mono">{{ cidrState.info.cidr }}</strong></div>
                <div class="ws-subpanel"><span class="ws-muted">地址分类</span><strong>{{ cidrState.info.scope }}</strong></div>
                <div class="ws-subpanel"><span class="ws-muted">子网掩码</span><strong class="ws-mono">{{ cidrState.info.netmask }}</strong></div>
                <div class="ws-subpanel"><span class="ws-muted">反掩码（Wildcard）</span><strong class="ws-mono">{{ cidrState.info.wildcard }}</strong></div>
                <div class="ws-subpanel"><span class="ws-muted">网络地址</span><strong class="ws-mono">{{ cidrState.info.network }}</strong></div>
                <div class="ws-subpanel"><span class="ws-muted">广播地址</span><strong class="ws-mono">{{ cidrState.info.broadcast }}</strong></div>
                <div class="ws-subpanel"><span class="ws-muted">可用地址范围</span><strong class="ws-mono">{{ cidrState.info.firstHost }} ~ {{ cidrState.info.lastHost }}</strong></div>
                <div class="ws-subpanel"><span class="ws-muted">地址总数 / 可用主机</span><strong class="ws-mono">{{ cidrState.info.totalAddresses.toLocaleString('en-US') }} / {{ cidrState.info.usableHosts.toLocaleString('en-US') }}</strong></div>
              </div>
              <div class="ws-subpanel">
                <span class="ws-muted">二进制掩码</span>
                <strong class="ws-mono">{{ cidrState.info.binaryMask }}</strong>
              </div>
            </template>
          </section>
        </template>

        <!-- 6. Regex & Secret -->
        <template v-else>
          <section class="ws-card pad tb-section">
            <div class="ws-section-title">
              <div>正则表达式测试<small>纯安全分段高亮（无 HTML 注入），内置常用运维匹配模板。</small></div>
            </div>
            <div class="tb-row" style="flex-wrap:wrap">
              <input v-model="regexPattern" class="ws-input ws-mono tb-grow" placeholder="正则表达式…" />
              <input v-model="regexFlags" class="ws-input ws-mono" style="width:82px" placeholder="gimsu" aria-label="修饰符" />
            </div>
            <div class="tb-preset-row">
              <span class="ws-toolbar-label">模板</span>
              <button
                v-for="p in REGEX_PRESETS"
                :key="p.label"
                type="button"
                class="ws-btn xs"
                @click="regexPattern = p.pattern; regexFlags = p.flags; regexSample = p.sample"
              >{{ p.label }}</button>
            </div>
            <textarea v-model="regexSample" class="ws-textarea" style="min-height:92px" spellcheck="false" placeholder="测试文本…"></textarea>
            <div v-if="regexState.error" class="ws-notice error">{{ regexState.error }}</div>
            <template v-else-if="regexState.data">
              <div class="tb-preset-row">
                <span class="ws-tag accent">匹配 {{ regexState.data.matches.length }} 处</span>
                <span v-if="regexState.data.truncated" class="ws-tag warn">已截断展示前 500 条</span>
              </div>
              <pre class="ws-pre tb-highlight"><template v-for="(seg, idx) in regexState.data.segments" :key="idx"><mark v-if="seg.matched" class="tb-mark">{{ seg.text }}</mark><span v-else>{{ seg.text }}</span></template></pre>
            </template>
          </section>

          <section class="ws-card pad tb-section">
            <div class="ws-section-title">
              <div>安全随机密钥生成<small>基于 Web Crypto 拒绝采样，仅在内存生成，绝不写入本地存储。</small></div>
              <div class="ws-seg sm">
                <button type="button" :class="{ active: secretMode === 'password' }" @click="secretMode = 'password'; makeSecret()">随机密码</button>
                <button type="button" :class="{ active: secretMode === 'hex' }" @click="secretMode = 'hex'; makeSecret()">Hex Token</button>
                <button type="button" :class="{ active: secretMode === 'base64url' }" @click="secretMode = 'base64url'; makeSecret()">Base64URL</button>
                <button type="button" :class="{ active: secretMode === 'uuid' }" @click="secretMode = 'uuid'; makeSecret()">UUID v4</button>
              </div>
            </div>
            <div v-if="secretMode !== 'uuid'" class="tb-preset-row">
              <label class="ws-toolbar-label">长度 {{ secretLength }}</label>
              <input v-model.number="secretLength" type="range" min="8" max="96" @input="makeSecret()" />
              <template v-if="secretMode === 'password'">
                <button type="button" class="ws-btn xs" :class="{ active: secretUpper }" @click="secretUpper = !secretUpper; makeSecret()">大写</button>
                <button type="button" class="ws-btn xs" :class="{ active: secretLower }" @click="secretLower = !secretLower; makeSecret()">小写</button>
                <button type="button" class="ws-btn xs" :class="{ active: secretDigits }" @click="secretDigits = !secretDigits; makeSecret()">数字</button>
                <button type="button" class="ws-btn xs" :class="{ active: secretSymbols }" @click="secretSymbols = !secretSymbols; makeSecret()">符号</button>
                <button type="button" class="ws-btn xs" :class="{ active: secretNoAmbiguous }" @click="secretNoAmbiguous = !secretNoAmbiguous; makeSecret()">排除 0O1lI</button>
              </template>
            </div>
            <div v-if="secretError" class="ws-notice error">{{ secretError }}</div>
            <div class="tb-row">
              <input :value="generatedSecret" readonly class="ws-input ws-mono tb-grow" aria-label="生成结果" />
              <button type="button" class="ws-btn" @click="makeSecret()"><Icon name="refresh" :size="13" /><span>重新生成</span></button>
              <button type="button" class="ws-btn primary" @click="copyText(generatedSecret, '已复制生成密钥')">复制</button>
            </div>
          </section>
        </template>
      </main>
    </div>
  </div>
</template>

<style scoped>
.tb-shell {
  display: grid;
  grid-template-columns: 204px minmax(0, 1fr);
  flex: 1;
  min-height: 0;
  overflow: hidden;
}

.tb-nav {
  display: flex;
  flex-direction: column;
  gap: 7px;
  padding: 14px 12px;
  border-right: 1px solid var(--ws-border);
  background: var(--ws-card);
  overflow: auto;
}

.tb-nav-item {
  gap: 4px;
}

.tb-nav-row {
  display: flex;
  align-items: center;
  gap: 7px;
}

.tb-nav-row strong {
  font-size: 12.5px;
  font-weight: 600;
}

.tb-main {
  min-width: 0;
}

.tb-section {
  display: flex;
  flex-direction: column;
  gap: 11px;
}

.tb-row {
  display: flex;
  align-items: center;
  gap: 8px;
}

.tb-grow {
  flex: 1;
  min-width: 0;
}

.tb-preset-row {
  display: flex;
  align-items: center;
  gap: 7px;
  flex-wrap: wrap;
}

.tb-tall {
  min-height: 300px;
}

.tb-clock-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 10px;
}

.tb-kv-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(210px, 1fr));
  gap: 9px;
}

.tb-big {
  font-size: 15px;
  font-variant-numeric: tabular-nums;
}

.tb-highlight {
  max-height: 160px;
}

.tb-mark {
  background: var(--ws-accent-soft);
  color: var(--ws-accent);
  border-radius: 3px;
  padding: 0 2px;
}

@media (max-width: 820px) {
  .tb-shell {
    grid-template-columns: 1fr;
    grid-template-rows: auto minmax(0, 1fr);
  }
  .tb-nav {
    flex-direction: row;
    border-right: 0;
    border-bottom: 1px solid var(--ws-border);
    padding: 10px 12px;
  }
  .tb-nav-item {
    width: auto;
    flex-shrink: 0;
  }
  .tb-nav-item small {
    display: none;
  }
  .tb-clock-grid {
    grid-template-columns: 1fr;
  }
}
</style>
