<script setup lang="ts">
// 作者：Lethe；中心与游戏内快捷解锁共用同一套兑换确认。
import { computed, ref, watch } from 'vue'
import { HELPER_COSTS, getHelperStatus, type EconomyState, type HelperFeature, type RedeemPlan } from './economy'
import { formatEconomyTime, helperTitle } from './economyPresentation'

const props = defineProps<{
  economy: EconomyState
  feature: HelperFeature
  now: number
  overdue: boolean
  busy: boolean
}>()
const emit = defineEmits<{
  (event: 'redeem', feature: HelperFeature, plan: RedeemPlan): void
  (event: 'earn'): void
  (event: 'loans'): void
}>()
const plan = ref<RedeemPlan>('round')
const confirming = ref(false)
const status = computed(() => getHelperStatus(props.economy, props.feature, props.now))
const prices = computed(() => HELPER_COSTS[props.feature])
const cost = computed(() => prices.value[plan.value])
const shortfall = computed(() => Math.max(0, cost.value - props.economy.balance))
const disabled = computed(() => props.busy || props.overdue || shortfall.value > 0 || status.value.permanent)
const plans: { id: RedeemPlan; label: string }[] = [{ id: 'round', label: '单局' }, { id: 'day', label: '24 小时' }, { id: 'week', label: '7 天' }]
const planNote = computed(() => plan.value === 'round'
  ? '获得 1 张单局券，在对应游戏启用时消耗。'
  : `兑换后立即生效；已有时长顺延 ${plan.value === 'day' ? '24 小时' : '7 天'}。`)
watch([() => props.economy, () => props.overdue, plan], () => { confirming.value = false })

function redeem(): void {
  if (disabled.value || !confirming.value) return
  confirming.value = false
  emit('redeem', props.feature, plan.value)
}
</script>

<template>
  <article class="ec-box ec-helper">
    <div class="ec-row ec-start">
      <h3>{{ helperTitle(feature) }}</h3>
      <span class="ec-status" :class="{ 'ec-success': status.active }">
        {{ status.permanent ? '永久可用' : status.active ? '可使用' : '暂未开通' }}
      </span>
    </div>
    <template v-if="status.permanent">
      <p class="ec-success ec-space">已达成永久解锁条件，无需重复兑换。</p>
    </template>
    <template v-else>
      <div class="ec-muted ec-small ec-entitlements">
        <p>单局券 {{ status.roundPasses }} 张</p>
        <p>{{ status.expiresAt > now ? `限时权益至 ${formatEconomyTime(status.expiresAt)}` : '暂无限时权益' }}</p>
      </div>
      <div class="ec-plans" :aria-label="`${helperTitle(feature)}兑换时长`">
        <button v-for="item in plans" :key="item.id" type="button" class="ec-plan"
          :class="{ selected: plan === item.id }" :aria-pressed="plan === item.id" :disabled="busy"
          @click="plan = item.id">
          {{ item.label }}<strong>{{ prices[item.id] }}</strong><span>云豆</span>
        </button>
      </div>
      <p class="ec-muted ec-small ec-plan-note">{{ planNote }}</p>
      <p v-if="overdue" class="ec-warning ec-small">存在逾期借款，结清后恢复兑换。</p>
      <button v-if="!confirming" type="button" class="ec-button ec-primary ec-wide" :disabled="disabled" @click="confirming = true">
        {{ busy ? '处理中…' : overdue ? '先处理逾期借款' : shortfall > 0 ? `还差 ${shortfall} 云豆` : `兑换 · ${cost} 云豆` }}
      </button>
      <div v-else class="ec-confirm" aria-live="polite">
        <div class="ec-row"><span>本次扣除</span><strong>{{ cost }} 云豆</strong></div>
        <div class="ec-row"><span>兑换后余额</span><strong>{{ economy.balance - cost }} 云豆</strong></div>
        <p class="ec-muted ec-small">{{ planNote }}</p>
        <div class="ec-actions">
          <button type="button" class="ec-button ec-primary" :disabled="disabled" @click="redeem">确认兑换</button>
          <button type="button" class="ec-button" @click="confirming = false">取消</button>
        </div>
      </div>
      <button v-if="overdue" type="button" class="ec-link" @click="emit('loans')">前往还款 →</button>
      <button v-else-if="shortfall > 0" type="button" class="ec-link" @click="emit('earn')">查看如何赚云豆 →</button>
      <div class="ec-conditions">
        <h4>永久解锁条件</h4>
        <div class="ec-row ec-small"><span>{{ feature === 'doudizhu_tracker' ? '斗地主' : '麻将' }}累计获胜</span><span>{{ status.wins }}/{{ status.unlockWins }} 局</span></div>
        <progress :value="Math.min(status.wins, status.unlockWins)" :max="status.unlockWins" :aria-label="`${helperTitle(feature)}胜场进度`" />
        <div class="ec-row ec-small"><span>账户余额达到</span><span>{{ status.balance }}/{{ status.unlockBalance }} 云豆</span></div>
        <progress :value="Math.max(0, Math.min(status.balance, status.unlockBalance))" :max="status.unlockBalance" :aria-label="`${helperTitle(feature)}余额条件进度`" />
        <p class="ec-muted ec-small">两项同时达标后自动永久解锁，不扣云豆。</p>
      </div>
    </template>
  </article>
</template>
