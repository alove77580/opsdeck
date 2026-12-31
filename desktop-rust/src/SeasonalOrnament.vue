<script setup lang="ts">
// 作者：Lethe；创建日期：2026-12-24（2026-12-26 扩展为多节日阻尼轻摆挂饰）。
// 仅在启用/窗口重新显示/切换节日时触发一次阻尼轻摆，平时零空闲重绘。
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { isPerformanceMode, onPerformanceModeChange } from './performanceMode'
import { isBackgroundInactive, onBackgroundActivityChange } from './backgroundActivity'
import { getHolidayById } from './holidayRegistry'

const props = defineProps<{
  visible: boolean
  holidayId?: string
}>()

const ornamentSrc = computed(() => {
  const def = getHolidayById(props.holidayId || 'christmas')
  return def?.assets.ornament || '/seasonal/ornament-christmas.svg'
})

const swaying = ref(false)
let resetTimer: ReturnType<typeof setTimeout> | undefined
let swayFrame: number | undefined
let stopBackgroundWatch: (() => void) | undefined
let stopPerfWatch: (() => void) | undefined

function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia('(prefers-reduced-motion: reduce)').matches
    : false
}

function shouldSway() {
  return props.visible && !isBackgroundInactive() && !isPerformanceMode() && !prefersReducedMotion()
}

function stopSway() {
  clearTimeout(resetTimer)
  if (swayFrame !== undefined) cancelAnimationFrame(swayFrame)
  swayFrame = undefined
  swaying.value = false
}

function triggerSway() {
  stopSway()
  if (!shouldSway()) return
  swayFrame = requestAnimationFrame(() => {
    swayFrame = undefined
    if (!shouldSway()) return
    swaying.value = true
    resetTimer = setTimeout(() => {
      swaying.value = false
    }, 1120)
  })
}

watch(() => [props.visible, props.holidayId], triggerSway)

onMounted(() => {
  stopBackgroundWatch = onBackgroundActivityChange(triggerSway)
  stopPerfWatch = onPerformanceModeChange(triggerSway)
  triggerSway()
})

onUnmounted(() => {
  stopSway()
  stopBackgroundWatch?.()
  stopPerfWatch?.()
})
</script>

<template>
  <div
    class="seasonal-ornament"
    :class="{ 'is-shown': visible, 'is-swaying': swaying }"
    aria-hidden="true"
  >
    <img :src="ornamentSrc" alt="" draggable="false">
  </div>
</template>

<style scoped>
.seasonal-ornament {
  position: fixed;
  top: calc(var(--desktop-height, 44px) - 3px);
  right: 16px;
  width: 38px;
  height: 76px;
  z-index: 90;
  pointer-events: none;
  user-select: none;
  transform-origin: 50% 0%;
  opacity: 0;
  transition: opacity 260ms ease;
}
.seasonal-ornament.is-shown {
  opacity: 0.96;
}
.seasonal-ornament img {
  display: block;
  width: 100%;
  height: 100%;
}
.seasonal-ornament.is-swaying {
  animation: ornament-damped-sway 1060ms ease-in-out both;
}
@keyframes ornament-damped-sway {
  0% { transform: rotate(0deg); }
  21% { transform: rotate(4.5deg); }
  49% { transform: rotate(-2.8deg); }
  75% { transform: rotate(1.2deg); }
  100% { transform: rotate(0deg); }
}
</style>
