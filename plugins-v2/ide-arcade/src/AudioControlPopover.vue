<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import audioEventSpec from '../audio-event-spec.json'
import { gameAudio } from './audioManager'
import { AUDIO_PACK_PLACEHOLDER_URL, createAudioPackClient } from './audioPackClient'
import {
  AUDIO_PACK_ID,
  type AudioPrefs,
  type AudioStatusSummary,
  type VoiceGenderPref,
  type XqComboMode
} from './audioTypes'

const POLL_INTERVAL_MS = 600
const CONFIRM_TIMEOUT_MS = 4000

const props = defineProps<{
  muted: boolean
  stealth: boolean
  packsSupported: boolean
}>()

const emit = defineEmits<{
  'toggle-muted': []
  toast: [text: string, variant: 'ok' | 'warn' | 'info']
}>()

type ChannelKey = 'bgm' | 'voice' | 'chatVoice' | 'sfx'

interface ChannelRowDef {
  key: ChannelKey
  label: string
  enabledField: 'bgmEnabled' | 'voiceEnabled' | 'chatVoiceEnabled' | 'sfxEnabled'
  volumeField: 'bgmVolume' | 'voiceVolume' | 'chatVoiceVolume' | 'sfxVolume'
}

const CHANNEL_ROWS: readonly ChannelRowDef[] = [
  { key: 'bgm', label: '背景音乐', enabledField: 'bgmEnabled', volumeField: 'bgmVolume' },
  { key: 'voice', label: '游戏语音', enabledField: 'voiceEnabled', volumeField: 'voiceVolume' },
  { key: 'chatVoice', label: '快捷语录语音', enabledField: 'chatVoiceEnabled', volumeField: 'chatVoiceVolume' },
  { key: 'sfx', label: '操作音效', enabledField: 'sfxEnabled', volumeField: 'sfxVolume' }
]

const GENDER_OPTIONS: readonly { value: VoiceGenderPref; label: string }[] = [
  { value: 'auto', label: '自动' },
  { value: 'm', label: '男声' },
  { value: 'f', label: '女声' }
]

const XQ_COMBO_OPTIONS: readonly { value: XqComboMode; label: string }[] = [
  { value: 'chain', label: '连播吃→将' },
  { value: 'check_only', label: '仅报将军' }
]

const rootRef = ref<HTMLElement | null>(null)
const fileInputRef = ref<HTMLInputElement | null>(null)

const open = ref(false)
const packSectionOpen = ref(false)
const prefs = ref<AudioPrefs>(gameAudio.getPrefs())
const audioStatus = ref<AudioStatusSummary>(gameAudio.getStatus())

const packStatus = ref<PackStatus | null>(null)
const sourceDraft = ref('')
const sourceDirty = ref(false)
const packBusyAction = ref<null | 'save' | 'install' | 'cancel' | 'remove'>(null)
const importBusy = ref(false)
const clearBusy = ref(false)
const confirmRemovePack = ref(false)
const confirmClearOverrides = ref(false)
const localPackError = ref('')
const importSummary = ref('')

let packClient: ReturnType<typeof createAudioPackClient> | null = null
let audioUnsub: (() => void) | null = null
let pollTimer: number | null = null
let pollInFlight = false
let wasPackBusy = false
let confirmRemoveTimer: number | null = null
let confirmClearTimer: number | null = null
let revokeTimers: number[] = []
let disposed = false

function isPackStatus(val: unknown): val is PackStatus {
  return Boolean(val && typeof val === 'object' && 'state' in val && 'packId' in val)
}

function getPackClient() {
  if (!props.packsSupported) return null
  if (!packClient) {
    packClient = createAudioPackClient()
  }
  return packClient
}

const isPackBusyState = computed(() => {
  const s = packStatus.value?.state
  return s === 'downloading' || s === 'verifying' || s === 'extracting'
})

const packProgressPercent = computed(() => {
  const s = packStatus.value
  if (!s) return 0
  if (s.state === 'downloading' && s.totalBytes > 0) {
    return Math.min(100, Math.max(0, Math.round((s.downloadedBytes / s.totalBytes) * 100)))
  }
  if (s.state === 'extracting' && s.totalFiles > 0) {
    return Math.min(100, Math.max(0, Math.round((s.extractedFiles / s.totalFiles) * 100)))
  }
  return 0
})

const packProgressIndeterminate = computed(() => {
  const s = packStatus.value
  if (!s) return false
  if (s.state === 'verifying') return true
  if (s.state === 'downloading') return s.totalBytes <= 0
  if (s.state === 'extracting') return s.totalFiles <= 0
  return false
})

const packStateLabel = computed(() => {
  const s = packStatus.value
  if (!s) return '未检查'
  switch (s.state) {
    case 'installed':
      return s.installedVersion ? `已安装 v${s.installedVersion}` : '已安装'
    case 'downloading':
      return `下载中 ${packProgressPercent.value}%`
    case 'verifying':
      return '校验中…'
    case 'extracting':
      return `解压中 ${packProgressPercent.value}%`
    case 'error':
      return '操作失败'
    case 'not_installed':
    default:
      return '未安装'
  }
})

const sourceSummaryText = computed(() => {
  const st = audioStatus.value
  const parts: string[] = []
  if (st.packInstalled) {
    parts.push(`私有包 v${st.packVersion || '未知'}${st.packEventCount > 0 ? ` (${st.packEventCount})` : ''}`)
  } else {
    parts.push(`内置合规兜底${st.builtinEventCount > 0 ? ` (${st.builtinEventCount})` : ''}`)
  }
  if (st.customCount > 0) {
    parts.push(`本机覆盖 ${st.customCount} 条`)
  }
  return parts.join(' · ')
})

const canRemovePack = computed(() => {
  const s = packStatus.value
  if (!s) return audioStatus.value.packInstalled
  return Boolean(s.installedVersion || s.state === 'installed' || s.state === 'error')
})

function syncFromAudio(): void {
  if (disposed) return
  prefs.value = gameAudio.getPrefs()
  audioStatus.value = gameAudio.getStatus()
}

function stopPollTimer(): void {
  if (pollTimer !== null) {
    window.clearInterval(pollTimer)
    pollTimer = null
  }
}

function clearConfirmRemoveTimer(): void {
  if (confirmRemoveTimer !== null) {
    window.clearTimeout(confirmRemoveTimer)
    confirmRemoveTimer = null
  }
}

function clearConfirmClearTimer(): void {
  if (confirmClearTimer !== null) {
    window.clearTimeout(confirmClearTimer)
    confirmClearTimer = null
  }
}

function ensurePollTimer(): void {
  if (disposed || !props.packsSupported) return
  if (pollTimer !== null) return
  pollTimer = window.setInterval(() => {
    void pollPackStatus()
  }, POLL_INTERVAL_MS)
}

async function applyPackStatus(next: unknown): Promise<void> {
  if (disposed || !isPackStatus(next)) return
  const nextBusy = next.state === 'downloading' || next.state === 'verifying' || next.state === 'extracting'
  const finishedTransition = wasPackBusy && !nextBusy
  wasPackBusy = nextBusy
  packStatus.value = next

  if (!sourceDirty.value) {
    sourceDraft.value = next.sourceUrl || ''
  }

  if (nextBusy) {
    ensurePollTimer()
  } else {
    stopPollTimer()
  }

  if (finishedTransition) {
    if (next.state === 'installed') {
      await gameAudio.refreshSources()
      syncFromAudio()
      emit('toast', `音频包已就绪${next.installedVersion ? `（v${next.installedVersion}）` : ''}`, 'ok')
    } else if (next.state === 'error') {
      const msg = next.error || '音频包下载或校验失败'
      localPackError.value = msg
      emit('toast', msg, 'warn')
    } else if (next.state === 'not_installed') {
      await gameAudio.refreshSources()
      syncFromAudio()
    }
  }
}

async function pollPackStatus(): Promise<void> {
  if (disposed || pollInFlight) return
  const client = getPackClient()
  if (!client || !client.supported) {
    stopPollTimer()
    return
  }
  pollInFlight = true
  try {
    const next = await client.getStatus()
    await applyPackStatus(next)
  } catch (err) {
    if (!disposed) {
      localPackError.value = err instanceof Error ? err.message : '读取音频包状态失败'
    }
    stopPollTimer()
  } finally {
    pollInFlight = false
  }
}

async function refreshPackStatus(): Promise<void> {
  await pollPackStatus()
}

function toggleOpen(): void {
  gameAudio.unlock()
  open.value = !open.value
  if (open.value) {
    syncFromAudio()
    if (props.packsSupported) {
      void refreshPackStatus()
    }
  }
}

function closePopover(): void {
  open.value = false
}

function togglePackSection(): void {
  packSectionOpen.value = !packSectionOpen.value
  if (packSectionOpen.value && props.packsSupported) {
    void refreshPackStatus()
  }
}

function updateChannelEnabled(field: ChannelRowDef['enabledField'], enabled: boolean): void {
  gameAudio.unlock()
  const patch: Partial<AudioPrefs> = {}
  patch[field] = enabled
  prefs.value = gameAudio.updatePrefs(patch)
  syncFromAudio()
}

function updateChannelVolume(field: ChannelRowDef['volumeField'], ev: Event): void {
  gameAudio.unlock()
  const raw = Number((ev.target as HTMLInputElement).value)
  const vol = Math.min(1, Math.max(0, Number.isFinite(raw) ? raw / 100 : 0))
  const patch: Partial<AudioPrefs> = {}
  patch[field] = vol
  prefs.value = gameAudio.updatePrefs(patch)
}

function setGenderPref(gender: VoiceGenderPref): void {
  gameAudio.unlock()
  prefs.value = gameAudio.updatePrefs({ ddzVoiceGender: gender })
}

function toggleSelfChatVoice(): void {
  gameAudio.unlock()
  prefs.value = gameAudio.updatePrefs({ selfChatVoice: !prefs.value.selfChatVoice })
}

function setXqComboMode(mode: XqComboMode): void {
  gameAudio.unlock()
  prefs.value = gameAudio.updatePrefs({ xqComboMode: mode })
}

function onSourceInput(): void {
  sourceDirty.value = true
  localPackError.value = ''
}

async function handleSaveSource(): Promise<void> {
  const client = getPackClient()
  if (!client || !client.supported || packBusyAction.value) return
  packBusyAction.value = 'save'
  localPackError.value = ''
  try {
    const trimmed = sourceDraft.value.trim()
    const next = await client.setSource(trimmed || null)
    sourceDirty.value = false
    if (isPackStatus(next)) {
      await applyPackStatus(next)
    } else {
      await refreshPackStatus()
    }
    emit('toast', trimmed ? '已保存音频包自定义源' : '已清除自定义源（恢复默认）', 'ok')
  } catch (err) {
    const msg = err instanceof Error ? err.message : '保存音频源失败'
    localPackError.value = msg
    emit('toast', msg, 'warn')
  } finally {
    packBusyAction.value = null
  }
}

async function handleInstallPack(): Promise<void> {
  const client = getPackClient()
  if (!client || !client.supported || packBusyAction.value || isPackBusyState.value) return
  packBusyAction.value = 'install'
  localPackError.value = ''
  try {
    if (sourceDirty.value) {
      const trimmed = sourceDraft.value.trim()
      const saved = await client.setSource(trimmed || null)
      sourceDirty.value = false
      if (isPackStatus(saved)) {
        await applyPackStatus(saved)
      }
    }
    const next = await client.install()
    if (isPackStatus(next)) {
      await applyPackStatus(next)
      if (next.state === 'installed' && !wasPackBusy) {
        await gameAudio.refreshSources()
        syncFromAudio()
        emit('toast', `音频包已就绪${next.installedVersion ? `（v${next.installedVersion}）` : ''}`, 'ok')
      } else if (next.state === 'downloading' || next.state === 'verifying' || next.state === 'extracting') {
        ensurePollTimer()
      }
    } else {
      ensurePollTimer()
      await refreshPackStatus()
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : '安装音频包失败'
    localPackError.value = msg
    emit('toast', msg, 'warn')
  } finally {
    packBusyAction.value = null
  }
}

async function handleCancelPack(): Promise<void> {
  const client = getPackClient()
  if (!client || !client.supported || packBusyAction.value) return
  packBusyAction.value = 'cancel'
  localPackError.value = ''
  try {
    await client.cancel()
    wasPackBusy = false
    stopPollTimer()
    await refreshPackStatus()
    emit('toast', '已取消音频包下载', 'info')
  } catch (err) {
    const msg = err instanceof Error ? err.message : '取消失败'
    localPackError.value = msg
    emit('toast', msg, 'warn')
  } finally {
    packBusyAction.value = null
  }
}

async function handleRemovePack(): Promise<void> {
  const client = getPackClient()
  if (!client || !client.supported || packBusyAction.value || isPackBusyState.value) return
  if (!confirmRemovePack.value) {
    confirmRemovePack.value = true
    clearConfirmRemoveTimer()
    confirmRemoveTimer = window.setTimeout(() => {
      confirmRemovePack.value = false
      confirmRemoveTimer = null
    }, CONFIRM_TIMEOUT_MS)
    return
  }
  confirmRemovePack.value = false
  clearConfirmRemoveTimer()
  packBusyAction.value = 'remove'
  localPackError.value = ''
  try {
    await client.remove()
    wasPackBusy = false
    stopPollTimer()
    await refreshPackStatus()
    await gameAudio.refreshSources()
    syncFromAudio()
    emit('toast', '已删除私有音频包，回退至内置合规兜底', 'ok')
  } catch (err) {
    const msg = err instanceof Error ? err.message : '删除音频包失败'
    localPackError.value = msg
    emit('toast', msg, 'warn')
  } finally {
    packBusyAction.value = null
  }
}

function triggerLocalImport(): void {
  fileInputRef.value?.click()
}

async function onImportFilesChange(ev: Event): Promise<void> {
  const input = ev.target as HTMLInputElement
  const files = input.files
  if (!files || files.length === 0) return
  importBusy.value = true
  importSummary.value = ''
  try {
    const res = await gameAudio.importCustomFiles(files)
    syncFromAudio()
    const summaryParts = [`已导入 ${res.imported} 条`]
    if (res.skipped.length > 0) summaryParts.push(`跳过 ${res.skipped.length} 项`)
    if (res.errors.length > 0) summaryParts.push(`失败 ${res.errors.length} 项`)
    const msg = summaryParts.join('，')
    importSummary.value = msg
    emit('toast', msg, res.imported > 0 ? 'ok' : 'warn')
  } catch (err) {
    const msg = err instanceof Error ? err.message : '导入音频失败'
    importSummary.value = msg
    emit('toast', msg, 'warn')
  } finally {
    importBusy.value = false
    input.value = ''
  }
}

async function handleClearOverrides(): Promise<void> {
  if (clearBusy.value || audioStatus.value.customCount === 0) return
  if (!confirmClearOverrides.value) {
    confirmClearOverrides.value = true
    clearConfirmClearTimer()
    confirmClearTimer = window.setTimeout(() => {
      confirmClearOverrides.value = false
      confirmClearTimer = null
    }, CONFIRM_TIMEOUT_MS)
    return
  }
  confirmClearOverrides.value = false
  clearConfirmClearTimer()
  clearBusy.value = true
  importSummary.value = ''
  try {
    await gameAudio.clearCustomOverrides()
    syncFromAudio()
    emit('toast', '已清空本机自定义音频覆盖', 'ok')
  } catch (err) {
    emit('toast', err instanceof Error ? err.message : '清空覆盖失败', 'warn')
  } finally {
    clearBusy.value = false
  }
}

function handleExportEventSpec(): void {
  try {
    const json = JSON.stringify(audioEventSpec, null, 2)
    const blob = new Blob([json], { type: 'application/json;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = 'audio-event-spec.json'
    document.body.appendChild(link)
    link.click()
    link.remove()
    const timer = window.setTimeout(() => {
      URL.revokeObjectURL(url)
      revokeTimers = revokeTimers.filter((id) => id !== timer)
    }, 1000)
    revokeTimers.push(timer)
    emit('toast', '已导出音频事件清单 audio-event-spec.json', 'ok')
  } catch (err) {
    emit('toast', err instanceof Error ? err.message : '导出失败', 'warn')
  }
}

function onOutsidePointerDown(e: PointerEvent): void {
  if (!open.value) return
  const target = e.target as Node | null
  if (rootRef.value && target && !rootRef.value.contains(target)) {
    open.value = false
  }
}

function onWindowKeydown(e: KeyboardEvent): void {
  if (!open.value) return
  // 不阻断 Escape 冒泡，确保 Esc 仍立即触发一键伪装。
  if (e.code === 'Escape' || e.key === 'Escape') {
    open.value = false
  }
}

function onPopoverKeydown(e: KeyboardEvent): void {
  if (e.code === 'Escape' || e.key === 'Escape') {
    return
  }
  e.stopPropagation()
}

watch(
  () => props.stealth,
  (isStealth) => {
    if (isStealth) {
      open.value = false
    }
  },
  { flush: 'sync' }
)

watch(
  () => props.packsSupported,
  (supported) => {
    if (supported && open.value) {
      void refreshPackStatus()
    }
  }
)

watch(
  () => props.muted,
  () => {
    syncFromAudio()
  }
)

onMounted(() => {
  syncFromAudio()
  audioUnsub = gameAudio.subscribe(() => {
    syncFromAudio()
  })
  document.addEventListener('pointerdown', onOutsidePointerDown)
  window.addEventListener('keydown', onWindowKeydown)
})

onBeforeUnmount(() => {
  disposed = true
  stopPollTimer()
  clearConfirmRemoveTimer()
  clearConfirmClearTimer()
  for (const id of revokeTimers) {
    window.clearTimeout(id)
  }
  revokeTimers = []
  audioUnsub?.()
  audioUnsub = null
  document.removeEventListener('pointerdown', onOutsidePointerDown)
  window.removeEventListener('keydown', onWindowKeydown)
})
</script>

<template>
  <div ref="rootRef" class="audio-control-wrap">
    <button
      type="button"
      class="ide-btn audio-trigger-btn"
      :class="{ 'ide-btn-primary': open, 'is-muted': muted }"
      :title="muted ? '音频与语音（总静音中）' : '音频与语音设置'"
      :aria-expanded="open"
      aria-haspopup="dialog"
      @click="toggleOpen"
    >
      <span aria-hidden="true">{{ muted ? '🔇' : '🔊' }}</span>
      <i v-if="muted" class="audio-muted-dot" aria-hidden="true"></i>
    </button>

    <div
      v-if="open && !stealth"
      class="audio-popover"
      role="dialog"
      aria-label="音频与语音设置"
      @click.stop
      @keydown="onPopoverKeydown"
    >
      <div class="audio-head">
        <span class="audio-title">音频与语音</span>
        <div class="audio-head-actions">
          <button
            type="button"
            class="audio-mute-pill"
            :class="{ 'is-muted': muted }"
            :title="muted ? '点击解除总静音' : '点击开启总静音'"
            @click="emit('toggle-muted')"
          >
            {{ muted ? '静音' : '已开启' }}
          </button>
          <button type="button" class="audio-close-btn" aria-label="关闭音频设置" @click="closePopover">×</button>
        </div>
      </div>

      <div v-if="muted" class="audio-muted-banner">
        <span>当前处于办公总静音，背景音乐、语音与音效均已关闭。</span>
        <button type="button" class="audio-banner-btn" @click="emit('toggle-muted')">解除静音</button>
      </div>

      <div class="audio-channels">
        <div v-for="ch in CHANNEL_ROWS" :key="ch.key" class="audio-channel-row">
          <button
            type="button"
            class="audio-ch-toggle"
            :class="{ active: prefs[ch.enabledField] }"
            :aria-pressed="prefs[ch.enabledField]"
            @click="updateChannelEnabled(ch.enabledField, !prefs[ch.enabledField])"
          >
            <i class="audio-ch-dot"></i>
            <span>{{ ch.label }}</span>
          </button>
          <input
            type="range"
            min="0"
            max="100"
            step="1"
            class="audio-slider"
            :disabled="!prefs[ch.enabledField]"
            :value="Math.round(prefs[ch.volumeField] * 100)"
            :aria-label="`${ch.label}音量`"
            @input="updateChannelVolume(ch.volumeField, $event)"
          />
          <span class="audio-vol-val">{{ Math.round(prefs[ch.volumeField] * 100) }}%</span>
        </div>
      </div>

      <div class="audio-prefs-section">
        <div class="audio-pref-row">
          <span class="audio-pref-label">音色偏好</span>
          <div class="audio-pill-group">
            <button
              v-for="opt in GENDER_OPTIONS"
              :key="opt.value"
              type="button"
              class="audio-pill"
              :class="{ active: prefs.ddzVoiceGender === opt.value }"
              @click="setGenderPref(opt.value)"
            >
              {{ opt.label }}
            </button>
          </div>
        </div>

        <div class="audio-pref-row">
          <span class="audio-pref-label">发送方自听</span>
          <button
            type="button"
            class="audio-pill"
            :class="{ active: prefs.selfChatVoice }"
            @click="toggleSelfChatVoice"
          >
            {{ prefs.selfChatVoice ? '快捷语录自听：开' : '快捷语录自听：关' }}
          </button>
        </div>

        <div class="audio-pref-row">
          <span class="audio-pref-label">象棋吃兼将</span>
          <div class="audio-pill-group">
            <button
              v-for="opt in XQ_COMBO_OPTIONS"
              :key="opt.value"
              type="button"
              class="audio-pill"
              :class="{ active: prefs.xqComboMode === opt.value }"
              @click="setXqComboMode(opt.value)"
            >
              {{ opt.label }}
            </button>
          </div>
        </div>
      </div>

      <div class="audio-pack-section">
        <button
          type="button"
          class="audio-section-toggle"
          :aria-expanded="packSectionOpen"
          @click="togglePackSection"
        >
          <span>私有音频包 / 本机导入</span>
          <span class="audio-caret">{{ packSectionOpen ? '▴' : '▾' }}</span>
        </button>

        <div class="audio-status-line" :title="`音频包 ID: ${AUDIO_PACK_ID}`">
          {{ sourceSummaryText }}
        </div>

        <div v-if="packSectionOpen" class="audio-pack-body">
          <div v-if="packsSupported" class="audio-pack-remote">
            <div class="audio-pack-meta">
              <span class="audio-pack-id">{{ AUDIO_PACK_ID }}</span>
              <span class="audio-pack-state" :class="{ 'is-error': packStatus?.state === 'error' }">
                {{ packStateLabel }}
              </span>
            </div>

            <input
              v-model="sourceDraft"
              type="text"
              class="audio-url-input"
              :placeholder="AUDIO_PACK_PLACEHOLDER_URL"
              autocomplete="off"
              @input="onSourceInput"
            />

            <div class="audio-btn-row">
              <button
                type="button"
                class="audio-mini-btn"
                :disabled="Boolean(packBusyAction) || isPackBusyState"
                @click="handleSaveSource"
              >
                {{ packBusyAction === 'save' ? '保存中…' : '保存源' }}
              </button>
              <button
                v-if="!isPackBusyState"
                type="button"
                class="audio-mini-btn is-primary"
                :disabled="Boolean(packBusyAction)"
                @click="handleInstallPack"
              >
                {{ packBusyAction === 'install' ? '启动中…' : '安装/更新' }}
              </button>
              <button
                v-else
                type="button"
                class="audio-mini-btn"
                :disabled="Boolean(packBusyAction)"
                @click="handleCancelPack"
              >
                取消
              </button>
              <button
                type="button"
                class="audio-mini-btn"
                :class="{ 'is-danger-confirm': confirmRemovePack }"
                :disabled="Boolean(packBusyAction) || isPackBusyState || !canRemovePack"
                @click="handleRemovePack"
              >
                {{ confirmRemovePack ? '确认删除' : '删除' }}
              </button>
            </div>

            <div v-if="isPackBusyState" class="audio-progress-wrap">
              <div class="audio-progress-track">
                <div
                  class="audio-progress-bar"
                  :class="{ 'is-indeterminate': packProgressIndeterminate }"
                  :style="packProgressIndeterminate ? undefined : { width: `${packProgressPercent}%` }"
                ></div>
              </div>
              <span class="audio-progress-label">{{ packStateLabel }}</span>
            </div>

            <div v-if="localPackError || packStatus?.error" class="audio-error-tip">
              {{ localPackError || packStatus?.error }}
            </div>
          </div>

          <div class="audio-local-row">
            <input
              ref="fileInputRef"
              type="file"
              multiple
              accept=".mp3,.wav,.ogg,.m4a,.webm,.zip"
              hidden
              @change="onImportFilesChange"
            />
            <button
              type="button"
              class="audio-mini-btn"
              :disabled="importBusy"
              @click="triggerLocalImport"
            >
              {{ importBusy ? '导入中…' : '本机导入音频' }}
            </button>
            <button
              type="button"
              class="audio-mini-btn"
              :class="{ 'is-danger-confirm': confirmClearOverrides }"
              :disabled="clearBusy || audioStatus.customCount === 0"
              @click="handleClearOverrides"
            >
              {{ confirmClearOverrides ? '确认清空' : '清空覆盖' }}
            </button>
            <button
              type="button"
              class="audio-mini-btn"
              @click="handleExportEventSpec"
            >
              导出事件清单
            </button>
          </div>

          <div v-if="importSummary" class="audio-import-summary">{{ importSummary }}</div>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.audio-control-wrap {
  position: relative;
  display: inline-flex;
  align-items: center;
  flex-shrink: 0;
}

.audio-trigger-btn {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 30px;
  padding-left: 7px;
  padding-right: 7px;
}

.audio-trigger-btn.is-muted {
  color: var(--text-muted);
}

.audio-muted-dot {
  position: absolute;
  top: 3px;
  right: 3px;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: #f59e0b;
}

.audio-popover {
  position: absolute;
  top: calc(100% + 6px);
  right: 0;
  z-index: 60;
  width: 320px;
  max-width: calc(100vw - 24px);
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 12px;
  border-radius: 8px;
  border: 1px solid var(--border);
  background: var(--bg-sidebar);
  color: var(--text-main);
  box-shadow: 0 14px 36px rgba(0, 0, 0, 0.34);
  font-size: 12px;
}

.audio-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding-bottom: 6px;
  border-bottom: 1px solid var(--border);
}

.audio-title {
  font-size: 12px;
  font-weight: 700;
  color: var(--text-main);
}

.audio-head-actions {
  display: flex;
  align-items: center;
  gap: 6px;
}

.audio-mute-pill {
  padding: 2px 8px;
  border-radius: 999px;
  border: 1px solid var(--status-blue);
  background: rgba(0, 122, 204, 0.14);
  color: var(--text-main);
  font-size: 11px;
  cursor: pointer;
}

.audio-mute-pill.is-muted {
  border-color: rgba(245, 158, 11, 0.55);
  background: rgba(245, 158, 11, 0.14);
  color: #f59e0b;
}

.audio-close-btn {
  width: 20px;
  height: 20px;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--text-muted);
  font-size: 15px;
  line-height: 1;
  cursor: pointer;
}

.audio-close-btn:hover {
  background: rgba(148, 163, 184, 0.18);
  color: var(--text-main);
}

.audio-muted-banner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 8px;
  border-radius: 6px;
  border: 1px solid rgba(245, 158, 11, 0.42);
  background: rgba(245, 158, 11, 0.1);
  color: var(--text-main);
  font-size: 11px;
  line-height: 1.35;
}

.audio-banner-btn {
  flex-shrink: 0;
  padding: 2px 8px;
  border-radius: 4px;
  border: 1px solid rgba(245, 158, 11, 0.55);
  background: var(--bg-editor);
  color: var(--text-main);
  font-size: 11px;
  cursor: pointer;
}

.audio-channels {
  display: flex;
  flex-direction: column;
  gap: 7px;
}

.audio-channel-row {
  display: grid;
  grid-template-columns: 102px minmax(0, 1fr) 36px;
  align-items: center;
  gap: 8px;
}

.audio-ch-toggle {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 3px 6px;
  border-radius: 5px;
  border: 1px solid var(--border);
  background: var(--bg-editor);
  color: var(--text-muted);
  font-size: 11px;
  text-align: left;
  cursor: pointer;
  white-space: nowrap;
}

.audio-ch-toggle.active {
  color: var(--text-main);
  border-color: var(--status-blue);
}

.audio-ch-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--text-muted);
  opacity: 0.45;
  flex-shrink: 0;
}

.audio-ch-toggle.active .audio-ch-dot {
  background: var(--status-blue);
  opacity: 1;
}

.audio-slider {
  width: 100%;
  accent-color: var(--status-blue);
  cursor: pointer;
}

.audio-slider:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

.audio-vol-val {
  font-size: 11px;
  color: var(--text-muted);
  text-align: right;
  font-variant-numeric: tabular-nums;
}

.audio-prefs-section {
  display: flex;
  flex-direction: column;
  gap: 7px;
  padding-top: 8px;
  border-top: 1px solid var(--border);
}

.audio-pref-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.audio-pref-label {
  font-size: 11px;
  color: var(--text-muted);
  white-space: nowrap;
}

.audio-pill-group {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex-wrap: wrap;
  justify-content: flex-end;
}

.audio-pill {
  padding: 2px 8px;
  border-radius: 999px;
  border: 1px solid var(--border);
  background: var(--bg-editor);
  color: var(--text-muted);
  font-size: 11px;
  cursor: pointer;
  white-space: nowrap;
}

.audio-pill.active {
  border-color: var(--status-blue);
  background: rgba(0, 122, 204, 0.16);
  color: var(--text-main);
}

.audio-pack-section {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding-top: 8px;
  border-top: 1px solid var(--border);
}

.audio-section-toggle {
  display: flex;
  align-items: center;
  justify-content: space-between;
  width: 100%;
  padding: 4px 6px;
  border: 1px solid var(--border);
  border-radius: 5px;
  background: var(--bg-editor);
  color: var(--text-main);
  font-size: 11px;
  font-weight: 600;
  cursor: pointer;
}

.audio-caret {
  color: var(--text-muted);
  font-size: 11px;
}

.audio-status-line {
  font-size: 11px;
  color: var(--text-muted);
  padding: 0 2px;
}

.audio-pack-body {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 8px;
  border-radius: 6px;
  border: 1px solid var(--border);
  background: var(--bg-editor);
}

.audio-pack-remote {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.audio-pack-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  font-size: 11px;
}

.audio-pack-id {
  color: var(--text-muted);
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
}

.audio-pack-state {
  color: var(--text-main);
}

.audio-pack-state.is-error {
  color: #f87171;
}

.audio-url-input {
  width: 100%;
  box-sizing: border-box;
  height: 28px;
  padding: 0 8px;
  border-radius: 4px;
  border: 1px solid var(--border);
  background: var(--bg-sidebar);
  color: var(--text-main);
  font-size: 11px;
  font-family: inherit;
  outline: none;
}

.audio-url-input:focus {
  border-color: var(--status-blue);
}

.audio-btn-row,
.audio-local-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 5px;
}

.audio-mini-btn {
  padding: 3px 8px;
  border-radius: 4px;
  border: 1px solid var(--border);
  background: var(--bg-sidebar);
  color: var(--text-main);
  font-size: 11px;
  cursor: pointer;
  white-space: nowrap;
}

.audio-mini-btn:hover:not(:disabled) {
  border-color: var(--status-blue);
}

.audio-mini-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.audio-mini-btn.is-primary {
  background: var(--status-blue);
  border-color: var(--status-blue);
  color: #ffffff;
}

.audio-mini-btn.is-danger-confirm {
  border-color: rgba(248, 113, 113, 0.7);
  background: rgba(248, 113, 113, 0.16);
  color: #f87171;
}

.audio-progress-wrap {
  display: flex;
  align-items: center;
  gap: 6px;
}

.audio-progress-track {
  flex: 1;
  height: 6px;
  border-radius: 999px;
  background: var(--bg-sidebar);
  border: 1px solid var(--border);
  overflow: hidden;
}

.audio-progress-bar {
  height: 100%;
  background: var(--status-blue);
  transition: width 0.2s ease;
}

.audio-progress-bar.is-indeterminate {
  width: 45%;
  animation: audio-progress-slide 1.1s ease-in-out infinite;
}

@keyframes audio-progress-slide {
  0% {
    transform: translateX(-100%);
  }
  100% {
    transform: translateX(240%);
  }
}

.audio-progress-label {
  font-size: 10px;
  color: var(--text-muted);
  white-space: nowrap;
}

.audio-error-tip {
  font-size: 11px;
  color: #f87171;
  line-height: 1.35;
  word-break: break-word;
}

.audio-import-summary {
  font-size: 11px;
  color: var(--text-muted);
  line-height: 1.35;
}

:global(body.stealth-mode) .audio-control-wrap {
  display: none !important;
}
</style>
