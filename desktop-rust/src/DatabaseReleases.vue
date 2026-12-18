<script setup lang="ts">
// 作者：Lethe；创建日期：2026-11-30。独立 SQL 定时发布与任务管理，不依赖当前服务器。
import { computed, onBeforeUnmount, reactive, ref, watch } from 'vue'
import { conditionalReader, idempotencyKey, post } from './api'
import { useSerialPoll } from './useSerialPoll'
import ReleaseDatabaseForm from './ReleaseDatabaseForm.vue'
import ReleaseSchedulePicker from './ReleaseSchedulePicker.vue'
import TaskDialog from './TaskDialog.vue'
import SpringModal from './SpringModal.vue'
import Pagination from './Pagination.vue'
import Icon from './Icon.vue'
import { taskStatusHint } from './taskProgress'
import type { ReleaseDatabaseDraft, Task } from './types'

const props = defineProps<{ active: boolean; userId: string; superUser: boolean; canWrite: boolean }>()
const emit = defineEmits<{ unsaved: [value: boolean] }>()
const draft = ref<ReleaseDatabaseDraft | null>(null), ready = ref(false)
const scheduledFor = ref(new Date(Date.now() + 10 * 60000).toISOString())
const formKey = ref(0), submitting = ref(false), review = ref(false), composeOpen = ref(false)
const confirmed = ref(false), productionConfirmed = ref(false)
const error = ref(''), success = ref(''), requestId = ref(idempotencyKey())
const query = ref(''), loading = ref(false), listError = ref('')
const list = reactive({ items: [] as Task[], total: 0, page: 1, pageSize: 10 })
const selectedId = ref(''), detail = ref<Task | null>(null), detailOpen = ref(false)
const mutation = ref('')
const action = ref<{ task: Task; kind: 'restore' | 'drop-backups' | 'resolve' } | null>(null)
const actionConfirmed = ref(false)
const readList = conditionalReader<{ items: Task[]; total: number; page: number; pageSize: number }>()
const readDetail = conditionalReader<Task>()
const statusNames: Record<string, string> = { scheduled: '定时待发布', running: '执行中', succeeded: '成功', partial: '部分成功', expired: '已失效', failed: '失败', cancelled: '已取消', interrupted: '待人工核对' }
const actionNames = { restore: '恢复数据库', 'drop-backups': '删除备份表', resolve: '人工核对后结案' }
const target = (d: NonNullable<Task['database']> | ReleaseDatabaseDraft) => `${d.connectionName} · ${d.database ? d.database + ' / ' : ''}${d.schema}`
const time = (value: string) => new Date(value).toLocaleString('zh-CN', { hour12: false })
const canManage = (task: Task) => props.superUser || task.actorId === props.userId
const inputKey = computed(() => JSON.stringify([draft.value, scheduledFor.value]))
watch(inputKey, () => { requestId.value = idempotencyKey(); confirmed.value = false; productionConfirmed.value = false; if (composeOpen.value) success.value = '' })
watch(() => (composeOpen.value && (!!draft.value?.sql.trim() || !!draft.value?.rollbackSql.trim())) || submitting.value, value => emit('unsaved', value), { immediate: true })
onBeforeUnmount(() => emit('unsaved', false))
// 新建表单按需挂载，列表页不读取数据库元数据，也不保留隐藏的 SQL 编辑器。
function openCompose() {
  error.value = ''; success.value = ''; review.value = false
  if (Date.parse(scheduledFor.value) < Date.now() + 10000) scheduledFor.value = new Date(Date.now() + 10 * 60000).toISOString()
  composeOpen.value = true
}
function resetCompose() {
  if (composeOpen.value) return
  draft.value = null; ready.value = false; review.value = false; confirmed.value = false; productionConfirmed.value = false; formKey.value++
}
function changed(value: ReleaseDatabaseDraft | null, valid: boolean) { draft.value = value; ready.value = valid }
function showReview() {
  if (!ready.value || !draft.value || submitting.value) return
  error.value = ''
  if (Date.parse(scheduledFor.value) < Date.now() + 10000) { error.value = '计划时间需在当前时间至少 10 秒后'; return }
  confirmed.value = false; productionConfirmed.value = false; review.value = true
}
async function submit() {
  const d = draft.value
  if (!d || !ready.value || !confirmed.value || (d.production && !productionConfirmed.value) || submitting.value) return
  submitting.value = true; error.value = ''
  try {
    // 同一次提交保留编号；网络结果未知时重试只取回原任务，不新建第二份 SQL 计划。
    const task = await post<Task>('/api/database-releases', {
      requestId: requestId.value, scheduledFor: scheduledFor.value, productionConfirmed: productionConfirmed.value,
      database: { connectionId: d.connectionId, revision: d.revision, database: d.database, schema: d.schema, phase: 'before', sql: d.sql, rollbackSql: d.rollbackSql, tables: d.tables, noBackup: d.noBackup, confirmed: true },
    })
    composeOpen.value = false
    selectedId.value = task.id; detail.value = task; detailOpen.value = true
    await refresh(); success.value = '数据库定时任务已保存，关闭客户端不影响执行。'
  } catch (e) { error.value = (e as Error).message }
  finally { submitting.value = false }
}
const refresh = useSerialPoll(async signal => {
  if (document.hidden || !props.active) return
  const params = new URLSearchParams({ page: String(list.page), pageSize: String(list.pageSize), q: query.value.trim() })
  loading.value = true
  try {
    const data = await readList(`/api/database-releases?${params}`, signal)
    if (signal.aborted || params.get('page') !== String(list.page) || params.get('q') !== query.value.trim() || params.get('pageSize') !== String(list.pageSize)) return
    Object.assign(list, data); listError.value = ''
    const id = selectedId.value
    if (id && detailOpen.value) {
      const value = await readDetail(`/api/database-releases/${encodeURIComponent(id)}`, signal)
      if (!signal.aborted && id === selectedId.value && detailOpen.value) detail.value = value
    }
  } catch (e) { if (!signal.aborted) listError.value = (e as Error).message }
  finally { loading.value = false }
}, () => document.hidden || !props.active ? 30000 : list.items.some(t => ['scheduled', 'running'].includes(t.status)) || detailOpen.value ? 5000 : 15000)
watch(() => props.active, active => { if (active) void refresh() })
watch([() => list.page, () => list.pageSize, query], () => { void refresh() })
watch(query, () => { list.page = 1 })
function inspect(task: Task) { selectedId.value = task.id; detail.value = task; detailOpen.value = true; void refresh() }
async function cancel(task: Task) {
  if (mutation.value || !canManage(task)) return
  mutation.value = task.id; error.value = ''
  try { await post(`/api/database-releases/${task.id}/schedule`, { cancel: true }); await refresh() }
  catch (e) { error.value = (e as Error).message }
  finally { mutation.value = '' }
}
function confirmAction(task: Task, kind: 'restore' | 'drop-backups' | 'resolve') { action.value = { task, kind }; actionConfirmed.value = false; error.value = '' }
async function executeAction() {
  const current = action.value
  if (!current || !actionConfirmed.value || mutation.value) return
  mutation.value = current.task.id; error.value = ''
  try { await post(`/api/database-releases/${current.task.id}/${current.kind}`, { confirmed: true }); action.value = null; await refresh() }
  catch (e) { error.value = (e as Error).message }
  finally { mutation.value = '' }
}
</script>

<template>
  <div class="database-releases">
    <div class="section-heading"><div><h2>数据库定时发布</h2><p>独立执行 SQL 变更，支持 MySQL、PostgreSQL、达梦；同连接的发布任务依次执行。</p></div><button type="button" class="primary" @click="openCompose"><Icon name="plus" :size="16" />新建数据库发布计划</button></div>
    <p v-if="error && !composeOpen && !action" class="warning" role="alert">{{ error }}</p>
    <p v-if="success" class="muted" role="status">{{ success }}</p>
    <div class="section-heading database-history"><div><h3>数据库发布任务</h3><p>开始前可随时取消或修改时间；已开始的 SQL 不会因取消而回滚。</p></div><div class="row-actions"><input v-model="query" class="search" placeholder="搜索连接、库或操作人" aria-label="搜索数据库发布任务" /><button type="button" class="secondary" :disabled="loading" @click="refresh()">刷新</button></div></div>
    <p v-if="listError" class="warning" role="alert">{{ listError }}</p>
    <div class="panel table-wrap"><table><thead><tr><th>连接 / 库 / 模式</th><th>计划时间</th><th>状态</th><th>操作人</th><th>操作</th></tr></thead><tbody>
      <tr v-for="task in list.items" :key="task.id"><td><strong>{{ task.database ? target(task.database) : task.targetName }}</strong><span v-if="task.database?.production" class="badge production-badge">生产库</span><small>{{ task.database?.statements }} 条语句 · {{ task.database?.noBackup ? '不备份' : '备份 ' + task.database?.tables.length + ' 张表' }}</small></td><td>{{ task.scheduledFor ? time(task.scheduledFor) : '—' }}<small v-if="task.status === 'scheduled' && task.scheduledFor && Date.parse(task.scheduledFor) <= Date.now()">计划已到，等待调度或同连接任务结束</small></td><td><span :class="['badge', task.status]" :title="taskStatusHint(task)">{{ statusNames[task.status] || task.status }}</span><small v-if="task.database?.needsReview" class="inline-error">数据库待人工核对</small><small v-else-if="task.database?.status === 'partial'" class="inline-error">数据库可能部分生效，请核对</small></td><td>{{ task.actorName || task.actor }}<small>{{ time(task.created) }}</small></td><td><div class="row-actions"><button type="button" class="text-button" @click="inspect(task)">详情与改期</button><button v-if="task.status === 'scheduled' && canManage(task)" type="button" class="text-button" :disabled="!!mutation" @click="cancel(task)">取消发布</button></div></td></tr>
      <tr v-if="!list.items.length"><td colspan="5" class="table-empty">{{ loading ? '正在读取…' : '暂无数据库发布任务' }}</td></tr>
    </tbody></table></div>
    <Pagination v-model:page="list.page" v-model:page-size="list.pageSize" :total="list.total" label="数据库发布任务" />
    <SpringModal :open="composeOpen" :locked="submitting" @close="composeOpen = false" @closed="resetCompose"><section class="modal large database-compose" aria-labelledby="database-compose-title"><div class="modal-heading"><h2 id="database-compose-title">{{ review ? '确认数据库定时发布' : '新建数据库发布计划' }}</h2><button type="button" class="icon-button" :disabled="submitting" aria-label="关闭新建计划" @click="composeOpen = false"><Icon name="close" /></button></div>
    <form v-show="!review" class="database-compose-form" @submit.prevent="showReview">
      <ReleaseDatabaseForm :key="formKey" standalone :busy="submitting || review" @change="changed" />
      <ReleaseSchedulePicker v-model="scheduledFor" only-scheduled :disabled="submitting || review" />
      <p class="muted">SQL 和备份范围检查通过后才能创建计划。执行前会重新核对连接配置、账号权限和脚本摘要。</p>
      <p v-if="error" class="warning" role="alert">{{ error }}</p>
      <div class="modal-footer"><button type="button" class="secondary" :disabled="submitting" @click="composeOpen = false">取消</button><button type="submit" class="primary" :disabled="!ready || !scheduledFor || submitting || review"><Icon name="history" :size="16" />核对并创建定时发布</button></div>
    </form>
    <form v-if="review && draft" @submit.prevent="submit"><dl class="database-review"><dt>目标</dt><dd>{{ target(draft) }}</dd><dt>计划时间</dt><dd>{{ time(scheduledFor) }}</dd><dt>变更范围</dt><dd>{{ draft.statements }} 条语句；{{ draft.noBackup ? '本次不备份任何表' : '先备份 ' + draft.tables.map(t => t.schema + '.' + t.table).join('、') }}</dd><dt>回滚脚本</dt><dd>{{ draft.rollbackSql.trim() ? '已提供' : '未提供' }}</dd></dl><label class="checkbox"><input v-model="confirmed" type="checkbox" :disabled="submitting" /><span>我已核对 SQL、目标数据库、计划时间和备份范围</span></label><label v-if="draft.production" class="checkbox warning"><input v-model="productionConfirmed" type="checkbox" :disabled="submitting" /><span>这是生产数据库，我确认在上述时间执行变更</span></label><p v-if="error" class="warning" role="alert">{{ error }}</p><div class="modal-footer"><button type="button" class="secondary" :disabled="submitting" @click="review = false">返回修改</button><button type="submit" class="primary" :disabled="submitting || !ready || !confirmed || (draft.production && !productionConfirmed)">{{ submitting ? '正在保存…' : '创建定时发布' }}</button></div></form></section></SpringModal>
    <TaskDialog v-if="detail" :key="detail.id" :task="detail" :open="detailOpen" :can-schedule="canManage(detail)" :can-write="canWrite" :admin="canWrite" :busy="!!mutation" @close="detailOpen = false" @closed="selectedId = ''; detail = null" @schedule-changed="refresh()" @restore-database="t => confirmAction(t, 'restore')" @drop-database-backups="t => confirmAction(t, 'drop-backups')" :can-resolve-database="canWrite && canManage(detail)" @resolve-database="t => confirmAction(t, 'resolve')" />
    <SpringModal :open="!!action" :locked="!!mutation" @close="action = null"><form v-if="action" class="modal" @submit.prevent="executeAction"><div class="modal-heading"><h2>{{ actionNames[action.kind] }}</h2><button type="button" class="icon-button" :disabled="!!mutation" aria-label="关闭" @click="action = null"><Icon name="close" /></button></div><p>{{ action.task.database ? target(action.task.database) : action.task.targetName }}</p><p class="warning">{{ action.kind === 'restore' ? '恢复会执行回滚脚本并写回备份表数据，覆盖当前数据；请先核对实际状态。' : action.kind === 'drop-backups' ? '只删除此任务记录的备份表，删除后不能再通过这些备份恢复。' : '请确认已核对数据库实际状态和备份表。结案只解除待核对状态，不会重放 SQL、恢复数据或删除备份表。' }}</p><label class="checkbox"><input v-model="actionConfirmed" type="checkbox" :disabled="!!mutation" /><span>我已核对目标{{ action.task.database?.production ? '生产数据库' : '数据库' }}及本次操作范围</span></label><p v-if="error" class="warning" role="alert">{{ error }}</p><div class="modal-footer"><button type="button" class="secondary" :disabled="!!mutation" @click="action = null">取消</button><button type="submit" class="primary" :disabled="!!mutation || !actionConfirmed">确认{{ actionNames[action.kind] }}</button></div></form></SpringModal>
  </div>
</template>

<style scoped>
.database-compose{width:900px}.database-compose-form{min-width:0}.database-compose :deep(label:not(.checkbox)){display:grid;gap:6px;font-size:12px}.database-compose :deep(select){width:100%;min-width:0}.database-history{margin-top:20px}.database-review{display:grid;grid-template-columns:80px minmax(0,1fr);gap:12px;font-size:13px;margin:20px 0}.database-review dt{color:var(--text-2)}.database-review dd{margin:0;overflow-wrap:anywhere}
@media(max-width:850px){.database-history{align-items:stretch;flex-direction:column}.database-history .row-actions{flex-wrap:wrap}.database-releases>.section-heading{align-items:stretch;flex-direction:column}}
</style>
