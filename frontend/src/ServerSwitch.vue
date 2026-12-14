<script setup lang="ts">
// 作者：Lethe；创建日期：2026-10-16（2026-12-13 重构状态机与流光视觉）。
// 使用确定性定时器推进 covered / finished，彻底消除性能模式、降低动效或远程桌面下
// CSS transitionend 丢失导致遮罩卡死与工作区 inert 锁死的缺陷。
import { nextTick, onBeforeUnmount, ref, watch } from 'vue'
import Icon from './Icon.vue'
import { isPerformanceMode } from './performanceMode'
import { triggerEdgeAura } from './uiEffects'
import type { Server } from './types'

const props = defineProps<{ open: boolean; server: Server | null; from?: Server | null }>()
const emit = defineEmits<{ covered: []; finished: [] }>()

const origin = ref<Server | null>(null)
const hold = ref(420)
const runKey = ref(0)

let previousFocus: HTMLElement | null = null
let previousOverflow: string | undefined
let holdTimer: ReturnType<typeof setTimeout> | undefined
let leaveFallbackTimer: ReturnType<typeof setTimeout> | undefined
let coveredEmitted = false
let finishedEmitted = true

function clearTimers() {
  if (holdTimer !== undefined) { clearTimeout(holdTimer); holdTimer = undefined }
  if (leaveFallbackTimer !== undefined) { clearTimeout(leaveFallbackTimer); leaveFallbackTimer = undefined }
}

function unlockScroll() {
  if (previousOverflow !== undefined) {
    document.body.style.overflow = previousOverflow
    previousOverflow = undefined
  }
}

function isReducedMotion() {
  return (
    isPerformanceMode() ||
    document.documentElement.dataset.rustGlass === 'reduced' ||
    document.documentElement.dataset.glassQuality === 'off' ||
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  )
}

function emitCoveredOnce() {
  if (coveredEmitted) return
  coveredEmitted = true
  emit('covered')
}

async function emitFinishedOnce() {
  if (finishedEmitted) return
  finishedEmitted = true
  clearTimers()
  unlockScroll()
  emit('finished')
  // 父工作区解除 inert 后再归还焦点，键盘可继续切换服务器。
  await nextTick()
  if (previousFocus?.isConnected) previousFocus.focus({ preventScroll: true })
  previousFocus = null
}

function skipNow() {
  if (!props.open) return
  clearTimers()
  emitCoveredOnce()
}

watch(() => props.open, open => {
  clearTimers()
  if (open) {
    coveredEmitted = false
    finishedEmitted = false
    runKey.value += 1
    origin.value = props.from && props.from.id !== props.server?.id ? { ...props.from } : null
    const reduced = isReducedMotion()
    const isProd = !!props.server?.production
    // 普通环境干脆利落（420ms，减少动效下 120ms）；生产环境保留 1050ms 警示停留。
    hold.value = isProd ? (reduced ? 700 : 1050) : (reduced ? 120 : 420)
    previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null
    previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    if (isProd) triggerEdgeAura('warning')
    const enterDelay = reduced ? 0 : 140
    holdTimer = setTimeout(() => {
      holdTimer = undefined
      if (props.open) emitCoveredOnce()
    }, enterDelay + hold.value)
  } else {
    // 无论 CSS transitionend 是否触发，均确保在 240ms 内解除工作区锁定。
    leaveFallbackTimer = setTimeout(() => {
      void emitFinishedOnce()
    }, isReducedMotion() ? 20 : 240)
  }
}, { flush: 'sync' })

function afterLeave() {
  void emitFinishedOnce()
}

onBeforeUnmount(() => {
  clearTimers()
  unlockScroll()
  if (!finishedEmitted) {
    finishedEmitted = true
    emit('finished')
  }
})
</script>

<template>
  <Teleport to="body">
    <Transition name="server-switch" @after-leave="afterLeave">
      <div
        v-if="open"
        :key="runKey"
        class="server-switch"
        :class="{ 'is-production': server?.production }"
        :style="{ '--hold': hold + 'ms' }"
        role="status"
        aria-live="polite"
        aria-atomic="true"
        @click.self="skipNow"
      >
        <div class="server-switch-shell">
          <span class="server-switch-border" aria-hidden="true"></span>
          <span class="server-switch-glow" aria-hidden="true"></span>
          <div class="server-switch-body">
            <div class="server-switch-symbol" aria-hidden="true"><Icon name="server" :size="22" /></div>
            <p class="server-switch-label">{{ server ? '正在切换目标环境' : '返回服务器选择' }}</p>
            <div class="server-switch-route">
              <template v-if="origin">
                <span class="server-switch-from">{{ origin.name }}</span>
                <Icon class="server-switch-arrow" name="arrow" :size="18" />
              </template>
              <strong class="server-switch-to">{{ server?.name || '选择服务器' }}</strong>
            </div>
            <p v-if="server" class="server-switch-meta">
              <code>{{ server.username }}@{{ server.host }}:{{ server.port }}</code>
              <span class="server-switch-tag">{{ server.production ? '生产环境' : server.readOnly ? '只读' : '可发布' }}</span>
            </p>
            <p v-if="server?.production" class="server-switch-warning">
              <Icon name="shield" :size="15" />
              <span>即将进入生产环境，请留意后续操作的目标与影响范围</span>
            </p>
            <div class="server-switch-progress" aria-hidden="true"><span></span></div>
          </div>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>

<style scoped>
@property --switch-aura-angle {
  syntax: '<angle>';
  inherits: false;
  initial-value: 0deg;
}

@keyframes switchAuraSpin {
  from { --switch-aura-angle: 0deg; }
  to { --switch-aura-angle: 360deg; }
}

.server-switch {
  --switch-enter: 160ms;
  --sw-c1: #38bdf8;
  --sw-c2: #6366f1;
  --sw-c3: #22d3ee;
  --sw-c4: #34d399;
  position: fixed;
  inset: 0;
  z-index: 9300;
  display: grid;
  place-items: center;
  padding: 24px;
  background: rgb(9 10 14 / .66);
  backdrop-filter: blur(10px);
  -webkit-backdrop-filter: blur(10px);
  color: var(--text-1);
  overscroll-behavior: none;
}

.server-switch.is-production {
  --sw-c1: #fb923c;
  --sw-c2: #ef4444;
  --sw-c3: #fbbf24;
  --sw-c4: #f97316;
}

.server-switch-shell {
  position: relative;
  width: min(100%, 440px);
  border-radius: 22px;
  padding: 1.5px;
  isolation: isolate;
}

.server-switch-border {
  position: absolute;
  inset: 0;
  border-radius: inherit;
  background: conic-gradient(from var(--switch-aura-angle), var(--sw-c1), var(--sw-c2), var(--sw-c3), var(--sw-c4), var(--sw-c1));
  animation: switchAuraSpin 3.6s linear infinite;
  z-index: -1;
  pointer-events: none;
}

.server-switch-glow {
  position: absolute;
  inset: -4px;
  border-radius: 26px;
  background: conic-gradient(from var(--switch-aura-angle), var(--sw-c1), var(--sw-c2), var(--sw-c3), var(--sw-c4), var(--sw-c1));
  filter: blur(18px);
  opacity: .3;
  animation: switchAuraSpin 3.6s linear infinite;
  z-index: -2;
  pointer-events: none;
}

.server-switch-body {
  padding: 28px;
  border-radius: 20.5px;
  background: var(--surface);
  box-shadow: var(--shadow-modal);
  text-align: center;
}

.server-switch-symbol {
  display: grid;
  place-items: center;
  width: 48px;
  height: 48px;
  margin: 0 auto 16px;
  border-radius: 15px;
  background: var(--accent-soft);
  color: var(--accent);
}

.server-switch-label {
  margin: 0 0 14px;
  font-size: 12px;
  color: var(--text-3);
  letter-spacing: .5px;
}

.server-switch-route {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 10px;
  flex-wrap: wrap;
  margin-bottom: 14px;
}

.server-switch-from {
  font-size: 13px;
  color: var(--text-3);
  overflow-wrap: anywhere;
  max-width: 100%;
}

.server-switch-arrow {
  color: var(--text-3);
  flex-shrink: 0;
}

.server-switch-to {
  font-size: 22px;
  font-weight: 600;
  color: var(--text-1);
  overflow-wrap: anywhere;
  line-height: 1.4;
  max-width: 100%;
}

.server-switch-meta {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 10px;
  flex-wrap: wrap;
  margin: 0;
}

.server-switch-meta code {
  font-size: 12px;
  color: var(--text-2);
  overflow-wrap: anywhere;
  max-width: 100%;
}

.server-switch-tag {
  font-size: 11px;
  line-height: 22px;
  padding: 0 9px;
  border-radius: 999px;
  background: var(--surface-2);
  color: var(--text-2);
}

.server-switch-warning {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  margin: 18px 0 0;
  padding: 11px 12px;
  border-radius: 12px;
  font-size: 12px;
  line-height: 1.65;
  text-align: left;
  color: var(--prod);
  background: var(--prod-bg);
}

.server-switch-warning svg {
  flex-shrink: 0;
  margin-top: 2px;
}

.server-switch-progress {
  width: 100%;
  height: 3px;
  margin: 22px auto 0;
  border-radius: 3px;
  background: var(--surface-3);
  overflow: hidden;
}

.server-switch-progress span {
  display: block;
  height: 100%;
  background: linear-gradient(90deg, var(--sw-c1), var(--sw-c2), var(--sw-c3));
  transform-origin: left;
  animation: server-switch-progress var(--hold) linear var(--switch-enter) both;
}

@keyframes server-switch-progress {
  from { transform: scaleX(0); }
  to { transform: scaleX(1); }
}

.is-production .server-switch-symbol,
.is-production .server-switch-tag {
  background: var(--prod-bg);
  color: var(--prod);
}

.server-switch-enter-active {
  transition: opacity var(--switch-enter) cubic-bezier(.22, 1, .36, 1);
}

.server-switch-leave-active {
  transition: opacity 150ms ease-out;
}

.server-switch-enter-active .server-switch-shell,
.server-switch-leave-active .server-switch-shell {
  transition: transform var(--switch-enter) cubic-bezier(.22, 1, .36, 1);
}

.server-switch-enter-from,
.server-switch-leave-to {
  opacity: 0;
}

.server-switch-enter-from .server-switch-shell,
.server-switch-leave-to .server-switch-shell {
  transform: translateY(8px) scale(.97);
}

@media (max-width: 760px) {
  .server-switch { padding: 16px; }
  .server-switch-body { padding: 24px; }
  .server-switch-to { font-size: 20px; }
}

@media (prefers-reduced-motion: reduce) {
  .server-switch-border,
  .server-switch-glow { animation: none; }
  .server-switch-enter-active,
  .server-switch-leave-active { transition: opacity 100ms linear; }
  .server-switch-enter-from .server-switch-shell,
  .server-switch-leave-to .server-switch-shell { transform: none; }
  .server-switch-progress span { animation: none; transform: scaleX(1); }
}
</style>
