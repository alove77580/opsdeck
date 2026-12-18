<script setup lang="ts">
// 作者：Lethe；创建日期：2026-12-11。
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import Icon from './Icon.vue'
import DesktopPlugins from './DesktopPlugins.vue'
import { desktopAction, openExternalUrl, type DesktopPreferences } from './desktopClient'
import { desktopConfirm } from './desktopDialogs'
import { isBackgroundInactive, onBackgroundActivityChange } from './backgroundActivity'

const props = defineProps<{
  preferences: DesktopPreferences
  config: { service_profile: string; setup_completed?: boolean; theme: string; glass: string; mode: string; local_accelerate: boolean; lan: string; wan: string }
  native: boolean
  origin: string
  officialEndpoint?: string
  connected: boolean
  localMode?: boolean
  localAccelerate?: boolean
  pending: boolean
  failure: string
  message?: string
  version?: string
  initialPage?: string
  focusNonce?: number
  warning?: string
}>()

const emit = defineEmits<{
  close: []
  save: []
  connect: []
  action: [action: string]
  'show-update-notes': [payload?: { mode?: 'available' | 'history'; version?: string; publishedAt?: string; notes?: string; releaseUrl?: string; releases?: any[]; size?: number; ready?: boolean }]
}>()
const contentRef = ref<HTMLElement | null>(null)
let scrollSyncLock = false
let scrollSyncTimer: ReturnType<typeof setTimeout> | undefined
let anchorTarget = ''
let anchorObserver: ResizeObserver | undefined
let anchorReleaseTimer: ReturnType<typeof setTimeout> | undefined

const tabs = [
  { id: 'general', label: '通用', icon: 'settings' },
  { id: 'notifications', label: '通知', icon: 'bell' },
  { id: 'connection', label: '连接', icon: 'globe' },
  { id: 'plugins', label: '插件', icon: 'package' },
  { id: 'performance', label: '性能', icon: 'activity' },
  { id: 'storage', label: '存储', icon: 'folder' },
  { id: 'updates', label: '更新', icon: 'refresh' },
  { id: 'about', label: '关于', icon: 'compass' }
]

const sounds = [
  { id: 'system', label: '系统默认' },
  { id: 'chime', label: '清脆 · 双音提示' },
  { id: 'dingdong', label: '叮咚 · 门铃' },
  { id: 'droplet', label: '水滴 · 轻快' },
  { id: 'windbell', label: '风铃 · 空灵' },
  { id: 'marimba', label: '木琴 · 上行三音' },
  { id: 'pulse', label: '电子 · 短促双响' },
  { id: 'soft', label: '柔和 · 和弦' },
  { id: 'starlight', label: '星光 · 琶音' }
]

const notificationFields = [
  { key: 'notifications', label: '系统通知', hint: '在后台收到发布、AI 与项目消息时显示系统通知。' },
  { key: 'sound', label: '通知声音', hint: '使用系统或自带提示音，免打扰期间保持安静。' },
  { key: 'trayBlink', label: '新消息时闪动托盘', hint: '仅后台新消息触发，打开主窗口后停止闪动。' },
  { key: 'taskbarFlash', label: '任务栏提醒', hint: '后台新消息到达时提醒你返回工作区。' },
  { key: 'showUnreadCount', label: '显示未读消息数量', hint: '在托盘图标提示中显示当前未读数。' }
] as const

const page = ref(props.initialPage || 'general')
const busy = ref(false)
const feedback = ref('')
const diagnostics = ref<any[]>([])

// 官方中继组合与故障切换状态（官网域名仅用于发现节点列表）
interface CustomRelayItem { id: string; name: string; host: string; port: number; enabled: boolean }
interface RelayNodeProbe {
  id: string
  groupId: string
  name: string
  host: string
  port: number
  online: boolean
  milliseconds: number
  isCustom: boolean
  selected: boolean
  version?: string
}
interface RelaySnapshotState {
  strategy: 'auto' | 'order'
  officialPoolEnabled: boolean
  groupOrder: string[]
  customRelays: CustomRelayItem[]
  officialNodes: RelayNodeProbe[]
  customProbes: RelayNodeProbe[]
  activeRelay: { id: string; groupId: string; name: string; host: string; port: number; latencyMs: number; isCustom: boolean } | null
  probedAt: number | null
}
const relayState = ref<RelaySnapshotState>({
  strategy: 'auto',
  officialPoolEnabled: true,
  groupOrder: ['official_pool'],
  customRelays: [],
  officialNodes: [],
  customProbes: [],
  activeRelay: null,
  probedAt: null
})
const relayBusy = ref(false)
const relayPoolExpanded = ref(true)
const addingCustomRelay = ref(false)
const customRelayDraft = ref({ name: '', host: '', port: 18443 })

const officialOnlineNodes = computed(() => relayState.value.officialNodes.filter(n => n.online))
const officialBestNode = computed(() => {
  const list = officialOnlineNodes.value
  if (!list.length) return null
  return list.slice().sort((a, b) => a.milliseconds - b.milliseconds)[0]
})
const relayGroups = computed(() => {
  const s = relayState.value
  const order = s.groupOrder?.length ? s.groupOrder : ['official_pool']
  return order.map((gid, index) => {
    if (gid === 'official_pool') {
      const best = officialBestNode.value
      const connectedHere = s.activeRelay?.groupId === 'official_pool'
      return {
        id: 'official_pool',
        isOfficial: true,
        rank: index + 1,
        name: '官方中继池',
        enabled: s.officialPoolEnabled,
        online: officialOnlineNodes.value.length > 0,
        connected: connectedHere,
        latencyMs: connectedHere ? s.activeRelay!.latencyMs : best?.milliseconds ?? null,
        nodeCount: s.officialNodes.length,
        onlineCount: officialOnlineNodes.value.length,
        subtitle: '通过官网发现服务自动同步在线中继节点，端到端 TLS 密文透传、不解密不落盘。'
      }
    }
    const item = s.customRelays.find(c => c.id === gid)
    if (!item) return null
    const probe = s.customProbes.find(p => p.id === gid)
    const connectedHere = s.activeRelay?.id === gid
    return {
      id: item.id,
      isOfficial: false,
      rank: index + 1,
      name: item.name,
      enabled: item.enabled,
      online: Boolean(probe?.online),
      connected: connectedHere,
      latencyMs: connectedHere ? s.activeRelay!.latencyMs : (probe?.online ? probe.milliseconds : null),
      nodeCount: 1,
      onlineCount: probe?.online ? 1 : 0,
      subtitle: `${item.host}:${item.port} · 端到端 TLS 透传`
    }
  }).filter((g): g is NonNullable<typeof g> => Boolean(g))
})
const relayRouteChain = computed(() => {
  const enabledGroups = relayGroups.value.filter(g => g.enabled)
  if (relayState.value.strategy === 'auto') {
    return enabledGroups.slice().sort((a, b) => {
      if (a.connected !== b.connected) return a.connected ? -1 : 1
      if (a.online !== b.online) return a.online ? -1 : 1
      return (a.latencyMs ?? 99999) - (b.latencyMs ?? 99999)
    })
  }
  return enabledGroups
})
const enabledGroupCount = computed(() => relayGroups.value.filter(g => g.enabled).length)

async function loadRelayStatus(forceProbe = false) {
  if (!props.native) {
    relayState.value = {
      strategy: 'auto',
      officialPoolEnabled: true,
      groupOrder: ['official_pool'],
      customRelays: [],
      officialNodes: [
        { id: 'rly_hk2', groupId: 'official_pool', name: '香港2', host: '154.219.119.227', port: 28443, online: true, milliseconds: 58, isCustom: false, selected: true, version: '1.0.0' }
      ],
      customProbes: [],
      activeRelay: { id: 'rly_hk2', groupId: 'official_pool', name: '香港2', host: '154.219.119.227', port: 28443, latencyMs: 58, isCustom: false },
      probedAt: Date.now()
    }
    return
  }
  if (relayBusy.value) return
  relayBusy.value = true
  try {
    const res = await desktopAction(forceProbe ? 'relay-probe' : 'relay-status')
    if (res?.relay) relayState.value = res.relay
  } catch (error) {
    feedback.value = (error as Error).message || '中继测速失败'
  } finally {
    relayBusy.value = false
  }
}

async function commitRelayConfig(patch: Partial<Pick<RelaySnapshotState, 'strategy' | 'officialPoolEnabled' | 'groupOrder' | 'customRelays'>>) {
  const next = {
    strategy: patch.strategy ?? relayState.value.strategy,
    officialPoolEnabled: patch.officialPoolEnabled ?? relayState.value.officialPoolEnabled,
    groupOrder: patch.groupOrder ?? relayState.value.groupOrder,
    customRelays: patch.customRelays ?? relayState.value.customRelays
  }
  if (!props.native) {
    relayState.value = { ...relayState.value, ...next }
    return
  }
  relayBusy.value = true
  feedback.value = ''
  try {
    const res = await desktopAction('relay-config', next)
    if (res?.relay) relayState.value = res.relay
    feedback.value = '中继路由策略已更新并完成测速切换'
  } catch (error) {
    feedback.value = (error as Error).message || '保存中继配置失败'
  } finally {
    relayBusy.value = false
  }
}

function moveRelayGroup(index: number, delta: -1 | 1) {
  const order = relayState.value.groupOrder.slice()
  const target = index + delta
  if (target < 0 || target >= order.length) return
  const [item] = order.splice(index, 1)
  order.splice(target, 0, item)
  void commitRelayConfig({ groupOrder: order })
}

function toggleRelayGroupEnabled(groupId: string, enabled: boolean) {
  if (groupId === 'official_pool') {
    void commitRelayConfig({ officialPoolEnabled: enabled })
    return
  }
  const nextCustom = relayState.value.customRelays.map(c => c.id === groupId ? { ...c, enabled } : c)
  void commitRelayConfig({ customRelays: nextCustom })
}

function removeCustomRelay(groupId: string) {
  const nextCustom = relayState.value.customRelays.filter(c => c.id !== groupId)
  const nextOrder = relayState.value.groupOrder.filter(id => id !== groupId)
  void commitRelayConfig({ customRelays: nextCustom, groupOrder: nextOrder })
}

async function submitCustomRelay() {
  const name = customRelayDraft.value.name.trim()
  const host = customRelayDraft.value.host.trim()
  const port = Number(customRelayDraft.value.port) || 18443
  if (!name || !host) {
    feedback.value = '请填写自建中继名称与公网地址'
    return
  }
  const id = `custom_${Date.now().toString(36)}`
  const nextCustom = [...relayState.value.customRelays, { id, name, host, port, enabled: true }]
  const nextOrder = [id, ...relayState.value.groupOrder.filter(x => x !== id)]
  addingCustomRelay.value = false
  customRelayDraft.value = { name: '', host: '', port: 18443 }
  await commitRelayConfig({ customRelays: nextCustom, groupOrder: nextOrder })
}
const updateInfo = ref<{
  current?: string
  hasUpdate?: boolean
  ready?: boolean
  installMode?: string
  version?: string
  publishedAt?: string
  notes?: string
  releaseUrl?: string
  releases?: any[]
  size?: number
  message?: string
} | null>(null)
let updateRevision = 0
watch(() => props.preferences.updateChannel, () => {
  updateRevision++
  updateInfo.value = null
  feedback.value = ''
}, { flush: 'sync' })

// 性能监控数据
interface RuntimeGroup { name: string; description?: string; workingSetSize: number }
interface RuntimeProcess { pid: number; name: string; role?: string; detail?: string; workingSetSize: number; cpu: number }
const metricsData = ref<{
  total: number
  cpu: number
  sampled: boolean
  groups: RuntimeGroup[]
  processes: RuntimeProcess[]
  at: number
  message?: string
} | null>(null)
const metricsStatus = ref('')
let metricsTimer: ReturnType<typeof setInterval> | undefined
let offMetricsActivity: (() => void) | undefined

// 存储统计数据
interface StorageCategory { id: string; name: string; bytes: number }
interface StorageFolder { name: 'data' | 'logs' | 'updates'; path: string; bytes: number }
const storageData = ref<{
  total: number
  categories: StorageCategory[]
  incomplete: boolean
  at: number
  folders: StorageFolder[]
} | null>(null)
const storageStatus = ref('')
const migrateLogsChecked = ref(true)
const logDirDraft = ref(props.preferences.logDirectory || '')

const groupDescriptions: Record<string, string> = {
  主进程: '应用调度、连接和通知',
  GPU: '界面绘制与图形加速',
  业务页: 'WebView 界面渲染进程',
  网络服务: 'HTTP/WebSocket 请求与代理',
  辅助服务: '存储、音频与后台工作线程',
  'WebView 内核': '浏览器内核调度进程',
  其他: '内部服务及辅助进程'
}

const runtimeSegments = computed(() => {
  const groups = metricsData.value?.groups || []
  const sum = groups.reduce((acc, g) => acc + Math.max(0, Number(g.workingSetSize) || 0), 0)
  let offset = 0
  return groups.map((group, index) => {
    const mb = Math.max(0, Number(group.workingSetSize) || 0)
    const width = sum > 0 ? (mb / sum) * 1000 : 0
    const percent = sum > 0 ? (mb / sum) * 100 : 0
    const seg = {
      ...group,
      mb,
      percent,
      x: offset,
      width,
      tone: index % 8
    }
    offset += width
    return seg
  })
})

const storageSegments = computed(() => {
  const cats = storageData.value?.categories || []
  const sum = cats.reduce((acc, c) => acc + Math.max(0, Number(c.bytes) || 0), 0)
  let offset = 0
  return cats.map(item => {
    const bytes = Math.max(0, Number(item.bytes) || 0)
    const width = sum > 0 ? (bytes / sum) * 1000 : 0
    const percent = sum > 0 ? (bytes / sum) * 100 : 0
    const seg = { ...item, bytes, percent, x: offset, width }
    offset += width
    return seg
  })
})

const maxProcessMb = computed(() => {
  const list = metricsData.value?.processes || []
  return Math.max(1, ...list.map(p => Number(p.workingSetSize) || 0))
})

const backgroundMemoryPolicy = computed({
  get: () => props.preferences.suspendInBackground ? 'immediate' : props.preferences.unloadWhenIdle ? 'idle' : 'off',
  set: (val: string) => {
    props.preferences.suspendInBackground = val === 'immediate'
    props.preferences.unloadWhenIdle = val === 'idle'
  }
})

const isQuietActive = computed(() => {
  if (!props.preferences.quietEnabled) return false
  const now = new Date()
  const cur = now.getHours() * 60 + now.getMinutes()
  const toMin = (s: string) => s.split(':').reduce((h, m) => Number(h) * 60 + Number(m), 0)
  const start = toMin(props.preferences.quietStart || '22:00')
  const end = toMin(props.preferences.quietEnd || '08:00')
  return start === end || (start < end ? cur >= start && cur < end : cur >= start || cur < end)
})

function formatBytes(value: number) {
  if (!value || value <= 0) return '0 B'
  const idx = Math.min(4, Math.floor(Math.log(value) / Math.log(1024)))
  return `${(value / 1024 ** idx).toFixed(idx ? 1 : 0)} ${['B', 'KB', 'MB', 'GB', 'TB'][idx]}`
}

function formatMb(value: number) {
  const safe = Number.isFinite(value) ? Math.max(0, value) : 0
  return `${safe.toLocaleString('zh-CN', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} MB`
}

function formatCpu(value: number) {
  const safe = Number.isFinite(value) ? Math.max(0, value) : 0
  return `${safe.toFixed(1)}%`
}

function normalizeMetrics(result: any) {
  if (result && typeof result === 'object' && Array.isArray(result.groups)) {
    return {
      total: Number(result.total) || 0,
      cpu: Number(result.cpu) || 0,
      sampled: Boolean(result.sampled),
      groups: result.groups as RuntimeGroup[],
      processes: (result.processes || []) as RuntimeProcess[],
      at: Number(result.at) || Date.now(),
      message: result.message || ''
    }
  }
  // 兼容旧数组格式
  const rows = Array.isArray(result) ? result : result?.Id ? [result] : []
  const processes: RuntimeProcess[] = rows.map((r: any) => ({
    pid: Number(r.Id) || 0,
    name: String(r.ProcessName || 'process'),
    role: '进程',
    workingSetSize: (Number(r.WorkingSet64) || 0) / (1024 * 1024),
    cpu: 0
  }))
  const total = processes.reduce((s, p) => s + p.workingSetSize, 0)
  return {
    total,
    cpu: 0,
    sampled: false,
    groups: total > 0 ? [{ name: '云舵进程', description: '当前运行中的桌面端进程', workingSetSize: total }] : [],
    processes,
    at: Date.now(),
    message: result?.message || ''
  }
}

function normalizeStorage(result: any) {
  const folders: StorageFolder[] = result?.folders || []
  const categories: StorageCategory[] = Array.isArray(result?.categories)
    ? result.categories
    : [
        { id: 'logs', name: '运行日志', bytes: folders.find(f => f.name === 'logs')?.bytes || 0 },
        { id: 'updates', name: '更新安装包', bytes: folders.find(f => f.name === 'updates')?.bytes || 0 },
        { id: 'other', name: '应用数据与缓存', bytes: folders.find(f => f.name === 'data')?.bytes || 0 }
      ]
  const total = Number(result?.total) || categories.reduce((s, c) => s + (Number(c.bytes) || 0), 0)
  return {
    total,
    categories,
    incomplete: Boolean(result?.incomplete),
    at: Number(result?.at) || Date.now(),
    folders
  }
}

function loadPreviewFallback(kind: 'metrics' | 'storage') {
  if (kind === 'metrics') {
    metricsData.value = {
      total: 142.6,
      cpu: 1.4,
      sampled: true,
      groups: [
        { name: '业务页', description: 'WebView 界面渲染进程', workingSetSize: 64.2 },
        { name: 'GPU', description: '界面绘制与图形加速', workingSetSize: 38.5 },
        { name: '主进程', description: '应用调度、连接和通知', workingSetSize: 21.4 },
        { name: '网络服务', description: 'HTTP/WebSocket 请求与代理', workingSetSize: 12.1 },
        { name: '辅助服务', description: '存储、音频与后台工作线程', workingSetSize: 6.4 }
      ],
      processes: [
        { pid: 18420, name: 'msedgewebview2', role: '业务页', detail: 'WebView 界面渲染进程', workingSetSize: 64.2, cpu: 0.7 },
        { pid: 18432, name: 'msedgewebview2', role: 'GPU', detail: '界面绘制与图形加速', workingSetSize: 38.5, cpu: 0.4 },
        { pid: 18104, name: 'yunduo', role: '主进程', detail: '应用调度、连接和通知', workingSetSize: 21.4, cpu: 0.2 },
        { pid: 18456, name: 'msedgewebview2', role: '网络服务', detail: 'HTTP/WebSocket 请求与代理', workingSetSize: 12.1, cpu: 0.1 },
        { pid: 18480, name: 'msedgewebview2', role: '辅助服务', detail: '存储、音频与后台工作线程', workingSetSize: 6.4, cpu: 0.0 }
      ],
      at: Date.now()
    }
    metricsStatus.value = '浏览器预览示意数据 · 原生桌面端每 3 秒实时采样'
  } else {
    storageData.value = {
      total: 186 * 1024 * 1024,
      categories: [
        { id: 'cache', name: '网页缓存', bytes: 98 * 1024 * 1024 },
        { id: 'updates', name: '更新安装包', bytes: 42 * 1024 * 1024 },
        { id: 'session', name: '站点与会话数据', bytes: 24 * 1024 * 1024 },
        { id: 'logs', name: '运行日志', bytes: 14 * 1024 * 1024 },
        { id: 'other', name: '配置与其他', bytes: 8 * 1024 * 1024 }
      ],
      incomplete: false,
      at: Date.now(),
      folders: [
        { name: 'data', path: '%APPDATA%\\cn.opsdeck.rust.v1', bytes: 130 * 1024 * 1024 },
        { name: 'logs', path: '%APPDATA%\\cn.opsdeck.rust.v1\\logs', bytes: 14 * 1024 * 1024 },
        { name: 'updates', path: '%APPDATA%\\cn.opsdeck.rust.v1\\updates', bytes: 42 * 1024 * 1024 }
      ]
    }
    storageStatus.value = '浏览器预览示意数据 · 原生桌面端实时统计本机目录'
  }
}

async function startStandaloneUpdate() {
  if (busy.value || props.pending || !props.native) return
  if (
    (document.documentElement.dataset.opsdeckUnsaved === 'true' ||
      document.documentElement.dataset.opsdeckBusy === 'true') &&
    !(await desktopConfirm('更新将关闭主窗口并切换为独立更新窗口，当前存在未保存内容或进行中的操作，确定继续？'))
  ) {
    return
  }
  busy.value = true
  feedback.value = ''
  try {
    await desktopAction('update-start', {
      channel: props.preferences.updateChannel,
      version: updateInfo.value?.version,
      size: updateInfo.value?.size,
    })
  } catch (error) {
    feedback.value = (error as Error).message || '无法启动独立更新窗口，请重试'
    busy.value = false
  }
}

async function inspect(action: string, silent = false) {
  const revision = updateRevision
  const isUpdate = action.startsWith('update-')
  if (!props.native) {
    if (action === 'metrics') loadPreviewFallback('metrics')
    else if (action === 'storage') loadPreviewFallback('storage')
    else if (action === 'diagnose') {
      diagnostics.value = [
        { name: '内网入口', online: true, milliseconds: 12 },
        { name: '外网入口', online: true, milliseconds: 46 }
      ]
    }
    return
  }
  if (busy.value && !silent) return
  if (!silent) { busy.value = true; feedback.value = '' }
  try {
    const payload = action === 'sound'
      ? { soundName: props.preferences.soundName }
      : action === 'migrate-logs'
        ? { directory: logDirDraft.value.trim(), migrate: migrateLogsChecked.value }
        : isUpdate ? { channel: props.preferences.updateChannel } : undefined
    const result = await desktopAction(action, payload)
    if (isUpdate && revision !== updateRevision) return
    if (action === 'metrics') {
      metricsData.value = normalizeMetrics(result)
      metricsStatus.value = metricsData.value.message || `更新于 ${new Date(metricsData.value.at).toLocaleTimeString('zh-CN')} · 每 3 秒自动刷新`
    } else if (action === 'storage') {
      storageData.value = normalizeStorage(result)
      storageStatus.value = `${storageData.value.incomplete ? '部分文件正在使用，显示已统计占用 · ' : '统计完成 · '}${new Date(storageData.value.at).toLocaleTimeString('zh-CN')}`
    } else if (action === 'migrate-logs') {
      props.preferences.logDirectory = logDirDraft.value.trim()
      await inspect('storage', true)
      feedback.value = `日志目录已更新，迁移 ${result.migrated || 0} 个日志文件。${result.retained ? '部分旧文件无法移除，已在原目录保留副本。' : ''}`
    } else if (action === 'diagnose') {
      diagnostics.value = result.results || []
      if (result.relay) relayState.value = result.relay
    } else if (action === 'update-status' || action === 'update-download' || action === 'update-install') {
      updateInfo.value = { ...(updateInfo.value || {}), ...result }
      feedback.value = result.message || '已完成'
    } else {
      feedback.value = result.message || '已完成'
    }
  } catch (error) {
    if (isUpdate && revision !== updateRevision) return
    if (action === 'metrics') metricsStatus.value = '占用读取失败，将自动重试，也可点击立即刷新。'
    else if (action === 'storage') storageStatus.value = '存储统计失败，请稍后刷新。'
    else feedback.value = (error as Error).message
  } finally {
    if (!silent) busy.value = false
  }
}

function stopMetricsPolling() {
  clearInterval(metricsTimer)
  metricsTimer = undefined
}

function syncMetricsPolling() {
  stopMetricsPolling()
  if (page.value === 'performance' && !isBackgroundInactive()) {
    void inspect('metrics', true)
    if (props.native) {
      metricsTimer = setInterval(() => {
        if (page.value === 'performance' && !isBackgroundInactive()) void inspect('metrics', true)
      }, 3000)
    }
  }
}

async function pickAndMigrate(kind: 'data' | 'logs' | 'updates', currentPath = '') {
  if (!props.native) {
    feedback.value = '请在桌面客户端中使用目录选择与迁移功能'
    return
  }
  const labels = { data: '应用数据目录', logs: '本地运行日志目录', updates: '更新安装包目录' }
  busy.value = true
  feedback.value = ''
  try {
    const picked = await desktopAction<{ directory?: string | null }>('pick-directory', {
      title: `请选择新的${labels[kind]}`,
      initial: currentPath || ''
    })
    const dir = (picked?.directory || '').trim()
    if (!dir) return
    const result = await desktopAction<any>('migrate-folder', {
      kind,
      directory: dir,
      migrate: kind === 'logs' ? migrateLogsChecked.value : true
    })
    if (kind === 'logs') {
      props.preferences.logDirectory = dir
      logDirDraft.value = dir
    } else if (kind === 'updates') {
      props.preferences.updatesDirectory = dir
    } else if (kind === 'data') {
      props.preferences.dataDirectory = dir
    }
    await inspect('storage', true)
    feedback.value = `${labels[kind]}已迁移至 ${dir}（迁移 ${result?.migrated || 0} 个文件）${result?.restartRecommended ? '，重启客户端后完全生效' : ''}`
  } catch (error) {
    feedback.value = (error as Error).message || '目录迁移失败'
  } finally {
    busy.value = false
  }
}

async function migrateAllToDDrive() {
  if (!props.native) {
    feedback.value = '请在桌面客户端中使用一键迁移到 D 盘功能'
    return
  }
  busy.value = true
  feedback.value = ''
  try {
    const result = await desktopAction<any>('migrate-d-drive')
    await inspect('storage', true)
    feedback.value = result?.message || '已一键迁移到 D 盘，重启客户端后完全生效'
  } catch (error) {
    feedback.value = (error as Error).message || '一键迁移到 D 盘失败'
  } finally {
    busy.value = false
  }
}

async function cleanOldUpdatesNow() {
  if (!props.native) {
    feedback.value = '请在桌面客户端中清理旧更新包'
    return
  }
  busy.value = true
  feedback.value = ''
  try {
    const result = await desktopAction<any>('clean-updates')
    await inspect('storage', true)
    feedback.value = result?.message || '旧更新包清理完成'
  } catch (error) {
    feedback.value = (error as Error).message || '清理旧更新包失败'
  } finally {
    busy.value = false
  }
}

function releaseAnchorLock() {
  anchorTarget = ''
  clearTimeout(anchorReleaseTimer)
  anchorReleaseTimer = undefined
  anchorObserver?.disconnect()
  anchorObserver = undefined
}

function alignToSection(id: string, behavior: ScrollBehavior) {
  const container = contentRef.value
  const section = container?.querySelector<HTMLElement>(`[data-settings-section="${id}"]`)
  if (!container || !section) return false
  const containerRect = container.getBoundingClientRect()
  const sectionRect = section.getBoundingClientRect()
  const targetTop = Math.max(0, container.scrollTop + (sectionRect.top - containerRect.top) - 6)
  container.scrollTo({ top: targetTop, behavior })
  return true
}

function jumpToSection(id: string, options: { smooth?: boolean; autoCheck?: boolean } = {}) {
  const target = tabs.some(tab => tab.id === id) ? id : 'general'
  page.value = target
  feedback.value = ''
  releaseAnchorLock()
  clearTimeout(scrollSyncTimer)
  scrollSyncLock = true
  anchorTarget = target
  alignToSection(target, options.smooth ? 'smooth' : 'auto')
  const container = contentRef.value
  if (container && typeof ResizeObserver !== 'undefined') {
    anchorObserver = new ResizeObserver(() => {
      if (!anchorTarget) return
      alignToSection(anchorTarget, 'auto')
    })
    container.querySelectorAll<HTMLElement>('[data-settings-section]').forEach(el => anchorObserver?.observe(el))
  }
  const lockDuration = options.smooth ? 520 : 1200
  scrollSyncTimer = setTimeout(() => { scrollSyncLock = false }, lockDuration)
  anchorReleaseTimer = setTimeout(() => { releaseAnchorLock() }, 1200)
  if (target === 'performance') syncMetricsPolling()
  else stopMetricsPolling()
  if (target === 'storage') void inspect('storage', true)
  if (target === 'connection') {
    if (props.config.service_profile === 'official') void loadRelayStatus(false)
    else void inspect('diagnose', true)
  }
  if (target === 'updates' && options.autoCheck && props.native) void inspect('update-status', false)
}

function choosePage(id: string) {
  jumpToSection(id, { smooth: true })
}

function handleUserScrollIntent() {
  if (anchorTarget) {
    releaseAnchorLock()
    scrollSyncLock = false
  }
}

function handleContentScroll() {
  if (scrollSyncLock || anchorTarget) return
  const container = contentRef.value
  if (!container) return
  const sections = [...container.querySelectorAll<HTMLElement>('[data-settings-section]')]
  if (!sections.length) return
  const containerTop = container.getBoundingClientRect().top
  let active = sections[0].dataset.settingsSection || 'general'
  for (const el of sections) {
    if (el.getBoundingClientRect().top - containerTop <= 48) {
      active = el.dataset.settingsSection || active
    }
  }
  if (container.scrollTop + container.clientHeight >= container.scrollHeight - 24) {
    active = sections[sections.length - 1].dataset.settingsSection || active
  }
  if (page.value !== active) {
    page.value = active
    if (active === 'performance') syncMetricsPolling()
    else stopMetricsPolling()
  }
}

const isMac = /mac/i.test(navigator.platform || navigator.userAgent)

function formatShortcutDisplay(raw: string) {
  if (!raw) return ''
  const parts = raw.split('+').map(part => part.trim()).filter(Boolean)
  const mapped = parts.map(part => {
    const key = part.toLowerCase()
    if (key === 'commandorcontrol' || key === 'cmdorctrl') return isMac ? '⌘' : 'Ctrl'
    if (key === 'control' || key === 'ctrl') return isMac ? '⌃' : 'Ctrl'
    if (key === 'alt' || key === 'option') return isMac ? '⌥' : 'Alt'
    if (key === 'shift') return isMac ? '⇧' : 'Shift'
    if (key === 'super' || key === 'meta' || key === 'command' || key === 'cmd') return isMac ? '⌘' : 'Win'
    if (key === ' ') return 'Space'
    return part.length === 1 ? part.toUpperCase() : part
  })
  return isMac ? mapped.join(' ') : mapped.join(' + ')
}

const shortcutHintText = computed(() =>
  isMac
    ? '点击输入框后按下组合键，例如 ⌘ ⌥ O；按 Delete 清空。'
    : '点击输入框后按下组合键，例如 Ctrl + Alt + O；按 Backspace 清空。'
)

const zoomHintText = computed(() =>
  isMac
    ? '也可使用 ⌘ 搭配 +、−、0 调整或重置。'
    : '也可使用 Ctrl 搭配 +、−、0 调整或重置。'
)

function shortcut(event: KeyboardEvent) {
  if (event.key === 'Escape') return
  event.preventDefault()
  event.stopPropagation()
  if (['Backspace', 'Delete'].includes(event.key)) {
    props.preferences.globalShortcut = ''
    feedback.value = ''
    return
  }
  if (['Control', 'Alt', 'Shift', 'Meta', 'Tab'].includes(event.key)) return
  if (isMac ? (!event.metaKey && !event.ctrlKey && !event.altKey) : (!event.ctrlKey && !event.altKey)) {
    feedback.value = isMac ? '请搭配 ⌘、⌃ 或 ⌥ 使用。' : '请搭配 Ctrl 或 Alt 使用。'
    return
  }
  let mainKey = event.code.startsWith('Key')
    ? event.code.slice(3)
    : event.code.startsWith('Digit')
      ? event.code.slice(5)
      : event.code === 'Space'
        ? 'Space'
        : event.key.length === 1
          ? event.key.toUpperCase()
          : event.key
  if (mainKey === ' ') mainKey = 'Space'
  const parts = [
    event.ctrlKey ? 'Control' : '',
    event.metaKey ? 'Super' : '',
    event.altKey ? 'Alt' : '',
    event.shiftKey ? 'Shift' : '',
    mainKey
  ]
  props.preferences.globalShortcut = parts.filter(Boolean).join('+')
  feedback.value = ''
}

watch(() => props.preferences.logDirectory, value => { logDirDraft.value = value || '' })

watch(
  () => [props.initialPage, props.focusNonce] as const,
  ([nextPage]) => {
    const target = nextPage || 'general'
    requestAnimationFrame(() => jumpToSection(target, { smooth: true, autoCheck: target === 'updates' }))
  }
)

onMounted(() => {
  offMetricsActivity = onBackgroundActivityChange(syncMetricsPolling)
  void inspect('storage', true)
  if (props.config.service_profile === 'official') void loadRelayStatus(false)
  else void inspect('diagnose', true)
  void inspect('metrics', true)
  if (page.value !== 'general') {
    requestAnimationFrame(() => jumpToSection(page.value, { smooth: false, autoCheck: page.value === 'updates' }))
  }
})

onUnmounted(() => {
  clearTimeout(scrollSyncTimer)
  releaseAnchorLock()
  stopMetricsPolling()
  offMetricsActivity?.()
})
</script>

<template>
  <div class="desktop-overlay" @click.self="emit('close')">
    <section class="desktop-settings desktop-settings-full" role="dialog" aria-modal="true" aria-labelledby="settings-title">
      <header>
        <div>
          <span class="edition-label">云舵 · 桌面客户端</span>
          <h2 id="settings-title">桌面设置</h2>
        </div>
        <button class="title-icon" aria-label="关闭设置" :disabled="pending" @click="emit('close')">×</button>
      </header>

      <div class="desktop-settings-layout">
        <nav aria-label="设置分类">
          <button v-for="tab in tabs" :key="tab.id" :aria-current="page === tab.id ? 'page' : undefined" @click="choosePage(tab.id)">
            <Icon :name="tab.icon" :size="16" />
            <span>{{ tab.label }}</span>
          </button>
        </nav>

        <main
          ref="contentRef"
          class="desktop-settings-content desktop-settings-continuous"
          @scroll.passive="handleContentScroll"
          @wheel.passive="handleUserScrollIntent"
          @pointerdown.passive="handleUserScrollIntent"
          @touchstart.passive="handleUserScrollIntent"
        >
          <!-- 通用 -->
          <section class="settings-continuous-section" data-settings-section="general">
            <h3>启动与窗口</h3>
            <label class="settings-row">
              <span><strong>外观主题</strong><small>同步工作区、弹窗和托盘菜单的配色与材质。</small></span>
              <select v-model="config.theme">
                <option value="system">跟随系统</option>
                <option value="light">浅色液态玻璃</option>
                <option value="dark">深色液态玻璃</option>
              </select>
            </label>
            <label class="settings-row">
              <span><strong>唤起全局快捷键</strong><small>{{ shortcutHintText }}</small></span>
              <input :value="formatShortcutDisplay(preferences.globalShortcut)" readonly placeholder="未设置" aria-label="唤起快捷键" @keydown="shortcut">
            </label>
            <label class="settings-row">
              <span><strong>开机自启动</strong><small>登录电脑后自动运行云舵。</small></span>
              <input v-model="preferences.openAtLogin" type="checkbox">
            </label>
            <label class="settings-row">
              <span><strong>启动时收起到托盘</strong><small>在后台自动连接服务并接收消息提醒。</small></span>
              <input v-model="preferences.startHidden" type="checkbox">
            </label>
            <label class="settings-row">
              <span><strong>关闭主窗口时</strong><small>收起后继续接收后台消息，退出则停止接收。</small></span>
              <select v-model="preferences.closeAction">
                <option value="tray">收起到托盘</option>
                <option value="quit">退出应用</option>
              </select>
            </label>
            <label class="settings-row">
              <span><strong>炫彩流光效果</strong><small>为窗口边缘、标题栏与液态玻璃底景增加柔和流动的极光炫彩高光，性能模式下自动暂停。</small></span>
              <input v-model="preferences.auroraGlow" type="checkbox">
            </label>
            <label class="settings-row">
              <span><strong>显示小柚助手</strong><small>在工作区中显示悬浮助手入口。</small></span>
              <input v-model="preferences.desktopPet" type="checkbox">
            </label>
          </section>

          <!-- 通知 -->
          <section class="settings-continuous-section" data-settings-section="notifications">
            <div class="settings-section-heading first">
              <h3>消息提醒</h3>
              <button type="button" class="desktop-secondary" :disabled="busy || !native" @click="inspect('test-notification')">测试系统通知</button>
            </div>
            <label v-for="field in notificationFields" :key="field.key" class="settings-row">
              <span><strong>{{ field.label }}</strong><small>{{ field.hint }}</small></span>
              <input v-model="preferences[field.key]" type="checkbox">
            </label>
            <div class="settings-row">
              <span><strong>通知提示音</strong><small>可选系统默认或云舵自带音色，点击右侧试听。</small></span>
              <div class="sound-inline-control">
                <select v-model="preferences.soundName" aria-label="通知提示音">
                  <option v-for="sound in sounds" :key="sound.id" :value="sound.id">{{ sound.label }}</option>
                </select>
                <button type="button" class="desktop-secondary sound-preview-btn" @click="inspect('sound')">试听</button>
              </div>
            </div>
            <label class="settings-row">
              <span>
                <strong>定时免打扰</strong>
                <small>按本机时间暂停系统通知、声音与托盘闪动，未读消息保留。</small>
              </span>
              <input v-model="preferences.quietEnabled" type="checkbox">
            </label>
            <div class="quiet-card">
              <div class="settings-time-range">
                <label>开始<input v-model="preferences.quietStart" type="time"></label>
                <span>至</span>
                <label>结束<input v-model="preferences.quietEnd" type="time"></label>
                <span class="quiet-badge" :class="{ active: isQuietActive }">
                  {{ preferences.quietEnabled ? (isQuietActive ? '免打扰生效中' : '当前非免打扰时段') : '未开启' }}
                </span>
              </div>
              <p class="settings-origin">支持跨午夜时段；开始与结束相同表示全天免打扰。</p>
            </div>
          </section>

          <!-- 连接 -->
          <section class="settings-continuous-section" data-settings-section="connection">
            <div class="settings-section-heading first">
              <h3>服务模式与连接</h3>
              <button class="desktop-secondary" :disabled="busy" @click="inspect('diagnose')">诊断远程通道</button>
            </div>
            <label class="settings-row">
              <span>
                <strong>服务模式</strong>
                <small>随时在官方云端服务与私有自托管部署间切换，应用后自动重连。</small>
              </span>
              <select v-model="config.service_profile" :disabled="pending">
                <option value="official">官方云端服务（推荐）</option>
                <option value="self_hosted">私有 / 自托管部署</option>
              </select>
            </label>
            <p v-if="config.service_profile === 'official'" class="settings-origin">
              发现服务：{{ officialEndpoint || '官方发现服务' }}（仅用于拉取在线中继池，不作为业务直连通道）· 已自动启用本机直连加速。
            </p>
            <p v-else class="settings-origin">
              远程工作台始终作为主连接，与团队共享文档、项目协作、审批、通知、AI 对话记忆与统一发布历史；开启本机直连加速不会丢失任何远程数据。
            </p>
            <p class="settings-origin">
              {{ connected
                ? (config.service_profile === 'official'
                    ? (relayState.activeRelay ? `当前状态 · 已通过「${relayState.activeRelay.name}」连接（${relayState.activeRelay.latencyMs} ms）` : '当前状态 · 官方云端 + 本机加速已连接')
                    : (localAccelerate ? '当前状态 · 远程工作台已连接（本机直连加速已开启）' : '当前状态 · 远程工作台已连接'))
                : '当前状态 · 等待连接远程工作台' }}
            </p>
            <template v-if="config.service_profile !== 'official'">
              <label class="settings-row">
                <span><strong>内网地址</strong><small>局域网或 VPN 直连地址。</small></span>
                <input v-model="config.lan" type="url" placeholder="http://192.168.1.10:8088" :disabled="pending">
              </label>
              <label class="settings-row">
                <span><strong>外网地址</strong><small>公网域名或端口映射地址。</small></span>
                <input v-model="config.wan" type="url" placeholder="https://ops.example.com" :disabled="pending">
              </label>
              <label class="settings-row">
                <span><strong>连接方式</strong><small>默认自动优先内网通道，内网不可达时自动切换外网；切换远程地址会刷新工作区。</small></span>
                <select v-model="config.mode" :disabled="pending">
                  <option value="auto">自动（内网优先）</option>
                  <option value="lan">仅内网</option>
                  <option value="wan">仅外网</option>
                </select>
              </label>
              <label class="settings-row">
                <span>
                  <strong>本机直连加速</strong>
                  <small>文档、协作、历史记录保留在远程工作台，仅将大文件直读发布、SSH、日志与环境探测切换为本机直连。</small>
                </span>
                <input v-model="config.local_accelerate" type="checkbox" :disabled="pending">
              </label>
              <div class="settings-diagnostics">
                <article v-for="item in diagnostics" :key="item.name" :class="{ online: item.online }">
                  <div class="diag-head">
                    <strong>{{ item.name }}</strong>
                    <span class="diag-pill" :class="{ online: item.online }"><i></i>{{ item.online ? '连接正常' : '暂不可用' }}</span>
                  </div>
                  <small>响应延迟 {{ item.milliseconds }} ms</small>
                </article>
              </div>
            </template>
            <template v-else>
              <label class="settings-row">
                <span>
                  <strong>本机直连加速（官方云端强制开启）</strong>
                  <small>官方云端模式始终启用本机直连，确保大文件与 SSH 凭据 100% 留在本机直连目标服务器。</small>
                </span>
                <input type="checkbox" checked disabled>
              </label>

              <!-- 仿照中继组合与故障切换卡片 -->
              <div class="relay-panel">
                <div class="relay-panel-head">
                  <div>
                    <h4>中继组合与故障切换</h4>
                    <p>自由组合官方中继池与自建中继，调整顺序即可设定故障切换优先级。</p>
                  </div>
                  <button type="button" class="desktop-secondary relay-probe-btn" :disabled="relayBusy" @click="loadRelayStatus(true)">
                    {{ relayBusy ? '测速中…' : '↻ 全部测速' }}
                  </button>
                </div>

                <!-- 路由策略 + 当前生效路由链 -->
                <div class="relay-strategy-card">
                  <div class="relay-strategy-top">
                    <div>
                      <strong>路由策略</strong>
                      <small>{{ relayState.strategy === 'order' ? '严格按下方列表顺序连接；高优先级中继不可用时自动故障切换到下一顺位。' : '自动并发测速并在已启用的中继中实时选用延迟最低的节点。' }}</small>
                    </div>
                    <div class="relay-segmented" role="radiogroup" aria-label="路由策略">
                      <button type="button" :class="{ active: relayState.strategy === 'order' }" :disabled="relayBusy" @click="commitRelayConfig({ strategy: 'order' })">按顺序优先</button>
                      <button type="button" :class="{ active: relayState.strategy === 'auto' }" :disabled="relayBusy" @click="commitRelayConfig({ strategy: 'auto' })">自动择优</button>
                    </div>
                  </div>
                  <div class="relay-chain-bar">
                    <span class="relay-chain-label">业务通道</span>
                    <div class="relay-chain-items">
                      <template v-if="relayRouteChain.length">
                        <template v-for="(g, idx) in relayRouteChain" :key="g.id">
                          <span v-if="idx > 0" class="relay-chain-arrow">→</span>
                          <span class="relay-chain-chip" :class="{ active: g.connected }">
                            #{{ idx + 1 }} {{ g.name }}
                            <em v-if="g.latencyMs !== null">{{ g.latencyMs }} ms</em>
                          </span>
                        </template>
                      </template>
                      <span v-else class="relay-chain-empty">暂无已启用的中继节点</span>
                    </div>
                  </div>
                </div>

                <!-- 中继分组列表 -->
                <div class="relay-group-list">
                  <div v-for="(group, gIdx) in relayGroups" :key="group.id" class="relay-group-card" :class="{ active: group.connected, disabled: !group.enabled }">
                    <div class="relay-group-row">
                      <div class="relay-group-main">
                        <div class="relay-group-title">
                          <span class="relay-rank-pill" :class="{ primary: gIdx === 0 }">#{{ group.rank }} {{ gIdx === 0 ? '主选' : '备选' }}</span>
                          <strong>{{ group.name }}</strong>
                          <span class="relay-type-pill">{{ group.isOfficial ? '官方池' : '自建' }}</span>
                          <span class="relay-status-inline" :class="{ connected: group.connected, online: group.online }">
                            <i></i>
                            <template v-if="group.connected">已连接<template v-if="group.isOfficial"> · {{ group.onlineCount }} 个可用</template> · {{ group.latencyMs }} ms</template>
                            <template v-else-if="group.online">待命<template v-if="group.isOfficial"> · {{ group.onlineCount }} 个可用</template><template v-if="group.latencyMs !== null"> · {{ group.latencyMs }} ms</template></template>
                            <template v-else>{{ group.isOfficial && group.nodeCount === 0 ? '暂未发现节点' : '暂不可用' }}</template>
                          </span>
                        </div>
                        <small class="relay-group-sub">{{ group.subtitle }}</small>
                      </div>
                      <div class="relay-group-actions">
                        <button type="button" class="relay-icon-btn" title="上移优先级" :disabled="relayBusy || gIdx === 0" @click="moveRelayGroup(gIdx, -1)">▲</button>
                        <button type="button" class="relay-icon-btn" title="下移优先级" :disabled="relayBusy || gIdx === relayGroups.length - 1" @click="moveRelayGroup(gIdx, 1)">▼</button>
                        <button v-if="group.isOfficial" type="button" class="relay-expand-btn" @click="relayPoolExpanded = !relayPoolExpanded">
                          {{ group.nodeCount }} 个节点 {{ relayPoolExpanded ? '⌃' : '⌄' }}
                        </button>
                        <button v-else type="button" class="relay-icon-btn danger" title="删除自建中继" :disabled="relayBusy" @click="removeCustomRelay(group.id)">×</button>
                        <input type="checkbox" :checked="group.enabled" :disabled="relayBusy" @change="toggleRelayGroupEnabled(group.id, ($event.target as HTMLInputElement).checked)">
                      </div>
                    </div>

                    <!-- 可展开的官方中继区域节点明细 -->
                    <div v-if="group.isOfficial && relayPoolExpanded" class="relay-nodes-drawer">
                      <div class="relay-nodes-drawer-head">
                        <span>已发现的官方区域节点</span>
                        <button type="button" class="relay-mini-probe" :disabled="relayBusy" @click="loadRelayStatus(true)">{{ relayBusy ? '测速中…' : '↻ 测速' }}</button>
                      </div>
                      <div v-if="relayState.officialNodes.length" class="relay-nodes-rows">
                        <div v-for="node in relayState.officialNodes" :key="node.id" class="relay-node-row" :class="{ selected: node.selected }">
                          <div class="relay-node-left">
                            <strong>{{ node.name }}</strong>
                            <small>{{ node.host }}:{{ node.port }}</small>
                          </div>
                          <span class="relay-node-metric" :class="{ selected: node.selected, online: node.online }">
                            <template v-if="node.selected">● 已连接 · {{ node.milliseconds }} ms</template>
                            <template v-else-if="node.online">待命 · {{ node.milliseconds }} ms</template>
                            <template v-else>暂不可用</template>
                          </span>
                        </div>
                      </div>
                      <p v-else class="relay-nodes-empty">暂未发现可用官方中继，请点击右上角「全部测速」刷新或在管理后台上线中继节点。</p>
                    </div>
                  </div>
                </div>

                <!-- 添加自建中继 -->
                <form v-if="addingCustomRelay" class="relay-custom-form" @submit.prevent="submitCustomRelay">
                  <input v-model="customRelayDraft.name" placeholder="节点名称（如：自建香港）" required>
                  <input v-model="customRelayDraft.host" placeholder="公网 IP 或域名" required>
                  <input v-model.number="customRelayDraft.port" type="number" min="1024" max="65535" placeholder="端口" required style="width:96px">
                  <button type="submit" class="desktop-primary" style="width:auto" :disabled="relayBusy">保存</button>
                  <button type="button" class="desktop-secondary" @click="addingCustomRelay = false">取消</button>
                </form>

                <div class="relay-panel-foot">
                  <button type="button" class="desktop-secondary" :disabled="relayBusy || relayState.customRelays.length >= 8" @click="addingCustomRelay = !addingCustomRelay">+ 添加自建中继</button>
                  <span class="relay-foot-stat">已保存 {{ relayGroups.length }} / 9 · 已启用 {{ enabledGroupCount }} / {{ relayGroups.length }}</span>
                </div>
              </div>
            </template>
            <div class="settings-button-row">
              <button class="desktop-primary" :disabled="pending" @click="emit('connect')">{{ pending ? '正在应用…' : '应用连接设置' }}</button>
            </div>
          </section>

          <!-- 插件市场 -->
          <section class="settings-continuous-section" data-settings-section="plugins">
            <DesktopPlugins :native="native" />
          </section>

          <!-- 性能 -->
          <section class="settings-continuous-section" data-settings-section="performance">
            <div class="settings-section-heading first">
              <h3>运行状况</h3>
              <button class="desktop-secondary" :disabled="busy" @click="inspect('metrics')">立即刷新</button>
            </div>
            <p class="settings-origin">统计当前桌面端进程的工作集，不包含远程服务器。</p>

            <article class="metric-card">
              <div class="metric-card-head">
                <div>
                  <span class="metric-caption">云舵当前内存占用</span>
                  <p class="settings-memory-total">{{ metricsData ? formatMb(metricsData.total) : '正在读取…' }}</p>
                </div>
                <div class="metric-cpu-pill">
                  <span v-if="metricsData?.sampled">CPU {{ formatCpu(metricsData.cpu) }} · {{ metricsData.processes.length }} 个进程</span>
                  <span v-else>{{ metricsData ? `采样基线建立中 · ${metricsData.processes.length} 个进程` : '读取中…' }}</span>
                </div>
              </div>

              <svg class="segmented-bar" viewBox="0 0 1000 12" preserveAspectRatio="none" role="img" aria-label="各进程分组内存占比">
                <rect
                  v-for="seg in runtimeSegments"
                  :key="seg.name"
                  :x="seg.x"
                  y="0"
                  :width="Math.max(seg.width, 0)"
                  height="12"
                  :class="`bar-tone-${seg.tone}`"
                >
                  <title>{{ seg.name }}：{{ formatMb(seg.mb) }}（{{ seg.percent.toFixed(1) }}%）</title>
                </rect>
              </svg>

              <div class="metric-legend">
                <div v-for="seg in runtimeSegments" :key="seg.name" class="metric-legend-row">
                  <div class="metric-legend-left">
                    <i :class="`bar-tone-${seg.tone}`"></i>
                    <strong>{{ seg.name }}</strong>
                    <span class="metric-desc">{{ seg.description || groupDescriptions[seg.name] || '桌面端运行进程' }}</span>
                  </div>
                  <div class="metric-legend-right">
                    <span class="metric-pct">{{ seg.percent.toFixed(0) }}%</span>
                    <strong>{{ formatMb(seg.mb) }}</strong>
                  </div>
                </div>
              </div>
              <p v-if="metricsStatus" class="metric-footnote">{{ metricsStatus }}</p>
            </article>

            <div class="settings-section-heading">
              <h3>各个进程</h3>
              <button class="desktop-secondary" @click="emit('action', 'memory')">释放工作区内存</button>
            </div>
            <div class="runtime-process-list">
              <div v-for="proc in metricsData?.processes || []" :key="proc.pid" class="runtime-process-item">
                <div class="runtime-process-main">
                  <div class="runtime-process-id">
                    <strong>{{ proc.name }}</strong>
                    <span v-if="proc.role" class="process-role-tag">{{ proc.role }}</span>
                    <small>PID {{ proc.pid || '—' }}</small>
                  </div>
                  <div class="runtime-process-nums">
                    <span class="process-cpu">CPU {{ formatCpu(proc.cpu) }}</span>
                    <strong>{{ formatMb(proc.workingSetSize) }}</strong>
                  </div>
                </div>
                <div class="process-mini-track">
                  <span :style="{ width: Math.min(100, (proc.workingSetSize / maxProcessMb) * 100).toFixed(1) + '%' }"></span>
                </div>
              </div>
              <p v-if="!metricsData?.processes?.length" class="settings-origin">暂无进程明细</p>
            </div>

            <div class="settings-section-heading">
              <h3>性能设置</h3>
            </div>
            <label class="settings-row">
              <span><strong>后台内存回收策略</strong><small>收起窗口后释放业务页资源，保留系统通知、托盘与常驻插件，重新打开自动恢复。</small></span>
              <select v-model="backgroundMemoryPolicy">
                <option value="immediate">缩小到后台/托盘立即释放</option>
                <option value="idle">托盘闲置后释放</option>
                <option value="off">关闭自动释放</option>
              </select>
            </label>
            <label v-if="backgroundMemoryPolicy === 'idle'" class="settings-row">
              <span><strong>闲置时长（分钟）</strong><small>范围 5–120 分钟。</small></span>
              <input v-model.number="preferences.unloadAfterMinutes" type="number" min="5" max="120">
            </label>
            <label class="settings-row">
              <span><strong>性能模式</strong><small>降低透明度，关闭业务页动画、毛玻璃与 3D 特效。</small></span>
              <input type="checkbox" :checked="config.glass === 'reduced'" @change="config.glass = ($event.target as HTMLInputElement).checked ? 'reduced' : 'full'">
            </label>
            <label class="settings-row">
              <span><strong>页面缩放</strong><small>{{ zoomHintText }}</small></span>
              <select v-model.number="preferences.zoomFactor">
                <option v-for="value in [.8, .9, 1, 1.1, 1.2, 1.3, 1.4, 1.5]" :key="value" :value="value">{{ Math.round(value * 100) }}%</option>
              </select>
            </label>
          </section>

          <!-- 存储 -->
          <section class="settings-continuous-section" data-settings-section="storage">
            <div class="settings-section-heading first">
              <h3>本机存储占用</h3>
              <div class="settings-button-row">
                <button class="desktop-primary" :disabled="busy" @click="migrateAllToDDrive()">一键迁移到 D 盘</button>
                <button class="desktop-secondary" :disabled="busy" @click="inspect('storage')">刷新</button>
              </div>
            </div>

            <article class="metric-card">
              <div class="metric-card-head">
                <div>
                  <span class="metric-caption">云舵本机总占用</span>
                  <p class="settings-memory-total">{{ storageData ? formatBytes(storageData.total) : '正在统计…' }}</p>
                </div>
                <span class="metric-cpu-pill">仅统计本机文件</span>
              </div>

              <svg class="segmented-bar storage-bar" viewBox="0 0 1000 16" preserveAspectRatio="none" role="img" aria-label="本机存储分类占用">
                <rect
                  v-for="seg in storageSegments"
                  :key="seg.id"
                  :x="seg.x"
                  y="0"
                  :width="Math.max(seg.width, 0)"
                  height="16"
                  :class="`storage-tone-${seg.id}`"
                >
                  <title>{{ seg.name }}：{{ formatBytes(seg.bytes) }}（{{ seg.percent.toFixed(1) }}%）</title>
                </rect>
              </svg>

              <div class="storage-legend-grid">
                <div v-for="seg in storageSegments" :key="seg.id" class="storage-legend-item">
                  <i :class="`storage-tone-${seg.id}`"></i>
                  <span class="storage-legend-name">{{ seg.name }}</span>
                  <strong>{{ formatBytes(seg.bytes) }}</strong>
                </div>
              </div>
              <p v-if="storageStatus" class="metric-footnote">{{ storageStatus }}</p>
            </article>

            <p class="settings-origin">服务器上的安装包、备份与业务日志不计入此处。运行日志默认保留最近 7 天，单日上限 5 MB。</p>

            <div class="settings-section-heading">
              <h3>各文件夹的存储用量</h3>
            </div>
            <div v-for="folder in storageData?.folders || []" :key="folder.name" class="settings-storage-folder">
              <div>
                <strong>{{ { data: '应用数据', logs: '本地运行日志', updates: '更新安装包' }[folder.name] }}</strong>
                <small :title="folder.path">{{ folder.path }}</small>
              </div>
              <span class="storage-folder-size">{{ formatBytes(folder.bytes) }}</span>
              <div class="storage-folder-actions">
                <button class="desktop-secondary" :disabled="busy" @click="pickAndMigrate(folder.name, folder.path)">迁移</button>
                <button class="desktop-secondary" @click="inspect('open-' + folder.name)">浏览</button>
              </div>
            </div>

            <div class="settings-section-heading">
              <h3>自动清理与维护</h3>
            </div>
            <label class="storage-migrate-row">
              <input v-model="migrateLogsChecked" type="checkbox">
              <span>迁移日志目录时自动转移原目录中的云舵日志文件</span>
            </label>
            <label class="settings-row">
              <span><strong>更新安装包自动清理</strong><small>启动客户端及安装新版后，自动清理过期的旧安装包和下载残留。</small></span>
              <input v-model="preferences.autoCleanUpdates" type="checkbox">
            </label>
            <div class="settings-button-row">
              <button class="desktop-secondary" :disabled="busy" @click="cleanOldUpdatesNow()">立即清理旧更新包</button>
              <button class="desktop-secondary" @click="emit('action', 'reset')">重建页面缓存</button>
            </div>
            <p class="settings-origin" style="margin-top:10px">本地日志仅记录运行事件，不记录账号、Cookie 或消息正文。</p>
          </section>

          <!-- 更新 -->
          <section class="settings-continuous-section" data-settings-section="updates">
            <h3>软件更新</h3>
            <p class="settings-origin">当前版本 v{{ version || updateInfo?.current || '0.2.6' }} · {{ preferences.updateChannel === 'beta' ? '抢先版' : '稳定版' }}更新通道</p>
            <label class="settings-row">
              <span><strong>更新通道</strong><small>{{ preferences.updateChannel === 'beta' ? '提前体验新功能，可能包含尚未充分验证的改动。' : '接收经过验证的正式版本，适合日常使用。' }}切回稳定版不会自动降级。</small></span>
              <select v-model="preferences.updateChannel" aria-label="更新通道" :disabled="busy || pending" @change="emit('save')">
                <option value="stable">稳定版</option>
                <option value="beta">抢先版</option>
              </select>
            </label>
            <label class="settings-row">
              <span><strong>自动检查更新</strong><small>启动后及每 15 分钟自动检测更新通道，Windows 与 macOS 均支持自动覆盖升级并重启（无写入权限时自动回退为手动安装）。</small></span>
              <input v-model="preferences.autoCheckUpdates" type="checkbox">
            </label>
            <article v-if="updateInfo?.hasUpdate" class="metric-card" style="margin-top:14px">
              <div class="metric-card-head" style="margin-bottom:8px">
                <div>
                  <span class="metric-caption">发现可升级版本</span>
                  <p class="settings-memory-total" style="font-size:20px">v{{ updateInfo.version }}</p>
                </div>
                <span v-if="updateInfo.size" class="metric-cpu-pill">{{ formatBytes(updateInfo.size) }}</span>
              </div>
              <p v-if="updateInfo.notes" class="settings-origin" style="white-space:pre-wrap;margin-bottom:12px">{{ updateInfo.notes }}</p>
              <div class="settings-button-row">
                <button class="desktop-primary" style="width:auto" :disabled="busy || pending" @click="startStandaloneUpdate()">{{ busy ? '正在打开更新窗口…' : updateInfo.ready ? (updateInfo.installMode === 'manual' ? '前往安装新版' : '立即重启更新') : '立即更新' }}</button>
                <button
                  type="button"
                  class="desktop-secondary"
                  @click="emit('show-update-notes', { mode: 'available', version: updateInfo.version, publishedAt: updateInfo.publishedAt, notes: updateInfo.notes, releaseUrl: updateInfo.releaseUrl, releases: updateInfo.releases, size: updateInfo.size, ready: updateInfo.ready, installMode: updateInfo.installMode })"
                >查看更新详情</button>
              </div>
            </article>
            <div class="settings-button-row" style="margin-top:16px">
              <button class="desktop-secondary" :disabled="busy || pending" @click="inspect('update-status')">{{ busy ? '正在检查…' : '检查更新' }}</button>
              <button type="button" class="desktop-secondary" @click="emit('show-update-notes', { mode: 'history' })">查看更新内容</button>
            </div>
            <p class="settings-origin" style="margin-top:14px">Windows 与 macOS 均支持一键下载校验、自动关闭程序覆盖原应用并重启新版；若 Mac 当前目录无写入权限，将自动回退为打开 DMG 手动替换。</p>
          </section>

          <!-- 关于 -->
          <section class="settings-continuous-section" data-settings-section="about">
            <h3>关于云舵</h3>
            <div class="settings-about-card">
              <div class="settings-about-mark">
                <span class="about-emblem"><Icon name="compass" :size="30" /></span>
                <strong>云舵</strong>
                <span>统一运维、数据库与发布工作台</span>
              </div>
              <dl class="about-meta-list">
                <div><dt>客户端版本</dt><dd>v{{ version || updateInfo?.current || '0.2.6' }}</dd></div>
                <div><dt>桌面架构</dt><dd>Rust · Tauri 2</dd></div>
                <div><dt>作者</dt><dd>Lethe</dd></div>
                <div><dt>GitHub</dt><dd><a href="https://github.com/alove77580/opsdeck" target="_blank" rel="noopener noreferrer" @click.prevent="openExternalUrl('https://github.com/alove77580/opsdeck')">github.com/alove77580/opsdeck</a></dd></div>
                <div><dt>个人网站</dt><dd><a href="https://github.com/alove77580/opsdeck" target="_blank" rel="noopener noreferrer" @click.prevent="openExternalUrl('https://github.com/alove77580/opsdeck')">opsdeck.dev</a></dd></div>
                <div><dt>连接状态</dt><dd>{{ connected ? '服务已连接' : '自动检测内外网连接' }}</dd></div>
              </dl>
              <div class="settings-button-row" style="margin-top:14px">
                <button type="button" class="desktop-secondary" @click="emit('show-update-notes', { mode: 'history' })">查看更新内容</button>
              </div>
            </div>
          </section>

        </main>
      </div>

      <div v-if="warning || failure || feedback" class="settings-sticky-status">
        <p v-if="warning" class="settings-feedback" role="status">{{ warning }}</p>
        <p v-if="failure" class="desktop-error" role="alert">{{ failure }}</p>
        <p v-if="feedback" class="settings-feedback" role="status">{{ feedback }}</p>
      </div>

      <footer>
        <span>修改后自动保存至当前电脑</span>
        <div class="settings-button-row">
          <button class="desktop-primary" :disabled="pending" @click="emit('close')">完成</button>
        </div>
      </footer>
    </section>
  </div>
</template>

<style scoped>
.relay-panel {
  margin-top: 14px;
  padding: 16px;
  border-radius: 14px;
  border: 1px solid rgba(255, 255, 255, 0.1);
  background: rgba(255, 255, 255, 0.03);
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.relay-panel-head {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 12px;
}
.relay-panel-head h4 {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
}
.relay-panel-head p {
  margin: 4px 0 0;
  font-size: 12px;
  opacity: 0.72;
}
.relay-probe-btn {
  white-space: nowrap;
  flex-shrink: 0;
}
.relay-strategy-card {
  padding: 12px 14px;
  border-radius: 12px;
  border: 1px solid rgba(255, 255, 255, 0.08);
  background: rgba(0, 0, 0, 0.14);
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.relay-strategy-top {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
}
.relay-strategy-top strong {
  display: block;
  font-size: 13px;
}
.relay-strategy-top small {
  display: block;
  margin-top: 2px;
  font-size: 11.5px;
  opacity: 0.7;
}
.relay-segmented {
  display: inline-flex;
  padding: 3px;
  border-radius: 9px;
  background: rgba(255, 255, 255, 0.06);
  border: 1px solid rgba(255, 255, 255, 0.08);
  gap: 2px;
}
.relay-segmented button {
  padding: 5px 11px;
  border: none;
  border-radius: 7px;
  background: transparent;
  color: inherit;
  font-size: 12px;
  cursor: pointer;
  opacity: 0.72;
}
.relay-segmented button.active {
  background: rgba(99, 102, 241, 0.28);
  color: #fff;
  opacity: 1;
  font-weight: 600;
}
.relay-chain-bar {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 10px;
  border-radius: 9px;
  background: rgba(255, 255, 255, 0.03);
  font-size: 12px;
  flex-wrap: wrap;
}
.relay-chain-label {
  opacity: 0.65;
  font-size: 11.5px;
}
.relay-chain-items {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.relay-chain-arrow {
  opacity: 0.45;
}
.relay-chain-chip {
  padding: 3px 9px;
  border-radius: 7px;
  background: rgba(255, 255, 255, 0.06);
  border: 1px solid rgba(255, 255, 255, 0.08);
  font-size: 11.5px;
}
.relay-chain-chip.active {
  background: rgba(34, 197, 94, 0.16);
  border-color: rgba(34, 197, 94, 0.4);
  color: #4ade80;
}
.relay-chain-chip em {
  font-style: normal;
  margin-left: 4px;
  opacity: 0.85;
}
.relay-chain-empty {
  opacity: 0.6;
}
.relay-group-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.relay-group-card {
  border-radius: 12px;
  border: 1px solid rgba(255, 255, 255, 0.08);
  background: rgba(255, 255, 255, 0.025);
  overflow: hidden;
}
.relay-group-card.active {
  border-color: rgba(34, 197, 94, 0.36);
}
.relay-group-card.disabled {
  opacity: 0.58;
}
.relay-group-row {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
  padding: 12px 14px;
}
.relay-group-main {
  min-width: 0;
  flex: 1;
}
.relay-group-title {
  display: flex;
  align-items: center;
  gap: 7px;
  flex-wrap: wrap;
  font-size: 13px;
}
.relay-rank-pill {
  padding: 2px 7px;
  border-radius: 6px;
  font-size: 11px;
  font-weight: 600;
  background: rgba(255, 255, 255, 0.08);
}
.relay-rank-pill.primary {
  background: rgba(59, 130, 246, 0.22);
  color: #93c5fd;
}
.relay-type-pill {
  padding: 1px 6px;
  border-radius: 5px;
  font-size: 10.5px;
  border: 1px solid rgba(255, 255, 255, 0.14);
  opacity: 0.8;
}
.relay-status-inline {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 11.5px;
  opacity: 0.72;
}
.relay-status-inline i {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: #9ca3af;
}
.relay-status-inline.online i,
.relay-status-inline.connected i {
  background: #22c55e;
}
.relay-status-inline.connected {
  color: #4ade80;
  opacity: 1;
}
.relay-group-sub {
  display: block;
  margin-top: 4px;
  font-size: 11.5px;
  opacity: 0.65;
}
.relay-group-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}
.relay-icon-btn,
.relay-expand-btn,
.relay-mini-probe {
  border: 1px solid rgba(255, 255, 255, 0.1);
  background: rgba(255, 255, 255, 0.04);
  color: inherit;
  border-radius: 7px;
  padding: 4px 8px;
  font-size: 11.5px;
  cursor: pointer;
}
.relay-icon-btn:disabled {
  opacity: 0.32;
  cursor: not-allowed;
}
.relay-icon-btn.danger:hover {
  border-color: rgba(239, 68, 68, 0.5);
  color: #f87171;
}
.relay-nodes-drawer {
  border-top: 1px solid rgba(255, 255, 255, 0.07);
  padding: 10px 14px 12px;
  background: rgba(0, 0, 0, 0.16);
}
.relay-nodes-drawer-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  font-size: 11.5px;
  opacity: 0.75;
  margin-bottom: 8px;
}
.relay-nodes-rows {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.relay-node-row {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 8px 10px;
  border-radius: 8px;
  background: rgba(255, 255, 255, 0.03);
  border: 1px solid transparent;
}
.relay-node-row.selected {
  border-color: rgba(34, 197, 94, 0.35);
  background: rgba(34, 197, 94, 0.08);
}
.relay-node-left {
  display: flex;
  align-items: baseline;
  gap: 8px;
}
.relay-node-left strong {
  font-size: 12.5px;
}
.relay-node-left small {
  font-size: 11px;
  opacity: 0.58;
}
.relay-node-metric {
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  opacity: 0.65;
}
.relay-node-metric.online {
  color: #f59e0b;
  opacity: 0.92;
}
.relay-node-metric.selected {
  color: #4ade80;
  font-weight: 600;
  opacity: 1;
}
.relay-nodes-empty {
  margin: 4px 0;
  font-size: 12px;
  opacity: 0.65;
}
.relay-custom-form {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
  align-items: center;
  padding: 10px 12px;
  border-radius: 10px;
  background: rgba(255, 255, 255, 0.04);
  border: 1px solid rgba(255, 255, 255, 0.08);
}
.relay-custom-form input {
  flex: 1;
  min-width: 120px;
  padding: 6px 10px;
  border-radius: 8px;
  border: 1px solid rgba(255, 255, 255, 0.14);
  background: rgba(0, 0, 0, 0.22);
  color: inherit;
  font-size: 12.5px;
}
.relay-panel-foot {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}
.relay-foot-stat {
  font-size: 11.5px;
  opacity: 0.65;
}
</style>
