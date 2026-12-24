<script setup lang="ts">
// 作者：Lethe；创建日期：2026-12-24。
// 官网圣诞暖冬四角羽化植物插画与边缘微雪点：
// 未启用时不渲染 img 节点，默认访问零额外图片流量；启用后按明暗主题淡入切换。
defineProps<{
  active: boolean
  dark: boolean
}>()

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
</script>

<template>
  <div
    v-if="active"
    class="yd-seasonal-backdrop"
    :class="{ 'is-dark': dark }"
    aria-hidden="true"
  >
    <!-- 浅色暖奶油两角水彩松枝插画 -->
    <img
      class="yd-sb-art yd-sb-tr yd-sb-light"
      src="/seasonal/bg-christmas-light-tr.png"
      alt=""
      decoding="async"
      draggable="false"
    >
    <img
      class="yd-sb-art yd-sb-bl yd-sb-light"
      src="/seasonal/bg-christmas-light-bl.png"
      alt=""
      decoding="async"
      draggable="false"
    >

    <!-- 深色烘焙可可四角水彩插画 -->
    <img
      class="yd-sb-art yd-sb-tl yd-sb-dark"
      src="/seasonal/bg-christmas-dark-tl.png"
      alt=""
      decoding="async"
      draggable="false"
    >
    <img
      class="yd-sb-art yd-sb-tr yd-sb-dark"
      src="/seasonal/bg-christmas-dark-tr.png"
      alt=""
      decoding="async"
      draggable="false"
    >
    <img
      class="yd-sb-art yd-sb-bl yd-sb-dark"
      src="/seasonal/bg-christmas-dark-bl.png"
      alt=""
      decoding="async"
      draggable="false"
    >
    <img
      class="yd-sb-art yd-sb-br yd-sb-dark"
      src="/seasonal/bg-christmas-dark-br.png"
      alt=""
      decoding="async"
      draggable="false"
    >

    <!-- 角落静止微雪点 -->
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
  </div>
</template>

<style scoped>
.yd-seasonal-backdrop {
  position: fixed;
  inset: 0;
  z-index: 0;
  pointer-events: none;
  overflow: hidden;
}
.yd-sb-art {
  position: absolute;
  pointer-events: none;
  user-select: none;
  object-fit: contain;
  transition: opacity 280ms ease;
}
.yd-sb-tr {
  top: 0;
  right: -12px;
  width: clamp(200px, 23vw, 340px);
  height: auto;
}
.yd-sb-bl {
  bottom: -10px;
  left: -10px;
  width: clamp(190px, 22vw, 320px);
  height: auto;
}
.yd-sb-tl {
  top: 0;
  left: -10px;
  width: clamp(140px, 16vw, 230px);
  height: auto;
}
.yd-sb-br {
  bottom: -10px;
  right: -10px;
  width: clamp(155px, 18vw, 250px);
  height: auto;
}
.yd-seasonal-backdrop .yd-sb-dark { opacity: 0; }
.yd-seasonal-backdrop .yd-sb-light { opacity: 0.86; }
.yd-seasonal-backdrop.is-dark .yd-sb-light { opacity: 0; }
.yd-seasonal-backdrop.is-dark .yd-sb-dark { opacity: 0.72; }

.yd-sb-dot {
  position: absolute;
  border-radius: 50%;
  background: #ffffff;
}
.yd-seasonal-backdrop.is-dark .yd-sb-dot {
  background: #fff6e6;
}
@media (max-width: 720px) {
  .yd-sb-tl, .yd-sb-br { opacity: 0 !important; }
  .yd-sb-tr, .yd-sb-bl { opacity: 0.52 !important; width: 170px; }
}
</style>
