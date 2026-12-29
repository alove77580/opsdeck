<script setup lang="ts">
// 作者：Lethe；创建日期：2026-12-13。
// 生产环境长按充能确认按钮：默认 1.2 秒蓄能，中途松手弹性回退，性能模式自动降级为点击确认。
import { computed, onUnmounted, ref, watch } from 'vue'
import { performanceMode } from './performanceMode'

const props = withDefaults(defineProps<{
  disabled?: boolean
  duration?: number
  label?: string
  holdingLabel?: string
  readyLabel?: string
}>(), {
  disabled: false,
  duration: 1200,
  label: '长按确认继续',
  holdingLabel: '持续按住充能中…',
  readyLabel: '已触发',
})

const emit = defineEmits<{ confirmed: [] }>()

const holding = ref(false)
const triggered = ref(false)
const bursting = ref(false)
const progress = ref(0) // 0 ~ 1
const shakeX = ref(0)
const shakeY = ref(0)
const reduced = ref(false)

const query = window.matchMedia('(prefers-reduced-motion: reduce)')
const onMotionChange = () => { reduced.value = query.matches }
onMotionChange()
query.addEventListener('change', onMotionChange)

// 性能模式或系统减少动态效果时，自动切换为无震动点击确认。
const instantMode = computed(() => performanceMode.value || reduced.value)

const effectiveDuration = computed(() => Math.max(250, props.duration))

const displayLabel = computed(() => {
  if (triggered.value) return props.readyLabel
  if (holding.value) return props.holdingLabel
  return props.label
})

const remainingText = computed(() => {
  if (triggered.value) return '100%'
  if (holding.value) {
    const leftMs = Math.max(0, (1 - progress.value) * effectiveDuration.value)
    return `${(leftMs / 1000).toFixed(1)}s`
  }
  return instantMode.value ? '点击确认' : `${(effectiveDuration.value / 1000).toFixed(1)}s`
})

const buttonStyle = computed(() => {
  const pct = `${(progress.value * 100).toFixed(2)}%`
  const transform = !instantMode.value && holding.value
    ? `translate3d(${shakeX.value.toFixed(2)}px, ${shakeY.value.toFixed(2)}px, 0)`
    : undefined
  return {
    '--hold-progress': pct,
    transform,
  }
})

let rafId = 0
let holdStartTs = 0
let startProgress = 0
let lastReleaseTs = 0
let activePointerId: number | null = null
let resetTimer: ReturnType<typeof setTimeout> | undefined
let burstTimer: ReturnType<typeof setTimeout> | undefined

function cancelLoop() {
  if (rafId) {
    cancelAnimationFrame(rafId)
    rafId = 0
  }
}

function clearFeedbackTimers() {
  clearTimeout(resetTimer)
  clearTimeout(burstTimer)
}

function finishConfirm() {
  cancelLoop()
  holding.value = false
  progress.value = 1
  shakeX.value = 0
  shakeY.value = 0
  triggered.value = true
  activePointerId = null

  if (!instantMode.value) {
    bursting.value = true
    burstTimer = setTimeout(() => { bursting.value = false }, 520)
  }

  emit('confirmed')

  // 若按钮未随弹窗关闭，短暂展示「已触发」后自动复位以便再次使用。
  resetTimer = setTimeout(() => {
    triggered.value = false
    progress.value = 0
  }, 900)
}

function tickHold(ts: number) {
  if (!holding.value || props.disabled) {
    cancelLoop()
    return
  }
  const elapsed = ts - holdStartTs
  const next = Math.min(1, startProgress + elapsed / effectiveDuration.value)
  progress.value = next

  // 充能过程伴随克制的物理微震动，随进度平滑增强但不超过 ±1.2px。
  if (!instantMode.value) {
    const intensity = 0.25 + next * 0.95
    shakeX.value = (Math.random() - 0.5) * 2 * intensity
    shakeY.value = (Math.random() - 0.5) * 1.4 * intensity
  }

  if (next >= 1) {
    finishConfirm()
    return
  }
  rafId = requestAnimationFrame(tickHold)
}

function tickRebound(ts: number) {
  if (holding.value) return
  const dt = Math.min(0.05, lastReleaseTs ? (ts - lastReleaseTs) / 1000 : 0.016)
  lastReleaseTs = ts
  // 阻尼弹性回退：快速收拢，末尾柔和归零。
  const next = progress.value - Math.max(0.015, progress.value * 8.5 * dt)
  if (next <= 0.004) {
    progress.value = 0
    cancelLoop()
    return
  }
  progress.value = next
  rafId = requestAnimationFrame(tickRebound)
}

function startHold() {
  if (props.disabled || triggered.value) return
  if (instantMode.value) {
    finishConfirm()
    return
  }
  clearFeedbackTimers()
  cancelLoop()
  holding.value = true
  startProgress = progress.value
  holdStartTs = performance.now()
  rafId = requestAnimationFrame(tickHold)
}

function stopHold() {
  if (!holding.value) return
  holding.value = false
  shakeX.value = 0
  shakeY.value = 0
  activePointerId = null
  cancelLoop()
  if (progress.value > 0 && !triggered.value) {
    lastReleaseTs = performance.now()
    rafId = requestAnimationFrame(tickRebound)
  }
}

function onPointerDown(event: PointerEvent) {
  if (props.disabled || triggered.value) return
  // 鼠标仅响应左键，触摸与触控笔正常响应。
  if (event.pointerType === 'mouse' && event.button !== 0) return
  if (instantMode.value) {
    finishConfirm()
    return
  }
  activePointerId = event.pointerId
  const el = event.currentTarget as HTMLElement | null
  try { el?.setPointerCapture(event.pointerId) } catch { /* 某些环境不支持指针捕获时忽略 */ }
  startHold()
}

function onPointerUp(event: PointerEvent) {
  if (activePointerId !== null && event.pointerId !== activePointerId) return
  stopHold()
}

function onKeyDown(event: KeyboardEvent) {
  if (props.disabled || triggered.value) return
  if (event.key !== ' ' && event.key !== 'Enter') return
  event.preventDefault()
  if (event.repeat) return
  startHold()
}

function onKeyUp(event: KeyboardEvent) {
  if (event.key !== ' ' && event.key !== 'Enter') return
  event.preventDefault()
  stopHold()
}

watch(() => props.disabled, isDisabled => {
  if (isDisabled) {
    stopHold()
    progress.value = 0
  }
})

onUnmounted(() => {
  query.removeEventListener('change', onMotionChange)
  cancelLoop()
  clearFeedbackTimers()
})
</script>

<template>
  <button
    type="button"
    class="hold-confirm-btn"
    :class="{ holding, triggered, bursting, instant: instantMode }"
    :style="buttonStyle"
    :disabled="disabled"
    :aria-label="`${displayLabel}（${remainingText}）`"
    :aria-pressed="holding || triggered"
    @pointerdown="onPointerDown"
    @pointerup="onPointerUp"
    @pointercancel="stopHold"
    @lostpointercapture="stopHold"
    @keydown="onKeyDown"
    @keyup="onKeyUp"
    @blur="stopHold"
  >
    <span class="hold-fill" aria-hidden="true">
      <span class="hold-edge"></span>
    </span>
    <span class="hold-burst" aria-hidden="true"></span>
    <span class="hold-content">
      <span class="hold-indicator" aria-hidden="true"></span>
      <span class="hold-label">{{ displayLabel }}</span>
      <span class="hold-meta">{{ remainingText }}</span>
    </span>
  </button>
</template>

<style scoped>
.hold-confirm-btn {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 36px;
  min-width: 176px;
  padding: 7px 14px;
  border-radius: 8px;
  border: 1px solid rgba(239, 68, 68, 0.52);
  background: linear-gradient(135deg, rgba(153, 27, 27, 0.92), rgba(194, 65, 12, 0.9));
  color: #fff7ed;
  font-size: 13px;
  font-weight: 600;
  overflow: hidden;
  user-select: none;
  -webkit-user-select: none;
  touch-action: none;
  cursor: pointer;
  box-shadow: 0 4px 14px rgba(194, 65, 12, 0.24), inset 0 1px 0 rgba(255, 255, 255, 0.18);
  transition: box-shadow 160ms ease, border-color 160ms ease, filter 140ms ease;
}

.hold-confirm-btn:hover:not(:disabled) {
  border-color: rgba(251, 146, 60, 0.85);
  box-shadow: 0 6px 18px rgba(220, 38, 38, 0.32), inset 0 1px 0 rgba(255, 255, 255, 0.24);
}

.hold-confirm-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
  box-shadow: none;
}

.hold-confirm-btn.holding {
  border-color: rgba(125, 211, 252, 0.85);
  box-shadow: 0 0 0 2px rgba(239, 68, 68, 0.24), 0 8px 24px rgba(220, 38, 38, 0.36);
}

.hold-confirm-btn.triggered {
  border-color: rgba(110, 231, 183, 0.9);
  background: linear-gradient(120deg, #059669, #0ea5e9);
  box-shadow: 0 0 22px rgba(52, 211, 153, 0.48);
}

/* 赤红 + 极光流光充能进度条 */
.hold-fill {
  position: absolute;
  inset: 0 auto 0 0;
  width: var(--hold-progress, 0%);
  background: linear-gradient(
    90deg,
    #dc2626 0%,
    #f97316 42%,
    #38bdf8 78%,
    #a7f3d0 100%
  );
  background-size: 200% 100%;
  animation: hold-aurora-flow 1.4s linear infinite;
  pointer-events: none;
}

.hold-edge {
  position: absolute;
  top: 0;
  right: 0;
  bottom: 0;
  width: 14px;
  background: linear-gradient(90deg, transparent, rgba(255, 255, 255, 0.85));
  opacity: 0;
  transition: opacity 120ms ease;
}

.hold-confirm-btn.holding .hold-edge {
  opacity: 1;
}

/* 蓄满 100% 迸发闪光层 */
.hold-burst {
  position: absolute;
  inset: 0;
  background: radial-gradient(circle at center, rgba(255, 255, 255, 0.92), rgba(103, 232, 249, 0.55) 48%, transparent 75%);
  opacity: 0;
  transform: scale(0.4);
  pointer-events: none;
}

.hold-confirm-btn.bursting .hold-burst {
  animation: hold-flash-burst 500ms cubic-bezier(0.16, 1, 0.3, 1) forwards;
}

.hold-content {
  position: relative;
  z-index: 1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  width: 100%;
  text-shadow: 0 1px 2px rgba(0, 0, 0, 0.28);
}

.hold-indicator {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: #fde68a;
  box-shadow: 0 0 8px rgba(253, 230, 138, 0.85);
  flex-shrink: 0;
}

.hold-confirm-btn.holding .hold-indicator {
  background: #67e8f9;
  box-shadow: 0 0 10px rgba(103, 232, 249, 0.95);
}

.hold-confirm-btn.triggered .hold-indicator {
  background: #d1fae5;
  box-shadow: 0 0 10px rgba(209, 250, 229, 0.95);
}

.hold-label {
  white-space: nowrap;
}

.hold-meta {
  font-family: var(--font-mono, monospace);
  font-size: 11px;
  padding: 1px 6px;
  border-radius: 999px;
  background: rgba(15, 23, 42, 0.28);
  color: rgba(255, 255, 255, 0.92);
  flex-shrink: 0;
}

/* 性能模式 / 减少动态效果：关闭流光与闪光动画 */
.hold-confirm-btn.instant .hold-fill,
.hold-confirm-btn.instant .hold-burst {
  animation: none !important;
}

@media (prefers-reduced-motion: reduce) {
  .hold-fill,
  .hold-burst {
    animation: none !important;
  }
}

@keyframes hold-aurora-flow {
  from { background-position: 0% 50%; }
  to { background-position: 200% 50%; }
}

@keyframes hold-flash-burst {
  0% {
    opacity: 0.95;
    transform: scale(0.45);
  }
  100% {
    opacity: 0;
    transform: scale(1.85);
  }
}
</style>
