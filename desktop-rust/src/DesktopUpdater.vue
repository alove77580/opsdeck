<script setup lang="ts">
// 作者：Lethe；创建日期：2026-12-18。
// 云舵 Rust 桌面端独立更新窗口：关闭主窗口后专注于实时下载进度、速率展示与一键重启安装。
import { computed, onMounted, onUnmounted, ref } from 'vue'
import Icon from './Icon.vue'
import { desktopConfirm } from './desktopDialogs'
import { desktopAction, desktopRequest } from './desktopClient'

interface UpdateProgress {
  phase: 'idle' | 'checking' | 'downloading' | 'verifying' | 'ready' | 'installing' | 'error'
  channel: string
  currentVersion: string
  targetVersion: string
  downloadedBytes: number
  totalBytes: number
  speedBps: number
  etaSeconds: number | null
  percent: number
  sourceIndex: number
  sourceCount: number
  installMode: string
  message: string
  error: string
}

const progress = ref<UpdateProgress>({
  phase: 'checking',
  channel: 'stable',
  currentVersion: '',
  targetVersion: '',
  downloadedBytes: 0,
  totalBytes: 0,
  speedBps: 0,
  etaSeconds: null,
  percent: 0,
  sourceIndex: 0,
  sourceCount: 0,
  installMode: 'auto',
  message: '正在连接更新服务…',
  error: '',
})

const actionBusy = ref(false)
const localError = ref('')
let pollTimer: ReturnType<typeof setInterval> | undefined

const isActiveTransfer = computed(() =>
  progress.value.phase === 'checking' ||
  progress.value.phase === 'downloading' ||
  progress.value.phase === 'verifying'
)
const isReady = computed(() => progress.value.phase === 'ready')
const isInstalling = computed(() => progress.value.phase === 'installing')
const isError = computed(() => progress.value.phase === 'error' || Boolean(localError.value))
const isManual = computed(() => progress.value.installMode === 'manual')

const displayPercent = computed(() => {
  if (isReady.value || isInstalling.value || progress.value.phase === 'verifying') return 100
  return Math.max(0, Math.min(100, Math.round(progress.value.percent || 0)))
})

const statusHeading = computed(() => {
  if (localError.value || progress.value.phase === 'error') return '更新下载失败'
  switch (progress.value.phase) {
    case 'checking': return '正在准备更新'
    case 'downloading': return '正在下载新版本'
    case 'verifying': return '正在校验安装包'
    case 'ready': return '新版本已准备就绪'
    case 'installing': return '正在重启并安装'
    default: return '软件更新'
  }
})

const statusSubtitle = computed(() => {
  if (localError.value) return localError.value
  if (progress.value.phase === 'error') return progress.value.error || progress.value.message || '安装包下载失败，请检查网络后重试'
  return progress.value.message || '正在处理更新任务…'
})

const channelLabel = computed(() => (progress.value.channel === 'beta' ? '抢先版' : '稳定版'))

function formatBytes(bytes: number) {
  if (!bytes || bytes <= 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB']
  let val = bytes
  let idx = 0
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024
    idx++
  }
  return `${val >= 100 || idx === 0 ? val.toFixed(0) : val.toFixed(1)} ${units[idx]}`
}

function formatSpeed(bps: number) {
  if (!bps || bps <= 0) return '计算中…'
  return `${formatBytes(bps)}/s`
}

function formatEta(seconds: number | null) {
  if (seconds == null || !Number.isFinite(seconds) || seconds < 0) return '计算中…'
  if (seconds === 0) return '即将完成'
  if (seconds < 60) return `约 ${seconds} 秒`
  const min = Math.floor(seconds / 60)
  const sec = seconds % 60
  return sec > 0 ? `约 ${min} 分 ${sec} 秒` : `约 ${min} 分钟`
}

const speedText = computed(() => {
  if (progress.value.phase === 'downloading') return formatSpeed(progress.value.speedBps)
  if (progress.value.phase === 'verifying') return 'SHA-512 校验中'
  if (isReady.value) return '校验通过'
  if (isInstalling.value) return '安装中…'
  if (isError.value) return '已中断'
  return '连接中…'
})

const sizeText = computed(() => {
  const total = progress.value.totalBytes
  const done = progress.value.downloadedBytes
  if (total > 0) {
    return `${formatBytes(Math.min(done, total))} / ${formatBytes(total)}`
  }
  if (done > 0) return formatBytes(done)
  return '获取大小中…'
})

const etaText = computed(() => {
  if (progress.value.phase === 'downloading') return formatEta(progress.value.etaSeconds)
  if (progress.value.phase === 'verifying') return '即将完成'
  if (isReady.value) return '点击立即重启'
  if (isInstalling.value) return '自动重启新版'
  if (isError.value) return '可重试下载'
  return '请稍候…'
})

function applyProgress(next: Partial<UpdateProgress> | null | undefined) {
  if (!next || typeof next !== 'object') return
  progress.value = { ...progress.value, ...next }
  if (progress.value.phase !== 'error') {
    localError.value = ''
  }
}

async function fetchSnapshot() {
  try {
    const snap = await desktopAction<UpdateProgress>('update-progress')
    applyProgress(snap)
  } catch {
    // 浏览器预览模式支持通过 URL 参数检查各阶段视觉效果
    const params = new URLSearchParams(location.search)
    const preview = params.get('previewPhase') as UpdateProgress['phase'] | null
    if (preview) {
      const total = 16_043_212
      const mocks: Record<string, Partial<UpdateProgress>> = {
        checking: {
          phase: 'checking',
          currentVersion: '0.2.30',
          targetVersion: '0.2.31',
          totalBytes: total,
          percent: 0,
          message: '正在连接高速更新线路并校验版本签名…',
        },
        downloading: {
          phase: 'downloading',
          currentVersion: '0.2.30',
          targetVersion: '0.2.31',
          downloadedBytes: 10_909_384,
          totalBytes: total,
          speedBps: 5_033_164,
          etaSeconds: 2,
          percent: 68,
          sourceIndex: 1,
          sourceCount: 3,
          message: '正在下载新版本安装包…',
        },
        verifying: {
          phase: 'verifying',
          currentVersion: '0.2.30',
          targetVersion: '0.2.31',
          downloadedBytes: total,
          totalBytes: total,
          percent: 100,
          message: '下载完成，正在校验文件完整性与 SHA-512 摘要…',
        },
        ready: {
          phase: 'ready',
          currentVersion: '0.2.30',
          targetVersion: '0.2.31',
          downloadedBytes: total,
          totalBytes: total,
          percent: 100,
          etaSeconds: 0,
          message: '新版 v0.2.31 已下载并校验完成，点击“立即重启更新”即可安装',
        },
        error: {
          phase: 'error',
          currentVersion: '0.2.30',
          targetVersion: '0.2.31',
          downloadedBytes: 4_200_000,
          totalBytes: total,
          percent: 26,
          error: '安装包下载中断，请检查网络连接后重试',
          message: '安装包下载中断，请检查网络连接后重试',
        },
      }
      applyProgress(mocks[preview] || mocks.downloading)
    }
  }
}

function onProgressEvent(event: Event) {
  const detail = (event as CustomEvent<UpdateProgress>).detail
  applyProgress(detail)
}

async function dragWindow(event: PointerEvent) {
  if (event.button !== 0) return
  try {
    await desktopRequest('window/updater/drag', {})
  } catch { /* 预览模式下静默忽略 */ }
}

async function minimizeWindow() {
  try {
    await desktopRequest('window/updater/minimize', {})
  } catch { /* 静默忽略 */ }
}

async function installNow() {
  if (actionBusy.value || !isReady.value) return
  actionBusy.value = true
  localError.value = ''
  try {
    const res = await desktopAction<any>('update-install', { channel: progress.value.channel })
    if (res?.manual) {
      applyProgress({ phase: 'ready', message: res.message || '安装包已打开，请退出后手动替换应用' })
      actionBusy.value = false
    }
  } catch (err) {
    localError.value = (err as Error).message || '启动安装程序失败，请重试'
    actionBusy.value = false
  }
}

async function retryDownload() {
  if (actionBusy.value) return
  actionBusy.value = true
  localError.value = ''
  try {
    const res = await desktopAction<{ progress?: UpdateProgress }>('update-retry', {
      channel: progress.value.channel,
      version: progress.value.targetVersion || undefined,
      size: progress.value.totalBytes || undefined,
    })
    if (res?.progress) applyProgress(res.progress)
  } catch (err) {
    localError.value = (err as Error).message || '重试下载失败'
  } finally {
    actionBusy.value = false
  }
}

async function cancelAndHandle(mode: 'return' | 'exit') {
  if (isInstalling.value || actionBusy.value) return
  if (isActiveTransfer.value) {
    const ok = await desktopConfirm(
      mode === 'exit'
        ? '正在下载新版本安装包，确定取消更新并退出云舵吗？'
        : '正在下载新版本安装包，确定取消更新并返回主界面吗？'
    )
    if (!ok) return
  }
  actionBusy.value = true
  try {
    await desktopAction('update-cancel', { mode })
  } catch (err) {
    localError.value = (err as Error).message || '操作未完成'
    actionBusy.value = false
  }
}

function onCloseRequested() {
  void cancelAndHandle('return')
}

onMounted(() => {
  window.addEventListener('yunduo:update-progress', onProgressEvent)
  window.addEventListener('opsdeck:updater-close-request', onCloseRequested)
  // 预览模式下读取本地主题，宿主模式下已由 initialization_script 注入
  if (!document.documentElement.dataset.rustTheme) {
    try {
      const saved = JSON.parse(localStorage.getItem('opsdeck-rust-appearance') || '{}')
      document.documentElement.dataset.rustTheme = saved.theme === 'light' ? 'light' : 'dark'
      document.documentElement.dataset.rustGlass = saved.glass === 'reduced' ? 'reduced' : 'full'
    } catch {
      document.documentElement.dataset.rustTheme = 'dark'
    }
  }
  void fetchSnapshot()
  // 低频兜底轮询，防止极端情况下丢事件或初始短暂处于 idle
  pollTimer = setInterval(() => {
    if (!isReady.value && !isError.value && !isInstalling.value) void fetchSnapshot()
  }, 1500)
})

onUnmounted(() => {
  window.removeEventListener('yunduo:update-progress', onProgressEvent)
  window.removeEventListener('opsdeck:updater-close-request', onCloseRequested)
  clearInterval(pollTimer)
})
</script>

<template>
  <div class="updater-shell">
    <div class="updater-bg-glow" aria-hidden="true"></div>

    <header class="updater-titlebar" @pointerdown="dragWindow">
      <div class="updater-brand">
        <span class="updater-logo"><Icon name="compass" :size="16" /></span>
        <strong>云舵更新</strong>
        <span class="updater-channel-tag">{{ channelLabel }}</span>
      </div>
      <div class="updater-win-controls" @pointerdown.stop>
        <button
          type="button"
          class="updater-win-btn"
          title="最小化"
          aria-label="最小化"
          @click="minimizeWindow"
        >−</button>
        <button
          type="button"
          class="updater-win-btn close"
          title="关闭更新窗口"
          aria-label="关闭更新窗口"
          :disabled="isInstalling"
          @click="cancelAndHandle('return')"
        >×</button>
      </div>
    </header>

    <main class="updater-body">
      <div class="updater-head">
        <div class="updater-head-left">
          <div class="updater-status-row">
            <span
              class="updater-status-dot"
              :class="{
                active: isActiveTransfer || isInstalling,
                ready: isReady,
                error: isError,
              }"
            ></span>
            <h1>{{ statusHeading }}</h1>
          </div>
          <div v-if="progress.targetVersion || progress.currentVersion" class="updater-version-line">
            <span v-if="progress.currentVersion">v{{ progress.currentVersion }}</span>
            <span v-if="progress.currentVersion && progress.targetVersion" class="updater-arrow">→</span>
            <strong v-if="progress.targetVersion">v{{ progress.targetVersion }}</strong>
          </div>
        </div>
        <div class="updater-percent" :class="{ ready: isReady, error: isError }">
          {{ displayPercent }}<span>%</span>
        </div>
      </div>

      <div class="updater-progress-track" role="progressbar" :aria-valuenow="displayPercent" aria-valuemin="0" aria-valuemax="100">
        <div
          class="updater-progress-fill"
          :class="{
            indeterminate: progress.phase === 'checking' || progress.phase === 'verifying' || isInstalling,
            ready: isReady,
            error: isError,
          }"
          :style="{ width: `${Math.max(progress.phase === 'checking' ? 28 : displayPercent, isActiveTransfer ? 4 : 0)}%` }"
        ></div>
      </div>

      <div class="updater-metrics">
        <div class="updater-metric">
          <span class="updater-metric-label">下载速度</span>
          <strong class="updater-metric-value speed">{{ speedText }}</strong>
        </div>
        <div class="updater-metric">
          <span class="updater-metric-label">下载进度</span>
          <strong class="updater-metric-value">{{ sizeText }}</strong>
        </div>
        <div class="updater-metric">
          <span class="updater-metric-label">预计剩余</span>
          <strong class="updater-metric-value">{{ etaText }}</strong>
        </div>
      </div>

      <p class="updater-message" :class="{ error: isError }" role="status">
        {{ statusSubtitle }}
      </p>
    </main>

    <footer class="updater-footer">
      <template v-if="isReady">
        <button
          type="button"
          class="updater-btn secondary"
          :disabled="actionBusy"
          @click="cancelAndHandle('return')"
        >稍后更新</button>
        <button
          type="button"
          class="updater-btn primary ready-btn"
          :disabled="actionBusy"
          @click="installNow"
        >
          <Icon name="refresh" :size="15" />
          <span>{{ isManual ? '打开安装包' : '立即重启更新' }}</span>
        </button>
      </template>

      <template v-else-if="isInstalling">
        <span class="updater-footer-hint">请勿强制断电，安装完成后将自动重启云舵…</span>
      </template>

      <template v-else-if="isError">
        <button
          type="button"
          class="updater-btn ghost"
          :disabled="actionBusy"
          @click="cancelAndHandle('exit')"
        >退出</button>
        <button
          type="button"
          class="updater-btn secondary"
          :disabled="actionBusy"
          @click="cancelAndHandle('return')"
        >返回主界面</button>
        <button
          type="button"
          class="updater-btn primary"
          :disabled="actionBusy"
          @click="retryDownload"
        >重试下载</button>
      </template>

      <template v-else>
        <span class="updater-footer-hint">主窗口已关闭，下载完成后点击重启即可升级</span>
        <button
          type="button"
          class="updater-btn ghost"
          :disabled="actionBusy"
          @click="cancelAndHandle('return')"
        >取消</button>
      </template>
    </footer>
  </div>
</template>

<style scoped>
.updater-shell {
  position: relative;
  display: flex;
  flex-direction: column;
  width: 100vw;
  height: 100vh;
  overflow: hidden;
  user-select: none;
  color: #f1f5f9;
  background:
    radial-gradient(120% 90% at 12% 0%, rgba(56, 189, 248, 0.2), transparent 58%),
    radial-gradient(100% 90% at 92% 100%, rgba(99, 102, 241, 0.22), transparent 60%),
    linear-gradient(160deg, #0d1424 0%, #111b2e 52%, #0b1220 100%);
  border: 1px solid rgba(148, 163, 184, 0.2);
  box-sizing: border-box;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
}

.updater-bg-glow {
  position: absolute;
  inset: -40% -20% auto auto;
  width: 260px;
  height: 260px;
  border-radius: 50%;
  background: radial-gradient(circle, rgba(56, 189, 248, 0.22), transparent 70%);
  pointer-events: none;
  filter: blur(22px);
}

.updater-titlebar {
  position: relative;
  z-index: 2;
  display: flex;
  align-items: center;
  justify-content: space-between;
  height: 40px;
  padding: 0 10px 0 16px;
  border-bottom: 1px solid rgba(148, 163, 184, 0.14);
  background: rgba(15, 23, 42, 0.45);
  backdrop-filter: blur(12px);
}

.updater-brand {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 13px;
  font-weight: 600;
  letter-spacing: 0.2px;
}

.updater-logo {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  border-radius: 7px;
  background: var(--btn-primary-bg, #eceef2);
  color: var(--btn-primary-text, #14161a);
  border: 1px solid var(--btn-primary-border, rgba(255, 255, 255, 0.12));
}

.updater-channel-tag {
  font-size: 11px;
  font-weight: 500;
  padding: 2px 7px;
  border-radius: 999px;
  background: rgba(148, 163, 184, 0.16);
  color: #cbd5e1;
}

.updater-win-controls {
  display: flex;
  align-items: center;
  gap: 4px;
}

.updater-win-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 26px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: #cbd5e1;
  font-size: 15px;
  cursor: pointer;
  transition: background-color 0.15s ease, color 0.15s ease;
}

.updater-win-btn:hover:not(:disabled) {
  background: rgba(148, 163, 184, 0.18);
  color: #fff;
}

.updater-win-btn.close:hover:not(:disabled) {
  background: rgba(239, 68, 68, 0.82);
  color: #fff;
}

.updater-win-btn:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

.updater-body {
  position: relative;
  z-index: 2;
  flex: 1;
  display: flex;
  flex-direction: column;
  justify-content: center;
  padding: 18px 22px 12px;
  gap: 14px;
}

.updater-head {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 12px;
}

.updater-head-left {
  display: flex;
  flex-direction: column;
  gap: 5px;
  min-width: 0;
}

.updater-status-row {
  display: flex;
  align-items: center;
  gap: 8px;
}

.updater-status-row h1 {
  margin: 0;
  font-size: 18px;
  font-weight: 650;
  line-height: 1.25;
  color: #f8fafc;
}

.updater-status-dot {
  width: 9px;
  height: 9px;
  border-radius: 50%;
  background: #38bdf8;
  flex-shrink: 0;
}

.updater-status-dot.active {
  box-shadow: 0 0 0 0 rgba(56, 189, 248, 0.65);
  animation: updater-pulse 1.5s infinite;
}

.updater-status-dot.ready {
  background: #34d399;
  box-shadow: 0 0 10px rgba(52, 211, 153, 0.6);
}

.updater-status-dot.error {
  background: #f87171;
  box-shadow: 0 0 10px rgba(248, 113, 113, 0.5);
}

.updater-version-line {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: #94a3b8;
  font-variant-numeric: tabular-nums;
}

.updater-version-line strong {
  color: #7dd3fc;
  font-weight: 600;
}

.updater-arrow {
  opacity: 0.6;
}

.updater-percent {
  font-size: 28px;
  font-weight: 700;
  line-height: 1;
  font-variant-numeric: tabular-nums;
  color: #e2e8f0;
  letter-spacing: -0.5px;
}

.updater-percent span {
  font-size: 14px;
  font-weight: 600;
  margin-left: 2px;
  opacity: 0.72;
}

.updater-percent.ready {
  color: #34d399;
}

.updater-percent.error {
  color: #f87171;
}

.updater-progress-track {
  position: relative;
  height: 10px;
  width: 100%;
  border-radius: 999px;
  background: rgba(148, 163, 184, 0.16);
  overflow: hidden;
  box-shadow: inset 0 1px 2px rgba(2, 6, 23, 0.45);
}

.updater-progress-fill {
  height: 100%;
  border-radius: 999px;
  background: linear-gradient(90deg, #38bdf8 0%, #6366f1 100%);
  box-shadow: 0 0 12px rgba(56, 189, 248, 0.45);
  transition: width 0.2s ease-out;
}

.updater-progress-fill.indeterminate {
  background: linear-gradient(90deg, rgba(56, 189, 248, 0.55) 0%, #38bdf8 50%, #818cf8 100%);
  background-size: 200% 100%;
  animation: updater-shimmer 1.3s linear infinite;
}

.updater-progress-fill.ready {
  background: linear-gradient(90deg, #10b981 0%, #34d399 100%);
  box-shadow: 0 0 14px rgba(52, 211, 153, 0.45);
}

.updater-progress-fill.error {
  background: linear-gradient(90deg, #ef4444 0%, #f87171 100%);
  box-shadow: none;
}

.updater-metrics {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px;
}

.updater-metric {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 9px 11px;
  border-radius: 10px;
  background: rgba(30, 41, 59, 0.62);
  border: 1px solid rgba(148, 163, 184, 0.14);
}

.updater-metric-label {
  font-size: 11px;
  color: #94a3b8;
}

.updater-metric-value {
  font-size: 13px;
  font-weight: 600;
  color: #f1f5f9;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.updater-metric-value.speed {
  color: #38bdf8;
}

.updater-message {
  margin: 0;
  font-size: 12px;
  line-height: 1.45;
  color: #94a3b8;
  min-height: 18px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.updater-message.error {
  color: #fca5a5;
  white-space: normal;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
}

.updater-footer {
  position: relative;
  z-index: 2;
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  padding: 12px 22px 16px;
  border-top: 1px solid rgba(148, 163, 184, 0.12);
  background: rgba(15, 23, 42, 0.35);
}

.updater-footer-hint {
  margin-right: auto;
  font-size: 12px;
  color: #94a3b8;
}

.updater-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  height: 34px;
  padding: 0 15px;
  border-radius: 9px;
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
  border: 1px solid transparent;
  transition: transform 0.12s ease, opacity 0.15s ease, background-color 0.15s ease, box-shadow 0.15s ease;
}

.updater-btn:active:not(:disabled) {
  transform: scale(0.98);
}

.updater-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.updater-btn.primary {
  background: var(--btn-primary-bg, #eceef2);
  color: var(--btn-primary-text, #14161a);
  border-color: var(--btn-primary-border, rgba(255, 255, 255, 0.12));
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.16);
}

.updater-btn.primary:hover:not(:disabled) {
  background: var(--btn-primary-hover, #ffffff);
  box-shadow: 0 2px 6px rgba(0, 0, 0, 0.2);
}

.updater-btn.primary.ready-btn {
  background: #10b981;
  border-color: rgba(255, 255, 255, 0.12);
  color: #ffffff;
  box-shadow: 0 1px 3px rgba(16, 185, 129, 0.25);
  padding: 0 18px;
}

.updater-btn.secondary {
  background: rgba(148, 163, 184, 0.14);
  border-color: rgba(148, 163, 184, 0.22);
  color: #e2e8f0;
}

.updater-btn.secondary:hover:not(:disabled) {
  background: rgba(148, 163, 184, 0.22);
}

.updater-btn.ghost {
  background: transparent;
  color: #94a3b8;
}

.updater-btn.ghost:hover:not(:disabled) {
  background: rgba(148, 163, 184, 0.14);
  color: #f1f5f9;
}

@keyframes updater-pulse {
  0% { box-shadow: 0 0 0 0 rgba(56, 189, 248, 0.65); }
  70% { box-shadow: 0 0 0 7px rgba(56, 189, 248, 0); }
  100% { box-shadow: 0 0 0 0 rgba(56, 189, 248, 0); }
}

@keyframes updater-shimmer {
  0% { background-position: 100% 0; }
  100% { background-position: -100% 0; }
}

/* 浅色液态玻璃主题适配 */
:global(html[data-rust-theme="light"]) .updater-shell {
  color: #0f172a;
  background:
    radial-gradient(120% 90% at 10% 0%, rgba(56, 189, 248, 0.18), transparent 56%),
    radial-gradient(100% 90% at 92% 100%, rgba(99, 102, 241, 0.14), transparent 58%),
    linear-gradient(160deg, #f8fafc 0%, #f1f5f9 55%, #eef2ff 100%);
  border-color: rgba(15, 23, 42, 0.12);
}

:global(html[data-rust-theme="light"]) .updater-titlebar {
  background: rgba(255, 255, 255, 0.72);
  border-bottom-color: rgba(15, 23, 42, 0.08);
}

:global(html[data-rust-theme="light"]) .updater-channel-tag {
  background: rgba(15, 23, 42, 0.06);
  color: #475569;
}

:global(html[data-rust-theme="light"]) .updater-win-btn {
  color: #475569;
}

:global(html[data-rust-theme="light"]) .updater-win-btn:hover:not(:disabled) {
  background: rgba(15, 23, 42, 0.08);
  color: #0f172a;
}

:global(html[data-rust-theme="light"]) .updater-status-row h1,
:global(html[data-rust-theme="light"]) .updater-percent,
:global(html[data-rust-theme="light"]) .updater-metric-value {
  color: #0f172a;
}

:global(html[data-rust-theme="light"]) .updater-version-line strong,
:global(html[data-rust-theme="light"]) .updater-metric-value.speed {
  color: #0284c7;
}

:global(html[data-rust-theme="light"]) .updater-percent.ready {
  color: #059669;
}

:global(html[data-rust-theme="light"]) .updater-percent.error,
:global(html[data-rust-theme="light"]) .updater-message.error {
  color: #dc2626;
}

:global(html[data-rust-theme="light"]) .updater-progress-track {
  background: rgba(15, 23, 42, 0.09);
  box-shadow: none;
}

:global(html[data-rust-theme="light"]) .updater-metric {
  background: rgba(255, 255, 255, 0.8);
  border-color: rgba(15, 23, 42, 0.08);
}

:global(html[data-rust-theme="light"]) .updater-metric-label,
:global(html[data-rust-theme="light"]) .updater-message,
:global(html[data-rust-theme="light"]) .updater-footer-hint,
:global(html[data-rust-theme="light"]) .updater-version-line {
  color: #64748b;
}

:global(html[data-rust-theme="light"]) .updater-footer {
  background: rgba(255, 255, 255, 0.65);
  border-top-color: rgba(15, 23, 42, 0.08);
}

:global(html[data-rust-theme="light"]) .updater-btn.secondary {
  background: rgba(15, 23, 42, 0.06);
  border-color: rgba(15, 23, 42, 0.12);
  color: #1e293b;
}

:global(html[data-rust-theme="light"]) .updater-btn.secondary:hover:not(:disabled) {
  background: rgba(15, 23, 42, 0.1);
}

:global(html[data-rust-theme="light"]) .updater-btn.ghost {
  color: #64748b;
}

:global(html[data-rust-theme="light"]) .updater-btn.ghost:hover:not(:disabled) {
  background: rgba(15, 23, 42, 0.06);
  color: #0f172a;
}
</style>
