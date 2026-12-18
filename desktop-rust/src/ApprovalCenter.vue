<script setup lang="ts">
import { desktopConfirm } from './desktopDialogs'

// 作者：Lethe；创建日期：2026-11-09。
// 审批中心：待我审批、我发起的、我已处理；截止时间变更与工作项验收分类展示。
import { onMounted, reactive, ref, watch } from 'vue'
import Icon from './Icon.vue'
import SpringModal from './SpringModal.vue'
import { api, idempotencyKey, post, postOnce } from './api'
import { approvalStatusLabels, formatBp, shortTime, type Acceptance, type DeadlineChange } from './projects'

const props = defineProps<{ refreshKey: number }>()
const emit = defineEmits<{ open: [id: string]; notify: [message: string, error?: boolean]; changed: [] }>()
const box = ref<'todo' | 'mine' | 'done'>('todo')
const kind = ref<'' | 'deadline' | 'acceptance'>('')
const deadlines = ref<DeadlineChange[]>([])
const acceptances = ref<Acceptance[]>([])
const loading = ref(false)
const error = ref('')
let generation = 0
async function load() {
  const current = ++generation
  loading.value = true
  error.value = ''
  try {
    const result = await api<{ deadlines: DeadlineChange[]; acceptances: Acceptance[] }>(`/api/approvals?box=${box.value}&type=${kind.value}`)
    if (current !== generation) return
    deadlines.value = result.deadlines; acceptances.value = result.acceptances
  } catch (e) { if (current === generation) error.value = (e as Error).message }
  finally { if (current === generation) loading.value = false }
}
watch([box, kind, () => props.refreshKey], load)
onMounted(load)

const decision = reactive({ open: false, kind: '' as 'deadline' | 'acceptance', id: '', version: 0, approve: true, reason: '', key: '', summary: '', error: '' })
const working = ref(false)
function decide(k: 'deadline' | 'acceptance', item: DeadlineChange | Acceptance, approve: boolean) {
  const summary = k === 'deadline' ? `${(item as DeadlineChange).workKey}：${shortTime((item as DeadlineChange).oldDeadlineAt)} → ${shortTime((item as DeadlineChange).newDeadlineAt)}${(item as DeadlineChange).exceedsProjectEnd ? '（超过项目结束日期，通过需要项目管理权限）' : ''}` : `${(item as Acceptance).workKey}：拟增加 ${formatBp((item as Acceptance).proposedBp)}`
  Object.assign(decision, { open: true, kind: k, id: item.id, version: item.version, approve, reason: '', key: idempotencyKey(), summary, error: '' })
}
async function submit() {
  if (working.value) return
  working.value = true
  decision.error = ''
  try {
    const path = decision.kind === 'deadline' ? `/api/deadline-requests/${decision.id}/decision` : `/api/work-acceptances/${decision.id}/decision`
    await postOnce(path, { approve: decision.approve, reason: decision.reason, expectedVersion: decision.version }, decision.key)
    decision.open = false
    emit('notify', decision.approve ? '已通过' : '已驳回/退回')
    emit('changed')
    await load()
  } catch (e) { decision.error = (e as Error).message; await load() }
  finally { working.value = false }
}
async function withdraw(k: 'deadline' | 'acceptance', item: DeadlineChange | Acceptance) {
  if (!(await desktopConfirm('确认撤回该申请？'))) return
  try { await post(`/api/${k === 'deadline' ? 'deadline-requests' : 'work-acceptances'}/${item.id}/withdraw`, { expectedVersion: item.version }); emit('notify', '已撤回'); await load() }
  catch (e) { emit('notify', (e as Error).message, true) }
}
</script>

<template>
  <div class="section-heading"><div><h2>审批中心</h2><p>审批前后端会再次校验资格；撤权后即使按钮仍在也会被拒绝。</p></div><button class="secondary" :disabled="loading" @click="load">刷新</button></div>
  <div class="pj-toolbar">
    <div class="pj-view-toggle" role="group" aria-label="分类"><button type="button" :aria-pressed="box === 'todo'" @click="box = 'todo'">待我审批</button><button type="button" :aria-pressed="box === 'mine'" @click="box = 'mine'">我发起的</button><button type="button" :aria-pressed="box === 'done'" @click="box = 'done'">我已处理</button></div>
    <select v-model="kind" aria-label="类型"><option value="">全部类型</option><option value="deadline">截止时间变更</option><option value="acceptance">工作项验收</option></select>
  </div>
  <p v-if="error" class="pj-error" role="alert">{{ error }}</p>
  <template v-if="kind !== 'acceptance'">
    <h3>截止时间变更</h3>
    <div v-if="!deadlines.length" class="panel empty">暂无记录</div>
    <div v-else class="panel table-wrap"><table><thead><tr><th>工作项</th><th>原时间 → 目标时间</th><th>申请人 / 审批人</th><th>原因</th><th>状态</th><th class="approval-actions-cell">操作</th></tr></thead><tbody>
      <tr v-for="d in deadlines" :key="d.id"><td><button class="text-button" @click="emit('open', d.workId)">{{ d.workKey }}</button><small>{{ d.projectName }} · {{ d.workTitle }}</small></td><td>{{ shortTime(d.oldDeadlineAt) }} → {{ shortTime(d.newDeadlineAt) }}<small v-if="d.exceedsProjectEnd" class="inline-error">超过项目结束日期</small></td><td>{{ d.requesterName }}<small>{{ d.approverName }}</small></td><td>{{ d.reason }}<small v-if="d.impact">影响：{{ d.impact }}</small></td><td><span :class="['badge', d.status]">{{ approvalStatusLabels[d.status] }}</span><small>{{ d.decisionReason }}</small></td>
        <td class="approval-actions-cell"><div v-if="box === 'todo'" class="approval-actions" role="group" aria-label="审批操作"><button type="button" class="secondary approval-approve" :disabled="!d.canDecide" :title="d.canDecide ? '' : '您已失去审批资格，请联系项目负责人移交'" @click="decide('deadline', d, true)">通过</button><button type="button" class="secondary approval-reject" :disabled="!d.canDecide" @click="decide('deadline', d, false)">驳回</button></div><button v-else-if="box === 'mine' && d.status === 'pending'" class="text-button" @click="withdraw('deadline', d)">撤回</button></td></tr>
    </tbody></table></div>
  </template>
  <template v-if="kind !== 'deadline'">
    <h3>工作项验收</h3>
    <div v-if="!acceptances.length" class="panel empty">暂无记录</div>
    <div v-else class="panel table-wrap"><table><thead><tr><th>工作项</th><th>拟贡献</th><th>提交人 / 验收人</th><th>完成说明</th><th>状态</th><th class="approval-actions-cell">操作</th></tr></thead><tbody>
      <tr v-for="a in acceptances" :key="a.id"><td><button class="text-button" @click="emit('open', a.workId)">{{ a.workKey }}</button><small>{{ a.projectName }} · {{ a.workTitle }}</small></td><td>{{ formatBp(a.proposedBp) }}</td><td>{{ a.submitterName }}<small>{{ a.approverName }}</small></td><td>{{ a.note }}</td><td><span :class="['badge', a.status]">{{ approvalStatusLabels[a.status] }}</span><small>{{ a.decisionReason }}</small></td>
        <td class="approval-actions-cell"><div v-if="box === 'todo'" class="approval-actions" role="group" aria-label="审批操作"><button type="button" class="secondary approval-approve" :disabled="!a.canDecide" @click="decide('acceptance', a, true)">通过</button><button type="button" class="secondary approval-reject" :disabled="!a.canDecide" @click="decide('acceptance', a, false)">退回</button></div><button v-else-if="box === 'mine' && a.status === 'pending'" class="text-button" @click="withdraw('acceptance', a)">撤回</button></td></tr>
    </tbody></table></div>
  </template>

  <SpringModal :open="decision.open" :locked="working" @close="decision.open = false">
    <form class="modal" @submit.prevent="submit">
      <div class="modal-heading"><h2>{{ decision.approve ? '确认通过' : decision.kind === 'deadline' ? '驳回改期' : '退回验收' }}</h2><button type="button" class="icon-button" aria-label="关闭" @click="decision.open = false"><Icon name="close" /></button></div>
      <p v-if="decision.error" class="pj-error" role="alert">{{ decision.error }}</p>
      <p class="pj-compare" style="display:block">{{ decision.summary }}</p>
      <label>{{ decision.approve ? '意见（可选）' : '原因（必填）' }}<textarea v-model="decision.reason" rows="3" maxlength="2000" :required="!decision.approve" /></label>
      <div class="modal-footer"><button type="button" class="secondary" @click="decision.open = false">取消</button><button class="primary" :disabled="working">确认</button></div>
    </form>
  </SpringModal>
</template>

<style scoped>
/* 审批操作预留独立列宽，正反向操作用按钮边界和间距区分，防止文字粘连与误点。 */
.approval-actions-cell{width:1%;min-width:152px;white-space:nowrap}
.approval-actions{display:flex;align-items:center;gap:8px}
.approval-actions button{min-width:56px;min-height:28px;flex:none}
.approval-actions .approval-approve{color:var(--ok);border-color:var(--ok);background:var(--ok-bg)}
.approval-actions .approval-reject{color:var(--err);border-color:var(--err);background:var(--surface)}
.approval-actions button:hover:not(:disabled){filter:brightness(.96)}
</style>
