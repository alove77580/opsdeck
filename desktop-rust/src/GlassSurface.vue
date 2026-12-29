<script setup lang="ts">
// 作者：Lethe；创建日期：2026-11-30。
// 基础材质容器；桌面端启用四档玻璃，网页端回退为普通面板。
withDefaults(defineProps<{
  material?: 'ultra-thin' | 'thin' | 'regular' | 'thick'
}>(), { material: 'regular' })
</script>

<template>
  <div class="glass panel" :data-material="material"><slot /></div>
</template>
