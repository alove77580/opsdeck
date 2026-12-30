<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { setRawLocalStorageItem } from './storageBridge'

const PACK_ID = 'pvz1'
const SAVE_STORAGE_KEY = 'pack_save_pvz1'
const POLL_INTERVAL_MS = 500
const SAVE_DEBOUNCE_MS = 400

const props = defineProps<{
  paused: boolean
  muted: boolean
  stealth: boolean
}>()

const emit = defineEmits<{
  'fallback-classic': []
  'status-change': [status: PackStatus | null]
  'toggle-stealth': []
}>()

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

let disposed = false
let pollTimer: number | null = null
let saveTimer: number | null = null
let confirmRemoveTimer: number | null = null
let statusReqSeq = 0
let latestSaveData: Record<string, string> = {}
let saveDirty = false
let pendingSaveData: Record<string, string> | null = null
let hydratedOnce = false
let loadedVersion: string | null = null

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

function sanitizeSaveMap(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const clean: Record<string, string> = {}
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!k || k.startsWith('ide_') || typeof v !== 'string') continue
    clean[k] = v
  }
  return clean
}

function readLiveNonIdeLocalStorage(): Record<string, string> {
  const out: Record<string, string> = {}
  try {
    for (let i = 0; i < window.localStorage.length; i += 1) {
      const k = window.localStorage.key(i)
      if (!k || k.startsWith('ide_')) continue
      const v = window.localStorage.getItem(k)
      if (typeof v === 'string') out[k] = v
    }
  } catch {
    /* ignore */
  }
  return out
}

async function hydrateSaveBeforeMount(): Promise<void> {
  if (hydratedOnce) return
  hydratedOnce = true
  if (!storageApi) return
  try {
    const saved = await storageApi.get(SAVE_STORAGE_KEY)
    const clean = sanitizeSaveMap(saved)
    latestSaveData = { ...clean }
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
}

function scheduleSavePersist(data: Record<string, string>): void {
  latestSaveData = { ...data }
  pendingSaveData = { ...data }
  saveDirty = true
  if (saveTimer !== null) window.clearTimeout(saveTimer)
  saveTimer = window.setTimeout(() => {
    saveTimer = null
    flushPendingSave()
  }, SAVE_DEBOUNCE_MS)
}

function flushPendingSave(): void {
  if (saveTimer !== null) {
    window.clearTimeout(saveTimer)
    saveTimer = null
  }
  if (!saveDirty || !pendingSaveData || !storageApi) return
  const payload = { ...pendingSaveData }
  saveDirty = false
  pendingSaveData = null
  void storageApi.set(SAVE_STORAGE_KEY, payload).catch(() => {
    /* ignore transient storage errors */
  })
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

function teardownIframe(): void {
  flushPendingSave()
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
  iframeReady.value = false
  loadedVersion = null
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

async function applyStatus(next: PackStatus | null, syncInput = false): Promise<void> {
  if (disposed) return
  status.value = next
  emit('status-change', next)

  if (syncInput && next) {
    customSourceInput.value = next.sourceUrl || ''
  }

  if (next && isSafeEntryUrl(next.entryUrl) && (next.state === 'installed' || Boolean(next.installedVersion))) {
    if (!iframeReady.value) {
      await hydrateSaveBeforeMount()
      if (disposed) return
      const cur = status.value
      if (cur && isSafeEntryUrl(cur.entryUrl) && (cur.state === 'installed' || Boolean(cur.installedVersion))) {
        loadedVersion = cur.installedVersion || null
        iframeReady.value = true
      }
    } else if (next.state === 'installed' && next.installedVersion && next.installedVersion !== loadedVersion) {
      flushPendingSave()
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
  const reqId = ++statusReqSeq
  try {
    const next = await packsApi.status(PACK_ID)
    if (disposed || reqId !== statusReqSeq) return
    await applyStatus(next, syncInput)
  } catch (err) {
    if (disposed || reqId !== statusReqSeq) return
    localError.value = err instanceof Error ? err.message : String(err)
  } finally {
    if (!disposed) loadingInitial.value = false
  }
}

async function handleInstall(): Promise<void> {
  if (!packsApi || busyAction.value || isBusyState.value) return
  busyAction.value = 'install'
  localError.value = ''
  confirmRemove.value = false
  setNotice('正在启动下载与安装…', 'info')
  try {
    const next = await packsApi.install(PACK_ID)
    await applyStatus(next, false)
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
  busyAction.value = 'cancel'
  try {
    await packsApi.cancel(PACK_ID)
    setNotice('已请求取消任务', 'info')
    await refreshStatus(false)
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    localError.value = msg
    setNotice(`取消失败：${msg}`, 'warn')
  } finally {
    busyAction.value = null
  }
}

async function handleSaveSource(overrideUrl?: string | null): Promise<void> {
  if (!packsApi || busyAction.value) return
  const targetUrl = overrideUrl === undefined ? (customSourceInput.value.trim() || null) : overrideUrl
  busyAction.value = 'source'
  localError.value = ''
  try {
    const next = await packsApi.setSource(PACK_ID, targetUrl)
    await applyStatus(next, true)
    setNotice(targetUrl ? '已保存自定义资源源' : '已恢复跟随默认服务器源', 'ok')
  } catch (err) {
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
  busyAction.value = 'remove'
  localError.value = ''
  try {
    teardownIframe()
    await packsApi.remove(PACK_ID)
    setNotice('已删除离线包（本地存档已保留）', 'info')
    await refreshStatus(false)
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    localError.value = msg
    setNotice(`删除失败：${msg}`, 'err')
    await refreshStatus(false)
  } finally {
    busyAction.value = null
  }
}

async function handleExportSave(): Promise<void> {
  let data: Record<string, string> = {}
  if (iframeReady.value) {
    data = { ...latestSaveData, ...readLiveNonIdeLocalStorage() }
  } else {
    if (storageApi) {
      try {
        data = sanitizeSaveMap(await storageApi.get(SAVE_STORAGE_KEY))
      } catch {
        data = { ...latestSaveData }
      }
    } else {
      data = { ...latestSaveData }
    }
    if (Object.keys(data).length === 0) {
      data = readLiveNonIdeLocalStorage()
    }
  }
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = `pvz1-save-${new Date().toISOString().slice(0, 10)}.json`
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
  try {
    const text = await file.text()
    const parsed = JSON.parse(text) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      setNotice('导入失败：存档文件必须是 JSON 对象', 'err')
      return
    }
    const clean = sanitizeSaveMap(parsed)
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
    if (storageApi) {
      await storageApi.set(SAVE_STORAGE_KEY, clean)
    }
    if (iframeReady.value) {
      iframeKey.value += 1
    }
    setNotice(`已导入存档（${Object.keys(clean).length} 项，已跳过 ide_* 键）`, 'ok')
  } catch (err) {
    setNotice(`导入失败：${err instanceof Error ? err.message : 'JSON 解析异常'}`, 'err')
  }
}

function onWindowMessage(e: MessageEvent): void {
  if (disposed) return
  if (e.origin !== window.location.origin) return
  const win = iframeRef.value?.contentWindow
  if (!win || e.source !== win) return
  const msg = e.data as { type?: unknown; packId?: unknown; data?: unknown } | null
  if (!msg || typeof msg !== 'object') return
  if (msg.packId !== PACK_ID) return
  if (msg.type === 'opsdeck-pack-escape') {
    emit('toggle-stealth')
    return
  }
  if (msg.type !== 'opsdeck-pack-save') return
  if (!msg.data || typeof msg.data !== 'object' || Array.isArray(msg.data)) return
  const clean = sanitizeSaveMap(msg.data)
  scheduleSavePersist(clean)
}

function onIframeLoad(): void {
  syncIframeControls()
}

watch(
  () => [props.paused, props.stealth],
  () => syncIframeControls()
)

watch(
  () => props.muted,
  () => syncIframeControls()
)

onMounted(() => {
  window.addEventListener('message', onWindowMessage)
  void refreshStatus(true)
})

onBeforeUnmount(() => {
  disposed = true
  stopPolling()
  if (confirmRemoveTimer !== null) {
    window.clearTimeout(confirmRemoveTimer)
    confirmRemoveTimer = null
  }
  window.removeEventListener('message', onWindowMessage)
  teardownIframe()
})
</script>

<template>
  <div class="pvz-pack-root">
    <!-- 顶部紧凑工具条 -->
    <div class="pvz-pack-toolbar">
      <div class="pvz-toolbar-left">
        <span class="pvz-pack-badge" :class="`state-${status?.state || 'not_installed'}`">
          {{ stateLabel }}
        </span>
        <span v-if="status && status.installedBytes > 0" class="pvz-toolbar-meta">
          {{ formatBytes(status.installedBytes) }}
        </span>
        <span v-if="status?.availableVersion && status.availableVersion !== status.installedVersion" class="pvz-update-hint">
          可用更新 v{{ status.availableVersion }}
        </span>
      </div>
      <div class="pvz-toolbar-actions">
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
          type="button"
          class="ide-btn mini-btn"
          @click="emit('fallback-classic')"
        >
          先玩内置轻量版
        </button>
      </div>
    </div>

    <!-- 主内容区 -->
    <div class="pvz-pack-body">
      <!-- 已安装且就绪时保持 iframe 挂载（打开资源管理抽屉时保留底层状态） -->
      <iframe
        v-if="showIframe"
        :key="iframeKey"
        ref="iframeRef"
        class="pvz-pack-frame"
        :src="iframeSrc"
        allow="autoplay"
        title="植物大战僵尸离线版"
        @load="onIframeLoad"
      ></iframe>

      <!-- 安装 / 资源管理面板 -->
      <div v-if="showManagerPanel" class="pvz-pack-overlay" :class="{ 'is-drawer': canPlayInstalled }">
        <div class="pvz-pack-card">
          <div class="pvz-card-head">
            <div>
              <h3>植物大战僵尸 · 原版离线包</h3>
              <p class="pvz-card-sub">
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

          <div v-if="status?.state === 'downloading'" class="pvz-progress-box">
            <div class="pvz-progress-meta">
              <span>正在下载离线包…</span>
              <span>
                {{ formatBytes(status.downloadedBytes) }}
                <template v-if="status.totalBytes > 0"> / {{ formatBytes(status.totalBytes) }} ({{ downloadPercent }}%)</template>
              </span>
            </div>
            <div class="pvz-progress-track">
              <div class="pvz-progress-fill" :style="{ width: `${downloadPercent}%` }"></div>
            </div>
          </div>

          <div v-else-if="status?.state === 'verifying'" class="pvz-progress-box">
            <div class="pvz-progress-meta">
              <span>正在校验离线包完整性…</span>
              <span>请稍候</span>
            </div>
            <div class="pvz-progress-track">
              <div class="pvz-progress-fill is-indeterminate"></div>
            </div>
          </div>

          <div v-else-if="status?.state === 'extracting'" class="pvz-progress-box">
            <div class="pvz-progress-meta">
              <span>正在解压离线资源…</span>
              <span>
                {{ status.extractedFiles }}
                <template v-if="status.totalFiles > 0"> / {{ status.totalFiles }} 个文件 ({{ extractPercent }}%)</template>
                <template v-else> 个文件</template>
              </span>
            </div>
            <div class="pvz-progress-track">
              <div class="pvz-progress-fill" :style="{ width: `${status.totalFiles > 0 ? extractPercent : 60}%` }"></div>
            </div>
          </div>

          <div v-if="effectiveError" class="pvz-notice is-err">
            {{ effectiveError }}
          </div>
          <div v-else-if="noticeText" class="pvz-notice" :class="`is-${noticeTone}`">
            {{ noticeText }}
          </div>

          <div class="pvz-meta-grid">
            <div class="pvz-meta-item">
              <span>当前状态</span>
              <strong>{{ stateLabel }}</strong>
            </div>
            <div class="pvz-meta-item">
              <span>已占空间</span>
              <strong>{{ status && status.installedBytes > 0 ? formatBytes(status.installedBytes) : '—' }}</strong>
            </div>
            <div class="pvz-meta-item">
              <span>远端版本</span>
              <strong>{{ status?.availableVersion ? `v${status.availableVersion}` : '自动检测' }}</strong>
            </div>
          </div>

          <div class="pvz-source-box">
            <label class="pvz-source-label">自定义离线包源地址</label>
            <div class="pvz-source-row">
              <input
                v-model="customSourceInput"
                type="text"
                class="ide-input pvz-source-input"
                placeholder="http://服务器地址/plugin-packs/pvz1"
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

          <div class="pvz-actions-row">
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
              class="pvz-hidden-input"
              @change="handleImportFileChange"
            />

            <button
              type="button"
              class="ide-btn"
              @click="emit('fallback-classic')"
            >
              先玩内置轻量版
            </button>
          </div>

          <details class="pvz-selfhost-hint">
            <summary>自建离线包说明</summary>
            <p>
              插件仓库不含受版权保护的游戏资源。自托管用户可运行开源脚本
              <code>scripts/build-pvz-pack.mjs</code> 生成离线包目录并部署至自己的服务器或飞牛
              <code>/plugin-packs/pvz1</code>，再在上方填入地址即可。
            </p>
          </details>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.pvz-pack-root {
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100%;
  min-height: 0;
  background: var(--bg-editor);
  color: var(--text-main);
}

.pvz-pack-toolbar {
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

.pvz-toolbar-left,
.pvz-toolbar-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.pvz-pack-badge {
  padding: 1px 7px;
  border-radius: 3px;
  font-size: 11px;
  font-weight: 600;
  background: rgba(148, 163, 184, 0.16);
  color: var(--text-main);
  white-space: nowrap;
}

.pvz-pack-badge.state-installed {
  background: rgba(34, 197, 94, 0.16);
  color: #4ade80;
}

.pvz-pack-badge.state-downloading,
.pvz-pack-badge.state-verifying,
.pvz-pack-badge.state-extracting {
  background: rgba(59, 130, 246, 0.18);
  color: #60a5fa;
}

.pvz-pack-badge.state-error {
  background: rgba(239, 68, 68, 0.18);
  color: #f87171;
}

.pvz-toolbar-meta {
  color: var(--text-muted);
  white-space: nowrap;
}

.pvz-update-hint {
  color: #facc15;
  white-space: nowrap;
}

.pvz-pack-body {
  position: relative;
  flex: 1;
  min-height: 0;
  overflow: hidden;
  display: flex;
  flex-direction: column;
}

.pvz-pack-frame {
  width: 100%;
  height: 100%;
  border: 0;
  display: block;
  background: #000;
}

.pvz-pack-overlay {
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 20px;
  width: 100%;
  height: 100%;
  overflow: auto;
  background: var(--bg-editor);
}

.pvz-pack-overlay.is-drawer {
  position: absolute;
  inset: 0;
  z-index: 20;
  background: rgba(15, 17, 21, 0.72);
  backdrop-filter: blur(4px);
}

.pvz-pack-card {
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

.pvz-card-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}

.pvz-card-head h3 {
  font-size: 15px;
  font-weight: 600;
  color: var(--text-main);
  margin-bottom: 4px;
}

.pvz-card-sub {
  font-size: 12px;
  color: var(--text-muted);
  word-break: break-all;
  line-height: 1.45;
}

.pvz-progress-box {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.pvz-progress-meta {
  display: flex;
  justify-content: space-between;
  font-size: 12px;
  color: var(--text-main);
}

.pvz-progress-track {
  width: 100%;
  height: 7px;
  border-radius: 999px;
  background: rgba(148, 163, 184, 0.2);
  overflow: hidden;
}

.pvz-progress-fill {
  height: 100%;
  background: #0e639c;
  transition: width 0.2s ease;
}

.pvz-progress-fill.is-indeterminate {
  width: 45%;
  animation: pvz-indet 1.2s ease-in-out infinite;
}

@keyframes pvz-indet {
  0% { transform: translateX(-100%); }
  100% { transform: translateX(260%); }
}

.pvz-notice {
  padding: 7px 10px;
  border-radius: 4px;
  font-size: 12px;
  line-height: 1.45;
  border: 1px solid var(--border);
  background: rgba(148, 163, 184, 0.1);
  color: var(--text-main);
  word-break: break-word;
}

.pvz-notice.is-ok {
  border-color: rgba(34, 197, 94, 0.4);
  background: rgba(34, 197, 94, 0.12);
  color: #86efac;
}

.pvz-notice.is-warn {
  border-color: rgba(245, 158, 11, 0.4);
  background: rgba(245, 158, 11, 0.12);
  color: #fcd34d;
}

.pvz-notice.is-err {
  border-color: rgba(239, 68, 68, 0.45);
  background: rgba(239, 68, 68, 0.14);
  color: #fca5a5;
}

.pvz-meta-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px;
}

.pvz-meta-item {
  padding: 8px 10px;
  border-radius: 4px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-panel);
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.pvz-meta-item span {
  font-size: 11px;
  color: var(--text-muted);
}

.pvz-meta-item strong {
  font-size: 12px;
  color: var(--text-main);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.pvz-source-box {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.pvz-source-label {
  font-size: 12px;
  color: var(--text-muted);
}

.pvz-source-row {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.pvz-source-input {
  flex: 1;
  min-width: 220px;
}

.pvz-actions-row {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: center;
}

.pvz-hidden-input {
  display: none;
}

.pvz-selfhost-hint {
  font-size: 12px;
  color: var(--text-muted);
  border-top: 1px solid var(--border-subtle);
  padding-top: 8px;
}

.pvz-selfhost-hint summary {
  cursor: pointer;
  color: var(--text-main);
}

.pvz-selfhost-hint p {
  margin-top: 6px;
  line-height: 1.5;
}

.pvz-selfhost-hint code {
  padding: 1px 4px;
  border-radius: 3px;
  background: rgba(148, 163, 184, 0.16);
  color: var(--text-main);
}

/* 浅色主题（Figma / 即时设计）适配 */
:global(body[data-theme="design"]) .pvz-pack-overlay.is-drawer,
:global(body[data-theme="jsdesign"]) .pvz-pack-overlay.is-drawer {
  background: rgba(15, 23, 42, 0.36);
}

:global(body[data-theme="design"]) .pvz-pack-badge.state-installed,
:global(body[data-theme="jsdesign"]) .pvz-pack-badge.state-installed {
  color: #15803d;
}

:global(body[data-theme="design"]) .pvz-pack-badge.state-downloading,
:global(body[data-theme="design"]) .pvz-pack-badge.state-verifying,
:global(body[data-theme="design"]) .pvz-pack-badge.state-extracting,
:global(body[data-theme="jsdesign"]) .pvz-pack-badge.state-downloading,
:global(body[data-theme="jsdesign"]) .pvz-pack-badge.state-verifying,
:global(body[data-theme="jsdesign"]) .pvz-pack-badge.state-extracting {
  color: #1d4ed8;
}

:global(body[data-theme="design"]) .pvz-pack-badge.state-error,
:global(body[data-theme="jsdesign"]) .pvz-pack-badge.state-error {
  color: #b91c1c;
}

:global(body[data-theme="design"]) .pvz-notice.is-ok,
:global(body[data-theme="jsdesign"]) .pvz-notice.is-ok {
  color: #166534;
}

:global(body[data-theme="design"]) .pvz-notice.is-warn,
:global(body[data-theme="jsdesign"]) .pvz-notice.is-warn {
  color: #92400e;
}

:global(body[data-theme="design"]) .pvz-notice.is-err,
:global(body[data-theme="jsdesign"]) .pvz-notice.is-err {
  color: #991b1b;
}

:global(body[data-theme="design"]) .pvz-update-hint,
:global(body[data-theme="jsdesign"]) .pvz-update-hint {
  color: #a16207;
}
</style>
