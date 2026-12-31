<script setup lang="ts">
// 作者：Lethe；创建日期：2026-11-09。
// 工作项列表与看板：按状态、类型、负责人、优先级、截止时间、逾期筛选，支持编号和标题搜索。
import { computed, onMounted, reactive, ref, watch } from 'vue'
import Icon from './Icon.vue'
import SpringModal from './SpringModal.vue'
import Pagination from './Pagination.vue'
import WorkItemBoard from './WorkItemBoard.vue'
import WorkProjectTag from './WorkProjectTag.vue'
import WorkProjectNameInput from './WorkProjectNameInput.vue'
import { api, post } from './api'
import { localInputToISO, priorityLabels, shortTime, workStatusLabels, type Page, type Project, type ProjectMember, type WorkItem, type WorkType } from './projects'

const props = defineProps<{ project: Project; members: ProjectMember[]; userId: string; refreshKey: number }>()
const emit = defineEmits<{ open: [id: string]; notify: [message: string, error?: boolean]; changed: [] }>()
const items = ref<WorkItem[]>([])
const total = ref(0)
const page = ref(1)
const pageSize = ref(20)
const types = ref<WorkType[]>([])
const loading = ref(false)
const error = ref('')
const mode = ref<'list' | 'board'>('list')
const filters = reactive({ q: '', status: '', typeId: '', assigneeId: '', priority: '', overdue: false, deadlineBefore: '' })
let generation = 0
async function load() {
  const current = ++generation
  loading.value = true
  error.value = ''
  try {
    const params = new URLSearchParams({ page: String(page.value), pageSize: String(pageSize.value) })
    for (const [k, v] of Object.entries(filters)) if (v) params.set(k, k === 'deadlineBefore' ? localInputToISO(String(v)) : String(v))
    if (mode.value === 'board') { params.set('all', 'true'); params.delete('status') }
    const result = await api<Page<WorkItem>>(`/api/projects/${props.project.id}/work-items?${params}`)
    if (current !== generation) return
    items.value = result.items
    total.value = result.total
  } catch (e) { if (current === generation) error.value = (e as Error).message }
  finally { if (current === generation) loading.value = false }
}
watch(() => ({ ...filters }), () => { page.value = 1; void load() }, { deep: true })
watch([page, pageSize, mode, () => props.refreshKey, () => props.project.id], () => void load())
onMounted(async () => { void load(); try { types.value = await api<WorkType[]>('/api/work-types') } catch { /* 类型读取失败时筛选不可用。 */ } })

const createOpen = ref(false)
const saving = ref(false)
const form = reactive({ workProjectName: '', title: '', description: '', typeId: '', priority: 'normal', assigneeId: '', deadlineMode: 'date', deadlineDate: '', deadlineAt: '', collaboratorIds: [] as string[] })
const canAssignOthers = computed(() => !!props.project.capabilities?.['work.assign.others'])
const activeMembers = computed(() => props.members.filter(m => !m.leftAt && m.active))
function openCreate() {
  Object.assign(form, { workProjectName: '', title: '', description: '', typeId: types.value.find(t => t.enabled)?.id || '', priority: 'normal', assigneeId: props.userId, deadlineMode: 'date', deadlineDate: '', deadlineAt: '', collaboratorIds: [] })
  createOpen.value = true
}
const deadlinePreview = computed(() => form.deadlineMode === 'date' ? (form.deadlineDate ? `${form.deadlineDate} 18:00（项目时区 ${props.project.timezone}）` : '') : (form.deadlineAt ? new Date(form.deadlineAt).toLocaleString('zh-CN', { hour12: false }) : ''))
async function create() {
  if (saving.value) return
  if (!form.workProjectName.trim()) { emit('notify', '请填写项目名称', true); return }
  saving.value = true
  try {
    const body: Record<string, unknown> = { workProjectName: form.workProjectName.trim(), title: form.title, description: form.description, typeId: form.typeId, priority: form.priority, assigneeId: form.assigneeId, collaboratorIds: form.collaboratorIds.filter(id => id !== form.assigneeId) }
    if (form.deadlineMode === 'date') body.deadlineDate = form.deadlineDate
    else body.deadlineAt = localInputToISO(form.deadlineAt)
    const result = await post<{ item: WorkItem; approvalWarning?: string }>(`/api/projects/${props.project.id}/work-items`, body)
    createOpen.value = false
    emit('notify', result.approvalWarning ? `已创建 ${result.item.key}。${result.approvalWarning}` : `已创建 ${result.item.key}`, !!result.approvalWarning)
    emit('changed')
    await load()
  } catch (e) { emit('notify', (e as Error).message, true) }
  finally { saving.value = false }
}
const writable = computed(() => !props.project.archivedAt && props.project.status !== 'closed')
</script>

<template>
  <div class="pj-toolbar pj-results-toolbar">
    <input v-model.trim="filters.q" class="search" placeholder="搜索项目名称、编号或标题" aria-label="搜索工作项" />
    <select v-if="mode === 'list'" v-model="filters.status" aria-label="状态"><option value="">全部状态</option><option v-for="(label, key) in workStatusLabels" :key="key" :value="key">{{ label }}</option></select>
    <select v-model="filters.typeId" aria-label="类型"><option value="">全部类型</option><option v-for="t in types" :key="t.id" :value="t.id">{{ t.name }}</option></select>
    <select v-model="filters.assigneeId" aria-label="负责人"><option value="">全部负责人</option><option v-for="m in members" :key="m.userId" :value="m.userId">{{ m.name }}</option></select>
    <select v-model="filters.priority" aria-label="优先级"><option value="">全部优先级</option><option v-for="(label, key) in priorityLabels" :key="key" :value="key">{{ label }}</option></select>
    <label class="ui-switch-label"><input v-model="filters.overdue" type="checkbox" role="switch" class="ui-switch ui-switch-sm" /><span>仅逾期</span></label>
    <label class="pj-inline">截止早于<input v-model="filters.deadlineBefore" type="datetime-local" aria-label="截止时间早于" /></label>
    <span class="spacer"></span>
    <div class="pj-view-toggle" role="group" aria-label="展示方式"><button type="button" :aria-pressed="mode === 'list'" @click="mode = 'list'">列表</button><button type="button" :aria-pressed="mode === 'board'" @click="mode = 'board'">看板</button></div>
    <button v-if="project.capabilities?.['work.create'] && writable" class="primary" @click="openCreate"><Icon name="plus" :size="16" />新建工作项</button>
  </div>
  <Transition name="page-view" mode="out-in" appear>
  <p v-if="error" class="pj-error" role="alert">{{ error }} <button class="text-button" @click="load">重试</button></p>
  <div v-else-if="loading && !items.length" class="panel empty">正在加载工作项…</div>
  <div v-else-if="!items.length" class="panel empty"><h3>没有符合条件的工作项</h3><p>仅显示您当前可见范围内的工作项。</p></div>
  <WorkItemBoard v-else-if="mode === 'board'" :items="items" @open="id => emit('open', id)" />
  <div v-else class="panel table-wrap"><table><thead><tr><th class="work-project-column">项目名称</th><th>编号 / 标题</th><th>类型</th><th>优先级</th><th>负责人</th><th>截止时间</th><th>状态</th></tr></thead><tbody>
    <tr v-for="x in items" :key="x.id" class="clickable-row" tabindex="0" @click="emit('open', x.id)" @keydown.enter="emit('open', x.id)"><td><WorkProjectTag :name="x.workProjectName" /></td><td><strong>{{ x.key }}</strong><small>{{ x.title }}</small></td><td>{{ x.typeName }}</td><td><span :class="['badge', x.priority]">{{ priorityLabels[x.priority] }}</span></td><td>{{ x.assigneeName }}<small v-if="x.collaborators.length">协作：{{ x.collaborators.map(c => c.name).join('、') }}</small></td><td>{{ shortTime(x.deadlineAt) }}</td><td><span :class="['badge', x.status]">{{ workStatusLabels[x.status] }}</span> <span v-if="x.overdue" class="badge overdue">逾期</span></td></tr>
  </tbody></table></div>
  </Transition>
  <p class="pj-scope-note">共 {{ total }} 项（当前可见范围）</p>
  <Pagination v-if="mode === 'list' && total > pageSize" v-model:page="page" v-model:page-size="pageSize" :total="total" label="工作项" />

  <SpringModal :open="createOpen" :locked="saving" @close="createOpen = false">
    <form class="modal large" @submit.prevent="create">
      <div class="modal-heading"><h2>新建工作项 · {{ project.code }}</h2><button type="button" class="icon-button" aria-label="关闭" @click="createOpen = false"><Icon name="close" /></button></div>
      <div class="form-grid">
        <WorkProjectNameInput v-model="form.workProjectName" class="span-2" :project-id="project.id" />
        <label class="span-2">标题<input v-model.trim="form.title" maxlength="200" required /></label>
        <label>类型<select v-model="form.typeId" required><option v-for="t in types.filter(t => t.enabled)" :key="t.id" :value="t.id">{{ t.name }}</option></select></label>
        <label>优先级<select v-model="form.priority"><option v-for="(label, key) in priorityLabels" :key="key" :value="key">{{ label }}</option></select></label>
        <label>负责人<select v-model="form.assigneeId" :disabled="!canAssignOthers" required><option v-for="m in activeMembers" :key="m.userId" :value="m.userId">{{ m.name }}{{ m.userId === userId ? '（我）' : '' }}</option></select><small v-if="!canAssignOthers" class="muted">您只能创建给自己</small></label>
        <label>截止方式<select v-model="form.deadlineMode"><option value="date">只选日期（当天 18:00）</option><option value="time">精确到分钟</option></select></label>
        <label v-if="form.deadlineMode === 'date'">截止日期<input v-model="form.deadlineDate" type="date" required /></label>
        <label v-else>截止时间<input v-model="form.deadlineAt" type="datetime-local" required /></label>
        <p v-if="deadlinePreview" class="span-2 pj-warning">截止时间将保存为：{{ deadlinePreview }}。创建后截止时间只能通过改期申请调整。</p>
        <fieldset class="span-2"><legend>协作人（可选）</legend><div class="pj-inline"><label v-for="m in activeMembers.filter(mm => mm.userId !== form.assigneeId)" :key="m.userId" class="checkbox"><input v-model="form.collaboratorIds" type="checkbox" :value="m.userId" /><span>{{ m.name }}</span></label></div></fieldset>
        <label class="span-2">描述<textarea v-model="form.description" rows="5" maxlength="20000" /></label>
      </div>
      <p class="muted">验收模式取自项目当前设置（{{ project.acceptanceEnabled ? '需要验收' : '直接完成' }}），创建后保存快照。</p>
      <div class="modal-footer"><button type="button" class="secondary" @click="createOpen = false">取消</button><button class="primary" :disabled="saving">{{ saving ? '创建中…' : '创建' }}</button></div>
    </form>
  </SpringModal>
</template>
