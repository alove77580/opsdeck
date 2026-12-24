<script setup lang="ts">
// 作者：Lethe；创建日期：2026-12-24。
// 顶部右侧非交互圣诞挂饰（参考 WinShun SeasonalOrnament.qml）：
// 仅在启用/窗口重新显示时触发一次阻尼轻摆（0 -> 4.5 -> -2.8 -> 1.2 -> 0），平时零空闲重绘。
import { onMounted, onUnmounted, ref, watch } from 'vue'
import { isPerformanceMode } from './performanceMode'

const props = defineProps<{
  visible: boolean
}>()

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

watch(() => props.visible, next => {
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
    class="seasonal-ornament"
    :class="{ 'is-shown': visible, 'is-swaying': swaying }"
    aria-hidden="true"
  >
    <img src="/seasonal/ornament-christmas.svg" alt="" draggable="false">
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
@media (max-width: 780px) {
  .seasonal-ornament { width: 32px; height: 64px; right: 10px; }
}
</style>
