<script setup lang="ts">
// 作者：Lethe；创建日期：2026-10-28。
import { computed, ref, watch } from 'vue'
import { DEFAULT_PAGE_SIZES } from './usePagination'

const props = withDefaults(defineProps<{ page: number; pageSize: number; total: number; label: string; disabled?: boolean; sizes?: readonly number[] }>(), { disabled: false, sizes: () => DEFAULT_PAGE_SIZES })
const emit = defineEmits<{ 'update:page': [value: number]; 'update:pageSize': [value: number] }>()
const count = computed(() => Math.max(1, Math.ceil(props.total / props.pageSize)))
const jump = ref(props.page)
watch(() => props.page, value => { jump.value = value })
const pages = computed(() => {
  const values = new Set([1, count.value])
  const start = Math.max(1, Math.min(props.page - 1, count.value - 4))
  for (let value = start; value <= Math.min(count.value, start + 4); value++) values.add(value)
  const result: (number | string)[] = []
  for (const value of [...values].sort((a, b) => a - b)) {
    const last = result.at(-1)
    if (typeof last === 'number' && value - last > 1) result.push('…')
    result.push(value)
  }
  return result
})
function go(value: number) {
  if (props.disabled) return
  const target = Math.max(1, Math.min(count.value, Math.trunc(Number(value)) || 1))
  jump.value = target
  emit('update:page', target)
}
</script>

<template>
  <nav class="pagination" :aria-label="label + '分页'">
    <span class="pagination-summary" aria-live="polite">共 {{ total }} 条 · 第 {{ page }}/{{ count }} 页<span v-if="total"> · {{ (page - 1) * pageSize + 1 }}–{{ Math.min(page * pageSize, total) }} 条</span></span>
    <div class="pagination-actions">
      <label class="pagination-size">每页<select :value="pageSize" :aria-label="label + '每页条数'" :disabled="disabled" @change="emit('update:pageSize', Number(($event.target as HTMLSelectElement).value))"><option v-for="size in sizes" :key="size" :value="size">{{ size }} 条</option></select></label>
      <button type="button" :disabled="disabled || page <= 1" :aria-label="label + '上一页'" @click="go(page - 1)">上一页</button>
      <template v-for="(value, index) in pages" :key="index"><span v-if="typeof value === 'string'" class="pagination-gap">{{ value }}</span><button v-else type="button" class="pagination-number" :class="{ selected: value === page }" :aria-label="label + '第 ' + value + ' 页'" :aria-current="value === page ? 'page' : undefined" :disabled="disabled" @click="go(value)">{{ value }}</button></template>
      <button type="button" :disabled="disabled || page >= count" :aria-label="label + '下一页'" @click="go(page + 1)">下一页</button>
      <label class="pagination-jump">前往<input v-model.number="jump" type="number" min="1" :max="count" :disabled="disabled" :aria-label="label + '跳转页码'" @keydown.enter.prevent="go(jump)" />页</label><button type="button" :disabled="disabled" @click="go(jump)">跳转</button>
    </div>
  </nav>
</template>

<style scoped>
/* 2026-11-04 按重设计方案统一样式：分页控件统一为 28px 紧凑高度，同时兼容官网/商业后台与工作台主题变量。 */
.pagination{display:flex;align-items:center;justify-content:space-between;gap:12px 20px;flex-wrap:wrap;padding:12px 0 4px;font-size:12px;color:var(--muted,#94a3b8);font-variant-numeric:tabular-nums}
.pagination-summary{white-space:nowrap}
.pagination-actions{display:flex;align-items:center;justify-content:flex-end;gap:4px;flex-wrap:wrap}
.pagination-size,.pagination-jump{display:inline-flex;align-items:center;gap:6px;margin:0 4px;font-size:12px;color:var(--muted,#94a3b8)}
.pagination select,.pagination input{min-height:var(--control-h-sm,28px);height:var(--control-h-sm,28px);padding:2px 8px;font-size:12px;font-family:inherit;border:1px solid var(--border-strong,rgba(255,255,255,.16));border-radius:var(--radius,8px);background:var(--surface,var(--card,rgba(255,255,255,.04)));color:var(--text,#e8eaf0);color-scheme:inherit;box-sizing:border-box}
.pagination select option{background-color:var(--bg-soft,#141821);color:var(--text,#e8eaf0)}
.pagination input{width:56px}
.pagination button{height:var(--control-h-sm,28px);padding:3px 10px;font-size:12px;font-family:inherit;line-height:1;background:var(--surface,var(--card,rgba(255,255,255,.04)));color:var(--text-2,var(--text,#e8eaf0));border:1px solid var(--border-strong,rgba(255,255,255,.16));border-radius:var(--radius,8px);white-space:nowrap;cursor:pointer;transition:background .15s ease,border-color .15s ease,opacity .15s ease}
.pagination button:disabled,.pagination select:disabled,.pagination input:disabled{opacity:.45;cursor:not-allowed}
.pagination .pagination-number{min-width:28px;padding:3px 6px}
.pagination button.selected{background:var(--accent,#3b82f6);border-color:var(--accent,#3b82f6);color:var(--accent-text,var(--bg,#0d0f14));font-weight:600}
.pagination-gap{padding:0 2px}
.pagination button:focus-visible,.pagination select:focus-visible,.pagination input:focus-visible{outline:2px solid var(--accent,#3b82f6);outline-offset:2px}
@media(hover:hover) and (pointer:fine){.pagination button:hover:not(:disabled):not(.selected){background:var(--surface-2,var(--card-hover,rgba(255,255,255,.09)))}}
@media(max-width:600px){.pagination-actions{justify-content:flex-start}.pagination{gap:8px}.pagination-jump{margin-left:0}}
</style>
