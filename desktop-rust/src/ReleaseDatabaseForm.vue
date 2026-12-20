<script setup lang="ts">
// 作者：Lethe；创建日期：2026-11-05。发布弹窗中的数据库变更表单，检查通过后才允许进入确认步骤。
import { computed, onBeforeUnmount, reactive, ref, watch } from 'vue'
import { api, post } from './api'
import type { ReleaseDatabaseDraft, ReleaseDatabaseOption, ReleaseTableInfo } from './types'

const props = defineProps<{ busy: boolean; standalone?: boolean }>()
const emit = defineEmits<{ change: [draft: ReleaseDatabaseDraft | null, ready: boolean] }>()

const enabled = ref(!!props.standalone)
const options = ref<ReleaseDatabaseOption[]>([])
const loading = ref(false)
const loadError = ref('')
const checking = ref(false)
const checkError = ref('')
const manualTable = ref('')
const form = reactive({ connectionId: '', database: '', schema: '', phase: 'before' as 'before' | 'after', sql: '', rollbackSql: '', noBackup: false })
const databases = ref<string[]>([])
const schemas = ref<string[]>([])
const catalogLoading = ref(false), schemaLoading = ref(false)
const catalogError = ref(''), schemaError = ref('')
const dragging = ref<'sql' | 'rollbackSql' | ''>('')
const reading = reactive({ sql: false, rollbackSql: false })
const fileNames = reactive({ sql: '', rollbackSql: '' })
const fileRequests = { sql: 0, rollbackSql: 0 }
let disposed = false
onBeforeUnmount(() => { disposed = true })
const tables = ref<ReleaseTableInfo[]>([])
const suggestions = ref<ReleaseTableInfo[]>([])
const result = ref<{ statements: number; rollbackStatements: number; key: string } | null>(null)
const connection = computed(() => options.value.find(item => item.id === form.connectionId))
const driverName: Record<string, string> = { mysql: 'MySQL', postgresql: 'PostgreSQL', dm8: '达梦 DM8' }

// 检查结果与当时的输入绑定，任何改动都需要重新检查。
const inputKey = computed(() => JSON.stringify([form.connectionId, form.database, form.schema, form.sql, form.rollbackSql, tables.value.map(t => t.schema + '.' + t.table)]))
const targetReady = computed(() => !!connection.value && !catalogLoading.value && !schemaLoading.value && !catalogError.value && !schemaError.value && schemas.value.includes(form.schema) && (connection.value.driver !== 'postgresql' || databases.value.includes(form.database)))
const ready = computed(() => targetReady.value && !reading.sql && !reading.rollbackSql && !!result.value && result.value.key === inputKey.value && tables.value.every(t => t.exists) && (tables.value.length > 0 || form.noBackup))

function defaultSchema(item?: ReleaseDatabaseOption) {
  if (!item) return ''
  if (item.driver === 'postgresql') return 'public'
  if (item.driver === 'dm8') return item.database || item.username.toUpperCase()
  return item.database
}
async function load() {
  loading.value = true
  loadError.value = ''
  try {
    options.value = await api<ReleaseDatabaseOption[]>('/api/release-databases')
    if (!options.value.some(item => item.id === form.connectionId)) form.connectionId = options.value[0]?.id || ''
  } catch (e) {
    loadError.value = (e as Error).message
  } finally {
    loading.value = false
  }
}
watch(enabled, value => { if (value && !options.value.length) void load() }, { immediate: true })
watch(() => form.connectionId, () => { form.database = connection.value?.driver === 'postgresql' ? connection.value.database : ''; form.schema = ''; tables.value = []; suggestions.value = []; result.value = null })
watch(() => form.schema, () => { tables.value = []; suggestions.value = []; result.value = null; checkError.value = '' })
watch([enabled, () => form.connectionId], async (_value, _old, cleanup) => {
  const item = connection.value
  databases.value = []; catalogError.value = ''; catalogLoading.value = false
  if (!enabled.value || !item || item.driver !== 'postgresql') return
  const controller = new AbortController()
  cleanup(() => controller.abort())
  catalogLoading.value = true
  try {
    const names = await api<string[]>(`/api/release-databases/${encodeURIComponent(item.id)}/catalog`, { signal: controller.signal })
    if (controller.signal.aborted) return
    databases.value = names
    form.database = names.includes(item.database) ? item.database : names[0] || ''
    if (!names.length) catalogError.value = '该连接下没有可连接的数据库'
  } catch (error) { if (!controller.signal.aborted) catalogError.value = (error as Error).message }
  finally { if (!controller.signal.aborted) catalogLoading.value = false }
})
watch([enabled, () => form.connectionId, () => form.database], async (_value, _old, cleanup) => {
  const item = connection.value
  schemas.value = []; form.schema = ''; schemaError.value = ''; schemaLoading.value = false
  tables.value = []; suggestions.value = []; result.value = null; checkError.value = ''
  if (!enabled.value || !item || (item.driver === 'postgresql' && !form.database)) return
  const controller = new AbortController()
  cleanup(() => controller.abort())
  schemaLoading.value = true
  try {
    const query = item.driver === 'postgresql' ? `?database=${encodeURIComponent(form.database)}` : ''
    const names = await api<string[]>(`/api/release-databases/${encodeURIComponent(item.id)}/schemas${query}`, { signal: controller.signal })
    if (controller.signal.aborted) return
    schemas.value = names
    const preferred = defaultSchema(item)
    form.schema = names.includes(preferred) ? preferred : names[0] || ''
    if (!names.length) schemaError.value = '所选数据库下没有可用的模式或库'
  } catch (error) { if (!controller.signal.aborted) schemaError.value = (error as Error).message }
  finally { if (!controller.signal.aborted) schemaLoading.value = false }
})
watch([enabled, ready, () => form.phase, () => form.noBackup, inputKey], () => {
  // 未勾选时不附带数据库变更，视为可以继续；勾选但没有可用连接时不能继续。
  if (!enabled.value || !connection.value) { emit('change', null, !enabled.value); return }
  emit('change', {
    connectionId: connection.value.id, connectionName: connection.value.name, driver: connection.value.driver, production: connection.value.production, revision: connection.value.revision,
    database: form.database, schema: form.schema.trim(), phase: form.phase, sql: form.sql, rollbackSql: form.rollbackSql,
    tables: tables.value.map(t => ({ schema: t.schema, table: t.table })), noBackup: form.noBackup && !tables.value.length, statements: result.value?.statements || 0,
  }, ready.value)
}, { immediate: true })

async function check() {
  if (!connection.value || checking.value || !targetReady.value || reading.sql || reading.rollbackSql) return
  checking.value = true
  checkError.value = ''
  const before = inputKey.value
  try {
    const response = await post<{ statements: number; rollbackStatements: number; suggestions: ReleaseTableInfo[]; tables: ReleaseTableInfo[] }>(`/api/release-databases/${connection.value.id}/check`, { database: form.database, schema: form.schema.trim(), sql: form.sql, rollbackSql: form.rollbackSql, tables: tables.value.map(t => ({ schema: t.schema, table: t.table })) })
    // 切库、切模式或修改脚本后，旧请求不得把旧库的备份表写回表单。
    if (disposed || before !== inputKey.value || !enabled.value) return
    // 首次检查时自动选中脚本涉及且实际存在的表，提交者仍可移除。
    const first = !tables.value.length && !result.value
    tables.value = response.tables
    suggestions.value = response.suggestions
    if (first) for (const item of response.suggestions) if (item.exists) addTable(item)
    // 后端返回规范表名后再记录检查结果；请求期间脚本被修改则视为未检查。
    result.value = { statements: response.statements, rollbackStatements: response.rollbackStatements, key: inputKey.value }
    if (first && response.suggestions.some(item => item.exists)) form.noBackup = false
  } catch (e) {
    if (disposed || before !== inputKey.value || !enabled.value) return
    checkError.value = (e as Error).message
    result.value = null
  } finally {
    checking.value = false
  }
}
function sameTable(a: { schema: string; table: string }, b: { schema: string; table: string }) { return a.schema === b.schema && a.table === b.table }
function addTable(item: ReleaseTableInfo) { if (!tables.value.some(t => sameTable(t, item))) tables.value = [...tables.value, item] }
function removeTable(item: ReleaseTableInfo) { tables.value = tables.value.filter(t => !sameTable(t, item)) }
function addManual() {
  const text = manualTable.value.trim()
  if (!text) return
  const dot = text.indexOf('.')
  const schema = dot > 0 ? text.slice(0, dot) : form.schema.trim()
  const table = dot > 0 ? text.slice(dot + 1) : text
  // 手动添加的表需要重新检查，确认存在后才允许提交。
  addTable({ schema, table, rows: 0, exists: false })
  manualTable.value = ''
}
async function readFile(file: File, target: 'sql' | 'rollbackSql') {
  if (props.busy) return
  const request = ++fileRequests[target]
  reading[target] = false
  if (!/\.sql$/i.test(file.name)) { checkError.value = '请选择 .sql 脚本文件'; return }
  if (file.size > 1024 * 1024) { checkError.value = '脚本文件不能超过 1 MiB'; return }
  reading[target] = true; checkError.value = ''
  try {
    const content = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer())
    if (disposed || request !== fileRequests[target] || props.busy) return
    form[target] = content; fileNames[target] = file.name
  } catch { if (!disposed && request === fileRequests[target]) checkError.value = '脚本读取失败，请确认文件是 UTF-8 编码的 SQL 文本' }
  finally { if (request === fileRequests[target]) reading[target] = false }
}
async function loadFile(event: Event, target: 'sql' | 'rollbackSql') {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file) return
  await readFile(file, target)
}
function dragOver(event: DragEvent, target: 'sql' | 'rollbackSql') {
  if (!event.dataTransfer?.types.includes('Files')) return
  event.preventDefault(); event.stopPropagation()
  event.dataTransfer.dropEffect = props.busy ? 'none' : 'copy'
  if (!props.busy) dragging.value = target
}
function dragLeave(event: DragEvent) {
  if (!(event.relatedTarget instanceof Node) || !(event.currentTarget as HTMLElement).contains(event.relatedTarget)) dragging.value = ''
}
async function dropFile(event: DragEvent, target: 'sql' | 'rollbackSql') {
  dragging.value = ''
  if (props.busy) return
  const files = event.dataTransfer?.files
  if (!files || files.length !== 1) { checkError.value = '每次请拖入一个 .sql 文件'; return }
  await readFile(files[0]!, target)
}
function rows(value: number) { return value.toLocaleString('zh-CN') }
</script>

<template>
  <section class="release-database" :class="{ open: enabled }">
    <label v-if="!standalone" class="ui-switch-row"><span><strong>附带数据库变更（可选）</strong></span><input v-model="enabled" type="checkbox" role="switch" class="ui-switch ui-switch-sm" :disabled="busy" /></label>
    <template v-if="enabled">
      <p v-if="loading" class="muted">正在读取可用的数据库连接…</p>
      <p v-else-if="loadError" class="inline-error">{{ loadError }}</p>
      <p v-else-if="!options.length" class="warning">没有可用的数据库连接。连接不能为只读；操作员只能使用管理员在数据库工作台开启了“允许发布联动”的连接。</p>
      <template v-else>
        <div class="release-database-grid">
          <label>数据库连接<select v-model="form.connectionId" :disabled="busy"><option v-for="item in options" :key="item.id" :value="item.id">{{ item.name }} · {{ driverName[item.driver] || item.driver }}{{ item.production ? ' · 生产' : '' }}</option></select></label>
          <label v-if="connection?.driver === 'postgresql'">数据库<select v-model="form.database" :disabled="busy || catalogLoading" required><option value="" disabled>{{ catalogLoading ? '正在读取数据库…' : '请选择数据库' }}</option><option v-for="name in databases" :key="name" :value="name">{{ name }}</option></select></label>
          <label>{{ connection?.driver === 'mysql' ? '数据库' : '模式' }}<select v-model="form.schema" :disabled="busy || schemaLoading || !schemas.length" required><option value="" disabled>{{ schemaLoading ? '正在读取…' : connection?.driver === 'mysql' ? '请选择数据库' : '请选择模式' }}</option><option v-for="name in schemas" :key="name" :value="name">{{ name }}</option></select></label>
        </div>
        <p v-if="catalogError || schemaError" class="inline-error" role="alert">{{ catalogError || schemaError }}</p>
        <p v-if="connection?.production" class="warning">这是生产数据库。提交前会单独确认，且不受“减少二次确认”影响。</p>
        <fieldset v-if="!standalone" class="release-database-phase" :disabled="busy">
          <legend>执行时机</legend>
          <label class="checkbox"><input v-model="form.phase" type="radio" value="before" /><span>应用切换前：变更失败则不发布应用（适合新增表、字段等向后兼容的变更）</span></label>
          <label class="checkbox"><input v-model="form.phase" type="radio" value="after" /><span>发布验证通过后：应用发布成功后再执行（适合删除旧字段等收尾变更）</span></label>
        </fieldset>
        <div class="release-sql-drop" :class="{ dragging: dragging === 'sql' }" @dragover="dragOver($event, 'sql')" @dragleave="dragLeave" @drop.prevent.stop="dropFile($event, 'sql')">
          <label>变更脚本<textarea v-model="form.sql" class="mono" rows="7" spellcheck="false" :disabled="busy || reading.sql" placeholder="可直接拖入 .sql 文件，或粘贴 SQL。每条语句以分号结束；MySQL 过程可用 DELIMITER，达梦过程块以独占一行的 / 结束" /></label>
          <div class="release-database-file"><span class="muted">{{ reading.sql ? '正在读取文件…' : fileNames.sql || '支持拖入一个 UTF-8 .sql 文件，最大 1 MiB' }}</span><label class="text-button">载入 .sql 文件<input type="file" accept=".sql" hidden :disabled="busy || reading.sql" @change="loadFile($event, 'sql')" /></label></div>
        </div>
        <details class="release-database-rollback release-sql-drop" :class="{ dragging: dragging === 'rollbackSql' }" @dragover="dragOver($event, 'rollbackSql')" @dragleave="dragLeave" @drop.prevent.stop="dropFile($event, 'rollbackSql')">
          <summary>回滚脚本（可选，恢复数据库时先执行，用于撤销结构变更）</summary>
          <textarea v-model="form.rollbackSql" class="mono" rows="4" spellcheck="false" :disabled="busy || reading.rollbackSql" placeholder="可拖入 .sql 文件；例如 ALTER TABLE member DROP COLUMN level;" />
          <div class="release-database-file"><span class="muted">{{ reading.rollbackSql ? '正在读取文件…' : fileNames.rollbackSql || '支持拖入 .sql 文件，最大 1 MiB' }}</span><label class="text-button">载入 .sql 文件<input type="file" accept=".sql" hidden :disabled="busy || reading.rollbackSql" @change="loadFile($event, 'rollbackSql')" /></label></div>
        </details>
        <div class="release-database-tables">
          <strong>执行前备份的表</strong>
          <p class="muted">在同一库内复制为 <code>表名__osbak_时间_随机</code>。检查时会自动识别脚本涉及的表，请人工核对；未识别的表可手动添加。</p>
          <ul v-if="tables.length">
            <li v-for="item in tables" :key="item.schema + '.' + item.table" :class="{ missing: !item.exists && !!result }"><code>{{ item.schema === form.schema ? item.table : item.schema + '.' + item.table }}</code><small>{{ !result ? '待检查' : item.exists ? `约 ${rows(item.rows)} 行` : '表不存在' }}</small><button type="button" class="text-button" :disabled="busy" :aria-label="'移除 ' + item.table" @click="removeTable(item)">移除</button></li>
          </ul>
          <p v-if="suggestions.some(item => !item.exists)" class="muted">脚本中识别到但当前不存在的表（例如新建表）无需备份：{{ suggestions.filter(item => !item.exists).map(item => item.table).join('、') }}</p>
          <div class="release-database-manual"><input v-model="manualTable" :disabled="busy" placeholder="表名或 库.表名" @keydown.enter.prevent="addManual" /><button type="button" class="secondary" :disabled="busy || !manualTable.trim()" @click="addManual">添加</button></div>
          <label v-if="!tables.length" class="checkbox"><input v-model="form.noBackup" type="checkbox" :disabled="busy" /><span>本次不备份任何表（变更失败后无法自动恢复数据）</span></label>
        </div>
        <div class="release-database-check">
          <button type="button" class="secondary" :disabled="busy || checking || reading.sql || reading.rollbackSql || !targetReady || !form.sql.trim()" @click="check">{{ checking ? '检查中…' : '检查脚本与备份表' }}</button>
          <span v-if="ready" class="badge green">已检查：{{ result!.statements }} 条语句{{ result!.rollbackStatements ? `，回滚 ${result!.rollbackStatements} 条` : '' }}</span>
          <span v-else-if="result && result.key !== inputKey" class="muted">内容已修改，请重新检查</span>
          <span v-else-if="result && tables.some(t => !t.exists)" class="inline-error">有表不存在，请移除后重新检查</span>
          <span v-else-if="result && !tables.length && !form.noBackup" class="muted">请选择备份表，或勾选本次不备份</span>
        </div>
        <p v-if="checkError" class="inline-error" role="alert">{{ checkError }}</p>
        <p class="muted">PostgreSQL 整个脚本在一个事务中执行，失败时全部回滚；MySQL 与达梦的结构变更会隐式提交，失败时停在出错语句，已生效部分需通过“恢复数据库”处理。恢复只写回表数据，结构回退依赖回滚脚本。</p>
      </template>
    </template>
  </section>
</template>

<style scoped>
.release-database{border:1px solid var(--border);border-radius:var(--radius);padding:10px 12px;margin-top:12px}
.release-database.open{background:var(--surface-2)}
.release-database textarea{width:100%;font-size:12px;resize:vertical}
.release-database-grid{display:grid;grid-template-columns:minmax(0,1.4fr) minmax(0,1fr);gap:12px;margin-top:8px}
.release-database-phase{border:0;padding:0;margin:8px 0;display:grid;gap:4px}
.release-database-phase legend{font-size:12px;color:var(--text-2);margin-bottom:4px}
.release-database-file{display:flex;justify-content:space-between;align-items:center;gap:12px;margin:4px 0 8px;font-size:12px;flex-wrap:wrap}
.release-sql-drop{border:1px dashed transparent;border-radius:var(--radius);padding:4px;margin:0 -5px}
.release-sql-drop.dragging{border-color:var(--accent);background:var(--accent-soft,var(--surface))}
.release-database-rollback{margin-bottom:8px}
.release-database-rollback summary{cursor:pointer;font-size:12px;color:var(--text-2);margin-bottom:6px}
.release-database-tables{border-top:1px solid var(--border);padding-top:8px;margin-top:8px}
.release-database-tables>strong{font-size:13px;font-weight:500}
.release-database-tables ul{list-style:none;padding:0;margin:6px 0;display:grid;gap:4px}
.release-database-tables li{display:flex;align-items:center;gap:8px;font-size:12px}
.release-database-tables li small{color:var(--text-3)}
.release-database-tables li.missing small{color:var(--err)}
.release-database-tables li button{margin-left:auto}
.release-database-manual{display:flex;gap:8px;margin:6px 0}
.release-database-manual input{flex:1}
.release-database-check{display:flex;align-items:center;flex-wrap:wrap;gap:8px;margin:10px 0 4px}
@media(max-width:600px){.release-database-grid{grid-template-columns:minmax(0,1fr)}}
</style>
