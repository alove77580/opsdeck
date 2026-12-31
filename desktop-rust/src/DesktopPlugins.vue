<script setup lang="ts">
// 作者：Lethe；创建日期：2026-12-11。
// 2026-12-22：按 WinShun 中性质感重构插件市场（专属图标徽章、滑动分段筛选、双列卡片、单焦点按钮、商店级详情弹窗与丝滑过渡）。
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import Icon from './Icon.vue'
import SettingsSegmented from './SettingsSegmented.vue'
import SettingsToggle from './SettingsToggle.vue'
import { desktopAction } from './desktopClient'

const props = defineProps<{
  native: boolean
  initialPluginId?: string
  initialChannel?: 'stable' | 'beta' | ''
  initialView?: 'updates' | ''
}>()

const permissionMeta: Record<string, { label: string; icon: string }> = {
  windows: { label: '独立窗口', icon: 'grid' },
  tray: { label: '托盘展示', icon: 'activity' },
  settings: { label: '设置入口', icon: 'settings' },
  secrets: { label: '加密凭据', icon: 'lock' },
  storage: { label: '插件数据', icon: 'hard-drive' },
  http: { label: '网络请求', icon: 'globe' },
  notifications: { label: '系统通知', icon: 'bell' },
  audio: { label: '提示音效', icon: 'volume' },
  confirm: { label: '操作确认', icon: 'check' },
  localSystem: { label: '本机文件/进程', icon: 'terminal' },
  background: { label: '后台常驻', icon: 'zap' },
  session: { label: '只读会话', icon: 'shield' },
  lan: { label: '局域网联机', icon: 'topology' }
}

interface PluginItem {
  id: string
  manifest: any
  installedManifest?: any
  installedVersion?: string | null
  installDir?: string | null
  inCatalog?: boolean
  enabled: boolean
  background: boolean
  backgroundRecommended?: boolean
  running: boolean
  error?: string
  compatible: boolean
  revoked: boolean
  updateAvailable: boolean
}

const center = ref<{
  busy: boolean
  marketError: string
  operation: { id: string; phase: string; downloaded: number; total: number } | null
  channel: string
  plugins: PluginItem[]
  nodeAvailable: boolean
}>({
  busy: false,
  marketError: '',
  operation: null,
  channel: 'stable',
  plugins: [],
  nodeAvailable: true
})

const tab = ref<'market' | 'installed'>('market')
const query = ref('')
const filter = ref<'all' | 'updates'>('all')
const loading = ref(true)
const pending = ref(false)
const refreshing = ref(false)
const activeOpId = ref('')
const updatingAll = ref(false)
const updateAllProgress = ref('')
const statusText = ref('')
const statusIsError = ref(false)
const searchInputRef = ref<HTMLInputElement | null>(null)
const detailItem = ref<PluginItem | null>(null)
const uninstallItem = ref<PluginItem | null>(null)
const clearDataOnUninstall = ref(false)
let statusTimer: ReturnType<typeof setTimeout> | undefined

const installedPlugins = computed(() => center.value.plugins.filter(p => Boolean(p.installedVersion)))
const marketPlugins = computed(() => center.value.plugins.filter(p => p.inCatalog !== false))
const installedCount = computed(() => installedPlugins.value.length)
const marketInstalledCount = computed(() => marketPlugins.value.filter(p => Boolean(p.installedVersion)).length)
const updatablePlugins = computed(() => marketPlugins.value.filter(p => p.updateAvailable && p.compatible && !p.revoked))
const updatesCount = computed(() => marketPlugins.value.filter(p => p.updateAvailable).length)
const totalCount = computed(() => marketPlugins.value.length)
const displayCount = computed(() => tab.value === 'installed' ? installedCount.value : totalCount.value)
const mutatingBusy = computed(() => updatingAll.value || Boolean(activeOpId.value) || center.value.busy)
const refreshBusy = computed(() => refreshing.value || mutatingBusy.value)
function isItemMutating(id: string) {
  return activeOpId.value === id || center.value.operation?.id === id
}

const tabOptions = computed<Array<{ value: 'market' | 'installed'; label: string }>>(() => [
  { value: 'market', label: '市场' },
  { value: 'installed', label: installedCount.value ? `已安装 ${installedCount.value}` : '已安装' }
])
const channelOptions: Array<{ value: 'stable' | 'beta'; label: string }> = [
  { value: 'stable', label: '稳定版' },
  { value: 'beta', label: '测试版' }
]
const filterOptions = computed<Array<{ value: 'all' | 'updates'; label: string }>>(() => [
  { value: 'all', label: '全部' },
  { value: 'updates', label: updatesCount.value ? `可更新 ${updatesCount.value}` : '可更新' }
])

const visiblePlugins = computed(() => {
  const kw = query.value.trim().toLowerCase()
  const base = tab.value === 'installed' ? installedPlugins.value : marketPlugins.value
  return base.filter(item => {
    if (filter.value === 'updates' && !item.updateAvailable) return false
    if (!kw) return true
    const hay = `${item.manifest?.name || ''} ${item.manifest?.description || ''} ${item.manifest?.author || ''} ${item.id}`.toLowerCase()
    return hay.includes(kw)
  })
})

const showHero = computed(() => tab.value === 'market' && !query.value.trim() && filter.value === 'all' && !loading.value && marketPlugins.value.length > 0)
const showSkeleton = computed(() => loading.value && !center.value.plugins.length)

function pluginVisual(item: PluginItem): { icon: string; tone: string } {
  const id = (item.id || '').toLowerCase()
  if (id.includes('ai-usage')) return { icon: 'sparkles', tone: 'indigo' }
  if (id.includes('config-diff')) return { icon: 'file', tone: 'cyan' }
  if (id.includes('log-insight')) return { icon: 'history', tone: 'amber' }
  if (id.includes('nginx')) return { icon: 'globe', tone: 'emerald' }
  return { icon: 'box', tone: 'slate' }
}

function statusLabel(item: PluginItem) {
  if (!item.installedVersion) return ''
  if (item.error) return '异常'
  if (item.updateAvailable) return '可更新'
  if (!item.enabled) return '已停用'
  if (item.running) return item.background ? '后台中' : '运行中'
  return '已启用'
}

function statusTone(item: PluginItem) {
  if (!item.installedVersion) return 'idle'
  if (item.error) return 'err'
  if (item.updateAvailable) return 'accent'
  if (!item.enabled) return 'muted'
  if (item.running) return 'ok'
  return 'info'
}

function primaryWindowId(item: PluginItem) {
  const mf = item.installedManifest || item.manifest
  const settingsId = mf?.contributes?.settings
  const list = mf?.contributes?.windows || []
  return list.find((w: any) => w.id !== settingsId)?.id || ''
}

function settingsWindowId(item: PluginItem) {
  const mf = item.installedManifest || item.manifest
  return mf?.contributes?.settings || ''
}

function operationPercent(item: PluginItem) {
  const op = center.value.operation
  if (!op || op.id !== item.id || !op.total) return 0
  return Math.min(100, Math.max(0, Math.round((op.downloaded / op.total) * 100)))
}

function setStatus(text: string, isError = false, autoClear = true) {
  clearTimeout(statusTimer)
  statusText.value = text
  statusIsError.value = isError
  if (text && autoClear && !isError) {
    statusTimer = setTimeout(() => {
      if (statusText.value === text) statusText.value = ''
    }, 3200)
  }
}

function onCardPointerMove(event: PointerEvent) {
  const el = event.currentTarget as HTMLElement | null
  if (!el) return
  const rect = el.getBoundingClientRect()
  el.style.setProperty('--mx', `${event.clientX - rect.left}px`)
  el.style.setProperty('--my', `${event.clientY - rect.top}px`)
}

function loadPreviewFallback() {
  center.value = { busy: false, marketError: '', operation: null, channel: 'stable', nodeAvailable: true, plugins: [] }
  loading.value = false
  setStatus('请在云舵客户端中连接签名插件市场', false, false)
}

let pluginStateSeq = 0
let channelReqSeq = 0
let requestedChannel: 'stable' | 'beta' | null = null
let silentSyncInFlight = false
function applySnapshot(result: any) {
  if (!result?.plugins) return
  center.value = result
  if (detailItem.value) {
    const refreshed = center.value.plugins.find(p => p.id === detailItem.value!.id)
    if (refreshed) detailItem.value = refreshed
  }
}

async function syncSnapshotSilent() {
  if (!props.native || pending.value || silentSyncInFlight) return
  silentSyncInFlight = true
  const seq = pluginStateSeq
  try {
    const result = await desktopAction('plugins', { action: 'list' })
    // 若静默拉取期间发起了用户主动操作，以主动操作的最新返回值覆盖。
    if (seq !== pluginStateSeq) return
    applySnapshot(result)
  } catch { /* 后台同步失败不覆盖当前提示与已展示列表 */ } finally {
    silentSyncInFlight = false
  }
}

async function callPlugin(action: string, extra: Record<string, any> = {}) {
  if (!props.native) {
    loadPreviewFallback()
    return
  }
  // 打开已安装插件或目录不占用市场操作状态，也不受刷新/其他插件下载阻塞。
  if (action === 'open' || action === 'open-dir') {
    try {
      await desktopAction('plugins', { action, ...extra })
    } catch (err) {
      setStatus((err as Error).message || '插件打开失败', true, false)
    }
    return
  }
  const reqSeq = ++pluginStateSeq
  let chSeq = 0
  if (action === 'channel' && (extra.channel === 'stable' || extra.channel === 'beta')) {
    chSeq = ++channelReqSeq
    requestedChannel = extra.channel
  }
  const isRefreshAction = action === 'refresh' || action === 'channel'
  const opTarget = action === 'install-local'
    ? '__local__'
    : ['install', 'enable', 'disable', 'uninstall', 'background'].includes(action)
      ? String(extra.id || '')
      : ''
  pending.value = true
  if (isRefreshAction) refreshing.value = true
  if (opTarget) activeOpId.value = opTarget
  if ((action === 'refresh' && !center.value.plugins.length) || action === 'channel') loading.value = true
  setStatus('')
  try {
    const result = await desktopAction('plugins', { action, ...extra })
    if (reqSeq !== pluginStateSeq) return
    applySnapshot(result)
    if (action === 'refresh') setStatus(result?.marketError ? result.marketError : '插件市场已同步', Boolean(result?.marketError), !result?.marketError)
    else if (action === 'install') setStatus('插件已就绪')
    else if (action === 'uninstall') setStatus('插件已卸载')
    else if (action === 'enable') setStatus('已启用插件')
    else if (action === 'disable') setStatus('已停用插件')
    else if (action !== 'list') setStatus('已保存')
  } catch (err) {
    if (reqSeq !== pluginStateSeq) return
    setStatus((err as Error).message || '插件操作失败', true, false)
    // 失败后立即静默校正快照，防止界面停留在旧 busy/progress 状态。
    pending.value = false
    void syncSnapshotSilent()
  } finally {
    if (chSeq > 0 && chSeq === channelReqSeq) requestedChannel = null
    if (reqSeq === pluginStateSeq) {
      pending.value = false
      refreshing.value = false
      activeOpId.value = ''
      loading.value = false
    }
  }
}

async function importLocalPlugin() {
  if (!props.native) {
    loadPreviewFallback()
    return
  }
  try {
    const picked = await desktopAction<{ path?: string | null }>('pick-file', {
      title: '选择云舵插件包（.opsp）',
      kind: 'opsp'
    })
    const path = picked?.path?.trim()
    if (!path) return
    const prevIds = new Set(center.value.plugins.filter(p => p.installedVersion).map(p => p.id))
    await callPlugin('install-local', { path })
    const newlyInstalled = center.value.plugins.find(p => p.installedVersion && !prevIds.has(p.id))
    if (newlyInstalled) {
      setStatus(`已导入 ${newlyInstalled.manifest?.name || newlyInstalled.id} v${newlyInstalled.installedVersion}`)
      tab.value = 'installed'
      detailItem.value = newlyInstalled
    }
  } catch (err) {
    setStatus((err as Error).message || '本地导入失败', true, false)
  }
}

async function installFromDetail(item: PluginItem) {
  await callPlugin('install', { id: item.id })
}

function handlePrimaryAction(item: PluginItem) {
  if (!item.installedVersion || item.updateAvailable) {
    void callPlugin('install', { id: item.id })
    return
  }
  if (!item.enabled) {
    void callPlugin('enable', { id: item.id })
    return
  }
  const win = primaryWindowId(item) || settingsWindowId(item)
  if (win) void callPlugin('open', { id: item.id, window: win })
  else detailItem.value = item
}

function primaryActionLabel(item: PluginItem) {
  if (center.value.operation?.id === item.id) {
    const pct = operationPercent(item)
    return pct > 0 ? `${pct}%` : '处理中…'
  }
  if (isItemMutating(item.id)) return '处理中…'
  if (!item.installedVersion) return '获取'
  if (item.updateAvailable) return '更新'
  if (!item.enabled) return '启用'
  if (primaryWindowId(item)) return '打开'
  return '详情'
}

function isPrimaryActionDisabled(item: PluginItem) {
  const isOpenAction = Boolean(item.installedVersion && !item.updateAvailable && item.enabled)
  // 已安装且启用的插件在刷新或下载其他插件时仍可随时打开或查看详情。
  if (isOpenAction) return isItemMutating(item.id)
  if (mutatingBusy.value) return true
  if (!item.installedVersion || item.updateAvailable) {
    return !item.compatible || item.revoked
  }
  return false
}

let openPluginSeq = 0
async function openPluginById(id: string, channel?: string) {
  const targetId = id.trim()
  if (!targetId) return
  const seq = ++openPluginSeq
  if (props.native) {
    const effectiveChannel = requestedChannel ?? center.value.channel
    if ((channel === 'stable' || channel === 'beta') && effectiveChannel !== channel) {
      await callPlugin('channel', { channel })
    } else if (!center.value.plugins.length) {
      await callPlugin('refresh')
    }
  }
  if (seq !== openPluginSeq) return
  const found = center.value.plugins.find(p => p.id === targetId)
  if (found) {
    tab.value = 'market'
    detailItem.value = found
  } else if (props.native) {
    await callPlugin('refresh')
    if (seq !== openPluginSeq) return
    const retry = center.value.plugins.find(p => p.id === targetId)
    if (retry) {
      tab.value = 'market'
      detailItem.value = retry
    } else {
      setStatus(`未在当前通道找到插件：${targetId}`, true, false)
    }
  }
}

function handleExternalOpenPlugin(event: Event) {
  const detail = (event as CustomEvent<{ id?: string; channel?: string }>).detail
  if (detail?.id) {
    if (props.native) void desktopAction('take-pending-market-plugin').catch(() => {})
    void openPluginById(detail.id, detail.channel)
  }
}

async function openUpdatesView(channel?: string) {
  if (props.native) {
    const effectiveChannel = requestedChannel ?? center.value.channel
    if ((channel === 'stable' || channel === 'beta') && effectiveChannel !== channel) {
      await callPlugin('channel', { channel })
    } else if (!center.value.plugins.length) {
      await callPlugin('refresh')
    }
  }
  tab.value = 'market'
  filter.value = 'updates'
  detailItem.value = null
}

function handleExternalOpenUpdates(event: Event) {
  const detail = (event as CustomEvent<{ channel?: string }>).detail
  if (props.native) void desktopAction('take-pending-market-plugin').catch(() => {})
  void openUpdatesView(detail?.channel)
}

async function updateAllPlugins() {
  if (!props.native) {
    loadPreviewFallback()
    return
  }
  if (mutatingBusy.value) return
  const targets = updatablePlugins.value.map(item => ({ id: item.id, name: item.manifest?.name || item.id }))
  if (!targets.length) return
  updatingAll.value = true
  pending.value = true
  let succeeded = 0
  const failures: string[] = []
  try {
    for (let i = 0; i < targets.length; i++) {
      const target = targets[i]
      activeOpId.value = target.id
      updateAllProgress.value = `更新中 (${i + 1}/${targets.length})`
      setStatus(`正在更新 ${target.name}（${i + 1}/${targets.length}）…`, false, false)
      try {
        const result = await desktopAction('plugins', { action: 'install', id: target.id })
        applySnapshot(result)
        succeeded++
      } catch (err) {
        failures.push(`${target.name}：${(err as Error).message || '失败'}`)
      }
    }
    if (failures.length === 0) {
      setStatus(`已全部更新完成（共 ${succeeded} 个插件）`)
      if (filter.value === 'updates' && !updatesCount.value) filter.value = 'all'
    } else {
      setStatus(`已更新 ${succeeded} 个，失败 ${failures.length} 个：${failures.join('；')}`, true, false)
    }
  } finally {
    updatingAll.value = false
    updateAllProgress.value = ''
    activeOpId.value = ''
    pending.value = false
    void syncSnapshotSilent()
  }
}

function askUninstall(item: PluginItem) {
  clearDataOnUninstall.value = false
  uninstallItem.value = item
}

function startUninstallFromDetail() {
  if (!detailItem.value) return
  const target = detailItem.value
  detailItem.value = null
  askUninstall(target)
}

async function confirmUninstall() {
  const item = uninstallItem.value
  uninstallItem.value = null
  if (!item) return
  await callPlugin('uninstall', { id: item.id, clearData: clearDataOnUninstall.value })
}

async function syncPlugins() {
  const initSeq = openPluginSeq
  await callPlugin('list')
  if (props.native && !center.value.plugins.length) {
    await callPlugin('refresh')
  }
  if (initSeq !== openPluginSeq) return
  let targetId = props.initialPluginId || ''
  let targetChannel = props.initialChannel || ''
  let targetView = props.initialView || ''
  if (props.native) {
    try {
      const pendingTarget = await desktopAction<{ target?: { id?: string; channel?: string; view?: string } | null }>('take-pending-market-plugin')
      if (initSeq !== openPluginSeq) return
      if (pendingTarget?.target?.id) {
        targetId = pendingTarget.target.id
        targetChannel = pendingTarget.target.channel === 'stable' || pendingTarget.target.channel === 'beta' ? pendingTarget.target.channel : ''
      } else if (pendingTarget?.target?.view === 'updates') {
        targetView = 'updates'
        targetChannel = pendingTarget.target.channel === 'stable' || pendingTarget.target.channel === 'beta' ? pendingTarget.target.channel : ''
      }
    } catch { /* 忽略非原生预览或旧状态 */ }
  }
  if (initSeq !== openPluginSeq) return
  if (targetId) {
    await openPluginById(targetId, targetChannel || undefined)
  } else if (targetView === 'updates') {
    await openUpdatesView(targetChannel || undefined)
  }
}

function onKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape') {
    if (uninstallItem.value) { uninstallItem.value = null; return }
    if (detailItem.value) { detailItem.value = null; return }
  }
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'f') {
    event.preventDefault()
    searchInputRef.value?.focus()
    searchInputRef.value?.select()
  }
}

watch(() => props.native, (ready) => {
  if (ready) void syncPlugins()
})

function handlePluginsChanged() {
  void syncSnapshotSilent()
}

function handlePluginsProgress(event: Event) {
  const detail = (event as CustomEvent<{ id: string; phase: string; downloaded: number; total: number } | null>).detail
  center.value = { ...center.value, operation: detail || null, busy: Boolean(detail) }
}

onMounted(() => {
  window.addEventListener('yunduo:open-plugin-detail', handleExternalOpenPlugin)
  window.addEventListener('yunduo:open-plugin-updates', handleExternalOpenUpdates)
  window.addEventListener('yunduo:plugins-changed', handlePluginsChanged)
  window.addEventListener('yunduo:plugins-progress', handlePluginsProgress)
  window.addEventListener('keydown', onKeydown)
  void syncPlugins()
})

onUnmounted(() => {
  clearTimeout(statusTimer)
  window.removeEventListener('yunduo:open-plugin-detail', handleExternalOpenPlugin)
  window.removeEventListener('yunduo:open-plugin-updates', handleExternalOpenUpdates)
  window.removeEventListener('yunduo:plugins-changed', handlePluginsChanged)
  window.removeEventListener('yunduo:plugins-progress', handlePluginsProgress)
  window.removeEventListener('keydown', onKeydown)
})
</script>

<template>
  <div class="pm-shell">
    <!-- 顶部标题栏 -->
    <header class="pm-header">
      <div class="pm-header-title">
        <h1>插件市场</h1>
        <span v-if="displayCount" class="pm-count-chip">{{ displayCount }}</span>
      </div>
      <div class="pm-header-actions">
        <button
          v-if="updatablePlugins.length > 0"
          type="button"
          class="pm-btn-primary"
          :disabled="mutatingBusy"
          title="依次更新当前通道全部可升级插件"
          @click="updateAllPlugins()"
        >
          <Icon name="download" :size="14" />
          <span>{{ updatingAll ? updateAllProgress : `全部更新 (${updatablePlugins.length})` }}</span>
        </button>
        <button
          type="button"
          class="pm-ghost-btn"
          :disabled="mutatingBusy"
          title="导入本地 .opsp 插件包"
          @click="importLocalPlugin()"
        >
          <Icon name="upload" :size="14" />
          <span>本地安装</span>
        </button>
        <button
          type="button"
          class="pm-ghost-btn"
          :class="{ spinning: refreshing }"
          :disabled="refreshBusy"
          title="刷新市场列表"
          @click="callPlugin('refresh')"
        >
          <Icon name="refresh" :size="14" />
          <span>刷新</span>
        </button>
      </div>
    </header>

    <!-- 一体式工具条（全部左右分段切换，无下拉框） -->
    <div class="pm-toolbar">
      <SettingsSegmented
        v-model="tab"
        :options="tabOptions"
        aria-label="插件视图"
      />
      <div class="pm-toolbar-right">
        <div class="pm-search">
          <Icon name="search" :size="13" class="pm-search-icon" />
          <input
            ref="searchInputRef"
            v-model="query"
            type="text"
            spellcheck="false"
            placeholder="搜索插件…"
            aria-label="搜索插件"
          >
          <button
            v-if="query"
            type="button"
            class="pm-search-clear"
            aria-label="清空搜索"
            @click="query = ''; searchInputRef?.focus()"
          >
            <Icon name="close" :size="11" />
          </button>
          <kbd v-else class="pm-search-kbd">Ctrl+F</kbd>
        </div>
        <SettingsSegmented
          :model-value="center.channel"
          :options="channelOptions"
          :disabled="refreshBusy"
          aria-label="发布通道"
          @change="(v: string) => callPlugin('channel', { channel: v })"
        />
        <SettingsSegmented
          v-model="filter"
          :options="filterOptions"
          aria-label="筛选插件"
        />
      </div>
    </div>

    <!-- 状态提示条 -->
    <Transition name="pm-fade">
      <div v-if="center.marketError" class="pm-banner error" role="alert">
        <Icon name="shield" :size="14" />
        <span>{{ center.marketError }}</span>
      </div>
    </Transition>

    <!-- 轻量精选摘要条 -->
    <Transition name="pm-fade">
      <section v-if="showHero" class="pm-hero" :class="{ 'has-updates': updatesCount > 0 }">
        <div class="pm-hero-left">
          <span class="pm-hero-badge">
            <Icon :name="updatesCount > 0 ? 'download' : 'sparkles'" :size="14" />
          </span>
          <div class="pm-hero-copy">
            <strong>{{ updatesCount > 0 ? `有 ${updatesCount} 个插件可升级` : '签名插件生态 · 独立更新' }}</strong>
            <small>{{ updatesCount > 0 ? '点击右侧查看待更新列表，升级过程保留原有配置与密钥。' : `当前 ${center.channel === 'beta' ? '测试版' : '稳定版'}通道 · 已收录 ${totalCount} 款签名插件（本机已安装 ${marketInstalledCount} 款），按需启动更省内存。` }}</small>
          </div>
        </div>
        <div v-if="updatesCount > 0" class="pm-hero-actions" style="display:flex;gap:8px;align-items:center;flex-shrink:0;">
          <button
            type="button"
            class="pm-ghost-btn"
            @click="filter = 'updates'"
          >
            查看可更新
          </button>
          <button
            v-if="updatablePlugins.length > 0"
            type="button"
            class="pm-btn-primary"
            :disabled="mutatingBusy"
            @click="updateAllPlugins()"
          >
            {{ updatingAll ? updateAllProgress : `全部更新 (${updatablePlugins.length})` }}
          </button>
        </div>
        <button
          v-else-if="installedCount > 0"
          type="button"
          class="pm-ghost-btn"
          @click="tab = 'installed'"
        >
          管理已安装
        </button>
      </section>
    </Transition>

    <!-- 骨架屏加载态 -->
    <div v-if="showSkeleton" class="pm-grid" aria-busy="true">
      <div v-for="n in 4" :key="n" class="pm-card pm-skeleton">
        <div class="pm-card-head">
          <span class="pm-sk-icon"></span>
          <div class="pm-sk-lines">
            <i class="w-40"></i>
            <i class="w-25"></i>
          </div>
        </div>
        <div class="pm-sk-body">
          <i class="w-90"></i>
          <i class="w-65"></i>
        </div>
        <div class="pm-sk-foot">
          <i class="w-20"></i>
          <i class="w-22 btn"></i>
        </div>
      </div>
    </div>

    <!-- 插件双列网格 -->
    <TransitionGroup v-else-if="visiblePlugins.length" name="pm-list" tag="div" class="pm-grid">
      <article
        v-for="item in visiblePlugins"
        :key="item.id"
        class="pm-card"
        :class="{ 'is-disabled': item.installedVersion && !item.enabled, 'is-update': item.updateAvailable }"
        @pointermove="onCardPointerMove"
      >
        <div class="pm-card-head">
          <span class="pm-icon-badge" :data-tone="pluginVisual(item).tone">
            <Icon :name="pluginVisual(item).icon" :size="19" />
          </span>
          <div class="pm-card-meta">
            <strong class="pm-card-name">{{ item.manifest?.name || item.id }}</strong>
            <small class="pm-card-sub">
              <span>{{ item.manifest?.author || '云舵官方' }}</span>
              <span class="pm-dot">·</span>
              <span class="pm-ver">{{ item.installedVersion ? `v${item.installedVersion}` : `v${item.manifest?.version || '—'}` }}</span>
              <template v-if="item.updateAvailable">
                <span class="pm-arrow">→</span>
                <span class="pm-ver-new">v{{ item.manifest?.version }}</span>
              </template>
            </small>
          </div>
          <span v-if="statusLabel(item)" class="pm-status" :data-tone="statusTone(item)">
            <i></i>{{ statusLabel(item) }}
          </span>
        </div>

        <p class="pm-card-desc">{{ item.manifest?.description || '暂无插件简介' }}</p>

        <div v-if="center.operation?.id === item.id" class="pm-progress">
          <div class="pm-progress-track">
            <span
              class="pm-progress-fill"
              :class="{ indeterminate: !center.operation.total }"
              :style="center.operation.total ? { width: `${operationPercent(item)}%` } : undefined"
            ></span>
          </div>
          <small>{{ center.operation.phase }}<template v-if="center.operation.total"> · {{ operationPercent(item) }}%</template></small>
        </div>

        <p v-if="!item.compatible" class="pm-inline-warn">与当前系统或客户端版本不兼容</p>
        <p v-else-if="item.revoked" class="pm-inline-warn">市场版本已撤回，暂不可下载</p>
        <p v-else-if="item.error" class="pm-inline-warn">{{ item.error }}</p>

        <!-- 已安装视图专属：后台常驻药丸开关 -->
        <div v-if="tab === 'installed' && item.installedVersion" class="pm-bg-bar">
          <div class="pm-bg-copy">
            <strong>后台常驻</strong>
            <small>{{ (item.installedManifest || item.manifest)?.lanNativeBackground ? '零 WebView 原生后台监听，关闭窗口仍可收到局域网邀请' : item.backgroundRecommended ? '推荐开启以保持提醒与刷新' : '关闭后按需启动更省内存' }}</small>
          </div>
          <SettingsToggle
            :model-value="item.background"
            :disabled="mutatingBusy"
            :aria-label="`${item.manifest?.name || item.id}后台常驻`"
            @change="(val: boolean) => callPlugin('background', { id: item.id, background: val })"
          />
        </div>

        <footer class="pm-card-foot">
          <div class="pm-foot-left">
            <button type="button" class="pm-link-btn" @click="detailItem = item">详情</button>
            <button
              v-if="item.installedVersion && item.enabled && settingsWindowId(item)"
              type="button"
              class="pm-icon-mini pm-settings-entry"
              title="插件设置"
              :aria-label="`${item.manifest?.name || item.id}设置`"
              :disabled="isItemMutating(item.id)"
              @click="callPlugin('open', { id: item.id, window: settingsWindowId(item) })"
            >
              <Icon name="settings" :size="15" /><span>设置</span>
            </button>
            <button
              v-if="item.installedVersion && item.enabled"
              type="button"
              class="pm-link-btn subtle"
              :disabled="mutatingBusy"
              @click="callPlugin('disable', { id: item.id })"
            >
              停用
            </button>
          </div>

          <button
            type="button"
            class="pm-btn-primary"
            :class="{ soft: item.installedVersion && !item.updateAvailable && item.enabled }"
            :disabled="isPrimaryActionDisabled(item)"
            @click="handlePrimaryAction(item)"
          >
            {{ primaryActionLabel(item) }}
          </button>
        </footer>
      </article>
    </TransitionGroup>

    <!-- 空状态 -->
    <div v-else class="pm-empty">
      <span class="pm-empty-icon">
        <Icon :name="filter === 'updates' ? 'check' : query ? 'search' : 'package'" :size="22" />
      </span>
      <strong>{{ filter === 'updates' ? '所有插件均为最新版本' : query ? '未找到匹配插件' : center.marketError ? '市场暂不可用' : '暂无可用插件' }}</strong>
      <small>{{ filter === 'updates' ? '切换至「全部」可浏览或管理所有扩展。' : query ? `没有与「${query}」相关的插件。` : center.marketError ? '已安装插件仍可正常打开与管理。' : '点击右上角「刷新」重新拉取市场目录。' }}</small>
      <div class="pm-empty-actions">
        <button v-if="query" type="button" class="pm-ghost-btn" @click="query = ''">清空搜索</button>
        <button v-else-if="filter === 'updates'" type="button" class="pm-ghost-btn" @click="filter = 'all'">查看全部</button>
        <button v-else type="button" class="pm-ghost-btn" :disabled="refreshBusy" @click="callPlugin('refresh')">重新同步</button>
      </div>
    </div>

    <!-- 轻量居中状态胶囊提示 -->
    <Teleport to="body">
      <Transition name="pm-toast">
        <div v-if="statusText" class="pm-toast" :class="{ error: statusIsError }" role="status">
          <i class="pm-toast-dot"></i>
          <span>{{ statusText }}</span>
        </div>
      </Transition>
    </Teleport>

    <!-- 商店级插件详情弹窗 -->
    <Teleport to="body">
      <Transition name="pm-modal">
        <div v-if="detailItem" class="pm-overlay" @click.self="detailItem = null">
          <div class="pm-modal" role="dialog" aria-modal="true" :aria-label="detailItem.manifest?.name || detailItem.id">
            <button type="button" class="pm-modal-close" aria-label="关闭详情" @click="detailItem = null">
              <Icon name="close" :size="14" />
            </button>

            <div class="pm-detail-hero">
              <span class="pm-icon-badge lg" :data-tone="pluginVisual(detailItem).tone">
                <Icon :name="pluginVisual(detailItem).icon" :size="24" />
              </span>
              <div class="pm-detail-title">
                <h2>{{ detailItem.manifest?.name || detailItem.id }}</h2>
                <p>{{ detailItem.manifest?.author || '云舵官方' }} · v{{ detailItem.manifest?.version || '—' }}<template v-if="detailItem.installedVersion"> · 已装 v{{ detailItem.installedVersion }}</template></p>
              </div>
              <button
                type="button"
                class="pm-btn-primary"
                :disabled="isPrimaryActionDisabled(detailItem)"
                @click="(!detailItem.installedVersion || detailItem.updateAvailable) ? installFromDetail(detailItem) : handlePrimaryAction(detailItem)"
              >
                {{ primaryActionLabel(detailItem) }}
              </button>
            </div>

            <div class="pm-modal-body">
              <p class="pm-detail-desc">{{ detailItem.manifest?.description || '暂无详细介绍' }}</p>

              <div v-if="detailItem.manifest?.releaseNotes" class="pm-detail-notes">
                <strong>更新说明</strong>
                <p>{{ detailItem.manifest.releaseNotes }}</p>
              </div>

              <div v-if="(detailItem.manifest?.permissions || []).length" class="pm-detail-block">
                <span class="pm-block-label">请求能力</span>
                <div class="pm-perm-list">
                  <span
                    v-for="perm in (detailItem.manifest?.permissions || [])"
                    :key="perm"
                    class="pm-perm-chip"
                  >
                    <Icon :name="permissionMeta[perm]?.icon || 'shield'" :size="12" />
                    <span>{{ permissionMeta[perm]?.label || perm }}</span>
                  </span>
                </div>
              </div>

              <dl class="pm-meta-grid">
                <div><dt>插件编号</dt><dd>{{ detailItem.id }}</dd></div>
                <div><dt>发布通道</dt><dd>{{ center.channel === 'beta' ? '测试版' : '稳定版' }}</dd></div>
                <div v-if="detailItem.installDir" class="full">
                  <dt>安装目录</dt>
                  <dd class="pm-path-dd">
                    <span :title="detailItem.installDir">{{ detailItem.installDir }}</span>
                    <button type="button" class="pm-icon-mini" title="打开目录" @click="callPlugin('open-dir', { id: detailItem.id })">
                      <Icon name="folder" :size="13" />
                    </button>
                  </dd>
                </div>
              </dl>
            </div>

            <footer class="pm-modal-foot">
              <button
                v-if="detailItem.installedVersion"
                type="button"
                class="pm-danger-link"
                @click="startUninstallFromDetail()"
              >
                卸载插件
              </button>
              <span v-else></span>
              <button type="button" class="pm-ghost-btn" @click="detailItem = null">关闭</button>
            </footer>
          </div>
        </div>
      </Transition>
    </Teleport>

    <!-- 卸载确认弹窗 -->
    <Teleport to="body">
      <Transition name="pm-modal">
        <div v-if="uninstallItem" class="pm-overlay" @click.self="uninstallItem = null">
          <div class="pm-modal sm" role="dialog" aria-modal="true">
            <h2 class="pm-confirm-title">卸载 {{ uninstallItem.manifest?.name || uninstallItem.id }}？</h2>
            <p class="pm-detail-desc">插件程序将被移除；保留配置后，重新安装可继续使用原有规则与数据。</p>
            <div class="pm-bg-bar compact">
              <div class="pm-bg-copy">
                <strong>同时清除本机数据</strong>
                <small>包含插件配置与本地加密密钥</small>
              </div>
              <SettingsToggle v-model="clearDataOnUninstall" aria-label="同时清除本机数据" />
            </div>
            <footer class="pm-modal-foot">
              <button type="button" class="pm-ghost-btn" @click="uninstallItem = null">取消</button>
              <button type="button" class="pm-btn-danger" @click="confirmUninstall()">确认卸载</button>
            </footer>
          </div>
        </div>
      </Transition>
    </Teleport>
  </div>
</template>

<style scoped>
/* ===== WinShun 插件市场局部设计变量 ===== */
.pm-shell,
.pm-overlay,
.pm-toast {
  --pm-card-bg: #ffffff;
  --pm-card-hover: #fbfcfe;
  --pm-surface-soft: rgba(15, 23, 42, 0.035);
  --pm-border: rgba(15, 23, 42, 0.09);
  --pm-border-strong: rgba(15, 23, 42, 0.16);
  --pm-ink: #0f172a;
  --pm-muted: #64748b;
  --pm-subtle: #94a3b8;
  --pm-accent: #2563eb;
  --pm-accent-hover: #1d4ed8;
  --pm-shadow: 0 1px 3px rgba(15, 23, 42, 0.05);
  --pm-shadow-hover: 0 10px 26px rgba(15, 23, 42, 0.09);
  --pm-spotlight: rgba(37, 99, 235, 0.055);
  --pm-modal-bg: #ffffff;
  --pm-kbd-bg: rgba(15, 23, 42, 0.06);
}

.pm-shell {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 14px;
  max-width: 980px;
  margin: 0 auto;
  color: var(--pm-ink);
}

:global(:root[data-rust-theme=dark] .pm-shell),
:global(:root[data-rust-theme=dark] .pm-overlay),
:global(:root[data-rust-theme=dark] .pm-toast) {
  --pm-card-bg: rgba(31, 33, 40, 0.88);
  --pm-card-hover: rgba(37, 40, 48, 0.94);
  --pm-surface-soft: rgba(255, 255, 255, 0.04);
  --pm-border: rgba(255, 255, 255, 0.085);
  --pm-border-strong: rgba(255, 255, 255, 0.16);
  --pm-ink: #f1f5f9;
  --pm-muted: #9aa4b4;
  --pm-subtle: #6e7787;
  --pm-accent: #3b82f6;
  --pm-accent-hover: #60a5fa;
  --pm-shadow: 0 2px 8px rgba(0, 0, 0, 0.2);
  --pm-shadow-hover: 0 12px 30px rgba(0, 0, 0, 0.36);
  --pm-spotlight: rgba(96, 165, 250, 0.08);
  --pm-modal-bg: #1e2027;
  --pm-kbd-bg: rgba(255, 255, 255, 0.08);
}

/* 节日主题激活时统一映射宿主语义令牌，无需逐个节日复制规则 */
:global(:root[data-rust-skin]:not([data-rust-skin=default]) .pm-shell),
:global(:root[data-rust-skin]:not([data-rust-skin=default]) .pm-overlay),
:global(:root[data-rust-skin]:not([data-rust-skin=default]) .pm-toast) {
  --pm-card-bg: var(--surface, #ffffff);
  --pm-card-hover: var(--glass-strong, #fbfcfe);
  --pm-surface-soft: var(--surface-2, rgba(15, 23, 42, 0.04));
  --pm-border: var(--border, rgba(15, 23, 42, 0.1));
  --pm-border-strong: var(--border-strong, rgba(15, 23, 42, 0.18));
  --pm-ink: var(--text-1, #0f172a);
  --pm-muted: var(--text-3, #64748b);
  --pm-subtle: var(--text-4, #94a3b8);
  --pm-accent: var(--glass-accent, #2563eb);
  --pm-accent-hover: var(--glass-accent-hover, #1d4ed8);
  --pm-spotlight: var(--accent-soft, rgba(37, 99, 235, 0.08));
  --pm-modal-bg: var(--glass-solid, #ffffff);
  --pm-kbd-bg: var(--surface-3, rgba(15, 23, 42, 0.07));
}

/* ===== 顶部标题栏 ===== */
.pm-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}
.pm-header-title {
  display: flex;
  align-items: center;
  gap: 10px;
}
.pm-header-title h1 {
  margin: 0;
  font-size: 20px;
  font-weight: 650;
  letter-spacing: -0.02em;
  color: var(--pm-ink);
}
.pm-count-chip {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 22px;
  height: 20px;
  padding: 0 7px;
  border-radius: 99px;
  font-size: 11px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  background: var(--pm-kbd-bg);
  color: var(--pm-muted);
}
.pm-header-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}

/* ===== 一体式工具条 ===== */
.pm-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}
.pm-toolbar-right {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

/* 搜索框（彻底重置全局 input 样式，暗色对比清晰） */
.pm-search {
  position: relative;
  display: flex;
  align-items: center;
  width: 210px;
  height: 34px;
  padding: 0 8px 0 10px;
  border-radius: 9px;
  border: 1px solid var(--pm-border);
  background: var(--pm-surface-soft);
  transition: border-color 150ms ease, background-color 150ms ease, box-shadow 150ms ease;
}
.pm-search:hover {
  border-color: var(--pm-border-strong);
}
.pm-search:focus-within {
  border-color: var(--pm-accent);
  background: var(--pm-card-bg);
  box-shadow: 0 0 0 2px rgba(59, 130, 246, 0.18);
}
.pm-search-icon {
  color: var(--pm-subtle);
  flex-shrink: 0;
  margin-right: 7px;
}
.pm-search input {
  flex: 1;
  min-width: 0;
  height: 100% !important;
  min-height: 0 !important;
  padding: 0 !important;
  border: 0 !important;
  outline: none !important;
  background: transparent !important;
  box-shadow: none !important;
  color: var(--pm-ink) !important;
  font-size: 12.5px;
}
.pm-search input::placeholder {
  color: var(--pm-subtle);
}
.pm-search-kbd {
  flex-shrink: 0;
  padding: 1px 5px;
  border-radius: 5px;
  background: var(--pm-kbd-bg);
  color: var(--pm-muted);
  font-family: inherit;
  font-size: 10px;
  line-height: 16px;
}
.pm-search-clear {
  display: grid;
  place-items: center;
  width: 18px;
  height: 18px;
  padding: 0;
  border: 0;
  border-radius: 50%;
  background: var(--pm-kbd-bg);
  color: var(--pm-muted);
  cursor: pointer;
}
.pm-search-clear:hover {
  color: var(--pm-ink);
}

/* ===== 轻量提示条 / 精选横幅 ===== */
.pm-banner {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 14px;
  border-radius: 10px;
  border: 1px solid color-mix(in srgb, var(--err, #ef4444) 32%, transparent);
  background: var(--err-bg, rgba(239, 68, 68, 0.08));
  color: var(--err, #f87171);
  font-size: 12.5px;
}
:global(:root:not([data-rust-theme=dark]) .pm-banner.error) {
  color: var(--err, #b91c1c);
}

.pm-hero {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 14px 18px;
  border-radius: 14px;
  border: 1px solid var(--pm-border);
  background: linear-gradient(120deg, var(--pm-card-bg) 0%, var(--pm-surface-soft) 100%);
  box-shadow: var(--pm-shadow);
}
.pm-hero.has-updates {
  border-color: color-mix(in srgb, var(--pm-accent) 34%, transparent);
  background: linear-gradient(120deg, var(--accent-soft, rgba(59, 130, 246, 0.11)) 0%, var(--pm-card-bg) 70%);
}
.pm-hero-left {
  display: flex;
  align-items: center;
  gap: 12px;
  min-width: 0;
}
.pm-hero-badge {
  display: grid;
  place-items: center;
  width: 34px;
  height: 34px;
  border-radius: 10px;
  flex-shrink: 0;
  background: var(--accent-soft, rgba(59, 130, 246, 0.14));
  color: var(--pm-accent);
}
.pm-hero-copy {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.pm-hero-copy strong {
  font-size: 13.5px;
  font-weight: 600;
  color: var(--pm-ink);
}
.pm-hero-copy small {
  font-size: 12px;
  color: var(--pm-muted);
}

/* ===== 双列插件卡片网格 ===== */
.pm-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 14px;
}
@media (max-width: 760px) {
  .pm-grid {
    grid-template-columns: 1fr;
  }
}

.pm-card {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 16px 18px 14px;
  border-radius: 14px;
  border: 1px solid var(--pm-border);
  background: var(--pm-card-bg);
  box-shadow: var(--pm-shadow);
  overflow: hidden;
  transition: transform 180ms cubic-bezier(0.22, 1, 0.36, 1), border-color 180ms ease, background-color 180ms ease, box-shadow 180ms ease;
}
.pm-card::before {
  content: '';
  position: absolute;
  inset: 0;
  pointer-events: none;
  opacity: 0;
  background: radial-gradient(240px circle at var(--mx, 50%) var(--my, 50%), var(--pm-spotlight), transparent 68%);
  transition: opacity 220ms ease;
}
.pm-card:hover {
  transform: translateY(-2px);
  border-color: var(--pm-border-strong);
  background: var(--pm-card-hover);
  box-shadow: var(--pm-shadow-hover);
}
.pm-card:hover::before {
  opacity: 1;
}
.pm-card.is-update {
  border-color: rgba(59, 130, 246, 0.3);
}
.pm-card.is-disabled {
  opacity: 0.82;
}

.pm-card-head {
  position: relative;
  display: flex;
  align-items: center;
  gap: 12px;
}
.pm-icon-badge {
  display: grid;
  place-items: center;
  width: 42px;
  height: 42px;
  border-radius: 11px;
  flex-shrink: 0;
  border: 1px solid rgba(255, 255, 255, 0.14);
}
.pm-icon-badge.lg {
  width: 52px;
  height: 52px;
  border-radius: 14px;
}
.pm-icon-badge[data-tone="indigo"] {
  background: linear-gradient(145deg, rgba(99, 102, 241, 0.24), rgba(59, 130, 246, 0.16));
  color: #6366f1;
}
.pm-icon-badge[data-tone="cyan"] {
  background: linear-gradient(145deg, rgba(6, 182, 212, 0.24), rgba(59, 130, 246, 0.14));
  color: #0891b2;
}
.pm-icon-badge[data-tone="amber"] {
  background: linear-gradient(145deg, rgba(245, 158, 11, 0.22), rgba(249, 115, 22, 0.14));
  color: #d97706;
}
.pm-icon-badge[data-tone="emerald"] {
  background: linear-gradient(145deg, rgba(16, 185, 129, 0.22), rgba(20, 184, 166, 0.14));
  color: #059669;
}
.pm-icon-badge[data-tone="slate"] {
  background: linear-gradient(145deg, rgba(100, 116, 139, 0.2), rgba(71, 85, 105, 0.12));
  color: #475569;
}
:global(:root[data-rust-theme=dark] .pm-icon-badge[data-tone="indigo"]) { color: #a5b4fc; }
:global(:root[data-rust-theme=dark] .pm-icon-badge[data-tone="cyan"]) { color: #67e8f9; }
:global(:root[data-rust-theme=dark] .pm-icon-badge[data-tone="amber"]) { color: #fcd34d; }
:global(:root[data-rust-theme=dark] .pm-icon-badge[data-tone="emerald"]) { color: #6ee7b7; }
:global(:root[data-rust-theme=dark] .pm-icon-badge[data-tone="slate"]) { color: #cbd5e1; }

.pm-card-meta {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.pm-card-name {
  font-size: 14.5px;
  font-weight: 600;
  color: var(--pm-ink);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.pm-card-sub {
  display: flex;
  align-items: center;
  gap: 5px;
  font-size: 11.5px;
  color: var(--pm-muted);
  font-variant-numeric: tabular-nums;
}
.pm-dot { opacity: 0.5; }
.pm-arrow { opacity: 0.55; }
.pm-ver-new {
  color: var(--pm-accent);
  font-weight: 600;
}

.pm-status {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 22px;
  padding: 0 8px;
  border-radius: 99px;
  font-size: 11px;
  font-weight: 500;
  flex-shrink: 0;
  background: var(--pm-surface-soft);
  color: var(--pm-muted);
  border: 1px solid var(--pm-border);
}
.pm-status i {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: currentColor;
}
.pm-status[data-tone="ok"] { color: var(--ok, #10b981); border-color: color-mix(in srgb, var(--ok, #10b981) 30%, transparent); background: var(--ok-bg, rgba(16, 185, 129, 0.1)); }
.pm-status[data-tone="accent"] { color: var(--pm-accent); border-color: color-mix(in srgb, var(--pm-accent) 32%, transparent); background: var(--accent-soft, rgba(59, 130, 246, 0.12)); }
.pm-status[data-tone="err"] { color: var(--err, #ef4444); border-color: color-mix(in srgb, var(--err, #ef4444) 30%, transparent); background: var(--err-bg, rgba(239, 68, 68, 0.1)); }
.pm-status[data-tone="muted"] { opacity: 0.72; }

.pm-card-desc {
  position: relative;
  margin: 0;
  font-size: 12.5px;
  line-height: 1.55;
  color: var(--pm-muted);
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  min-height: 39px;
}

.pm-progress {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.pm-progress-track {
  height: 4px;
  border-radius: 99px;
  overflow: hidden;
  background: var(--pm-kbd-bg);
}
.pm-progress-fill {
  display: block;
  height: 100%;
  border-radius: inherit;
  background: var(--pm-accent);
  transition: width 220ms ease;
}
.pm-progress-fill.indeterminate {
  width: 38%;
  animation: pm-indeterminate 1.15s ease-in-out infinite;
}
.pm-progress small {
  font-size: 11px;
  color: var(--pm-muted);
}

.pm-inline-warn {
  position: relative;
  margin: 0;
  font-size: 11.5px;
  color: var(--err, #f87171);
}
:global(:root:not([data-rust-theme=dark]) .pm-inline-warn) {
  color: var(--err, #dc2626);
}

.pm-bg-bar {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 9px 12px;
  border-radius: 10px;
  border: 1px solid var(--pm-border);
  background: var(--pm-surface-soft);
}
.pm-bg-bar.compact {
  margin-bottom: 18px;
}
.pm-bg-copy {
  display: flex;
  flex-direction: column;
  gap: 1px;
}
.pm-bg-copy strong {
  font-size: 12.5px;
  font-weight: 550;
  color: var(--pm-ink);
}
.pm-bg-copy small {
  font-size: 11px;
  color: var(--pm-muted);
}

/* 卡片底部：左次右主 */
.pm-card-foot {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-top: auto;
  padding-top: 10px;
  border-top: 1px solid var(--pm-border);
}
.pm-foot-left {
  display: flex;
  align-items: center;
  gap: 6px;
}

/* ===== 统一按钮体系（WinShun 克制中性高对比，自动跟随默认/圣诞主题） ===== */
.pm-btn-primary {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  height: 30px;
  padding: 0 15px;
  border-radius: 8px;
  border: 1px solid var(--btn-primary-border, transparent);
  background: var(--btn-primary-bg, #18181b);
  color: var(--btn-primary-text, #ffffff);
  font-size: 12.5px;
  font-weight: 550;
  cursor: pointer;
  white-space: nowrap;
  transition: background-color 140ms ease, border-color 140ms ease, color 140ms ease, transform 120ms ease, opacity 140ms ease;
}
.pm-btn-primary:hover:not(:disabled) {
  background: var(--btn-primary-hover, #27272a);
}
.pm-btn-primary:active:not(:disabled) {
  transform: scale(0.97);
}
.pm-btn-primary.soft {
  background: var(--pm-surface-soft);
  border-color: var(--pm-border-strong);
  color: var(--pm-ink);
}
.pm-btn-primary.soft:hover:not(:disabled) {
  background: var(--pm-kbd-bg);
}
.pm-btn-primary:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.pm-ghost-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 30px;
  padding: 0 11px;
  border-radius: 8px;
  border: 1px solid var(--pm-border);
  background: var(--pm-surface-soft);
  color: var(--pm-ink);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
  transition: background-color 140ms ease, border-color 140ms ease;
}
.pm-ghost-btn:hover:not(:disabled) {
  border-color: var(--pm-border-strong);
  background: var(--pm-kbd-bg);
}
.pm-ghost-btn:disabled {
  opacity: 0.48;
  cursor: not-allowed;
}
.pm-ghost-btn.spinning svg {
  animation: pm-spin 900ms linear infinite;
}

.pm-link-btn {
  height: 26px;
  padding: 0 8px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--pm-muted);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  transition: background-color 140ms ease, color 140ms ease;
}
.pm-link-btn:hover:not(:disabled) {
  background: var(--pm-surface-soft);
  color: var(--pm-ink);
}
.pm-link-btn.subtle {
  color: var(--pm-subtle);
}

.pm-icon-mini {
  display: grid;
  place-items: center;
  width: 26px;
  height: 26px;
  padding: 0;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--pm-muted);
  cursor: pointer;
  transition: background-color 140ms ease, color 140ms ease;
}
.pm-icon-mini:hover:not(:disabled) {
  background: var(--pm-surface-soft);
  color: var(--pm-ink);
}

.pm-danger-link {
  border: 0;
  background: transparent;
  padding: 6px 8px;
  border-radius: 7px;
  font-size: 12.5px;
  color: #f87171;
  cursor: pointer;
  transition: background-color 140ms ease;
}
.pm-danger-link:hover {
  background: rgba(239, 68, 68, 0.12);
}
.pm-btn-danger {
  height: 30px;
  padding: 0 15px;
  border-radius: 8px;
  border: 0;
  background: #ef4444;
  color: #ffffff;
  font-size: 12.5px;
  font-weight: 550;
  cursor: pointer;
  transition: background-color 140ms ease;
}
.pm-btn-danger:hover {
  background: #dc2626;
}

/* ===== 骨架屏 ===== */
.pm-skeleton {
  pointer-events: none;
}
.pm-sk-icon {
  width: 42px;
  height: 42px;
  border-radius: 11px;
  background: var(--pm-kbd-bg);
  animation: pm-pulse 1.4s ease-in-out infinite;
}
.pm-sk-lines,
.pm-sk-body {
  display: flex;
  flex-direction: column;
  gap: 8px;
  flex: 1;
}
.pm-sk-foot {
  display: flex;
  justify-content: space-between;
  padding-top: 10px;
  border-top: 1px solid var(--pm-border);
}
.pm-skeleton i {
  display: block;
  height: 11px;
  border-radius: 6px;
  background: var(--pm-kbd-bg);
  animation: pm-pulse 1.4s ease-in-out infinite;
}
.pm-skeleton i.btn { height: 28px; border-radius: 8px; }
.pm-skeleton i.w-20 { width: 20%; }
.pm-skeleton i.w-22 { width: 22%; }
.pm-skeleton i.w-25 { width: 32%; }
.pm-skeleton i.w-40 { width: 48%; }
.pm-skeleton i.w-65 { width: 65%; }
.pm-skeleton i.w-90 { width: 90%; }

/* ===== 空状态 ===== */
.pm-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 56px 24px;
  border-radius: 14px;
  border: 1px dashed var(--pm-border-strong);
  background: var(--pm-surface-soft);
  text-align: center;
}
.pm-empty-icon {
  display: grid;
  place-items: center;
  width: 46px;
  height: 46px;
  border-radius: 13px;
  background: var(--pm-kbd-bg);
  color: var(--pm-muted);
  margin-bottom: 4px;
}
.pm-empty strong {
  font-size: 14px;
  font-weight: 600;
  color: var(--pm-ink);
}
.pm-empty small {
  font-size: 12.5px;
  color: var(--pm-muted);
}
.pm-empty-actions {
  margin-top: 8px;
}

/* ===== 轻量 Toast ===== */
.pm-toast {
  position: fixed;
  left: 50%;
  bottom: 24px;
  transform: translateX(-50%);
  z-index: 1080;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 8px 14px;
  border-radius: 999px;
  border: 1px solid var(--pm-border-strong);
  background: var(--pm-modal-bg);
  color: var(--pm-ink);
  font-size: 12.5px;
  box-shadow: 0 10px 28px rgba(0, 0, 0, 0.28);
}
.pm-toast-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--ok, #10b981);
}
.pm-toast.error .pm-toast-dot {
  background: var(--err, #ef4444);
}

/* ===== 详情与确认弹窗（Teleport 到 body，避开标题栏并限制高度） ===== */
.pm-overlay {
  position: fixed;
  inset: var(--desktop-height, 44px) 0 0;
  z-index: 1050;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 20px;
  overflow: hidden;
  background: var(--dialog-scrim);
  backdrop-filter: var(--dialog-scrim-filter);
  -webkit-backdrop-filter: var(--dialog-scrim-filter);
}
.pm-modal {
  position: relative;
  box-sizing: border-box;
  width: min(520px, 100%);
  max-height: 100%;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  padding: 0;
  border-radius: 16px;
  border: 1px solid var(--pm-border-strong);
  background: var(--pm-modal-bg);
  color: var(--pm-ink);
  box-shadow: 0 24px 64px rgba(0, 0, 0, 0.42);
}
.pm-modal.sm {
  width: min(400px, 100%);
  padding: 24px;
  overflow-y: auto;
  overscroll-behavior: contain;
}
.pm-modal-body {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 0 24px 4px;
  scrollbar-width: thin;
}
.pm-modal-close {
  position: absolute;
  top: 14px;
  right: 14px;
  z-index: 1;
  display: grid;
  place-items: center;
  width: 28px;
  height: 28px;
  padding: 0;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--pm-muted);
  cursor: pointer;
}
.pm-modal-close:hover {
  background: var(--pm-surface-soft);
  color: var(--pm-ink);
}
.pm-detail-hero {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 24px 56px 16px 24px;
  margin-bottom: 0;
}
.pm-detail-hero .pm-btn-primary {
  flex-shrink: 0;
}
.pm-detail-title {
  flex: 1;
  min-width: 0;
}
.pm-detail-title h2 {
  margin: 0;
  font-size: 18px;
  font-weight: 650;
  color: var(--pm-ink);
  overflow-wrap: anywhere;
}
.pm-detail-title p {
  margin: 3px 0 0;
  font-size: 12px;
  color: var(--pm-muted);
  font-variant-numeric: tabular-nums;
}
.pm-confirm-title {
  margin: 0 0 8px;
  font-size: 16.5px;
  font-weight: 650;
  color: var(--pm-ink);
}
.pm-detail-desc {
  margin: 0 0 16px;
  font-size: 13px;
  line-height: 1.6;
  color: var(--pm-muted);
}
.pm-detail-notes {
  padding: 11px 13px;
  margin-bottom: 16px;
  border-radius: 10px;
  border: 1px solid var(--pm-border);
  background: var(--pm-surface-soft);
}
.pm-detail-notes strong {
  display: block;
  font-size: 11.5px;
  font-weight: 600;
  color: var(--pm-ink);
  margin-bottom: 3px;
}
.pm-detail-notes p {
  margin: 0;
  font-size: 12px;
  line-height: 1.55;
  white-space: pre-line;
  color: var(--pm-muted);
}
.pm-detail-block {
  margin-bottom: 16px;
}
.pm-block-label {
  display: block;
  font-size: 11.5px;
  font-weight: 600;
  color: var(--pm-muted);
  margin-bottom: 8px;
}
.pm-perm-list {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.pm-perm-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 24px;
  padding: 0 9px;
  border-radius: 99px;
  border: 1px solid var(--pm-border);
  background: var(--pm-surface-soft);
  color: var(--pm-ink);
  font-size: 11.5px;
}
.pm-meta-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 10px 14px;
  margin: 0 0 18px;
  padding: 12px 14px;
  border-radius: 10px;
  border: 1px solid var(--pm-border);
  background: var(--pm-surface-soft);
}
.pm-meta-grid > div {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.pm-meta-grid > div.full {
  grid-column: 1 / -1;
}
.pm-meta-grid dt {
  font-size: 11px;
  color: var(--pm-subtle);
}
.pm-meta-grid dd {
  margin: 0;
  font-size: 12px;
  color: var(--pm-ink);
  word-break: break-all;
}
.pm-path-dd {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.pm-path-dd span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.pm-modal-foot {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 14px 24px 20px;
  border-top: 1px solid var(--pm-border);
}
.pm-modal.sm .pm-modal-foot {
  padding: 0;
  border-top: 0;
}

/* ===== 动效 ===== */
.pm-fade-enter-active,
.pm-fade-leave-active {
  transition: opacity 180ms ease, transform 180ms ease;
}
.pm-fade-enter-from,
.pm-fade-leave-to {
  opacity: 0;
  transform: translateY(-4px);
}

.pm-list-enter-active,
.pm-list-leave-active {
  transition: opacity 200ms ease, transform 220ms cubic-bezier(0.22, 1, 0.36, 1);
}
.pm-list-enter-from,
.pm-list-leave-to {
  opacity: 0;
  transform: translateY(6px) scale(0.985);
}
.pm-list-move {
  transition: transform 240ms cubic-bezier(0.22, 1, 0.36, 1);
}

.pm-modal-enter-active,
.pm-modal-leave-active {
  transition: opacity 180ms ease;
}
.pm-modal-enter-active .pm-modal,
.pm-modal-leave-active .pm-modal {
  transition: transform 210ms cubic-bezier(0.22, 1, 0.36, 1), opacity 180ms ease;
}
.pm-modal-enter-from,
.pm-modal-leave-to {
  opacity: 0;
}
.pm-modal-enter-from .pm-modal,
.pm-modal-leave-to .pm-modal {
  opacity: 0;
  transform: translateY(8px) scale(0.965);
}

.pm-toast-enter-active,
.pm-toast-leave-active {
  transition: opacity 180ms ease, transform 200ms cubic-bezier(0.22, 1, 0.36, 1);
}
.pm-toast-enter-from,
.pm-toast-leave-to {
  opacity: 0;
  transform: translate(-50%, 8px);
}

@keyframes pm-spin {
  to { transform: rotate(360deg); }
}
@keyframes pm-pulse {
  0%, 100% { opacity: 0.45; }
  50% { opacity: 0.85; }
}
@keyframes pm-indeterminate {
  0% { transform: translateX(-110%); }
  100% { transform: translateX(300%); }
}
</style>
