<!-- 作者：Lethe；创建日期：2026-12-13。 -->
<!-- 窗口最外圈 0.9 秒炫彩极光呼吸光带：监听 EDGE_AURA_EVENT，支持 aurora/success/warning/error 四色，性能模式下不播放。 -->
<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { isPerformanceMode, performanceMode } from './performanceMode'
import { EDGE_AURA_EVENT, type EdgeAuraEventDetail, type EdgeAuraTone } from './uiEffects'

const VALID_TONES: readonly EdgeAuraTone[] = ['aurora', 'success', 'warning', 'error']
const DURATION_MS = 900

const active = ref(false)
const tone = ref<EdgeAuraTone>('aurora')
const playKey = ref(0)

let hideTimer: ReturnType<typeof setTimeout> | null = null

function clearTimer() {
  if (hideTimer !== null) {
    clearTimeout(hideTimer)
    hideTimer = null
  }
}

function normalizeTone(raw: unknown): EdgeAuraTone {
  return typeof raw === 'string' && VALID_TONES.includes(raw as EdgeAuraTone)
    ? (raw as EdgeAuraTone)
    : 'aurora'
}

function onEdgeAura(event: Event) {
  if (isPerformanceMode()) return
  const detail = (event as CustomEvent<EdgeAuraEventDetail | undefined>).detail
  tone.value = normalizeTone(detail?.tone)
  playKey.value += 1
  active.value = true
  clearTimer()
  hideTimer = setTimeout(() => {
    active.value = false
    hideTimer = null
  }, DURATION_MS + 40)
}

watch(performanceMode, enabled => {
  if (enabled) {
    clearTimer()
    active.value = false
  }
})

onMounted(() => {
  if (typeof window !== 'undefined') {
    window.addEventListener(EDGE_AURA_EVENT, onEdgeAura)
  }
})

onBeforeUnmount(() => {
  clearTimer()
  if (typeof window !== 'undefined') {
    window.removeEventListener(EDGE_AURA_EVENT, onEdgeAura)
  }
})
</script>

<template>
  <Teleport to="body">
    <div
      v-if="active && !performanceMode"
      :key="playKey"
      class="edge-aura-flash"
      :class="`edge-aura-${tone}`"
      aria-hidden="true"
    >
      <div class="edge-aura-inner-glow" />
      <div class="edge-aura-border-flow" />
    </div>
  </Teleport>
</template>

<style>
@property --edge-aura-angle {
  syntax: "<angle>";
  initial-value: 0deg;
  inherits: false;
}

.edge-aura-flash {
  position: fixed;
  inset: 0;
  z-index: 99999;
  pointer-events: none;
  overflow: hidden;
  opacity: 0;
  animation: edge-aura-breathe .9s cubic-bezier(.22, 1, .36, 1) forwards;
  --ea-c1: #38bdf8;
  --ea-c2: #818cf8;
  --ea-c3: #34d399;
  --ea-c4: #c084fc;
  --ea-glow-strong: rgb(99 102 241 / .42);
  --ea-glow-soft: rgb(56 189 248 / .24);
}

.edge-aura-aurora {
  --ea-c1: #38bdf8;
  --ea-c2: #818cf8;
  --ea-c3: #34d399;
  --ea-c4: #c084fc;
  --ea-glow-strong: rgb(99 102 241 / .42);
  --ea-glow-soft: rgb(56 189 248 / .24);
}

.edge-aura-success {
  --ea-c1: #10b981;
  --ea-c2: #34d399;
  --ea-c3: #38bdf8;
  --ea-c4: #059669;
  --ea-glow-strong: rgb(16 185 129 / .44);
  --ea-glow-soft: rgb(52 211 153 / .24);
}

.edge-aura-warning {
  --ea-c1: #f59e0b;
  --ea-c2: #fbbf24;
  --ea-c3: #fb923c;
  --ea-c4: #f97316;
  --ea-glow-strong: rgb(245 158 11 / .44);
  --ea-glow-soft: rgb(251 191 36 / .24);
}

.edge-aura-error {
  --ea-c1: #f43f5e;
  --ea-c2: #fb7185;
  --ea-c3: #f97316;
  --ea-c4: #e11d48;
  --ea-glow-strong: rgb(244 63 94 / .44);
  --ea-glow-soft: rgb(251 113 133 / .24);
}

/* 窗口边缘多层内发光 */
.edge-aura-inner-glow {
  position: absolute;
  inset: 0;
  box-shadow:
    inset 0 0 18px 2px var(--ea-glow-strong),
    inset 0 0 54px 6px var(--ea-glow-soft);
}

/* 最外圈旋转流光边框 */
.edge-aura-border-flow {
  position: absolute;
  inset: 0;
  padding: 3px;
  background: conic-gradient(
    from var(--edge-aura-angle),
    var(--ea-c1),
    var(--ea-c2),
    var(--ea-c3),
    var(--ea-c4),
    var(--ea-c1)
  );
  -webkit-mask: linear-gradient(#000 0 0) content-box, linear-gradient(#000 0 0);
  -webkit-mask-composite: xor;
  mask: linear-gradient(#000 0 0) content-box, linear-gradient(#000 0 0);
  mask-composite: exclude;
  animation: edge-aura-spin .9s linear forwards;
}

@keyframes edge-aura-breathe {
  0% {
    opacity: 0;
  }
  18% {
    opacity: 1;
  }
  62% {
    opacity: .84;
  }
  100% {
    opacity: 0;
  }
}

@keyframes edge-aura-spin {
  0% {
    --edge-aura-angle: 0deg;
  }
  100% {
    --edge-aura-angle: 260deg;
  }
}

@media (prefers-reduced-motion: reduce) {
  .edge-aura-flash {
    display: none;
  }
}
</style>
