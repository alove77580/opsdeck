<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { getPlayerRangeLabel } from './games'
import { OnlineLanClient, type IncomingInvite } from './onlineClient'
import { disposeAudio, playInviteAcceptedSound, playInviteReceivedSound, unlockAudio } from './sound'

const lan = new OnlineLanClient()

const theme = ref<'dark' | 'light'>(resolveDomTheme())
const invite = ref<IncomingInvite | null>(null)
const totalDurationMs = ref(30000)
const remainingMs = ref(30000)
const busy = ref(false)
const invalidMessage = ref<string | null>(null)
const feedbackText = ref<string | null>(null)
const feedbackTone = ref<'info' | 'warn' | 'ok'>('info')
const acceptedDone = ref(false)
const roomFullBlocked = ref(false)

const playedReceivedIds = new Set<string>()
const playedAcceptedIds = new Set<string>()

let countdownTimer: number | null = null
let closeTimer: number | null = null
let unsubIncoming: (() => void) | null = null
let unsubClosed: (() => void) | null = null
let unsubState: (() => void) | null = null

function resolveDomTheme(): 'dark' | 'light' {
  return document.documentElement.dataset.rustTheme === 'light' ? 'light' : 'dark'
}

function syncTheme(): void {
  theme.value = resolveDomTheme()
}

function closePopup(): void {
  if (closeTimer !== null) {
    window.clearTimeout(closeTimer)
    closeTimer = null
  }
  const win = window.opsdeckPlugin?.window
  if (win && typeof win.control === 'function') {
    win.control('close').catch(() => {
      try {
        window.close()
      } catch { /* ignore */ }
    })
  } else {
    try {
      window.close()
    } catch { /* ignore */ }
  }
}

function scheduleClose(delayMs = 1000): void {
  if (closeTimer !== null) window.clearTimeout(closeTimer)
  closeTimer = window.setTimeout(() => {
    closeTimer = null
    closePopup()
  }, delayMs)
}

function showInvalidAndClose(msg = '邀请已失效'): void {
  if (acceptedDone.value) return
  invalidMessage.value = msg
  feedbackText.value = msg
  feedbackTone.value = 'warn'
  stopCountdown()
  scheduleClose(1000)
}

function stopCountdown(): void {
  if (countdownTimer !== null) {
    window.clearInterval(countdownTimer)
    countdownTimer = null
  }
}

function startCountdown(): void {
  stopCountdown()
  const current = invite.value
  if (!current) return
  const now = Date.now()
  const left = Math.max(0, current.expiresAt - now)
  totalDurationMs.value = Math.max(30000, left)
  remainingMs.value = left
  if (left <= 0) {
    showInvalidAndClose('邀请已失效')
    return
  }
  countdownTimer = window.setInterval(() => {
    const active = invite.value
    if (!active || acceptedDone.value || invalidMessage.value) {
      stopCountdown()
      return
    }
    const ms = Math.max(0, active.expiresAt - Date.now())
    remainingMs.value = ms
    if (ms <= 0) {
      showInvalidAndClose('邀请已过期')
    }
  }, 100)
}

function applyInvite(next: IncomingInvite | null): void {
  if (!next) {
    if (!acceptedDone.value) {
      showInvalidAndClose('邀请已失效')
    }
    return
  }
  if (acceptedDone.value) return
  invalidMessage.value = null
  feedbackText.value = null
  roomFullBlocked.value = false
  invite.value = next
  if (!(window as unknown as { __yunduoThemeState?: unknown }).__yunduoThemeState) {
    if (next.theme === 'light' || next.theme === 'dark') {
      document.documentElement.dataset.rustTheme = next.theme
      theme.value = next.theme
    }
  }
  startCountdown()
  if (!next.muted && !playedReceivedIds.has(next.inviteId)) {
    playedReceivedIds.add(next.inviteId)
    playInviteReceivedSound(false)
  }
}

const remainingSeconds = computed(() => Math.ceil(remainingMs.value / 1000))
const progressPercent = computed(() => {
  if (totalDurationMs.value <= 0) return 0
  return Math.max(0, Math.min(100, (remainingMs.value / totalDurationMs.value) * 100))
})
const playerLabel = computed(() => {
  if (!invite.value) return ''
  return getPlayerRangeLabel(invite.value.gameKey)
})
const roomOccupancy = computed(() => {
  if (!invite.value) return ''
  return `${invite.value.currentPlayers} / ${invite.value.maxPlayers}`
})

async function handleDecision(decision: 'accept' | 'decline' | 'dnd'): Promise<void> {
  unlockAudio()
  const active = invite.value
  if (!active) {
    closePopup()
    return
  }
  if (busy.value || acceptedDone.value) return
  if (decision === 'accept' && roomFullBlocked.value) return

  if (!lan.supported) {
    feedbackTone.value = 'warn'
    feedbackText.value = '需升级桌面端支持局域网联机'
    return
  }

  busy.value = true
  try {
    const res = await lan.replyInvite(active.inviteId, decision)
    if (decision === 'accept') {
      if (res.ok && res.accepted) {
        acceptedDone.value = true
        stopCountdown()
        feedbackTone.value = 'ok'
        feedbackText.value = '已接受，正在进入房间…'
        if (!active.muted && !playedAcceptedIds.has(active.inviteId)) {
          playedAcceptedIds.add(active.inviteId)
          playInviteAcceptedSound(false)
        }
        // 给音频播放留出缓冲窗口（宿主侧约 450ms 后自动销毁）
        scheduleClose(480)
      } else if (res.reason === 'room_full') {
        roomFullBlocked.value = true
        feedbackTone.value = 'warn'
        feedbackText.value = '房间已满'
      } else {
        feedbackTone.value = 'warn'
        feedbackText.value = res.error || '邀请已失效'
        if (res.reason === 'expired' || res.reason === 'cancelled' || res.reason === 'not_found') {
          showInvalidAndClose(res.error || '邀请已失效')
        }
      }
    } else {
      closePopup()
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : '请求失败'
    feedbackTone.value = 'warn'
    feedbackText.value = msg
  } finally {
    busy.value = false
  }
}

function onKeydown(e: KeyboardEvent): void {
  if (e.code === 'Escape' || e.key === 'Escape') {
    e.preventDefault()
    if (invalidMessage.value) {
      closePopup()
    } else {
      void handleDecision('decline')
    }
  }
}

onMounted(async () => {
  syncTheme()
  window.addEventListener('yunduo:theme-sync', syncTheme)
  window.addEventListener('keydown', onKeydown)
  window.addEventListener('pointerdown', unlockAudio, { once: true })

  if (!lan.supported) {
    invalidMessage.value = '需升级桌面端支持局域网联机'
    feedbackTone.value = 'warn'
    feedbackText.value = invalidMessage.value
    return
  }

  unsubState = lan.on('state', (st) => {
    if (st && typeof st.muted === 'boolean' && invite.value) {
      invite.value = { ...invite.value, muted: st.muted }
    }
  })
  unsubIncoming = lan.on('invite_incoming', (data) => {
    if (data?.invite) applyInvite(data.invite)
  })
  unsubClosed = lan.on('invite_closed', (data) => {
    if (acceptedDone.value) return
    if (!invite.value || data?.inviteId === invite.value.inviteId) {
      const reasonText =
        data?.reason === 'cancelled'
          ? '对方已取消邀请'
          : data?.reason === 'timeout' || data?.reason === 'expired'
            ? '邀请已过期'
            : data?.reason === 'room_full'
              ? '房间已满'
              : '邀请已失效'
      showInvalidAndClose(reasonText)
    }
  })

  lan.connect()

  try {
    const { invite: fetched } = await lan.getInvite()
    applyInvite(fetched)
  } catch {
    showInvalidAndClose('邀请已失效')
  }
})

onBeforeUnmount(() => {
  window.removeEventListener('yunduo:theme-sync', syncTheme)
  window.removeEventListener('keydown', onKeydown)
  window.removeEventListener('pointerdown', unlockAudio)
  stopCountdown()
  if (closeTimer !== null) {
    window.clearTimeout(closeTimer)
    closeTimer = null
  }
  unsubState?.()
  unsubIncoming?.()
  unsubClosed?.()
  lan.dispose()
  disposeAudio()
})
</script>

<template>
  <div class="invite-viewport" :class="`theme-${theme}`">
    <div class="invite-card" :class="{ 'is-expired': Boolean(invalidMessage) }">
      <button
        type="button"
        class="invite-close"
        title="关闭（拒绝邀请）"
        aria-label="关闭"
        :disabled="busy"
        @click="invalidMessage ? closePopup() : handleDecision('decline')"
      >
        ×
      </button>

      <template v-if="invite">
        <div class="invite-head">
          <div class="invite-avatar" aria-hidden="true">
            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
              <rect x="2" y="6" width="20" height="12" rx="4" />
              <path d="M6 12h4M8 10v4M15.5 11h.01M18 13h.01" />
            </svg>
          </div>
          <div class="invite-meta">
            <div class="invite-sender">
              <strong>{{ invite.hostName }}</strong>
              <span class="invite-tag">邀请组队</span>
            </div>
            <div class="invite-device">
              {{ invite.hostDevice }} · {{ invite.hostIp }}
            </div>
          </div>
        </div>

        <div class="invite-game-box">
          <div class="invite-game-title">
            <span class="game-name">{{ invite.gameTitle }}</span>
            <span class="game-sep">·</span>
            <span class="game-range">{{ playerLabel }}</span>
          </div>
          <span class="room-pill">{{ roomOccupancy }}</span>
        </div>

        <div class="invite-progress-row">
          <div class="invite-progress-track">
            <div
              class="invite-progress-fill"
              :class="{ urgent: remainingSeconds <= 8 }"
              :style="{ width: `${progressPercent}%` }"
            ></div>
          </div>
          <span class="invite-sec" :class="{ urgent: remainingSeconds <= 8 }">{{ remainingSeconds }}s</span>
        </div>

        <div v-if="feedbackText" class="invite-feedback" :class="`tone-${feedbackTone}`">
          {{ feedbackText }}
        </div>
        <div v-else class="invite-actions">
          <button
            type="button"
            class="inv-btn inv-btn-primary"
            :disabled="busy || roomFullBlocked || Boolean(invalidMessage)"
            @click="handleDecision('accept')"
          >
            {{ busy ? '处理中…' : '接受' }}
          </button>
          <button
            type="button"
            class="inv-btn inv-btn-ghost"
            :disabled="busy || Boolean(invalidMessage)"
            @click="handleDecision('decline')"
          >
            拒绝
          </button>
          <button
            type="button"
            class="inv-btn inv-btn-muted"
            title="切换为勿扰状态并拒绝本次邀请"
            :disabled="busy || Boolean(invalidMessage)"
            @click="handleDecision('dnd')"
          >
            勿扰
          </button>
        </div>
      </template>

      <div v-else class="invite-empty">
        <div class="invite-empty-title">{{ invalidMessage || '正在读取邀请…' }}</div>
        <button v-if="invalidMessage" type="button" class="inv-btn inv-btn-ghost" @click="closePopup">关闭</button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.invite-viewport {
  box-sizing: border-box;
  width: 100vw;
  height: 100vh;
  padding: 6px;
  display: flex;
  align-items: stretch;
  justify-content: stretch;
  background: transparent;
  font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
  user-select: none;
  overflow: hidden;
}

.invite-viewport *,
.invite-viewport *::before,
.invite-viewport *::after {
  box-sizing: border-box;
}

.invite-card {
  position: relative;
  flex: 1;
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  gap: 8px;
  padding: 12px 14px 12px;
  border-radius: 16px;
  overflow: hidden;
  backdrop-filter: blur(22px) saturate(165%);
  -webkit-backdrop-filter: blur(22px) saturate(165%);
  transition: opacity 0.2s ease, transform 0.2s ease;
}

.theme-dark .invite-card {
  color: #f4f7ff;
  background: linear-gradient(155deg, rgba(32, 42, 66, 0.88) 0%, rgba(16, 22, 36, 0.86) 100%);
  border: 1px solid rgba(255, 255, 255, 0.19);
  box-shadow:
    0 14px 34px rgba(0, 0, 0, 0.48),
    inset 0 1px 0 rgba(255, 255, 255, 0.28),
    inset 0 -1px 0 rgba(0, 0, 0, 0.35);
}

.theme-light .invite-card {
  color: #0c1526;
  background: linear-gradient(155deg, rgba(255, 255, 255, 0.9) 0%, rgba(241, 246, 255, 0.86) 100%);
  border: 1px solid rgba(255, 255, 255, 0.88);
  box-shadow:
    0 14px 34px rgba(15, 23, 42, 0.18),
    0 2px 8px rgba(15, 23, 42, 0.08),
    inset 0 1.5px 1px rgba(255, 255, 255, 0.95);
}

.invite-card.is-expired {
  opacity: 0.9;
}

.invite-close {
  position: absolute;
  top: 8px;
  right: 8px;
  width: 24px;
  height: 24px;
  border: 0;
  border-radius: 50%;
  background: transparent;
  font-size: 16px;
  line-height: 1;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  transition: background 0.15s ease, color 0.15s ease;
}

.theme-dark .invite-close { color: rgba(244, 247, 255, 0.58); }
.theme-dark .invite-close:hover:not(:disabled) { background: rgba(255, 255, 255, 0.12); color: #fff; }
.theme-light .invite-close { color: rgba(12, 21, 38, 0.5); }
.theme-light .invite-close:hover:not(:disabled) { background: rgba(15, 23, 42, 0.08); color: #0c1526; }

.invite-head {
  display: flex;
  align-items: center;
  gap: 10px;
  padding-right: 22px;
  min-width: 0;
}

.invite-avatar {
  width: 32px;
  height: 32px;
  border-radius: 10px;
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  background: linear-gradient(135deg, #2563eb, #06b6d4);
  color: #fff;
  box-shadow: 0 4px 12px rgba(37, 99, 235, 0.35);
}

.invite-meta {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.invite-sender {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.invite-sender strong {
  font-size: 13.5px;
  font-weight: 700;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.invite-tag {
  flex-shrink: 0;
  font-size: 10px;
  font-weight: 600;
  padding: 1px 6px;
  border-radius: 999px;
}

.theme-dark .invite-tag { background: rgba(64, 156, 255, 0.22); color: #7ec0ff; }
.theme-light .invite-tag { background: rgba(0, 122, 255, 0.12); color: #0062d6; }

.invite-device {
  font-size: 10.5px;
  font-family: "Cascadia Code", Consolas, monospace;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.theme-dark .invite-device { color: rgba(186, 202, 228, 0.72); }
.theme-light .invite-device { color: #5b6b82; }

.invite-game-box {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 10px;
  border-radius: 10px;
}

.theme-dark .invite-game-box {
  background: rgba(255, 255, 255, 0.065);
  border: 1px solid rgba(255, 255, 255, 0.09);
}

.theme-light .invite-game-box {
  background: rgba(15, 23, 42, 0.045);
  border: 1px solid rgba(15, 23, 42, 0.07);
}

.invite-game-title {
  display: flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
  font-size: 13px;
  font-weight: 650;
}

.game-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.game-sep { opacity: 0.45; }
.game-range {
  font-size: 12px;
  font-weight: 500;
  opacity: 0.8;
  flex-shrink: 0;
}

.room-pill {
  flex-shrink: 0;
  font-family: "Cascadia Code", Consolas, monospace;
  font-size: 11px;
  font-weight: 700;
  padding: 2px 7px;
  border-radius: 999px;
}

.theme-dark .room-pill { background: rgba(52, 211, 153, 0.18); color: #6ee7b7; }
.theme-light .room-pill { background: rgba(5, 150, 105, 0.12); color: #047857; }

.invite-progress-row {
  display: flex;
  align-items: center;
  gap: 8px;
}

.invite-progress-track {
  flex: 1;
  height: 4px;
  border-radius: 999px;
  overflow: hidden;
}

.theme-dark .invite-progress-track { background: rgba(255, 255, 255, 0.12); }
.theme-light .invite-progress-track { background: rgba(15, 23, 42, 0.1); }

.invite-progress-fill {
  height: 100%;
  border-radius: 999px;
  background: linear-gradient(90deg, #3b82f6, #06b6d4);
  transition: width 0.1s linear, background 0.2s ease;
}

.invite-progress-fill.urgent {
  background: linear-gradient(90deg, #f59e0b, #ef4444);
}

.invite-sec {
  font-family: "Cascadia Code", Consolas, monospace;
  font-size: 11px;
  font-weight: 700;
  min-width: 24px;
  text-align: right;
  opacity: 0.78;
}

.invite-sec.urgent { color: #f87171; opacity: 1; }

.invite-actions {
  display: grid;
  grid-template-columns: 1.35fr 1fr 0.85fr;
  gap: 7px;
}

.inv-btn {
  height: 32px;
  border: 0;
  border-radius: 9px;
  font-family: inherit;
  font-size: 12.5px;
  font-weight: 600;
  cursor: pointer;
  transition: filter 0.12s ease, transform 0.1s ease, background 0.15s ease;
}

.inv-btn:active:not(:disabled) { transform: scale(0.97); }
.inv-btn:disabled { opacity: 0.45; cursor: not-allowed; }

.inv-btn-primary {
  background: linear-gradient(135deg, #2563eb, #0284c7);
  color: #fff;
  box-shadow: 0 4px 12px rgba(37, 99, 235, 0.35);
}
.inv-btn-primary:hover:not(:disabled) { filter: brightness(1.08); }

.theme-dark .inv-btn-ghost {
  background: rgba(255, 255, 255, 0.1);
  color: #e8eefc;
  border: 1px solid rgba(255, 255, 255, 0.1);
}
.theme-dark .inv-btn-ghost:hover:not(:disabled) { background: rgba(255, 255, 255, 0.16); }

.theme-light .inv-btn-ghost {
  background: rgba(15, 23, 42, 0.06);
  color: #1e293b;
  border: 1px solid rgba(15, 23, 42, 0.08);
}
.theme-light .inv-btn-ghost:hover:not(:disabled) { background: rgba(15, 23, 42, 0.11); }

.theme-dark .inv-btn-muted {
  background: rgba(255, 255, 255, 0.05);
  color: rgba(190, 204, 224, 0.78);
}
.theme-dark .inv-btn-muted:hover:not(:disabled) { background: rgba(255, 255, 255, 0.11); color: #fff; }

.theme-light .inv-btn-muted {
  background: rgba(15, 23, 42, 0.035);
  color: #64748b;
}
.theme-light .inv-btn-muted:hover:not(:disabled) { background: rgba(15, 23, 42, 0.08); color: #1e293b; }

.invite-feedback {
  height: 32px;
  border-radius: 9px;
  padding: 0 10px;
  font-size: 12px;
  font-weight: 600;
  display: flex;
  align-items: center;
  justify-content: center;
}

.invite-feedback.tone-ok { background: rgba(16, 185, 129, 0.18); color: #34d399; }
.theme-light .invite-feedback.tone-ok { color: #047857; }
.invite-feedback.tone-warn { background: rgba(245, 158, 11, 0.2); color: #fbbf24; }
.theme-light .invite-feedback.tone-warn { color: #b45309; }
.invite-feedback.tone-info { background: rgba(59, 130, 246, 0.16); color: #60a5fa; }
.theme-light .invite-feedback.tone-info { color: #1d4ed8; }

.invite-empty {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 12px;
}

.invite-empty-title {
  font-size: 13px;
  font-weight: 600;
  opacity: 0.82;
}
</style>
