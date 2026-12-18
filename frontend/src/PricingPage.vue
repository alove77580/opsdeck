<script setup lang="ts">
// 作者：Lethe；创建日期：2026-12-18。
// 官网定价页面：实时读取商业管理后台配置的套餐价格、配额与权益，支持月付/年付切换、易支付在线下单与全功能对比表。
import { computed, onMounted, ref } from 'vue'
import Icon from './Icon.vue'
import { locale } from './i18n'
import {
  navigateOfficial,
  officialPlan,
  officialUser,
  openOfficialAuth,
} from './officialState'

const emit = defineEmits<{ enterWeb: [] }>()

interface PricingPlan {
  code: string
  name: string
  subtitle?: string
  badge?: string
  highlighted?: boolean
  purchasable: boolean
  contactSales?: boolean
  monthlyPriceCents: number
  yearlyPriceCents: number
  maxServers: number
  maxDevices: number
  aiQuotaMonthly: number
  entitlements?: string[]
  features?: string[]
}

const loading = ref(true)
const error = ref('')
const plans = ref<PricingPlan[]>([])
const epayEnabled = ref(false)
const paymentTypes = ref<string[]>([])
const billingCycle = ref<'monthly' | 'yearly'>('yearly')
const selectedPayType = ref('alipay')
const checkoutPlan = ref<PricingPlan | null>(null)
const submitting = ref(false)
const checkoutError = ref('')

const isEn = computed(() => locale.value === 'en-US')

const comparisonRows = computed(() => [
  { key: 'core.release', label: isEn.value ? 'Atomic Releases & Rollback' : '原子发布、自动备份与一键回滚' },
  { key: 'local.accelerate', label: isEn.value ? 'Desktop Local Acceleration' : '桌面端本机直连加速' },
  { key: 'plugins.official', label: isEn.value ? 'Signed Plugin Marketplace' : '官方签名插件市场' },
  { key: 'db.workspace', label: isEn.value ? 'Multi-DB Workspace (MySQL/PG)' : '多库工作台（MySQL / PostgreSQL）' },
  { key: 'db.release_link', label: isEn.value ? 'Release-Linked SQL' : '发布联动数据库 SQL 变更' },
  { key: 'db.dm8', label: isEn.value ? 'Dameng DM8 Enterprise' : '达梦 DM8 国产数据库支持' },
  { key: 'ai.gateway', label: isEn.value ? 'AI Diagnostics & Memory' : '小柚 AI 诊断与长期记忆' },
  { key: 'team.approval', label: isEn.value ? 'Team Release Approvals' : '团队发布审批门禁' },
  { key: 'team.audit', label: isEn.value ? 'Team Audit Logs' : '团队全链路操作审计日志' },
  { key: 'license.offline', label: isEn.value ? 'Offline Ed25519 License' : '企业离线 Ed25519 授权导入' },
])

const faqs = computed(() => isEn.value ? [
  {
    q: 'How does instant activation work after payment?',
    a: 'Once Epay payment succeeds, our callback verifies the MD5 signature and upgrades or extends your subscription immediately. Desktop clients automatically sync the Ed25519 license token.',
  },
  {
    q: 'What happens if my desktop goes offline?',
    a: 'Each cloud license token includes a 14-day offline grace period verified locally via Ed25519. Enterprise customers can also import long-term offline licenses for air-gapped networks.',
  },
  {
    q: 'Can I stack renewals or upgrade mid-cycle?',
    a: 'Yes. Renewing or redeeming extends your expiration date seamlessly, and upgrading immediately unlocks higher server, device, and AI quotas.',
  },
] : [
  {
    q: '付款后多久生效？桌面端需要重新配置吗？',
    a: '通过易支付完成付款后，后端异步回调验签通过即秒级自动开通或顺延套餐有效期；桌面端会自动拉取并本地验签 Ed25519 授权令牌，无需手动重装。',
  },
  {
    q: '桌面端断网或出差离线时还能正常使用吗？',
    a: '云端签发的短期授权令牌内置 14 天离线宽限期，桌面 Rust 端本地校验 Ed25519 签名后即可离线运行；内网隔离环境可直接导入企业版离线 License。',
  },
  {
    q: '续费或从专业版升级到团队版怎么计算时长？',
    a: '同级续费直接从当前到期时间顺延；升级更高套餐立即解锁更高服务器、设备与 AI 额度并顺延有效期，不会浪费已有时长。',
  },
])

function formatLimit(n: number, unit: string) {
  if (!n || n <= 0) return isEn.value ? 'Unlimited' : '不限'
  return `${n} ${unit}`
}

function planPriceCents(p: PricingPlan) {
  return billingCycle.value === 'yearly' ? p.yearlyPriceCents : p.monthlyPriceCents
}

function formatPriceMain(p: PricingPlan) {
  if (p.code === 'free') return '¥0'
  if (p.contactSales && !p.purchasable) return isEn.value ? 'Custom' : '按需定制'
  const cents = planPriceCents(p)
  if (!cents || cents <= 0) return isEn.value ? 'Custom' : '按需定制'
  const yuan = cents / 100
  return `¥${Number.isInteger(yuan) ? yuan : yuan.toFixed(2)}`
}

function yearlySavePercent(p: PricingPlan) {
  if (!p.monthlyPriceCents || !p.yearlyPriceCents) return 0
  const full = p.monthlyPriceCents * 12
  if (p.yearlyPriceCents >= full) return 0
  return Math.round(((full - p.yearlyPriceCents) / full) * 100)
}

function hasPlanEnt(p: PricingPlan, key: string) {
  return Array.isArray(p.entitlements) && p.entitlements.includes(key)
}

function payTypeLabel(type: string) {
  if (type === 'alipay') return isEn.value ? 'Alipay' : '支付宝'
  if (type === 'wxpay') return isEn.value ? 'WeChat Pay' : '微信支付'
  if (type === 'qqpay') return isEn.value ? 'QQ Pay' : 'QQ 钱包'
  return type
}

async function loadPricing() {
  loading.value = true
  error.value = ''
  try {
    const res = await fetch('/api/public/pricing', { cache: 'no-store' })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(data.error || '加载定价失败')
    plans.value = Array.isArray(data.plans) ? data.plans : []
    epayEnabled.value = Boolean(data.epayEnabled)
    paymentTypes.value = Array.isArray(data.paymentTypes) ? data.paymentTypes : []
    if (paymentTypes.value.length && !paymentTypes.value.includes(selectedPayType.value)) {
      selectedPayType.value = paymentTypes.value[0]
    }
  } catch (e) {
    error.value = (e as Error).message || '加载定价失败'
  } finally {
    loading.value = false
  }
}

function handlePlanAction(p: PricingPlan) {
  if (p.code === 'free') {
    if (officialUser.value) emit('enterWeb')
    else openOfficialAuth('register')
    return
  }
  if (p.contactSales && !p.purchasable) {
    if (officialUser.value) navigateOfficial('console')
    else openOfficialAuth('login')
    return
  }
  if (!officialUser.value) {
    openOfficialAuth('login')
    return
  }
  if (!epayEnabled.value) {
    navigateOfficial('console')
    return
  }
  checkoutError.value = ''
  checkoutPlan.value = p
}

async function submitCheckout() {
  if (!checkoutPlan.value || submitting.value) return
  submitting.value = true
  checkoutError.value = ''
  try {
    const res = await fetch('/api/account/orders', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-AutoShip-Request': '1' },
      body: JSON.stringify({
        plan: checkoutPlan.value.code,
        billingCycle: billingCycle.value,
        payType: selectedPayType.value,
      }),
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(data.error || '创建支付订单失败')
    if (data.payUrl) {
      window.location.assign(data.payUrl)
    }
  } catch (e) {
    checkoutError.value = (e as Error).message || '发起支付失败'
  } finally {
    submitting.value = false
  }
}

onMounted(() => {
  void loadPricing()
})
</script>

<template>
  <main class="pr-stage">
    <section class="pr-hero">
      <span class="pr-eyebrow">{{ isEn ? 'Transparent Pricing' : '透明定价 · 按需升级' }}</span>
      <h1>{{ isEn ? 'Simple plans for solo builders to enterprise teams' : '从个人开发者到企业内网，一套云舵全覆盖' }}</h1>
      <p>
        {{ isEn
          ? 'Core open-source self-hosting is always available. Upgrade to Official Cloud or Enterprise Offline License for multi-DB, AI diagnostics, team approvals, and higher quotas.'
          : '核心能力开源可用，升级专业版、团队版或企业离线授权，解锁多库工作台、小柚 AI 诊断、团队审批审计与更高服务器配额。' }}
      </p>

      <div class="pr-cycle-bar" role="tablist">
        <button
          type="button"
          :class="{ active: billingCycle === 'monthly' }"
          @click="billingCycle = 'monthly'"
        >
          {{ isEn ? 'Monthly' : '按月付费' }}
        </button>
        <button
          type="button"
          :class="{ active: billingCycle === 'yearly' }"
          @click="billingCycle = 'yearly'"
        >
          <span>{{ isEn ? 'Yearly' : '按年付费' }}</span>
          <em class="pr-save-pill">{{ isEn ? 'Save ~20%' : '立省约 20%' }}</em>
        </button>
      </div>
    </section>

    <section v-if="loading" class="pr-state-box">{{ isEn ? 'Loading plans…' : '正在加载最新套餐定价…' }}</section>
    <section v-else-if="error" class="pr-state-box pr-error">{{ error }}</section>

    <template v-else>
      <!-- 套餐卡片矩阵 -->
      <section class="pr-grid">
        <article
          v-for="p in plans"
          :key="p.code"
          class="pr-card"
          :class="{ highlighted: p.highlighted, current: officialUser && officialPlan === p.code }"
        >
          <div class="pr-card-top">
            <div class="pr-card-head">
              <h2>{{ p.name }}</h2>
              <span v-if="p.badge" class="pr-badge">{{ p.badge }}</span>
            </div>
            <p class="pr-subtitle">{{ p.subtitle }}</p>
          </div>

          <div class="pr-price-block">
            <strong class="pr-price">{{ formatPriceMain(p) }}</strong>
            <span v-if="p.code !== 'free' && planPriceCents(p) > 0" class="pr-unit">
              / {{ billingCycle === 'yearly' ? (isEn ? 'year' : '年') : (isEn ? 'month' : '月') }}
            </span>
            <span v-if="billingCycle === 'yearly' && yearlySavePercent(p) > 0" class="pr-discount">
              {{ isEn ? `Save ${yearlySavePercent(p)}%` : `省 ${yearlySavePercent(p)}%` }}
            </span>
          </div>

          <div class="pr-quotas">
            <div>
              <small>{{ isEn ? 'Servers' : '服务器上限' }}</small>
              <strong>{{ formatLimit(p.maxServers, isEn ? '' : '台') }}</strong>
            </div>
            <div>
              <small>{{ isEn ? 'Devices' : '设备上限' }}</small>
              <strong>{{ formatLimit(p.maxDevices, isEn ? '' : '台') }}</strong>
            </div>
            <div>
              <small>{{ isEn ? 'AI / mo' : 'AI 月额度' }}</small>
              <strong>{{ formatLimit(p.aiQuotaMonthly, isEn ? '' : '次') }}</strong>
            </div>
          </div>

          <button
            type="button"
            class="pr-cta"
            :class="{ primary: p.highlighted }"
            @click="handlePlanAction(p)"
          >
            <template v-if="p.code === 'free'">
              {{ officialUser ? (isEn ? 'Open Workspace' : '进入工作台') : (isEn ? 'Start Free' : '免费开始使用') }}
            </template>
            <template v-else-if="p.contactSales && !p.purchasable">
              {{ isEn ? 'Enterprise / Offline License' : '申请企业离线授权' }}
            </template>
            <template v-else-if="epayEnabled">
              {{ officialPlan === p.code ? (isEn ? 'Renew Plan' : '立即续费') : (isEn ? 'Upgrade Now' : '立即开通') }}
            </template>
            <template v-else>
              {{ isEn ? 'Redeem in Console' : '前往控制台兑换' }}
            </template>
          </button>

          <ul class="pr-features">
            <li v-for="feat in p.features || []" :key="feat">
              <Icon name="check" :size="14" class="pr-check" />
              <span>{{ feat }}</span>
            </li>
          </ul>
        </article>
      </section>

      <!-- 核心权益对比矩阵 -->
      <section class="pr-compare">
        <h2>{{ isEn ? 'Feature Comparison' : '核心权益对比' }}</h2>
        <div class="pr-table-wrap">
          <table class="pr-table">
            <thead>
              <tr>
                <th>{{ isEn ? 'Capability' : '能力项' }}</th>
                <th v-for="p in plans" :key="p.code">{{ p.name }}</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>{{ isEn ? 'Server Quota' : '服务器管理上限' }}</td>
                <td v-for="p in plans" :key="p.code">{{ formatLimit(p.maxServers, isEn ? '' : '台') }}</td>
              </tr>
              <tr>
                <td>{{ isEn ? 'Active Devices' : '多端登录设备上限' }}</td>
                <td v-for="p in plans" :key="p.code">{{ formatLimit(p.maxDevices, isEn ? '' : '台') }}</td>
              </tr>
              <tr>
                <td>{{ isEn ? 'Monthly AI Quota' : '小柚 AI 每月额度' }}</td>
                <td v-for="p in plans" :key="p.code">{{ formatLimit(p.aiQuotaMonthly, isEn ? '' : '次') }}</td>
              </tr>
              <tr v-for="row in comparisonRows" :key="row.key">
                <td>{{ row.label }}</td>
                <td v-for="p in plans" :key="p.code">
                  <span v-if="hasPlanEnt(p, row.key)" class="pr-yes"><Icon name="check" :size="15" /></span>
                  <span v-else class="pr-no">—</span>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>

      <!-- 常见问题 -->
      <section class="pr-faq">
        <h2>{{ isEn ? 'Frequently Asked Questions' : '常见问题' }}</h2>
        <div class="pr-faq-grid">
          <article v-for="item in faqs" :key="item.q" class="pr-faq-card">
            <h3>{{ item.q }}</h3>
            <p>{{ item.a }}</p>
          </article>
        </div>
      </section>
    </template>

    <!-- 易支付收银确认弹窗 -->
    <div v-if="checkoutPlan" class="pr-modal-mask" @click.self="checkoutPlan = null">
      <div class="pr-modal">
        <header class="pr-modal-head">
          <h3>{{ isEn ? 'Confirm Subscription' : '确认开通套餐' }}</h3>
          <button type="button" class="pr-close" @click="checkoutPlan = null">×</button>
        </header>
        <div class="pr-modal-body">
          <div class="pr-order-summary">
            <span>{{ checkoutPlan.name }} · {{ billingCycle === 'yearly' ? (isEn ? 'Yearly (365d)' : '年付（365天）') : (isEn ? 'Monthly (30d)' : '月付（30天）') }}</span>
            <strong>{{ formatPriceMain(checkoutPlan) }}</strong>
          </div>
          <div class="pr-pay-picker">
            <label>{{ isEn ? 'Payment Method' : '选择支付方式' }}</label>
            <div class="pr-pay-options">
              <button
                v-for="pt in paymentTypes"
                :key="pt"
                type="button"
                :class="{ active: selectedPayType === pt }"
                @click="selectedPayType = pt"
              >
                {{ payTypeLabel(pt) }}
              </button>
            </div>
          </div>
          <p v-if="checkoutError" class="pr-modal-error">{{ checkoutError }}</p>
        </div>
        <footer class="pr-modal-foot">
          <button type="button" class="pr-btn-cancel" @click="checkoutPlan = null">{{ isEn ? 'Cancel' : '取消' }}</button>
          <button type="button" class="pr-cta primary" :disabled="submitting" @click="submitCheckout">
            {{ submitting ? (isEn ? 'Redirecting…' : '正在前往收银台…') : (isEn ? 'Pay with Epay' : '前往易支付付款') }}
          </button>
        </footer>
      </div>
    </div>
  </main>
</template>

<style scoped>
.pr-stage {
  position: relative;
  z-index: 1;
  max-width: 1180px;
  margin: 0 auto;
  padding: 120px 24px 80px;
  display: flex;
  flex-direction: column;
  gap: 52px;
}

.pr-hero {
  text-align: center;
  max-width: 720px;
  margin: 0 auto;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 16px;
}
.pr-eyebrow {
  display: inline-flex;
  padding: 5px 14px;
  border-radius: 999px;
  font-size: 12.5px;
  font-weight: 600;
  color: var(--accent, #8fb3ff);
  background: rgba(143, 179, 255, 0.12);
  border: 1px solid rgba(143, 179, 255, 0.25);
}
.pr-hero h1 {
  margin: 0;
  font-size: clamp(28px, 4.2vw, 44px);
  line-height: 1.18;
  letter-spacing: -0.02em;
}
.pr-hero p {
  margin: 0;
  color: var(--muted, #9097a8);
  font-size: 15.5px;
  line-height: 1.65;
}

.pr-cycle-bar {
  margin-top: 8px;
  display: inline-flex;
  padding: 4px;
  border-radius: 999px;
  background: var(--card, rgba(255, 255, 255, 0.04));
  border: 1px solid var(--border, rgba(255, 255, 255, 0.1));
  backdrop-filter: blur(12px);
}
.pr-cycle-bar button {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 8px 18px;
  border-radius: 999px;
  border: 0;
  background: transparent;
  color: var(--muted, #9097a8);
  font-size: 13.5px;
  font-weight: 600;
  cursor: pointer;
  transition: all 0.2s ease;
}
.pr-cycle-bar button.active {
  background: linear-gradient(135deg, #3b82f6, #6366f1);
  color: #fff;
}
.pr-save-pill {
  font-style: normal;
  font-size: 11px;
  padding: 2px 7px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.18);
  color: #fff;
}

.pr-state-box {
  text-align: center;
  padding: 48px 20px;
  border-radius: 20px;
  background: var(--card);
  border: 1px solid var(--border);
  color: var(--muted);
}
.pr-state-box.pr-error {
  color: #f87171;
  border-color: rgba(248, 113, 113, 0.35);
}

.pr-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 18px;
  align-items: stretch;
}
.pr-card {
  display: flex;
  flex-direction: column;
  gap: 18px;
  padding: 24px 22px;
  border-radius: 22px;
  background: var(--card, rgba(255, 255, 255, 0.04));
  border: 1px solid var(--border, rgba(255, 255, 255, 0.1));
  backdrop-filter: blur(18px);
  transition: transform 0.22s ease, border-color 0.22s ease;
}
.pr-card:hover {
  transform: translateY(-3px);
  border-color: var(--border-strong, rgba(255, 255, 255, 0.2));
}
.pr-card.highlighted {
  border-color: rgba(99, 102, 241, 0.65);
  box-shadow: 0 18px 46px rgba(59, 130, 246, 0.14);
}
.pr-card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.pr-card-head h2 {
  margin: 0;
  font-size: 19px;
}
.pr-badge {
  font-size: 11px;
  font-weight: 700;
  padding: 3px 9px;
  border-radius: 999px;
  background: linear-gradient(135deg, rgba(59, 130, 246, 0.24), rgba(139, 92, 246, 0.28));
  color: #c7d2fe;
}
.pr-subtitle {
  margin: 8px 0 0;
  font-size: 13px;
  line-height: 1.5;
  color: var(--muted, #9097a8);
  min-height: 38px;
}

.pr-price-block {
  display: flex;
  align-items: baseline;
  gap: 6px;
  flex-wrap: wrap;
}
.pr-price {
  font-size: 32px;
  font-weight: 800;
  letter-spacing: -0.02em;
}
.pr-unit {
  font-size: 13px;
  color: var(--muted);
}
.pr-discount {
  font-size: 11.5px;
  padding: 2px 7px;
  border-radius: 999px;
  background: rgba(16, 185, 129, 0.18);
  color: #34d399;
}

.pr-quotas {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px;
  padding: 10px;
  border-radius: 14px;
  background: rgba(255, 255, 255, 0.03);
  border: 1px solid var(--border);
}
.pr-quotas div {
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.pr-quotas small {
  font-size: 11px;
  color: var(--muted);
}
.pr-quotas strong {
  font-size: 13px;
}

.pr-cta {
  width: 100%;
  padding: 11px 16px;
  border-radius: 12px;
  border: 1px solid var(--border-strong, rgba(255, 255, 255, 0.16));
  background: rgba(255, 255, 255, 0.06);
  color: inherit;
  font-size: 14px;
  font-weight: 600;
  cursor: pointer;
  transition: opacity 0.2s ease, transform 0.18s ease;
}
.pr-cta.primary {
  border: 0;
  background: linear-gradient(135deg, #3b82f6, #6366f1);
  color: #fff;
}
.pr-cta:hover { opacity: 0.92; }

.pr-features {
  margin: 0;
  padding: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 10px;
  font-size: 13px;
  line-height: 1.5;
  color: var(--muted);
}
.pr-features li {
  display: flex;
  align-items: flex-start;
  gap: 8px;
}
.pr-check {
  color: #34d399;
  flex-shrink: 0;
  margin-top: 2px;
}

.pr-compare h2,
.pr-faq h2 {
  margin: 0 0 18px;
  font-size: 22px;
  text-align: center;
}
.pr-table-wrap {
  overflow-x: auto;
  border-radius: 20px;
  background: var(--card);
  border: 1px solid var(--border);
  backdrop-filter: blur(14px);
}
.pr-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 13.5px;
}
.pr-table th,
.pr-table td {
  padding: 14px 16px;
  border-bottom: 1px solid var(--border);
  text-align: center;
}
.pr-table th:first-child,
.pr-table td:first-child {
  text-align: left;
  font-weight: 500;
}
.pr-table tbody tr:last-child td {
  border-bottom: 0;
}
.pr-yes {
  color: #34d399;
  display: inline-flex;
  align-items: center;
}
.pr-no {
  color: var(--muted);
  opacity: 0.45;
}

.pr-faq-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 16px;
}
.pr-faq-card {
  padding: 20px;
  border-radius: 18px;
  background: var(--card);
  border: 1px solid var(--border);
}
.pr-faq-card h3 {
  margin: 0 0 8px;
  font-size: 15px;
}
.pr-faq-card p {
  margin: 0;
  font-size: 13.5px;
  line-height: 1.6;
  color: var(--muted);
}

.pr-modal-mask {
  position: fixed;
  inset: 0;
  z-index: 2200;
  background: rgba(8, 12, 22, 0.72);
  backdrop-filter: blur(8px);
  display: grid;
  place-items: center;
  padding: 20px;
}
.pr-modal {
  width: min(440px, 100%);
  border-radius: 20px;
  background: var(--bg-soft, #141821);
  border: 1px solid var(--border-strong);
  padding: 22px;
  display: flex;
  flex-direction: column;
  gap: 18px;
}
.pr-modal-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
}
.pr-modal-head h3 { margin: 0; font-size: 17px; }
.pr-close {
  border: 0;
  background: transparent;
  color: var(--muted);
  font-size: 22px;
  cursor: pointer;
}
.pr-order-summary {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 14px;
  border-radius: 12px;
  background: rgba(255, 255, 255, 0.04);
  border: 1px solid var(--border);
}
.pr-order-summary strong { font-size: 20px; }
.pr-pay-picker {
  display: flex;
  flex-direction: column;
  gap: 10px;
  margin-top: 12px;
}
.pr-pay-picker label { font-size: 13px; color: var(--muted); }
.pr-pay-options {
  display: flex;
  gap: 10px;
  flex-wrap: wrap;
}
.pr-pay-options button {
  flex: 1;
  min-width: 100px;
  padding: 10px 14px;
  border-radius: 12px;
  border: 1px solid var(--border);
  background: transparent;
  color: inherit;
  cursor: pointer;
}
.pr-pay-options button.active {
  border-color: rgba(16, 185, 129, 0.7);
  background: rgba(16, 185, 129, 0.16);
  color: #34d399;
}
.pr-modal-error {
  margin: 12px 0 0;
  font-size: 13px;
  color: #f87171;
}
.pr-modal-foot {
  display: flex;
  gap: 10px;
}
.pr-btn-cancel {
  padding: 11px 16px;
  border-radius: 12px;
  border: 1px solid var(--border);
  background: transparent;
  color: inherit;
  cursor: pointer;
}

@media (max-width: 1060px) {
  .pr-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
@media (max-width: 720px) {
  .pr-grid,
  .pr-faq-grid { grid-template-columns: 1fr; }
}
</style>
