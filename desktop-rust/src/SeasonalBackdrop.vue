<script setup lang="ts">
// 作者：Lethe；创建日期：2026-12-24。
// 四角羽化圣诞植物插画与 9 颗静止边缘微雪点（参考 WinShun WindowBody.qml）。
// 图片 URL 常驻挂载并仅通过透明度切换，避免切换主题或缩放时重新解码闪烁。
defineProps<{
  active: boolean
  dark: boolean
}>()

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
</script>

<template>
  <div
    class="seasonal-backdrop"
    :class="{ 'is-active': active, 'is-dark': dark }"
    aria-hidden="true"
  >
    <!-- 浅色暖冬两角水彩插画 -->
    <img
      class="sb-art sb-tr sb-light"
      src="/seasonal/bg-christmas-light-tr.png"
      alt=""
      decoding="async"
      draggable="false"
    >
    <img
      class="sb-art sb-bl sb-light"
      src="/seasonal/bg-christmas-light-bl.png"
      alt=""
      decoding="async"
      draggable="false"
    >

    <!-- 深色烘焙可可四角插画 -->
    <img
      class="sb-art sb-tl sb-dark"
      src="/seasonal/bg-christmas-dark-tl.png"
      alt=""
      decoding="async"
      draggable="false"
    >
    <img
      class="sb-art sb-tr sb-dark"
      src="/seasonal/bg-christmas-dark-tr.png"
      alt=""
      decoding="async"
      draggable="false"
    >
    <img
      class="sb-art sb-bl sb-dark"
      src="/seasonal/bg-christmas-dark-bl.png"
      alt=""
      decoding="async"
      draggable="false"
    >
    <img
      class="sb-art sb-br sb-dark"
      src="/seasonal/bg-christmas-dark-br.png"
      alt=""
      decoding="async"
      draggable="false"
    >

    <!-- 角落静止微雪点（零动画开销，不干扰文字阅读） -->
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
.sb-art {
  position: absolute;
  pointer-events: none;
  user-select: none;
  object-fit: contain;
  transition: opacity 260ms ease;
}
.sb-tr {
  top: calc(var(--desktop-height, 44px) - 8px);
  right: -8px;
  width: clamp(190px, 24vw, 310px);
  height: auto;
}
.sb-bl {
  bottom: -8px;
  left: -8px;
  width: clamp(185px, 23vw, 295px);
  height: auto;
}
.sb-tl {
  top: calc(var(--desktop-height, 44px) - 8px);
  left: -8px;
  width: clamp(135px, 16vw, 210px);
  height: auto;
}
.sb-br {
  bottom: -8px;
  right: -8px;
  width: clamp(150px, 18vw, 235px);
  height: auto;
}
.seasonal-backdrop .sb-dark { opacity: 0; }
.seasonal-backdrop .sb-light { opacity: 0.92; }
.seasonal-backdrop.is-dark .sb-light { opacity: 0; }
.seasonal-backdrop.is-dark .sb-dark { opacity: 0.80; }

.sb-dot {
  position: absolute;
  border-radius: 50%;
  background: #ffffff;
  transition: opacity 240ms ease;
}
.seasonal-backdrop.is-dark .sb-dot {
  background: #fff6e6;
}
@media (max-width: 720px) {
  .sb-tl, .sb-br { opacity: 0 !important; }
}
</style>
