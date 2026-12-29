<script setup lang="ts">
// 作者：Lethe；创建日期：2026-11-02。2026-11-04 按重设计方案统一样式。
import { computed, reactive, ref, watch } from 'vue'
import { api } from './api'
import Icon from './Icon.vue'
import { useColumnResize } from './useColumnResize'

type Column = { name: string; type: string; nullable: boolean; default: string; comment: string; primary: boolean; generated: boolean }
type Structure = { exists: boolean; columns: Column[]; indexes: string[]; constraints: string[]; comment: string; createSql: string; fingerprint: string }
type Draft = { id: number; original?: Column; name: string; type: string; nullable: boolean; primary: boolean; identity: boolean; defaultValue: string; defaultKind: 'none' | 'text' | 'expression'; comment: string; remove: boolean; typeChanged: boolean; defaultChanged: boolean }
const props = defineProps<{ connectionId: string; database: string; revision: string; schema: string; table: string; driver: 'mysql' | 'postgresql' | 'dm8'; writable: boolean; production: boolean; connectionName: string; confirm: (title: string, message: string) => Promise<boolean> }>()
const emit = defineEmits<{ changed: []; notify: [message: string, error?: boolean]; dirty: [value: boolean]; busy: [value: boolean] }>()
const newTable = !props.table
const table = ref(props.table)
const columns = ref<Draft[]>([])
const initial = ref<Structure | null>(null)
const section = ref('fields')
const selectedId = ref<number | null>(null)
const activeColumn = computed(() => columns.value.find(column => column.id === selectedId.value) || columns.value[0])
const headings = ['序号', '字段名称', '类型', '非空', '主键', '注释']
const resize = useColumnResize([64, 230, 200, 80, 80, 430])
const changedColumn = (column: Draft) => !!column.original && !column.remove && (column.name !== column.original.name || column.typeChanged || column.defaultChanged || column.nullable !== column.original.nullable || column.comment !== column.original.comment)
const changes = computed(() => ({ added: columns.value.filter(column => !column.original).length, changed: columns.value.filter(changedColumn).length, removed: columns.value.filter(column => column.remove).length }))
function removeActive() {
  const column = activeColumn.value
  if (!column) return
  if (column.original) column.remove = !column.remove
  else columns.value.splice(columns.value.indexOf(column), 1)
}
function editDefault(column: Draft) { column.defaultChanged = true; column.defaultKind = 'none'; column.defaultValue = '' }
const loading = ref(false)
watch(loading, value => emit('busy', value), { immediate: true })
const error = ref('')
const uncertain = ref(false)
const preview = ref<string[]>([])
const previewKey = ref('')
let draftRevision = 0
let previewRevision = -1
const tableComment = ref('')
const indexDraft = reactive({ enabled: false, name: '', column: '', unique: false })
let sequence = 0
const types: Record<string, string[]> = { mysql: ['INT', 'BIGINT', 'SMALLINT', 'VARCHAR', 'CHAR', 'TEXT', 'DECIMAL', 'DOUBLE', 'DATE', 'DATETIME', 'TIMESTAMP', 'JSON'], postgresql: ['INTEGER', 'BIGINT', 'SMALLINT', 'VARCHAR', 'CHAR', 'TEXT', 'NUMERIC', 'DOUBLE PRECISION', 'BOOLEAN', 'DATE', 'TIMESTAMP', 'TIMESTAMPTZ', 'UUID', 'JSONB'], dm8: ['INT', 'BIGINT', 'SMALLINT', 'VARCHAR', 'VARCHAR2', 'CHAR', 'CLOB', 'DECIMAL', 'DOUBLE', 'DATE', 'TIMESTAMP'] }
const typeChoices = computed(() => types[props.driver] || [])
const dirty = computed(() => newTable ? !!table.value || columns.value.some(c => c.name) : columns.value.some(c => !c.original || c.remove || c.name !== c.original.name || c.typeChanged || c.defaultChanged || c.nullable !== c.original.nullable || c.comment !== c.original.comment) || indexDraft.enabled || (!!initial.value && tableComment.value !== initial.value.comment))
watch(dirty, value => emit('dirty', value), { immediate: true })
watch([table, columns, tableComment, indexDraft], () => { draftRevision++; preview.value = []; previewKey.value = '' }, { deep: true, flush: 'sync' })
const endpoint = (action: string, name: string) => { const q = new URLSearchParams({ schema: props.schema, table: name }); if (props.database) q.set('database', props.database); return `/api/databases/${encodeURIComponent(props.connectionId)}${action}?${q}` }
function add() { section.value = 'fields'; columns.value.push({ id: ++sequence, name: '', type: 'VARCHAR(255)', nullable: true, primary: false, identity: false, defaultValue: '', defaultKind: 'none', comment: '', remove: false, typeChanged: false, defaultChanged: false }); selectedId.value = sequence }
async function load() {
  if (newTable) { add(); return }
  loading.value = true; error.value = ''
  try {
    const data = await api<Structure>(endpoint('/structure', props.table)); if (!data.exists) throw new Error('表不存在或没有读取权限')
    initial.value = data; tableComment.value = data.comment
    columns.value = data.columns.map(c => ({ id: ++sequence, original: c, name: c.name, type: c.type, nullable: c.nullable, primary: c.primary, identity: false, defaultValue: c.default, defaultKind: 'none', comment: c.comment, remove: false, typeChanged: false, defaultChanged: false }))
  } catch (cause) { error.value = (cause as Error).message }
  finally { loading.value = false }
}
void load()
function ident(value: string) { if (!value.trim() || /[\u0000-\u001f\u007f]/.test(value) || value.length > 128) throw new Error('名称不能为空或包含控制字符'); const q = props.driver === 'mysql' ? '`' : '"'; return q + value.trim().replaceAll(q, q + q) + q }
function literal(value: string) { if (value.includes('\0') || value.includes('\\')) throw new Error('文本包含不支持的字符，请使用 SQL 编辑器处理'); return "'" + value.replaceAll("'", "''") + "'" }
function columnType(value: string) {
  const text = value.trim().toUpperCase().replace(/\s+/g, ' ')
  const match = text.match(/^([A-Z ]+)(?:\((\d{1,6})(?:\s*,\s*(\d{1,6}))?\))?$/)
  if (!match || !typeChoices.value.includes(match[1]!)) throw new Error(`不支持字段类型：${value}`)
  if (match[2] && !['VARCHAR', 'VARCHAR2', 'CHAR', 'DECIMAL', 'NUMERIC'].includes(match[1]!)) throw new Error(`${match[1]} 不支持填写长度`)
  if (['VARCHAR', 'VARCHAR2', 'CHAR'].includes(match[1]!) && !match[2]) throw new Error(`${match[1]} 需要长度`)
  if (match[3] && (!['DECIMAL', 'NUMERIC'].includes(match[1]!) || Number(match[3]) > Number(match[2]))) throw new Error('数值精度无效')
  return text
}
function defaultSQL(c: Draft) {
  if (c.defaultKind === 'none') return ''
  if (c.defaultKind === 'text') return literal(c.defaultValue)
  const value = c.defaultValue.trim()
  if (!/^(?:-?\d+(?:\.\d+)?|NULL|TRUE|FALSE|CURRENT_TIMESTAMP|CURRENT_DATE|CURRENT_TIME)$/i.test(value)) throw new Error('默认表达式仅支持数字、NULL、布尔值及当前日期时间')
  return value
}
function definition(c: Draft) {
  const type = columnType(c.type)
  if (c.identity && (!['INT', 'INTEGER', 'BIGINT', 'SMALLINT'].includes(type) || c.defaultKind !== 'none' || (props.driver === 'mysql' && !c.primary))) throw new Error('自增字段需要整数类型，不能设置默认值；MySQL 自增字段需同时设为主键')
  let sql = `${ident(c.name)} ${type}`
  if (c.identity && props.driver !== 'mysql') sql += props.driver === 'postgresql' ? ' GENERATED BY DEFAULT AS IDENTITY' : ' IDENTITY(1,1)'
  if (!c.nullable || c.primary) sql += ' NOT NULL'
  const def = defaultSQL(c); if (def) sql += ` DEFAULT ${def}`
  if (c.identity && props.driver === 'mysql') sql += ' AUTO_INCREMENT'
  if (props.driver === 'mysql' && c.comment) sql += ` COMMENT ${literal(c.comment)}`
  return sql
}
function build() {
  const target = `${ident(props.schema)}.${ident(table.value)}`, statements: string[] = []
  const active = columns.value.filter(c => !c.remove)
  if (!active.length) throw new Error('至少需要一个字段')
  const names = new Set<string>()
  for (const c of active) { const name = c.name.trim(); ident(name); const key = props.driver === 'postgresql' ? name : name.toUpperCase(); if (names.has(key)) throw new Error('字段名重复'); names.add(key); if (!c.original && !c.comment.trim()) throw new Error(`请填写字段 ${name} 的注释`) }
  if (newTable) {
    if (active.filter(c => c.identity).length > 1 && props.driver !== 'postgresql') throw new Error('当前数据库仅支持一个自增字段')
    const definitions = active.map(definition); const primary = active.filter(c => c.primary)
    if (primary.length) definitions.push(`PRIMARY KEY (${primary.map(c => ident(c.name)).join(', ')})`)
    statements.push(`CREATE TABLE ${target} (\n  ${definitions.join(',\n  ')}\n)${props.driver === 'mysql' && tableComment.value ? ` COMMENT=${literal(tableComment.value)}` : ''}`)
    if (props.driver !== 'mysql' && tableComment.value) statements.push(`COMMENT ON TABLE ${target} IS ${literal(tableComment.value)}`)
    if (props.driver !== 'mysql') for (const c of active) if (c.comment) statements.push(`COMMENT ON COLUMN ${target}.${ident(c.name)} IS ${literal(c.comment)}`)
  } else {
    for (const c of columns.value) {
      if (!c.original) { statements.push(`ALTER TABLE ${target} ADD ${props.driver === 'dm8' ? '' : 'COLUMN '}${definition(c)}`); if (props.driver !== 'mysql' && c.comment) statements.push(`COMMENT ON COLUMN ${target}.${ident(c.name)} IS ${literal(c.comment)}`); continue }
      if (c.remove) { statements.push(`ALTER TABLE ${target} DROP COLUMN ${ident(c.original.name)}`); continue }
      if (c.name !== c.original.name) statements.push(`ALTER TABLE ${target} RENAME COLUMN ${ident(c.original.name)} TO ${ident(c.name)}`)
      if (props.driver === 'postgresql') {
        if (c.typeChanged) statements.push(`ALTER TABLE ${target} ALTER COLUMN ${ident(c.name)} TYPE ${columnType(c.type)}`)
        if (c.nullable !== c.original.nullable) statements.push(`ALTER TABLE ${target} ALTER COLUMN ${ident(c.name)} ${c.nullable ? 'DROP' : 'SET'} NOT NULL`)
        if (c.defaultChanged) { const value = defaultSQL(c); statements.push(`ALTER TABLE ${target} ALTER COLUMN ${ident(c.name)} ${value ? 'SET DEFAULT ' + value : 'DROP DEFAULT'}`) }
        if (c.comment !== c.original.comment) statements.push(`COMMENT ON COLUMN ${target}.${ident(c.name)} IS ${literal(c.comment)}`)
      }
    }
    if (initial.value && tableComment.value !== initial.value.comment) statements.push(props.driver === 'mysql' ? `ALTER TABLE ${target} COMMENT=${literal(tableComment.value)}` : `COMMENT ON TABLE ${target} IS ${literal(tableComment.value)}`)
  }
  if (indexDraft.enabled) { if (!active.some(c => c.name === indexDraft.column)) throw new Error('请选择索引字段'); statements.push(`CREATE ${indexDraft.unique ? 'UNIQUE ' : ''}INDEX ${ident(indexDraft.name)} ON ${target} (${ident(indexDraft.column)})`) }
  if (!statements.length) throw new Error('没有需要保存的结构修改')
  return statements
}
async function generate() {
  if (!props.writable || loading.value || uncertain.value) return
  loading.value = true; error.value = ''
  try {
    const revision = draftRevision, statements = build()
    const structure = newTable ? await api<Structure>(endpoint('/structure', table.value)) : initial.value
    if (!structure) throw new Error('请先读取表结构')
    if (newTable && structure.exists) throw new Error('目标表已经存在')
    if (revision !== draftRevision) throw new Error('设计内容已变化，请重新预览')
    initial.value = structure; preview.value = statements; previewKey.value = JSON.stringify(statements); previewRevision = revision; section.value = 'sql'
  } catch (cause) { error.value = (cause as Error).message }
  finally { loading.value = false }
}
async function apply() {
  if (!initial.value || !preview.value.length || loading.value || !props.writable) return
  const statements = [...preview.value], fingerprint = initial.value.fingerprint, name = table.value
  if (!await props.confirm('确认表结构变更', `${props.production ? '【生产】' : ''}连接：${props.connectionName}\n数据库：${props.database || '默认'}\n表：${props.schema}.${name}\n将逐条执行 ${statements.length} 条语句，部分数据库的 DDL 无法回滚。`)) return
  if (previewKey.value !== JSON.stringify(statements) || previewRevision !== draftRevision) { error.value = '设计内容已变化，请重新预览'; return }
  loading.value = true; error.value = ''
  try {
    const result = await api<{ completed: number }>(endpoint('/structure/apply', name), { method: 'POST', headers: { 'X-OpsDeck-Database-Revision': props.revision }, body: JSON.stringify({ schema: props.schema, table: name, fingerprint, statements, confirmed: true }) })
    preview.value = []; emit('dirty', false); emit('changed'); emit('notify', `已执行 ${result.completed} 条结构变更，请重新打开设计页核对`)
  } catch (cause) { uncertain.value = true; error.value = cause instanceof TypeError ? '执行结果未确认，部分变更可能已生效，请关闭设计页并重新读取表结构。' : `${(cause as Error).message} 请关闭设计页并重新读取表结构。`; preview.value = [] }
  finally { loading.value = false }
}
</script>

<template>
  <section class="designer">
    <header><div><Icon name="grid" :size="17" /><strong><input v-if="newTable" v-model.trim="table" class="new-table-name" placeholder="填写新表名称" aria-label="新建表名称" :disabled="!writable || loading" /><template v-else>{{ table }}</template><small>{{ database ? database + ' / ' : '' }}{{ schema }} · 表设计</small></strong><span v-if="production" class="badge production-badge">生产环境</span></div><div><span v-if="dirty" class="draft-indicator">未应用的修改</span><button v-if="writable" class="secondary" :disabled="loading || uncertain" @click="generate">预览 SQL</button><button v-if="writable" class="primary" :disabled="loading || uncertain || !preview.length" @click="apply">应用变更</button></div></header>
    <nav class="designer-sections" aria-label="表设计分类"><button v-for="item in [['fields', '字段'], ['indexes', '索引'], ['constraints', '约束'], ['properties', '表属性'], ['sql', 'SQL 预览']]" :key="item[0]" :class="{ active: section === item[0] }" :aria-pressed="section === item[0]" @click="section = item[0]!">{{ item[1] }}<small v-if="item[0] === 'fields'">{{ columns.length }}</small></button></nav>
    <div class="designer-body" :inert="loading">
      <p v-if="error" class="inline-error" role="alert">{{ error }}</p><p v-if="!writable" class="designer-notice">只读连接 · 可查看结构</p><p v-else-if="!newTable && driver !== 'postgresql'" class="designer-notice">已有字段支持重命名、删除；完整类型和默认值修改请使用 SQL 编辑器。</p>
      <template v-if="section === 'fields'">
        <div class="designer-field-tools"><div><button v-if="writable" class="secondary" :disabled="loading || uncertain" @click="add"><Icon name="plus" :size="14" />添加字段</button><button v-if="writable" class="secondary" :disabled="!activeColumn || loading || uncertain" @click="removeActive"><Icon :name="activeColumn?.remove ? 'refresh' : 'trash'" :size="14" />{{ activeColumn?.remove ? '撤销删除' : '删除字段' }}</button></div><span class="muted">选择字段编辑详细属性 · 拖动表头边缘调整列宽</span></div>
        <div class="designer-scroll"><table :style="{ width: resize.widths.value.reduce((sum, value) => sum + value, 0) + 'px' }"><colgroup><col v-for="(width, index) in resize.widths.value" :key="index" :style="{ width: width + 'px' }" /></colgroup><thead><tr><th v-for="(heading, index) in headings" :key="heading">{{ heading }}<span class="column-resizer" @pointerdown="resize.start($event, index)" @pointermove="resize.move" @pointerup="resize.stop" @lostpointercapture="resize.stop" /></th></tr></thead><tbody><tr v-for="(column, index) in columns" :key="column.id" :class="{ selected: activeColumn?.id === column.id, removed: column.remove, added: !column.original, changed: changedColumn(column) }" :aria-selected="activeColumn?.id === column.id" @click="selectedId = column.id" @focusin="selectedId = column.id"><td><span class="field-number">{{ index + 1 }}</span><span v-if="column.remove" class="field-state removed-state">删</span><span v-else-if="!column.original" class="field-state">新</span><span v-else-if="changedColumn(column)" class="field-state changed-state">改</span></td><td><input v-model.trim="column.name" :aria-label="'字段名称 ' + (index + 1)" :disabled="!writable || loading || column.original?.generated || column.remove" /></td><td><span class="field-type" :title="column.type">{{ column.type }}</span></td><td><input :checked="!column.nullable" type="checkbox" :aria-label="column.name + '非空'" :disabled="!writable || loading || column.remove || column.original?.generated || (!!column.original && driver !== 'postgresql')" @change="column.nullable = !($event.target as HTMLInputElement).checked" /></td><td><input v-model="column.primary" type="checkbox" :aria-label="column.name + '主键'" :disabled="!writable || loading || column.remove || !newTable || !!column.original" /></td><td><input v-model="column.comment" :aria-label="column.name + '注释'" :title="column.comment" :disabled="!writable || loading || column.remove || (!!column.original && driver !== 'postgresql')" /></td></tr><tr v-if="!columns.length"><td colspan="6" class="table-empty">{{ loading ? '正在读取表结构…' : '暂无字段，点击添加字段开始设计' }}</td></tr></tbody></table></div>
        <section v-if="activeColumn" class="field-properties" aria-label="当前字段属性"><div class="field-properties-heading"><strong>{{ activeColumn.name || '未命名字段' }}</strong><span class="muted">字段属性<span v-if="activeColumn.original?.generated"> · 数据库生成字段</span></span></div><div class="property-grid"><label>完整类型<div class="property-action"><input v-model="activeColumn.type" :disabled="!writable || activeColumn.remove || !!activeColumn.original && !activeColumn.typeChanged" :list="'types-' + connectionId" aria-label="字段完整类型" placeholder="例如 VARCHAR(255)" /><button v-if="writable && driver === 'postgresql' && activeColumn.original && !activeColumn.original.generated && !activeColumn.typeChanged && !activeColumn.remove" class="text-button" @click="activeColumn.typeChanged = true">修改</button></div></label><label>默认值<template v-if="!activeColumn.original || activeColumn.defaultChanged"><div class="property-action"><select v-model="activeColumn.defaultKind" :disabled="!writable || activeColumn.remove" aria-label="默认值类型"><option value="none">无默认值</option><option value="text">文本</option><option value="expression">表达式</option></select><input v-if="activeColumn.defaultKind !== 'none'" v-model="activeColumn.defaultValue" :disabled="!writable || activeColumn.remove" aria-label="字段默认值" /></div></template><div v-else class="property-action"><input :value="activeColumn.original.default || '无默认值'" disabled aria-label="已有默认值" /><button v-if="writable && driver === 'postgresql' && !activeColumn.original.generated && !activeColumn.remove" class="text-button" @click="editDefault(activeColumn)">修改</button></div></label><label class="property-comment">完整注释<textarea v-model="activeColumn.comment" rows="2" :disabled="!writable || activeColumn.remove || (!!activeColumn.original && driver !== 'postgresql')" aria-label="字段完整注释" /></label><label v-if="newTable" class="checkbox"><input v-model="activeColumn.identity" type="checkbox" :disabled="!writable || activeColumn.remove" />自增字段</label></div></section>
      </template>
      <section v-else-if="section === 'indexes'" class="designer-detail"><h3>索引</h3><p class="muted">现有索引定义</p><pre v-for="item in initial?.indexes || []" :key="item">{{ item }}</pre><p v-if="!initial?.indexes.length" class="muted">暂无索引</p><div v-if="writable" class="index-editor"><label class="checkbox"><input v-model="indexDraft.enabled" type="checkbox" />新增索引</label><div v-if="indexDraft.enabled" class="property-grid"><label>索引名称<input v-model.trim="indexDraft.name" aria-label="索引名称" /></label><label>索引字段<select v-model="indexDraft.column" aria-label="索引字段"><option value="">选择字段</option><option v-for="column in columns.filter(c => !c.remove && c.name)" :key="column.id" :value="column.name">{{ column.name }}</option></select></label><label class="checkbox"><input v-model="indexDraft.unique" type="checkbox" />唯一索引</label></div></div></section>
      <section v-else-if="section === 'constraints'" class="designer-detail"><h3>约束</h3><p class="muted">展示数据库现有约束，完整修改请使用 SQL 编辑器。</p><pre v-for="item in initial?.constraints || []" :key="item">{{ item }}</pre><p v-if="!initial?.constraints.length" class="muted">暂无约束</p></section>
      <section v-else-if="section === 'properties'" class="designer-detail"><h3>表属性</h3><div class="property-grid"><label>表名<input v-model.trim="table" :disabled="!newTable || !writable" /></label><label>模式<input :value="schema" disabled /></label><label class="property-comment">表注释<textarea v-model="tableComment" rows="3" :disabled="!writable" /></label></div></section>
      <section v-else class="designer-detail designer-preview"><template v-if="preview.length"><h3>待执行 SQL <small>{{ preview.length }} 条</small></h3><p class="muted">核对目标与语句后，点击右上角“应用变更”。设计内容变化后需要重新预览。</p><pre v-for="(statement, index) in preview" :key="index">{{ statement }};</pre></template><template v-else><h3>当前建表 SQL</h3><pre v-if="initial?.createSql">{{ initial.createSql }}</pre><p v-else class="muted">暂无建表 SQL。完成字段与表属性设计后，点击“预览 SQL”查看待执行语句。</p></template></section>
      <datalist :id="'types-' + connectionId"><option v-for="type in typeChoices" :key="type" :value="type" /></datalist>
    </div>
    <footer class="designer-summary"><span>{{ columns.filter(column => !column.remove).length }} 个字段</span><span class="summary-add">新增 {{ changes.added }}</span><span class="summary-change">修改 {{ changes.changed }}</span><span class="summary-remove">删除 {{ changes.removed }}</span><span v-if="indexDraft.enabled">新增索引 1</span><span v-if="initial && tableComment !== initial.comment">表注释已修改</span><span v-if="loading" role="status">处理中…</span></footer>
  </section>
</template>

<style scoped>
.designer{display:flex;flex:1;min-height:0;min-width:0;flex-direction:column}
.designer header,.designer header>div{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
.designer header{justify-content:space-between;padding:12px 16px;border-bottom:1px solid var(--border)}
.new-table-name{font-size:14px;width:240px;max-width:100%;min-height:30px}
.designer header strong{font-size:14px}.designer header strong small{display:block;font-size:11px;color:var(--text-3);font-weight:400;margin-top:2px}
.designer button{font-size:12px;min-height:28px}.draft-indicator{font-size:12px;color:var(--warn)}
.designer-sections{display:flex;flex-shrink:0;overflow:auto;border-bottom:1px solid var(--border);padding:0 12px;gap:8px;background:var(--surface-2)}
.designer-sections button{border-radius:0;padding:10px 14px;color:var(--text-3);border-bottom:2px solid transparent;white-space:nowrap}
.designer-sections button.active{color:var(--accent);border-color:var(--accent);background:var(--surface)}
.designer-sections small{font-size:11px;color:var(--text-3)}
.designer-body{display:flex;flex-direction:column;flex:1;min-height:0;overflow:auto}
.designer-body>.inline-error,.designer-notice{margin:0;padding:8px 16px;border-bottom:1px solid var(--border);font-size:12px}
.designer-notice{color:var(--text-3);background:var(--surface-2)}
.designer-field-tools,.designer-field-tools>div{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.designer-field-tools{justify-content:space-between;padding:8px 16px}
.designer-scroll{flex:1;min-height:160px;overflow:auto;border-top:1px solid var(--border);border-bottom:1px solid var(--border)}
.designer table{table-layout:fixed;border-collapse:separate;border-spacing:0;min-width:100%;font-size:12px}
.designer th,.designer td{text-align:left;padding:3px 10px;height:34px;border-right:1px solid var(--border);border-bottom:1px solid var(--border);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.designer th{position:sticky;top:0;z-index:2;background:var(--surface-2);color:var(--text-2);font-weight:500;height:36px}
.designer td:nth-child(2),.designer th:nth-child(2){position:sticky;left:0;background:var(--surface);z-index:1}
.designer th:nth-child(2){z-index:3;background:var(--surface-2)}
.column-resizer{position:absolute;right:0;top:0;width:7px;height:100%;cursor:col-resize;touch-action:none}.column-resizer:hover{background:var(--accent)}
.designer td input:not([type=checkbox]){width:100%;min-width:0;min-height:26px;border-color:transparent;background:transparent;padding:3px 0;font-size:12px}
.designer td input:not([type=checkbox]):focus{background:var(--surface);border-color:var(--accent);padding-left:5px;outline:none}
.designer td input:disabled{opacity:1;color:inherit;cursor:default}
.designer tbody tr:hover td{background:var(--surface-2)}
.designer tr.selected td{background:color-mix(in srgb,var(--accent) 20%,var(--surface))}
.designer tr.removed td{color:var(--err);text-decoration:line-through}
.field-number{color:var(--text-3);font-variant-numeric:tabular-nums}.field-state{font-size:10px;color:var(--ok);margin-left:5px}.changed-state{color:var(--warn)}.removed-state{color:var(--err)}
.field-type{font-family:var(--font-mono);font-size:12px}
.field-properties{padding:12px 16px 16px;max-height:290px;overflow:auto;flex-shrink:0;background:var(--surface-2)}
.field-properties-heading{display:flex;align-items:center;gap:12px;margin-bottom:10px}
.property-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px 20px;max-width:1000px}
.property-grid label{display:flex;flex-direction:column;gap:5px;color:var(--text-2);font-size:12px;min-width:0}.property-grid label.checkbox{flex-direction:row;align-items:center}
.property-grid input:not([type=checkbox]),.property-grid textarea,.property-grid select{width:100%;min-width:0;font-size:12px}
.property-action{display:flex;gap:8px;align-items:center;min-width:0}.property-action input{flex:1}.property-action select{max-width:130px}.property-action button{flex-shrink:0}
.property-comment{grid-column:1/-1}.property-comment textarea{resize:vertical}
.designer-detail{padding:20px;overflow:auto;flex:1}.designer-detail h3{margin-bottom:6px}
.designer-detail pre{white-space:pre-wrap;overflow-wrap:anywhere;background:var(--surface-2);border:1px solid var(--border);border-radius:var(--radius);padding:12px;font:12px/1.8 var(--font-mono)}
.index-editor{padding-top:16px;border-top:1px solid var(--border);margin-top:20px}.index-editor>.checkbox{display:flex;align-items:center;gap:8px;margin-bottom:12px}
.designer-summary{display:flex;align-items:center;gap:16px;flex-wrap:wrap;flex-shrink:0;padding:7px 16px;border-top:1px solid var(--border);font-size:12px;color:var(--text-3)}
.summary-add{color:var(--ok)}.summary-change{color:var(--warn)}.summary-remove{color:var(--err)}
@media(max-width:700px){.property-grid{grid-template-columns:1fr}.designer-field-tools>.muted{display:none}.designer header{align-items:flex-start}.field-properties{max-height:240px}.designer-summary{gap:8px}}
</style>
