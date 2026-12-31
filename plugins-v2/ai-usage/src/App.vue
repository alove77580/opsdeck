<script setup lang="ts">
// 作者：Lethe；创建日期：2026-12-12。
// 2026-12-23：支持 Sub2API Antigravity 多窗口（G·5h/G·周/C·5h/C·周）、Claude/Codex 官方只读查询与 HTTP/HTTPS/SOCKS5/SOCKS5H 代理协议。
import { computed, onMounted, onUnmounted, reactive, ref } from 'vue'
import Icon from '../../shared/Icon.vue'
import PluginWindowChrome from '../../shared/PluginWindowChrome.vue'
import { invoke, type PrimaryGroupMode, type ProviderType, type ProxyProtocol, type UsageWindowItem } from './engine'

const host = (window as any).opsdeckPlugin
const props = { windowId: new URLSearchParams(location.search).get('window') || 'usage' }

const view = ref<'usage' | 'settings'>(props.windowId === 'settings' ? 'settings' : 'usage')
const floating = computed(() => props.windowId === 'floating')
const floatingEnabled = computed(() => Boolean(snap.value?.floatingEnabled))
const collapsed = ref(false)
const edgeHidden = ref(false)
const dockEdge = ref('')
const busy = ref(false)
const floatingBusy = ref(false)
const testing = ref(false)
const message = ref('')
const error = ref('')
const snap = ref<any>(null)
const accounts = ref<Array<{ id: number; name: string; platform: string }>>([])

const form = reactive({
  enabled: true,
  provider: 'sub2api' as ProviderType,
  baseUrl: '',
  key: '',
  accountId: 0,
  accountName: '',
  primaryGroup: 'auto' as PrimaryGroupMode,
  intervalMinutes: 30,
  alertEnabled: true,
  alertThreshold: 85,
  proxyProtocol: 'direct' as ProxyProtocol,
  proxyHost: '',
  proxyPort: 7890,
  proxyUsername: '',
  proxyPassword: ''
})

const providerOptions: Array<{ value: ProviderType; label: string }> = [
  { value: 'sub2api', label: 'Sub2API 面板' },
  { value: 'claude-oauth', label: 'Claude 官方' },
  { value: 'codex-oauth', label: 'Codex 官方' }
]

const protocolOptions: Array<{ value: ProxyProtocol; label: string }> = [
  { value: 'direct', label: '直连（不使用代理）' },
  { value: 'http', label: 'HTTP' },
  { value: 'https', label: 'HTTPS' },
  { value: 'socks5', label: 'SOCKS5' },
  { value: 'socks5h', label: 'SOCKS5H（远程 DNS）' }
]

const primaryGroupOptions: Array<{ value: PrimaryGroupMode; label: string }> = [
  { value: 'auto', label: '自动优选' },
  { value: 'gemini', label: 'Gemini (G)' },
  { value: '3p', label: 'Claude·GPT (C)' }
]

const allWindows = computed<UsageWindowItem[]>(() => {
  const list = snap.value?.data?.windows
  if (Array.isArray(list) && list.length) return list
  const out: UsageWindowItem[] = []
  if (snap.value?.data?.fiveHour) {
    out.push({ id: 'fiveHour', group: 'default', label: '5 小时配额', shortLabel: '5h', ringLabel: '5 小时', slot: 'five', ...snap.value.data.fiveHour })
  }
  if (snap.value?.data?.sevenDay) {
    out.push({ id: 'sevenDay', group: 'default', label: '7 天配额', shortLabel: '7d', ringLabel: '7 天', slot: 'seven', ...snap.value.data.sevenDay })
  }
  return out
})

const primaryPair = computed<[UsageWindowItem | null, UsageWindowItem | null]>(() => {
  const pair = snap.value?.data?.primaryPair
  if (Array.isArray(pair) && (pair[0] || pair[1])) return [pair[0] || null, pair[1] || null]
  return [allWindows.value[0] || null, allWindows.value[1] || null]
})

const slotA = computed(() => primaryPair.value[0])
const slotB = computed(() => primaryPair.value[1])
const fivePct = computed(() => {
  const raw = slotA.value?.percent
  if (raw == null) return null
  const v = Number(raw)
  return Number.isFinite(v) ? Math.max(0, Math.min(100, Math.round(v * 10) / 10)) : null
})
const sevenPct = computed(() => {
  const raw = slotB.value?.percent
  if (raw == null) return null
  const v = Number(raw)
  return Number.isFinite(v) ? Math.max(0, Math.min(100, Math.round(v * 10) / 10)) : null
})
const slotAShort = computed(() => slotA.value?.shortLabel || '5h')
const slotBShort = computed(() => slotB.value?.shortLabel || '7d')
const slotARing = computed(() => slotA.value?.ringLabel || '5 小时')
const slotBRing = computed(() => slotB.value?.ringLabel || '7 天')
const isEdgeHorizontal = computed(() => dockEdge.value === 'top' || dockEdge.value === 'bottom')
const isMultiWindow = computed(() => allWindows.value.length > 2)

const providerLabel = computed(() => {
  const p = snap.value?.provider || form.provider
  if (p === 'claude-oauth') return 'Claude 官方'
  if (p === 'codex-oauth') return 'Codex 官方'
  return 'Sub2API 面板'
})

const proxyBadge = computed(() => {
  const p = snap.value?.proxy?.protocol || 'direct'
  if (p === 'direct') {
    const isHttp = String(snap.value?.baseUrl || '').startsWith('http://')
    return isHttp ? 'HTTP 直连' : 'HTTPS 直连'
  }
  return `${String(p).toUpperCase()} 代理`
})

const creditsSummary = computed(() => {
  const list = snap.value?.data?.credits
  if (!Array.isArray(list) || !list.length) return ''
  return list.slice(0, 2).map((c: any) => `${Number(c.amount || 0).toFixed(2)}`).join(' / ')
})

const summaryStats = computed(() => {
  const sum = snap.value?.data?.summary
  if (!sum) return null
  const hasAny = sum.requests != null || sum.cost != null || sum.tokens != null
  return hasAny ? sum : null
})

function shortPct(v: number | null) {
  return v != null ? `${Math.round(v)}%` : '—'
}

function ringNum(v: number | null) {
  return v != null ? String(Math.round(v)) : '—'
}

function miniDash(v: number | null) {
  if (v == null) return '0 100'
  // 0% 时保留极细顶部光点，直观区分“已连接为 0%”与“暂无数据”。
  if (v <= 0) return '0.6 99.4'
  return `${Math.min(100, v)} ${Math.max(0, 100 - v)}`
}

function miniStroke(slot: 'five' | 'seven', v: number | null, prefix: string) {
  const tone = toneOf(v)
  if (tone === 'danger') return `url(#${prefix}-danger-grad)`
  if (tone === 'warning') return `url(#${prefix}-warn-grad)`
  return `url(#${prefix}-${slot}-grad)`
}

async function floatOp(op: 'move-by' | 'close' | 'set-size' | 'drag-start' | 'drag-end' | 'reveal' | 'floating-state', extra: Record<string, any> = {}) {
  try {
    return await host.window.control(op, extra)
  } catch {
    if (op === 'close') window.close()
  }
}

// 透明无边框悬浮窗使用纯指针捕获 + 物理像素增量移动，规避 Windows WebView2 start_dragging 卡死问题
let dragging = false
let lastScreenX = 0
let lastScreenY = 0
let pendingDx = 0
let pendingDy = 0
let dragSending = false
let dragEnding = false
let dragStarted: Promise<any> = Promise.resolve()

function flushMove() {
  if (dragSending) return
  if (pendingDx === 0 && pendingDy === 0) {
    if (dragEnding) {
      dragEnding = false
      void dragStarted.then(() => floatOp('drag-end'))
    }
    return
  }
  const dx = pendingDx
  const dy = pendingDy
  pendingDx = 0
  pendingDy = 0
  dragSending = true
  void dragStarted.then(() => floatOp('move-by', { dx, dy })).finally(() => {
    dragSending = false
    flushMove()
  })
}

function onFloatPointerDown(e: PointerEvent) {
  if (e.button !== 0) return
  dragging = true
  dragEnding = false
  dragStarted = floatOp('drag-start')
  lastScreenX = e.screenX
  lastScreenY = e.screenY
  try { (e.currentTarget as HTMLElement)?.setPointerCapture(e.pointerId) } catch { /* 忽略 */ }
}

function onFloatPointerMove(e: PointerEvent) {
  if (!dragging) return
  const dpr = window.devicePixelRatio || 1
  const dx = Math.round((e.screenX - lastScreenX) * dpr)
  const dy = Math.round((e.screenY - lastScreenY) * dpr)
  if (dx === 0 && dy === 0) return
  lastScreenX = e.screenX
  lastScreenY = e.screenY
  pendingDx += dx
  pendingDy += dy
  flushMove()
}

function onFloatPointerUp(e: PointerEvent) {
  if (!dragging) return
  dragging = false
  dragEnding = true
  flushMove()
  try { (e.currentTarget as HTMLElement)?.releasePointerCapture(e.pointerId) } catch { /* 忽略 */ }
}

function syncFloatingState(event: Event) {
  const state = (event as CustomEvent).detail
  edgeHidden.value = state?.hidden === true
  dockEdge.value = state?.edge || ''
}

function finishFloatDrag() {
  if (!dragging) return
  dragging = false
  dragEnding = true
  flushMove()
}

async function toggleCollapse() {
  collapsed.value = !collapsed.value
  await floatOp('set-size', collapsed.value ? { width: 204, height: 38 } : { width: 352, height: 116 })
}

function hydrate(data: any, syncForm = true) {
  snap.value = data
  error.value = data?.error || ''
  if (!syncForm) return
  form.enabled = Boolean(data?.enabled)
  form.provider = (data?.provider === 'claude-oauth' || data?.provider === 'codex-oauth') ? data.provider : 'sub2api'
  form.baseUrl = data?.baseUrl || ''
  form.accountId = Number(data?.accountId) || 0
  form.accountName = data?.accountName || ''
  form.primaryGroup = (data?.primaryGroup === 'gemini' || data?.primaryGroup === '3p') ? data.primaryGroup : 'auto'
  form.intervalMinutes = Number(data?.intervalMinutes ?? 30)
  form.alertEnabled = data?.alertEnabled !== false
  form.alertThreshold = Number(data?.alertThreshold ?? 85)
  form.proxyProtocol = ['http', 'https', 'socks5', 'socks5h'].includes(data?.proxy?.protocol) ? data.proxy.protocol : 'direct'
  form.proxyHost = data?.proxy?.host || ''
  form.proxyPort = Number(data?.proxy?.port) || 7890
  form.proxyUsername = data?.proxy?.username || ''
}

function proxyPayload() {
  return {
    protocol: form.proxyProtocol,
    host: form.proxyHost.trim(),
    port: Number(form.proxyPort) || 0,
    username: form.proxyUsername.trim()
  }
}

let stateLoading = false
let disposed = false
let refreshTimer: ReturnType<typeof setInterval> | undefined
let floatingWatchTimer: ReturnType<typeof setInterval> | undefined
async function load() {
  if (stateLoading || disposed) return
  stateLoading = true
  try {
    const res = await invoke('ready')
    if (!disposed) hydrate(res, snap.value === null)
  } catch (e) {
    if (!disposed) error.value = (e as Error).message
  } finally {
    stateLoading = false
  }
}

async function refreshUsage() {
  if (busy.value) return
  busy.value = true
  error.value = ''
  message.value = ''
  try {
    const res = await invoke('usage-refresh')
    hydrate(res, false)
    message.value = res?.enabled ? '用量已刷新' : '请先配置并启用 AI 用量服务'
  } catch (e) {
    error.value = (e as Error).message
  } finally {
    busy.value = false
  }
}

async function testConn() {
  if (testing.value) return
  testing.value = true
  error.value = ''
  message.value = ''
  try {
    const res = await invoke('usage-test', {
      provider: form.provider,
      baseUrl: form.baseUrl,
      key: form.key,
      accountId: form.accountId,
      accountName: form.accountName,
      proxy: proxyPayload(),
      proxyPassword: form.proxyPassword
    })
    if (form.provider === 'sub2api') {
      accounts.value = res.accounts || []
      if (!accounts.value.some(a => a.id === form.accountId) && accounts.value.length) {
        form.accountId = accounts.value[0].id
        form.accountName = accounts.value[0].name
      }
      message.value = `连接成功，已读取 ${accounts.value.length} 个账号`
    } else {
      message.value = `官方接口验证成功，识别到 ${res.windowCount || 0} 个配额窗口${res.plan ? `（${res.plan}）` : ''}`
    }
  } catch (e) {
    error.value = (e as Error).message
  } finally {
    testing.value = false
  }
}

async function save() {
  if (busy.value) return
  busy.value = true
  error.value = ''
  message.value = ''
  try {
    if (form.provider === 'sub2api') {
      const chosen = accounts.value.find(a => a.id === form.accountId)
      if (chosen) form.accountName = chosen.name
    }
    const res = await invoke('usage-save', {
      enabled: true,
      provider: form.provider,
      baseUrl: form.baseUrl,
      key: form.key,
      accountId: form.accountId,
      accountName: form.accountName,
      primaryGroup: form.primaryGroup,
      intervalMinutes: form.intervalMinutes,
      alertEnabled: form.alertEnabled,
      alertThreshold: form.alertThreshold,
      proxy: proxyPayload(),
      proxyPassword: form.proxyPassword
    })
    hydrate(res)
    form.key = ''
    form.proxyPassword = ''
    message.value = '配置已保存并同步到托盘'
    view.value = 'usage'
  } catch (e) {
    error.value = (e as Error).message
  } finally {
    busy.value = false
  }
}

async function clearConfig() {
  busy.value = true
  error.value = ''
  try {
    const res = await invoke('usage-clear')
    hydrate(res)
    accounts.value = []
    form.key = ''
    form.proxyPassword = ''
    message.value = '已清除本机配置'
  } catch (e) {
    error.value = (e as Error).message
  } finally {
    busy.value = false
  }
}

async function toggleFloating() {
  if (floatingBusy.value || snap.value === null) return
  floatingBusy.value = true
  error.value = ''
  message.value = ''
  const next = !floatingEnabled.value
  try {
    const res = await invoke('floating-set', { enabled: next })
    hydrate(res, false)
    if (next) {
      let bgEnabled = true
      try {
        const bg = await host?.background?.status?.()
        if (bg && bg.enabled === false) bgEnabled = false
      } catch {
        // 旧版宿主不支持读取后台状态时忽略提示。
      }
      message.value = bgEnabled
        ? '已开启悬浮窗，下次启动客户端将自动打开'
        : '已开启悬浮窗（如需启动时自动打开，请在插件市场开启后台常驻）'
    } else {
      message.value = '已关闭悬浮窗及启动自启'
    }
  } catch (e) {
    error.value = (e as Error).message
  } finally {
    floatingBusy.value = false
  }
}

let closingFloating = false
async function closeFloating() {
  if (closingFloating) return
  closingFloating = true
  try {
    const res = await invoke('floating-set', { enabled: false })
    hydrate(res, false)
  } catch {
    // 即使写入状态失败，仍继续关闭悬浮窗避免卡在桌面。
  }
  await floatOp('close')
}

async function checkFloatingEnabled() {
  if (!floating.value || disposed || closingFloating) return
  try {
    const cfg = await host?.storage?.get?.('config')
    if (cfg && cfg.floatingEnabled === false) {
      closingFloating = true
      await floatOp('close')
    }
  } catch {
    // 读取暂不可用时不误关悬浮窗。
  }
}

function fmtPercent(v: any) {
  if (v == null || !Number.isFinite(Number(v))) return '暂无'
  return `${Math.round(Number(v) * 10) / 10}%`
}

function fmtTokens(v: any) {
  if (v == null || !Number.isFinite(Number(v))) return '—'
  const n = Number(v)
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`
  if (n >= 1e3) return `${(n / 1e3).toFixed(1)}K`
  return String(Math.round(n))
}

function toneOf(v: any) {
  if (v == null || !Number.isFinite(Number(v))) return 'unknown'
  const n = Number(v)
  return n >= 90 ? 'danger' : n >= 75 ? 'warning' : 'normal'
}

function remainText(resetsAt?: string | null) {
  if (!resetsAt) return '未提供重置时间'
  const ms = Date.parse(resetsAt) - Date.now()
  if (!Number.isFinite(ms)) return ''
  if (ms <= 0) return '即将重置'
  const mins = Math.ceil(ms / 60000)
  if (mins >= 1440) return `${Math.floor(mins / 1440)}天 ${Math.floor((mins % 1440) / 60)}小时后重置`
  if (mins >= 60) return `${Math.floor(mins / 60)}小时 ${mins % 60}分后重置`
  return `${mins}分钟后重置`
}

onMounted(() => {
  void load()
  window.addEventListener('yunduo:plugin-refresh', load)
  refreshTimer = setInterval(load, 5000)
  if (floating.value) {
    window.addEventListener('yunduo:floating-state', syncFloatingState)
    window.addEventListener('blur', finishFloatDrag)
    floatingWatchTimer = setInterval(() => { void checkFloatingEnabled() }, 1000)
    void floatOp('floating-state').then(state => {
      if (!disposed && state) syncFloatingState(new CustomEvent('yunduo:floating-state', { detail: state }))
    })
  }
})
onUnmounted(() => {
  disposed = true
  clearInterval(refreshTimer)
  clearInterval(floatingWatchTimer)
  window.removeEventListener('yunduo:plugin-refresh', load)
  window.removeEventListener('yunduo:floating-state', syncFloatingState)
  window.removeEventListener('blur', finishFloatDrag)
  finishFloatDrag()
})
</script>

<template>
  <!-- 贴边自动缩小态：精致迷你双环琉璃停靠标签 -->
  <button
    v-if="floating && edgeHidden"
    class="ai-dock-tab"
    :class="{ horizontal: isEdgeHorizontal }"
    :data-edge="dockEdge || 'right'"
    :title="`${slotAShort} ${shortPct(fivePct)} · ${slotBShort} ${shortPct(sevenPct)}（移入展开）`"
    aria-label="展开 AI 用量悬浮窗"
    @mouseenter="floatOp('reveal')"
    @focus="floatOp('reveal')"
    @click="floatOp('reveal')"
  >
    <svg class="ai-dock-defs" width="0" height="0" aria-hidden="true">
      <defs>
        <linearGradient id="dock-five-grad" x1="0" y1="0" x2="1" y2="1">
          <stop stop-color="#c4b5fd" />
          <stop offset="0.55" stop-color="#5debff" />
          <stop offset="1" stop-color="#818cf8" />
        </linearGradient>
        <linearGradient id="dock-seven-grad" x1="0" y1="0" x2="1" y2="1">
          <stop stop-color="#6ee7b7" />
          <stop offset="0.55" stop-color="#2dd4bf" />
          <stop offset="1" stop-color="#7dd3fc" />
        </linearGradient>
        <linearGradient id="dock-warn-grad" x1="0" y1="0" x2="1" y2="1">
          <stop stop-color="#fde047" />
          <stop offset="1" stop-color="#f59e0b" />
        </linearGradient>
        <linearGradient id="dock-danger-grad" x1="0" y1="0" x2="1" y2="1">
          <stop stop-color="#fda4af" />
          <stop offset="1" stop-color="#ef4444" />
        </linearGradient>
      </defs>
    </svg>
    <span class="ai-dock-grip" aria-hidden="true"></span>

    <template v-if="isEdgeHorizontal">
      <div class="ai-dock-h-item five" :data-tone="toneOf(fivePct)">
        <svg class="ai-mini-ring" viewBox="0 0 28 28" aria-hidden="true">
          <circle class="track" cx="14" cy="14" r="11" />
          <circle v-if="fivePct != null" class="glow" cx="14" cy="14" r="11" pathLength="100" :stroke="miniStroke('five', fivePct, 'dock')" :stroke-dasharray="miniDash(fivePct)" />
          <circle v-if="fivePct != null" class="arc" cx="14" cy="14" r="11" pathLength="100" :stroke="miniStroke('five', fivePct, 'dock')" :stroke-dasharray="miniDash(fivePct)" />
        </svg>
        <span class="ai-dock-h-tag">{{ slotAShort }}</span>
        <strong class="ai-dock-h-val">{{ ringNum(fivePct) }}<small v-if="fivePct != null">%</small></strong>
      </div>
      <span class="ai-dock-sep" aria-hidden="true"></span>
      <div class="ai-dock-h-item seven" :data-tone="toneOf(sevenPct)">
        <svg class="ai-mini-ring" viewBox="0 0 28 28" aria-hidden="true">
          <circle class="track" cx="14" cy="14" r="11" />
          <circle v-if="sevenPct != null" class="glow" cx="14" cy="14" r="11" pathLength="100" :stroke="miniStroke('seven', sevenPct, 'dock')" :stroke-dasharray="miniDash(sevenPct)" />
          <circle v-if="sevenPct != null" class="arc" cx="14" cy="14" r="11" pathLength="100" :stroke="miniStroke('seven', sevenPct, 'dock')" :stroke-dasharray="miniDash(sevenPct)" />
        </svg>
        <span class="ai-dock-h-tag">{{ slotBShort }}</span>
        <strong class="ai-dock-h-val">{{ ringNum(sevenPct) }}<small v-if="sevenPct != null">%</small></strong>
      </div>
    </template>

    <template v-else>
      <div class="ai-dock-v-ring five" :data-tone="toneOf(fivePct)">
        <svg viewBox="0 0 46 46" aria-hidden="true">
          <circle class="track" cx="23" cy="23" r="19" />
          <circle v-if="fivePct != null" class="glow" cx="23" cy="23" r="19" pathLength="100" :stroke="miniStroke('five', fivePct, 'dock')" :stroke-dasharray="miniDash(fivePct)" />
          <circle v-if="fivePct != null" class="arc" cx="23" cy="23" r="19" pathLength="100" :stroke="miniStroke('five', fivePct, 'dock')" :stroke-dasharray="miniDash(fivePct)" />
        </svg>
        <div class="ai-dock-v-copy">
          <span class="ai-dock-v-tag">{{ slotAShort }}</span>
          <strong class="ai-dock-v-val">{{ ringNum(fivePct) }}<small v-if="fivePct != null">%</small></strong>
        </div>
      </div>
      <span class="ai-dock-sep" aria-hidden="true"></span>
      <div class="ai-dock-v-ring seven" :data-tone="toneOf(sevenPct)">
        <svg viewBox="0 0 46 46" aria-hidden="true">
          <circle class="track" cx="23" cy="23" r="19" />
          <circle v-if="sevenPct != null" class="glow" cx="23" cy="23" r="19" pathLength="100" :stroke="miniStroke('seven', sevenPct, 'dock')" :stroke-dasharray="miniDash(sevenPct)" />
          <circle v-if="sevenPct != null" class="arc" cx="23" cy="23" r="19" pathLength="100" :stroke="miniStroke('seven', sevenPct, 'dock')" :stroke-dasharray="miniDash(sevenPct)" />
        </svg>
        <div class="ai-dock-v-copy">
          <span class="ai-dock-v-tag">{{ slotBShort }}</span>
          <strong class="ai-dock-v-val">{{ ringNum(sevenPct) }}<small v-if="sevenPct != null">%</small></strong>
        </div>
      </div>
    </template>
  </button>

  <!-- 手动折叠迷你胶囊 -->
  <div
    v-else-if="floating && collapsed"
    class="ai-dock-pill"
    title="按住拖动 · 双击或点击右侧展开双环悬浮窗"
    @pointerdown="onFloatPointerDown"
    @pointermove="onFloatPointerMove"
    @pointerup="onFloatPointerUp"
    @pointercancel="onFloatPointerUp"
    @lostpointercapture="finishFloatDrag"
    @dblclick="toggleCollapse()"
  >
    <svg class="ai-dock-defs" width="0" height="0" aria-hidden="true">
      <defs>
        <linearGradient id="pill-five-grad" x1="0" y1="0" x2="1" y2="1">
          <stop stop-color="#c4b5fd" />
          <stop offset="0.55" stop-color="#5debff" />
          <stop offset="1" stop-color="#818cf8" />
        </linearGradient>
        <linearGradient id="pill-seven-grad" x1="0" y1="0" x2="1" y2="1">
          <stop stop-color="#6ee7b7" />
          <stop offset="0.55" stop-color="#2dd4bf" />
          <stop offset="1" stop-color="#7dd3fc" />
        </linearGradient>
        <linearGradient id="pill-warn-grad" x1="0" y1="0" x2="1" y2="1">
          <stop stop-color="#fde047" />
          <stop offset="1" stop-color="#f59e0b" />
        </linearGradient>
        <linearGradient id="pill-danger-grad" x1="0" y1="0" x2="1" y2="1">
          <stop stop-color="#fda4af" />
          <stop offset="1" stop-color="#ef4444" />
        </linearGradient>
      </defs>
    </svg>
    <div class="ai-dock-h-item five" :data-tone="toneOf(fivePct)">
      <svg class="ai-mini-ring" viewBox="0 0 28 28" aria-hidden="true">
        <circle class="track" cx="14" cy="14" r="11" />
        <circle v-if="fivePct != null" class="glow" cx="14" cy="14" r="11" pathLength="100" :stroke="miniStroke('five', fivePct, 'pill')" :stroke-dasharray="miniDash(fivePct)" />
        <circle v-if="fivePct != null" class="arc" cx="14" cy="14" r="11" pathLength="100" :stroke="miniStroke('five', fivePct, 'pill')" :stroke-dasharray="miniDash(fivePct)" />
      </svg>
      <span class="ai-dock-h-tag">{{ slotAShort }}</span>
      <strong class="ai-dock-h-val">{{ ringNum(fivePct) }}<small v-if="fivePct != null">%</small></strong>
    </div>
    <span class="ai-dock-sep" aria-hidden="true"></span>
    <div class="ai-dock-h-item seven" :data-tone="toneOf(sevenPct)">
      <svg class="ai-mini-ring" viewBox="0 0 28 28" aria-hidden="true">
        <circle class="track" cx="14" cy="14" r="11" />
        <circle v-if="sevenPct != null" class="glow" cx="14" cy="14" r="11" pathLength="100" :stroke="miniStroke('seven', sevenPct, 'pill')" :stroke-dasharray="miniDash(sevenPct)" />
        <circle v-if="sevenPct != null" class="arc" cx="14" cy="14" r="11" pathLength="100" :stroke="miniStroke('seven', sevenPct, 'pill')" :stroke-dasharray="miniDash(sevenPct)" />
      </svg>
      <span class="ai-dock-h-tag">{{ slotBShort }}</span>
      <strong class="ai-dock-h-val">{{ ringNum(sevenPct) }}<small v-if="sevenPct != null">%</small></strong>
    </div>
    <button type="button" class="ai-dock-expand" title="展开悬浮窗" @pointerdown.stop @click.stop="toggleCollapse()">
      <Icon name="chevron-left" :size="12" />
    </button>
  </div>

  <!-- 置顶双环悬浮窗 -->
  <main
    v-else-if="floating"
    class="ai-float-panel ws-refined-float"
    aria-label="AI 用量悬浮窗"
    @pointerdown="onFloatPointerDown"
    @pointermove="onFloatPointerMove"
    @pointerup="onFloatPointerUp"
    @pointercancel="onFloatPointerUp"
    @lostpointercapture="finishFloatDrag"
  >
    <svg class="ai-dock-defs" width="0" height="0" aria-hidden="true">
      <defs>
        <linearGradient id="rust-five-grad" x1="0" y1="0" x2="1" y2="1">
          <stop stop-color="#c4b5fd" />
          <stop offset="0.55" stop-color="#5debff" />
          <stop offset="1" stop-color="#818cf8" />
        </linearGradient>
        <linearGradient id="rust-seven-grad" x1="0" y1="0" x2="1" y2="1">
          <stop stop-color="#6ee7b7" />
          <stop offset="0.55" stop-color="#2dd4bf" />
          <stop offset="1" stop-color="#7dd3fc" />
        </linearGradient>
        <linearGradient id="rust-warn-grad" x1="0" y1="0" x2="1" y2="1">
          <stop stop-color="#fde047" />
          <stop offset="1" stop-color="#f59e0b" />
        </linearGradient>
        <linearGradient id="rust-danger-grad" x1="0" y1="0" x2="1" y2="1">
          <stop stop-color="#fda4af" />
          <stop offset="1" stop-color="#ef4444" />
        </linearGradient>
      </defs>
    </svg>
    <div class="ai-float-brand" aria-hidden="true">
      <i></i><i></i><b>AI</b>
    </div>
    <div class="ai-float-divider" aria-hidden="true"></div>

    <section class="ai-float-meter five" :data-tone="toneOf(fivePct)" role="progressbar" :aria-label="slotARing" :aria-valuenow="fivePct ?? 0" aria-valuemin="0" aria-valuemax="100">
      <svg viewBox="0 0 100 100" aria-hidden="true">
        <circle class="track" cx="50" cy="50" r="43" />
        <circle v-if="fivePct != null" class="glow" cx="50" cy="50" r="43" pathLength="100" :stroke="miniStroke('five', fivePct, 'rust')" :stroke-dasharray="miniDash(fivePct)" />
        <circle v-if="fivePct != null" class="arc" cx="50" cy="50" r="43" pathLength="100" :stroke="miniStroke('five', fivePct, 'rust')" :stroke-dasharray="miniDash(fivePct)" />
      </svg>
      <div class="ai-float-reading">
        <span class="ai-float-label">{{ slotARing }}</span>
        <strong>
          <span>{{ fivePct != null ? Math.round(fivePct) : '—' }}</span>
          <small v-if="fivePct != null">%</small>
        </strong>
      </div>
    </section>

    <section class="ai-float-meter seven" :data-tone="toneOf(sevenPct)" role="progressbar" :aria-label="slotBRing" :aria-valuenow="sevenPct ?? 0" aria-valuemin="0" aria-valuemax="100">
      <svg viewBox="0 0 100 100" aria-hidden="true">
        <circle class="track" cx="50" cy="50" r="43" />
        <circle v-if="sevenPct != null" class="glow" cx="50" cy="50" r="43" pathLength="100" :stroke="miniStroke('seven', sevenPct, 'rust')" :stroke-dasharray="miniDash(sevenPct)" />
        <circle v-if="sevenPct != null" class="arc" cx="50" cy="50" r="43" pathLength="100" :stroke="miniStroke('seven', sevenPct, 'rust')" :stroke-dasharray="miniDash(sevenPct)" />
      </svg>
      <div class="ai-float-reading">
        <span class="ai-float-label">{{ slotBRing }}</span>
        <strong>
          <span>{{ sevenPct != null ? Math.round(sevenPct) : '—' }}</span>
          <small v-if="sevenPct != null">%</small>
        </strong>
      </div>
    </section>

    <div class="ai-float-actions" @pointerdown.stop>
      <button title="刷新用量" :disabled="busy" @click.stop="refreshUsage()">
        <Icon name="refresh" :size="12" />
      </button>
      <button title="收起为迷你用量条" @click.stop="toggleCollapse()">
        <Icon name="chevron-right" :size="12" />
      </button>
      <button title="打开 AI 用量主窗" @click.stop="invoke('open-window', { window: 'usage' })">
        <Icon name="settings" :size="12" />
      </button>
      <button class="close" title="关闭悬浮窗（同时关闭自启）" @click.stop="closeFloating()">×</button>
    </div>
  </main>

  <!-- WinShun 风格主窗 / 设置窗 -->
  <div v-else class="ws-ai-shell">
    <PluginWindowChrome
      plugin-id="cn.opsdeck.ai-usage"
      :window-id="props.windowId"
      title="AI 用量监控"
      :subtitle="snap?.accountName ? `${providerLabel} · ${snap.accountName}` : `${providerLabel} · 双环置顶悬浮窗`"
      icon="sparkles"
    />

    <div class="ws-ai-toolbar">
      <div class="ws-ai-seg" role="tablist" aria-label="视图切换">
        <button type="button" role="tab" :class="{ active: view === 'usage' }" :aria-selected="view === 'usage'" @click="view = 'usage'">
          用量总览
        </button>
        <button type="button" role="tab" :class="{ active: view === 'settings' }" :aria-selected="view === 'settings'" @click="view = 'settings'">
          连接设置
        </button>
      </div>
      <div class="ws-ai-toolbar-right">
        <button
          type="button"
          role="switch"
          class="ws-ai-switch toolbar-switch"
          :class="{ checked: floatingEnabled }"
          :aria-checked="floatingEnabled"
          :disabled="floatingBusy || snap === null"
          :title="floatingEnabled ? '已开启：每次启动自动打开悬浮窗，点击关闭' : '已关闭：点击打开悬浮窗并设为启动时自动打开'"
          @click="toggleFloating()"
        >
          <Icon name="sparkles" :size="13" />
          <span class="ws-ai-switch-label">悬浮窗</span>
          <span class="ws-ai-switch-track"><span class="ws-ai-switch-knob"></span></span>
        </button>
        <button type="button" class="ws-ai-btn primary" :disabled="busy" @click="refreshUsage()">
          <Icon name="refresh" :size="13" />
          <span>{{ busy ? '刷新中…' : '刷新' }}</span>
        </button>
      </div>
    </div>

    <main class="ws-ai-body">
      <div v-if="error" class="ws-ai-notice error" role="alert">{{ error }}</div>
      <div v-if="message" class="ws-ai-notice ok" role="status">{{ message }}</div>

      <!-- 用量总览（紧凑充实，告别底部大片空白） -->
      <template v-if="view === 'usage'">
        <div v-if="!snap?.enabled" class="ws-ai-empty">
          <span class="ws-ai-empty-icon"><Icon name="sparkles" :size="24" /></span>
          <h3>尚未配置 AI 用量服务</h3>
          <p>支持 Sub2API 面板（含 Antigravity 多窗口）、Claude 官方及 Codex 官方只读查询，并支持 HTTP / HTTPS / SOCKS5 / SOCKS5H 代理。</p>
          <button type="button" class="ws-ai-btn primary" @click="view = 'settings'">前往配置</button>
        </div>

        <template v-else>
          <!-- 状态摘要条 -->
          <section class="ws-ai-summary">
            <div class="ws-ai-summary-left">
              <span class="ws-ai-dot" :class="{ ok: snap?.enabled && !error }"></span>
              <strong>{{ snap?.accountName || providerLabel }}</strong>
              <span class="ws-ai-tag">{{ providerLabel }}</span>
              <span class="ws-ai-tag subtle">{{ proxyBadge }}</span>
              <span v-if="snap?.data?.plan" class="ws-ai-tag subtle">{{ snap.data.plan }}</span>
            </div>
            <span v-if="snap?.updatedAt" class="ws-ai-summary-muted">
              每 {{ snap?.intervalMinutes || form.intervalMinutes }} 分钟 · 更新于 {{ new Date(snap.updatedAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit' }) }}
            </span>
          </section>

          <!-- 无窗口数据时的提示 -->
          <div v-if="!allWindows.length" class="ws-ai-card empty-inline">
            <strong>当前账号暂无可显示的配额窗口</strong>
            <small>若刚切换账号请点击右上角「刷新」；若为 Antigravity / 官方账号请确认数据源与代理连接正常。</small>
          </div>

          <!-- 自适应配额网格（2 窗口大双环 / 3-4 窗口紧凑 2×2） -->
          <div v-else class="ws-ai-grid" :class="{ multi: isMultiWindow }">
            <article v-for="w in allWindows" :key="w.id" class="ws-ai-card quota" :class="{ compact: isMultiWindow }">
              <div class="ws-ai-ring" :class="{ sm: isMultiWindow }" :data-tone="toneOf(w.percent)">
                <svg viewBox="0 0 80 80" aria-hidden="true">
                  <circle class="ws-ring-track" cx="40" cy="40" r="33" />
                  <circle
                    v-if="w.percent != null"
                    class="ws-ring-arc"
                    :class="w.slot"
                    cx="40"
                    cy="40"
                    r="33"
                    pathLength="100"
                    :stroke-dasharray="miniDash(w.percent)"
                  />
                </svg>
                <div class="ws-ring-num">
                  <strong>{{ w.percent != null ? Math.round(w.percent) : '—' }}</strong>
                  <small v-if="w.percent != null">%</small>
                </div>
              </div>
              <div class="ws-ai-quota-meta">
                <div class="ws-ai-quota-head">
                  <h3>{{ isMultiWindow ? w.shortLabel : w.label }}</h3>
                  <span class="ws-ai-pill" :data-tone="toneOf(w.percent)">{{ remainText(w.resetsAt) }}</span>
                </div>
                <div class="ws-ai-bar-track">
                  <span class="ws-ai-bar-fill" :class="w.slot" :data-tone="toneOf(w.percent)" :style="{ width: `${w.percent ?? 0}%` }"></span>
                </div>
                <dl v-if="!isMultiWindow" class="ws-ai-stats">
                  <div><dt>已用比例</dt><dd>{{ fmtPercent(w.percent) }}</dd></div>
                  <div><dt>请求数</dt><dd>{{ w.requests ?? '—' }}</dd></div>
                  <div><dt>预估费用</dt><dd>{{ w.cost != null ? `$${Number(w.cost).toFixed(2)}` : '—' }}</dd></div>
                </dl>
                <div v-else class="ws-ai-sub-label">
                  <span>{{ w.label }}</span>
                  <strong>{{ fmtPercent(w.percent) }}</strong>
                </div>
              </div>
            </article>
          </div>

          <!-- 底部监测与连接概览（消除图4底部大片空白） -->
          <section class="ws-ai-overview-card">
            <div class="ws-ai-overview-items">
              <div class="ws-ai-ov-item">
                <small>悬浮窗主环</small>
                <strong>{{ slotAShort }} / {{ slotBShort }}</strong>
              </div>
              <div class="ws-ai-ov-item">
                <small>告警阈值</small>
                <strong>{{ snap?.alertEnabled === false ? '已关闭' : `≥ ${snap?.alertThreshold ?? 85}%` }}</strong>
              </div>
              <div class="ws-ai-ov-item">
                <small>网络通道</small>
                <strong>{{ snap?.proxy?.protocol && snap.proxy.protocol !== 'direct' ? `${snap.proxy.protocol.toUpperCase()} · ${snap.proxy.host}:${snap.proxy.port}` : proxyBadge }}</strong>
              </div>
              <div v-if="summaryStats" class="ws-ai-ov-item">
                <small>{{ summaryStats.scope ? `${summaryStats.scope}统计` : '窗口统计' }}</small>
                <strong>{{ summaryStats.requests ?? 0 }} 次 · {{ fmtTokens(summaryStats.tokens) }} · ${{ Number(summaryStats.cost || 0).toFixed(2) }}</strong>
              </div>
              <div v-else-if="creditsSummary" class="ws-ai-ov-item">
                <small>额外额度</small>
                <strong>{{ creditsSummary }}</strong>
              </div>
              <div v-else class="ws-ai-ov-item">
                <small>刷新周期</small>
                <strong>每 {{ snap?.intervalMinutes || form.intervalMinutes }} 分钟</strong>
              </div>
            </div>
            <div class="ws-ai-ov-actions">
              <button type="button" class="ws-ai-link-btn" @click="view = 'settings'">调整配置</button>
            </div>
          </section>
        </template>
      </template>

      <!-- 连接设置（数据源 + 网络代理 + 刷新与告警） -->
      <div v-else class="ws-ai-settings-stack">
        <section class="ws-ai-section">
          <div class="ws-ai-section-head">
            <Icon name="globe" :size="14" />
            <span>数据源与认证</span>
          </div>
          <div class="ws-ai-card rows">
            <div class="ws-ai-row">
              <div class="ws-ai-row-copy">
                <strong>查询来源</strong>
                <small>兼容 Sub2API 面板及 Claude、Codex 官方只读查询</small>
              </div>
              <div class="ws-ai-seg sm" role="radiogroup" aria-label="查询来源">
                <button
                  v-for="opt in providerOptions"
                  :key="opt.value"
                  type="button"
                  :class="{ active: form.provider === opt.value }"
                  @click="form.provider = opt.value; error = ''; message = ''"
                >
                  {{ opt.label }}
                </button>
              </div>
            </div>

            <template v-if="form.provider === 'sub2api'">
              <div class="ws-ai-row">
                <div class="ws-ai-row-copy">
                  <strong>服务地址（HTTP / HTTPS）</strong>
                  <small>支持内网 HTTP 面板或公网 HTTPS 地址</small>
                </div>
                <input v-model.trim="form.baseUrl" class="ws-ai-input wide" placeholder="https://your-panel.example.com" />
              </div>

              <div class="ws-ai-row">
                <div class="ws-ai-row-copy">
                  <strong>管理员密钥（API Key）</strong>
                  <small>{{ snap?.hasKey && snap?.provider === 'sub2api' ? '已加密保存，留空则沿用原密钥' : '用于读取账号列表与多窗口配额' }}</small>
                </div>
                <div class="ws-ai-inline">
                  <input v-model.trim="form.key" class="ws-ai-input" type="password" placeholder="输入 x-api-key" />
                  <button type="button" class="ws-ai-btn" :disabled="testing" @click="testConn()">
                    {{ testing ? '检测中…' : '测试连接' }}
                  </button>
                </div>
              </div>

              <div v-if="accounts.length || form.accountId" class="ws-ai-row">
                <div class="ws-ai-row-copy">
                  <strong>监控账号</strong>
                  <small>完整支持 Standard 与 Antigravity（G·5h / G·周 / C·5h / C·周）</small>
                </div>
                <select v-if="accounts.length" v-model.number="form.accountId" class="ws-ai-input wide">
                  <option v-for="acc in accounts" :key="acc.id" :value="acc.id">
                    {{ acc.name }}（{{ acc.platform }} · #{{ acc.id }}）
                  </option>
                </select>
                <input v-else class="ws-ai-input wide" :value="`${form.accountName || '已选账号'} (#${form.accountId})`" disabled />
              </div>

              <div class="ws-ai-row">
                <div class="ws-ai-row-copy">
                  <strong>悬浮窗主显示分组</strong>
                  <small>多窗口账号在双环悬浮窗上优先显示哪一组</small>
                </div>
                <div class="ws-ai-seg sm">
                  <button
                    v-for="opt in primaryGroupOptions"
                    :key="opt.value"
                    type="button"
                    :class="{ active: form.primaryGroup === opt.value }"
                    @click="form.primaryGroup = opt.value"
                  >
                    {{ opt.label }}
                  </button>
                </div>
              </div>
            </template>

            <template v-else-if="form.provider === 'claude-oauth'">
              <div class="ws-ai-row">
                <div class="ws-ai-row-copy">
                  <strong>官方接口</strong>
                  <small>直连 api.anthropic.com/api/oauth/usage（只读查询，建议周期 ≥ 5 分钟）</small>
                </div>
                <span class="ws-ai-endpoint">HTTPS · OAuth</span>
              </div>
              <div class="ws-ai-row">
                <div class="ws-ai-row-copy">
                  <strong>OAuth Access Token</strong>
                  <small>{{ snap?.hasKey && snap?.provider === 'claude-oauth' ? '已加密保存，留空沿用' : '以 sk-ant-oat01- 开头的访问令牌，仅本机加密存储' }}</small>
                </div>
                <div class="ws-ai-inline">
                  <input v-model.trim="form.key" class="ws-ai-input" type="password" placeholder="粘贴 Access Token" />
                  <button type="button" class="ws-ai-btn" :disabled="testing" @click="testConn()">
                    {{ testing ? '验证中…' : '测试连接' }}
                  </button>
                </div>
              </div>
              <div class="ws-ai-row">
                <div class="ws-ai-row-copy">
                  <strong>备注名称</strong>
                  <small>用于在托盘与主窗中区分账号</small>
                </div>
                <input v-model.trim="form.accountName" class="ws-ai-input wide" placeholder="如：Claude Pro 主号" />
              </div>
            </template>

            <template v-else>
              <div class="ws-ai-row">
                <div class="ws-ai-row-copy">
                  <strong>官方接口</strong>
                  <small>只读请求 chatgpt.com/backend-api/wham/usage，绝不轮换 refresh_token</small>
                </div>
                <span class="ws-ai-endpoint">HTTPS · Codex</span>
              </div>
              <div class="ws-ai-row">
                <div class="ws-ai-row-copy">
                  <strong>Access Token</strong>
                  <small>{{ snap?.hasKey && snap?.provider === 'codex-oauth' ? '已加密保存，留空沿用' : '仅本机加密存储，不会改动本机 Codex CLI 登录状态' }}</small>
                </div>
                <div class="ws-ai-inline">
                  <input v-model.trim="form.key" class="ws-ai-input" type="password" placeholder="粘贴 Access Token" />
                  <button type="button" class="ws-ai-btn" :disabled="testing" @click="testConn()">
                    {{ testing ? '验证中…' : '测试连接' }}
                  </button>
                </div>
              </div>
              <div class="ws-ai-row">
                <div class="ws-ai-row-copy">
                  <strong>ChatGPT Account ID（可选）</strong>
                  <small>多工作空间账号可填写以指定查询对象</small>
                </div>
                <input v-model.trim="form.accountName" class="ws-ai-input wide" placeholder="留空或填写 account_id" />
              </div>
            </template>
          </div>
        </section>

        <!-- 网络与代理（HTTP / HTTPS / SOCKS5 / SOCKS5H） -->
        <section class="ws-ai-section">
          <div class="ws-ai-section-head">
            <Icon name="shield" :size="14" />
            <span>网络与代理协议</span>
          </div>
          <div class="ws-ai-card rows">
            <div class="ws-ai-row">
              <div class="ws-ai-row-copy">
                <strong>协议</strong>
                <small>直连或通过 HTTP / HTTPS / SOCKS5 / SOCKS5H（远程 DNS）代理请求</small>
              </div>
              <select v-model="form.proxyProtocol" class="ws-ai-input wide">
                <option v-for="opt in protocolOptions" :key="opt.value" :value="opt.value">{{ opt.label }}</option>
              </select>
            </div>

            <template v-if="form.proxyProtocol !== 'direct'">
              <div class="ws-ai-row">
                <div class="ws-ai-row-copy">
                  <strong>代理主机与端口</strong>
                  <small>不含协议头（如 127.0.0.1 与 7890）</small>
                </div>
                <div class="ws-ai-inline">
                  <input v-model.trim="form.proxyHost" class="ws-ai-input" placeholder="127.0.0.1" />
                  <input v-model.number="form.proxyPort" class="ws-ai-input num" type="number" min="1" max="65535" placeholder="7890" />
                </div>
              </div>
              <div class="ws-ai-row">
                <div class="ws-ai-row-copy">
                  <strong>代理认证（可选）</strong>
                  <small>{{ snap?.hasProxyPassword ? '密码已加密保存，留空沿用' : '无认证代理请保持留空' }}</small>
                </div>
                <div class="ws-ai-inline">
                  <input v-model.trim="form.proxyUsername" class="ws-ai-input short" placeholder="用户名" />
                  <input v-model="form.proxyPassword" class="ws-ai-input short" type="password" placeholder="密码" />
                </div>
              </div>
            </template>
          </div>
        </section>

        <section class="ws-ai-section">
          <div class="ws-ai-section-head">
            <Icon name="bell" :size="14" />
            <span>刷新与告警</span>
          </div>
          <div class="ws-ai-card rows">
            <div class="ws-ai-row">
              <div class="ws-ai-row-copy">
                <strong>自动刷新周期</strong>
                <small>后台定时拉取配额的间隔（1–1440 分钟；官方接口建议 ≥ 5）</small>
              </div>
              <div class="ws-ai-num-wrap">
                <input v-model.number="form.intervalMinutes" class="ws-ai-input num" type="number" min="1" max="1440" />
                <span>分钟</span>
              </div>
            </div>

            <div class="ws-ai-row">
              <div class="ws-ai-row-copy">
                <strong>超阈值系统告警</strong>
                <small>任一配额窗口达到设定百分比时发送桌面提醒</small>
              </div>
              <button
                type="button"
                role="switch"
                class="ws-ai-switch"
                :class="{ checked: form.alertEnabled }"
                :aria-checked="form.alertEnabled"
                @click="form.alertEnabled = !form.alertEnabled"
              >
                <span class="ws-ai-switch-word">{{ form.alertEnabled ? '开' : '关' }}</span>
                <span class="ws-ai-switch-track"><span class="ws-ai-switch-knob"></span></span>
              </button>
            </div>

            <div class="ws-ai-row" :class="{ dimmed: !form.alertEnabled }">
              <div class="ws-ai-row-copy">
                <strong>告警阈值</strong>
                <small>建议设为 80%–90%，提前预留切换缓冲</small>
              </div>
              <div class="ws-ai-num-wrap">
                <input v-model.number="form.alertThreshold" class="ws-ai-input num" type="number" min="50" max="99" :disabled="!form.alertEnabled" />
                <span>%</span>
              </div>
            </div>
          </div>
        </section>

        <footer class="ws-ai-form-foot">
          <button type="button" class="ws-ai-danger-link" :disabled="busy" @click="clearConfig()">清除本机配置</button>
          <button type="button" class="ws-ai-btn primary" :disabled="busy" @click="save()">
            {{ busy ? '保存中…' : '保存并启用' }}
          </button>
        </footer>
      </div>
    </main>
  </div>
</template>

<style scoped>
/* ===== 贴边自动缩小态：迷你双环琉璃停靠标签 ===== */
.ai-dock-defs {
  position: absolute;
  width: 0;
  height: 0;
  overflow: hidden;
  pointer-events: none;
}

.ai-dock-tab {
  position: relative;
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 6px;
  width: 100vw;
  height: 100vh;
  padding: 8px 6px;
  border: 1px solid transparent;
  border-radius: 16px;
  background:
    radial-gradient(ellipse at 30% 4%, rgba(139, 124, 255, 0.28), transparent 60%),
    radial-gradient(ellipse at 30% 96%, rgba(45, 212, 191, 0.24), transparent 60%),
    linear-gradient(168deg, rgba(22, 32, 58, 0.95), rgba(15, 22, 40, 0.96) 52%, rgba(18, 30, 50, 0.95)) padding-box,
    linear-gradient(168deg, rgba(189, 157, 255, 0.72), rgba(95, 228, 255, 0.46) 48%, rgba(118, 255, 193, 0.62)) border-box;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.16), inset 0 -1px 0 rgba(167, 139, 250, 0.12);
  color: #f4f7ff;
  cursor: pointer;
  transition: filter 160ms ease, background 160ms ease;
}
.ai-dock-tab:hover {
  filter: brightness(1.08);
  background:
    radial-gradient(ellipse at 30% 4%, rgba(139, 124, 255, 0.36), transparent 62%),
    radial-gradient(ellipse at 30% 96%, rgba(45, 212, 191, 0.3), transparent 62%),
    linear-gradient(168deg, rgba(26, 39, 70, 0.96), rgba(18, 27, 48, 0.97) 52%, rgba(22, 37, 60, 0.96)) padding-box,
    linear-gradient(168deg, rgba(202, 178, 255, 0.9), rgba(125, 236, 255, 0.68) 48%, rgba(134, 255, 206, 0.8)) border-box;
}
.ai-dock-tab:focus-visible { outline: 2px solid #7de8ff; outline-offset: -2px; }
.ai-dock-tab[data-edge="right"] { border-right: 0; border-radius: 17px 0 0 17px; padding-right: 9px; padding-left: 7px; }
.ai-dock-tab[data-edge="left"] { border-left: 0; border-radius: 0 17px 17px 0; padding-left: 9px; padding-right: 7px; }
.ai-dock-tab[data-edge="top"] { border-top: 0; border-radius: 0 0 14px 14px; padding-top: 4px; }
.ai-dock-tab[data-edge="bottom"] { border-bottom: 0; border-radius: 14px 14px 0 0; padding-bottom: 4px; }

.ai-dock-grip {
  position: absolute;
  border-radius: 99px;
  background: linear-gradient(180deg, #b89dff, #5debff 52%, #6ee7b7);
  opacity: 0.72;
  pointer-events: none;
}
.ai-dock-tab[data-edge="right"] .ai-dock-grip { right: 2px; top: 50%; transform: translateY(-50%); width: 2.5px; height: 28px; }
.ai-dock-tab[data-edge="left"] .ai-dock-grip { left: 2px; top: 50%; transform: translateY(-50%); width: 2.5px; height: 28px; }
.ai-dock-tab[data-edge="top"] .ai-dock-grip { top: 2px; left: 50%; transform: translateX(-50%); width: 30px; height: 2px; background: linear-gradient(90deg, #b89dff, #5debff 52%, #6ee7b7); }
.ai-dock-tab[data-edge="bottom"] .ai-dock-grip { bottom: 2px; left: 50%; transform: translateX(-50%); width: 30px; height: 2px; background: linear-gradient(90deg, #b89dff, #5debff 52%, #6ee7b7); }

.ai-dock-v-ring { position: relative; width: 42px; height: 42px; flex-shrink: 0; }
.ai-dock-v-ring svg { display: block; width: 100%; height: 100%; overflow: visible; }
.ai-dock-v-ring .track, .ai-dock-v-ring .glow, .ai-dock-v-ring .arc { fill: none; }
.ai-dock-v-ring .track { stroke-width: 2.9; stroke: rgba(148, 163, 255, 0.2); }
.ai-dock-v-ring.seven .track { stroke: rgba(52, 211, 153, 0.2); }
.ai-dock-v-ring .glow, .ai-dock-v-ring .arc { transform: rotate(-90deg); transform-origin: 50% 50%; stroke-linecap: round; transition: stroke-dasharray 400ms cubic-bezier(0.22, 1, 0.36, 1); }
.ai-dock-v-ring .glow { stroke-width: 5.2; opacity: 0.2; }
.ai-dock-v-ring .arc { stroke-width: 2.9; }
.ai-dock-v-copy { position: absolute; inset: 0; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 0.5px; padding-top: 0.5px; }
.ai-dock-v-tag { font-size: 7.5px; line-height: 9px; font-weight: 500; letter-spacing: 0.01em; color: rgba(206, 216, 255, 0.72); white-space: nowrap; }
.ai-dock-v-ring.seven .ai-dock-v-tag { color: rgba(178, 246, 224, 0.76); }
.ai-dock-v-val { display: inline-flex; align-items: baseline; justify-content: center; font-size: 12px; line-height: 13px; font-weight: 600; letter-spacing: -0.02em; font-variant-numeric: tabular-nums; color: #f8fafc; }
.ai-dock-v-val small { font-size: 7.5px; line-height: 1; font-weight: 500; color: rgba(226, 232, 240, 0.68); margin-left: 0.5px; }
.ai-dock-v-ring[data-tone="warning"] .ai-dock-v-val { color: #fde68a; }
.ai-dock-v-ring[data-tone="danger"] .ai-dock-v-val { color: #fecaca; }

.ai-dock-sep { width: 24px; height: 1px; background: linear-gradient(90deg, transparent, rgba(196, 214, 255, 0.28), transparent); flex-shrink: 0; }
.ai-dock-tab.horizontal { flex-direction: row; align-items: center; gap: 10px; padding-left: 11px; padding-right: 11px; }
.ai-dock-tab.horizontal .ai-dock-sep { width: 1px; height: 16px; background: linear-gradient(180deg, transparent, rgba(196, 214, 255, 0.28), transparent); }
.ai-dock-h-item { display: inline-flex; align-items: center; gap: 5px; min-width: 0; }
.ai-mini-ring { width: 22px; height: 22px; flex-shrink: 0; overflow: visible; }
.ai-mini-ring .track, .ai-mini-ring .glow, .ai-mini-ring .arc { fill: none; }
.ai-mini-ring .track { stroke-width: 2.6; stroke: rgba(148, 163, 255, 0.22); }
.ai-dock-h-item.seven .ai-mini-ring .track { stroke: rgba(52, 211, 153, 0.22); }
.ai-mini-ring .glow, .ai-mini-ring .arc { transform: rotate(-90deg); transform-origin: 50% 50%; stroke-linecap: round; transition: stroke-dasharray 380ms cubic-bezier(0.22, 1, 0.36, 1); }
.ai-mini-ring .glow { stroke-width: 4.8; opacity: 0.22; }
.ai-mini-ring .arc { stroke-width: 2.6; }
.ai-dock-h-tag { font-size: 9.5px; font-weight: 500; color: rgba(206, 216, 255, 0.72); white-space: nowrap; }
.ai-dock-h-item.seven .ai-dock-h-tag { color: rgba(178, 246, 224, 0.76); }
.ai-dock-h-val { display: inline-flex; align-items: baseline; font-size: 11.5px; font-weight: 600; letter-spacing: -0.02em; font-variant-numeric: tabular-nums; color: #f8fafc; }
.ai-dock-h-val small { font-size: 8px; font-weight: 500; color: rgba(226, 232, 240, 0.68); margin-left: 0.5px; }
.ai-dock-h-item[data-tone="warning"] .ai-dock-h-val { color: #fde68a; }
.ai-dock-h-item[data-tone="danger"] .ai-dock-h-val { color: #fecaca; }

.ai-dock-pill {
  position: relative;
  box-sizing: border-box;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  width: 100vw;
  height: 100vh;
  padding: 0 7px 0 10px;
  border-radius: 999px;
  border: 1px solid transparent;
  background:
    radial-gradient(ellipse at 12% 0%, rgba(139, 124, 255, 0.28), transparent 55%),
    radial-gradient(ellipse at 88% 100%, rgba(45, 212, 191, 0.24), transparent 55%),
    linear-gradient(125deg, rgba(22, 32, 58, 0.95), rgba(15, 22, 40, 0.96) 52%, rgba(18, 30, 50, 0.95)) padding-box,
    linear-gradient(135deg, rgba(189, 157, 255, 0.72), rgba(95, 228, 255, 0.48) 50%, rgba(118, 255, 193, 0.62)) border-box;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.16), inset 0 -1px 0 rgba(167, 139, 250, 0.12);
  color: #f4f7ff;
  cursor: grab;
}
.ai-dock-pill:active { cursor: grabbing; }
.ai-dock-pill .ai-dock-sep { width: 1px; height: 16px; background: linear-gradient(180deg, transparent, rgba(196, 214, 255, 0.28), transparent); }
.ai-dock-expand {
  display: grid;
  place-items: center;
  width: 22px;
  height: 22px;
  padding: 0;
  flex-shrink: 0;
  border: 1px solid rgba(196, 214, 255, 0.18);
  border-radius: 50%;
  background: rgba(196, 214, 255, 0.08);
  color: #d5e6ff;
  cursor: pointer;
}
.ai-dock-expand:hover { background: rgba(196, 214, 255, 0.2); border-color: rgba(196, 214, 255, 0.34); color: #ffffff; }

.ws-refined-float {
  border-radius: 24px;
  padding: 9px 11px;
  background:
    radial-gradient(ellipse at 8% 0%, rgba(124, 92, 255, 0.32), transparent 54%),
    radial-gradient(ellipse at 92% 100%, rgba(45, 212, 191, 0.22), transparent 54%),
    linear-gradient(128deg, rgba(22, 34, 62, 0.95), rgba(15, 22, 40, 0.96) 52%, rgba(18, 32, 54, 0.95)) padding-box,
    linear-gradient(135deg, rgba(189, 157, 255, 0.85), rgba(95, 228, 255, 0.56) 44%, rgba(118, 255, 193, 0.68)) border-box;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.18), inset 0 -1px 0 rgba(167, 139, 250, 0.14);
}
.ws-refined-float .ai-float-meter { width: 86px; height: 86px; }
.ws-refined-float .ai-float-meter .track { stroke-width: 5.5; stroke: rgba(168, 190, 255, 0.18); }
.ws-refined-float .ai-float-meter.seven .track { stroke: rgba(52, 211, 153, 0.18); }
.ws-refined-float .ai-float-meter .glow {
  fill: none;
  stroke-width: 10;
  opacity: 0.18;
  transform: rotate(-90deg);
  transform-origin: 50% 50%;
  stroke-linecap: round;
  transition: stroke-dasharray 420ms cubic-bezier(0.22, 1, 0.36, 1);
}
.ws-refined-float .ai-float-meter .arc { stroke-width: 5.5; }
.ws-refined-float .ai-float-reading { gap: 4px; padding-top: 1px; }
.ws-refined-float .ai-float-meter[data-tone="warning"] .ai-float-reading strong { color: #fde68a; }
.ws-refined-float .ai-float-meter[data-tone="danger"] .ai-float-reading strong { color: #fecaca; }
.ws-refined-float .ai-float-actions { gap: 2px; }
.ws-refined-float .ai-float-actions button { width: 21px; height: 21px; }

/* ===== WinShun 主窗 / 设置窗 ===== */
.ws-ai-shell {
  --ai-bg: var(--host-bg, #f5f6f8);
  --ai-card: var(--host-card, #ffffff);
  --ai-soft: var(--host-soft, rgba(15, 23, 42, 0.04));
  --ai-border: var(--host-border, rgba(15, 23, 42, 0.09));
  --ai-border-strong: var(--host-border-strong, rgba(15, 23, 42, 0.16));
  --ai-ink: var(--host-ink, #0f172a);
  --ai-muted: var(--host-muted, #64748b);
  --ai-subtle: var(--host-subtle, #94a3b8);
  --ai-accent: var(--host-accent, #2563eb);
  --ai-accent-hover: var(--host-accent-hover, #1d4ed8);
  --ai-input: var(--host-input, #f8fafc);

  display: flex;
  flex-direction: column;
  height: 100vh;
  background: var(--ai-bg);
  color: var(--ai-ink);
  color-scheme: light;
  overflow: hidden;
  -webkit-font-smoothing: antialiased;
}

:global(:root[data-rust-theme=dark] .ws-ai-shell),
:global(:root[data-theme=dark] .ws-ai-shell) {
  color-scheme: dark;
  --ai-bg: var(--host-bg, #17191e);
  --ai-card: var(--host-card, #1f2229);
  --ai-soft: var(--host-soft, rgba(255, 255, 255, 0.045));
  --ai-border: var(--host-border, rgba(255, 255, 255, 0.085));
  --ai-border-strong: var(--host-border-strong, rgba(255, 255, 255, 0.16));
  --ai-ink: var(--host-ink, #f1f5f9);
  --ai-muted: var(--host-muted, #9aa4b4);
  --ai-subtle: var(--host-subtle, #6e7787);
  --ai-accent: var(--host-accent, #3b82f6);
  --ai-accent-hover: var(--host-accent-hover, #60a5fa);
  --ai-input: var(--host-input, rgba(255, 255, 255, 0.05));
}

.ws-ai-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 20px;
  border-bottom: 1px solid var(--ai-border);
  background: var(--ai-card);
  flex-shrink: 0;
}
.ws-ai-seg {
  display: inline-flex;
  gap: 2px;
  padding: 3px;
  border-radius: 9px;
  border: 1px solid var(--ai-border);
  background: var(--ai-soft);
}
.ws-ai-seg button {
  height: 26px;
  padding: 0 12px;
  border: 1px solid transparent;
  border-radius: 6px;
  background: transparent;
  color: var(--ai-muted);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
  transition: background-color 140ms ease, color 140ms ease, border-color 140ms ease;
}
.ws-ai-seg.sm button { height: 24px; padding: 0 10px; font-size: 11.5px; }
.ws-ai-seg button:hover:not(.active) { color: var(--ai-ink); }
.ws-ai-seg button.active {
  background: var(--ai-card);
  border-color: var(--ai-border);
  color: var(--ai-ink);
  font-weight: 600;
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.12);
}
.ws-ai-toolbar-right { display: flex; align-items: center; gap: 8px; }

.ws-ai-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 30px;
  padding: 0 12px;
  border-radius: 8px;
  border: 1px solid var(--ai-border);
  background: var(--ai-soft);
  color: var(--ai-ink);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
  transition: background-color 140ms ease, border-color 140ms ease, transform 120ms ease;
}
.ws-ai-btn:hover:not(:disabled) { border-color: var(--ai-border-strong); }
.ws-ai-btn:active:not(:disabled) { transform: scale(0.97); }
.ws-ai-btn.primary {
  background: var(--host-btn-primary-bg, var(--ai-accent));
  border-color: var(--host-btn-primary-border, transparent);
  color: var(--host-btn-primary-text, #ffffff);
}
.ws-ai-btn.primary:hover:not(:disabled) {
  background: var(--host-btn-primary-hover, var(--ai-accent-hover));
}
.ws-ai-btn:disabled { opacity: 0.48; cursor: not-allowed; }

.ws-ai-body {
  flex: 1;
  min-height: 0;
  overflow: auto;
  padding: 16px 20px 18px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.ws-ai-notice { padding: 9px 12px; border-radius: 9px; font-size: 12.5px; border: 1px solid var(--ai-border); }
.ws-ai-notice.error { border-color: var(--host-danger-border, rgba(239, 68, 68, 0.3)); background: var(--host-danger-soft, rgba(239, 68, 68, 0.1)); color: var(--host-danger, #f87171); }
.ws-ai-notice.ok { border-color: var(--host-ok-border, rgba(16, 185, 129, 0.28)); background: var(--host-ok-soft, rgba(16, 185, 129, 0.1)); color: var(--host-ok, #10b981); }

.ws-ai-empty {
  margin: auto;
  max-width: 440px;
  padding: 32px 28px;
  border-radius: 14px;
  border: 1px solid var(--ai-border);
  background: var(--ai-card);
  text-align: center;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
}
.ws-ai-empty-icon { display: grid; place-items: center; width: 46px; height: 46px; border-radius: 12px; background: var(--host-accent-soft, rgba(59, 130, 246, 0.14)); color: var(--ai-accent); }
.ws-ai-empty h3 { margin: 0; font-size: 15.5px; font-weight: 600; }
.ws-ai-empty p { margin: 0 0 4px; font-size: 12.5px; line-height: 1.6; color: var(--ai-muted); }

/* 状态摘要条 */
.ws-ai-summary {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 10px 14px;
  border-radius: 11px;
  border: 1px solid var(--ai-border);
  background: var(--ai-card);
  font-size: 12.5px;
  flex-wrap: wrap;
}
.ws-ai-summary-left { display: flex; align-items: center; gap: 7px; flex-wrap: wrap; }
.ws-ai-dot { width: 7px; height: 7px; border-radius: 50%; background: var(--ai-subtle); flex-shrink: 0; }
.ws-ai-dot.ok { background: var(--host-ok, #10b981); box-shadow: 0 0 0 3px var(--host-ok-soft, rgba(16, 185, 129, 0.18)); }
.ws-ai-tag {
  padding: 1.5px 7px;
  border-radius: 6px;
  font-size: 11px;
  font-weight: 500;
  color: var(--ai-accent);
  background: var(--host-accent-soft, rgba(59, 130, 246, 0.12));
}
.ws-ai-tag.subtle {
  color: var(--ai-muted);
  background: var(--ai-soft);
  border: 1px solid var(--ai-border);
}
.ws-ai-summary-muted { color: var(--ai-muted); font-size: 12px; font-variant-numeric: tabular-nums; }

.ws-ai-card { border-radius: 12px; border: 1px solid var(--ai-border); background: var(--ai-card); }
.ws-ai-card.empty-inline {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 28px 20px;
  text-align: center;
  color: var(--ai-muted);
}
.ws-ai-card.empty-inline strong { color: var(--ai-ink); font-size: 13.5px; }
.ws-ai-card.empty-inline small { font-size: 12px; }

/* 配额网格（2 窗口高敞双环 / 3-4 窗口紧凑 2×2） */
.ws-ai-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
  flex: 1;
  align-content: stretch;
}
.ws-ai-grid.multi { gap: 10px; }
@media (max-width: 660px) {
  .ws-ai-grid { grid-template-columns: 1fr; }
}
.ws-ai-card.quota {
  display: flex;
  align-items: center;
  gap: 18px;
  padding: 20px 20px;
}
.ws-ai-card.quota.compact {
  gap: 14px;
  padding: 13px 16px;
}
.ws-ai-ring { position: relative; width: 88px; height: 88px; flex-shrink: 0; }
.ws-ai-ring.sm { width: 64px; height: 64px; }
.ws-ai-ring svg { width: 100%; height: 100%; transform: rotate(-90deg); }
.ws-ring-track { fill: none; stroke: var(--ai-soft); stroke-width: 7; }
.ws-ring-arc { fill: none; stroke-width: 7; stroke-linecap: round; transition: stroke-dasharray 380ms cubic-bezier(0.22, 1, 0.36, 1); }
.ws-ring-arc.five { stroke: #38bdf8; }
.ws-ring-arc.seven { stroke: #2dd4bf; }
.ws-ai-ring[data-tone="warning"] .ws-ring-arc { stroke: var(--host-warn, #f59e0b); }
.ws-ai-ring[data-tone="danger"] .ws-ring-arc { stroke: var(--host-danger, #ef4444); }
.ws-ring-num { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; gap: 1px; font-variant-numeric: tabular-nums; }
.ws-ring-num strong { font-size: 21px; line-height: 1; font-weight: 700; }
.ws-ai-ring.sm .ws-ring-num strong { font-size: 16px; }
.ws-ring-num small { font-size: 11px; line-height: 1; color: var(--ai-muted); transform: translateY(2px); }
.ws-ai-ring.sm .ws-ring-num small { font-size: 9.5px; transform: translateY(1px); }

.ws-ai-quota-meta { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 11px; }
.ws-ai-card.quota.compact .ws-ai-quota-meta { gap: 8px; }
.ws-ai-quota-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.ws-ai-quota-head h3 { margin: 0; font-size: 14.5px; font-weight: 600; }
.ws-ai-card.quota.compact .ws-ai-quota-head h3 { font-size: 13.5px; }
.ws-ai-pill { padding: 2px 8px; border-radius: 99px; font-size: 11px; color: var(--ai-muted); background: var(--ai-soft); border: 1px solid var(--ai-border); white-space: nowrap; }
.ws-ai-pill[data-tone="warning"] { color: var(--host-warn, #f59e0b); border-color: var(--host-warn-border, rgba(245, 158, 11, 0.3)); background: var(--host-warn-soft, rgba(245, 158, 11, 0.1)); }
.ws-ai-pill[data-tone="danger"] { color: var(--host-danger, #ef4444); border-color: var(--host-danger-border, rgba(239, 68, 68, 0.3)); background: var(--host-danger-soft, rgba(239, 68, 68, 0.1)); }
.ws-ai-bar-track { height: 5px; border-radius: 99px; background: var(--ai-soft); overflow: hidden; }
.ws-ai-bar-fill { display: block; height: 100%; border-radius: inherit; background: #38bdf8; transition: width 360ms ease; }
.ws-ai-bar-fill.seven { background: #2dd4bf; }
.ws-ai-bar-fill[data-tone="warning"] { background: var(--host-warn, #f59e0b); }
.ws-ai-bar-fill[data-tone="danger"] { background: var(--host-danger, #ef4444); }
.ws-ai-stats { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; margin: 0; }
.ws-ai-stats dt { font-size: 10.5px; color: var(--ai-subtle); }
.ws-ai-stats dd { margin: 2px 0 0; font-size: 13px; font-weight: 600; font-variant-numeric: tabular-nums; }
.ws-ai-sub-label { display: flex; align-items: center; justify-content: space-between; font-size: 11.5px; color: var(--ai-muted); }
.ws-ai-sub-label strong { color: var(--ai-ink); font-variant-numeric: tabular-nums; }

/* 底部监测与连接概览条 */
.ws-ai-overview-card {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 12px 16px;
  border-radius: 11px;
  border: 1px solid var(--ai-border);
  background: var(--ai-card);
  flex-shrink: 0;
}
.ws-ai-overview-items {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 12px 16px;
  flex: 1;
  min-width: 0;
}
@media (max-width: 680px) {
  .ws-ai-overview-items { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
.ws-ai-ov-item { display: flex; flex-direction: column; gap: 3px; min-width: 0; }
.ws-ai-ov-item small { font-size: 10.5px; color: var(--ai-subtle); }
.ws-ai-ov-item strong { font-size: 12px; font-weight: 600; color: var(--ai-ink); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-variant-numeric: tabular-nums; }
.ws-ai-link-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 28px;
  padding: 0 11px;
  border-radius: 7px;
  border: 1px solid var(--ai-border);
  background: var(--ai-soft);
  color: var(--ai-ink);
  font-size: 11.5px;
  font-weight: 500;
  line-height: 1;
  white-space: nowrap;
  cursor: pointer;
}
.ws-ai-link-btn:hover { border-color: var(--ai-border-strong); }

/* 设置分组卡片 */
.ws-ai-settings-stack { display: flex; flex-direction: column; gap: 13px; max-width: 720px; width: 100%; margin: 0 auto; }
.ws-ai-section { display: flex; flex-direction: column; gap: 6px; }
.ws-ai-section-head { display: flex; align-items: center; gap: 6px; padding-left: 2px; font-size: 12px; font-weight: 600; color: var(--ai-muted); }
.ws-ai-card.rows { overflow: hidden; }
.ws-ai-row { display: flex; align-items: center; justify-content: space-between; gap: 16px; padding: 12px 16px; }
.ws-ai-row + .ws-ai-row { border-top: 1px solid var(--ai-border); }
.ws-ai-row.dimmed { opacity: 0.5; }
.ws-ai-row-copy { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.ws-ai-row-copy strong { font-size: 13px; font-weight: 550; }
.ws-ai-row-copy small { font-size: 11.5px; color: var(--ai-muted); line-height: 1.45; }
.ws-ai-inline { display: flex; align-items: center; gap: 8px; flex-shrink: 0; }
.ws-ai-endpoint { font-size: 11.5px; font-weight: 600; color: var(--ai-muted); padding: 4px 10px; border-radius: 7px; border: 1px solid var(--ai-border); background: var(--ai-soft); }
.ws-ai-input {
  height: 32px;
  padding: 0 10px;
  border-radius: 8px;
  border: 1px solid var(--ai-border);
  background: var(--ai-input);
  color: var(--ai-ink);
  font-size: 12.5px;
  outline: none;
  transition: border-color 140ms ease, box-shadow 140ms ease;
}
.ws-ai-input:focus { border-color: var(--ai-accent); box-shadow: 0 0 0 2px color-mix(in srgb, var(--ai-accent) 20%, transparent); }
.ws-ai-input option { background: var(--ai-card); color: var(--ai-ink); }
.ws-ai-input.wide { width: 270px; max-width: 100%; }
.ws-ai-input.short { width: 130px; }
.ws-ai-input.num { width: 78px; text-align: right; font-variant-numeric: tabular-nums; }
.ws-ai-num-wrap { display: flex; align-items: center; gap: 7px; font-size: 12px; color: var(--ai-muted); }

/* WinShun 药丸开关 */
.ws-ai-switch { display: inline-flex; align-items: center; gap: 9px; padding: 0; border: 0; background: transparent; color: var(--ai-muted); cursor: pointer; }
.ws-ai-switch-word { width: 1.2em; text-align: right; font-size: 12px; }
.ws-ai-switch.checked .ws-ai-switch-word { color: var(--ai-ink); font-weight: 500; }
.ws-ai-switch-track {
  position: relative;
  width: 40px;
  height: 20px;
  border-radius: 99px;
  background: rgba(128, 136, 152, 0.24);
  border: 1px solid rgba(128, 136, 152, 0.34);
  transition: background-color 160ms ease, border-color 160ms ease;
}
.ws-ai-switch.checked .ws-ai-switch-track { background: var(--ai-accent); border-color: var(--ai-accent); }
.ws-ai-switch-knob {
  position: absolute;
  top: 2px;
  left: 2px;
  width: 14px;
  height: 14px;
  border-radius: 50%;
  background: #fff;
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.24);
  transition: transform 180ms cubic-bezier(0.22, 1, 0.36, 1);
}
.ws-ai-switch.checked .ws-ai-switch-knob { transform: translateX(20px); }
.ws-ai-switch.toolbar-switch {
  box-sizing: border-box;
  height: 32px;
  gap: 7px;
  padding: 0 9px 0 10px;
  border-radius: 8px;
  border: 1px solid var(--ai-border);
  background: var(--ai-soft);
  color: var(--ai-ink);
  font-size: 12px;
  font-weight: 500;
  white-space: nowrap;
  transition: background-color 140ms ease, border-color 140ms ease, color 140ms ease;
}
.ws-ai-switch.toolbar-switch:hover:not(:disabled) { border-color: var(--ai-border-strong); }
.ws-ai-switch.toolbar-switch:disabled { opacity: 0.55; cursor: not-allowed; }
.ws-ai-switch.toolbar-switch.checked {
  border-color: color-mix(in srgb, var(--ai-accent) 36%, transparent);
  background: color-mix(in srgb, var(--ai-accent) 10%, transparent);
}
.ws-ai-switch-label { line-height: 1; }
.ws-ai-switch.toolbar-switch .ws-ai-switch-track { box-sizing: border-box; width: 34px; height: 18px; }
.ws-ai-switch.toolbar-switch .ws-ai-switch-knob { width: 12px; height: 12px; }
.ws-ai-switch.toolbar-switch.checked .ws-ai-switch-knob { transform: translateX(16px); }

.ws-ai-form-foot { display: flex; align-items: center; justify-content: space-between; padding-top: 2px; }
.ws-ai-danger-link { border: 0; background: transparent; padding: 6px 8px; border-radius: 7px; font-size: 12px; color: var(--host-danger, #f87171); cursor: pointer; }
.ws-ai-danger-link:hover:not(:disabled) { background: var(--host-danger-soft, rgba(239, 68, 68, 0.12)); }

/* The plugin owns a separate webview, so its material must be defined locally. */
.ws-ai-shell {
  --ai-glass-base: var(--host-bg, #edf5f8);
  --ai-glass-light: rgb(255 255 255 / .82);
  --ai-glass-shade: rgb(39 89 117 / .16);
  --ai-glass-rim: rgb(255 255 255 / .8);
  --ai-card: color-mix(in srgb, var(--host-card, #f7fcff) 73%, transparent);
  --ai-input: color-mix(in srgb, var(--host-input, #f5fbff) 80%, transparent);
  --ai-soft: color-mix(in srgb, var(--host-card, #eff8fc) 43%, transparent);
  --ai-border: color-mix(in srgb, var(--host-border, #95b5c3) 55%, transparent);
  --ai-glass-sheen: linear-gradient(125deg, rgb(255 255 255 / .32), transparent 27%, transparent 64%, rgb(185 225 240 / .12));
  --ai-glass-shadow: 0 8px 22px rgb(24 63 84 / .08),
    inset 0 1.5px 1px var(--ai-glass-light),
    inset 1px 0 2px var(--ai-glass-light),
    inset -1px -2px 4px var(--ai-glass-shade);
  position: relative;
  isolation: isolate;
  border: 1px solid var(--ai-glass-rim);
  border-radius: 22px;
  background:
    linear-gradient(90deg, rgb(130 201 221 / .26), transparent 32%, transparent 68%, rgb(180 172 226 / .22)),
    linear-gradient(180deg, rgb(177 219 236 / .24), transparent 33%, transparent 70%, rgb(150 213 195 / .22)),
    var(--ai-glass-base);
  box-shadow: var(--ai-glass-shadow);
}
:global(:root[data-rust-theme=dark] .ws-ai-shell),
:global(:root[data-theme=dark] .ws-ai-shell) {
  --ai-glass-base: var(--host-bg, #111e29);
  --ai-glass-light: rgb(224 248 255 / .24);
  --ai-glass-shade: rgb(0 12 25 / .4);
  --ai-glass-rim: rgb(214 240 255 / .27);
  --ai-card: color-mix(in srgb, var(--host-card, #203344) 80%, transparent);
  --ai-input: color-mix(in srgb, var(--host-card, #203344) 76%, transparent);
  --ai-soft: color-mix(in srgb, var(--host-card, #263c4d) 52%, transparent);
  --ai-border: color-mix(in srgb, var(--ai-glass-rim) 70%, transparent);
  --ai-glass-sheen: linear-gradient(125deg, rgb(223 247 255 / .12), transparent 27%, transparent 64%, rgb(104 194 214 / .07));
}
.ws-ai-shell::after {
  content: '';
  position: absolute;
  inset: 0;
  z-index: 110;
  pointer-events: none;
  border-radius: inherit;
  box-shadow: inset 0 2px 2px var(--ai-glass-light),
    inset 3px 0 7px color-mix(in srgb, var(--ai-glass-light) 36%, transparent),
    inset -3px -4px 8px var(--ai-glass-shade);
}
.ws-ai-shell :deep(.plugin-window-titlebar),
.ws-ai-shell .ws-ai-toolbar {
  background: var(--ai-glass-sheen), var(--ai-card);
  color: var(--ai-ink);
  border-color: var(--ai-border);
  -webkit-backdrop-filter: blur(16px) saturate(125%);
  backdrop-filter: blur(16px) saturate(125%);
}
.ws-ai-shell :deep(.plugin-window-title),
.ws-ai-shell :deep(.title-icon) { color: var(--ai-ink); }
.ws-ai-shell :deep(.plugin-window-sub) { color: var(--ai-muted); }
.ws-ai-shell :is(.ws-ai-card, .ws-ai-empty, .ws-ai-summary) {
  border: 1px solid var(--ai-glass-rim);
  border-radius: 16px;
  background: var(--ai-glass-sheen), var(--ai-card);
  box-shadow: var(--ai-glass-shadow);
  -webkit-backdrop-filter: blur(14px) saturate(130%);
  backdrop-filter: blur(14px) saturate(130%);
}
.ws-ai-shell :is(.ws-ai-btn, .ws-ai-link-btn, .ws-ai-seg, .ws-ai-switch.toolbar-switch) {
  border-radius: 999px;
  background: var(--ai-glass-sheen), var(--ai-soft);
  border-color: var(--ai-border);
  box-shadow: var(--ai-glass-shadow);
}
.ws-ai-shell .ws-ai-seg button { border-radius: 999px; }
.ws-ai-shell .ws-ai-seg button.active {
  background: var(--ai-glass-sheen), var(--ai-card);
  border-color: var(--ai-glass-rim);
  box-shadow: var(--ai-glass-shadow);
}
.ws-ai-shell .ws-ai-btn.primary {
  background: var(--ai-glass-sheen), var(--host-btn-primary-bg, var(--ai-accent));
  color: var(--host-btn-primary-text, #fff);
}
.ws-ai-shell .ws-ai-btn.primary:hover:not(:disabled) {
  background: var(--ai-glass-sheen), var(--host-btn-primary-hover, var(--ai-accent-hover));
}
.ws-ai-shell .ws-ai-switch.toolbar-switch.checked {
  background: var(--ai-glass-sheen), color-mix(in srgb, var(--ai-accent) 18%, transparent);
}
.ws-ai-shell .ws-ai-input {
  border-radius: 10px;
  background: var(--ai-input);
  box-shadow: inset 0 1px 3px var(--ai-glass-shade), 0 1px 0 var(--ai-glass-light);
  transition: border-color 220ms ease, box-shadow 220ms ease;
}
.ws-ai-shell .ws-ai-input:focus {
  border-color: var(--ai-accent);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--ai-accent) 16%, transparent), inset 0 1px 2px var(--ai-glass-shade);
}
@supports not (backdrop-filter: blur(1px)) {
  .ws-ai-shell { --ai-card: var(--host-card, var(--glass-solid)); }
}
@media (prefers-reduced-transparency: reduce) {
  .ws-ai-shell { --ai-card: var(--host-card, var(--glass-solid)); --ai-input: var(--ai-card); }
  .ws-ai-shell :is(.ws-ai-toolbar, .ws-ai-card, .ws-ai-empty, .ws-ai-summary),
  .ws-ai-shell :deep(.plugin-window-titlebar) { -webkit-backdrop-filter: none; backdrop-filter: none; }
}


/* Floating and docked presentations use the same theme-aware glass palette. */
:is(.ws-refined-float, .ai-dock-pill) {
  --float-ink: var(--host-ink, #173044);
  --float-muted: var(--host-muted, #4b657a);
  --float-fill: color-mix(in srgb, var(--host-card, #eff9ff) 82%, transparent);
  --float-rim: rgb(238 253 255 / .8);
  --float-highlight: rgb(255 255 255 / .75);
  --float-shade: rgb(34 85 110 / .2);
  background: linear-gradient(125deg, rgb(196 231 249 / .24), transparent 38%, rgb(154 220 206 / .14)), var(--float-fill);
  border: 1px solid var(--float-rim);
  color: var(--float-ink);
  box-shadow: inset 0 1.5px 1px var(--float-highlight),
    inset 2px 0 4px color-mix(in srgb, var(--float-highlight) 50%, transparent),
    inset -2px -3px 6px var(--float-shade);
  -webkit-backdrop-filter: blur(14px) saturate(125%);
  backdrop-filter: blur(14px) saturate(125%);
}
:global(:root[data-rust-theme=dark] :is(.ws-refined-float, .ai-dock-pill)),
:global(:root[data-theme=dark] :is(.ws-refined-float, .ai-dock-pill)) {
  --float-ink: var(--host-ink, #eaf5ff);
  --float-muted: var(--host-muted, #b5c8dc);
  --float-fill: color-mix(in srgb, var(--host-card, #182b3d) 86%, transparent);
  --float-rim: rgb(209 241 255 / .32);
  --float-highlight: rgb(228 250 255 / .28);
  --float-shade: rgb(0 12 25 / .4);
}
.ws-refined-float .ai-float-reading strong,
.ws-refined-float .ai-float-reading strong small,
.ws-refined-float .ai-float-actions button,
.ai-dock-pill :is(.ai-dock-h-val, .ai-dock-h-tag, .ai-dock-expand) { color: var(--float-ink); }
.ws-refined-float .ai-float-label,
.ws-refined-float .ai-float-meter.seven .ai-float-label {
  color: var(--float-muted);
  border-color: var(--float-rim);
  background: color-mix(in srgb, var(--float-ink) 7%, transparent);
}
.ws-refined-float .ai-float-meter[data-tone="warning"] .ai-float-reading strong { color: var(--host-warn, var(--warn)); }
.ws-refined-float .ai-float-meter[data-tone="danger"] .ai-float-reading strong { color: var(--host-danger, var(--err)); }
.ws-ai-shell .ws-ai-input option { background: var(--host-card, var(--glass-solid)); }
@media (prefers-reduced-motion: reduce) {
  .ws-ai-shell *, .ws-refined-float *, .ai-dock-pill * { transition: none !important; animation: none !important; }
}
@media (prefers-reduced-transparency: reduce) {
  :is(.ws-refined-float, .ai-dock-pill) {
    background: var(--host-card, var(--glass-solid));
    -webkit-backdrop-filter: none;
    backdrop-filter: none;
  }
}

</style>
