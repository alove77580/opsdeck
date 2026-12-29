<script setup lang="ts">
// 作者：Lethe；创建日期：2026-10-30。2026-11-04 按重设计方案统一样式。
import { computed, nextTick, onMounted, onUnmounted, ref } from 'vue'
import SpringModal from './SpringModal.vue'
import Icon from './Icon.vue'

type Value = string | number | boolean | null
type Column = { name: string; type: string; nullable: boolean; default: string; comment: string; primary: boolean; generated: boolean; binary: boolean }
type Tab = { schema: string; table: string; columns: Column[]; rows: Value[][]; edits: Record<number, Record<string, Value>>; added: Record<string, Value>[]; deleted: number[]; busy: boolean; uncertain: boolean }
const props = defineProps<{ tab: Tab; writable: boolean; driver: string }>()
const emit = defineEmits<{ notify: [message: string, error?: boolean]; save: []; preview: []; filter: [column: string, value: Value] }>()
const gridRoot = ref<HTMLElement | null>(null)
const chosen = ref<number[]>([])
const chosenSet = computed<Set<number>>(() => new Set(chosen.value))
const deletedSet = computed<Set<number>>(() => new Set(props.tab.deleted))
const cell = ref<{ row: number; column: number } | null>(null)
const editing = ref('')
const recordView = ref(false)
const longOpen = ref(false)
const longValue = ref('')
const menu = ref<{ x: number; y: number } | null>(null)
const menuEl = ref<HTMLElement | null>(null)
function onDocumentClick(event: MouseEvent) {
  if (menu.value && menuEl.value && !menuEl.value.contains(event.target as Node | null)) menu.value = null
}
function onWindowKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape' && menu.value) menu.value = null
}
onMounted(() => {
  document.addEventListener('click', onDocumentClick)
  window.addEventListener('keydown', onWindowKeydown)
})
onUnmounted(() => {
  document.removeEventListener('click', onDocumentClick)
  window.removeEventListener('keydown', onWindowKeydown)
})
let batchPaste = false
const hasPrimary = computed(() => props.tab.columns.some(c => c.primary))
const total = computed(() => props.tab.rows.length + props.tab.added.length)
const pending = computed(() => Object.keys(props.tab.edits).length + props.tab.added.length + props.tab.deleted.length)
const isNew = (row: number) => row >= props.tab.rows.length
const addedIndex = (row: number) => row - props.tab.rows.length
const key = (row: number, col: number) => `${row}:${col}`
function valueAt(row: number, col: number): Value | undefined {
  const column = props.tab.columns[col]
  if (!column) return undefined
  if (isNew(row)) return props.tab.added[addedIndex(row)]?.[column.name]
  const changes = props.tab.edits[row]
  return changes && Object.prototype.hasOwnProperty.call(changes, column.name) ? changes[column.name] : props.tab.rows[row]?.[col]
}
const gridValues = computed(() => Array.from({ length: total.value }, (_, row) => props.tab.columns.map((_, col) => valueAt(row, col))))
function editable(row: number, col: number) {
  const column = props.tab.columns[col]
  return !!column && props.writable && !props.tab.busy && !props.tab.uncertain && !column.generated && !column.binary && (isNew(row) || (hasPrimary.value && !column.primary && !deletedSet.value.has(row)))
}
function setValue(row: number, col: number, value: Value) {
  if (!editable(row, col)) return
  const name = props.tab.columns[col]!.name
  if (isNew(row)) { const entry = props.tab.added[addedIndex(row)]; if (entry) entry[name] = value; return }
  const changes = { ...props.tab.edits[row] }
  const original = props.tab.rows[row]?.[col]
  const sameAsOriginal = value === original || (typeof value === 'string' && (typeof original === 'number' || typeof original === 'boolean') && value === String(original))
  if (sameAsOriginal) delete changes[name]; else changes[name] = value
  if (Object.keys(changes).length) props.tab.edits[row] = changes; else delete props.tab.edits[row]
}
function selectCell(row: number, column: number) { cell.value = { row, column }; menu.value = null }
function focusGrid() { gridRoot.value?.focus({ preventScroll: true }) }
function beginEdit(row: number, column: number) { if (!editable(row, column)) return; editing.value = key(row, column); void nextTick(() => gridRoot.value?.querySelector<HTMLInputElement>('td.selected input')?.focus()) }
function toggleRow(row: number, checked: boolean) { chosen.value = checked ? [...new Set([...chosen.value, row])] : chosen.value.filter(i => i !== row); if (checked) cell.value = { row, column: cell.value?.column || 0 } }
function newRow() { if (props.writable && !props.tab.busy && !props.tab.uncertain) { props.tab.added.push({}); cell.value = { row: total.value - 1, column: 0 } } }
function duplicate() {
  const rows = chosen.value.length ? [...chosen.value].sort((a, b) => a - b) : cell.value ? [cell.value.row] : []
  if (!props.writable || props.tab.busy || props.tab.uncertain || !rows.length) return
  if (pending.value + rows.length > 100) { emit('notify', '每批最多提交 100 条修改', true); return }
  for (const row of rows) {
    const values: Record<string, Value> = {}
    props.tab.columns.forEach((column, col) => { const value = valueAt(row, col); if (!column.primary && !column.generated && !column.binary && value !== undefined) values[column.name] = value })
    props.tab.added.push(values)
  }
  emit('notify', `已复制 ${rows.length} 行，请检查主键和唯一字段`)
}
function removeRows() {
  const rows = chosen.value.length ? [...chosen.value] : cell.value ? [cell.value.row] : []
  if (!props.writable || props.tab.busy || props.tab.uncertain) return
  for (const row of rows.filter(isNew).sort((a, b) => b - a)) props.tab.added.splice(addedIndex(row), 1)
  for (const row of rows.filter(row => !isNew(row))) {
    if (!hasPrimary.value) { emit('notify', '没有主键，不能删除已有行', true); break }
    props.tab.deleted = deletedSet.value.has(row) ? props.tab.deleted.filter(i => i !== row) : [...props.tab.deleted, row]
  }
  chosen.value = []; cell.value = null; editing.value = ''
}
function parseTSV(text: string): string[][] {
  const rows: string[][] = [[]]; let field = ''; let quoted = false; let atStart = true
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!
    if (quoted) { if (ch === '"' && text[i + 1] === '"') { field += '"'; i++ } else if (ch === '"') quoted = false; else field += ch; continue }
    if (ch === '"' && atStart) { quoted = true; atStart = false; continue }
    if (ch === '\t' || ch === '\n' || ch === '\r') {
      rows.at(-1)!.push(field); field = ''; atStart = true
      if (ch !== '\t') { if (ch === '\r' && text[i + 1] === '\n') i++; rows.push([]) }
    } else { field += ch; atStart = false }
  }
  if (quoted) throw new Error('剪贴板包含未闭合的引号')
  if (field || rows.at(-1)!.length || (text && !/[\r\n]$/.test(text))) rows.at(-1)!.push(field)
  if (!rows.at(-1)!.length) rows.pop()
  return rows
}
function paste(text: string) {
  if (!cell.value || !props.writable) return
  try {
    const matrix = parseTSV(text); const { row, column } = cell.value
    if (!matrix.length || matrix.some(line => line.length !== matrix[0]!.length)) throw new Error('粘贴数据的列数不一致')
    if (column + matrix[0]!.length > props.tab.columns.length) throw new Error('粘贴范围超出表的字段数量')
    const addedCount = Math.max(0, row + matrix.length - total.value)
    for (let y = 0; y < matrix.length; y++) for (let x = 0; x < matrix[y]!.length; x++) if (!editable(row + y, column + x)) throw new Error('粘贴范围包含不可编辑字段或行')
    const affected = new Set(matrix.map((_, i) => row + i).filter(i => !isNew(i)))
    if (pending.value + addedCount + [...affected].filter(i => !props.tab.edits[i] && !deletedSet.value.has(i)).length > 100) throw new Error('每批最多提交 100 条修改')
    for (let i = 0; i < addedCount; i++) props.tab.added.push({})
    matrix.forEach((line, y) => line.forEach((value, x) => setValue(row + y, column + x, value)))
    emit('notify', `已粘贴 ${matrix.length} 行`)
  } catch (error) { emit('notify', (error as Error).message, true) }
}
function clipboardPaste(event: ClipboardEvent) { if ((batchPaste || (!(event.target instanceof HTMLInputElement) && !(event.target instanceof HTMLTextAreaElement))) && event.clipboardData && cell.value) { event.preventDefault(); paste(event.clipboardData.getData('text/plain')) }; batchPaste = false }
function copyPrevious() { if (cell.value && cell.value.row > 0) { const value = valueAt(cell.value.row - 1, cell.value.column); if (value !== undefined) setValue(cell.value.row, cell.value.column, value) } }
function openLong() { if (cell.value && editable(cell.value.row, cell.value.column)) { longValue.value = String(valueAt(cell.value.row, cell.value.column) ?? ''); longOpen.value = true } }
function keydown(event: KeyboardEvent) {
  if (event.isComposing || longOpen.value || menu.value) return
  if (event.ctrlKey && event.shiftKey && event.key.toLowerCase() === 'v') { batchPaste = true; setTimeout(() => { batchPaste = false }, 1000) }
  else if (event.ctrlKey && event.key.toLowerCase() === 's') { event.preventDefault(); emit('save') }
  else if (event.ctrlKey && event.altKey && event.key === 'Insert') { event.preventDefault(); duplicate() }
  else if (event.altKey && event.key === 'Insert') { event.preventDefault(); newRow() }
  else if (event.altKey && event.key === 'Delete') { event.preventDefault(); removeRows() }
  else if (event.ctrlKey && event.key.toLowerCase() === 'd') { event.preventDefault(); copyPrevious() }
  else if (event.shiftKey && event.key === 'Enter') { event.preventDefault(); openLong() }
}
function showMenu(event: MouseEvent, row: number, col: number) { event.preventDefault(); selectCell(row, col); if (!chosenSet.value.has(row)) chosen.value = [row]; menu.value = { x: Math.min(event.clientX, window.innerWidth - 210), y: Math.min(event.clientY, window.innerHeight - 220) } }
function selectedRows() { return (chosen.value.length ? chosen.value : cell.value ? [cell.value.row] : []).filter(row => row >= 0 && row < total.value).sort((a, b) => a - b) }
function rowObject(row: number) { return Object.fromEntries(props.tab.columns.flatMap((c, i) => { const value = valueAt(row, i); return value === undefined || c.binary ? [] : [[c.name, value]] })) }
function identifier(name: string) { const q = props.driver === 'mysql' ? '`' : '"'; return q + name.replaceAll(q, q + q) + q }
function literal(value: Value) {
  if (value === null) return 'NULL'
  if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE'
  if (typeof value === 'number') return String(value)
  if (props.driver === 'mysql') return `CONVERT(X'${Array.from(new TextEncoder().encode(value), byte => byte.toString(16).padStart(2, '0')).join('')}' USING utf8mb4)`
  if (props.driver === 'postgresql') { let tag = '$opsdeck$'; while (value.includes(tag)) tag = '$opsdeck' + tag.slice(1); return tag + value + tag }
  return "'" + value.replaceAll("'", "''") + "'"
}
async function copyAs(format: 'sql' | 'json' | 'markdown') {
  const rows = selectedRows(); if (!rows.length) return
  let output = ''
  if (format === 'json') output = JSON.stringify(rows.map(rowObject), null, 2)
  if (format === 'markdown') { const escape = (v: unknown) => String(v ?? 'NULL').replaceAll('|', '\\|').replace(/\r?\n/g, '<br>'); output = `| ${props.tab.columns.map(c => escape(c.name)).join(' | ')} |\n| ${props.tab.columns.map(() => '---').join(' | ')} |\n` + rows.map(row => `| ${props.tab.columns.map((_, i) => valueAt(row, i) === undefined ? 'DEFAULT' : escape(valueAt(row, i))).join(' | ')} |`).join('\n') }
  if (format === 'sql') output = rows.map(row => { const entries = props.tab.columns.flatMap((c, i) => { const value = valueAt(row, i); return c.binary || c.generated || value === undefined ? [] : [[c.name, value] as const] }); return entries.length ? `INSERT INTO ${identifier(props.tab.schema)}.${identifier(props.tab.table)} (${entries.map(([n]) => identifier(n)).join(', ')}) VALUES (${entries.map(([, v]) => literal(v)).join(', ')});` : '' }).filter(Boolean).join('\n')
  if (!output) { emit('notify', '所选行没有可复制的数据', true); return }
  try {
    if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(output)
    else {
      const input = document.createElement('textarea'); input.value = output; input.style.position = 'fixed'; input.style.left = '-9999px'; document.body.appendChild(input); input.select()
      const copied = document.execCommand('copy'); input.remove(); if (!copied) throw new Error('复制失败')
    }
    emit('notify', '已复制到剪贴板')
  } catch { emit('notify', '无法写入剪贴板，请检查浏览器权限', true) }
  menu.value = null
}
function filterCell() { if (cell.value) { const value = valueAt(cell.value.row, cell.value.column); const column = props.tab.columns[cell.value.column]; if (column && value !== undefined) emit('filter', column.name, value) }; menu.value = null }
</script>

<template>
  <div ref="gridRoot" class="grid-editor" tabindex="0" @keydown="keydown" @paste="clipboardPaste" @click="menu = null">
    <div class="grid-toolbar"><div class="grid-modes"><button :class="{ active: !recordView }" @click="recordView = false">表格</button><button :class="{ active: recordView }" @click="recordView = true">记录</button></div><div><button class="secondary" :disabled="!writable || tab.busy" @click="newRow"><Icon name="plus" :size="14" />新增</button><button class="secondary" :disabled="!writable || (!chosen.length && !cell)" @click="duplicate">复制行</button><button class="secondary" :disabled="!writable || (!chosen.length && !cell)" @click="removeRows">标记删除</button><button class="secondary" :disabled="!pending || tab.busy" @click="emit('preview')">预览 SQL</button><button class="primary" :disabled="!writable || !pending || tab.busy || tab.uncertain" @click="emit('save')">提交修改 <span v-if="pending">({{ pending }})</span></button></div></div>
    <div v-if="!recordView" class="grid-scroll"><table><thead><tr><th>行号 / 选择</th><th v-for="column in tab.columns" :key="column.name" :title="column.type + ' ' + column.comment"><strong>{{ column.name }}</strong><small class="column-type">{{ column.type }}<span v-if="column.primary"> · 主键</span></small></th></tr></thead><tbody><tr v-for="row in total" :key="row - 1" :aria-selected="chosenSet.has(row - 1) || cell?.row === row - 1" :class="{ 'row-selected': chosenSet.has(row - 1) || cell?.row === row - 1, added: isNew(row - 1), deleted: !isNew(row - 1) && deletedSet.has(row - 1) }"><td class="row-number" @click.self="selectCell(row - 1, 0)"><span @click="selectCell(row - 1, 0)">{{ row }}</span><input type="checkbox" :checked="chosenSet.has(row - 1)" :aria-label="`选择第 ${row} 行`" @change="toggleRow(row - 1, ($event.target as HTMLInputElement).checked)" /><small class="row-state">{{ isNew(row - 1) ? '新增' : deletedSet.has(row - 1) ? '删除' : tab.edits[row - 1] ? '修改' : '' }}</small></td><td v-for="(column, col) in tab.columns" :key="column.name" :class="{ changed: !isNew(row - 1) && Object.prototype.hasOwnProperty.call(tab.edits[row - 1] || {}, column.name), selected: cell?.row === row - 1 && cell.column === col }" @click.stop="selectCell(row - 1, col); if (!editing) focusGrid()" @dblclick="beginEdit(row - 1, col)" @contextmenu="showMenu($event, row - 1, col)"><div class="grid-cell"><input v-if="editing === key(row - 1, col) && editable(row - 1, col)" :value="gridValues[row - 1]?.[col] ?? ''" :aria-label="column.name" @input="setValue(row - 1, col, ($event.target as HTMLInputElement).value)" @blur="editing = ''" /><span v-else :class="{ 'null-value': gridValues[row - 1]?.[col] == null }" :title="String(gridValues[row - 1]?.[col] ?? (gridValues[row - 1]?.[col] === null ? 'NULL' : '默认'))">{{ gridValues[row - 1]?.[col] === undefined ? '默认' : gridValues[row - 1]?.[col] ?? 'NULL' }}</span><button v-if="column.nullable && editable(row - 1, col)" class="null-button" title="设为 NULL" :aria-label="column.name + '设为 NULL'" @click.stop="setValue(row - 1, col, null)">∅</button></div></td></tr></tbody></table></div>
    <div v-else class="record-view"><p v-if="!cell">请选择一条记录</p><template v-else><div v-for="(column, col) in tab.columns" :key="column.name" :class="['record-field', { changed: !isNew(cell.row) && Object.prototype.hasOwnProperty.call(tab.edits[cell.row] || {}, column.name) }]"><label>{{ column.name }} <small>{{ column.type }}</small></label><input :value="valueAt(cell.row, col) ?? ''" :placeholder="valueAt(cell.row, col) === null ? 'NULL' : '默认'" :disabled="!editable(cell.row, col)" @focus="selectCell(cell!.row, col)" @input="setValue(cell!.row, col, ($event.target as HTMLInputElement).value)" /><button v-if="column.nullable && editable(cell.row, col)" class="null-button" title="设为 NULL" @click="setValue(cell!.row, col, null)">∅</button></div></template></div>
    <div class="grid-selection-status" role="status"><span>{{ chosen.length ? `已选择 ${chosen.length} 行` : cell ? `当前第 ${cell.row + 1} 行` : '点击单元格选择记录' }}</span><span v-if="pending">{{ pending }} 行待提交</span></div>
    <Teleport to="body"><div v-if="menu" ref="menuEl" class="grid-menu" :style="{ left: menu.x + 'px', top: menu.y + 'px' }" @click.stop><button @click="duplicate(); menu = null">复制选中行</button><button @click="copyAs('sql')">复制为 INSERT</button><button @click="copyAs('json')">复制为 JSON</button><button @click="copyAs('markdown')">复制为 Markdown</button><button @click="filterCell">按单元格值筛选</button><button @click="openLong(); menu = null">编辑长文本</button><button @click="menu = null">关闭</button></div></Teleport>
    <SpringModal :open="longOpen" @close="longOpen = false"><div class="modal long-editor"><div class="modal-heading"><h2>编辑文本</h2></div><textarea v-model="longValue" rows="14" aria-label="长文本" /><div class="modal-footer"><button class="secondary" @click="longOpen = false">取消</button><button class="primary" @click="cell && setValue(cell.row, cell.column, longValue); longOpen = false">应用</button></div></div></SpringModal>
  </div>
</template>

<style scoped>
/* 2026-11-04 按重设计方案统一样式：状态行改为柔和底色 + 语义变量，选中单元格用强调色描边。 */
.grid-editor{display:flex;flex:1;flex-direction:column;min-height:0;outline:none}
.grid-toolbar,.grid-toolbar>div{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.grid-toolbar{justify-content:space-between;padding:8px 16px}
.grid-toolbar button{font-size:12px;min-height:var(--control-h-sm);padding:3px 10px}

/* 表格 / 记录 切换：分段控件 */
.grid-toolbar>.grid-modes{gap:0;flex-wrap:nowrap;padding:2px;border:1px solid var(--border-strong);border-radius:var(--radius);background:var(--surface)}
.grid-modes button{background:transparent;color:var(--text-2);border-radius:var(--radius);min-height:22px;padding:1px 12px}
.grid-modes button:hover{color:var(--text-1)}
.grid-modes button.active{background:var(--surface-3);color:var(--text-1);font-weight:500}

/* 数据网格：紧凑行高 */
.grid-scroll,.record-view{overflow:auto;flex:1;min-height:0;border-top:1px solid var(--border)}
table{border-collapse:collapse;width:max-content;min-width:100%;font-size:12px}
th,td{border:1px solid var(--border);padding:4px 8px;height:30px;min-width:130px;max-width:280px;text-align:left;white-space:nowrap;font-variant-numeric:tabular-nums}
th:first-child,td:first-child{min-width:86px;width:86px;position:sticky;left:0;background:var(--surface);z-index:1}
th:first-child{z-index:3;background:var(--surface-2)}
th{position:sticky;top:0;background:var(--surface-2);color:var(--text-2);font-weight:500;z-index:1;height:32px}
th small{color:var(--accent);font-size:12px;font-weight:400}
.row-state{display:block;font-size:12px;line-height:1.3;color:var(--text-3)}
/* 修改、新增、删除状态保留语义，用柔和底色区分 */
td.changed,.record-field.changed{background:var(--warn-bg)}
tr.added td{background:var(--ok-bg)}
tr.added .row-state{color:var(--ok)}
tr.deleted td{background:var(--err-bg);color:var(--err);text-decoration:line-through}
tr.deleted .row-state{color:var(--err)}
tbody tr:hover td{background:var(--surface-2)}
tr.row-selected td{background:color-mix(in srgb,var(--accent) 22%,var(--surface));color:var(--text-1)}
tr.row-selected td:first-child{box-shadow:inset 3px 0 var(--accent)}
tr.row-selected td.changed{background:color-mix(in srgb,var(--accent) 18%,var(--warn-bg));box-shadow:inset 0 -3px var(--warn)}
tr.row-selected.added .row-state{color:var(--ok)}
tr.row-selected.deleted td{color:var(--err);text-decoration:line-through}
tr.added td:first-child{border-left:3px solid var(--ok)}
tr.deleted td:first-child{border-left:3px solid var(--err)}
td.selected{outline:2px solid var(--accent);outline-offset:-2px;background:color-mix(in srgb,var(--accent) 32%,var(--surface))!important}
th strong{display:block;font-weight:600;color:var(--text-1)}
th .column-type{display:block;font-weight:400;color:var(--text-3);font-size:11px;margin-top:2px}
.row-number>span{display:inline-block;min-width:24px;color:var(--text-3);font-variant-numeric:tabular-nums}
.null-value{color:var(--text-3);font-style:italic}
.grid-selection-status{display:flex;justify-content:space-between;gap:12px;padding:5px 16px;border-top:1px solid var(--border);font-size:12px;color:var(--text-3)}
.grid-cell{display:flex;align-items:center;gap:4px}
.grid-cell span{overflow:hidden;text-overflow:ellipsis}
.grid-cell input{width:100%;min-width:100px;min-height:22px;padding:1px 6px;font-size:12px}
.null-button{background:transparent;color:var(--text-3);padding:2px 4px;border-radius:var(--radius)}
.null-button:hover{background:var(--surface-3);color:var(--text-1)}

/* 记录视图 */
.record-view{padding:12px 16px}
.record-field{display:flex;align-items:center;gap:8px;padding:6px 8px;border-bottom:1px solid var(--border)}
.record-field label{width:220px;flex-shrink:0;overflow-wrap:anywhere;font-size:13px}
.record-field small{display:block;color:var(--text-3);font-size:12px}
.record-field input{flex:1;min-width:0;min-height:var(--control-h-sm);padding:3px 8px}

/* 右键菜单 */
.grid-menu{position:fixed;z-index:250;width:200px;padding:4px;background:var(--surface);border:1px solid var(--border);border-radius:var(--radius-lg);box-shadow:var(--shadow-pop)}
.grid-menu button{display:flex;justify-content:flex-start;width:100%;text-align:left;background:transparent;color:var(--text-1);min-height:28px;padding:4px 10px;font-size:13px;border-radius:var(--radius)}
.grid-menu button:hover{background:var(--surface-2)}

.long-editor{width:min(720px,calc(100vw - 32px))}
.long-editor textarea{width:100%;resize:vertical;font:13px/1.6 var(--font-mono)}
@media(max-width:600px){
  .record-field label{width:110px}
  .grid-toolbar>div{gap:4px}
}
</style>
