<script setup lang="ts">
// 作者：Lethe；创建日期：2026-10-30。2026-11-04 按重设计方案统一样式。
import { computed, nextTick, ref, watch } from 'vue'
type TableName = { schema: string; name: string }
type Column = { name: string }
const props = defineProps<{ id: string; modelValue: string; schema: string; driver: string; tables: TableName[]; fetchColumns: (schema: string, table: string) => Promise<Column[]> }>()
const emit = defineEmits<{ 'update:modelValue': [value: string] }>()
const editor = ref<HTMLTextAreaElement | null>(null)
const cursor = ref(0)
const dismissed = ref(false)
const index = ref(0)
const columns = ref<Column[]>([])
let request = 0
const before = computed(() => props.modelValue.slice(0, cursor.value))
const prefix = computed(() => before.value.match(/[\p{L}\p{N}_$]*$/u)?.[0] || '')
const qualifier = computed(() => before.value.slice(0, -prefix.value.length).match(/([\p{L}\p{N}_$]+)\.$/u)?.[1] || '')
const tableContext = computed(() => {
  const match = before.value.match(/\b(?:from|join|update|into)\s+(?:(?:"([^"]+)"|([\p{L}\p{N}_$]+))\.)?(?:"([^"]+)"|([\p{L}\p{N}_$]+))/iu)
  return match ? { schema: match[1] || match[2] || props.schema, table: match[3] || match[4] || '' } : null
})
watch(() => JSON.stringify(tableContext.value), async value => {
  const token = ++request; columns.value = []
  const target = JSON.parse(value) as { schema: string; table: string } | null
  if (!target || !props.tables.some(t => t.schema === target.schema && t.name === target.table)) return
  try { const result = await props.fetchColumns(target.schema, target.table); if (token === request) columns.value = result } catch { /* 元数据不可用时仍保留关键字及表名联想。 */ }
}, { immediate: true })
function identifier(value: string) { const quote = props.driver === 'mysql' ? '`' : '"'; return /^[a-z_][a-z0-9_$]*$/.test(value) ? value : quote + value.replaceAll(quote, quote + quote) + quote }
const suggestions = computed(() => {
  if (!prefix.value || dismissed.value) return []
  const word = prefix.value.toLowerCase()
  const templates = [
    { label: 'SELECT', value: 'SELECT * FROM ', kind: '语句' },
    { label: 'INSERT', value: 'INSERT INTO  () VALUES ();', kind: '语句' },
    { label: 'UPDATE', value: 'UPDATE  SET  WHERE ;', kind: '语句' },
    { label: 'DELETE', value: 'DELETE FROM  WHERE ;', kind: '语句' },
  ]
  const tableItems = props.tables.filter(t => t.schema === (qualifier.value || props.schema)).map(t => ({ label: t.name, value: identifier(t.name), kind: '表' }))
  const fieldItems = columns.value.map(c => ({ label: c.name, value: identifier(c.name), kind: '字段' }))
  return [...(qualifier.value ? [] : templates), ...tableItems, ...fieldItems].filter(item => item.label.toLowerCase().includes(word)).slice(0, 12)
})
function updateCursor() { cursor.value = editor.value?.selectionStart || 0; index.value = 0; dismissed.value = false }
function update(event: Event) { const input = event.target as HTMLTextAreaElement; emit('update:modelValue', input.value); cursor.value = input.selectionStart; index.value = 0; dismissed.value = false }
function use(item: { value: string }) {
  const end = cursor.value, start = end - prefix.value.length
  emit('update:modelValue', props.modelValue.slice(0, start) + item.value + props.modelValue.slice(end))
  dismissed.value = true
  void nextTick(() => { editor.value?.focus(); editor.value?.setSelectionRange(start + item.value.length, start + item.value.length); cursor.value = start + item.value.length })
}
function keydown(event: KeyboardEvent) {
  if (!suggestions.value.length || event.isComposing) return
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); index.value = (index.value + (event.key === 'ArrowDown' ? 1 : suggestions.value.length - 1)) % suggestions.value.length }
  else if (event.key === 'Enter' || event.key === 'Tab') { event.preventDefault(); const item = suggestions.value[index.value]; if (item) use(item) }
  else if (event.key === 'Escape') { event.preventDefault(); dismissed.value = true }
}
function keyup(event: KeyboardEvent) { if (event.key === 'ArrowLeft' || event.key === 'ArrowRight' || event.key === 'Home' || event.key === 'End') updateCursor() }
</script>
<template>
  <div class="sql-editor-wrap"><textarea :id="id" ref="editor" :value="modelValue" class="sql-editor" spellcheck="false" aria-label="SQL 编辑器" placeholder="输入 SQL 语句" @input="update" @click="updateCursor" @keyup="keyup" @keydown="keydown" /><div v-if="suggestions.length" class="suggestions" role="listbox"><button v-for="(item, i) in suggestions" :key="item.kind + item.label" type="button" role="option" :aria-selected="i === index" @mousedown.prevent="use(item)"><span>{{ item.label }}</span><small>{{ item.kind }}</small></button></div></div>
</template>
<style scoped>
/* 2026-11-04 按重设计方案统一样式。 */
.sql-editor-wrap{position:relative;margin:0 16px;min-height:160px;height:35%;display:flex}
.sql-editor{width:100%;height:100%;min-height:160px;font:13px/1.6 var(--font-mono);resize:vertical}
/* 联想下拉 */
.suggestions{position:absolute;left:8px;top:44px;z-index:10;width:min(300px,90%);max-height:240px;overflow:auto;padding:4px;background:var(--surface);border:1px solid var(--border);border-radius:var(--radius-lg);box-shadow:var(--shadow-pop)}
.suggestions button{width:100%;display:flex;justify-content:space-between;gap:8px;background:transparent;color:var(--text-1);text-align:left;min-height:28px;padding:4px 8px;font-size:13px;border-radius:var(--radius)}
.suggestions button span{font-family:var(--font-mono);font-size:12px}
.suggestions button[aria-selected=true],.suggestions button:hover{background:var(--accent-soft)}
.suggestions small{color:var(--text-3);font-size:12px}
</style>
