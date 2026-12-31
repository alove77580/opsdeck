<script setup lang="ts">
// 作者：Lethe；创建日期：2026-12-24（2026-12-26 扩展为多节日四角氛围层）。
// - 圣诞节保留原有四角水彩松枝插画与 9 颗边缘静止微雪点；
// - 其余 6 个节日采用轻量羽化角落光晕与极简矢量纹样，零额外图片流量，不干扰文字阅读。
import { computed } from 'vue'

const props = defineProps<{
  active: boolean
  dark: boolean
  holidayId?: string
  motionActive?: boolean
}>()

const currentId = computed(() => props.holidayId || 'christmas')
const isChristmas = computed(() => currentId.value === 'christmas')

const snowDots = [
  { rx: '84%', top: '58px', bottom: '', s: 3.5, o: 0.86 },
  { rx: '91%', top: '76px', bottom: '', s: 2.5, o: 0.78 },
  { rx: '77%', top: '52px', bottom: '', s: 2.5, o: 0.70 },
  { rx: '16%', top: '56px', bottom: '', s: 2.5, o: 0.66 },
  { rx: '8%', top: '', bottom: '112px', s: 3.5, o: 0.82 },
  { rx: '18%', top: '', bottom: '52px', s: 3, o: 0.78 },
  { rx: '5%', top: '', bottom: '168px', s: 2.5, o: 0.64 },
  { rx: '94%', top: '168px', bottom: '', s: 2.5, o: 0.68 },
  { rx: '88%', top: '', bottom: '64px', s: 3, o: 0.72 },
]

// 非圣诞节日的角落极简点缀光点
const motifDots = [
  { rx: '11%', top: '68px', s: 4, o: 0.42 },
  { rx: '88%', top: '96px', s: 3, o: 0.36 },
  { rx: '9%', bottom: '86px', s: 3.5, o: 0.34 },
  { rx: '86%', bottom: '62px', s: 4, o: 0.38 },
  { rx: '19%', bottom: '132px', s: 2.5, o: 0.28 },
  { rx: '79%', top: '56px', s: 2.5, o: 0.3 },
]
</script>

<template>
  <div
    class="seasonal-backdrop"
    :class="[`is-${currentId}`, { 'is-active': active, 'is-dark': dark, 'has-motion': motionActive }]"
    aria-hidden="true"
  >
    <template v-if="isChristmas">
      <img class="sb-art sb-tr sb-light" src="/seasonal/bg-christmas-light-tr.png" alt="" decoding="async" draggable="false">
      <img class="sb-art sb-bl sb-light" src="/seasonal/bg-christmas-light-bl.png" alt="" decoding="async" draggable="false">
      <img class="sb-art sb-tl sb-dark" src="/seasonal/bg-christmas-dark-tl.png" alt="" decoding="async" draggable="false">
      <img class="sb-art sb-tr sb-dark" src="/seasonal/bg-christmas-dark-tr.png" alt="" decoding="async" draggable="false">
      <img class="sb-art sb-bl sb-dark" src="/seasonal/bg-christmas-dark-bl.png" alt="" decoding="async" draggable="false">
      <img class="sb-art sb-br sb-dark" src="/seasonal/bg-christmas-dark-br.png" alt="" decoding="async" draggable="false">
      <span
        v-for="(dot, idx) in snowDots"
        :key="idx"
        class="sb-dot"
        :style="{
          left: dot.rx,
          top: dot.top || undefined,
          bottom: dot.bottom || undefined,
          width: `${dot.s}px`,
          height: `${dot.s}px`,
          opacity: active ? dot.o * (dark ? 0.62 : 0.9) : 0,
        }"
      ></span>
    </template>

    <template v-else-if="active">
      <!-- 通用轻量角落渐变晕染 + 节日特征纹样 -->
      <div class="sb-corner-glow sb-glow-tr"></div>
      <div class="sb-corner-glow sb-glow-bl"></div>

      <!-- 中秋圆月远晕 -->
      <svg v-if="currentId === 'mid_autumn'" class="sb-motif sb-motif-tr" viewBox="0 0 220 220" fill="none">
        <circle cx="156" cy="64" r="46" fill="currentColor" opacity="0.16" />
        <circle cx="156" cy="64" r="30" fill="currentColor" opacity="0.22" />
        <path d="M52 108c0-10 9-18 20-18 4 0 8 1 12 3a15 15 0 0 1 28 3c7 1 13 6 13 12 0 7-6 12-13 12H65c-7 0-13-5-13-12Z" fill="currentColor" opacity="0.10" />
      </svg>

      <!-- 春节 / 国庆 几何窗棂角花 -->
      <svg v-else-if="currentId === 'spring_festival' || currentId === 'national_day'" class="sb-motif sb-motif-bl" viewBox="0 0 220 220" fill="none">
        <rect x="-24" y="106" width="136" height="136" rx="22" stroke="currentColor" stroke-width="1.6" opacity="0.16" transform="rotate(-12 44 174)" />
        <rect x="6" y="136" width="76" height="76" rx="14" stroke="currentColor" stroke-width="1.4" opacity="0.14" transform="rotate(-12 44 174)" />
        <circle cx="44" cy="174" r="14" stroke="currentColor" stroke-width="1.2" opacity="0.18" />
      </svg>

      <!-- 端午 竹叶斜影 -->
      <svg v-else-if="currentId === 'dragon_boat'" class="sb-motif sb-motif-tr" viewBox="0 0 220 220" fill="none">
        <path d="M188 12c-28 24-44 58-50 96 34-12 60-38 72-76l-22-20Z" fill="currentColor" opacity="0.10" />
        <path d="M138 66c-22 14-36 36-42 62 24-6 44-22 54-46l-12-16Z" fill="currentColor" opacity="0.09" />
      </svg>

      <!-- 元旦 星芒弧线 -->
      <svg v-else-if="currentId === 'new_year'" class="sb-motif sb-motif-tr" viewBox="0 0 220 220" fill="none">
        <path d="M150 28l6 18 18 6-18 6-6 18-6-18-18-6 18-6 6-18Z" fill="currentColor" opacity="0.18" />
        <path d="M98 76l3 9 9 3-9 3-3 9-3-9-9-3 9-3 3-9Z" fill="currentColor" opacity="0.14" />
        <circle cx="176" cy="104" r="48" stroke="currentColor" stroke-width="1" stroke-dasharray="4 6" opacity="0.14" />
      </svg>

      <!-- 万圣节 幽月剪影 -->
      <svg v-else-if="currentId === 'halloween'" class="sb-motif sb-motif-tr" viewBox="0 0 220 220" fill="none">
        <path d="M164 26a34 34 0 1 0 30 48 28 28 0 0 1-30-48Z" fill="currentColor" opacity="0.15" />
        <circle cx="122" cy="70" r="3" fill="currentColor" opacity="0.18" />
        <circle cx="192" cy="94" r="2.2" fill="currentColor" opacity="0.16" />
      </svg>

      <span
        v-for="(dot, idx) in motifDots"
        :key="`m-${idx}`"
        class="sb-motif-dot"
        :style="{
          left: dot.rx,
          top: dot.top || undefined,
          bottom: dot.bottom || undefined,
          width: `${dot.s}px`,
          height: `${dot.s}px`,
          opacity: dot.o * (dark ? 0.85 : 0.65),
        }"
      ></span>
    </template>
  </div>
</template>

<style scoped>
.seasonal-backdrop {
  position: fixed;
  inset: 0;
  z-index: -1;
  pointer-events: none;
  overflow: hidden;
  opacity: 0;
  transition: opacity 280ms ease;
}
.seasonal-backdrop.is-active {
  opacity: 1;
}
.seasonal-backdrop.has-motion :is(.sb-motif, .sb-motif-dot, .sb-dot) {
  visibility: hidden;
}
.sb-art {
  position: fixed;
  pointer-events: none;
  user-select: none;
  transition: opacity 260ms ease;
}
.sb-light { opacity: 0.72; }
.sb-dark { opacity: 0; }
.seasonal-backdrop.is-dark .sb-light { opacity: 0; }
.seasonal-backdrop.is-dark .sb-dark { opacity: 0.74; }
.sb-tr {
  top: calc(var(--desktop-height, 44px) - 8px);
  right: -14px;
  width: clamp(220px, 24vw, 340px);
  max-height: 44vh;
  object-fit: contain;
  mask-image: radial-gradient(ellipse 92% 92% at 88% 12%, #000 50%, transparent 96%);
  -webkit-mask-image: radial-gradient(ellipse 92% 92% at 88% 12%, #000 50%, transparent 96%);
}
.sb-bl {
  bottom: -14px;
  left: -14px;
  width: clamp(220px, 24vw, 340px);
  max-height: 44vh;
  object-fit: contain;
  mask-image: radial-gradient(ellipse 92% 92% at 12% 88%, #000 50%, transparent 96%);
  -webkit-mask-image: radial-gradient(ellipse 92% 92% at 12% 88%, #000 50%, transparent 96%);
}
.sb-tl {
  top: calc(var(--desktop-height, 44px) - 10px);
  left: -14px;
  width: clamp(190px, 20vw, 280px);
  max-height: 36vh;
  object-fit: contain;
  mask-image: radial-gradient(ellipse 92% 92% at 12% 12%, #000 46%, transparent 94%);
  -webkit-mask-image: radial-gradient(ellipse 92% 92% at 12% 12%, #000 46%, transparent 94%);
}
.sb-br {
  bottom: -14px;
  right: -14px;
  width: clamp(190px, 20vw, 280px);
  max-height: 36vh;
  object-fit: contain;
  mask-image: radial-gradient(ellipse 92% 92% at 88% 88%, #000 46%, transparent 94%);
  -webkit-mask-image: radial-gradient(ellipse 92% 92% at 88% 88%, #000 46%, transparent 94%);
}
.sb-dot {
  position: fixed;
  border-radius: 50%;
  background: #fff8ea;
  box-shadow: 0 0 6px rgb(255 244 218 / 0.8);
  transition: opacity 280ms ease;
}
.seasonal-backdrop:not(.is-dark) .sb-dot {
  background: #ffffff;
  box-shadow: 0 0 5px rgb(168 122 82 / 0.25);
}

.sb-corner-glow {
  position: fixed;
  width: 42vw;
  height: 42vw;
  max-width: 520px;
  max-height: 520px;
  border-radius: 50%;
  filter: blur(80px);
  opacity: 0.16;
}
.seasonal-backdrop.is-dark .sb-corner-glow { opacity: 0.22; }
.sb-glow-tr {
  top: -120px;
  right: -120px;
  background: var(--holiday-glow-a, var(--glass-accent));
}
.sb-glow-bl {
  bottom: -140px;
  left: -120px;
  background: var(--holiday-glow-b, var(--glass-accent));
}
.sb-motif {
  position: fixed;
  width: clamp(180px, 18vw, 240px);
  height: clamp(180px, 18vw, 240px);
  color: var(--glass-accent);
}
.sb-motif-tr {
  top: calc(var(--desktop-height, 44px) - 8px);
  right: 8px;
}
.sb-motif-bl {
  bottom: 0;
  left: 0;
}
.sb-motif-dot {
  position: fixed;
  border-radius: 50%;
  background: var(--holiday-glow-a, var(--glass-accent));
  box-shadow: 0 0 8px var(--holiday-glow-a, var(--glass-accent));
}
</style>
