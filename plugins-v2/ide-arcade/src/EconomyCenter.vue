<script setup lang="ts">
// 作者：Lethe；云豆中心按使用目的分区，复用已有积分与借还款动作。
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import EconomyHelperCard from './EconomyHelperCard.vue'
import EconomyLoans from './EconomyLoans.vue'
import { ACHIEVEMENTS, CHECKIN_REWARDS, HELPER_COSTS, SOLO_DAILY_CAP, canCheckInToday, getNextCheckInReward, todayKey, type EconomyState, type HelperFeature, type RedeemPlan } from './economy'
import { achievementProgress, formatEconomyLabel, formatEconomyTime, type EconomyTab, type LoanDecisionDraft } from './economyPresentation'
import type { LoanRecord } from './onlineClient'
import type { CloudDirectoryUser } from './cloudSync'
import './economy.css'

const props = defineProps<{
  economy: EconomyState
  now: number
  initialTab: EconomyTab
  focusFeature: HelperFeature | null
  overdue: boolean
  busy: boolean
  loans: LoanRecord[]
  selfPeerId: string
  loansSupported: boolean
  loansConnected: boolean
  ledgerState: 'idle' | 'loading' | 'ready' | 'error'
  isCloudMode?: boolean
  cloudDirectory?: CloudDirectoryUser[]
  cloudSelfUserId?: string
}>()
const emit = defineEmits<{
  (event: 'close'): void
  (event: 'check-in'): void
  (event: 'redeem', feature: HelperFeature, plan: RedeemPlan): void
  (event: 'refresh-loans'): void
  (event: 'toggle-auto-repay'): void
  (event: 'decide-loan', loan: LoanRecord, decision: 'approve' | 'reject', draft: LoanDecisionDraft): void
  (event: 'repay-loan', loan: LoanRecord, amount: number): void
  (event: 'extend-loan', loan: LoanRecord): void
  (event: 'forgive-loan', loan: LoanRecord): void
  (event: 'request-cloud-loan', lenderUserId: string, amount: number, note: string): void
}>()
const dialog = ref<HTMLDialogElement | null>(null)
const content = ref<HTMLElement | null>(null)
const activeTab = ref<EconomyTab>(props.initialTab)
const historyFilter = ref<'all' | 'income' | 'expense'>('all')
const tabs: { id: EconomyTab; title: string }[] = [{ id: 'overview', title: '概览' }, { id: 'helpers', title: '辅助兑换' }, { id: 'achievements', title: '成就' }, { id: 'loans', title: '借还记录' }, { id: 'history', title: '收支明细' }]
const features = computed<HelperFeature[]>(() => props.focusFeature === 'mahjong_helper' ? ['mahjong_helper', 'doudizhu_tracker'] : ['doudizhu_tracker', 'mahjong_helper'])
const canCheckIn = computed(() => canCheckInToday(props.economy, props.now))
const nextReward = computed(() => getNextCheckInReward(props.economy, props.now))
const checkedDays = computed(() => canCheckIn.value ? nextReward.value.day - 1 : props.economy.checkInStreak)
const achievementRows = computed(() => ACHIEVEMENTS.map(item => ({ ...item, ...achievementProgress(props.economy, item.id), done: props.economy.achievements.includes(item.id) })))
const earnedAchievements = computed(() => achievementRows.value.filter(a => a.done))
const achievementReward = computed(() => earnedAchievements.value.reduce((sum, a) => sum + a.reward, 0))
const nextAchievement = computed(() => achievementRows.value.filter(a => !a.done).sort((a, b) => Math.min(1, b.current / b.target) - Math.min(1, a.current / a.target))[0])
const pendingCount = computed(() => props.loans.filter(l => l.lenderPeerId === props.selfPeerId && l.status === 'pending').length)
const soloEarned = computed(() => props.economy.dailySoloDate === todayKey(props.now) ? props.economy.dailySoloEarned : 0)
const historyRows = computed(() => props.economy.history.filter(entry => historyFilter.value === 'all' || (historyFilter.value === 'income' ? entry.delta > 0 : entry.delta < 0)))
const historyFilters = [{ id: 'all', title: '全部' }, { id: 'income', title: '收入' }, { id: 'expense', title: '支出' }] as const
let opener: HTMLElement | null = null

function selectTab(tab: EconomyTab): void {
  activeTab.value = tab
  content.value?.scrollTo({ top: 0 })
  if (tab === 'loans') emit('refresh-loans')
}

function navigateTabs(event: KeyboardEvent): void {
  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
  event.preventDefault()
  const index = tabs.findIndex(t => t.id === activeTab.value)
  const next = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : (index + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length
  selectTab(tabs[next].id)
  void nextTick(() => dialog.value?.querySelector<HTMLButtonElement>(`#ec-tab-${tabs[next].id}`)?.focus())
}

function closeOnBackdrop(event: MouseEvent): void {
  const element = dialog.value
  if (!element || event.target !== element) return
  const rect = element.getBoundingClientRect()
  if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) emit('close')
}

function handleDialogKeydown(event: KeyboardEvent): void {
  // 保留老板键；其余按键仅在对话框内处理，Esc 由原生取消事件关闭。
  if (event.code === 'F9' || (event.code === 'KeyB' && event.altKey && event.shiftKey)) return
  event.stopPropagation()
}

watch(() => props.initialTab, selectTab)
onMounted(() => {
  opener = document.activeElement instanceof HTMLElement ? document.activeElement : null
  dialog.value?.showModal()
  if (activeTab.value === 'loans') emit('refresh-loans')
})
onBeforeUnmount(() => {
  dialog.value?.close()
  if (opener?.isConnected) opener.focus({ preventScroll: true })
})
</script>

<template>
  <dialog ref="dialog" class="ec-dialog economy-surface" aria-labelledby="ec-title" aria-describedby="ec-subtitle"
    @cancel.prevent="emit('close')" @keydown="handleDialogKeydown" @click="closeOnBackdrop">
    <div class="ec-layout">
      <header class="ec-header ec-row">
        <div><h2 id="ec-title">云豆中心</h2><p id="ec-subtitle" class="ec-muted ec-small">签到赚云豆，兑换游戏辅助</p></div>
        <button type="button" class="ec-button" aria-label="关闭云豆中心" @click="emit('close')">关闭</button>
      </header>
      <div class="ec-balance-bar">
        <div><span class="ec-muted ec-small">云豆余额</span><div class="ec-balance" :class="{ 'ec-danger': economy.balance < 0 }">{{ economy.balance.toLocaleString('zh-CN') }} <span>云豆</span></div></div>
        <p class="ec-muted ec-small">{{ economy.balance < 0 ? '当前余额为负，签到和游戏奖励会先补足余额。' : '兑换前确认扣费，收支变化随时可查。' }}</p>
      </div>
      <div v-if="overdue" class="ec-top-notice ec-row"><p>存在逾期借款，辅助兑换暂不可用。</p><button type="button" class="ec-link" @click="selectTab('loans')">前往还款 →</button></div>
      <nav class="ec-tabs" role="tablist" aria-label="云豆功能分区" @keydown="navigateTabs">
        <button v-for="tab in tabs" :id="`ec-tab-${tab.id}`" :key="tab.id" type="button" role="tab" class="ec-tab"
          :class="{ selected: activeTab === tab.id }" :aria-selected="activeTab === tab.id" :tabindex="activeTab === tab.id ? 0 : -1"
          :aria-controls="`ec-panel-${tab.id}`" @click="selectTab(tab.id)">
          {{ tab.title }}<span v-if="tab.id === 'achievements'"> {{ earnedAchievements.length }}/{{ ACHIEVEMENTS.length }}</span><span v-if="tab.id === 'loans' && pendingCount" class="ec-count">{{ pendingCount }}</span>
        </button>
      </nav>
      <div ref="content" class="ec-content">
        <section v-if="activeTab === 'overview'" id="ec-panel-overview" role="tabpanel" aria-labelledby="ec-tab-overview" tabindex="0">
          <div class="ec-box">
            <div class="ec-row"><div><h3>每日签到</h3><p class="ec-muted ec-small">{{ canCheckIn ? `今天是本轮第 ${nextReward.day} 天，可领 ${nextReward.beans} 云豆` : `本轮已连续签到 ${economy.checkInStreak} 天，明天可领 ${nextReward.beans} 云豆` }}</p></div>
              <button v-if="canCheckIn" type="button" class="ec-button ec-primary" :disabled="busy" @click="emit('check-in')">签到领 {{ nextReward.beans }} 云豆</button><span v-else class="ec-status ec-success">今日已签到</span>
            </div>
            <div class="ec-days"><div v-for="(reward, index) in CHECKIN_REWARDS" :key="index" class="ec-day" :class="{ checked: index < checkedDays, next: index === nextReward.day - 1 && (canCheckIn || checkedDays < 7), extra: index === 6 }"><span>第 {{ index + 1 }} 天</span><strong>{{ reward }}</strong><small>{{ index < checkedDays ? '已领取' : index === nextReward.day - 1 ? canCheckIn ? '今日可领' : '明日可领' : '待解锁' }}</small></div></div>
            <div class="ec-row ec-small ec-muted ec-wrap"><span>第 7 天另赠记牌器 24 小时使用时长</span><span>中断后从第 1 天开始，7 天为一轮</span></div>
          </div>
          <div class="ec-grid ec-space">
            <div class="ec-box">
              <h3>下一项成就</h3>
              <template v-if="nextAchievement"><div class="ec-row"><strong>{{ nextAchievement.title }}</strong><span class="ec-reward">+{{ nextAchievement.reward }} 云豆</span></div><p class="ec-muted ec-small">{{ nextAchievement.desc }} · {{ Math.min(nextAchievement.current, nextAchievement.target) }}/{{ nextAchievement.target }}</p><progress :value="Math.min(nextAchievement.current, nextAchievement.target)" :max="nextAchievement.target" :aria-label="`${nextAchievement.title}成就进度`" /></template>
              <p v-else class="ec-success">全部成就已达成</p>
              <p class="ec-muted ec-small">达成后自动到账，无需手动领取。</p><button type="button" class="ec-link" @click="selectTab('achievements')">查看全部成就 →</button>
            </div>
            <div class="ec-box"><h3>云豆怎么用</h3><button type="button" class="ec-shortcut" @click="selectTab('helpers')"><span>斗地主记牌器<small>单局 {{ HELPER_COSTS.doudizhu_tracker.round }} 云豆起</small></span><span>去兑换 →</span></button><button type="button" class="ec-shortcut" @click="selectTab('helpers')"><span>麻将听牌助手<small>单局 {{ HELPER_COSTS.mahjong_helper.round }} 云豆起</small></span><span>去兑换 →</span></button></div>
          </div>
          <div class="ec-earning ec-space"><div class="ec-row"><strong>单机今日奖励进度</strong><span class="ec-muted ec-small">{{ soloEarned }}/{{ SOLO_DAILY_CAP }} 云豆</span></div><progress :value="soloEarned" :max="SOLO_DAILY_CAP" aria-label="今日单机奖励进度" /><p class="ec-muted ec-small">单机胜利按难度获得 20 / 30 / 40 云豆，单机奖励每日最多 {{ SOLO_DAILY_CAP }} 云豆。</p></div>
        </section>
        <section v-if="activeTab === 'helpers'" id="ec-panel-helpers" role="tabpanel" aria-labelledby="ec-tab-helpers" tabindex="0">
          <div class="ec-section-head"><h3>按需兑换辅助权益</h3><p class="ec-muted ec-small">选时长、看扣费，再确认兑换。限时权益与单局券分别展示。</p></div>
          <div class="ec-grid"><EconomyHelperCard v-for="feature in features" :key="feature" :feature="feature" :economy="economy" :now="now" :overdue="overdue" :busy="busy"
            @redeem="(feature, plan) => emit('redeem', feature, plan)" @earn="selectTab('overview')" @loans="selectTab('loans')" /></div>
          <p class="ec-small ec-muted ec-space">棋类悔棋按次消耗 {{ HELPER_COSTS.board_undo.single }} 云豆，在对局内使用时确认扣费。</p>
        </section>
        <section v-if="activeTab === 'achievements'" id="ec-panel-achievements" role="tabpanel" aria-labelledby="ec-tab-achievements" tabindex="0">
          <div class="ec-section-head ec-row"><div><h3>成就奖励</h3><p class="ec-small ec-muted">已达成 {{ earnedAchievements.length }}/{{ ACHIEVEMENTS.length }}，奖励在达成时自动发放。</p></div><span class="ec-status ec-success">累计已获得 {{ achievementReward }} 云豆</span></div>
          <div class="ec-list"><article v-for="item in achievementRows" :key="item.id" class="ec-box"><div class="ec-row"><div><h3>{{ item.title }}</h3><p class="ec-muted ec-small">{{ item.desc }}<template v-if="!item.done"> · {{ Math.min(item.current, item.target) }}/{{ item.target }}</template></p></div><div class="ec-right"><strong class="ec-reward">+{{ item.reward }} 云豆</strong><p class="ec-small" :class="item.done ? 'ec-success' : 'ec-muted'">{{ item.done ? '已自动到账' : '进行中' }}</p></div></div><progress v-if="!item.done" :value="Math.min(item.current, item.target)" :max="item.target" :aria-label="`${item.title}成就进度`" /></article></div>
        </section>
        <section v-if="activeTab === 'loans'" id="ec-panel-loans" role="tabpanel" aria-labelledby="ec-tab-loans" tabindex="0">
          <EconomyLoans :loans="loans" :self-peer-id="selfPeerId" :balance="economy.balance" :now="now" :supported="loansSupported" :connected="loansConnected" :ledger-state="ledgerState" :busy="busy" :auto-repay="economy.autoDeductRepay"
            :is-cloud-mode="isCloudMode" :cloud-directory="cloudDirectory" :cloud-self-user-id="cloudSelfUserId"
            @refresh="emit('refresh-loans')" @toggle-auto-repay="emit('toggle-auto-repay')" @decide="(loan, decision, draft) => emit('decide-loan', loan, decision, draft)" @repay="(loan, amount) => emit('repay-loan', loan, amount)" @extend="loan => emit('extend-loan', loan)" @forgive="loan => emit('forgive-loan', loan)" @request-cloud-loan="(lenderUserId, amount, note) => emit('request-cloud-loan', lenderUserId, amount, note)" />
        </section>
        <section v-if="activeTab === 'history'" id="ec-panel-history" role="tabpanel" aria-labelledby="ec-tab-history" tabindex="0">
          <div class="ec-section-head"><h3>收支明细</h3><p class="ec-muted ec-small">最近 {{ economy.history.length }} 条记录（最多保留 100 条），按发生时间倒序展示。</p></div>
          <div class="ec-filters" aria-label="收支筛选"><button v-for="filter in historyFilters" :key="filter.id" type="button" class="ec-filter" :class="{ selected: historyFilter === filter.id }" :aria-pressed="historyFilter === filter.id" @click="historyFilter = filter.id">{{ filter.title }}</button></div>
          <table v-if="historyRows.length" class="ec-table"><caption class="ec-sr-only">云豆收支与变动后余额</caption><thead><tr><th scope="col">时间</th><th scope="col">变动原因</th><th scope="col">变动</th><th scope="col">余额</th></tr></thead><tbody><tr v-for="entry in historyRows" :key="entry.id"><td>{{ formatEconomyTime(entry.ts) }}</td><td>{{ formatEconomyLabel(entry.label) }}</td><td :class="entry.delta >= 0 ? 'ec-success' : 'ec-danger'">{{ entry.delta > 0 ? '+' : '' }}{{ entry.delta }}</td><td>{{ entry.balanceAfter }}</td></tr></tbody></table>
          <div v-else class="ec-box ec-empty"><h3>暂无{{ historyFilter === 'income' ? '收入' : historyFilter === 'expense' ? '支出' : '收支' }}记录</h3><p class="ec-muted">签到、对局、兑换与借还款产生的云豆变动会显示在这里。</p></div>
          <p class="ec-muted ec-small ec-space">奖励与自动还款分别记账，便于核对实际余额变化。</p>
        </section>
      </div>
    </div>
  </dialog>
</template>
