<script setup lang="ts">
// 作者：Lethe；创建日期：2026-11-09。
// 名称使用稳定哈希分配颜色，相同名称在列表、看板和详情中保持一致。
import { computed } from 'vue'
const props = defineProps<{ name?: string }>()
const text = computed(() => props.name?.trim() || '')
const color = computed(() => {
  let hash = 0
  for (const char of text.value) hash = (Math.imul(hash, 31) + char.codePointAt(0)!) >>> 0
  return hash % 6
})
</script>
<template><span class="work-project-tag" :class="text ? `name-color-${color}` : 'name-empty'" :title="text || '项目名称尚未填写'">{{ text || '未填写' }}</span></template>
<style scoped>
.work-project-tag{display:inline-block;align-self:flex-start;max-width:180px;padding:3px 8px;border:1px solid transparent;border-radius:var(--radius);font-size:12px;font-weight:500;line-height:1.5;white-space:normal;overflow-wrap:anywhere;text-align:left}
.name-color-0{color:#315baf;background:#edf2fd;border-color:#d8e3fb}
.name-color-1{color:#7350a2;background:#f4effb;border-color:#e7ddf5}
.name-color-2{color:#22715f;background:#eaf6f1;border-color:#cfeadf}
.name-color-3{color:#8a611a;background:#fcf5e7;border-color:#f1e2bf}
.name-color-4{color:#a14772;background:#fbeef4;border-color:#f1d8e4}
.name-color-5{color:#246b83;background:#eaf5fa;border-color:#cfe7f1}
.name-empty{color:var(--text-3);background:var(--surface-2);border-color:var(--border)}
</style>
