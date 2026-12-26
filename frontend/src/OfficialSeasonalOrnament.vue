<script setup lang="ts">
// 作者：Lethe；创建日期：2026-12-24（2026-12-26 扩展为多节日阻尼轻摆挂饰）。
// 仅在启用、回到标签页或切换节日时触发一次阻尼轻摆，平时零空闲重绘。
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { isPerformanceMode } from './performanceMode'
import { getHolidayById } from './holidayRegistry'

const props = defineProps<{
  visible: boolean
  holidayId?: string
}>()

const ornamentSrc = computed(() =>
  getHolidayById(props.holidayId || 'christmas')?.assets.ornament || '/seasonal/ornament-christmas.svg'
)

const swaying = ref(false)
let resetTimer: ReturnType<typeof setTimeout> | undefined

function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia('(prefers-reduced-motion: reduce)').matches
    : false
}

function triggerSway() {
  if (!props.visible || isPerformanceMode() || prefersReducedMotion()) return
  clearTimeout(resetTimer)
  swaying.value = false
  requestAnimationFrame(() => {
    swaying.value = true
    resetTimer = setTimeout(() => {
      swaying.value = false
    }, 1120)
  })
}

function onVisibilityChange() {
  if (!document.hidden) triggerSway()
}

watch(() => [props.visible, props.holidayId], ([next]) => {
  if (next) triggerSway()
})

onMounted(() => {
  if (props.visible) triggerSway()
  document.addEventListener('visibilitychange', onVisibilityChange)
})

onUnmounted(() => {
  clearTimeout(resetTimer)
  document.removeEventListener('visibilitychange', onVisibilityChange)
})
</script>

<template>
  <div
    v-if="visible"
    class="yd-seasonal-ornament"
    :class="{ 'is-swaying': swaying }"
    aria-hidden="true"
  >
    <img :src="ornamentSrc" alt="" draggable="false">
  </div>
</template>

<style scoped>
.yd-seasonal-ornament {
  position: fixed;
  top: 62px;
  right: max(10px, calc(var(--yd-page-gutter, 24px) - 6px));
  width: 34px;
  height: 68px;
  z-index: 54;
  pointer-events: none;
  user-select: none;
  transform-origin: 50% 0%;
  opacity: 0.96;
}
.yd-seasonal-ornament img {
  display: block;
  width: 100%;
  height: 100%;
}
.yd-seasonal-ornament.is-swaying {
  animation: yd-ornament-sway 1060ms ease-in-out both;
}
@keyframes yd-ornament-sway {
  0% { transform: rotate(0deg); }
  21% { transform: rotate(4.5deg); }
  49% { transform: rotate(-2.8deg); }
  75% { transform: rotate(1.2deg); }
  100% { transform: rotate(0deg); }
}
@media (max-width: 960px) {
  .yd-seasonal-ornament {
    top: 58px;
    width: 28px;
    height: 56px;
    right: 6px;
  }
}
</style>
