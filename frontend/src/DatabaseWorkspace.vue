<script setup lang="ts">
// 作者：Lethe；创建日期：2026-10-30。2026-11-04 按重设计方案统一样式。
import { computed, onBeforeUnmount, reactive, ref, watch } from 'vue'
import { api, post } from './api'
import Icon from './Icon.vue'
import SpringModal from './SpringModal.vue'
import DatabaseGrid from './DatabaseGrid.vue'
import DatabaseSQL from './DatabaseSQL.vue'
import DatabaseDesigner from './DatabaseDesigner.vue'

const props = defineProps<{ active: boolean; admin: boolean }>()
const emit = defineEmits<{ notify: [message: string, error?: boolean]; 'ask-sql': [target: string, context: string] }>()
type Connection = { id: string; revision: string; name: string; driver: 'mysql' | 'postgresql' | 'dm8'; host: string; port: number; database: string; username: string; tls: boolean; readOnly: boolean; production: boolean; releaseLinked?: boolean; hasPassword: boolean; sshEnabled: boolean; sshHost: string; sshPort: number; sshUsername: string; sshFingerprint: string; hasSshCredentials: boolean }
type Column = { name: string; type: string; nullable: boolean; default: string; comment: string; primary: boolean; generated: boolean; binary: boolean }
type Value = string | number | boolean | null
type TableName = { schema: string; name: string; comment?: string; estimatedRows?: number | null }
type Tab = { id: string; connectionId: string; database: string; revision: string; kind: 'table' | 'sql' | 'design'; title: string; schema: string; table: string; page: number; pageSize: number; more: boolean; filterColumn: string; filterValue: string; filterNull: boolean; columns: Column[]; rows: Value[][]; edits: Record<number, Record<string, Value>>; added: Record<string, Value>[]; deleted: number[]; sql: string; resultColumns: string[]; resultRows: Value[][]; resultMessage: string; results: { columns: string[]; rows: Value[][]; truncated: boolean }[]; structure: boolean; busy: boolean; uncertain: boolean; error: string }
type Structure = { exists: boolean; fingerprint: string; createSql: string }
type TableTarget = { connectionId: string; database: string; schema: string; table: string; revision: string; driver: Connection['driver']; connectionName: string; production: boolean }
const connections = ref<Connection[]>([])
const connectionId = ref('')
const tables = ref<TableName[]>([])
const otherSchemas = ref<string[]>([])
const databases = ref<string[]>([])
const selectedDatabase = ref('')
const openedDatabases = ref<string[]>([])
const pgTrees = ref<Record<string, { schemas: string[]; tables: TableName[]; loading: boolean; error: string }>>(Object.create(null))
const pgExpanded = ref<string[]>([])
const expanded = ref<string[]>([])
const filter = ref('')
const selectedSchema = ref('')
const objectFilter = ref('')
const objectSelection = ref('')
const schemaTables = computed(() => (current.value?.driver === 'postgresql' ? pgTrees.value[selectedDatabase.value]?.tables || [] : tables.value).filter(table => table.schema === selectedSchema.value))
const visibleObjects = computed(() => {
  const text = objectFilter.value.trim().toLowerCase()
  return schemaTables.value.filter(table => `${table.name} ${table.comment || ''}`.toLowerCase().includes(text))
})
const selectedObject = computed(() => schemaTables.value.find(table => table.name === objectSelection.value))
function browseSchema(schema: string, database = '') {
  selectedSchema.value = schema; selectedDatabase.value = database; activeId.value = ''; objectFilter.value = ''; objectSelection.value = ''
}
function designObject(create = false) {
  const target = tableTarget(selectedSchema.value, create ? '' : objectSelection.value, selectedDatabase.value)
  if (target) openDesigner(target)
}
const searchLoading = ref(false)
let searchGeneration = 0
let searchTimer: ReturnType<typeof setTimeout> | undefined
const confirmDialog = ref<{ title: string; message: string; resolve: (value: boolean) => void } | null>(null)
const preview = ref<{ sql: string; args: Value[] }[] | null>(null)
const gridEpoch = reactive<Record<string, number>>({})
function askConfirm(title: string, message: string) { return new Promise<boolean>(resolve => { confirmDialog.value = { title, message, resolve } }) }
function finishConfirm(value: boolean) { const dialog = confirmDialog.value; confirmDialog.value = null; dialog?.resolve(value) }
const tabs = ref<Tab[]>([])
const activeId = ref('')
const editorOpen = ref(false)
const failedSQL = reactive<Record<string, string>>({})
const loading = ref(false)
const tableLoading = ref(false)
const formBusy = ref(false)
const formError = ref('')
const detectedFingerprint = ref('')
const connectionMenu = ref<{ item: Connection; x: number; y: number } | null>(null)
const tableMenu = ref<{ target: TableTarget; x: number; y: number } | null>(null)
const designDirty = reactive<Record<string, boolean>>({})
const designBusy = reactive<Record<string, boolean>>({})
const actionBusy = reactive<Record<string, boolean>>({})
const ddlText = ref('')
const renameTarget = ref<TableTarget | null>(null)
const renameValue = ref('')
let idleTimer: ReturnType<typeof setTimeout> | undefined
let sequence = 0
let tableRequest = 0
const form = reactive({ id: '', name: '', driver: 'mysql' as Connection['driver'], host: '', port: 3306, database: '', username: '', password: '', tls: false, readOnly: true, production: false, releaseLinked: false, sshEnabled: false, sshHost: '', sshPort: 22, sshUsername: '', sshFingerprint: '', sshPassword: '', sshPrivateKey: '', sshPassphrase: '', hasSshCredentials: false })
const current = computed(() => connections.value.find(item => item.id === connectionId.value))
const selected = computed(() => tabs.value.find(tab => tab.id === activeId.value))
const visibleTabs = computed(() => tabs.value.filter(tab => tab.connectionId === connectionId.value))
const groups = computed(() => {
  const result = new Map<string, TableName[]>()
  const text = filter.value.trim().toLowerCase()
  for (const schema of otherSchemas.value) if (!text || schema.toLowerCase().includes(text)) result.set(schema, [])
  for (const table of tables.value) {
    if (text && !`${table.schema}.${table.name}`.toLowerCase().includes(text)) continue
    const group = result.get(table.schema) || []; group.push(table); result.set(table.schema, group)
  }
  return [...result.entries()]
})
const pending = (tab: Tab) => Object.keys(tab.edits).length + tab.added.length + tab.deleted.length
const hasUnsaved = () => tabs.value.some(tab => pending(tab) || (tab.kind === 'sql' && tab.sql.trim()) || (tab.kind === 'design' && designDirty[tab.id]))
async function useAssistantSQL(target: string, sql: string) {
  const tab = tabs.value.find(item => item.id === target && item.kind === 'sql')
  if (!tab) { emit('notify', '原 SQL 标签已关闭，无法插入', true); return false }
  if (tab.sql.trim() && !await askConfirm('替换 SQL', `替换「${tab.database || tab.title}」SQL 标签中的内容？`)) return false
  if (!connections.value.some(item => item.id === tab.connectionId)) { emit('notify', '原数据库连接已不存在', true); return false }
  tab.sql = sql
  if (connectionId.value !== tab.connectionId) await choose(tab.connectionId)
  if (!tabs.value.includes(tab)) { emit('notify', '原 SQL 标签已关闭，无法插入', true); return false }
  activeId.value = tab.id
  return true
}
defineExpose({ hasUnsaved, useAssistantSQL })
function beforeUnload(event: BeforeUnloadEvent) { if (hasUnsaved()) { event.preventDefault(); event.returnValue = '' } }
window.addEventListener('beforeunload', beforeUnload)
onBeforeUnmount(() => { window.removeEventListener('beforeunload', beforeUnload); clearTimeout(searchTimer); clearTimeout(idleTimer); finishConfirm(false) })
const canEdit = computed(() => !!current.value && !current.value.readOnly)
const primary = (tab: Tab) => tab.columns.some(column => column.primary)
const endpoint = (id: string, action = '') => `/api/databases/${encodeURIComponent(id)}${action}`
const targetEndpoint = (id: string, action: string, database: string) => endpoint(id, action) + (database ? `?database=${encodeURIComponent(database)}` : '')
function makeTab(kind: Tab['kind'], title: string, schema = '', table = ''): Tab {
  return { id: String(++sequence), connectionId: connectionId.value, database: current.value?.driver === 'postgresql' ? selectedDatabase.value : '', revision: current.value?.revision || '', kind, title, schema: schema || (kind === 'sql' ? selectedSchema.value : ''), table, page: 1, pageSize: 50, more: false, filterColumn: '', filterValue: '', filterNull: false, columns: [], rows: [], edits: {}, added: [], deleted: [], sql: '', resultColumns: [], resultRows: [], resultMessage: '', results: [], structure: false, busy: false, uncertain: false, error: '' }
}
async function loadConnections() {
  if (!props.admin || loading.value) return
  loading.value = true
  try {
    connections.value = await api<Connection[]>('/api/databases')
    if (connectionId.value && !connections.value.some(item => item.id === connectionId.value)) { connectionId.value = ''; tables.value = []; tabs.value = []; activeId.value = '' }
  } catch (error) { emit('notify', (error as Error).message, true) }
  finally { loading.value = false }
}
watch(() => props.active, active => { if (active) void loadConnections() }, { immediate: true })
async function choose(id: string) {
  objectFilter.value = ''; objectSelection.value = ''; ++tableRequest; ++searchGeneration; connectionId.value = id; tables.value = []; otherSchemas.value = []; expanded.value = []; filter.value = ''; databases.value = []; selectedDatabase.value = ''; selectedSchema.value = ''; openedDatabases.value = []; pgTrees.value = Object.create(null); pgExpanded.value = []
  activeId.value = tabs.value.find(tab => tab.connectionId === id)?.id || ''
  scheduleDisconnect()
  await refreshTables()
}
function scheduleDisconnect() {
  clearTimeout(idleTimer)
  if (!connectionId.value) return
  idleTimer = setTimeout(() => {
    if (tableLoading.value || tabs.value.some(tab => tab.connectionId === connectionId.value && (tab.busy || designBusy[tab.id])) || confirmDialog.value || editorOpen.value || preview.value) { scheduleDisconnect(); return }
    void choose(''); emit('notify', '连接已因空闲自动收起，未提交草稿仍保留')
  }, 10 * 60 * 1000)
}
function showConnectionMenu(event: MouseEvent, item: Connection) { event.preventDefault(); connectionMenu.value = { item, x: Math.max(0, Math.min(event.clientX, window.innerWidth - 190)), y: Math.max(0, Math.min(event.clientY, window.innerHeight - 210)) } }
function disconnect(item: Connection) { connectionMenu.value = null; if (connectionId.value === item.id) { void choose(''); emit('notify', '连接已断开，未提交草稿仍保留') } }
async function refreshTables() {
  if (!connectionId.value) return
  const id = connectionId.value, request = ++tableRequest; tableLoading.value = true
  try {
    if (current.value?.driver === 'postgresql') {
      const data = await api<string[]>(endpoint(id, '/catalog'))
      if (request !== tableRequest || connectionId.value !== id) return
      databases.value = data
      const opened = openedDatabases.value.filter(name => data.includes(name))
      openedDatabases.value = opened
      if (!data.includes(selectedDatabase.value)) selectedDatabase.value = ''
      pgTrees.value = Object.create(null)
      await Promise.all(opened.map(name => loadPgDatabase(name, id, request)))
      return
    }
    const [data, schemas] = await Promise.all([api<TableName[]>(endpoint(id, '/tables')), api<string[]>(endpoint(id, '/schemas')).catch(() => [] as string[])])
    if (request !== tableRequest || connectionId.value !== id) return
    tables.value = data; otherSchemas.value = schemas; expanded.value = [...new Set(data.map(item => item.schema))]
  } catch (error) { if (request === tableRequest) emit('notify', (error as Error).message, true) }
  finally { if (request === tableRequest) tableLoading.value = false }
}
async function loadPgDatabase(name: string, id: string, request: number) {
  pgTrees.value[name] = { schemas: [], tables: [], loading: true, error: '' }
  try {
    const [schemas, items] = await Promise.all([api<string[]>(targetEndpoint(id, '/schemas', name)), api<TableName[]>(targetEndpoint(id, '/tables', name))])
    if (request !== tableRequest || connectionId.value !== id) return
    pgTrees.value[name] = { schemas, tables: items, loading: false, error: '' }
  } catch (error) {
    if (request === tableRequest && connectionId.value === id) pgTrees.value[name] = { schemas: [], tables: [], loading: false, error: (error as Error).message }
  }
}
function toggleDatabase(name: string) {
  if (selectedDatabase.value !== name) selectedSchema.value = ''
  selectedDatabase.value = name
  if (openedDatabases.value.includes(name)) { openedDatabases.value = openedDatabases.value.filter(item => item !== name); return }
  openedDatabases.value.push(name)
  if (!pgTrees.value[name] || pgTrees.value[name].error) void loadPgDatabase(name, connectionId.value, tableRequest)
}
function pgKey(database: string, schema: string) { return JSON.stringify([database, schema]) }
function togglePgSchema(database: string, schema: string) {
  const key = pgKey(database, schema)
  pgExpanded.value = pgExpanded.value.includes(key) ? pgExpanded.value.filter(item => item !== key) : [...pgExpanded.value, key]
}
function pgMatches(database: string, schema: string, table = '') { return !filter.value.trim() || `${database}.${schema}.${table}`.toLowerCase().includes(filter.value.trim().toLowerCase()) }
watch([filter, databases], ([value]) => {
  clearTimeout(searchTimer); const token = ++searchGeneration
  if (!value.trim() || current.value?.driver !== 'postgresql') { searchLoading.value = false; return }
  searchTimer = setTimeout(async () => {
    const id = connectionId.value, request = tableRequest; searchLoading.value = true
    const pendingNames = databases.value.filter(name => !pgTrees.value[name])
    const worker = async () => { while (pendingNames.length && token === searchGeneration && id === connectionId.value && request === tableRequest) { const name = pendingNames.shift(); if (name) await loadPgDatabase(name, id, request) } }
    await Promise.all(Array.from({ length: Math.min(3, pendingNames.length) }, worker))
    if (token === searchGeneration) searchLoading.value = false
  }, 300)
})
function pgDatabaseMatches(database: string) { const tree = pgTrees.value[database]; return !filter.value.trim() || database.toLowerCase().includes(filter.value.trim().toLowerCase()) || !tree || tree.loading || !!tree.error || tree.schemas.some(schema => pgMatches(database, schema) || tree.tables.some(table => table.schema === schema && pgMatches(database, schema, table.name))) }
async function editConnection(connection?: Connection) {
  if (connection && tabs.value.some(tab => tab.connectionId === connection.id && (tab.busy || designBusy[tab.id]))) { emit('notify', '该连接有正在进行的操作', true); return }
  if (connection && tabs.value.some(tab => tab.connectionId === connection.id && (pending(tab) || (tab.kind === 'sql' && tab.sql.trim()) || designDirty[tab.id])) && !await askConfirm('修改连接', '修改连接后会关闭该连接的标签，未提交的数据和草稿将丢失，确定继续？')) return
  Object.assign(form, connection ? { ...connection, sshPort: connection.sshPort || 22, password: '', sshPassword: '', sshPrivateKey: '', sshPassphrase: '' } : { id: '', name: '', driver: 'mysql', host: '', port: 3306, database: '', username: '', password: '', tls: false, readOnly: true, production: false, releaseLinked: false, sshEnabled: false, sshHost: '', sshPort: 22, sshUsername: '', sshFingerprint: '', sshPassword: '', sshPrivateKey: '', sshPassphrase: '', hasSshCredentials: false })
  detectedFingerprint.value = ''; formError.value = ''; editorOpen.value = true
}
async function probeSSH() { formBusy.value = true; formError.value = ''; try { const data = await post<{ fingerprint: string }>('/api/servers/probe', { host: form.sshHost, port: form.sshPort }); detectedFingerprint.value = data.fingerprint } catch (error) { formError.value = (error as Error).message } finally { formBusy.value = false } }
function closeEditor() { editorOpen.value = false; form.password = ''; form.sshPassword = ''; form.sshPrivateKey = ''; form.sshPassphrase = '' }
function changeDriver() { form.port = { mysql: 3306, postgresql: 5432, dm8: 5236 }[form.driver]; if (form.driver === 'dm8') form.tls = false }
async function saveConnection() {
  formBusy.value = true; formError.value = ''
  try {
    const saved = await post<Connection>('/api/databases', { id: form.id, name: form.name, driver: form.driver, host: form.host, port: form.port, database: form.database, username: form.username, password: form.password, tls: form.tls, readOnly: form.readOnly, production: form.production, releaseLinked: form.releaseLinked, sshEnabled: form.sshEnabled, sshHost: form.sshHost, sshPort: form.sshPort, sshUsername: form.sshUsername, sshFingerprint: form.sshFingerprint, sshPassword: form.sshPassword, sshPrivateKey: form.sshPrivateKey, sshPassphrase: form.sshPassphrase })
    tabs.value = tabs.value.filter(tab => tab.connectionId !== saved.id); activeId.value = ''
    form.password = ''; form.sshPassword = ''; form.sshPrivateKey = ''; form.sshPassphrase = ''; editorOpen.value = false; await loadConnections(); await choose(saved.id); emit('notify', '数据库连接已保存')
  } catch (error) { formError.value = (error as Error).message }
  finally { formBusy.value = false }
}
async function deleteConnection(target = current.value) {
  if (target && tabs.value.some(tab => tab.connectionId === target.id && (tab.busy || designBusy[tab.id]))) { emit('notify', '该连接有正在进行的操作', true); return }
  if (!target || !await askConfirm('删除连接', `删除连接「${target.name}」？不会删除数据库本身。`)) return
  if (tabs.value.some(tab => tab.connectionId === target.id && (pending(tab) || (tab.kind === 'sql' && tab.sql.trim()) || designDirty[tab.id])) && !await askConfirm('未提交的修改', '该连接有未提交的数据修改或草稿，删除后将丢失，确定继续？')) return
  const id = target.id
  try { await api(endpoint(id), { method: 'DELETE' }); tabs.value = tabs.value.filter(tab => tab.connectionId !== id); if (connectionId.value === id) await choose(''); await loadConnections(); emit('notify', '连接已删除') }
  catch (error) { emit('notify', (error as Error).message, true) }
}
async function testConnection(target = current.value) {
  if (!target || formBusy.value) return
  formBusy.value = true
  try { await post(endpoint(target.id, '/test')); emit('notify', '数据库连接成功') }
  catch (error) { emit('notify', (error as Error).message, true) }
  finally { formBusy.value = false }
}
function toggleGroup(group: string) { expanded.value = expanded.value.includes(group) ? expanded.value.filter(item => item !== group) : [...expanded.value, group] }
function openTable(table: TableName, database = '') {
  selectedSchema.value = table.schema
  if (current.value?.driver === 'postgresql') selectedDatabase.value = database
  let tab = visibleTabs.value.find(item => item.kind === 'table' && item.database === database && item.schema === table.schema && item.table === table.name)
  if (!tab) { tabs.value.push(makeTab('table', table.name, table.schema, table.name)); tab = tabs.value.at(-1)!; void loadRows(tab) }
  activeId.value = tab.id
}
function tableTarget(schema: string, table = '', database = ''): TableTarget | null {
  const connection = current.value
  if (!connection) return null
  return { connectionId: connection.id, database, schema, table, revision: connection.revision, driver: connection.driver, connectionName: connection.name, production: connection.production }
}
function showTableMenu(event: MouseEvent, schema: string, table = '', database = '') {
  event.preventDefault(); event.stopPropagation()
  const target = tableTarget(schema, table, database)
  if (target) tableMenu.value = { target, x: Math.max(0, Math.min(event.clientX, window.innerWidth - 210)), y: Math.max(0, Math.min(event.clientY, window.innerHeight - 340)) }
}
function quoteIdentifier(value: string, driver: Connection['driver']) {
  if (!value.trim() || /[\u0000-\u001f\u007f]/.test(value) || value.length > 128) throw new Error('名称无效')
  const q = driver === 'mysql' ? '`' : '"'; return q + value.trim().replaceAll(q, q + q) + q
}
function structureURL(target: TableTarget, action = '/structure') {
  const q = new URLSearchParams({ schema: target.schema, table: target.table }); if (target.database) q.set('database', target.database)
  return endpoint(target.connectionId, action) + '?' + q.toString()
}
function hasTableDraft(target: TableTarget) { return tabs.value.some(tab => tab.connectionId === target.connectionId && tab.database === target.database && tab.schema === target.schema && tab.table === target.table && ((tab.kind === 'table' && (pending(tab) || tab.busy)) || (tab.kind === 'design' && (designDirty[tab.id] || designBusy[tab.id])))) }
function tableKey(tab: Pick<Tab, 'connectionId' | 'database' | 'schema' | 'table'>) { return JSON.stringify([tab.connectionId, tab.database, tab.schema, tab.table]) }
function tableLocked(tab: Tab) { return !!actionBusy[tableKey(tab)] || tabs.value.some(item => item.kind === 'design' && item.connectionId === tab.connectionId && item.database === tab.database && item.schema === tab.schema && item.table === tab.table && designBusy[item.id]) }
function openDesigner(target: TableTarget) {
  tableMenu.value = null
  if (!target.table && !canEdit.value) return
  let tab = target.table ? tabs.value.find(item => item.kind === 'design' && item.connectionId === target.connectionId && item.database === target.database && item.schema === target.schema && item.table === target.table) : undefined
  if (tab) { activeId.value = tab.id; return }
  if (target.table && hasTableDraft(target)) { emit('notify', '该表有未提交的数据或设计草稿，请先处理', true); return }
  if (!tab) { tab = makeTab('design', target.table ? `设计 ${target.table}` : '新建表', target.schema, target.table); tab.database = target.database; tabs.value.push(tab) }
  activeId.value = tab.id
}
async function confirmDesign(tab: Tab, title: string, message: string) {
  if (tab.table && tabs.value.some(item => item.kind === 'table' && item.connectionId === tab.connectionId && item.database === tab.database && item.schema === tab.schema && item.table === tab.table && (pending(item) || item.busy))) { emit('notify', '该表有未提交或正在处理的数据修改，请先处理', true); return false }
  return askConfirm(title, message)
}
function designChanged(tab: Tab) {
  delete designDirty[tab.id]
  delete designBusy[tab.id]
  tabs.value = tabs.value.filter(item => {
    if (item.id === tab.id) return false
    if (tab.table && item.kind === 'table' && tableKey(item) === tableKey(tab)) {
      if (pending(item)) { item.uncertain = true; item.error = '表结构已变化，请先核对并刷新，当前草稿不能直接提交'; return true }
      return false
    }
    return true
  })
  if (activeId.value === tab.id) activeId.value = visibleTabs.value.at(-1)?.id || ''
  if (connectionId.value === tab.connectionId) void refreshTables()
}
async function copyTableName(target: TableTarget, qualified: boolean) {
  try { const text = qualified ? `${quoteIdentifier(target.schema, target.driver)}.${quoteIdentifier(target.table, target.driver)}` : target.table; if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(text); else { const input = document.createElement('textarea'); input.value = text; input.style.position = 'fixed'; input.style.left = '-9999px'; document.body.appendChild(input); input.select(); const copied = document.execCommand('copy'); input.remove(); if (!copied) throw new Error('复制失败') }; emit('notify', '已复制表名') }
  catch { emit('notify', '无法访问剪贴板，请检查浏览器权限', true) }
}
async function showCreateSQL(target: TableTarget) {
  try { const data = await api<Structure>(structureURL(target)); if (!data.createSql) { emit('notify', '当前数据库未提供完整建表 SQL，可在设计表中查看结构', true); return }; ddlText.value = data.createSql }
  catch (cause) { emit('notify', (cause as Error).message, true) }
}
function tableSQL(target: TableTarget) {
  selectedDatabase.value = target.database; selectedSchema.value = target.schema; newSQL()
}
async function applyTableAction(target: TableTarget, action: 'rename' | 'truncate' | 'drop', newName = '') {
  if (!canEdit.value || connectionId.value !== target.connectionId || current.value?.revision !== target.revision) { emit('notify', '连接已变化，请重新选择表', true); return }
  const key = tableKey(target)
  if (actionBusy[key] || hasTableDraft(target)) { emit('notify', '该表有未提交的草稿或正在进行的操作，请先处理', true); return }
  actionBusy[key] = true
  let submitted = false
  try {
    const table = `${quoteIdentifier(target.schema, target.driver)}.${quoteIdentifier(target.table, target.driver)}`
    const name = action === 'rename' ? quoteIdentifier(newName, target.driver) : ''
    const sql = action === 'drop' ? `DROP TABLE ${table}` : action === 'truncate' ? `TRUNCATE TABLE ${table}` : target.driver === 'mysql' ? `RENAME TABLE ${table} TO ${quoteIdentifier(target.schema, target.driver)}.${name}` : `ALTER TABLE ${table} RENAME TO ${name}`
    const structure = await api<Structure>(structureURL(target)); if (!structure.exists) throw new Error('表不存在或没有读取权限')
    const title = action === 'drop' ? '删除表' : action === 'truncate' ? '清空表' : '重命名表'
    if (!await askConfirm(title, `${target.production ? '【生产】' : ''}连接：${target.connectionName}\n数据库：${target.database || '默认'}\n表：${target.schema}.${target.table}\n\n${sql}\n\n此操作可能不可回滚，请确认后执行。`)) return
    if (hasTableDraft(target)) throw new Error('该表已有未提交草稿，请先处理')
    submitted = true
    await api(structureURL(target, '/structure/apply'), { method: 'POST', headers: { 'X-OpsDeck-Database-Revision': target.revision }, body: JSON.stringify({ schema: target.schema, table: target.table, fingerprint: structure.fingerprint, statements: [sql], confirmed: true }) })
    tabs.value = tabs.value.filter(tab => {
      if ((tab.kind === 'table' || tab.kind === 'design') && tableKey(tab) === key) {
        if (pending(tab) || designDirty[tab.id]) { tab.uncertain = true; tab.error = '表已变化，请先核对草稿并重新打开'; return true }
        delete designDirty[tab.id]; delete designBusy[tab.id]; return false
      }
      return true
    })
    if (!tabs.value.some(tab => tab.id === activeId.value)) activeId.value = visibleTabs.value.at(-1)?.id || ''
    if (connectionId.value === target.connectionId) await refreshTables()
    emit('notify', `${title}完成`)
  } catch (cause) {
    if (submitted) for (const tab of tabs.value) if (tab.kind === 'table' && tableKey(tab) === key) { tab.uncertain = true; tab.error = '操作结果需要核对，请刷新数据后再修改' }
    emit('notify', cause instanceof TypeError ? '操作结果未确认，请刷新并核对表状态' : (cause as Error).message, true)
  }
  finally { delete actionBusy[key] }
}
function newSQL(text = '') {
  if (!current.value || (current.value.driver === 'postgresql' && !selectedDatabase.value)) return
  tabs.value.push(makeTab('sql', `SQL ${visibleTabs.value.filter(tab => tab.kind === 'sql').length + 1}`))
  const tab = tabs.value.at(-1)!; tab.sql = text; if (!tab.schema && current.value.driver === 'postgresql' && pgTrees.value[tab.database]?.schemas.includes('public')) tab.schema = 'public'; activeId.value = tab.id
}
async function closeTab(tab: Tab) {
  if (tab.busy || designBusy[tab.id]) { emit('notify', '当前标签有正在进行的操作', true); return }
  if ((pending(tab) || (tab.kind === 'sql' && tab.sql.trim()) || designDirty[tab.id]) && !await askConfirm('关闭标签', `关闭「${tab.title}」？未保存的数据修改或草稿将丢失。`)) return
  tabs.value = tabs.value.filter(item => item.id !== tab.id)
  delete designDirty[tab.id]
  delete designBusy[tab.id]
  if (activeId.value === tab.id) activeId.value = visibleTabs.value.at(-1)?.id || ''
}
async function loadRows(tab: Tab, page = tab.page, discardConfirmed = false) {
  if (tab.busy) return
  if (pending(tab) && !discardConfirmed && !await askConfirm('丢弃未提交修改', '刷新或翻页会丢弃当前未提交的修改，确定继续？')) return
  tab.busy = true; tab.error = ''
  try {
    const data = await post<{ columns: Column[]; rows: Value[][]; page: number; more: boolean }>(targetEndpoint(tab.connectionId, '/rows', tab.database), { schema: tab.schema, table: tab.table, page, pageSize: tab.pageSize, filterColumn: tab.filterColumn, filterValue: tab.filterValue, filterNull: tab.filterNull })
    tab.columns = data.columns; tab.rows = data.rows; tab.page = data.page; tab.more = data.more; tab.edits = {}; tab.added = []; tab.deleted = []; tab.uncertain = false
    gridEpoch[tab.id] = (gridEpoch[tab.id] || 0) + 1
  } catch (error) { tab.error = (error as Error).message }
  finally { tab.busy = false }
}
async function filterCell(tab: Tab, column: string, value: Value) {
  if (tab.busy) return
  if (pending(tab) && !await askConfirm('丢弃未提交修改', '筛选会丢弃当前未提交的修改，确定继续？')) return
  tab.filterColumn = column; tab.filterValue = value === null ? '' : String(value); tab.filterNull = value === null
  await loadRows(tab, 1, true)
}
function sqlTables(tab: Tab) { return current.value?.driver === 'postgresql' ? pgTrees.value[tab.database]?.tables || [] : tables.value }
function sqlSchemas(tab: Tab) { return current.value?.driver === 'postgresql' ? pgTrees.value[tab.database]?.schemas || [] : [...new Set(tables.value.map(table => table.schema))] }
function sqlColumns(tab: Tab, schema: string, table: string) {
  const query = new URLSearchParams({ schema, table })
  if (tab.database) query.set('database', tab.database)
  return api<Column[]>(endpoint(tab.connectionId, '/columns') + '?' + query.toString())
}
function original(tab: Tab, index: number) { return Object.fromEntries(tab.columns.map((column, i) => [column.name, tab.rows[index]?.[i] ?? null])) }
function collectChanges(tab: Tab) {
  const changes: { kind: string; values: Record<string, Value>; original: Record<string, Value> }[] = []
  for (const [index, values] of Object.entries(tab.edits)) if (!tab.deleted.includes(Number(index))) changes.push({ kind: 'update', values, original: original(tab, Number(index)) })
  for (const index of tab.deleted) changes.push({ kind: 'delete', values: {}, original: original(tab, index) })
  for (const values of tab.added) changes.push({ kind: 'insert', values, original: {} })
  return changes
}
async function previewChanges(tab: Tab) {
  const changes = collectChanges(tab)
  if (!changes.length || changes.length > 100 || tab.busy) return
  tab.busy = true
  try { preview.value = await api(targetEndpoint(tab.connectionId, '/preview', tab.database), { method: 'POST', headers: { 'X-OpsDeck-Database-Revision': tab.revision }, body: JSON.stringify({ schema: tab.schema, table: tab.table, changes }) }) }
  catch (error) { tab.error = (error as Error).message }
  finally { tab.busy = false }
}
async function saveRows(tab: Tab) {
  if (tab.busy || tab.uncertain || tableLocked(tab) || !pending(tab)) return
  const changes = collectChanges(tab)
  if (!changes.length || changes.length > 100) { tab.error = '请提交 1 至 100 条数据修改'; return }
  if (!await askConfirm('确认提交数据', `${current.value?.production ? '【生产】' : ''}连接：${current.value?.name}\n数据库：${tab.database || current.value?.database || '默认'}\n表：${tab.schema}.${tab.table}\n新增 ${changes.filter(c => c.kind === 'insert').length} 条，修改 ${changes.filter(c => c.kind === 'update').length} 条，删除 ${changes.filter(c => c.kind === 'delete').length} 条。`)) return
  if (tab.busy || tab.uncertain || JSON.stringify(changes) !== JSON.stringify(collectChanges(tab))) { tab.error = '确认期间数据已变化，请重新提交'; return }
  tab.busy = true; tab.error = ''
  try {
    await api(targetEndpoint(tab.connectionId, '/changes', tab.database), { method: 'POST', headers: { 'X-OpsDeck-Database-Revision': tab.revision }, body: JSON.stringify({ schema: tab.schema, table: tab.table, changes, confirmed: true }) })
    tab.edits = {}; tab.added = []; tab.deleted = []; emit('notify', `已提交 ${changes.length} 条数据修改`)
  } catch (error) { tab.uncertain = error instanceof TypeError || (error as Error).message.includes('结果未确认'); tab.error = tab.uncertain ? '提交结果未确认，请先刷新并核对数据，不要重复提交。' : (error as Error).message; return }
  finally { tab.busy = false }
  await loadRows(tab)
}
async function executeSQL(tab: Tab) {
  if (!tab.sql.trim() || tab.busy) return
  const editor = document.getElementById(`sql-editor-${tab.id}`) as HTMLTextAreaElement | null
  const submittedSQL = editor && editor.selectionEnd > editor.selectionStart ? tab.sql.slice(editor.selectionStart, editor.selectionEnd) : tab.sql
  if (!submittedSQL.trim()) return
  if (!await askConfirm('确认执行 SQL', `${current.value?.production ? '【生产】' : ''}连接：${current.value?.name}\n数据库：${tab.database || current.value?.database || '默认'}\n模式：${tab.schema || '默认'}\n请核对目标和 SQL 后执行。`)) return
  if (tab.busy) return
  tab.busy = true; tab.error = ''; tab.resultMessage = ''
  try {
    const data = await api<{ results: { columns: string[]; rows: Value[][]; truncated: boolean }[]; statements?: number; affected?: number }>(targetEndpoint(tab.connectionId, '/sql', tab.database), { method: 'POST', headers: { 'X-OpsDeck-Database-Revision': tab.revision }, body: JSON.stringify({ sql: submittedSQL, schema: tab.schema, mode: 'auto', confirmed: true }) })
    tab.results = data.results || []
    const resultCount = tab.results.filter(result => result.columns.length).length
    const parts: string[] = []
    if (data.statements && data.statements > 1) parts.push(`共 ${data.statements} 条语句`)
    if (resultCount) parts.push(`返回 ${resultCount} 个结果`)
    else if (data.affected !== undefined) parts.push(`影响 ${data.affected} 行`)
    else parts.push('当前驱动未提供影响行数')
    tab.resultMessage = `执行完成，${parts.join('，')}`
  } catch (error) { failedSQL[tab.id] = submittedSQL; tab.error = error instanceof TypeError ? 'SQL 执行结果未确认，请先核对目标数据，不要直接重复执行。' : `${(error as Error).message}\n如果语句包含多项操作，请先核对是否已有部分生效。` }
  finally { tab.busy = false }
}
function askSQL(tab: Tab, error = '') {
  const sql = error ? (failedSQL[tab.id] || tab.sql) : tab.sql
  const context = `数据库类型：${current.value?.driver || ''}\n${tab.database ? `目标数据库：${tab.database}\n` : ''}${error ? '请分析以下 SQL 执行错误，并给出修正建议。' : '请根据我接下来描述的需求生成 SQL；信息不足时请先询问。'}\n${sql ? `SQL：\n${sql}\n` : ''}${error ? `执行错误：\n${error}\n` : ''}请将建议的 SQL 放在标注 sql 的代码块中。`
  emit('ask-sql', tab.id, context)
}
</script>

<template>
  <section class="db-workspace" aria-label="数据库工作台" @pointerdown="scheduleDisconnect" @keydown="scheduleDisconnect" @click="connectionMenu = null; tableMenu = null">
    <div v-if="!admin" class="db-no-access"><Icon name="shield" :size="24" /><h2>数据库工作台仅向管理员开放</h2></div>
    <template v-else>
      <aside class="db-sidebar">
        <div class="db-sidebar-header"><strong>数据库连接</strong><button class="icon-button" title="新增连接" aria-label="新增连接" @click="editConnection()"><Icon name="plus" :size="17" /></button></div>
        <div class="db-connection-list"><div v-for="item in connections" :key="item.id"><div class="db-connection-row" :class="{ active: connectionId === item.id }" @contextmenu="showConnectionMenu($event, item)"><button class="db-connection-item" :aria-expanded="connectionId === item.id" :title="item.name + ' · ' + item.driver" @click="connectionId === item.id ? disconnect(item) : choose(item.id)"><span>{{ connectionId === item.id ? '▾' : '▸' }}</span><Icon name="database" :size="16" /><span class="db-connection-name">{{ item.production ? '【生产】' : '' }}{{ item.name }}</span><small>{{ item.driver }}</small></button><button class="icon-button db-connection-more" :aria-label="item.name + '连接操作'" title="连接操作" @click.stop="showConnectionMenu($event, item)"><Icon name="settings" :size="14" /></button></div>
        <template v-if="connectionId === item.id">
        <input v-if="current" v-model="filter" class="db-filter" aria-label="搜索数据库、模式或表" placeholder="搜索数据库、模式或表" />
        <div v-if="current?.driver === 'postgresql'" class="db-tree">
          <p v-if="tableLoading || searchLoading" class="muted">正在读取数据库…</p>
          <p v-else-if="!databases.length" class="muted">没有可显示的数据库</p>
          <div v-for="database in databases" :key="database" v-show="pgDatabaseMatches(database)">
            <button class="db-tree-group" :class="{ active: selectedDatabase === database }" :aria-expanded="openedDatabases.includes(database)" @click="toggleDatabase(database)"><span>{{ openedDatabases.includes(database) ? '▾' : '▸' }}</span><Icon name="database" :size="15" /><span>{{ database }}</span></button>
            <div v-if="openedDatabases.includes(database) || !!filter.trim()" class="db-pg-schemas">
              <p v-if="pgTrees[database]?.loading" class="muted">正在读取模式和表…</p>
              <p v-else-if="pgTrees[database]?.error" class="db-error">{{ pgTrees[database]?.error }}</p>
              <template v-else>
                <div v-for="schema in pgTrees[database]?.schemas || []" :key="schema" v-show="pgMatches(database, schema) || pgTrees[database]?.tables.some(table => table.schema === schema && pgMatches(database, schema, table.name))">
                  <div class="db-schema-row" :class="{ active: !selected && selectedDatabase === database && selectedSchema === schema }" @contextmenu="showTableMenu($event, schema, '', database)"><button class="db-schema-toggle" :aria-label="schema + '展开或收起'" :aria-expanded="pgExpanded.includes(pgKey(database, schema))" @click="togglePgSchema(database, schema)">{{ pgExpanded.includes(pgKey(database, schema)) ? '▾' : '▸' }}</button><button class="db-schema-name" @click="browseSchema(schema, database)"><Icon name="folder" :size="15" /><span>{{ schema }}</span></button></div>
                  <div v-if="pgExpanded.includes(pgKey(database, schema)) || !!filter.trim()"><button v-for="table in pgTrees[database]?.tables.filter(item => item.schema === schema && (pgMatches(database, schema) || pgMatches(database, schema, item.name))) || []" :key="table.name" class="db-tree-table" :class="{ active: selected?.kind === 'table' && selected.database === database && selected.schema === schema && selected.table === table.name }" @click="openTable(table, database)" @contextmenu="showTableMenu($event, schema, table.name, database)"><Icon name="grid" :size="14" /><span>{{ table.name }}</span></button></div>
                </div>
              </template>
            </div>
          </div>
        </div>
        <div v-else class="db-tree"><p v-if="tableLoading" class="muted">正在读取表…</p><p v-else-if="current && !groups.length" class="muted">没有匹配的表</p><div v-for="[schema, items] in groups" :key="schema"><div class="db-schema-row" :class="{ active: !selected && selectedSchema === schema }" @contextmenu="showTableMenu($event, schema)"><button class="db-schema-toggle" :aria-label="schema + '展开或收起'" :aria-expanded="expanded.includes(schema)" @click="toggleGroup(schema)">{{ expanded.includes(schema) ? '▾' : '▸' }}</button><button class="db-schema-name" @click="browseSchema(schema)"><Icon name="folder" :size="15" /><span>{{ schema }}</span><small>{{ items.length }}</small></button></div><div v-show="expanded.includes(schema) || !!filter.trim()"><button v-for="table in items" :key="table.name" class="db-tree-table" :class="{ active: selected?.kind === 'table' && selected.schema === table.schema && selected.table === table.name }" @click="openTable(table)" @contextmenu="showTableMenu($event, schema, table.name)"><Icon name="grid" :size="14" /><span>{{ table.name }}</span></button></div></div></div>
        </template></div></div>
      </aside>
      <main class="db-main">
        <header class="db-toolbar"><div class="db-current"><strong>{{ current?.name || '数据库工作台' }}</strong><span v-if="current?.production" class="badge production-badge">生产环境</span><span v-if="current" class="muted">{{ current.host }}:{{ current.port }} · {{ current.driver }}</span><span v-if="current?.driver === 'postgresql'" class="muted">新建 SQL 目标：{{ selectedDatabase || '请选择数据库' }}</span></div><div><button class="secondary" :disabled="!current || !canEdit || (current.driver === 'postgresql' && !selectedDatabase)" @click="newSQL()"><Icon name="plus" :size="15" />SQL</button></div></header>

        <div v-if="visibleTabs.length || selectedSchema" class="db-tabs" role="tablist" aria-label="数据库标签"><div v-if="selectedSchema" class="db-tab db-object-tab"><button role="tab" :aria-selected="!selected" @click="activeId = ''"><Icon name="folder" :size="14" />{{ selectedSchema }} · 对象</button></div><div v-for="tab in visibleTabs" :key="tab.id" class="db-tab"><button role="tab" :aria-selected="activeId === tab.id" @click="activeId = tab.id">{{ tab.database ? tab.database + ' / ' : '' }}{{ tab.title }}<span v-if="pending(tab)" class="db-dirty">●</span></button><button :aria-label="'关闭 ' + tab.title" @click="closeTab(tab)">×</button></div></div>
        <div v-if="!current" class="db-empty"><Icon name="database" :size="24" /><h2>数据库连接</h2><button class="primary" @click="editConnection()"><Icon name="plus" :size="16" />新增连接</button></div>
        <section v-else-if="!selected && selectedSchema" class="db-objects" aria-label="模式表清单"><div class="db-objects-heading"><div><span class="muted">{{ current.name }} / {{ selectedDatabase || current.database }} /</span><h2>{{ selectedSchema }}<small>{{ schemaTables.length }} 张表</small></h2></div><input v-model="objectFilter" placeholder="搜索表名或注释" aria-label="搜索表名或注释" /></div><div class="db-object-actions"><button class="secondary" :disabled="!selectedObject" @click="selectedObject && openTable(selectedObject, selectedDatabase)"><Icon name="grid" :size="14" />打开表</button><button class="secondary" :disabled="!selectedObject" @click="designObject()">{{ canEdit ? '设计表' : '查看结构' }}</button><button v-if="canEdit" class="secondary" @click="designObject(true)"><Icon name="plus" :size="14" />新建表</button><button class="secondary" :disabled="tableLoading" @click="refreshTables()"><Icon name="refresh" :size="14" />刷新</button></div><div class="db-object-scroll"><table class="db-object-table"><thead><tr><th>名称</th><th>行数（估算）</th><th>注释</th></tr></thead><tbody><tr v-for="table in visibleObjects" :key="table.name" :class="{ 'object-selected': objectSelection === table.name }" :aria-selected="objectSelection === table.name" tabindex="0" @click="objectSelection = table.name" @keydown.enter="openTable(table, selectedDatabase)" @keydown.space.prevent="objectSelection = table.name" @dblclick="openTable(table, selectedDatabase)" @contextmenu="objectSelection = table.name; showTableMenu($event, table.schema, table.name, selectedDatabase)"><td><Icon name="grid" :size="15" /><strong>{{ table.name }}</strong></td><td class="mono">{{ table.estimatedRows == null ? '—' : table.estimatedRows.toLocaleString() }}</td><td :title="table.comment">{{ table.comment || '—' }}</td></tr><tr v-if="!visibleObjects.length"><td colspan="3" class="table-empty">{{ tableLoading ? '正在读取表…' : objectFilter ? '没有匹配的表' : '此模式暂无表' }}</td></tr></tbody></table></div><footer class="db-object-footer"><span>{{ visibleObjects.length }} 张表<span v-if="selectedObject"> · 已选择 {{ selectedObject.name }}</span></span><span>双击打开数据 · 右键查看更多操作</span></footer></section><div v-else-if="!selected" class="db-empty"><Icon name="database" :size="24" /><h2>{{ current.name }}</h2><p>选择左侧的表或新建 SQL。</p></div>
        <template v-for="tab in tabs" :key="tab.id">
          <section v-show="selected?.id === tab.id && tab.connectionId === connectionId" class="db-tab-content">
            <div v-if="tab.kind === 'table'" class="db-table-pane">
              <div class="db-table-actions"><strong>{{ tab.database ? tab.database + ' / ' : '' }}{{ tab.schema }}.{{ tab.table }}</strong><div><button class="secondary" :disabled="tab.busy" @click="loadRows(tab)"><Icon name="refresh" :size="15" />刷新</button></div></div>
              <p v-if="tab.error" class="db-error" role="alert">{{ tab.error }}</p>
              <div v-if="tab.columns.length" class="db-table-filter"><select v-model="tab.filterColumn" aria-label="筛选字段" @change="tab.filterNull = false"><option value="">全部数据</option><option v-for="column in tab.columns.filter(item => !item.binary)" :key="column.name" :value="column.name">{{ column.name }}</option></select><input v-model="tab.filterValue" :disabled="!tab.filterColumn" aria-label="精确筛选值" :placeholder="tab.filterNull ? 'NULL' : '精确匹配'" @input="tab.filterNull = false" @keyup.enter="loadRows(tab, 1)" /><button class="secondary" :disabled="tab.busy" @click="loadRows(tab, 1)">筛选</button></div>
              <p v-if="!primary(tab) && tab.columns.length" class="db-hint">此表没有主键，可新增数据；已有行不能通过网格修改或删除。</p>

              <DatabaseGrid :key="tab.id + ':' + (gridEpoch[tab.id] || 0)" :tab="tab" :writable="canEdit && !tableLocked(tab)" :driver="current?.driver || ''" @notify="(message, failed) => emit('notify', message, failed)" @save="saveRows(tab)" @preview="previewChanges(tab)" @filter="(column, value) => filterCell(tab, column, value)" />
              <div class="db-pager"><span>{{ tab.busy ? '读取中…' : `当前 ${tab.rows.length} 行 · 第 ${tab.page} 页` }}</span><button class="secondary" :disabled="tab.page <= 1 || tab.busy" @click="loadRows(tab, tab.page - 1)">上一页</button><button class="secondary" :disabled="!tab.more || tab.busy" @click="loadRows(tab, tab.page + 1)">下一页</button></div>
            </div>
            <DatabaseDesigner v-else-if="tab.kind === 'design'" :connection-id="tab.connectionId" :database="tab.database" :revision="tab.revision" :schema="tab.schema" :table="tab.table" :driver="connections.find(item => item.id === tab.connectionId)?.driver || 'mysql'" :writable="!!connections.find(item => item.id === tab.connectionId) && !connections.find(item => item.id === tab.connectionId)?.readOnly" :production="!!connections.find(item => item.id === tab.connectionId)?.production" :connection-name="connections.find(item => item.id === tab.connectionId)?.name || ''" :confirm="(title, message) => confirmDesign(tab, title, message)" @dirty="designDirty[tab.id] = $event" @busy="designBusy[tab.id] = $event" @changed="designChanged(tab)" @notify="(message, failed) => emit('notify', message, failed)" />
            <div v-else class="db-sql-pane"><div class="db-table-actions"><strong>SQL 编辑器 <span v-if="tab.database">· {{ tab.database }}</span></strong><div><label>模式 <select v-model="tab.schema" aria-label="SQL 默认模式"><option value="">数据库默认</option><option v-for="schema in sqlSchemas(tab)" :key="schema" :value="schema">{{ schema }}</option></select></label><button class="secondary" @click="askSQL(tab)">AI 生成 SQL</button><button class="primary" :disabled="!canEdit || tab.busy || !tab.sql.trim()" @click="executeSQL(tab)">执行</button></div></div><DatabaseSQL :id="'sql-editor-' + tab.id" v-model="tab.sql" :schema="tab.schema" :driver="current?.driver || ''" :tables="sqlTables(tab)" :fetch-columns="(schema, table) => sqlColumns(tab, schema, table)" /><div v-if="tab.error" class="db-error" role="alert">{{ tab.error }} <button class="secondary" @click="askSQL(tab, tab.error)">AI 检查错误</button></div><p v-if="tab.resultMessage" class="db-result-status">{{ tab.resultMessage }}</p><div v-if="tab.results.some(result => result.columns.length)" class="db-grid-scroll"><template v-for="(result, resultIndex) in tab.results" :key="resultIndex"><div v-if="result.columns.length"><p class="db-result-status">结果 {{ resultIndex + 1 }} · {{ result.rows.length }} 行{{ result.truncated ? ' · 已截断' : '' }}</p><table class="db-grid"><thead><tr><th v-for="(column, i) in result.columns" :key="i">{{ column }}</th></tr></thead><tbody><tr v-for="(row, i) in result.rows" :key="i"><td v-for="(value, j) in row" :key="j">{{ value ?? 'NULL' }}</td></tr></tbody></table></div></template></div></div>
          </section>
        </template>
      </main>
    </template>
    <Teleport to="body"><div v-if="connectionMenu" class="db-connection-menu" :style="{ left: connectionMenu.x + 'px', top: connectionMenu.y + 'px' }" @click.stop><button @click="choose(connectionMenu!.item.id); connectionMenu = null">连接</button><button :disabled="connectionId !== connectionMenu.item.id" @click="disconnect(connectionMenu!.item)">断开连接</button><button @click="editConnection(connectionMenu!.item); connectionMenu = null">编辑连接</button><button @click="testConnection(connectionMenu!.item); connectionMenu = null">测试连接</button><button :disabled="connectionId !== connectionMenu.item.id || tableLoading" @click="refreshTables(); connectionMenu = null">刷新</button><button @click="deleteConnection(connectionMenu!.item); connectionMenu = null">删除连接</button><button @click="connectionMenu = null">关闭</button></div></Teleport>
    <Teleport to="body"><div v-if="tableMenu" class="db-connection-menu" :style="{ left: tableMenu.x + 'px', top: tableMenu.y + 'px' }" @click.stop>
      <button v-if="tableMenu.target.table" @click="openTable({ schema: tableMenu!.target.schema, name: tableMenu!.target.table }, tableMenu!.target.database); tableMenu = null">打开表</button>
      <button v-if="!tableMenu.target.table" :disabled="!canEdit" @click="openDesigner(tableMenu!.target)">新建表</button>
      <template v-else>
        <button @click="openDesigner(tableMenu!.target)">{{ canEdit ? '设计表' : '查看表结构' }}</button>
        <button @click="showCreateSQL(tableMenu!.target); tableMenu = null">查看建表 SQL</button>
        <button :disabled="!canEdit" @click="tableSQL(tableMenu!.target); tableMenu = null">新建查询</button>
        <button @click="copyTableName(tableMenu!.target, false); tableMenu = null">复制表名</button><button @click="copyTableName(tableMenu!.target, true); tableMenu = null">复制限定名</button>
        <button :disabled="!canEdit" @click="renameTarget = tableMenu!.target; renameValue = tableMenu!.target.table; tableMenu = null">重命名表</button>
        <button :disabled="!canEdit" @click="applyTableAction(tableMenu!.target, 'truncate'); tableMenu = null">清空表</button>
        <button :disabled="!canEdit" @click="applyTableAction(tableMenu!.target, 'drop'); tableMenu = null">删除表</button>
      </template>
      <button @click="refreshTables(); tableMenu = null">刷新</button><button @click="tableMenu = null">关闭</button>
    </div></Teleport>
    <SpringModal :open="!!renameTarget" @close="renameTarget = null"><form class="modal db-confirm" @submit.prevent="renameTarget && applyTableAction(renameTarget, 'rename', renameValue); renameTarget = null"><div class="modal-heading"><h2>重命名表</h2></div><label>新表名<input v-model.trim="renameValue" required maxlength="128" /></label><div class="modal-footer"><button type="button" class="secondary" @click="renameTarget = null">取消</button><button class="primary">继续</button></div></form></SpringModal>
    <SpringModal :open="!!ddlText" @close="ddlText = ''"><div class="modal db-preview"><div class="modal-heading"><h2>建表 SQL</h2></div><textarea :value="ddlText" readonly rows="18" aria-label="建表 SQL" /><div class="modal-footer"><button class="secondary" @click="ddlText = ''">关闭</button></div></div></SpringModal>
    <SpringModal :open="!!confirmDialog" @close="finishConfirm(false)"><div class="modal db-confirm"><div class="modal-heading"><h2>{{ confirmDialog?.title }}</h2></div><p>{{ confirmDialog?.message }}</p><div class="modal-footer"><button class="secondary" @click="finishConfirm(false)">取消</button><button class="primary" @click="finishConfirm(true)">确认</button></div></div></SpringModal>
    <SpringModal :open="!!preview" @close="preview = null"><div class="modal db-preview"><div class="modal-heading"><h2>待执行 SQL</h2><button class="icon-button" aria-label="关闭" @click="preview = null"><Icon name="close" /></button></div><div class="db-preview-list"><div v-for="(item, index) in preview" :key="index"><pre>{{ item.sql }}</pre><p>参数：{{ JSON.stringify(item.args) }}</p></div></div><div class="modal-footer"><button class="secondary" @click="preview = null">关闭</button></div></div></SpringModal>
    <SpringModal :open="editorOpen" :locked="formBusy" @close="closeEditor"><form class="modal db-connection-form" @submit.prevent="saveConnection"><div class="modal-heading"><h2>{{ form.id ? '编辑连接' : '新增数据库连接' }}</h2><button type="button" class="icon-button" aria-label="关闭" @click="closeEditor"><Icon name="close" /></button></div><div class="form-grid"><label>连接名称<input v-model.trim="form.name" required maxlength="100" /></label><label>数据库类型<select v-model="form.driver" @change="changeDriver"><option value="mysql">MySQL</option><option value="postgresql">PostgreSQL</option><option value="dm8">DM8</option></select></label><label>地址<input v-model.trim="form.host" required /></label><label>端口<input v-model.number="form.port" type="number" min="1" max="65535" required /></label><label>数据库名<input v-model.trim="form.database" :required="form.driver === 'postgresql'" /></label><label>用户名<input v-model.trim="form.username" required autocomplete="off" /></label><label class="span-2">数据库密码<input v-model="form.password" type="password" autocomplete="new-password" :required="!form.id" :placeholder="form.id ? '留空保留原密码' : ''" /></label></div><div class="ssh-fields"><label class="ui-switch-row"><span><strong>使用 SSH 隧道</strong><small>通过跳板机安全连接内网数据库</small></span><input v-model="form.sshEnabled" type="checkbox" role="switch" class="ui-switch" /></label><div v-if="form.sshEnabled" class="form-grid"><label>SSH 主机<input v-model.trim="form.sshHost" required /></label><label>SSH 端口<input v-model.number="form.sshPort" type="number" min="1" max="65535" required /></label><label>SSH 用户名<input v-model.trim="form.sshUsername" required autocomplete="off" /></label><label>SSH 密码<input v-model="form.sshPassword" type="password" autocomplete="new-password" :placeholder="form.hasSshCredentials ? '留空保留已有凭据' : '密码或私钥至少填写一种'" /></label><label class="span-2">SSH 主机指纹<div class="input-action"><input v-model.trim="form.sshFingerprint" placeholder="检测并核对 SSH 主机指纹" required /><button type="button" class="secondary" :disabled="formBusy" @click="probeSSH">检测身份</button></div></label><div v-if="detectedFingerprint" class="span-2 ssh-fingerprint"><code>{{ detectedFingerprint }}</code><p>请与服务器提供的主机指纹核对。</p><button type="button" class="text-button" @click="form.sshFingerprint = detectedFingerprint">使用此指纹</button></div><details class="span-2"><summary>使用 SSH 私钥</summary><label>私钥<textarea v-model="form.sshPrivateKey" rows="4" /></label><label>私钥口令<input v-model="form.sshPassphrase" type="password" autocomplete="new-password" /></label></details></div></div><div class="ui-switch-grid"><label class="ui-switch-row"><span><strong>只读连接</strong><small>禁止写入与结构修改</small></span><input v-model="form.readOnly" type="checkbox" role="switch" class="ui-switch ui-switch-sm" /></label><label class="ui-switch-row"><span><strong>生产数据库</strong><small>高危写入需二次确认</small></span><input v-model="form.production" type="checkbox" role="switch" class="ui-switch ui-switch-sm ui-switch-warn" /></label><label class="ui-switch-row" title="管理员可在发布时使用任意非只读连接；开启后发布操作员也可在发布中附带此库的 SQL 变更"><span><strong>允许发布联动</strong><small>发布时可附带执行 SQL</small></span><input v-model="form.releaseLinked" type="checkbox" role="switch" class="ui-switch ui-switch-sm" :disabled="form.readOnly" /></label><label v-if="form.driver !== 'dm8'" class="ui-switch-row"><span><strong>使用 TLS 加密</strong><small>建立连接并校验证书</small></span><input v-model="form.tls" type="checkbox" role="switch" class="ui-switch ui-switch-sm" /></label></div><p v-if="formError" class="inline-error" role="alert">{{ formError }}</p><div class="modal-footer"><button type="button" class="secondary" @click="closeEditor">取消</button><button class="primary" :disabled="formBusy">保存连接</button></div></form></SpringModal>
  </section>
</template>

<style scoped>
/* 2026-11-04 按重设计方案统一样式：只用设计令牌，紧凑工具风格。 */
/* 整体布局：高度与 flex 关系保持原样 */
.db-workspace{height:100%;width:100%;min-width:0;min-height:0;display:flex;background:var(--surface);overflow:hidden}
.db-no-access,.db-empty{display:flex;flex:1;align-items:center;justify-content:center;flex-direction:column;gap:12px;color:var(--text-3);padding:24px}
.db-no-access svg,.db-empty svg{color:var(--text-4)}
.db-no-access h2,.db-empty h2{font-size:16px;color:var(--text-1);margin:0}
.db-empty p{margin:0;font-size:13px}

/* 左侧连接与对象树 */
.db-sidebar{width:250px;flex:0 0 250px;border-right:1px solid var(--border);background:var(--surface);padding:12px 8px;display:flex;flex-direction:column;gap:8px;min-height:0}
.db-sidebar-header,.db-connection-tools,.db-toolbar,.db-toolbar>div,.db-table-actions,.db-table-actions>div,.db-pager{display:flex;align-items:center;gap:8px}
.db-sidebar-header,.db-toolbar,.db-table-actions{justify-content:space-between}
.db-sidebar-header{padding:0 4px 0 8px;min-height:var(--control-h-sm)}
.db-sidebar-header strong{font-size:13px;font-weight:600}
.db-sidebar select,.db-filter{width:100%;font-size:12px;min-height:var(--control-h-sm);padding:3px 8px}
.db-connection-tools .badge{margin-left:auto}
.db-tree{overflow:auto;min-height:0}
.db-tree button{background:transparent;width:100%;justify-content:flex-start;text-align:left;color:var(--text-2);min-height:28px;padding:4px 8px;font-size:13px;gap:6px;border-radius:var(--radius)}
.db-tree button:hover{background:var(--surface-2);color:var(--text-1)}
.db-tree button svg{color:var(--text-3);flex-shrink:0}
.db-tree-group{font-weight:500}
.db-tree-group small{margin-left:auto;color:var(--text-3);font-size:12px;font-weight:400}
.db-tree-table{padding-left:24px!important}
.db-tree-table span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.db-tree-table.active,.db-tree-group.active{background:var(--accent-soft);color:var(--accent)}
.db-tree-table.active svg,.db-tree-group.active svg{color:var(--accent)}
.db-pg-schemas{padding-left:12px}
.db-tree-group span{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.db-pg-schemas .muted,.db-pg-schemas .db-error{margin:8px;font-size:12px;overflow-wrap:anywhere}
.db-connection-list{overflow:auto;min-height:0;flex:1}
.db-connection-row{display:flex;align-items:center;gap:2px;border-radius:var(--radius)}
.db-connection-row:hover{background:var(--surface-2)}
.db-connection-row.active{background:var(--surface-2);color:var(--text-1);font-weight:500}
.db-connection-item{min-width:0;flex:1;display:flex;align-items:center;gap:6px;min-height:28px;padding:4px 8px;background:transparent;color:inherit;text-align:left;font-size:13px}
.db-connection-item svg{color:var(--text-3);flex-shrink:0}
.db-connection-name{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1}
.db-connection-item small{color:var(--text-3);font-size:12px;font-weight:400}
.db-connection-more{flex-shrink:0}
.db-connection-list .db-filter{margin:4px 0}
.db-connection-list .db-tree{padding-left:12px;overflow:visible}

/* 主区工具条、标签与分页 */
.db-main{flex:1;display:flex;flex-direction:column;min-width:0;min-height:0;overflow:hidden}
.db-toolbar{padding:8px 16px;min-height:44px;border-bottom:1px solid var(--border);flex-wrap:wrap}
.db-current{min-width:0;flex-wrap:wrap}
.db-current strong{font-size:14px;font-weight:600;overflow:hidden;text-overflow:ellipsis}
.db-toolbar button,.db-table-actions button,.db-pager button{font-size:12px;min-height:var(--control-h-sm);padding:3px 10px}
.db-tabs{display:flex;gap:0;overflow-x:auto;border-bottom:1px solid var(--border);background:var(--surface-2);flex-shrink:0}
.db-tab{display:flex;white-space:nowrap;border-right:1px solid var(--border)}
.db-tab button{background:transparent;color:var(--text-2);padding:6px 12px;min-height:32px;border-radius:0;font-size:12px;border-bottom:2px solid transparent}
.db-tab button:hover{color:var(--text-1)}
.db-tab button:last-child{padding:6px 8px;color:var(--text-3)}
.db-tab button[aria-selected=true]{background:var(--surface);color:var(--text-1);font-weight:500;border-bottom-color:var(--accent)}
.db-dirty{color:var(--warn);margin-left:4px}
.db-tab-content,.db-table-pane,.db-sql-pane{flex:1;display:flex;flex-direction:column;min-width:0;min-height:0}
.db-table-actions{padding:8px 16px;flex-wrap:wrap}
.db-table-actions strong{font-size:13px;font-weight:600;overflow-wrap:anywhere}
.db-table-actions label{display:flex;align-items:center;gap:4px;font-size:12px;color:var(--text-2)}
.db-table-actions select{max-width:180px;font-size:12px;min-height:var(--control-h-sm);padding:3px 8px}
.db-table-filter{display:flex;align-items:center;gap:8px;padding:0 16px 8px;flex-wrap:wrap}
.db-table-filter select,.db-table-filter input{font-size:12px;min-height:var(--control-h-sm);padding:3px 8px;width:160px}
.db-table-filter button{font-size:12px;min-height:var(--control-h-sm);padding:3px 10px}
.db-pager{padding:8px 16px;justify-content:flex-end;border-top:1px solid var(--border);font-size:12px}
.db-pager span{margin-right:auto;color:var(--text-3);font-variant-numeric:tabular-nums}

/* SQL 结果表：紧凑网格 */
.db-grid-scroll{overflow:auto;flex:1;min-height:0;border-top:1px solid var(--border)}
.db-grid{border-collapse:collapse;width:max-content;min-width:100%;font-size:12px}
.db-grid th,.db-grid td{border-right:1px solid var(--border);border-bottom:1px solid var(--border);padding:4px 8px;height:28px;min-width:130px;max-width:280px;text-align:left;vertical-align:middle}
.db-grid th{position:sticky;top:0;background:var(--surface-2);z-index:1;font-weight:500;white-space:nowrap;height:32px}
.db-grid th small{display:inline;margin-left:6px;color:var(--accent);font-size:12px}
.db-grid td{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-variant-numeric:tabular-nums}
.db-grid th.db-row-action,.db-grid td:first-child{min-width:52px;width:52px}
.db-cell{display:flex;align-items:center;gap:4px;min-width:0}
.db-cell input{width:100%;min-width:100px;min-height:24px;padding:2px 6px;font-size:12px}
.db-cell span{overflow:hidden;text-overflow:ellipsis}
.db-null{background:transparent;color:var(--text-3);padding:4px;font-size:14px}
.db-null.chosen{color:var(--accent);font-weight:600}
.db-grid tr.deleted{opacity:.5;text-decoration:line-through}
.db-grid tr.db-added{background:var(--ok-bg)}

/* 提示、错误与编辑器 */
.db-error{margin:8px 16px;color:var(--err);white-space:pre-wrap;overflow-wrap:anywhere;font-size:12px}
.db-hint,.db-result-status{margin:8px 16px;color:var(--text-3);font-size:12px}
.db-result-status{padding:4px 0}
.db-sql-editor{margin:0 16px;min-height:160px;height:35%;font:13px/1.6 var(--font-mono);resize:vertical}
.db-workspace :deep(.table-designer){max-height:55%;border-radius:0}

/* 弹窗 */
.db-confirm{width:min(480px,calc(100vw - 32px))}
.db-confirm p{white-space:pre-wrap;line-height:1.8;overflow-wrap:anywhere}
.db-preview{width:min(760px,calc(100vw - 32px));max-height:85vh;display:flex;flex-direction:column}
.db-preview textarea{font:12px/1.6 var(--font-mono)}
.db-preview-list{overflow:auto;min-height:0}
.db-preview-list pre{white-space:pre-wrap;overflow-wrap:anywhere;padding:12px;margin:0 0 8px;background:var(--surface-2);border:1px solid var(--border);border-radius:var(--radius);font:12px/1.6 var(--font-mono)}
.db-preview-list p{font:12px/1.6 var(--font-mono);color:var(--text-2);overflow-wrap:anywhere}
.db-connection-form{max-height:90vh;overflow:auto}
.ssh-fields{margin:12px 0;padding:12px;border:1px solid var(--border);border-radius:var(--radius);background:var(--surface-2)}
.ssh-fields .form-grid{margin-top:8px}
.ssh-fingerprint{overflow-wrap:anywhere;font-size:12px}

/* 右键菜单：与顶栏账号下拉一致 */
.db-connection-menu{position:fixed;z-index:250;width:180px;padding:4px;background:var(--surface);border:1px solid var(--border);border-radius:var(--radius-lg);box-shadow:var(--shadow-pop)}
.db-connection-menu button{display:flex;justify-content:flex-start;width:100%;background:transparent;color:var(--text-1);text-align:left;min-height:28px;padding:4px 10px;font-size:13px;border-radius:var(--radius)}
.db-connection-menu button:hover:not(:disabled){background:var(--surface-2)}
.db-connection-menu button:disabled{opacity:.45}

@media(max-width:760px){
  .db-sidebar{width:175px;flex-basis:175px;padding:8px}
  .db-toolbar{padding:8px}
  .db-current .muted{display:none}
  .db-table-actions{padding:8px}
  .db-grid th,.db-grid td{min-width:110px}
  .db-toolbar>div{flex-wrap:wrap}
}
@media(max-width:480px){
  .db-sidebar{width:132px;flex-basis:132px}
  .db-connection-tools{gap:2px;flex-wrap:wrap}
  .db-connection-tools .badge{margin-left:0}
  .db-toolbar>div{gap:4px}
}
.db-schema-row{display:flex;align-items:center;border-radius:var(--radius)}
.db-schema-row.active{background:var(--accent-soft);color:var(--accent)}
.db-tree .db-schema-toggle{width:24px;flex:0 0 24px;justify-content:center;padding:4px 0}
.db-tree .db-schema-name{flex:1;min-width:0;padding-left:0;color:inherit}
.db-schema-name span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.db-schema-name small{margin-left:auto}
.db-objects{display:flex;flex:1;flex-direction:column;min-height:0}
.db-objects-heading{display:flex;justify-content:space-between;align-items:center;gap:16px;padding:18px 20px 12px;flex-wrap:wrap}
.db-objects-heading h2{display:flex;align-items:center;gap:12px;margin:4px 0 0;font-size:19px}
.db-objects-heading h2 small{font-size:12px;font-weight:400;color:var(--text-3)}
.db-objects-heading input{width:260px;max-width:100%}
.db-object-actions{display:flex;gap:8px;padding:0 20px 14px;flex-wrap:wrap}
.db-object-actions button{font-size:12px;min-height:28px}
.db-object-scroll{flex:1;min-height:0;overflow:auto;border-top:1px solid var(--border)}
.db-object-table{width:100%;table-layout:fixed;border-collapse:separate;border-spacing:0}
.db-object-table th{position:sticky;top:0;background:var(--surface-2);z-index:1}
.db-object-table th:first-child{width:38%}.db-object-table th:nth-child(2){width:140px;text-align:right}
.db-object-table td,.db-object-table th{padding:9px 20px;border-bottom:1px solid var(--border);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.db-object-table td:first-child svg{vertical-align:middle;margin-right:9px;color:var(--accent)}
.db-object-table td strong{font-weight:500}.db-object-table td:nth-child(2){text-align:right;color:var(--text-3)}
.db-object-table tbody tr{cursor:default}.db-object-table tbody tr:hover td{background:var(--surface-2)}
.db-object-table tbody tr.object-selected td{background:var(--accent-soft);color:var(--accent)}
.db-object-table tbody tr:focus-visible{outline:2px solid var(--accent);outline-offset:-2px}
.db-object-footer{display:flex;justify-content:space-between;gap:12px;padding:8px 20px;border-top:1px solid var(--border);font-size:12px;color:var(--text-3);flex-wrap:wrap}
.db-object-tab button:last-child{padding:6px 12px;color:var(--text-2)}
</style>
