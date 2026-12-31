<script setup lang="ts">
// 作者：Lethe；创建日期：2026-11-09。
// 项目总览：卡片/列表切换，进度两位小数，统计按当前可见范围计算。
import { computed, onMounted, reactive, ref, watch } from 'vue'
import Icon from './Icon.vue'
import SpringModal from './SpringModal.vue'
import Pagination from './Pagination.vue'
import { api, post } from './api'
import { can } from './authorization'
import { formatBp, parsePercent, projectStatusLabels, type Page, type Project, type UserOption } from './projects'

const props = defineProps<{ filterProjectId: string }>()
const emit = defineEmits<{ open: [id: string]; notify: [message: string, error?: boolean] }>()
const projects = ref<Project[]>([])
const total = ref(0)
const page = ref(1)
const pageSize = ref(20)
const loading = ref(false)
const error = ref('')
const query = ref('')
const status = ref('')
let view = 'cards'
try { view = localStorage.getItem('opsdeck-project-view') || 'cards' } catch { /* 存储不可用时使用卡片视图。 */ }
const mode = ref<'cards' | 'list'>(view === 'list' ? 'list' : 'cards')
watch(mode, value => { try { localStorage.setItem('opsdeck-project-view', value) } catch { /* 仅本次生效。 */ } })
let generation = 0
async function load() {
  const current = ++generation
  loading.value = true
  error.value = ''
  try {
    const params = new URLSearchParams({ page: String(page.value), pageSize: String(pageSize.value), q: query.value, status: status.value })
    const result = await api<Page<Project>>('/api/projects?' + params)
    if (current !== generation) return
    projects.value = props.filterProjectId ? result.items.filter(p => p.id === props.filterProjectId) : result.items
    total.value = result.total
  } catch (e) { if (current === generation) error.value = (e as Error).message }
  finally { if (current === generation) loading.value = false }
}
watch([query, status], () => { page.value = 1; void load() })
watch([page, pageSize, () => props.filterProjectId], () => void load())
onMounted(load)

const createOpen = ref(false)
const users = ref<UserOption[]>([])
const saving = ref(false)
const form = reactive({ code: '', name: '', description: '', ownerId: '', fallbackApproverId: '', startDate: '', endDate: '', initialText: '0', status: 'not_started', acceptanceEnabled: false })
const initial = computed(() => parsePercent(form.initialText))
async function openCreate() {
  Object.assign(form, { code: '', name: '', description: '', ownerId: '', fallbackApproverId: '', startDate: '', endDate: '', initialText: '0', status: 'not_started', acceptanceEnabled: false })
  createOpen.value = true
  try { users.value = await api<UserOption[]>('/api/user-options') } catch (e) { emit('notify', (e as Error).message, true) }
}
async function create() {
  if (initial.value.error || saving.value) return
  saving.value = true
  try {
    const result = await post<{ project: Project; approvalWarning?: string }>('/api/projects', { ...form, initialText: undefined, initialBp: initial.value.bp, startDate: form.startDate || '', fallbackApproverId: form.fallbackApproverId || '' })
    createOpen.value = false
    emit('notify', result.approvalWarning ? `项目已创建。${result.approvalWarning}` : '项目已创建', !!result.approvalWarning)
    await load()
    emit('open', result.project.id)
  } catch (e) { emit('notify', (e as Error).message, true) }
  finally { saving.value = false }
}
const width = (p: Project) => `${Math.min(100, p.currentBp / 100)}%`
</script>

<template>
  <div class="section-heading"><div><h2>项目总览</h2><p>统计与工作项数量均按您当前可见范围计算。</p></div><button v-if="can('project.create')" class="primary" @click="openCreate"><Icon name="plus" :size="16" />新建项目</button></div>
  <div class="pj-toolbar pj-results-toolbar">
    <input v-model.trim="query" class="search" placeholder="搜索项目编码或名称" aria-label="搜索项目" />
    <select v-model="status" aria-label="项目状态"><option value="">全部状态</option><option v-for="(label, key) in projectStatusLabels" :key="key" :value="key">{{ label }}</option><option value="archived">已归档</option></select>
    <span class="spacer"></span>
    <div class="pj-view-toggle" role="group" aria-label="展示方式"><button type="button" :aria-pressed="mode === 'cards'" @click="mode = 'cards'">卡片</button><button type="button" :aria-pressed="mode === 'list'" @click="mode = 'list'">列表</button></div>
  </div>
  <Transition name="page-view" mode="out-in" appear>
  <p v-if="error" class="pj-error" role="alert">{{ error }} <button class="text-button" @click="load">重试</button></p>
  <div v-else-if="loading && !projects.length" class="panel empty">正在加载项目…</div>
  <div v-else-if="!projects.length" class="panel empty tall"><Icon name="grid" :size="24" /><h3>暂无可访问的项目</h3><p>{{ can('project.create') ? '可以新建项目，或请管理员把您加入已有项目。' : '请联系项目负责人把您加入项目，或联系管理员调整授权。' }}</p></div>
  <div v-else-if="mode === 'cards'" class="pj-cards">
    <button v-for="p in projects" :key="p.id" type="button" class="pj-card" @click="emit('open', p.id)">
      <h3><span>{{ p.name }}</span><span :class="['badge', p.archivedAt ? 'archived' : p.status]">{{ p.archivedAt ? '已归档' : projectStatusLabels[p.status] }}</span></h3>
      <small>{{ p.code }} · 负责人 {{ p.ownerName }} · 截止 {{ p.endDate }}</small>
      <div :class="['pj-progress', { full: p.currentBp >= 10000 }]"><div class="pj-progress-bar"><span :style="{ width: width(p) }"></span></div><b>{{ formatBp(p.currentBp) }}</b></div>
      <div class="pj-stats"><span>工作项 <b>{{ p.visibleWork }}</b></span><span>未完成 <b>{{ p.visibleOpen }}</b></span><span :class="{ alert: p.visibleOverdue }">逾期 <b>{{ p.visibleOverdue }}</b></span></div>
      <span class="pj-scope-note">当前可见范围</span>
    </button>
  </div>
  <div v-else class="panel table-wrap"><table><thead><tr><th>项目</th><th>负责人</th><th>截止日期</th><th>状态</th><th>进度</th><th>工作项（当前可见范围）</th></tr></thead><tbody>
    <tr v-for="p in projects" :key="p.id" class="clickable-row" tabindex="0" @click="emit('open', p.id)" @keydown.enter="emit('open', p.id)"><td><strong>{{ p.name }}</strong><small>{{ p.code }}</small></td><td>{{ p.ownerName }}</td><td>{{ p.endDate }}</td><td><span :class="['badge', p.archivedAt ? 'archived' : p.status]">{{ p.archivedAt ? '已归档' : projectStatusLabels[p.status] }}</span></td><td><div :class="['pj-progress', { full: p.currentBp >= 10000 }]"><div class="pj-progress-bar"><span :style="{ width: width(p) }"></span></div>{{ formatBp(p.currentBp) }}</div></td><td>{{ p.visibleWork }}<small>未完成 {{ p.visibleOpen }} · 逾期 {{ p.visibleOverdue }}</small></td></tr>
  </tbody></table></div>
  </Transition>
  <Pagination v-if="total > pageSize" v-model:page="page" v-model:page-size="pageSize" :total="total" label="项目" />

  <SpringModal :open="createOpen" :locked="saving" @close="createOpen = false">
    <form class="modal large" @submit.prevent="create">
      <div class="modal-heading"><h2>新建项目</h2><button type="button" class="icon-button" aria-label="关闭" @click="createOpen = false"><Icon name="close" /></button></div>
      <div class="form-grid">
        <label>项目编码<input v-model.trim="form.code" required maxlength="12" pattern="[A-Za-z][A-Za-z0-9]{1,11}" placeholder="如 ETL，用于工作项编号" /></label>
        <label>项目名称<input v-model.trim="form.name" required maxlength="100" /></label>
        <label>负责人<select v-model="form.ownerId" required><option value="" disabled>请选择</option><option v-for="u in users" :key="u.id" :value="u.id">{{ u.name }}（{{ u.username }}）</option></select></label>
        <label>兜底审批人（可选）<select v-model="form.fallbackApproverId"><option value="">不设置</option><option v-for="u in users" :key="u.id" :value="u.id">{{ u.name }}（{{ u.username }}）</option></select></label>
        <label>开始日期（可选）<input v-model="form.startDate" type="date" /></label>
        <label>结束日期<input v-model="form.endDate" type="date" required /></label>
        <label>初始进度（%，最多两位小数）<input v-model="form.initialText" inputmode="decimal" required /><small v-if="initial.error" class="inline-error">{{ initial.error }}</small><small v-else class="muted">将保存为 {{ formatBp(initial.bp || 0) }}，创建后不可普通编辑</small></label>
        <label>初始状态<select v-model="form.status"><option value="not_started">未开始</option><option value="in_progress">进行中</option></select></label>
        <label class="span-2">项目简介<textarea v-model="form.description" rows="3" maxlength="2000" /></label>
        <label class="ui-switch-row span-2"><span><strong>新建工作项默认需要验收</strong><small>只影响之后新建的工作项</small></span><input v-model="form.acceptanceEnabled" type="checkbox" role="switch" class="ui-switch ui-switch-sm" /></label>
      </div>
      <p class="muted">时区默认 Asia/Shanghai。负责人需具备项目管理能力；若没有独立审批人，负责人本人的改期与验收提交将被禁用。</p>
      <div class="modal-footer"><button type="button" class="secondary" @click="createOpen = false">取消</button><button class="primary" :disabled="saving || !!initial.error">{{ saving ? '创建中…' : '创建项目' }}</button></div>
    </form>
  </SpringModal>
</template>
