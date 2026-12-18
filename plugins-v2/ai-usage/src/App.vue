<script setup lang="ts">
// 作者：Lethe；创建日期：2026-12-12。
// 独立插件液态玻璃界面：AI 用量（主窗 / 设置 / 双环形霓虹置顶悬浮窗）
import { computed, onMounted, onUnmounted, reactive, ref } from 'vue'
import Icon from '../../shared/Icon.vue'
import PluginWindowChrome from '../../shared/PluginWindowChrome.vue'
import { invoke } from './engine'
const host = (window as any).opsdeckPlugin

const props = { windowId: new URLSearchParams(location.search).get('window') || 'usage' }

const view = ref<'usage' | 'settings'>(props.windowId === 'settings' ? 'settings' : 'usage')
const floating = computed(() => props.windowId === 'floating')
const collapsed = ref(false)
const edgeHidden = ref(false)
const dockEdge = ref('')
const busy = ref(false)
const testing = ref(false)
const message = ref('')
const error = ref('')
const snap = ref<any>(null)
const accounts = ref<Array<{ id: number; name: string; platform: string }>>([])

const form = reactive({
  enabled: true,
  baseUrl: '',
  key: '',
  accountId: 0,
  accountName: '',
  intervalMinutes: 30,
  alertEnabled: true,
  alertThreshold: 85
})

const fivePct = computed(() => {
  const raw = snap.value?.data?.fiveHour?.percent
  if (raw == null) return null
  const v = Number(raw)
  return Number.isFinite(v) ? Math.max(0, Math.min(100, Math.round(v * 10) / 10)) : null
})
const sevenPct = computed(() => {
  const raw = snap.value?.data?.sevenDay?.percent
  if (raw == null) return null
  const v = Number(raw)
  return Number.isFinite(v) ? Math.max(0, Math.min(100, Math.round(v * 10) / 10)) : null
})


async function floatOp(op: 'move-by' | 'close' | 'set-size' | 'drag-start' | 'drag-end' | 'reveal' | 'floating-state', extra: Record<string, any> = {}) {
  try {
    return await host.window.control(op, extra)
  } catch {
    if (op === 'close') window.close()
  }
}

// 透明无边框悬浮窗使用纯指针捕获 + 物理像素增量移动，彻底规避 Windows WebView2 start_dragging 卡死问题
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
  await floatOp('set-size', collapsed.value ? { width: 132, height: 36 } : { width: 352, height: 116 })
}

function hydrate(data: any, syncForm = true) {
  snap.value = data
  error.value = data?.error || ''
  // 后台用量同步只更新仪表盘，保留用户尚未保存的表单。
  if (!syncForm) return
  form.enabled = Boolean(data?.enabled)
  form.baseUrl = data?.baseUrl || ''
  form.accountId = Number(data?.accountId) || 0
  form.accountName = data?.accountName || ''
  form.intervalMinutes = Number(data?.intervalMinutes ?? 30)
  form.alertEnabled = data?.alertEnabled !== false
  form.alertThreshold = Number(data?.alertThreshold ?? 85)
}

let stateLoading = false
let disposed = false
let refreshTimer: ReturnType<typeof setInterval> | undefined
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
    const res = await invoke('usage-test', { baseUrl: form.baseUrl, key: form.key })
    accounts.value = res.accounts || []
    if (!accounts.value.some(a => a.id === form.accountId) && accounts.value.length) {
      form.accountId = accounts.value[0].id
      form.accountName = accounts.value[0].name
    }
    message.value = `连接成功，已读取 ${accounts.value.length} 个账号`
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
    const chosen = accounts.value.find(a => a.id === form.accountId)
    if (chosen) form.accountName = chosen.name
    const res = await invoke('usage-save', { ...form, enabled: true })
    hydrate(res)
    form.key = ''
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
    message.value = '已清除本机配置'
  } catch (e) {
    error.value = (e as Error).message
  } finally {
    busy.value = false
  }
}

async function openFloating() {
  try {
    await invoke('open-window', { window: 'floating' })
  } catch (e) {
    error.value = (e as Error).message
  }
}

function fmtPercent(v: any) {
  if (v == null || !Number.isFinite(Number(v))) return '暂无'
  return `${Math.round(Number(v) * 10) / 10}%`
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
  window.addEventListener('yunduo:plugin-refresh', load); refreshTimer = setInterval(load, 5000)
  if (floating.value) {
    window.addEventListener('yunduo:floating-state', syncFloatingState)
    window.addEventListener('blur', finishFloatDrag)
    void floatOp('floating-state').then(state => {
      if (!disposed && state) syncFloatingState(new CustomEvent('yunduo:floating-state', { detail: state }))
    })
  }
})
onUnmounted(() => {
  disposed = true
  clearInterval(refreshTimer)
  window.removeEventListener('yunduo:plugin-refresh', load)
  window.removeEventListener('yunduo:floating-state', syncFloatingState)
  window.removeEventListener('blur', finishFloatDrag)
  finishFloatDrag()
})
</script>

<template>
  <!-- 贴边标签与手动折叠胶囊独立，移入后恢复原来的展开尺寸。 -->
  <button
    v-if="floating && edgeHidden"
    class="ai-float-edge-tab"
    :data-edge="dockEdge"
    title="移入展开 AI 用量 · 拖离边缘保持展开"
    aria-label="展开 AI 用量悬浮窗"
    @mouseenter="floatOp('reveal')"
    @focus="floatOp('reveal')"
    @click="floatOp('reveal')"
  >
    <Icon name="sparkles" :size="15" />
    <span class="ai-float-edge-grip"></span>
  </button>
  <!-- 置顶迷你胶囊（折叠态） -->
  <div
    v-else-if="floating && collapsed"
    class="ai-float-mini"
    title="按住拖动 · 点击右侧展开双环仪表盘"
    @pointerdown="onFloatPointerDown"
    @pointermove="onFloatPointerMove"
    @pointerup="onFloatPointerUp"
    @pointercancel="onFloatPointerUp"
    @lostpointercapture="finishFloatDrag"
    @dblclick="toggleCollapse()"
  >
    <Icon name="sparkles" :size="14" />
    <span class="ai-float-mini-bars">
      <i><b :style="{ width: `${fivePct ?? 0}%` }"></b></i>
      <i><b :style="{ width: `${sevenPct ?? 0}%` }"></b></i>
    </span>
    <button
      style="border:0;background:transparent;color:#d5faff;cursor:pointer;padding:0;display:grid;place-items:center"
      title="展开悬浮窗"
      @pointerdown.stop
      @click.stop="toggleCollapse()"
    >
      <Icon name="compass" :size="13" />
    </button>
  </div>

  <!-- 置顶双环形霓虹液态玻璃悬浮窗（完整复刻并升级旧版颜值） -->
  <main
    v-else-if="floating"
    class="ai-float-panel"
    aria-label="AI 用量悬浮窗"
    @pointerdown="onFloatPointerDown"
    @pointermove="onFloatPointerMove"
    @pointerup="onFloatPointerUp"
    @pointercancel="onFloatPointerUp"
    @lostpointercapture="finishFloatDrag"
  >
    <div class="ai-float-brand" aria-hidden="true">
      <i></i><i></i><b>AI</b>
    </div>
    <div class="ai-float-divider" aria-hidden="true"></div>

    <section class="ai-float-meter five" role="progressbar" aria-label="5 小时用量" :aria-valuenow="fivePct ?? 0" aria-valuemin="0" aria-valuemax="100">
      <svg viewBox="0 0 100 100" aria-hidden="true">
        <defs>
          <linearGradient id="rust-five-grad" x1="0" y1="0" x2="1" y2="1">
            <stop stop-color="#bb8cff" />
            <stop offset=".5" stop-color="#5debff" />
            <stop offset="1" stop-color="#7275ff" />
          </linearGradient>
        </defs>
        <circle class="track" cx="50" cy="50" r="43" />
        <circle
          v-if="fivePct != null"
          class="arc"
          cx="50"
          cy="50"
          r="43"
          pathLength="100"
          stroke="url(#rust-five-grad)"
          :stroke-dasharray="`${fivePct} ${100 - fivePct}`"
        />
      </svg>
      <div class="ai-float-reading">
        <span class="ai-float-label">⚡ 5 小时</span>
        <strong>
          <span>{{ fivePct != null ? Math.round(fivePct) : '—' }}</span>
          <small v-if="fivePct != null">%</small>
        </strong>
      </div>
    </section>

    <section class="ai-float-meter seven" role="progressbar" aria-label="7 天用量" :aria-valuenow="sevenPct ?? 0" aria-valuemin="0" aria-valuemax="100">
      <svg viewBox="0 0 100 100" aria-hidden="true">
        <defs>
          <linearGradient id="rust-seven-grad" x1="0" y1="0" x2="1" y2="1">
            <stop stop-color="#76ffc1" />
            <stop offset=".5" stop-color="#31e3d6" />
            <stop offset="1" stop-color="#aa6ef2" />
          </linearGradient>
        </defs>
        <circle class="track" cx="50" cy="50" r="43" />
        <circle
          v-if="sevenPct != null"
          class="arc"
          cx="50"
          cy="50"
          r="43"
          pathLength="100"
          stroke="url(#rust-seven-grad)"
          :stroke-dasharray="`${sevenPct} ${100 - sevenPct}`"
        />
      </svg>
      <div class="ai-float-reading">
        <span class="ai-float-label">📅 7 天</span>
        <strong>
          <span>{{ sevenPct != null ? Math.round(sevenPct) : '—' }}</span>
          <small v-if="sevenPct != null">%</small>
        </strong>
      </div>
    </section>

    <div class="ai-float-actions" @pointerdown.stop>
      <button title="刷新用量" :disabled="busy" @click.stop="refreshUsage()">
        <Icon name="refresh" :size="13" />
      </button>
      <button title="收起为迷你胶囊" @click.stop="toggleCollapse()">
        <Icon name="chevron-right" :size="13" />
      </button>
      <button title="打开 AI 用量主窗" @click.stop="invoke('open-window', { window: 'usage' })">
        <Icon name="settings" :size="13" />
      </button>
      <button class="close" title="关闭悬浮窗" @click.stop="floatOp('close')">×</button>
    </div>
  </main>

  <!-- 液态玻璃主窗 / 设置窗（统一液态玻璃标题栏） -->
  <div v-else class="np-shell">
    <PluginWindowChrome
      plugin-id="cn.opsdeck.ai-usage"
      :window-id="windowId"
      title="AI 用量监控"
      :subtitle="snap?.accountName ? `当前账号 · ${snap.accountName}` : '托盘实时同步 · 双环悬浮窗'"
      icon="sparkles"
    />

    <div class="np-subbar">
      <div class="np-subbar-left">
        <div class="plugin-seg-tabs">
          <button :aria-selected="view === 'usage'" @click="view = 'usage'">用量总览</button>
          <button :aria-selected="view === 'settings'" @click="view = 'settings'">连接设置</button>
        </div>
      </div>
      <div class="np-subbar-right">
        <button class="desktop-secondary np-btn" @click="openFloating()">桌面悬浮窗</button>
        <button class="desktop-primary np-btn" :disabled="busy" @click="refreshUsage()">
          <Icon name="refresh" :size="14" />
          <span>{{ busy ? '刷新中…' : '立即刷新' }}</span>
        </button>
      </div>
    </div>

    <main class="np-body">
      <p v-if="error" class="desktop-error">{{ error }}</p>
      <p v-if="message" class="settings-feedback">{{ message }}</p>

      <template v-if="view === 'usage'">
        <div v-if="!snap?.enabled" class="np-empty-card">
          <Icon name="sparkles" :size="32" />
          <h3>尚未配置 AI 用量服务</h3>
          <p>配置你的 AI 配额 HTTPS 服务地址与管理员密钥后，托盘将实时显示 5 小时与 7 天窗口进度条。</p>
          <button class="desktop-primary np-btn" @click="view = 'settings'">立即配置</button>
        </div>

        <div v-else class="np-usage-grid">
          <article class="np-glass-card">
            <div class="np-card-top">
              <span>5 小时配额窗口</span>
              <span class="np-pill" :data-tone="toneOf(snap?.data?.fiveHour?.percent)">{{ remainText(snap?.data?.fiveHour?.resetsAt) }}</span>
            </div>
            <div class="np-big-num">{{ fmtPercent(snap?.data?.fiveHour?.percent) }}</div>
            <div class="np-classic-track lg">
              <span class="np-classic-fill" :data-tone="toneOf(snap?.data?.fiveHour?.percent)" :style="{ width: `${Math.min(100, Number(snap?.data?.fiveHour?.percent) || 0)}%` }"></span>
              <span class="np-classic-label">5小时窗口 · 已用 {{ fmtPercent(snap?.data?.fiveHour?.percent) }}</span>
            </div>
            <div class="np-stat-row">
              <span>请求数：<b>{{ snap?.data?.fiveHour?.requests ?? '—' }}</b></span>
              <span>费用：<b>{{ snap?.data?.fiveHour?.cost != null ? `$${Number(snap.data.fiveHour.cost).toFixed(2)}` : '—' }}</b></span>
            </div>
          </article>

          <article class="np-glass-card">
            <div class="np-card-top">
              <span>7 天配额窗口</span>
              <span class="np-pill" :data-tone="toneOf(snap?.data?.sevenDay?.percent)">{{ remainText(snap?.data?.sevenDay?.resetsAt) }}</span>
            </div>
            <div class="np-big-num">{{ fmtPercent(snap?.data?.sevenDay?.percent) }}</div>
            <div class="np-classic-track lg">
              <span class="np-classic-fill" :data-tone="toneOf(snap?.data?.sevenDay?.percent)" :style="{ width: `${Math.min(100, Number(snap?.data?.sevenDay?.percent) || 0)}%` }"></span>
              <span class="np-classic-label">7天窗口 · 已用 {{ fmtPercent(snap?.data?.sevenDay?.percent) }}</span>
            </div>
            <div class="np-stat-row">
              <span>请求数：<b>{{ snap?.data?.sevenDay?.requests ?? '—' }}</b></span>
              <span>费用：<b>{{ snap?.data?.sevenDay?.cost != null ? `$${Number(snap.data.sevenDay.cost).toFixed(2)}` : '—' }}</b></span>
            </div>
          </article>
        </div>

        <p v-if="snap?.updatedAt" class="settings-origin" style="margin-top:14px">
          最近更新：{{ new Date(snap.updatedAt).toLocaleString('zh-CN') }} · 托盘进度条已同步
        </p>
      </template>

      <section v-else class="np-glass-card np-form">
        <div class="np-field">
          <label>AI 用量服务地址（HTTPS）</label>
          <input v-model.trim="form.baseUrl" placeholder="https://your-ai-quota-host.example.com" />
        </div>
        <div class="np-field">
          <label>管理员密钥（API Key）<small v-if="snap?.hasKey"> · 已保存，留空则沿用原密钥</small></label>
          <div class="np-inline">
            <input v-model.trim="form.key" type="password" placeholder="输入 x-api-key" />
            <button class="desktop-secondary np-btn" :disabled="testing" @click="testConn()">
              {{ testing ? '检测中…' : '测试并读取账号' }}
            </button>
          </div>
        </div>
        <div class="np-field" v-if="accounts.length || form.accountId">
          <label>监控账号</label>
          <select v-if="accounts.length" v-model.number="form.accountId">
            <option v-for="acc in accounts" :key="acc.id" :value="acc.id">
              {{ acc.name }}（{{ acc.platform }} · #{{ acc.id }}）
            </option>
          </select>
          <input v-else :value="`${form.accountName || '已选账号'} (#${form.accountId})`" disabled />
        </div>
        <div class="np-grid-2">
          <div class="np-field">
            <label>自动刷新周期（分钟）</label>
            <input v-model.number="form.intervalMinutes" type="number" min="5" max="1440" />
          </div>
          <div class="np-field">
            <label>超阈值告警（%）</label>
            <input v-model.number="form.alertThreshold" type="number" min="50" max="100" />
          </div>
        </div>
        <label class="np-check-inline">
          <input v-model="form.alertEnabled" type="checkbox" />
          <span>达到阈值时发送桌面系统告警</span>
        </label>
        <div class="np-actions-row">
          <button class="desktop-primary np-btn" :disabled="busy" @click="save()">保存并启用</button>
          <button class="desktop-secondary np-btn" :disabled="busy" @click="clearConfig()">清除本机配置</button>
        </div>
      </section>
    </main>
  </div>
</template>
