<script setup lang="ts">
// 作者：Lethe；借还款操作统一展示，继续调用现有联机账本接口。
import { computed, ref, watch } from 'vue'
import type { LoanRecord } from './onlineClient'
import type { CloudDirectoryUser } from './cloudSync'
import { formatEconomyTime, loanIsOverdue, loanStateTitle, type LoanDecisionDraft } from './economyPresentation'

const props = defineProps<{
  loans: LoanRecord[]
  selfPeerId: string
  balance: number
  now: number
  supported: boolean
  connected: boolean
  ledgerState: 'idle' | 'loading' | 'ready' | 'error'
  busy: boolean
  autoRepay: boolean
  isCloudMode?: boolean
  cloudDirectory?: CloudDirectoryUser[]
  cloudSelfUserId?: string
}>()
const emit = defineEmits<{
  (event: 'refresh'): void
  (event: 'toggle-auto-repay'): void
  (event: 'decide', loan: LoanRecord, decision: 'approve' | 'reject', draft: LoanDecisionDraft): void
  (event: 'repay', loan: LoanRecord, amount: number): void
  (event: 'extend', loan: LoanRecord): void
  (event: 'forgive', loan: LoanRecord): void
  (event: 'request-cloud-loan', lenderUserId: string, amount: number, note: string): void
}>()
type Action = 'approve' | 'reject' | 'repay' | 'extend' | 'forgive'
const filter = ref<'all' | 'borrowed' | 'lent' | 'pending'>('all')
const drafts = ref<Record<string, LoanDecisionDraft>>({})
const amounts = ref<Record<string, number>>({})
const confirmation = ref<{ id: string; action: Action; amount: number; draft: LoanDecisionDraft } | null>(null)
const actionError = ref('')
const cloudLenderId = ref('')
const cloudLoanAmount = ref(200)
const cloudLoanNote = ref('')
const cloudLoanError = ref('')
const directoryCandidates = computed(() =>
  (props.cloudDirectory ?? []).filter((u) => u.id && u.id !== props.cloudSelfUserId)
)
const hasOverdueBorrowed = computed(() =>
  props.loans.some((l) => l.borrowerPeerId === props.selfPeerId && loanIsOverdue(l, props.now))
)
watch(directoryCandidates, (list) => {
  if (!cloudLenderId.value || !list.some((u) => u.id === cloudLenderId.value)) {
    cloudLenderId.value = list[0]?.id ?? ''
  }
}, { immediate: true })

function submitCloudLoanRequest(): void {
  cloudLoanError.value = ''
  if (!props.isCloudMode || props.busy) return
  if (props.balance >= 0) {
    cloudLoanError.value = '仅云豆余额为负时可发起借款申请。'
    return
  }
  if (hasOverdueBorrowed.value) {
    cloudLoanError.value = '存在逾期借款，请先结清后再发起新申请。'
    return
  }
  if (!cloudLenderId.value) {
    cloudLoanError.value = '请选择要申请借款的同服务器账号。'
    return
  }
  const amt = Math.trunc(Number(cloudLoanAmount.value))
  if (!Number.isSafeInteger(amt) || amt < 1 || amt > 2000) {
    cloudLoanError.value = '借款金额需在 1～2000 云豆之间。'
    return
  }
  emit('request-cloud-loan', cloudLenderId.value, amt, cloudLoanNote.value.trim().slice(0, 60))
  cloudLoanNote.value = ''
}

const available = computed(() => props.supported && props.connected && props.ledgerState === 'ready' && !props.busy && Boolean(props.selfPeerId))
const relevantLoans = computed(() => props.loans.filter(l => l.borrowerPeerId === props.selfPeerId || l.lenderPeerId === props.selfPeerId))
const borrowedDue = computed(() => relevantLoans.value.filter(l => l.borrowerPeerId === props.selfPeerId && l.status === 'active').reduce((sum, l) => sum + l.remaining, 0))
const pendingCount = computed(() => relevantLoans.value.filter(l => l.lenderPeerId === props.selfPeerId && l.status === 'pending').length)
const visibleLoans = computed(() => relevantLoans.value.filter(l => filter.value === 'all'
  || (filter.value === 'borrowed' && l.borrowerPeerId === props.selfPeerId)
  || (filter.value === 'lent' && l.lenderPeerId === props.selfPeerId)
  || (filter.value === 'pending' && l.lenderPeerId === props.selfPeerId && l.status === 'pending')))
const filters = [{ id: 'all', label: '全部' }, { id: 'borrowed', label: '我借入的' }, { id: 'lent', label: '我借出的' }, { id: 'pending', label: '待我审批' }] as const
watch(() => props.loans, loans => {
  for (const loan of loans) {
    drafts.value[loan.loanId] ??= { mode: 'days', days: 7, rounds: 10, rate: 0 }
    if (amounts.value[loan.loanId] === undefined) amounts.value[loan.loanId] = loan.remaining
  }
}, { immediate: true })
// 账本关键数据变化时取消旧确认，避免按过期金额提交。
watch(() => {
  return JSON.stringify([props.balance, props.connected, props.ledgerState === 'error', props.loans.map(loan => [loan.loanId, loan.status, loan.remaining, loan.updatedAt])])
}, () => { confirmation.value = null })

function requestAction(loan: LoanRecord, action: Action, amount = 0): void {
  actionError.value = ''
  if (!available.value) return
  const draft = { ...drafts.value[loan.loanId] }
  if (action === 'approve' && (props.balance < loan.principal || !Number.isInteger(draft.mode === 'days' ? draft.days : draft.rounds)
    || (draft.mode === 'days' ? draft.days < 1 || draft.days > 30 : draft.rounds < 3 || draft.rounds > 50))) {
    actionError.value = props.balance < loan.principal ? '当前余额不足以放贷。' : '还款周期需为整数：1～30 天或 3～50 局。'
    return
  }
  if (action === 'repay' && (!Number.isSafeInteger(amount) || amount < 1 || amount > loan.remaining || amount > props.balance)) {
    actionError.value = '还款金额需为正整数，且不能超过余额或剩余应还额。'
    return
  }
  confirmation.value = { id: loan.loanId, action, amount, draft }
}

function confirmAction(loan: LoanRecord): void {
  const pending = confirmation.value
  if (!pending || pending.id !== loan.loanId || !available.value) return
  confirmation.value = null
  if (pending.action === 'approve' || pending.action === 'reject') emit('decide', loan, pending.action, pending.draft)
  else if (pending.action === 'repay') emit('repay', loan, pending.amount)
  else if (pending.action === 'extend') emit('extend', loan)
  else emit('forgive', loan)
}

function confirmationText(loan: LoanRecord): string {
  const item = confirmation.value
  if (!item) return ''
  if (item.action === 'approve') return `向 ${loan.borrowerName} 放贷 ${loan.principal} 云豆，余额将剩 ${props.balance - loan.principal}；利率 ${item.draft.rate}%，周期 ${item.draft.mode === 'days' ? `${item.draft.days} 天` : `${item.draft.rounds} 局`}。`
  if (item.action === 'reject') return `拒绝 ${loan.borrowerName} 的 ${loan.principal} 云豆借款申请？`
  if (item.action === 'repay') return `向 ${loan.lenderName} 还款 ${item.amount} 云豆，余额将剩 ${props.balance - item.amount}，该笔剩余应还 ${loan.remaining - item.amount} 云豆。`
  if (item.action === 'extend') return `为 ${loan.borrowerName} 的借款展期 ${loan.repayMode === 'rounds' ? '5 局' : '3 天'}？`
  return `免除 ${loan.borrowerName} 剩余 ${loan.remaining} 云豆债务？此操作无法撤销。`
}
</script>

<template>
  <div class="ec-section-head ec-row">
    <div><h3>{{ isCloudMode ? '同服务器账号借贷' : '借还记录' }}</h3><p class="ec-muted ec-small">{{ isCloudMode ? '向同飞牛服务器下的账号申请、审批与归还云豆借款，账本由服务端权威托管。' : '借入、借出与审批统一管理，申请入口仍在联机好友旁。' }}</p></div>
    <button type="button" class="ec-button" :disabled="!supported || !connected || busy || ledgerState === 'loading'" @click="emit('refresh')">
      {{ ledgerState === 'loading' ? '同步中…' : '刷新记录' }}
    </button>
  </div>
  <div v-if="isCloudMode" class="ec-box" style="margin-bottom:14px;">
    <h4 style="margin-bottom:8px;">发起同服务器借款申请</h4>
    <p v-if="!directoryCandidates.length" class="ec-small ec-muted">暂无其他同服务器账号可选。</p>
    <template v-else>
      <div class="ec-loan-fields">
        <label>出借账号
          <select v-model="cloudLenderId" :disabled="busy">
            <option v-for="u in directoryCandidates" :key="u.id" :value="u.id">
              {{ u.displayName }} (@{{ u.username }})
            </option>
          </select>
        </label>
        <label>申请金额（1～2000）
          <input v-model.number="cloudLoanAmount" type="number" min="1" max="2000" step="1" :disabled="busy" />
        </label>
        <label>备注（可选）
          <input v-model="cloudLoanNote" type="text" maxlength="60" placeholder="连跪救急" :disabled="busy" style="display:block;width:100%;min-height:38px;background:var(--bg-editor);border:1px solid var(--border);border-radius:5px;padding:7px 10px;color:var(--text-main);font:inherit;font-size:13px;margin-top:5px;" />
        </label>
      </div>
      <p v-if="cloudLoanError" class="ec-small ec-warning" role="alert">{{ cloudLoanError }}</p>
      <p v-else-if="balance >= 0" class="ec-small ec-muted">当前余额非负（{{ balance }}），仅负债时可申请借款。</p>
      <div class="ec-actions">
        <button type="button" class="ec-button ec-primary" :disabled="busy || balance >= 0 || hasOverdueBorrowed" @click="submitCloudLoanRequest">
          发送借款申请
        </button>
      </div>
    </template>
  </div>
  <div v-if="!supported || !connected" class="ec-box ec-empty">
    <h3>{{ !supported ? '当前环境暂不支持借还款' : '尚未连接联机服务' }}</h3>
    <p class="ec-muted">连接支持借款功能的联机服务后，才能同步借条与应还金额。</p>
    <p class="ec-small ec-muted">离线期间不将旧记录标记为已结清。</p>
  </div>
  <template v-else>
    <p v-if="ledgerState === 'error'" class="ec-notice" role="alert">账本同步失败。下方如有记录为上次同步结果，刷新成功后才能操作。</p>
    <p v-else-if="ledgerState !== 'ready'" class="ec-muted" role="status">正在读取最新借还记录…</p>
    <div class="ec-loan-summary ec-box">
      <div><span class="ec-muted ec-small">剩余应还</span><strong>{{ borrowedDue }} <small>云豆</small></strong></div>
      <div><span class="ec-muted ec-small">待我审批</span><strong>{{ pendingCount }} <small>笔</small></strong></div>
    </div>
    <div class="ec-filters" aria-label="借条筛选">
      <button v-for="item in filters" :key="item.id" type="button" class="ec-filter" :class="{ selected: filter === item.id }"
        :aria-pressed="filter === item.id" @click="filter = item.id; confirmation = null">{{ item.label }}</button>
    </div>
    <p v-if="actionError" class="ec-notice" role="alert">{{ actionError }}</p>
    <div v-if="!visibleLoans.length && ledgerState === 'ready'" class="ec-box ec-empty">
      <h3>{{ relevantLoans.length ? '暂无此类借条' : '暂无借还记录' }}</h3>
      <p class="ec-muted">{{ balance < 0 ? '当前余额为负，可从联机好友旁的「借款」发起申请。' : '仅云豆余额为负时可发起借款，已有借条会显示在这里。' }}</p>
    </div>
    <div class="ec-list">
      <article v-for="loan in visibleLoans" :key="loan.loanId" class="ec-box">
        <div class="ec-row ec-start">
          <h3>{{ loan.borrowerPeerId === selfPeerId ? `向 ${loan.lenderName} 借入` : `借给 ${loan.borrowerName}` }}</h3>
          <span class="ec-status" :class="{ 'ec-warning': loanIsOverdue(loan, now), 'ec-success': loan.status === 'repaid' }">{{ loanStateTitle(loan, now) }}</span>
        </div>
        <p v-if="loan.status === 'pending'" class="ec-muted ec-small">申请金额 {{ loan.principal }} 云豆</p>
        <p v-else class="ec-muted ec-small">本金 {{ loan.principal }} · 利率 {{ loan.interestRate }}% · 应还总额 {{ loan.totalDue }} 云豆</p>
        <p v-if="loan.status === 'active'" class="ec-loan-due">剩余应还 <strong>{{ loan.remaining }}</strong> 云豆</p>
        <p class="ec-small ec-muted">
          <template v-if="loan.status === 'pending'">还款周期与利率由出借方审批时确定</template>
          <template v-else-if="loan.repayMode === 'rounds'">约定 {{ loan.repayRounds || 10 }} 局 · 已进行 {{ loan.roundsElapsed || 0 }} 局 · 剩余 {{ Math.max(0, (loan.repayRounds || 10) - (loan.roundsElapsed || 0)) }} 局</template>
          <template v-else>周期 {{ loan.repayDays || 7 }} 天<span v-if="loan.repayDueAt"> · 到期 {{ formatEconomyTime(loan.repayDueAt) }}</span></template>
        </p>
        <p v-if="loan.pendingSync" class="ec-small ec-warning">等待对方上线同步</p>
        <p v-if="loan.note" class="ec-small ec-muted ec-wrap">备注：{{ loan.note }}</p>
        <template v-if="loan.status === 'pending' && loan.lenderPeerId === selfPeerId && drafts[loan.loanId]">
          <div class="ec-loan-fields" @input="confirmation = null" @change="confirmation = null">
            <label>还款方式<select v-model="drafts[loan.loanId].mode" :disabled="!available"><option value="days">按天</option><option value="rounds">按局</option></select></label>
            <label v-if="drafts[loan.loanId].mode === 'days'">天数（1～30）<input v-model.number="drafts[loan.loanId].days" type="number" min="1" max="30" step="1" :disabled="!available" /></label>
            <label v-else>局数（3～50）<input v-model.number="drafts[loan.loanId].rounds" type="number" min="3" max="50" step="1" :disabled="!available" /></label>
            <label>利率<select v-model.number="drafts[loan.loanId].rate" :disabled="!available"><option :value="0">0%</option><option :value="5">5%</option><option :value="10">10%</option></select></label>
          </div>
          <div class="ec-actions"><button type="button" class="ec-button ec-primary" :disabled="!available || balance < loan.principal" @click="requestAction(loan, 'approve')">{{ balance < loan.principal ? '余额不足，无法放贷' : '同意放贷' }}</button><button type="button" class="ec-button" :disabled="!available" @click="requestAction(loan, 'reject')">拒绝申请</button></div>
        </template>
        <div v-else-if="loan.status === 'active' && loan.borrowerPeerId === selfPeerId" class="ec-actions ec-space">
          <label class="ec-amount-label">还款金额<input v-model.number="amounts[loan.loanId]" type="number" min="1" :max="Math.min(loan.remaining, Math.max(0, balance))" step="1" :disabled="!available" @input="confirmation = null" /></label>
          <button type="button" class="ec-button ec-primary" :disabled="!available || balance < 1" @click="requestAction(loan, 'repay', amounts[loan.loanId])">还款</button>
          <button type="button" class="ec-button" :disabled="!available || balance < loan.remaining" @click="requestAction(loan, 'repay', loan.remaining)">全部结清</button>
          <p v-if="balance < 1" class="ec-small ec-warning">当前没有可用于还款的云豆，请先通过签到或游戏获得云豆。</p>
        </div>
        <div v-else-if="loan.status === 'active' && loan.lenderPeerId === selfPeerId" class="ec-actions ec-space">
          <button type="button" class="ec-button" :disabled="!available" @click="requestAction(loan, 'extend')">{{ loan.repayMode === 'rounds' ? '展期 +5 局' : '展期 +3 天' }}</button>
          <button type="button" class="ec-button ec-danger" :disabled="!available" @click="requestAction(loan, 'forgive')">免除剩余债务</button>
        </div>
        <div v-if="confirmation?.id === loan.loanId" class="ec-confirm" aria-live="polite">
          <p>{{ confirmationText(loan) }}</p>
          <div class="ec-actions"><button type="button" class="ec-button ec-primary" :disabled="!available" @click="confirmAction(loan)">确认{{ { approve: '放贷', reject: '拒绝', repay: '还款', extend: '展期', forgive: '免除' }[confirmation.action] }}</button><button type="button" class="ec-button" @click="confirmation = null">取消</button></div>
        </div>
      </article>
    </div>
  </template>
  <div class="ec-box ec-space">
    <label class="ec-toggle"><input type="checkbox" :checked="autoRepay" :disabled="busy" @change="emit('toggle-auto-repay')" /><strong>用签到与胜利奖励的 50% 自动还款</strong></label>
    <p class="ec-small ec-muted">按每次奖励金额计算，最多还至当前选中的有效借款剩余应还额；无借款时不扣款。</p>
    <p class="ec-small ec-muted">例如获得 100 云豆，其中 50 用于还款，余额净增 50。未连接服务或余额不足时不会扣还。</p>
  </div>
</template>
