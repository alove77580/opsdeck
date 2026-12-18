<script setup lang="ts">
import { desktopConfirm } from './desktopDialogs'

// 作者：Lethe；创建日期：2026-11-09。
// 工作项详情：基本信息、完成贡献、评论附件、时间线、截止时间变更历史。
// 完成、冲回、改期、取消等在确认前展示前后值；每次确认生成一个幂等键，重试复用同一键。
import { computed, reactive, ref, watch } from 'vue'
import Icon from './Icon.vue'
import WorkProjectTag from './WorkProjectTag.vue'
import WorkProjectNameInput from './WorkProjectNameInput.vue'
import SpringModal from './SpringModal.vue'
import MarkdownAttachmentPreview from './MarkdownAttachmentPreview.vue'
import { api, idempotencyKey, patchJSON, post, postOnce, putJSON } from './api'
import { actionLabel, describeTimeline, type TimelineItem } from './auditActions'
import { approvalStatusLabels, formatBp, isoToLocalInput, localInputToISO, parsePercent, priorityLabels, shortTime, time, workStatusLabels, type Acceptance, type DeadlineChange, type Project, type ProjectMember, type WorkItem } from './projects'

const props = defineProps<{ workId: string; open: boolean; userId: string }>()
const emit = defineEmits<{ close: []; closed: []; changed: []; notify: [message: string, error?: boolean] }>()
const item = ref<WorkItem | null>(null)
const project = ref<Project | null>(null)
const members = ref<ProjectMember[]>([])
const comments = ref<{ id: string; body: string; authorName: string; hidden: boolean; createdAt: string }[]>([])
const attachments = ref<{ id: string; originalName: string; size: number; uploaderId: string; uploaderName: string; createdAt: string }[]>([])
const timeline = ref<TimelineItem[]>([])
const history = ref<{ deadlines: DeadlineChange[]; acceptances: Acceptance[] }>({ deadlines: [], acceptances: [] })
const tab = ref<'comments' | 'timeline' | 'history'>('comments')
const error = ref('')
const conflict = ref('')
const working = ref(false)
let generation = 0

async function load() {
  const current = ++generation
  error.value = ''
  try {
    const x = await api<WorkItem>(`/api/work-items/${props.workId}`)
    if (current !== generation) return
    item.value = x
    const [p, m, c, a, t, h] = await Promise.all([
      api<{ project: Project }>(`/api/projects/${x.projectId}`), api<{ members: ProjectMember[] }>(`/api/projects/${x.projectId}/members`),
      api<typeof comments.value>(`/api/work-items/${x.id}/comments`), api<typeof attachments.value>(`/api/work-items/${x.id}/attachments`),
      api<typeof timeline.value>(`/api/work-items/${x.id}/timeline`), api<typeof history.value>(`/api/work-items/${x.id}/deadline-history`),
    ])
    if (current !== generation) return
    project.value = p.project; members.value = m.members.filter(mm => !mm.leftAt); comments.value = c; attachments.value = a; timeline.value = t; history.value = h
  } catch (e) { if (current === generation) { item.value = null; error.value = (e as Error).message } }
}
watch(() => [props.workId, props.open], () => { if (props.open && props.workId) void load() }, { immediate: true })

const caps = computed(() => item.value?.capabilities || {})
const remaining = computed(() => project.value ? 10000 - project.value.currentBp : 0)
const projectReadOnly = computed(() => !!project.value?.archivedAt || project.value?.status === 'closed')

// 统一动作弹窗：每次打开生成新的幂等键，失败后重试沿用同一键，避免重复计入。
type ActionKind = 'complete' | 'block' | 'reopen' | 'cancel' | 'restore' | 'assign' | 'deadline' | 'override' | 'approver' | 'edit' | 'collaborators' | 'decideAcceptance'
const action = ref<ActionKind | null>(null)
const actionOpen = ref(false)
const actionKey = ref('')
const form = reactive({ contribution: '', note: '', zeroReason: '', reason: '', impact: '', assigneeId: '', deadline: '', approverId: '', workProjectName: '', title: '', description: '', priority: 'normal', collaborators: [] as string[], approve: true, confirmed: false })
const contribution = computed(() => parsePercent(form.contribution))
function openAction(kind: ActionKind, preset: Partial<typeof form> = {}) {
  if (!item.value) return
  conflict.value = ''
  Object.assign(form, { contribution: '', note: '', zeroReason: '', reason: '', impact: '', assigneeId: '', deadline: isoToLocalInput(item.value.deadlineAt), approverId: '', workProjectName: item.value.workProjectName || '', title: item.value.title, description: item.value.description, priority: item.value.priority, collaborators: item.value.collaborators.map(c => c.id), approve: true, confirmed: false }, preset)
  action.value = kind
  actionKey.value = idempotencyKey()
  actionOpen.value = true
}
const titles: Record<ActionKind, string> = { complete: '提交完成', block: '标记阻塞', reopen: '重新打开', cancel: '取消工作项', restore: '恢复工作项', assign: '转交负责人', deadline: '申请调整截止时间', override: '管理员例外改期', approver: '移交审批人', edit: '编辑工作项', collaborators: '协作人', decideAcceptance: '验收' }

async function submitAction() {
  const x = item.value
  if (!x || !action.value || working.value) return
  working.value = true
  conflict.value = ''
  const v = x.version
  try {
    switch (action.value) {
      case 'complete': {
        if (contribution.value.error) throw new Error(contribution.value.error)
        await postOnce(`/api/work-items/${x.id}/complete`, { contributionBp: contribution.value.bp, note: form.note, zeroReason: form.zeroReason, expectedVersion: v }, actionKey.value)
        break
      }
      case 'block': await post(`/api/work-items/${x.id}/transition`, { to: 'blocked', reason: form.reason, expectedVersion: v }); break
      case 'reopen': await postOnce(`/api/work-items/${x.id}/reopen`, { reason: form.reason, expectedVersion: v }, actionKey.value); break
      case 'cancel': await postOnce(`/api/work-items/${x.id}/cancel`, { reason: form.reason, expectedVersion: v }, actionKey.value); break
      case 'restore': await post(`/api/work-items/${x.id}/restore`, { reason: form.reason, expectedVersion: v }); break
      case 'assign': await post(`/api/work-items/${x.id}/assign`, { assigneeId: form.assigneeId, reason: form.reason, expectedVersion: v }); break
      case 'deadline': await postOnce(`/api/work-items/${x.id}/deadline-requests`, { newDeadlineAt: localInputToISO(form.deadline), reason: form.reason, impact: form.impact, expectedVersion: v }, actionKey.value); break
      case 'override': await postOnce(`/api/work-items/${x.id}/deadline-override`, { newDeadlineAt: localInputToISO(form.deadline), reason: form.reason, confirmed: form.confirmed, expectedVersion: v }, actionKey.value); break
      case 'approver': await post(`/api/work-items/${x.id}/approver-transfer`, { approverId: form.approverId, reason: form.reason, expectedVersion: v }); break
      case 'edit': await patchJSON(`/api/work-items/${x.id}`, { workProjectName: form.workProjectName.trim(), title: form.title, description: form.description, priority: form.priority, expectedVersion: v }); break
      case 'collaborators': await putJSON(`/api/work-items/${x.id}/collaborators`, { userIds: form.collaborators, expectedVersion: v }); break
      case 'decideAcceptance': {
        const acc = x.pendingAcceptance!
        await postOnce(`/api/work-acceptances/${acc.id}/decision`, { approve: form.approve, reason: form.reason, expectedVersion: acc.version }, actionKey.value)
        break
      }
    }
    actionOpen.value = false
    emit('notify', `操作成功：${titles[action.value]}`)
    emit('changed')
    await load()
  } catch (e) {
    // 并发冲突与进度额度不足在弹窗内展示最新状态，不自动替用户改值。
    conflict.value = (e as Error).message
    await load()
  } finally { working.value = false }
}

async function quick(path: string, body: unknown, message: string) {
  if (working.value) return
  working.value = true
  try { await post(path, body); emit('notify', message); emit('changed'); await load() }
  catch (e) { emit('notify', (e as Error).message, true); await load() }
  finally { working.value = false }
}
const start = () => item.value && quick(`/api/work-items/${item.value.id}/transition`, { to: 'in_progress', expectedVersion: item.value.version }, '已开始')
const withdrawAcceptance = () => item.value?.pendingAcceptance && quick(`/api/work-acceptances/${item.value.pendingAcceptance.id}/withdraw`, { expectedVersion: item.value.pendingAcceptance.version }, '已撤回验收，可重新填写')
const withdrawDeadline = () => item.value?.pendingDeadline && quick(`/api/deadline-requests/${item.value.pendingDeadline.id}/withdraw`, { expectedVersion: item.value.pendingDeadline.version }, '已撤回改期申请')

const commentText = ref('')
async function addComment() {
  if (!item.value || !commentText.value.trim()) return
  await quick(`/api/work-items/${item.value.id}/comments`, { body: commentText.value }, '评论已发布')
  commentText.value = ''
}
const markdownAttachment = ref<{ id: string; originalName: string } | null>(null)
watch(() => [props.open, props.workId], () => { markdownAttachment.value = null })
const isMarkdown = (name: string) => /\.md$/i.test(name)
const uploading = ref(false)
async function upload(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  if (!file || !item.value) return
  uploading.value = true
  try {
    const data = new FormData()
    data.append('file', file)
    await api(`/api/work-items/${item.value.id}/attachments`, { method: 'POST', body: data })
    emit('notify', '附件已上传')
    await load()
  } catch (e) { emit('notify', (e as Error).message, true) }
  finally { uploading.value = false; input.value = '' }
}
async function removeAttachment(id: string) {
  if (!(await desktopConfirm('移除该附件？移除后其他成员不可再下载，审计记录保留。'))) return
  try { await api(`/api/work-attachments/${id}`, { method: 'DELETE' }); await load() } catch (e) { emit('notify', (e as Error).message, true) }
}
const bytes = (n: number) => n < 1024 ? `${n} B` : n < 1 << 20 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(1)} MB`
const memberName = (id: string) => members.value.find(m => m.userId === id)?.name || id
const otherMembers = computed(() => members.value.filter(m => m.userId !== item.value?.assigneeId && m.active))
const isAssignee = computed(() => item.value?.assigneeId === props.userId)
const deadlineDateOnlyHint = computed(() => form.deadline ? `将以 ${new Date(form.deadline).toLocaleString('zh-CN', { hour12: false })}（浏览器本地时间）提交` : '')
</script>

<template>
  <SpringModal :open="open" :locked="working" @close="emit('close')" @closed="emit('closed')">
    <div class="modal large">
      <div class="modal-heading"><h2>{{ item ? `${item.key} ${item.title}` : '工作项' }}</h2><button type="button" class="icon-button" aria-label="关闭" @click="emit('close')"><Icon name="close" /></button></div>
      <p v-if="error" class="pj-error" role="alert">{{ error }}</p>
      <template v-if="item">
        <p v-if="projectReadOnly" class="pj-warning">项目{{ project?.archivedAt ? '已归档' : '已结项' }}，工作项只读。</p>
        <p v-if="!item.approverId && !['done','cancelled'].includes(item.status)" class="pj-warning">该工作项暂无可用审批人：改期申请与验收提交将被拒绝，请联系项目负责人移交审批人。</p>
        <div class="pj-detail-grid">
          <div><span>状态</span><b><span :class="['badge', item.status]">{{ workStatusLabels[item.status] }}</span> <span v-if="item.overdue" class="badge overdue">已逾期</span></b></div>
          <div><span>项目名称</span><WorkProjectTag :name="item.workProjectName" /></div>
          <div><span>所属项目</span>{{ item.projectName }}</div>
          <div><span>类型 / 优先级</span><span class="pj-inline">{{ item.typeName }}<span :class="['badge', item.priority]">{{ priorityLabels[item.priority] }}</span></span></div>
          <div><span>负责人</span>{{ item.assigneeName }}</div>
          <div><span>协作人</span>{{ item.collaborators.map(c => c.name).join('、') || '—' }}</div>
          <div><span>审批人</span>{{ item.approverName || '待配置' }}</div>
          <div><span>截止时间（版本 {{ item.deadlineVersion }}）</span>{{ time(item.deadlineAt) }}</div>
          <div><span>验收模式</span>{{ item.acceptanceEnabled ? '需要验收' : '直接完成' }}</div>
          <div><span>创建人</span>{{ item.createdByName }} · {{ shortTime(item.createdAt) }}</div>
          <div v-if="item.status === 'done'"><span>完成贡献</span>{{ item.contributionBp !== undefined ? '+' + formatBp(item.contributionBp) : '—' }} · {{ time(item.completedAt) }}</div>
          <div v-if="item.completedDeadlineAt"><span>完成时有效截止</span>{{ time(item.completedDeadlineAt) }}</div>
        </div>
        <p v-if="item.blockedReason" class="pj-warning">阻塞原因：{{ item.blockedReason }}</p>
        <p v-if="item.statusReason" class="muted">最近原因：{{ item.statusReason }}</p>
        <pre class="pj-text">{{ item.description || '（无描述）' }}</pre>
        <div v-if="item.pendingAcceptance" class="pj-warning">待验收：拟增加 {{ formatBp(item.pendingAcceptance.proposedBp) }}，验收人 {{ item.pendingAcceptance.approverName }}。完成说明：{{ item.pendingAcceptance.note }}</div>
        <div v-if="item.pendingDeadline" class="pj-warning">改期待审批：{{ time(item.pendingDeadline.oldDeadlineAt) }} → {{ time(item.pendingDeadline.newDeadlineAt) }}，审批人 {{ item.pendingDeadline.approverName }}。审批期间原截止时间继续有效。</div>
        <div v-if="!projectReadOnly" class="pj-actions">
          <button v-if="item.status === 'todo' && caps['work.transition']" class="primary" :disabled="working" @click="start">开始</button>
          <button v-if="item.status === 'blocked' && caps['work.transition']" class="primary" :disabled="working" @click="start">恢复进行中</button>
          <button v-if="item.status === 'in_progress' && caps['work.complete']" class="primary" :disabled="working" @click="openAction('complete')">{{ item.acceptanceEnabled ? '提交验收' : '完成' }}</button>
          <button v-if="item.status === 'in_progress' && caps['work.transition']" class="secondary" :disabled="working" @click="openAction('block')">标记阻塞</button>
          <button v-if="item.pendingAcceptance && item.pendingAcceptance.submitterId === userId" class="secondary" :disabled="working" @click="withdrawAcceptance">撤回验收</button>
          <button v-if="item.pendingAcceptance && item.pendingAcceptance.approverId === userId && item.pendingAcceptance.submitterId !== userId" class="primary" :disabled="working" @click="openAction('decideAcceptance')">处理验收</button>
          <button v-if="item.status === 'done' && caps['work.reopen']" class="secondary" :disabled="working" @click="openAction('reopen')">重新打开</button>
          <button v-if="!['cancelled','pending_acceptance'].includes(item.status) && caps['work.cancel']" class="secondary" :disabled="working" @click="openAction('cancel')">取消</button>
          <button v-if="item.status === 'cancelled' && caps['work.cancel']" class="secondary" :disabled="working" @click="openAction('restore')">恢复为待开始</button>
          <button v-if="!['done','cancelled'].includes(item.status) && caps['work.edit']" class="secondary" :disabled="working" @click="openAction('edit')">编辑</button>
          <button v-if="!['done','cancelled'].includes(item.status) && caps['work.edit']" class="secondary" :disabled="working" @click="openAction('collaborators')">协作人</button>
          <button v-if="!['done','cancelled','pending_acceptance'].includes(item.status) && caps['work.assign']" class="secondary" :disabled="working" @click="openAction('assign')">转交</button>
          <button v-if="!['done','cancelled'].includes(item.status) && isAssignee && caps['work.deadline.request'] && !item.pendingDeadline" class="secondary" :disabled="working" @click="openAction('deadline')">申请改期</button>
          <button v-if="item.pendingDeadline && item.pendingDeadline.requesterId === userId" class="secondary" :disabled="working" @click="withdrawDeadline">撤回改期申请</button>
          <button v-if="!['done','cancelled'].includes(item.status) && caps['work.deadline.override']" class="secondary" :disabled="working" @click="openAction('override')">例外改期</button>
          <button v-if="!['done','cancelled'].includes(item.status) && caps['project.members.manage']" class="secondary" :disabled="working" @click="openAction('approver')">移交审批人</button>
        </div>
        <div class="container-tabs" role="tablist"><button role="tab" :aria-selected="tab === 'comments'" @click="tab = 'comments'">评论与附件</button><button role="tab" :aria-selected="tab === 'timeline'" @click="tab = 'timeline'">时间线</button><button role="tab" :aria-selected="tab === 'history'" @click="tab = 'history'">截止与验收历史</button></div>
        <section v-if="tab === 'comments'">
          <div v-for="c in comments" :key="c.id" class="pj-comment"><small>{{ c.authorName }} · {{ time(c.createdAt) }}</small><span class="pj-text">{{ c.hidden ? '（评论已被隐藏）' : c.body }}</span></div>
          <p v-if="!comments.length" class="muted">暂无评论</p>
          <form v-if="caps['work.comment'] && !projectReadOnly" class="pj-inline" @submit.prevent="addComment"><textarea v-model="commentText" rows="2" maxlength="5000" placeholder="输入评论（纯文本）" style="flex:1" /><button class="secondary" :disabled="working || !commentText.trim()">发布</button></form>
          <h4>附件（单个最大 20 MiB，最多 20 个；图片、PDF、Markdown（.md）、TXT/LOG、DOCX/XLSX）</h4>
          <ul class="pj-timeline"><li v-for="f in attachments" :key="f.id"><span><button v-if="isMarkdown(f.originalName)" type="button" class="text-button" @click="markdownAttachment = f">{{ f.originalName }} · 在线阅读</button><a v-else :href="`/api/work-attachments/${f.id}`" download>{{ f.originalName }}</a> · {{ bytes(f.size) }} · {{ f.uploaderName }} · {{ shortTime(f.createdAt) }} <button v-if="caps['work.attachment'] && !projectReadOnly && (f.uploaderId === userId || caps['work.edit'])" class="text-button" @click="removeAttachment(f.id)">移除</button></span></li></ul>
          <p v-if="!attachments.length" class="muted">暂无附件</p>
          <label v-if="caps['work.attachment'] && !projectReadOnly" class="secondary" style="display:inline-flex;width:auto;cursor:pointer"><input type="file" hidden accept=".md,.png,.jpg,.jpeg,.gif,.webp,.pdf,.txt,.log,.docx,.xlsx" :disabled="uploading" @change="upload" />{{ uploading ? '上传中…' : '上传附件' }}</label>
        </section>
        <section v-else-if="tab === 'timeline'"><ul class="pj-timeline"><li v-for="t in timeline" :key="t.kind + t.id" :class="'tl-' + t.kind"><time>{{ time(t.at) }}</time><span><b>{{ t.actorName }}</b> · {{ actionLabel(t.action) }}</span><span v-if="describeTimeline(t).change" class="pj-tl-change">{{ describeTimeline(t).change }}</span><span v-if="t.text" class="pj-tl-reason">{{ t.kind === 'comment' ? t.text : '原因：' + t.text }}</span></li></ul><p v-if="!timeline.length" class="muted">暂无记录</p></section>
        <section v-else>
          <h4>截止时间变更</h4>
          <div class="table-wrap"><table><thead><tr><th>类型</th><th>原时间 → 目标时间</th><th>申请人 / 审批人</th><th>原因</th><th>结果</th></tr></thead><tbody><tr v-for="d in history.deadlines" :key="d.id"><td>{{ d.kind === 'override' ? '例外改期' : '改期申请' }}<small v-if="d.exceedsProjectEnd" class="inline-error">超过项目结束日期</small></td><td>{{ shortTime(d.oldDeadlineAt) }} → {{ shortTime(d.newDeadlineAt) }}</td><td>{{ d.requesterName }}<small>{{ d.approverName || d.decidedByName }}</small></td><td>{{ d.reason }}<small v-if="d.impact">影响：{{ d.impact }}</small></td><td><span :class="['badge', d.status]">{{ approvalStatusLabels[d.status] }}</span><small>{{ d.decisionReason }}</small></td></tr></tbody></table></div>
          <p v-if="!history.deadlines.length" class="muted">截止时间从未变更</p>
          <h4>验收记录</h4>
          <div class="table-wrap"><table><thead><tr><th>批次</th><th>拟贡献</th><th>提交人 / 验收人</th><th>结果</th></tr></thead><tbody><tr v-for="a in history.acceptances" :key="a.id"><td>{{ a.cycle }}</td><td>{{ formatBp(a.proposedBp) }}</td><td>{{ a.submitterName }}<small>{{ a.approverName }}</small></td><td><span :class="['badge', a.status]">{{ approvalStatusLabels[a.status] }}</span><small>{{ a.decisionReason }}</small></td></tr></tbody></table></div>
        </section>
      </template>
    </div>
  </SpringModal>

  <SpringModal :open="actionOpen" :locked="working" :priority="true" @close="actionOpen = false" @closed="action = null">
    <form v-if="action && item" class="modal" @submit.prevent="submitAction">
      <div class="modal-heading"><h2>{{ titles[action] }}</h2><button type="button" class="icon-button" aria-label="关闭" @click="actionOpen = false"><Icon name="close" /></button></div>
      <p v-if="conflict" class="pj-error" role="alert">{{ conflict }}</p>
      <template v-if="action === 'complete'">
        <label>本次增加的百分点（必填，最多两位小数，没有默认值）<input v-model="form.contribution" inputmode="decimal" placeholder="例如 0.01 表示增加 0.01 个百分点" required /></label>
        <small v-if="form.contribution && contribution.error" class="inline-error">{{ contribution.error }}</small>
        <div v-if="project && contribution.bp !== undefined" class="pj-compare"><span>当前项目进度</span><b>{{ formatBp(project.currentBp) }}</b><span>本次{{ item.acceptanceEnabled ? '拟' : '' }}增加</span><b>+{{ formatBp(contribution.bp) }}</b><span>{{ item.acceptanceEnabled ? '验收通过后' : '完成后' }}</span><b :class="{ 'inline-error': contribution.bp > remaining }">{{ formatBp(project.currentBp + contribution.bp) }}</b><span>剩余额度</span><b>{{ formatBp(remaining) }}</b></div>
        <p v-if="contribution.bp !== undefined && contribution.bp > remaining" class="inline-error">超过剩余额度，提交会被拒绝，请修改填写值。</p>
        <label v-if="contribution.bp === 0">不增加进度的原因（必填）<textarea v-model="form.zeroReason" rows="2" maxlength="2000" required /></label>
        <label>完成说明（必填）<textarea v-model="form.note" rows="3" maxlength="2000" required /></label>
        <p class="muted">{{ item.acceptanceEnabled ? `提交后进入待验收，由 ${item.approverName || '审批人'} 验收；通过后才计入项目进度。` : '确认后立即计入项目进度并记录流水，已完成贡献不可直接编辑。' }}</p>
      </template>
      <template v-else-if="action === 'decideAcceptance' && item.pendingAcceptance">
        <div class="pj-compare"><span>提交人</span><b>{{ item.pendingAcceptance.submitterName }}</b><span>拟增加</span><b>{{ formatBp(item.pendingAcceptance.proposedBp) }}</b><span>当前进度</span><b>{{ formatBp(project?.currentBp || 0) }}</b><span>通过后</span><b>{{ formatBp((project?.currentBp || 0) + item.pendingAcceptance.proposedBp) }}</b></div>
        <p class="muted">验收人不能修改提交值；额度不足时将保持待验收，由研发撤回重填。</p>
        <div class="pj-inline"><label class="checkbox"><input v-model="form.approve" type="radio" :value="true" />通过</label><label class="checkbox"><input v-model="form.approve" type="radio" :value="false" />退回</label></div>
        <label>{{ form.approve ? '意见（可选）' : '退回原因（必填）' }}<textarea v-model="form.reason" rows="2" maxlength="2000" :required="!form.approve" /></label>
      </template>
      <template v-else-if="action === 'reopen'">
        <div class="pj-compare"><span>将冲回贡献</span><b>{{ item.contributionBp !== undefined ? '-' + formatBp(item.contributionBp) : '—' }}</b><span>当前项目进度</span><b>{{ formatBp(project?.currentBp || 0) }}</b><span>冲回后</span><b>{{ formatBp((project?.currentBp || 0) - (item.contributionBp || 0)) }}</b></div>
        <label>重新打开原因（必填）<textarea v-model="form.reason" rows="2" maxlength="2000" required /></label>
      </template>
      <template v-else-if="action === 'cancel'">
        <div v-if="item.status === 'done'" class="pj-compare"><span>将先冲回贡献</span><b>-{{ formatBp(item.contributionBp || 0) }}</b><span>冲回后进度</span><b>{{ formatBp((project?.currentBp || 0) - (item.contributionBp || 0)) }}</b></div>
        <label>取消原因（必填）<textarea v-model="form.reason" rows="2" maxlength="2000" required /></label>
        <p class="muted">取消用于保留证据，不会物理删除；待处理的改期申请会自动失效。</p>
      </template>
      <template v-else-if="action === 'restore' || action === 'block'">
        <label>{{ action === 'block' ? '阻塞原因（必填）' : '恢复原因（必填）' }}<textarea v-model="form.reason" rows="2" maxlength="2000" required /></label>
        <p v-if="action === 'restore'" class="muted">恢复为待开始，不恢复原贡献。</p>
      </template>
      <template v-else-if="action === 'assign'">
        <label>新负责人<select v-model="form.assigneeId" required><option value="" disabled>请选择项目成员</option><option v-for="m in otherMembers" :key="m.userId" :value="m.userId">{{ m.name }}</option></select></label>
        <label>说明（可选）<textarea v-model="form.reason" rows="2" maxlength="2000" /></label>
        <p class="muted">转交后原负责人的待审批改期申请失效，审批人按新负责人的汇报链重新确定。</p>
      </template>
      <template v-else-if="action === 'deadline' || action === 'override'">
        <div class="pj-compare"><span>当前截止</span><b>{{ time(item.deadlineAt) }}</b><span>目标截止</span><b>{{ form.deadline ? new Date(form.deadline).toLocaleString('zh-CN', { hour12: false }) : '—' }}</b></div>
        <label>目标截止时间（精确到分钟）<input v-model="form.deadline" type="datetime-local" required /></label>
        <small class="muted">{{ deadlineDateOnlyHint }}</small>
        <label>原因（必填）<textarea v-model="form.reason" rows="2" maxlength="2000" required /></label>
        <label v-if="action === 'deadline'">影响说明（可选）<textarea v-model="form.impact" rows="2" maxlength="2000" /></label>
        <label v-if="action === 'override'" class="checkbox"><input v-model="form.confirmed" type="checkbox" required /><span>我确认这是管理员例外改期，原待审批申请将失效并通知负责人、原审批人和项目负责人</span></label>
        <p v-if="action === 'deadline'" class="muted">提交后由 {{ item.approverName || '审批人' }} 审批，通过前原截止时间继续有效。</p>
      </template>
      <template v-else-if="action === 'approver'">
        <label>新审批人<select v-model="form.approverId" required><option value="" disabled>请选择</option><option v-for="m in members.filter(mm => mm.userId !== item!.assigneeId && mm.active)" :key="m.userId" :value="m.userId">{{ m.name }}</option></select></label>
        <label>移交原因（必填）<textarea v-model="form.reason" rows="2" maxlength="2000" required /></label>
      </template>
      <template v-else-if="action === 'edit'">
        <WorkProjectNameInput v-if="item" v-model="form.workProjectName" :project-id="item.projectId" />
        <label>标题<input v-model.trim="form.title" maxlength="200" required /></label>
        <label>优先级<select v-model="form.priority"><option v-for="(label, key) in priorityLabels" :key="key" :value="key">{{ label }}</option></select></label>
        <label>描述<textarea v-model="form.description" rows="6" maxlength="20000" /></label>
        <p class="muted">截止时间、负责人、审批人、贡献等受控字段需通过专用操作修改。</p>
      </template>
      <template v-else-if="action === 'collaborators'">
        <label v-for="m in otherMembers" :key="m.userId" class="checkbox"><input v-model="form.collaborators" type="checkbox" :value="m.userId" /><span>{{ memberName(m.userId) }}</span></label>
      </template>
      <div class="modal-footer"><button type="button" class="secondary" @click="actionOpen = false">取消</button><button class="primary" :disabled="working || (action === 'complete' && (!!contribution.error || (contribution.bp ?? 0) > remaining))">{{ working ? '提交中…' : '确认' }}</button></div>
    </form>
  </SpringModal>
  <MarkdownAttachmentPreview :attachment="markdownAttachment" :open="!!markdownAttachment && open" @close="markdownAttachment = null" />
</template>
