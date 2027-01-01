<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { isPackSaveKey, OFFLINE_PACKS, type OfflinePackId } from './packConfigs'
import { removeRawLocalStorageItem, setRawLocalStorageItem } from './storageBridge'
import {
  canAttemptLegacyMigration,
  classifyCloudError,
  cloudState,
  ensureLegacyClaimedForMigration,
  getCloudApi,
  getSyncEpoch,
  pullSlot,
  pushSlot,
  registerSlotHydrateListener
} from './cloudSync'

const POLL_INTERVAL_MS = 500
const SAVE_DEBOUNCE_MS = 150

const props = defineProps<{
  packId: OfflinePackId
  paused: boolean
  muted: boolean
  stealth: boolean
  hideFallback?: boolean
}>()

const emit = defineEmits<{
  'fallback-classic': [packId: OfflinePackId]
  'status-change': [status: PackStatus | null, packId: OfflinePackId]
  'drawer-change': [open: boolean, packId: OfflinePackId]
  'toggle-stealth': []
  'custom-message': [msg: Record<string, unknown>]
}>()

const packConfig = computed(() => OFFLINE_PACKS[props.packId])
const showFallbackButton = computed(() => !props.hideFallback && packConfig.value.allowFallbackClassic !== false)

const packsApi = window.opsdeckPlugin?.packs
const storageApi = window.opsdeckPlugin?.storage

const status = ref<PackStatus | null>(null)
const loadingInitial = ref(true)
const drawerOpen = ref(false)
const customSourceInput = ref('')
const busyAction = ref<null | 'install' | 'cancel' | 'source' | 'remove'>(null)
const confirmRemove = ref(false)
const noticeText = ref('')
const noticeTone = ref<'info' | 'ok' | 'warn' | 'err'>('info')
const localError = ref('')

const iframeRef = ref<HTMLIFrameElement | null>(null)
const importInputRef = ref<HTMLInputElement | null>(null)
const iframeReady = ref(false)
const iframeKey = ref(0)
const packCloudState = ref<'idle' | 'pulling' | 'ready' | 'error'>('idle')
const packCloudError = ref('')
const packLocalTrialOnly = ref(false)

// 跟踪当前实例实际绑定的 packId，确保即使复用组件实例也能把存档落盘到旧包。
let currentPackId: OfflinePackId = props.packId
let disposed = false
let pollTimer: number | null = null
let saveTimer: number | null = null
let confirmRemoveTimer: number | null = null
let statusReqSeq = 0
let latestSaveData: Record<string, string> = {}
let saveDirty = false
let pendingSaveData: Record<string, string> | null = null
let hydratedOnce = false
let saveHydratedCleanly = false
let loadedVersion: string | null = null
let slotHydrateUnsub: (() => void) | null = null
let hydratingEpoch = -1

const isBusyState = computed(() => {
  const s = status.value?.state
  return s === 'downloading' || s === 'verifying' || s === 'extracting'
})

const canPlayInstalled = computed(() => {
  const s = status.value
  if (!s || !isSafeEntryUrl(s.entryUrl)) return false
  return s.state === 'installed' || Boolean(s.installedVersion)
})

const showIframe = computed(() => canPlayInstalled.value && iframeReady.value)

const iframeSrc = computed(() => {
  const s = status.value
  if (!s || !isSafeEntryUrl(s.entryUrl)) return ''
  if (!s.installedVersion) return s.entryUrl
  const sep = s.entryUrl.includes('?') ? '&' : '?'
  return `${s.entryUrl}${sep}v=${encodeURIComponent(s.installedVersion)}`
})

const showManagerPanel = computed(() => !canPlayInstalled.value || drawerOpen.value)
const toolbarFolded = computed(() => (
  canPlayInstalled.value && !drawerOpen.value && !isBusyState.value && status.value?.state !== 'error'
))

const downloadPercent = computed(() => {
  const s = status.value
  if (!s || s.totalBytes <= 0) return 0
  return Math.min(100, Math.max(0, Math.round((s.downloadedBytes / s.totalBytes) * 100)))
})

const extractPercent = computed(() => {
  const s = status.value
  if (!s || s.totalFiles <= 0) return 0
  return Math.min(100, Math.max(0, Math.round((s.extractedFiles / s.totalFiles) * 100)))
})

const effectiveError = computed(() => localError.value || status.value?.error || '')

const stateLabel = computed(() => {
  switch (status.value?.state) {
    case 'installed':
      return status.value.installedVersion ? `已安装 v${status.value.installedVersion}` : '已安装'
    case 'downloading':
      return '下载中'
    case 'verifying':
      return '校验中'
    case 'extracting':
      return '解压中'
    case 'error':
      return canPlayInstalled.value ? '更新失败（当前版本可继续游玩）' : '安装异常'
    case 'not_installed':
    default:
      return '未安装'
  }
})

const sourceSummary = computed(() => {
  const s = status.value
  if (!s) return '正在检查资源源…'
  if (s.sourceOrigin === 'server_default' && s.effectiveSourceUrl) {
    return `自动跟随当前服务器 · ${s.effectiveSourceUrl}`
  }
  if (s.sourceOrigin === 'custom' && (s.sourceUrl || s.effectiveSourceUrl)) {
    return `自定义源 · ${s.sourceUrl || s.effectiveSourceUrl}`
  }
  return '未配置默认资源源，请输入自建服务器或飞牛离线包地址'
})

function saveStorageKeyFor(packId: OfflinePackId): string {
  return OFFLINE_PACKS[packId].saveStorageKey
}

function isSafeEntryUrl(url: string | null): url is string {
  if (!url || typeof url !== 'string') return false
  if (url.startsWith('/') && !url.startsWith('//')) return true
  try {
    return new URL(url, window.location.href).origin === window.location.origin
  } catch {
    return false
  }
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 MB'
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

function setNotice(text: string, tone: 'info' | 'ok' | 'warn' | 'err' = 'info'): void {
  noticeText.value = text
  noticeTone.value = tone
}

function sanitizeSaveMap(raw: unknown, packId: OfflinePackId = currentPackId): Record<string, string> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const clean: Record<string, string> = {}
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!isPackSaveKey(packId, k) || typeof v !== 'string') continue
    clean[k] = v
  }
  return clean
}

function saveMapsEqual(a: Record<string, string>, b: Record<string, string>): boolean {
  const aKeys = Object.keys(a)
  const bKeys = Object.keys(b)
  if (aKeys.length !== bKeys.length) return false
  for (const k of aKeys) {
    if (!Object.prototype.hasOwnProperty.call(b, k) || a[k] !== b[k]) return false
  }
  return true
}

function readLivePackLocalStorage(packId: OfflinePackId = currentPackId): Record<string, string> {
  const out: Record<string, string> = {}
  try {
    for (let i = 0; i < window.localStorage.length; i += 1) {
      const k = window.localStorage.key(i)
      if (!k || !isPackSaveKey(packId, k)) continue
      const v = window.localStorage.getItem(k)
      if (typeof v === 'string') out[k] = v
    }
  } catch {
    /* ignore */
  }
  return out
}

function clearPackLocalStorage(packId: OfflinePackId = currentPackId): void {
  try {
    const keys: string[] = []
    for (let i = 0; i < window.localStorage.length; i += 1) {
      const k = window.localStorage.key(i)
      if (k && isPackSaveKey(packId, k)) keys.push(k)
    }
    for (const k of keys) {
      removeRawLocalStorageItem(k)
    }
  } catch {
    /* ignore */
  }
}

async function hydrateSaveBeforeMount(packId: OfflinePackId = currentPackId, forceRetry = false): Promise<boolean> {
  if (hydratedOnce && !forceRetry) return packCloudState.value !== 'error'
  const slot = saveStorageKeyFor(packId)
  const gameName = OFFLINE_PACKS[packId].gameName
  const mode = cloudState.mode
  const cloudApi = getCloudApi()

  // 云端模式：必须先从云端拉取存档完成，才允许写入 localStorage 并挂载 iframe。
  if (mode === 'cloud' && cloudApi && !packLocalTrialOnly.value) {
    const epoch = getSyncEpoch()
    hydratingEpoch = epoch
    packCloudState.value = 'pulling'
    packCloudError.value = ''
    try {
      const res = await pullSlot(slot, `${gameName}存档`)
      if (disposed || packId !== currentPackId || epoch !== getSyncEpoch()) return false

      let clean: Record<string, string> = {}
      if (res.exists) {
        clean = sanitizeSaveMap(res.data, packId)
      } else if (storageApi && canAttemptLegacyMigration()) {
        // 仅当旧存档归属当前账号（或尚未认领）时自动迁移一次。
        try {
          const legacyRaw = await storageApi.get(slot)
          if (disposed || packId !== currentPackId || epoch !== getSyncEpoch()) return false
          const legacyClean = sanitizeSaveMap(legacyRaw, packId)
          if (Object.keys(legacyClean).length > 0 && await ensureLegacyClaimedForMigration()) {
            if (disposed || packId !== currentPackId || epoch !== getSyncEpoch()) return false
            clean = legacyClean
            const putRes = await pushSlot(slot, legacyClean, {
              label: `${gameName}存档`,
              migratedFromLocal: true
            })
            if (putRes.conflict) {
              const latest = await pullSlot(slot, `${gameName}存档`)
              if (disposed || packId !== currentPackId || epoch !== getSyncEpoch()) return false
              clean = latest.exists ? sanitizeSaveMap(latest.data, packId) : {}
            } else if (putRes.ok) {
              setNotice(`已自动迁移本地「${gameName}」存档至云端`, 'ok')
            }
          }
        } catch {
          /* ignore non-fatal legacy read error, start clean */
        }
      }

      hydratedOnce = true
      saveHydratedCleanly = true
      latestSaveData = { ...clean }
      clearPackLocalStorage(packId)
      for (const [k, v] of Object.entries(clean)) {
        try {
          setRawLocalStorageItem(k, v)
        } catch {
          /* ignore quota / privacy errors */
        }
      }
      packCloudState.value = 'ready'
      return true
    } catch (err) {
      if (disposed || packId !== currentPackId || epoch !== getSyncEpoch()) return false
      packCloudState.value = 'error'
      packCloudError.value = classifyCloudError(err)
      return false
    }
  }

  // 离线只读降级模式：仅读取账号作用域缓存，绝不污染全局存档或覆盖云端。
  if ((mode === 'offline_degraded' || packLocalTrialOnly.value) && cloudApi) {
    packCloudState.value = 'pulling'
    try {
      const cached = await cloudApi.cacheGet(slot)
      if (disposed || packId !== currentPackId) return false
      const clean = sanitizeSaveMap(cached, packId)
      hydratedOnce = true
      saveHydratedCleanly = true
      latestSaveData = { ...clean }
      clearPackLocalStorage(packId)
      for (const [k, v] of Object.entries(clean)) {
        try {
          setRawLocalStorageItem(k, v)
        } catch {
          /* ignore */
        }
      }
    } catch {
      hydratedOnce = true
      saveHydratedCleanly = true
      latestSaveData = {}
      clearPackLocalStorage(packId)
    }
    packCloudState.value = 'ready'
    return true
  }

  // 本地模式 / 旧宿主：保持 100% 原有行为。
  hydratedOnce = true
  packCloudState.value = 'ready'
  if (!storageApi) return true
  try {
    const saved = await storageApi.get(slot)
    if (disposed || packId !== currentPackId) return false
    const clean = sanitizeSaveMap(saved, packId)
    saveHydratedCleanly = true
    latestSaveData = { ...clean }
    // 仅清理当前离线包命名空间内的键，避免覆盖 ide_* 或另一离线包的存档。
    clearPackLocalStorage(packId)
    for (const [k, v] of Object.entries(clean)) {
      try {
        setRawLocalStorageItem(k, v)
      } catch {
        /* ignore quota / privacy errors */
      }
    }
  } catch {
    /* ignore first-run or missing save */
  }
  return true
}

function scheduleSavePersist(data: Record<string, string>): void {
  latestSaveData = { ...data }
  pendingSaveData = { ...data }
  saveDirty = true
  if (saveTimer !== null) window.clearTimeout(saveTimer)
  const delay = cloudState.mode === 'cloud' ? 500 : SAVE_DEBOUNCE_MS
  saveTimer = window.setTimeout(() => {
    saveTimer = null
    flushPendingSave()
  }, delay)
}

function flushPendingSave(packId: OfflinePackId = currentPackId): void {
  if (saveTimer !== null) {
    window.clearTimeout(saveTimer)
    saveTimer = null
  }
  if (!saveDirty || !pendingSaveData) return
  const payload = { ...pendingSaveData }
  saveDirty = false
  pendingSaveData = null

  const slot = saveStorageKeyFor(packId)
  const cloudApi = getCloudApi()

  if (cloudState.mode === 'cloud' && cloudApi) {
    if (hydratingEpoch !== getSyncEpoch()) return
    void cloudApi.cacheSet(slot, payload).catch(() => undefined)
    if (packLocalTrialOnly.value) return
    void pushSlot(slot, payload, { label: `${OFFLINE_PACKS[packId].gameName}存档`, silent: true })
    return
  }

  if (cloudState.mode === 'offline_degraded' && cloudApi) {
    void cloudApi.cacheSet(slot, payload).catch(() => undefined)
    return
  }

  if (!storageApi) return
  void storageApi.set(slot, payload).catch(() => {
    /* ignore transient storage errors */
  })
}

function captureLiveAndFlushSave(packId: OfflinePackId = currentPackId): void {
  if (iframeReady.value && saveHydratedCleanly && (storageApi || getCloudApi())) {
    const live = readLivePackLocalStorage(packId)
    if (saveDirty || !saveMapsEqual(live, latestSaveData)) {
      pendingSaveData = live
      saveDirty = true
      latestSaveData = { ...live }
    }
  }
  flushPendingSave(packId)
}

function postControlToIframe(action: 'pause' | 'resume' | 'mute' | 'unmute'): void {
  const win = iframeRef.value?.contentWindow
  if (!win) return
  try {
    win.postMessage({ type: 'opsdeck-pack-control', action }, window.location.origin)
  } catch {
    /* ignore */
  }
}

function syncIframeControls(): void {
  const shouldPause = props.paused || props.stealth
  const shouldMute = props.muted || props.stealth
  if (shouldPause) {
    captureLiveAndFlushSave(currentPackId)
  }
  postControlToIframe(shouldPause ? 'pause' : 'resume')
  postControlToIframe(shouldMute ? 'mute' : 'unmute')
  if (props.stealth) {
    try {
      iframeRef.value?.blur()
      window.focus()
    } catch {
      /* ignore */
    }
  }
}

function teardownIframe(packId: OfflinePackId = currentPackId, skipFlush = false): void {
  const wasIframeReady = iframeReady.value
  if (!skipFlush) {
    captureLiveAndFlushSave(packId)
  } else {
    if (saveTimer !== null) {
      window.clearTimeout(saveTimer)
      saveTimer = null
    }
    saveDirty = false
    pendingSaveData = null
  }
  postControlToIframe('pause')
  postControlToIframe('mute')
  const el = iframeRef.value
  if (el) {
    try {
      el.src = 'about:blank'
    } catch {
      /* ignore */
    }
    try {
      el.remove()
    } catch {
      /* ignore */
    }
  }
  if (wasIframeReady && (storageApi || getCloudApi()) && saveHydratedCleanly) {
    clearPackLocalStorage(packId)
  }
  iframeReady.value = false
  loadedVersion = null
}

function teardownForAccountSwitch(): void {
  teardownIframe(currentPackId, true)
  hydratedOnce = false
  saveHydratedCleanly = false
  latestSaveData = {}
  packCloudState.value = 'idle'
  packCloudError.value = ''
  packLocalTrialOnly.value = false
}

function bindSlotHydrateListener(packId: OfflinePackId): void {
  if (slotHydrateUnsub) {
    slotHydrateUnsub()
    slotHydrateUnsub = null
  }
  const slot = saveStorageKeyFor(packId)
  slotHydrateUnsub = registerSlotHydrateListener(slot, (data) => {
    if (disposed || packId !== currentPackId) return
    const clean = sanitizeSaveMap(data, packId)
    saveDirty = false
    pendingSaveData = null
    if (saveTimer !== null) {
      window.clearTimeout(saveTimer)
      saveTimer = null
    }
    latestSaveData = { ...clean }
    clearPackLocalStorage(packId)
    for (const [k, v] of Object.entries(clean)) {
      try {
        setRawLocalStorageItem(k, v)
      } catch {
        /* ignore */
      }
    }
    if (iframeReady.value) {
      iframeKey.value += 1
    }
    setNotice('已切换为云端最新存档', 'ok')
  })
}

async function retryCloudPull(): Promise<void> {
  packLocalTrialOnly.value = false
  const ok = await hydrateSaveBeforeMount(currentPackId, true)
  if (!ok || disposed) return
  const cur = status.value
  if (cur && isSafeEntryUrl(cur.entryUrl) && (cur.state === 'installed' || Boolean(cur.installedVersion))) {
    loadedVersion = cur.installedVersion || null
    iframeReady.value = true
  }
}

async function enterPackOfflineTrial(): Promise<void> {
  packLocalTrialOnly.value = true
  packCloudError.value = ''
  const ok = await hydrateSaveBeforeMount(currentPackId, true)
  if (!ok || disposed) return
  const cur = status.value
  if (cur && isSafeEntryUrl(cur.entryUrl) && (cur.state === 'installed' || Boolean(cur.installedVersion))) {
    loadedVersion = cur.installedVersion || null
    iframeReady.value = true
  }
}

function stopPolling(): void {
  if (pollTimer !== null) {
    window.clearInterval(pollTimer)
    pollTimer = null
  }
}

function syncPolling(): void {
  if (isBusyState.value) {
    if (pollTimer === null) {
      pollTimer = window.setInterval(() => {
        void refreshStatus(false)
      }, POLL_INTERVAL_MS)
    }
  } else {
    stopPolling()
  }
}

async function applyStatus(next: PackStatus | null, packId: OfflinePackId, syncInput = false): Promise<void> {
  if (disposed || packId !== currentPackId) return
  status.value = next
  emit('status-change', next, packId)

  if (syncInput && next) {
    customSourceInput.value = next.sourceUrl || ''
  }

  if (next && isSafeEntryUrl(next.entryUrl) && (next.state === 'installed' || Boolean(next.installedVersion))) {
    if (!iframeReady.value) {
      const ok = await hydrateSaveBeforeMount(packId)
      if (!ok || disposed || packId !== currentPackId) return
      const cur = status.value
      if (cur && isSafeEntryUrl(cur.entryUrl) && (cur.state === 'installed' || Boolean(cur.installedVersion))) {
        loadedVersion = cur.installedVersion || null
        iframeReady.value = true
      }
    } else if (next.state === 'installed' && next.installedVersion && next.installedVersion !== loadedVersion) {
      captureLiveAndFlushSave(packId)
      loadedVersion = next.installedVersion
      iframeKey.value += 1
      setNotice(`已更新至 v${next.installedVersion}，已自动刷新游戏`, 'ok')
    }
  } else {
    iframeReady.value = false
    loadedVersion = null
  }

  syncPolling()
}

async function refreshStatus(syncInput = false): Promise<void> {
  if (!packsApi || disposed) {
    loadingInitial.value = false
    return
  }
  const targetPackId = currentPackId
  const reqId = ++statusReqSeq
  try {
    const next = await packsApi.status(targetPackId)
    if (disposed || reqId !== statusReqSeq || targetPackId !== currentPackId) return
    await applyStatus(next, targetPackId, syncInput)
  } catch (err) {
    if (disposed || reqId !== statusReqSeq || targetPackId !== currentPackId) return
    localError.value = err instanceof Error ? err.message : String(err)
  } finally {
    if (!disposed && targetPackId === currentPackId) loadingInitial.value = false
  }
}

async function handleInstall(): Promise<void> {
  if (!packsApi || busyAction.value || isBusyState.value) return
  const targetPackId = currentPackId
  busyAction.value = 'install'
  localError.value = ''
  confirmRemove.value = false
  setNotice('正在启动下载与安装…', 'info')
  try {
    const next = await packsApi.install(targetPackId)
    if (disposed || targetPackId !== currentPackId) return
    await applyStatus(next, targetPackId, false)
    if (next.state === 'installed') {
      setNotice(`已安装离线包 v${next.installedVersion || ''}`, 'ok')
      drawerOpen.value = false
    } else if (next.state === 'error') {
      setNotice(
        canPlayInstalled.value
          ? `更新失败，已保留当前离线版本继续游玩：${next.error || '未知错误'}`
          : `安装失败：${next.error || '未知错误'}`,
        'err'
      )
    }
  } catch (err) {
    if (disposed || targetPackId !== currentPackId) return
    const msg = err instanceof Error ? err.message : String(err)
    localError.value = msg
    setNotice(canPlayInstalled.value ? `更新失败，当前版本仍可游玩：${msg}` : `安装失败：${msg}`, 'err')
    void refreshStatus(false)
  } finally {
    busyAction.value = null
    syncPolling()
  }
}

async function handleCancel(): Promise<void> {
  if (!packsApi || busyAction.value) return
  const targetPackId = currentPackId
  busyAction.value = 'cancel'
  try {
    await packsApi.cancel(targetPackId)
    if (disposed || targetPackId !== currentPackId) return
    setNotice('已请求取消任务', 'info')
    await refreshStatus(false)
  } catch (err) {
    if (disposed || targetPackId !== currentPackId) return
    const msg = err instanceof Error ? err.message : String(err)
    localError.value = msg
    setNotice(`取消失败：${msg}`, 'warn')
  } finally {
    busyAction.value = null
  }
}

async function handleSaveSource(overrideUrl?: string | null): Promise<void> {
  if (!packsApi || busyAction.value) return
  const targetPackId = currentPackId
  const targetUrl = overrideUrl === undefined ? (customSourceInput.value.trim() || null) : overrideUrl
  busyAction.value = 'source'
  localError.value = ''
  try {
    const next = await packsApi.setSource(targetPackId, targetUrl)
    if (disposed || targetPackId !== currentPackId) return
    await applyStatus(next, targetPackId, true)
    setNotice(targetUrl ? '已保存自定义资源源' : '已恢复跟随默认服务器源', 'ok')
  } catch (err) {
    if (disposed || targetPackId !== currentPackId) return
    const msg = err instanceof Error ? err.message : String(err)
    localError.value = msg
    setNotice(`保存源失败：${msg}`, 'err')
  } finally {
    busyAction.value = null
  }
}

function requestRemovePack(): void {
  if (!confirmRemove.value) {
    confirmRemove.value = true
    if (confirmRemoveTimer !== null) window.clearTimeout(confirmRemoveTimer)
    confirmRemoveTimer = window.setTimeout(() => {
      confirmRemove.value = false
      confirmRemoveTimer = null
    }, 3500)
    return
  }
  confirmRemove.value = false
  if (confirmRemoveTimer !== null) {
    window.clearTimeout(confirmRemoveTimer)
    confirmRemoveTimer = null
  }
  void doRemovePack()
}

async function doRemovePack(): Promise<void> {
  if (!packsApi || busyAction.value) return
  const targetPackId = currentPackId
  busyAction.value = 'remove'
  localError.value = ''
  try {
    teardownIframe(targetPackId)
    await packsApi.remove(targetPackId)
    if (disposed || targetPackId !== currentPackId) return
    setNotice('已删除离线包（本地存档已保留）', 'info')
    await refreshStatus(false)
  } catch (err) {
    if (disposed || targetPackId !== currentPackId) return
    const msg = err instanceof Error ? err.message : String(err)
    localError.value = msg
    setNotice(`删除失败：${msg}`, 'err')
    await refreshStatus(false)
  } finally {
    busyAction.value = null
  }
}

async function handleExportSave(): Promise<void> {
  const targetPackId = currentPackId
  let data: Record<string, string> = {}
  if (iframeReady.value) {
    data = { ...latestSaveData, ...readLivePackLocalStorage(targetPackId) }
  } else {
    if (storageApi) {
      try {
        data = sanitizeSaveMap(await storageApi.get(saveStorageKeyFor(targetPackId)), targetPackId)
      } catch {
        data = { ...latestSaveData }
      }
    } else {
      data = { ...latestSaveData }
    }
    if (Object.keys(data).length === 0) {
      data = readLivePackLocalStorage(targetPackId)
    }
  }
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = `${OFFLINE_PACKS[targetPackId].exportPrefix}-${new Date().toISOString().slice(0, 10)}.json`
  document.body.appendChild(link)
  link.click()
  link.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
  setNotice(`已导出存档（${Object.keys(data).length} 项）`, 'ok')
}

function triggerImportSave(): void {
  importInputRef.value?.click()
}

async function handleImportFileChange(e: Event): Promise<void> {
  const input = e.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file) return
  const targetPackId = currentPackId
  const cfg = OFFLINE_PACKS[targetPackId]
  try {
    const text = await file.text()
    const parsed = JSON.parse(text) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      setNotice('导入失败：存档文件必须是 JSON 对象', 'err')
      return
    }
    const clean = sanitizeSaveMap(parsed, targetPackId)
    if (cfg.saveIncludePrefixes && cfg.saveIncludePrefixes.length > 0) {
      clearPackLocalStorage(targetPackId)
    }
    latestSaveData = { ...clean }
    for (const [k, v] of Object.entries(clean)) {
      try {
        setRawLocalStorageItem(k, v)
      } catch {
        /* ignore */
      }
    }
    saveDirty = false
    pendingSaveData = null
    if (saveTimer !== null) {
      window.clearTimeout(saveTimer)
      saveTimer = null
    }
    if (cloudState.mode === 'cloud' && !packLocalTrialOnly.value) {
      await pushSlot(saveStorageKeyFor(targetPackId), clean, {
        label: `${cfg.gameName}存档`
      })
    } else if (cloudState.mode === 'offline_degraded' || packLocalTrialOnly.value) {
      const cloudApi = getCloudApi()
      if (cloudApi) await cloudApi.cacheSet(saveStorageKeyFor(targetPackId), clean)
    } else if (storageApi) {
      await storageApi.set(saveStorageKeyFor(targetPackId), clean)
    }
    if (iframeReady.value && targetPackId === currentPackId) {
      iframeKey.value += 1
    }
    const skipHint = cfg.saveIncludePrefixes?.length
      ? `仅保留 ${cfg.saveIncludePrefixes.map((p) => `${p}*`).join('/')} 键`
      : `已跳过 ${cfg.saveExcludePrefixes.map((p) => `${p}*`).join('/')} 键`
    setNotice(`已导入存档（${Object.keys(clean).length} 项，${skipHint}）`, 'ok')
  } catch (err) {
    setNotice(`导入失败：${err instanceof Error ? err.message : 'JSON 解析异常'}`, 'err')
  }
}

function postToIframe(payload: Record<string, unknown>): boolean {
  if (disposed || !showIframe.value) return false
  const win = iframeRef.value?.contentWindow
  if (!win) return false
  try {
    win.postMessage(payload, window.location.origin)
    return true
  } catch {
    return false
  }
}

function toggleDrawer(): void {
  if (!canPlayInstalled.value) return
  drawerOpen.value = !drawerOpen.value
}

defineExpose({ postToIframe, toggleDrawer, teardownForAccountSwitch })

function onWindowMessage(e: MessageEvent): void {
  if (disposed) return
  if (e.origin !== window.location.origin) return
  const win = iframeRef.value?.contentWindow
  if (!win || e.source !== win) return
  const msg = e.data as { type?: unknown; source?: unknown; packId?: unknown; data?: unknown } | null
  if (!msg || typeof msg !== 'object') return
  if (currentPackId === 'tank' && msg.source === 'tank-pack' && typeof msg.type === 'string') {
    emit('custom-message', msg as Record<string, unknown>)
    return
  }
  if (msg.packId !== currentPackId) return
  if (msg.type === 'opsdeck-pack-escape') {
    emit('toggle-stealth')
    return
  }
  if (typeof msg.type === 'string' && (msg.type.startsWith('ddz:') || msg.type.startsWith(`${currentPackId}:`))) {
    emit('custom-message', msg as Record<string, unknown>)
    return
  }
  if (msg.type !== 'opsdeck-pack-save') return
  if (!msg.data || typeof msg.data !== 'object' || Array.isArray(msg.data)) return
  const clean = sanitizeSaveMap(msg.data, currentPackId)
  if (saveMapsEqual(clean, latestSaveData)) return
  scheduleSavePersist(clean)
}

function onFlushEvent(): void {
  captureLiveAndFlushSave(currentPackId)
}

function onVisibilityChange(): void {
  if (document.hidden) {
    captureLiveAndFlushSave(currentPackId)
  }
}

function onIframeLoad(): void {
  syncIframeControls()
}

watch(
  () => props.packId,
  (nextPackId, prevPackId) => {
    if (nextPackId === prevPackId) return
    stopPolling()
    if (confirmRemoveTimer !== null) {
      window.clearTimeout(confirmRemoveTimer)
      confirmRemoveTimer = null
    }
    teardownIframe(prevPackId)
    currentPackId = nextPackId
    bindSlotHydrateListener(nextPackId)
    statusReqSeq += 1
    latestSaveData = {}
    saveDirty = false
    pendingSaveData = null
    hydratedOnce = false
    saveHydratedCleanly = false
    packCloudState.value = 'idle'
    packCloudError.value = ''
    packLocalTrialOnly.value = false
    loadedVersion = null
    status.value = null
    loadingInitial.value = true
    drawerOpen.value = false
    customSourceInput.value = ''
    busyAction.value = null
    confirmRemove.value = false
    noticeText.value = ''
    localError.value = ''
    void refreshStatus(true)
  }
)

watch(drawerOpen, (open) => {
  emit('drawer-change', open, currentPackId)
})

watch(
  () => [props.paused, props.stealth],
  () => syncIframeControls()
)

watch(
  () => props.muted,
  () => syncIframeControls()
)

onMounted(() => {
  bindSlotHydrateListener(currentPackId)
  window.addEventListener('message', onWindowMessage)
  window.addEventListener('beforeunload', onFlushEvent)
  window.addEventListener('pagehide', onFlushEvent)
  document.addEventListener('visibilitychange', onVisibilityChange)
  void refreshStatus(true)
})

onBeforeUnmount(() => {
  disposed = true
  if (slotHydrateUnsub) {
    slotHydrateUnsub()
    slotHydrateUnsub = null
  }
  stopPolling()
  if (confirmRemoveTimer !== null) {
    window.clearTimeout(confirmRemoveTimer)
    confirmRemoveTimer = null
  }
  window.removeEventListener('message', onWindowMessage)
  window.removeEventListener('beforeunload', onFlushEvent)
  window.removeEventListener('pagehide', onFlushEvent)
  document.removeEventListener('visibilitychange', onVisibilityChange)
  teardownIframe(currentPackId)
})
</script>

<template>
  <div class="pack-root">
    <!-- 顶部紧凑工具条（已安装就绪且未打开抽屉时收起，释放游戏视口高度） -->
    <div v-if="!toolbarFolded" class="pack-toolbar">
      <div class="pack-toolbar-left">
        <span class="pack-badge" :class="`state-${status?.state || 'not_installed'}`">
          {{ stateLabel }}
        </span>
        <span v-if="status && status.installedBytes > 0" class="pack-toolbar-meta">
          {{ formatBytes(status.installedBytes) }}
        </span>
        <span v-if="status?.availableVersion && status.availableVersion !== status.installedVersion" class="pack-update-hint">
          可用更新 v{{ status.availableVersion }}
        </span>
      </div>
      <div class="pack-toolbar-actions">
        <button
          v-if="canPlayInstalled"
          type="button"
          class="ide-btn mini-btn"
          :class="{ 'ide-btn-primary': drawerOpen }"
          @click="drawerOpen = !drawerOpen"
        >
          {{ drawerOpen ? '返回游戏' : '资源管理' }}
        </button>
        <button
          v-if="showFallbackButton"
          type="button"
          class="ide-btn mini-btn"
          @click="emit('fallback-classic', currentPackId)"
        >
          {{ packConfig.fallbackLabel }}
        </button>
      </div>
    </div>

    <!-- 主内容区 -->
    <div class="pack-body">
      <!-- 已安装且就绪时保持 iframe 挂载（打开资源管理抽屉时保留底层状态） -->
      <iframe
        v-if="showIframe"
        :key="iframeKey"
        ref="iframeRef"
        class="pack-frame"
        :src="iframeSrc"
        allow="autoplay"
        :title="packConfig.iframeTitle"
        @load="onIframeLoad"
      ></iframe>

      <!-- 单包云存档阻塞拉取门禁（Esc 伪装时立即隐藏） -->
      <div
        v-if="!props.stealth && canPlayInstalled && !iframeReady && (packCloudState === 'pulling' || packCloudState === 'error')"
        class="pack-cloud-gate"
        role="dialog"
        aria-modal="true"
      >
        <div class="pack-cloud-card">
          <div v-if="packCloudState === 'pulling'" class="pack-cloud-loading">
            <span class="pack-cloud-spinner" aria-hidden="true"></span>
            <div>
              <h4>正在从云端拉取「{{ packConfig.gameName }}」存档…</h4>
              <p>同步完成后自动进入游戏，避免本地旧存档覆盖云端进度。</p>
            </div>
          </div>
          <template v-else>
            <h4>拉取「{{ packConfig.gameName }}」云端存档失败</h4>
            <p class="pack-cloud-err">{{ packCloudError }}</p>
            <div class="pack-cloud-actions">
              <button type="button" class="ide-btn ide-btn-primary" @click="retryCloudPull">重试拉取</button>
              <button type="button" class="ide-btn" @click="enterPackOfflineTrial">
                暂不加载云端存档（仅本次离线试玩，不覆盖云端）
              </button>
            </div>
          </template>
        </div>
      </div>

      <!-- 安装 / 资源管理面板 -->
      <div v-if="showManagerPanel" class="pack-overlay" :class="{ 'is-drawer': canPlayInstalled }">
        <div class="pack-card">
          <div class="pack-card-head">
            <div>
              <h3>{{ packConfig.title }}</h3>
              <p class="pack-card-sub">
                {{ loadingInitial ? '正在读取本地离线包状态…' : sourceSummary }}
              </p>
            </div>
            <button
              v-if="canPlayInstalled"
              type="button"
              class="ide-btn mini-btn"
              @click="drawerOpen = false"
            >
              收起
            </button>
          </div>

          <div v-if="status?.state === 'downloading'" class="pack-progress-box">
            <div class="pack-progress-meta">
              <span>正在下载离线包…</span>
              <span>
                {{ formatBytes(status.downloadedBytes) }}
                <template v-if="status.totalBytes > 0"> / {{ formatBytes(status.totalBytes) }} ({{ downloadPercent }}%)</template>
              </span>
            </div>
            <div class="pack-progress-track">
              <div class="pack-progress-fill" :style="{ width: `${downloadPercent}%` }"></div>
            </div>
          </div>

          <div v-else-if="status?.state === 'verifying'" class="pack-progress-box">
            <div class="pack-progress-meta">
              <span>正在校验离线包完整性…</span>
              <span>请稍候</span>
            </div>
            <div class="pack-progress-track">
              <div class="pack-progress-fill is-indeterminate"></div>
            </div>
          </div>

          <div v-else-if="status?.state === 'extracting'" class="pack-progress-box">
            <div class="pack-progress-meta">
              <span>正在解压离线资源…</span>
              <span>
                {{ status.extractedFiles }}
                <template v-if="status.totalFiles > 0"> / {{ status.totalFiles }} 个文件 ({{ extractPercent }}%)</template>
                <template v-else> 个文件</template>
              </span>
            </div>
            <div class="pack-progress-track">
              <div class="pack-progress-fill" :style="{ width: `${status.totalFiles > 0 ? extractPercent : 60}%` }"></div>
            </div>
          </div>

          <div v-if="effectiveError" class="pack-notice is-err">
            {{ effectiveError }}
          </div>
          <div v-else-if="noticeText" class="pack-notice" :class="`is-${noticeTone}`">
            {{ noticeText }}
          </div>

          <div class="pack-meta-grid">
            <div class="pack-meta-item">
              <span>当前状态</span>
              <strong>{{ stateLabel }}</strong>
            </div>
            <div class="pack-meta-item">
              <span>已占空间</span>
              <strong>{{ status && status.installedBytes > 0 ? formatBytes(status.installedBytes) : '—' }}</strong>
            </div>
            <div class="pack-meta-item">
              <span>远端版本</span>
              <strong>{{ status?.availableVersion ? `v${status.availableVersion}` : '自动检测' }}</strong>
            </div>
          </div>

          <div class="pack-source-box">
            <label class="pack-source-label">自定义离线包源地址</label>
            <div class="pack-source-row">
              <input
                v-model="customSourceInput"
                type="text"
                class="ide-input pack-source-input"
                :placeholder="packConfig.placeholderUrl"
              />
              <button
                type="button"
                class="ide-btn mini-btn"
                :disabled="Boolean(busyAction) || isBusyState"
                @click="handleSaveSource()"
              >
                保存源
              </button>
              <button
                v-if="status?.sourceOrigin === 'custom'"
                type="button"
                class="ide-btn mini-btn"
                :disabled="Boolean(busyAction) || isBusyState"
                @click="handleSaveSource(null)"
              >
                恢复默认服务器
              </button>
            </div>
          </div>

          <div class="pack-actions-row">
            <button
              v-if="isBusyState"
              type="button"
              class="ide-btn"
              :disabled="busyAction === 'cancel'"
              @click="handleCancel"
            >
              取消
            </button>
            <button
              v-else
              type="button"
              class="ide-btn ide-btn-primary"
              :disabled="!packsApi || Boolean(busyAction)"
              @click="handleInstall"
            >
              {{ canPlayInstalled ? '更新离线包' : '安装 / 更新' }}
            </button>

            <button
              v-if="canPlayInstalled"
              type="button"
              class="ide-btn"
              :class="{ 'btn-danger-confirm': confirmRemove }"
              :disabled="Boolean(busyAction) || isBusyState"
              @click="requestRemovePack"
            >
              {{ confirmRemove ? '确认删除离线包' : '删除离线包' }}
            </button>
            <button
              v-if="confirmRemove"
              type="button"
              class="ide-btn mini-btn"
              @click="confirmRemove = false"
            >
              取消删除
            </button>

            <button type="button" class="ide-btn" @click="handleExportSave">导出存档 JSON</button>
            <button type="button" class="ide-btn" @click="triggerImportSave">导入存档 JSON</button>
            <input
              ref="importInputRef"
              type="file"
              accept=".json,application/json"
              class="pack-hidden-input"
              @change="handleImportFileChange"
            />

            <button
              v-if="showFallbackButton"
              type="button"
              class="ide-btn"
              @click="emit('fallback-classic', currentPackId)"
            >
              {{ packConfig.fallbackLabel }}
            </button>
          </div>

          <details class="pack-selfhost-hint">
            <summary>自建离线包说明</summary>
            <p>
              插件仓库不含受版权保护的游戏资源。自托管用户可运行开源脚本
              <code>{{ packConfig.selfHostScript }}</code> 生成离线包目录并部署至自己的服务器或飞牛
              <code>{{ packConfig.selfHostPath }}</code>，再在上方填入地址即可。
            </p>
          </details>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.pack-root {
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100%;
  min-height: 0;
  background: var(--bg-editor);
  color: var(--text-main);
}

.pack-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 5px 12px;
  background: var(--bg-sidebar);
  border-bottom: 1px solid var(--border-subtle);
  flex-shrink: 0;
  font-size: 12px;
}

.pack-toolbar-left,
.pack-toolbar-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.pack-badge {
  padding: 1px 7px;
  border-radius: 3px;
  font-size: 11px;
  font-weight: 600;
  background: rgba(148, 163, 184, 0.16);
  color: var(--text-main);
  white-space: nowrap;
}

.pack-badge.state-installed {
  background: rgba(34, 197, 94, 0.16);
  color: #4ade80;
}

.pack-badge.state-downloading,
.pack-badge.state-verifying,
.pack-badge.state-extracting {
  background: rgba(59, 130, 246, 0.18);
  color: #60a5fa;
}

.pack-badge.state-error {
  background: rgba(239, 68, 68, 0.18);
  color: #f87171;
}

.pack-toolbar-meta {
  color: var(--text-muted);
  white-space: nowrap;
}

.pack-update-hint {
  color: #facc15;
  white-space: nowrap;
}

.pack-body {
  position: relative;
  flex: 1;
  min-height: 0;
  overflow: hidden;
  display: flex;
  flex-direction: column;
}

.pack-frame {
  width: 100%;
  height: 100%;
  border: 0;
  display: block;
  background: #000;
}

.pack-overlay {
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 20px;
  width: 100%;
  height: 100%;
  overflow: auto;
  background: var(--bg-editor);
}

.pack-overlay.is-drawer {
  position: absolute;
  inset: 0;
  z-index: 20;
  background: rgba(15, 17, 21, 0.72);
  backdrop-filter: blur(4px);
}

.pack-card {
  width: min(640px, 100%);
  background: var(--bg-sidebar);
  border: 1px solid var(--border);
  border-radius: 6px;
  padding: 18px 20px;
  display: flex;
  flex-direction: column;
  gap: 12px;
  box-shadow: 0 12px 32px rgba(0, 0, 0, 0.28);
}

.pack-card-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}

.pack-card-head h3 {
  font-size: 15px;
  font-weight: 600;
  color: var(--text-main);
  margin-bottom: 4px;
}

.pack-card-sub {
  font-size: 12px;
  color: var(--text-muted);
  word-break: break-all;
  line-height: 1.45;
}

.pack-progress-box {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.pack-progress-meta {
  display: flex;
  justify-content: space-between;
  font-size: 12px;
  color: var(--text-main);
}

.pack-progress-track {
  width: 100%;
  height: 7px;
  border-radius: 999px;
  background: rgba(148, 163, 184, 0.2);
  overflow: hidden;
}

.pack-progress-fill {
  height: 100%;
  background: #0e639c;
  transition: width 0.2s ease;
}

.pack-progress-fill.is-indeterminate {
  width: 45%;
  animation: pack-indet 1.2s ease-in-out infinite;
}

@keyframes pack-indet {
  0% { transform: translateX(-100%); }
  100% { transform: translateX(260%); }
}

.pack-notice {
  padding: 7px 10px;
  border-radius: 4px;
  font-size: 12px;
  line-height: 1.45;
  border: 1px solid var(--border);
  background: rgba(148, 163, 184, 0.1);
  color: var(--text-main);
  word-break: break-word;
}

.pack-notice.is-ok {
  border-color: rgba(34, 197, 94, 0.4);
  background: rgba(34, 197, 94, 0.12);
  color: #86efac;
}

.pack-notice.is-warn {
  border-color: rgba(245, 158, 11, 0.4);
  background: rgba(245, 158, 11, 0.12);
  color: #fcd34d;
}

.pack-notice.is-err {
  border-color: rgba(239, 68, 68, 0.45);
  background: rgba(239, 68, 68, 0.14);
  color: #fca5a5;
}

.pack-meta-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px;
}

.pack-meta-item {
  padding: 8px 10px;
  border-radius: 4px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-panel);
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.pack-meta-item span {
  font-size: 11px;
  color: var(--text-muted);
}

.pack-meta-item strong {
  font-size: 12px;
  color: var(--text-main);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.pack-source-box {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.pack-source-label {
  font-size: 12px;
  color: var(--text-muted);
}

.pack-source-row {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.pack-source-input {
  flex: 1;
  min-width: 220px;
}

.pack-actions-row {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: center;
}

.pack-hidden-input {
  display: none;
}

.pack-selfhost-hint {
  font-size: 12px;
  color: var(--text-muted);
  border-top: 1px solid var(--border-subtle);
  padding-top: 8px;
}

.pack-selfhost-hint summary {
  cursor: pointer;
  color: var(--text-main);
}

.pack-selfhost-hint p {
  margin-top: 6px;
  line-height: 1.5;
}

.pack-selfhost-hint code {
  padding: 1px 4px;
  border-radius: 3px;
  background: rgba(148, 163, 184, 0.16);
  color: var(--text-main);
}

.pack-cloud-gate {
  position: absolute;
  inset: 0;
  z-index: 25;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 20px;
  background: rgba(15, 17, 21, 0.84);
  backdrop-filter: blur(6px);
  pointer-events: auto;
}

.pack-cloud-card {
  width: min(440px, 100%);
  padding: 18px 20px;
  border-radius: 8px;
  border: 1px solid var(--border);
  background: var(--bg-sidebar);
  color: var(--text-main);
  display: flex;
  flex-direction: column;
  gap: 10px;
  box-shadow: 0 14px 36px rgba(0, 0, 0, 0.35);
}

.pack-cloud-loading {
  display: flex;
  align-items: center;
  gap: 12px;
}

.pack-cloud-card h4 {
  font-size: 14px;
  font-weight: 600;
  margin-bottom: 3px;
}

.pack-cloud-card p {
  font-size: 12px;
  color: var(--text-muted);
  line-height: 1.45;
}

.pack-cloud-spinner {
  width: 20px;
  height: 20px;
  border-radius: 50%;
  border: 2.5px solid rgba(96, 165, 250, 0.25);
  border-top-color: #60a5fa;
  animation: pack-spin 0.8s linear infinite;
  flex-shrink: 0;
}

@keyframes pack-spin {
  to { transform: rotate(360deg); }
}

.pack-cloud-err {
  color: #fca5a5 !important;
  padding: 7px 9px;
  border-radius: 5px;
  background: rgba(239, 68, 68, 0.14);
  border: 1px solid rgba(239, 68, 68, 0.4);
}

.pack-cloud-actions {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
</style>

<style>
/* 浅色主题（Figma / 即时设计）适配 — 放在 unscoped style 避免 @vitejs/plugin-vue 丢弃 :global(body[...]) */
body[data-theme="design"] .pack-overlay.is-drawer,
body[data-theme="jsdesign"] .pack-overlay.is-drawer {
  background: rgba(15, 23, 42, 0.36);
}

body[data-theme="design"] .pack-cloud-gate,
body[data-theme="jsdesign"] .pack-cloud-gate {
  background: rgba(241, 245, 249, 0.86);
}

body[data-theme="design"] .pack-cloud-err,
body[data-theme="jsdesign"] .pack-cloud-err {
  color: #991b1b !important;
}

body[data-theme="design"] .pack-badge.state-installed,
body[data-theme="jsdesign"] .pack-badge.state-installed {
  color: #15803d;
}

body[data-theme="design"] .pack-badge.state-downloading,
body[data-theme="design"] .pack-badge.state-verifying,
body[data-theme="design"] .pack-badge.state-extracting,
body[data-theme="jsdesign"] .pack-badge.state-downloading,
body[data-theme="jsdesign"] .pack-badge.state-verifying,
body[data-theme="jsdesign"] .pack-badge.state-extracting {
  color: #1d4ed8;
}

body[data-theme="design"] .pack-badge.state-error,
body[data-theme="jsdesign"] .pack-badge.state-error {
  color: #b91c1c;
}

body[data-theme="design"] .pack-notice.is-ok,
body[data-theme="jsdesign"] .pack-notice.is-ok {
  color: #166534;
}

body[data-theme="design"] .pack-notice.is-warn,
body[data-theme="jsdesign"] .pack-notice.is-warn {
  color: #92400e;
}

body[data-theme="design"] .pack-notice.is-err,
body[data-theme="jsdesign"] .pack-notice.is-err {
  color: #991b1b;
}

body[data-theme="design"] .pack-update-hint,
body[data-theme="jsdesign"] .pack-update-hint {
  color: #a16207;
}
</style>
