<script setup lang="ts">
// 作者：Lethe；创建日期：2026-12-24（2026-12-26 扩展为多节日四角氛围层）。
// - 圣诞节保留原有四角水彩松枝插画与边缘静止微雪点（未启用时零流量）；
// - 其余 6 个节日使用极简羽化渐变光晕与矢量纹样。
import { computed } from 'vue'

const props = defineProps<{
  active: boolean
  dark: boolean
  holidayId?: string
}>()

const currentId = computed(() => props.holidayId || 'christmas')
const isChristmas = computed(() => currentId.value === 'christmas')

const snowDots = [
  { rx: '84%', top: '86px', bottom: '', s: 3.5, o: 0.86 },
  { rx: '91%', top: '112px', bottom: '', s: 2.5, o: 0.78 },
  { rx: '77%', top: '76px', bottom: '', s: 2.5, o: 0.68 },
  { rx: '15%', top: '92px', bottom: '', s: 2.5, o: 0.66 },
  { rx: '7%', top: '', bottom: '124px', s: 3.5, o: 0.82 },
  { rx: '18%', top: '', bottom: '58px', s: 3, o: 0.78 },
  { rx: '4%', top: '', bottom: '190px', s: 2.5, o: 0.62 },
  { rx: '94%', top: '196px', bottom: '', s: 2.5, o: 0.68 },
  { rx: '88%', top: '', bottom: '72px', s: 3, o: 0.72 },
]

const motifDots = [
  { rx: '12%', top: '98px', s: 4, o: 0.42 },
  { rx: '89%', top: '126px', s: 3, o: 0.36 },
  { rx: '8%', bottom: '110px', s: 3.5, o: 0.34 },
  { rx: '86%', bottom: '86px', s: 4, o: 0.38 },
  { rx: '19%', bottom: '162px', s: 2.5, o: 0.28 },
  { rx: '78%', top: '72px', s: 2.5, o: 0.3 },
]
</script>

<template>
  <div
    v-if="active"
    class="yd-seasonal-backdrop"
    :class="[`is-${currentId}`, { 'is-dark': dark }]"
    aria-hidden="true"
  >
    <template v-if="isChristmas">
      <img class="yd-sb-art yd-sb-tr yd-sb-light" src="/seasonal/bg-christmas-light-tr.png" alt="" decoding="async" draggable="false">
      <img class="yd-sb-art yd-sb-bl yd-sb-light" src="/seasonal/bg-christmas-light-bl.png" alt="" decoding="async" draggable="false">
      <img class="yd-sb-art yd-sb-tl yd-sb-dark" src="/seasonal/bg-christmas-dark-tl.png" alt="" decoding="async" draggable="false">
      <img class="yd-sb-art yd-sb-tr yd-sb-dark" src="/seasonal/bg-christmas-dark-tr.png" alt="" decoding="async" draggable="false">
      <img class="yd-sb-art yd-sb-bl yd-sb-dark" src="/seasonal/bg-christmas-dark-bl.png" alt="" decoding="async" draggable="false">
      <img class="yd-sb-art yd-sb-br yd-sb-dark" src="/seasonal/bg-christmas-dark-br.png" alt="" decoding="async" draggable="false">
      <span
        v-for="(dot, idx) in snowDots"
        :key="idx"
        class="yd-sb-dot"
        :style="{
          left: dot.rx,
          top: dot.top || undefined,
          bottom: dot.bottom || undefined,
          width: `${dot.s}px`,
          height: `${dot.s}px`,
          opacity: dot.o * (dark ? 0.58 : 0.88),
        }"
      ></span>
    </template>

    <template v-else>
      <div class="yd-sb-corner yd-sb-corner-tr"></div>
      <div class="yd-sb-corner yd-sb-corner-bl"></div>

      <svg v-if="currentId === 'mid_autumn'" class="yd-sb-motif yd-sb-motif-tr" viewBox="0 0 220 220" fill="none">
        <circle cx="156" cy="64" r="46" fill="currentColor" opacity="0.16" />
        <circle cx="156" cy="64" r="30" fill="currentColor" opacity="0.22" />
        <path d="M52 108c0-10 9-18 20-18 4 0 8 1 12 3a15 15 0 0 1 28 3c7 1 13 6 13 12 0 7-6 12-13 12H65c-7 0-13-5-13-12Z" fill="currentColor" opacity="0.10" />
      </svg>

      <svg v-else-if="currentId === 'spring_festival' || currentId === 'national_day'" class="yd-sb-motif yd-sb-motif-bl" viewBox="0 0 220 220" fill="none">
        <rect x="-24" y="106" width="136" height="136" rx="22" stroke="currentColor" stroke-width="1.6" opacity="0.16" transform="rotate(-12 44 174)" />
        <rect x="6" y="136" width="76" height="76" rx="14" stroke="currentColor" stroke-width="1.4" opacity="0.14" transform="rotate(-12 44 174)" />
        <circle cx="44" cy="174" r="14" stroke="currentColor" stroke-width="1.2" opacity="0.18" />
      </svg>

      <svg v-else-if="currentId === 'dragon_boat'" class="yd-sb-motif yd-sb-motif-tr" viewBox="0 0 220 220" fill="none">
        <path d="M188 12c-28 24-44 58-50 96 34-12 60-38 72-76l-22-20Z" fill="currentColor" opacity="0.10" />
        <path d="M138 66c-22 14-36 36-42 62 24-6 44-22 54-46l-12-16Z" fill="currentColor" opacity="0.09" />
      </svg>

      <svg v-else-if="currentId === 'new_year'" class="yd-sb-motif yd-sb-motif-tr" viewBox="0 0 220 220" fill="none">
        <path d="M150 28l6 18 18 6-18 6-6 18-6-18-18-6 18-6 6-18Z" fill="currentColor" opacity="0.18" />
        <path d="M98 76l3 9 9 3-9 3-3 9-3-9-9-3 9-3 3-9Z" fill="currentColor" opacity="0.14" />
        <circle cx="176" cy="104" r="48" stroke="currentColor" stroke-width="1" stroke-dasharray="4 6" opacity="0.14" />
      </svg>

      <svg v-else-if="currentId === 'halloween'" class="yd-sb-motif yd-sb-motif-tr" viewBox="0 0 220 220" fill="none">
        <path d="M164 26a34 34 0 1 0 30 48 28 28 0 0 1-30-48Z" fill="currentColor" opacity="0.15" />
        <circle cx="122" cy="70" r="3" fill="currentColor" opacity="0.18" />
        <circle cx="192" cy="94" r="2.2" fill="currentColor" opacity="0.16" />
      </svg>

      <span
        v-for="(dot, idx) in motifDots"
        :key="`m-${idx}`"
        class="yd-sb-motif-dot"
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
.yd-seasonal-backdrop {
  position: fixed;
  inset: 0;
  z-index: 0;
  pointer-events: none;
  overflow: hidden;
  color: var(--accent, #265e42);
}
.yd-sb-art {
  position: absolute;
  pointer-events: none;
  user-select: none;
  object-fit: contain;
  transition: opacity 280ms ease;
}
.yd-sb-tr { top: 0; right: -12px; width: clamp(200px, 23vw, 340px); height: auto; }
.yd-sb-bl { bottom: -10px; left: -10px; width: clamp(190px, 22vw, 320px); height: auto; }
.yd-sb-tl { top: 0; left: -10px; width: clamp(140px, 16vw, 230px); height: auto; }
.yd-sb-br { bottom: -10px; right: -10px; width: clamp(155px, 18vw, 250px); height: auto; }
.yd-seasonal-backdrop .yd-sb-dark { opacity: 0; }
.yd-seasonal-backdrop .yd-sb-light { opacity: 0.86; }
.yd-seasonal-backdrop.is-dark .yd-sb-light { opacity: 0; }
.yd-seasonal-backdrop.is-dark .yd-sb-dark { opacity: 0.72; }
.yd-sb-dot {
  position: absolute;
  border-radius: 50%;
  background: #ffffff;
}
.yd-seasonal-backdrop.is-dark .yd-sb-dot { background: #fff6e6; }
.yd-sb-corner {
  position: absolute;
  width: clamp(260px, 32vw, 480px);
  height: clamp(260px, 32vw, 480px);
  border-radius: 50%;
  opacity: 0.22;
}
.yd-seasonal-backdrop.is-dark .yd-sb-corner { opacity: 0.3; }
.yd-sb-corner-tr { top: -140px; right: -120px; background: radial-gradient(circle, var(--holiday-glow-a, var(--accent)) 0%, transparent 70%); }
.yd-sb-corner-bl { bottom: -140px; left: -120px; background: radial-gradient(circle, var(--holiday-glow-b, var(--accent-2)) 0%, transparent 70%); }
.yd-sb-motif {
  position: absolute;
  width: clamp(180px, 22vw, 280px);
  height: auto;
  pointer-events: none;
  color: var(--accent);
}
.yd-sb-motif-tr { top: 20px; right: 10px; }
.yd-sb-motif-bl { bottom: -18px; left: -14px; }
.yd-sb-motif-dot {
  position: absolute;
  border-radius: 50%;
  background: var(--accent-2, var(--accent));
}
@media (max-width: 720px) {
  .yd-sb-tl, .yd-sb-br { opacity: 0 !important; }
  .yd-sb-tr, .yd-sb-bl { opacity: 0.52 !important; width: 170px; }
  .yd-sb-motif { opacity: 0.55; width: 140px; }
}
</style>
