<script setup lang="ts">
import { desktopPrompt, desktopConfirm } from './desktopDialogs'

// 作者：Lethe；创建日期：2026-11-09。
// 项目详情：概览、工作项、成员、进度记录、项目设置。进度纠正、结项、归档、重新打开均在确认前展示前后值。
import { computed, reactive, ref, watch } from 'vue'
import Icon from './Icon.vue'
import SpringModal from './SpringModal.vue'
import Pagination from './Pagination.vue'
import WorkItemList from './WorkItemList.vue'
import { api, idempotencyKey, patchJSON, post, postOnce, putJSON } from './api'
import { formatBp, memberKindLabels, parsePercent, progressKindLabels, projectStatusLabels, time, type HandoverItem, type Page, type ProgressEntry, type Project, type ProjectMember, type ReminderPolicy, type UserOption } from './projects'

const props = defineProps<{ projectId: string; tab: string; userId: string; refreshKey: number }>()
const emit = defineEmits<{ tab: [value: string]; back: []; openWork: [id: string]; notify: [message: string, error?: boolean] }>()
const project = ref<Project | null>(null)
const approvalWarning = ref('')
const members = ref<ProjectMember[]>([])
const memberVersion = ref(0)
const error = ref('')
const working = ref(false)
const localRefresh = ref(0)
let generation = 0
async function load() {
  const current = ++generation
  error.value = ''
  try {
    const [p, m] = await Promise.all([api<{ project: Project; approvalWarning?: string }>(`/api/projects/${props.projectId}`), api<{ members: ProjectMember[]; version: number }>(`/api/projects/${props.projectId}/members`)])
    if (current !== generation) return
    project.value = p.project; approvalWarning.value = p.approvalWarning || ''; members.value = m.members; memberVersion.value = m.version
    if (props.tab === 'progress') void loadEntries()
    if (props.tab === 'overview' && caps.value['project.members.manage']) void loadHandovers()
  } catch (e) { if (current === generation) { project.value = null; error.value = (e as Error).message } }
}
watch(() => [props.projectId, props.refreshKey, localRefresh.value], load, { immediate: true })
watch(() => props.tab, tab => { if (tab === 'progress') void loadEntries(); if (tab === 'overview' && caps.value['project.members.manage']) void loadHandovers() })
const caps = computed(() => project.value?.capabilities || {})
const tabs = [['overview', '概览'], ['work', '工作项'], ['members', '成员'], ['progress', '进度记录'], ['settings', '项目设置']]
const readOnly = computed(() => !!project.value?.archivedAt)
const width = computed(() => `${Math.min(100, (project.value?.currentBp || 0) / 100)}%`)

// 进度流水与重新计算校验
const entries = ref<ProgressEntry[]>([])
const entryTotal = ref(0)
const entryPage = ref(1)
const entryPageSize = ref(20)
const consistency = ref<{ consistent: boolean; currentBp: number; recalculatedBp: number } | null>(null)
async function loadEntries() {
  try {
    const [r, c] = await Promise.all([api<Page<ProgressEntry>>(`/api/projects/${props.projectId}/progress-entries?page=${entryPage.value}&pageSize=${entryPageSize.value}`), api<typeof consistency.value>(`/api/projects/${props.projectId}/progress-check`)])
    entries.value = r.items; entryTotal.value = r.total; consistency.value = c
  } catch (e) { emit('notify', (e as Error).message, true) }
}
watch([entryPage, entryPageSize], loadEntries)

// 待移交清单
const handovers = ref<HandoverItem[]>([])
async function loadHandovers() { try { handovers.value = await api<HandoverItem[]>(`/api/projects/${props.projectId}/handovers`) } catch { handovers.value = [] } }
async function transfer(h: HandoverItem, approverId: string) {
  const reason = (await desktopPrompt('请输入移交原因（必填）'))
  if (!reason) return
  working.value = true
  try {
    if (h.kind === 'work') {
      const w = await api<{ version: number }>(`/api/work-items/${h.workId}`)
      await post(`/api/work-items/${h.workId}/approver-transfer`, { approverId, reason, expectedVersion: w.version })
    } else {
      const detail = await api<{ deadlines: { id: string; version: number }[]; acceptances: { id: string; version: number }[] }>(`/api/work-items/${h.workId}/deadline-history`)
      const target = (h.kind === 'deadline' ? detail.deadlines : detail.acceptances).find(x => x.id === h.id)
      await post(`/api/${h.kind === 'deadline' ? 'deadline-requests' : 'work-acceptances'}/${h.id}/transfer`, { approverId, reason, expectedVersion: target?.version })
    }
    emit('notify', '已移交审批人')
    await loadHandovers()
  } catch (e) { emit('notify', (e as Error).message, true) }
  finally { working.value = false }
}

// 人工纠正进度
const adjustOpen = ref(false)
const adjustKey = ref('')
const adjust = reactive({ target: '', reason: '' })
const adjustParsed = computed(() => parsePercent(adjust.target))
const adjustError = ref('')
function openAdjust() { adjust.target = ''; adjust.reason = ''; adjustError.value = ''; adjustKey.value = idempotencyKey(); adjustOpen.value = true }
async function submitAdjust() {
  if (!project.value || adjustParsed.value.error || working.value) return
  working.value = true
  adjustError.value = ''
  try {
    await postOnce(`/api/projects/${project.value.id}/progress-adjustments`, { targetBp: adjustParsed.value.bp, reason: adjust.reason, expectedVersion: project.value.version }, adjustKey.value)
    adjustOpen.value = false
    emit('notify', '进度已纠正并记录流水')
    localRefresh.value++
  } catch (e) { adjustError.value = (e as Error).message; await load() }
  finally { working.value = false }
}

// 成员维护
const memberDraft = ref<{ userId: string; memberKind: string; managerId: string }[]>([])
const userOptions = ref<UserOption[]>([])
const editingMembers = ref(false)
async function editMembers() {
  memberDraft.value = members.value.filter(m => !m.leftAt).map(m => ({ userId: m.userId, memberKind: m.memberKind, managerId: m.managerId }))
  editingMembers.value = true
  try { userOptions.value = await api<UserOption[]>('/api/user-options') } catch (e) { emit('notify', (e as Error).message, true) }
}
const addUserId = ref('')
function addMember() { if (addUserId.value && !memberDraft.value.some(m => m.userId === addUserId.value)) memberDraft.value.push({ userId: addUserId.value, memberKind: 'developer', managerId: '' }); addUserId.value = '' }
const nameOf = (id: string) => userOptions.value.find(u => u.id === id)?.name || members.value.find(m => m.userId === id)?.name || id
async function saveMembers() {
  working.value = true
  try {
    await putJSON(`/api/projects/${props.projectId}/members`, { expectedVersion: memberVersion.value, members: memberDraft.value })
    editingMembers.value = false
    emit('notify', '成员与项目内关系已保存')
    localRefresh.value++
  } catch (e) { emit('notify', (e as Error).message, true); await load() }
  finally { working.value = false }
}

// 项目设置
const settings = reactive({ name: '', description: '', startDate: '', endDate: '', status: '', acceptanceEnabled: false, fallbackApproverId: '', ownerId: '', policy: null as ReminderPolicy | null })
watch(project, p => { if (p) Object.assign(settings, { name: p.name, description: p.description, startDate: p.startDate, endDate: p.endDate, status: p.status, acceptanceEnabled: p.acceptanceEnabled, fallbackApproverId: p.fallbackApproverId, ownerId: p.ownerId, policy: { ...p.reminderPolicy } }) })
watch(() => props.tab, async tab => { if (tab === 'settings' && !userOptions.value.length) { try { userOptions.value = await api<UserOption[]>('/api/user-options') } catch { /* 无成员选择权限时仅显示当前值。 */ } } }, { immediate: true })
// 设置页未保存修改检测：与项目当前值比较。
const settingsSnapshot = (p: Project) => JSON.stringify([p.name, p.description, p.startDate, p.endDate, p.status, p.acceptanceEnabled, p.fallbackApproverId, p.ownerId, { ...p.reminderPolicy }])
const settingsDirty = computed(() => !!project.value && JSON.stringify([settings.name, settings.description, settings.startDate, settings.endDate, settings.status, settings.acceptanceEnabled, settings.fallbackApproverId, settings.ownerId, { ...settings.policy }]) !== settingsSnapshot(project.value))
function resetSettings() { const p = project.value; if (p) Object.assign(settings, { name: p.name, description: p.description, startDate: p.startDate, endDate: p.endDate, status: p.status, acceptanceEnabled: p.acceptanceEnabled, fallbackApproverId: p.fallbackApproverId, ownerId: p.ownerId, policy: { ...p.reminderPolicy } }) }
const settingsEditable = computed(() => !!caps.value['project.edit'] && !readOnly.value && project.value?.status !== 'closed')
const settingsLockReason = computed(() => readOnly.value ? '项目已归档，设置只读。' : project.value?.status === 'closed' ? '项目已结项，需重新打开后才能修改设置。' : !caps.value['project.edit'] ? '您没有项目编辑权限，只能查看设置。' : '')
// 提醒规则的通俗摘要，帮助确认实际会在何时提醒。
const reminderSummary = computed(() => {
  const r = settings.policy
  if (!r) return ''
  if (r.paused) return '已停止全部临期与逾期提醒。'
  const parts = [r.advanceHours > 0 ? `截止前 ${r.advanceHours} 小时` : '', `截止当天 ${r.dailyTime}`, '到期时', r.overdueEveryDays > 0 ? `逾期后每 ${r.overdueEveryDays} 天 ${r.dailyTime}` : ''].filter(Boolean)
  const quiet = r.quietStart === r.quietEnd ? '外部渠道不设免打扰' : `外部渠道 ${r.quietStart}–${r.quietEnd} 免打扰${r.urgentBypassQuiet ? '（紧急事项除外）' : ''}`
  return `${parts.join(' · ')}；${quiet}。站内通知不受免打扰影响。`
})
const statusHints: Record<string, string> = { not_started: '项目尚未开始执行。', in_progress: '项目正常推进中。', paused: '暂停不会顺延截止时间，也不会自动停止提醒。', pending_close: '进度已达 100.00%，处理完剩余事项后即可结项。', closed: '项目已结项。' }
async function saveSettings() {
  const p = project.value
  if (!p || !settings.policy) return
  const body: Record<string, unknown> = { expectedVersion: p.version, name: settings.name, description: settings.description, startDate: settings.startDate, endDate: settings.endDate, acceptanceEnabled: settings.acceptanceEnabled, fallbackApproverId: settings.fallbackApproverId, reminderPolicy: settings.policy }
  if (['not_started', 'in_progress', 'paused'].includes(p.status) && settings.status !== p.status) body.status = settings.status
  if (settings.ownerId !== p.ownerId) { if (!(await desktopConfirm(`确认把项目负责人从「${p.ownerName}」移交给「${nameOf(settings.ownerId)}」？`))) return; body.ownerId = settings.ownerId }
  if (settings.policy.paused !== p.reminderPolicy.paused && settings.policy.paused && !(await desktopConfirm('停止提醒后，临期与逾期提醒都不再发送，并记录审计。确认？'))) return
  working.value = true
  try {
    const result = await patchJSON<{ deadlineAfterEnd: number }>(`/api/projects/${p.id}`, body)
    emit('notify', result.deadlineAfterEnd ? `已保存。有 ${result.deadlineAfterEnd} 个未完成工作项的截止时间晚于新结束日期，需单独申请改期` : '项目设置已保存', !!result.deadlineAfterEnd)
    localRefresh.value++
  } catch (e) { emit('notify', (e as Error).message, true); await load() }
  finally { working.value = false }
}
async function lifecycle(kind: 'close' | 'archive' | 'reopen') {
  const p = project.value
  if (!p) return
  const labels = { close: '结项', archive: '归档', reopen: '重新打开' }
  let reason = ''
  if (kind === 'reopen') { reason = (await desktopPrompt('请输入重新打开的原因（必填）')) || ''; if (!reason) return }
  else if (!(await desktopConfirm(`确认${labels[kind]}「${p.name}」？${kind === 'archive' ? '归档后项目只读。' : '结项要求进度 100.00% 且无未完成事项。'}`))) return
  working.value = true
  try { await post(`/api/projects/${p.id}/${kind}`, { reason, expectedVersion: p.version }); emit('notify', `已${labels[kind]}`); localRefresh.value++ }
  catch (e) { emit('notify', (e as Error).message, true) }
  finally { working.value = false }
}
</script>

<template>
  <div class="section-heading"><div><h2><button class="text-button" @click="emit('back')">项目总览</button> / {{ project?.name || '项目' }} <span v-if="project" :class="['badge', project.archivedAt ? 'archived' : project.status]">{{ project.archivedAt ? '已归档' : projectStatusLabels[project.status] }}</span></h2><p v-if="project">{{ project.code }} · 负责人 {{ project.ownerName }} · {{ project.startDate || '—' }} 至 {{ project.endDate }} · {{ project.timezone }}</p></div></div>
  <p v-if="error" class="pj-error" role="alert">{{ error }}</p>
  <template v-if="project">
    <div class="container-tabs" role="tablist"><button v-for="[key, label] in tabs" :key="key" role="tab" :aria-selected="tab === key" @click="emit('tab', key)">{{ label }}</button></div>
    <p v-if="readOnly" class="pj-warning">项目已归档，全部普通写入被拒绝。{{ caps['project.reopen'] ? '如需继续，请重新打开。' : '' }}</p>
    <section v-if="tab === 'overview'">
      <p v-if="approvalWarning" class="pj-warning">{{ approvalWarning }}</p>
      <div class="panel" style="padding:16px">
        <div :class="['pj-progress', { full: project.currentBp >= 10000 }]"><div class="pj-progress-bar"><span :style="{ width }"></span></div><b style="font-size:18px">{{ formatBp(project.currentBp) }}</b></div>
        <div class="pj-detail-grid" style="margin-top:12px">
          <div><span>初始进度</span>{{ formatBp(project.initialBp) }}</div>
          <div><span>工作项（当前可见范围）</span>{{ project.visibleWork }}</div>
          <div><span>未完成</span>{{ project.visibleOpen }}</div>
          <div><span>逾期</span>{{ project.visibleOverdue }}</div>
          <div><span>兜底审批人</span>{{ project.fallbackApproverName || '未设置' }}</div>
          <div><span>新工作项验收</span>{{ project.acceptanceEnabled ? '需要验收' : '直接完成' }}</div>
        </div>
        <pre class="pj-text">{{ project.description || '（无简介）' }}</pre>
        <div class="pj-actions"><button v-if="caps['project.progress.adjust'] && !readOnly && project.status !== 'closed'" class="secondary" @click="openAdjust">人工纠正进度</button><button v-if="caps['project.close'] && project.status === 'pending_close' && !readOnly" class="primary" :disabled="working" @click="lifecycle('close')">结项</button></div>
      </div>
      <template v-if="caps['project.members.manage'] && handovers.length">
        <h3>待移交（{{ handovers.length }}）</h3>
        <div class="panel table-wrap"><table><thead><tr><th>工作项</th><th>类型</th><th>当前审批人</th><th>原因</th><th>操作</th></tr></thead><tbody><tr v-for="h in handovers" :key="h.kind + h.id"><td><button class="text-button" @click="emit('openWork', h.workId)">{{ h.workNumber }}</button><small>{{ h.title }}</small></td><td>{{ { work: '工作项审批人', deadline: '改期申请', acceptance: '验收' }[h.kind] }}</td><td>{{ h.approverName || '—' }}</td><td>{{ h.reason }}</td><td><button v-if="h.suggested" class="text-button" :disabled="working" @click="transfer(h, h.suggested)">移交给 {{ h.suggestedName }}</button><span v-else class="muted">请先配置汇报关系或兜底审批人</span></td></tr></tbody></table></div>
      </template>
    </section>
    <WorkItemList v-else-if="tab === 'work'" :project="project" :members="members.filter(m => !m.leftAt)" :user-id="userId" :refresh-key="refreshKey + localRefresh" @open="id => emit('openWork', id)" @notify="(m, e) => emit('notify', m, e)" @changed="localRefresh++" />
    <section v-else-if="tab === 'members'">
      <div class="section-heading"><div><p>项目内上级覆盖全局直属上级；审批人按“项目内上级 → 全局直属上级 → 项目负责人 → 兜底审批人”解析，审批人不能是申请人本人。</p></div><button v-if="caps['project.members.manage'] && !readOnly && !editingMembers" class="primary" @click="editMembers">维护成员</button></div>
      <div v-if="!editingMembers" class="panel table-wrap"><table><thead><tr><th>成员</th><th>身份</th><th>项目内上级</th><th>有效上级</th><th>审批人</th><th>加入 / 退出</th></tr></thead><tbody><tr v-for="m in members" :key="m.userId" :class="{ muted: !!m.leftAt }"><td>{{ m.name }}<small v-if="!m.active" class="inline-error">账号非有效</small></td><td>{{ memberKindLabels[m.memberKind] }}</td><td>{{ m.managerId ? members.find(x => x.userId === m.managerId)?.name || m.managerId : '—' }}</td><td>{{ m.effectiveName || '—' }}</td><td>{{ m.leftAt ? '—' : m.approverName || '待配置' }}</td><td>{{ time(m.joinedAt) }}<small v-if="m.leftAt">退出 {{ time(m.leftAt) }}</small></td></tr></tbody></table></div>
      <div v-else class="ps-card">
        <div class="ps-card-head"><h3>维护成员</h3><p>移出成员前需先移交其未完成工作项与待办审批；成员身份不会自动授予系统能力。</p></div>
        <div class="pm-table">
          <div class="pm-row pm-head"><span>成员</span><span>项目身份</span><span>项目内上级</span><span></span></div>
          <div v-for="(m, i) in memberDraft" :key="m.userId" class="pm-row">
            <span class="pm-name"><span class="pm-avatar">{{ nameOf(m.userId).slice(0, 1) }}</span>{{ nameOf(m.userId) }}</span>
            <select v-model="m.memberKind" :disabled="m.userId === project.ownerId" aria-label="项目身份"><option v-if="m.userId === project.ownerId" value="owner">负责人</option><option value="developer">研发</option><option value="observer">观察</option></select>
            <select v-model="m.managerId" aria-label="项目内上级"><option value="">沿用全局上级</option><option v-for="o in memberDraft.filter(x => x.userId !== m.userId)" :key="o.userId" :value="o.userId">{{ nameOf(o.userId) }}</option></select>
            <button v-if="m.userId !== project.ownerId" type="button" class="icon-button" title="移出" aria-label="移出成员" @click="memberDraft.splice(i, 1)"><Icon name="trash" :size="15" /></button><span v-else></span>
          </div>
        </div>
        <div class="pm-add"><select v-model="addUserId" aria-label="选择账号"><option value="">选择要加入的账号</option><option v-for="u in userOptions.filter(u => !memberDraft.some(m => m.userId === u.id))" :key="u.id" :value="u.id">{{ u.name }}（{{ u.username }}）</option></select><button type="button" class="secondary" :disabled="!addUserId" @click="addMember"><Icon name="plus" :size="14" />加入</button></div>
        <div class="ps-actions"><button type="button" class="secondary" @click="editingMembers = false">取消</button><button type="button" class="primary" :disabled="working" @click="saveMembers">保存成员</button></div>
      </div>
    </section>
    <section v-else-if="tab === 'progress'">
      <p v-if="consistency && !consistency.consistent" class="pj-error">重新计算校验不一致：记录进度 {{ formatBp(consistency.currentBp) }}，按流水计算 {{ formatBp(consistency.recalculatedBp) }}。系统不会自动纠正，请联系管理员核对。</p>
      <p v-else-if="consistency" class="muted">重新计算校验一致：初始进度 + 全部流水 = {{ formatBp(consistency.currentBp) }}</p>
      <div class="panel table-wrap"><table><thead><tr><th>时间</th><th>类型</th><th>工作项</th><th>变更</th><th>前 → 后</th><th>原因 / 说明</th><th>操作人</th></tr></thead><tbody><tr v-for="e in entries" :key="e.id"><td>{{ time(e.createdAt) }}</td><td>{{ progressKindLabels[e.kind] }}<small v-if="e.reversed">已冲回</small></td><td><button v-if="e.workId" class="text-button" @click="emit('openWork', e.workId)">{{ e.workKey }}</button><small>{{ e.workTitle }}</small></td><td :class="{ 'inline-error': e.deltaBp < 0 }">{{ e.deltaBp >= 0 ? '+' : '' }}{{ formatBp(e.deltaBp) }}</td><td>{{ formatBp(e.beforeBp) }} → {{ formatBp(e.afterBp) }}</td><td>{{ e.reason }}</td><td>{{ e.actorName }}</td></tr></tbody></table></div>
      <p v-if="!entries.length" class="muted">暂无进度流水</p>
      <Pagination v-if="entryTotal > entryPageSize" v-model:page="entryPage" v-model:page-size="entryPageSize" :total="entryTotal" label="流水" />
    </section>
    <section v-else-if="tab === 'settings' && settings.policy" class="ps">
      <div v-if="settingsLockReason" class="ps-lock"><Icon name="lock" :size="15" /><span>{{ settingsLockReason }}</span></div>
      <form @submit.prevent="saveSettings">
        <fieldset class="ps-fieldset" :disabled="!settingsEditable || working">
          <div class="ps-card">
            <div class="ps-card-head"><h3>基本信息</h3><p>项目名称、简介与计划周期。</p></div>
            <div class="ps-grid">
              <label class="pj-field"><span class="pj-field-label">项目名称<em>*</em></span><input v-model.trim="settings.name" maxlength="100" required /></label>
              <label class="pj-field"><span class="pj-field-label">项目状态</span><select v-model="settings.status" :disabled="!['not_started','in_progress','paused'].includes(project.status)"><option value="not_started">未开始</option><option value="in_progress">进行中</option><option value="paused">暂停</option><option v-if="project.status === 'pending_close'" value="pending_close">待结项</option><option v-if="project.status === 'closed'" value="closed">已结项</option></select><small class="pj-field-hint">{{ statusHints[settings.status] }}</small></label>
              <label class="pj-field"><span class="pj-field-label">开始日期</span><input v-model="settings.startDate" type="date" :max="settings.endDate || undefined" /></label>
              <label class="pj-field"><span class="pj-field-label">结束日期<em>*</em></span><input v-model="settings.endDate" type="date" :min="settings.startDate || undefined" required /><small class="pj-field-hint">修改结束日期不会改动已有工作项的截止时间。</small></label>
              <label class="pj-field span-2"><span class="pj-field-label">项目简介<span class="pj-field-count">{{ settings.description.length }}/2000</span></span><textarea v-model="settings.description" rows="3" maxlength="2000" placeholder="一句话说明项目目标与范围" /></label>
            </div>
            <dl class="ps-facts">
              <div><dt>项目编码</dt><dd><code>{{ project.code }}</code></dd></div>
              <div><dt>时区</dt><dd>{{ project.timezone }}</dd></div>
              <div><dt>初始进度</dt><dd>{{ formatBp(project.initialBp) }}<small>创建后不可修改</small></dd></div>
              <div><dt>创建</dt><dd>{{ project.createdByName }} · {{ time(project.createdAt) }}</dd></div>
            </dl>
          </div>

          <div class="ps-card">
            <div class="ps-card-head"><h3>负责人与审批</h3><p>审批人按“项目内上级 → 全局直属上级 → 项目负责人 → 兜底审批人”解析，不能是申请人本人。</p></div>
            <div class="ps-grid">
              <label class="pj-field"><span class="pj-field-label">项目负责人</span><select v-model="settings.ownerId" :disabled="!caps['project.members.manage']"><option v-for="m in members.filter(x => !x.leftAt)" :key="m.userId" :value="m.userId">{{ m.name }}</option></select><small class="pj-field-hint">{{ caps['project.members.manage'] ? '只能从项目成员中选择，保存前会再次确认移交。' : '移交负责人需要项目成员管理权限。' }}</small></label>
              <label class="pj-field"><span class="pj-field-label">兜底审批人</span><select v-model="settings.fallbackApproverId"><option value="">不设置</option><option v-for="u in userOptions" :key="u.id" :value="u.id">{{ u.name }}</option><option v-if="settings.fallbackApproverId && !userOptions.some(u => u.id === settings.fallbackApproverId)" :value="settings.fallbackApproverId">{{ project.fallbackApproverName }}</option></select><small class="pj-field-hint">负责人本人的工作通常由兜底审批人审批。</small></label>
            </div>
            <label class="pj-toggle-row">
              <span><strong>新建工作项默认需要验收</strong><small>开启后，完成提交需经审批人验收才计入进度；只影响之后新建的工作项。</small></span>
              <span class="pj-switch"><input v-model="settings.acceptanceEnabled" type="checkbox" role="switch" /><span class="pj-switch-track"><span></span></span></span>
            </label>
          </div>

          <div class="ps-card">
            <div class="ps-card-head"><h3>提醒规则</h3><p>按项目时区 {{ project.timezone }} 计算，同时作用于站内通知与已订阅的外部渠道。</p></div>
            <div class="ps-grid three">
              <label class="pj-field"><span class="pj-field-label">提前提醒</span><span class="pj-suffix"><input v-model.number="settings.policy.advanceHours" type="number" min="0" max="720" /><span>小时</span></span><small class="pj-field-hint">填 0 不做提前提醒。</small></label>
              <label class="pj-field"><span class="pj-field-label">每日提醒时刻</span><input v-model="settings.policy.dailyTime" type="time" required /><small class="pj-field-hint">用于截止当天与逾期提醒。</small></label>
              <label class="pj-field"><span class="pj-field-label">逾期重复提醒</span><span class="pj-suffix"><span>每</span><input v-model.number="settings.policy.overdueEveryDays" type="number" min="0" max="30" /><span>天</span></span><small class="pj-field-hint">填 0 表示逾期后不再重复。</small></label>
              <div class="pj-field"><span class="pj-field-label">外部渠道免打扰</span><span class="pj-range"><input v-model="settings.policy.quietStart" type="time" required aria-label="免打扰开始" /><span>至</span><input v-model="settings.policy.quietEnd" type="time" required aria-label="免打扰结束" /></span><small class="pj-field-hint">期间产生的外部消息延后到结束时发送。</small></div>
            </div>
            <label class="pj-toggle-row">
              <span><strong>紧急事项不受免打扰限制</strong><small>优先级为“紧急”的工作项提醒立即发送到外部渠道。</small></span>
              <span class="pj-switch"><input v-model="settings.policy.urgentBypassQuiet" type="checkbox" role="switch" /><span class="pj-switch-track"><span></span></span></span>
            </label>
            <label class="pj-toggle-row warn">
              <span><strong>停止全部提醒</strong><small>临期、到期与逾期提醒都不再发送；保存时需要确认并记录审计。</small></span>
              <span class="pj-switch"><input v-model="settings.policy.paused" type="checkbox" role="switch" /><span class="pj-switch-track"><span></span></span></span>
            </label>
            <p class="ps-summary"><Icon name="bell" :size="14" /><span>{{ reminderSummary }}</span></p>
          </div>
        </fieldset>
        <footer v-if="settingsEditable" class="ps-savebar" :class="{ dirty: settingsDirty }">
          <span>{{ settingsDirty ? '有未保存的修改' : '已与保存的设置一致' }}</span>
          <button type="button" class="secondary" :disabled="!settingsDirty || working" @click="resetSettings">撤销修改</button>
          <button class="primary" :disabled="!settingsDirty || working">{{ working ? '保存中…' : '保存设置' }}</button>
        </footer>
      </form>

      <div class="ps-card ps-lifecycle">
        <div class="ps-card-head"><h3>项目生命周期</h3><p>当前：{{ project.archivedAt ? '已归档（只读）' : projectStatusLabels[project.status] }} · 进度 {{ formatBp(project.currentBp) }}</p></div>
        <div class="ps-life-row">
          <div><strong>结项</strong><small>要求进度为 100.00%，且没有未完成工作项、待处理改期与验收。</small></div>
          <button type="button" class="primary" :disabled="working || !caps['project.close'] || project.status !== 'pending_close' || readOnly" :title="project.status !== 'pending_close' ? '项目进入待结项后才能结项' : ''" @click="lifecycle('close')">结项</button>
        </div>
        <div class="ps-life-row">
          <div><strong>归档</strong><small>只允许已结项项目；归档后全部普通写入被拒绝，历史保留。</small></div>
          <button type="button" class="secondary" :disabled="working || !caps['project.archive'] || project.status !== 'closed' || readOnly" @click="lifecycle('archive')">归档</button>
        </div>
        <div class="ps-life-row">
          <div><strong>重新打开</strong><small>解除结项或归档，按当前进度恢复为进行中或待结项，需填写原因。</small></div>
          <button type="button" class="secondary" :disabled="working || !caps['project.reopen'] || (project.status !== 'closed' && !readOnly)" @click="lifecycle('reopen')">重新打开</button>
        </div>
      </div>
    </section>
  </template>

  <SpringModal :open="adjustOpen" :locked="working" @close="adjustOpen = false">
    <form v-if="project" class="modal" @submit.prevent="submitAdjust">
      <div class="modal-heading"><h2>人工纠正进度</h2><button type="button" class="icon-button" aria-label="关闭" @click="adjustOpen = false"><Icon name="close" /></button></div>
      <p v-if="adjustError" class="pj-error" role="alert">{{ adjustError }}</p>
      <label>目标进度（%，最多两位小数）<input v-model="adjust.target" inputmode="decimal" required /></label>
      <small v-if="adjust.target && adjustParsed.error" class="inline-error">{{ adjustParsed.error }}</small>
      <div v-if="adjustParsed.bp !== undefined" class="pj-compare"><span>当前进度</span><b>{{ formatBp(project.currentBp) }}</b><span>目标进度</span><b>{{ formatBp(adjustParsed.bp) }}</b><span>差额</span><b>{{ adjustParsed.bp - project.currentBp >= 0 ? '+' : '' }}{{ formatBp(adjustParsed.bp - project.currentBp) }}</b></div>
      <label>原因（必填）<textarea v-model="adjust.reason" rows="2" maxlength="2000" required /></label>
      <p class="muted">差额由后端按最新值计算并记录流水；目标进度不得低于尚有效的工作项贡献之和。</p>
      <div class="modal-footer"><button type="button" class="secondary" @click="adjustOpen = false">取消</button><button class="primary" :disabled="working || !!adjustParsed.error">确认纠正</button></div>
    </form>
  </SpringModal>
</template>
