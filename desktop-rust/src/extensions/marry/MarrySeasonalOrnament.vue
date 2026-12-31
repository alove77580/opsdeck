<script setup lang="ts">
// 作者：Lethe；创建日期：2026-12-31。
// 按需懒加载的 marry 挂饰扩展（含 @dybot 粒子 18 → 8 降载优化）。
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { isPerformanceMode, onPerformanceModeChange } from '../../performanceMode'
import { isBackgroundInactive, onBackgroundActivityChange } from '../../backgroundActivity'
import { getHolidayById } from '../../holidayRegistry'

const props = defineProps<{
  visible: boolean
  holidayId?: string
}>()

const ornamentSrc = computed(() => {
  const def = getHolidayById(props.holidayId || 'christmas')
  return def?.assets.ornament || '/seasonal/ornament-christmas.svg'
})

const ornamentParticles = Array.from({ length: 8 }, (_, index) => {
  const duration = 4.2 + index % 5 * 0.45
  const drift = (index % 2 ? -1 : 1) * (8 + index % 4 * 4)
  return {
    '--star-origin-x': `${-32 + (index * 17 % 47)}px`,
    '--star-origin-y': `${index % 4 * 7}px`,
    '--star-drift': `${drift}px`,
    '--star-mid-drift': `${drift * 0.35 - 5}px`,
    '--star-distance': `${100 + index % 5 * 17}px`,
    '--star-mid-distance': `${(100 + index % 5 * 17) * 0.48}px`,
    '--star-duration': `${duration}s`,
    '--star-delay': `${-index * 0.73}s`,
    '--star-size': `${5 + index % 4 * 2}px`,
    '--star-twinkle': `${1.1 + index % 4 * 0.23}s`,
    '--star-spin': `${index % 2 ? 55 : -65}deg`,
  }
})
const motionAllowed = ref(false)
let stopPerformance: (() => void) | undefined
let stopActivity: (() => void) | undefined

function syncMotion(): void {
  motionAllowed.value = !isPerformanceMode() && !isBackgroundInactive()
}

onMounted(() => {
  syncMotion()
  stopPerformance = onPerformanceModeChange(syncMotion)
  stopActivity = onBackgroundActivityChange(syncMotion)
})

onUnmounted(() => {
  stopPerformance?.()
  stopActivity?.()
})
</script>

<template>
  <div
    class="seasonal-ornament"
    :class="{ 'is-shown': visible, 'is-animated': visible && motionAllowed }"
    :data-holiday="holidayId || 'christmas'"
    aria-hidden="true"
  >
    <div class="ornament-effects">
      <span v-for="(particle, index) in ornamentParticles" :key="index"
        class="ornament-particle" :class="{ 'is-spark': index % 3 === 0 }" :style="particle"><i></i></span>
    </div>
    <div class="ornament-body">
      <img :src="ornamentSrc" alt="" draggable="false">
      <span class="ornament-sheen" :style="{ maskImage: `url(${ornamentSrc})`, WebkitMaskImage: `url(${ornamentSrc})` }"></span>
      <span v-for="index in 3" :key="index" class="ornament-glint" :class="`glint-${index}`"></span>
    </div>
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
.ornament-body {
  position: relative;
  width: 100%;
  height: 100%;
  transform-origin: 50% 22%;
}
.ornament-sheen {
  position: absolute;
  inset: 0;
  background: linear-gradient(115deg, transparent 36%, rgb(255 250 222 / 0.65) 46%, transparent 56%);
  background-size: 350% 100%;
  background-position: 100% 0;
  mask-size: 100% 100%;
  -webkit-mask-size: 100% 100%;
  opacity: 0;
}
.ornament-glint {
  position: absolute;
  width: 9px;
  height: 9px;
  opacity: 0;
  color: var(--ornament-light);
  filter: drop-shadow(0 0 3px rgb(255 230 174 / 0.5));
}
.ornament-glint::before,
.ornament-glint::after {
  content: '';
  position: absolute;
  inset: 0;
  margin: auto;
  border-radius: 50%;
  background: currentColor;
}
.ornament-glint::before { width: 1px; height: 100%; }
.ornament-glint::after { width: 100%; height: 1px; }
.glint-1 { top: 35%; left: 6%; }
.glint-2 { top: 67%; right: 0; }
.glint-3 { bottom: 6%; left: 30%; width: 5px; height: 5px; }
.seasonal-ornament {
  --sway-duration: 4.8s;
  --ornament-light: #e5b963;
  --ornament-glow: rgb(226 174 76 / 0.3);
  --ornament-secondary: #cf7b7f;
  animation: ornament-breeze var(--sway-duration) ease-in-out infinite;
}
.seasonal-ornament[data-holiday="halloween"] { --sway-duration: 4.6s; }
.seasonal-ornament[data-holiday="mid_autumn"] { --sway-duration: 7s; }
.seasonal-ornament[data-holiday="dragon_boat"] { --sway-duration: 6.3s; }
.ornament-body { animation: ornament-counter-sway 2.9s ease-in-out infinite; }
.ornament-sheen { animation: ornament-reflection 5.6s ease-in-out infinite; }
.ornament-glint { animation: ornament-twinkle 3.6s ease-in-out infinite; }
.glint-2 { animation-delay: -1.8s; }
.glint-3 { animation-delay: -3.3s; }
.seasonal-ornament[data-holiday="dragon_boat"] {
  --ornament-light: #87b984;
  --ornament-glow: rgb(123 189 140 / 0.28);
  --ornament-secondary: #d1cb7a;
}
.seasonal-ornament[data-holiday="halloween"] {
  --ornament-light: #b599dc;
  --ornament-glow: rgb(173 137 213 / 0.3);
  --ornament-secondary: #e4a15f;
}
.seasonal-ornament[data-holiday="christmas"] {
  --ornament-light: #93bcc9;
  --ornament-glow: rgb(131 187 206 / 0.28);
  --ornament-secondary: #e7bb73;
}
.ornament-effects {
  position: absolute;
  inset: 0;
  opacity: 0;
  transition: opacity 260ms ease;
}
.is-animated .ornament-effects { opacity: 1; }
.ornament-particle {
  position: absolute;
  left: calc(50% + var(--star-origin-x));
  top: calc(65% + var(--star-origin-y));
  width: var(--star-size);
  height: var(--star-size);
  opacity: 0;
  color: var(--ornament-light);
  animation: ornament-star-fall var(--star-duration) linear infinite;
  animation-delay: var(--star-delay);
}
.ornament-particle:nth-child(even) { color: var(--ornament-secondary); }
.ornament-particle i {
  display: block;
  width: 100%;
  height: 100%;
  position: relative;
  filter: drop-shadow(0 0 2px currentColor) drop-shadow(0 0 4px var(--ornament-glow));
  animation: ornament-star-shimmer var(--star-twinkle) ease-in-out infinite;
  animation-delay: var(--star-delay);
}
.ornament-particle i::before {
  content: '';
  position: absolute;
  inset: 0;
  background: radial-gradient(circle, #fffef6 0% 18%, #fff0ca 35%, currentColor 75%);
  clip-path: polygon(50% 0%, 61% 34%, 98% 35%, 69% 57%, 79% 94%, 50% 72%, 21% 94%, 31% 57%, 2% 35%, 39% 34%);
}
.ornament-particle.is-spark i::before {
  clip-path: polygon(50% 0%, 60% 39%, 100% 50%, 60% 61%, 50% 100%, 40% 61%, 0% 50%, 40% 39%);
}
.ornament-particle i::after {
  content: '';
  position: absolute;
  left: 42%;
  top: 42%;
  width: 2px;
  height: 2px;
  border-radius: 50%;
  background: #fffef8;
  box-shadow: 0 0 4px #fff6da;
}
.ornament-particle::after {
  content: '';
  position: absolute;
  bottom: 80%;
  left: 50%;
  width: 1px;
  height: 12px;
  background: linear-gradient(transparent, currentColor);
  opacity: 0.35;
  transform-origin: bottom;
  transform: rotate(-8deg);
}
@keyframes ornament-star-fall {
  0% { transform: translate(0, -6px) scale(0.45); opacity: 0; }
  12% { opacity: 0.95; }
  30% { opacity: 0.9; }
  48% {
    transform: translate(var(--star-mid-drift), var(--star-mid-distance)) scale(0.9);
    opacity: 0.65;
  }
  72% { opacity: 0.3; }
  92%, 100% {
    transform: translate(var(--star-drift), var(--star-distance)) scale(0.25);
    opacity: 0;
  }
}
@keyframes ornament-star-shimmer {
  0%, 100% { opacity: 0.65; transform: rotate(0deg) scale(0.85); }
  45% { opacity: 1; transform: rotate(22deg) scale(1.15); }
  75% { opacity: 0.78; transform: rotate(var(--star-spin)) scale(0.95); }
}
.seasonal-ornament:not(.is-animated),
.seasonal-ornament:not(.is-animated) * {
  animation-play-state: paused;
}
@keyframes ornament-breeze {
  0%, 100% { transform: rotate(-7deg); }
  28% { transform: rotate(6deg); }
  52% { transform: rotate(-4deg); }
  78% { transform: rotate(7.5deg); }
}
@keyframes ornament-counter-sway {
  0%, 100% { transform: rotate(2.8deg) translateY(0); }
  50% { transform: rotate(-3.2deg) translateY(3px); }
}
@keyframes ornament-reflection {
  0%, 42% { background-position: 100% 0; opacity: 0; }
  48% { opacity: 0.5; }
  65% { background-position: 0% 0; opacity: 0; }
  100% { background-position: 0% 0; opacity: 0; }
}
@keyframes ornament-twinkle {
  0%, 55%, 100% { opacity: 0; transform: scale(0.4) rotate(-15deg); }
  70% { opacity: 0.9; transform: scale(1.15) rotate(10deg); }
  85% { opacity: 0; transform: scale(0.6) rotate(25deg); }
}
@media (prefers-reduced-motion: reduce) {
  .seasonal-ornament,
  .seasonal-ornament * { animation: none; }
  .seasonal-ornament .ornament-effects { opacity: 0; }
}
</style>
