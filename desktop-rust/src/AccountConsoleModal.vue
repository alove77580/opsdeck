<script setup lang="ts">
// 作者：Lethe；创建日期：2026-12-18。
// 个人订阅控制台弹窗：展示套餐权益、AI 额度进度、兑换码一键激活与签名授权摘要。
import { computed, ref, watch } from 'vue'
import Icon from './Icon.vue'

const props = defineProps<{
  open: boolean
}>()

const emit = defineEmits<{
  close: []
  updated: [plan: string]
}>()

interface SubscriptionData {
  userId: string
  email?: string
  plan: string
  expiresAt?: string
  maxServers: number
  maxDevices: number
  aiQuotaMonthly: number
  aiUsedThisMonth?: number
  entitlements?: string[]
}

const loading = ref(false)
const redeeming = ref(false)
const error = ref('')
const feedback = ref('')
const copied = ref(false)
const redeemInput = ref('')
const sub = ref<SubscriptionData | null>(null)
const licenseToken = ref('')

const planNames: Record<string, string> = {
  free: '免费版 Free',
  pro: '专业版 Pro',
  team: '团队版 Team',
  enterprise: '企业版 Enterprise'
}

const entitlementLabels: Record<string, string> = {
  'core.release': '安全发布与一键回滚',
  'local.accelerate': '桌面端本机直连加速',
  'plugins.official': '官方签名插件市场',
  'db.workspace': '多库工作台',
  'db.release_link': '发布数据库联动变更',
  'db.dm8': '达梦 DM8 企业级支持',
  'ai.gateway': '小柚 AI 诊断与记忆',
  'sync.cloud': '多设备云端配置同步',
  'team.approval': '团队发布审批流',
  'team.audit': '团队操作审计日志',
  'license.offline': '企业离线 License 授权'
}

const aiPercent = computed(() => {
  const s = sub.value
  if (!s || !s.aiQuotaMonthly || s.aiQuotaMonthly <= 0) return 0
  return Math.min(100, Math.round(((s.aiUsedThisMonth || 0) / s.aiQuotaMonthly) * 100))
})

const tokenPreview = computed(() => {
  if (!licenseToken.value) return ''
  if (licenseToken.value.length <= 44) return licenseToken.value
  return `${licenseToken.value.slice(0, 24)}…${licenseToken.value.slice(-16)}`
})

function formatLimit(n?: number) {
  if (n == null || n <= 0) return '不限'
  return String(n)
}

function formatDate(v?: string) {
  if (!v) return '长期有效 / 免费基础权益'
  const d = new Date(v)
  return Number.isNaN(d.getTime()) ? v : d.toLocaleString('zh-CN')
}

async function loadSubscription() {
  loading.value = true
  error.value = ''
  try {
    const res = await fetch('/api/account/subscription', { cache: 'no-store' })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(data.error || '读取订阅信息失败')
    sub.value = data.subscription || null
    licenseToken.value = data.licenseToken || ''
  } catch (e) {
    error.value = (e as Error).message || '读取订阅信息失败'
  } finally {
    loading.value = false
  }
}

async function redeemCode() {
  const code = redeemInput.value.trim().toUpperCase()
  if (!code || redeeming.value) return
  redeeming.value = true
  error.value = ''
  feedback.value = ''
  try {
    const res = await fetch('/api/account/redeem', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-AutoShip-Request': '1' },
      body: JSON.stringify({ code })
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(data.error || '核销兑换码失败')
    redeemInput.value = ''
    feedback.value = `兑换成功！当前套餐已更新为 ${planNames[data.subscription?.plan] || data.subscription?.plan}`
    await loadSubscription()
    if (sub.value?.plan) emit('updated', sub.value.plan)
  } catch (e) {
    error.value = (e as Error).message || '核销兑换码失败'
  } finally {
    redeeming.value = false
  }
}

async function copyToken() {
  if (!licenseToken.value) return
  try {
    await navigator.clipboard.writeText(licenseToken.value)
    copied.value = true
    setTimeout(() => { copied.value = false }, 2000)
  } catch {
    error.value = '复制失败，请手动复制'
  }
}

watch(() => props.open, (v) => {
  if (v) {
    feedback.value = ''
    error.value = ''
    void loadSubscription()
  }
}, { immediate: true })
</script>

<template>
  <Teleport to="body">
    <div v-if="open" class="console-backdrop" @click.self="emit('close')">
      <section class="console-dialog" role="dialog" aria-modal="true" aria-label="个人控制台">
        <header class="console-head">
          <div>
            <span class="console-eyebrow">云舵账号与订阅</span>
            <h3>个人控制台</h3>
          </div>
          <button type="button" class="console-close" aria-label="关闭" @click="emit('close')">×</button>
        </header>

        <div v-if="loading" class="console-loading">正在加载订阅信息…</div>
        <template v-else-if="sub">
          <div class="plan-hero">
            <div>
              <span class="plan-pill" :data-plan="sub.plan">{{ planNames[sub.plan] || sub.plan }}</span>
              <p class="plan-expire">有效期：{{ formatDate(sub.expiresAt) }}</p>
            </div>
            <div class="plan-quotas">
              <div><small>服务器上限</small><strong>{{ formatLimit(sub.maxServers) }}</strong></div>
              <div><small>设备上限</small><strong>{{ formatLimit(sub.maxDevices) }}</strong></div>
              <div><small>本月 AI 额度</small><strong>{{ sub.aiQuotaMonthly <= 0 ? '不限' : `${sub.aiUsedThisMonth || 0} / ${sub.aiQuotaMonthly}` }}</strong></div>
            </div>
          </div>

          <div v-if="sub.aiQuotaMonthly > 0" class="ai-bar-wrap">
            <div class="ai-bar-head">
              <span>本月 AI 额度使用进度</span>
              <span>{{ aiPercent }}%</span>
            </div>
            <div class="ai-bar-track"><div class="ai-bar-fill" :style="{ width: `${aiPercent}%` }"></div></div>
          </div>

          <div class="console-section">
            <h4>已开通权益</h4>
            <div class="entitlement-grid">
              <span v-for="item in sub.entitlements || []" :key="item" class="entitlement-chip">
                <Icon name="check" :size="12" />
                <span>{{ entitlementLabels[item] || item }}</span>
              </span>
            </div>
          </div>

          <div class="console-section">
            <h4>兑换码激活 / 续费升级</h4>
            <form class="redeem-row" @submit.prevent="redeemCode">
              <input v-model="redeemInput" type="text" placeholder="输入 OPSD-XXXX-XXXX-XXXX 兑换码" :disabled="redeeming">
              <button type="submit" class="console-primary" :disabled="redeeming || !redeemInput.trim()">
                {{ redeeming ? '核销中…' : '立即激活' }}
              </button>
            </form>
          </div>

          <div v-if="licenseToken" class="console-section">
            <div class="token-head">
              <h4>Ed25519 短期签名授权令牌（7 天有效 · 14 天宽限）</h4>
              <button type="button" class="console-secondary" @click="copyToken">{{ copied ? '已复制' : '复制完整令牌' }}</button>
            </div>
            <code class="token-box">{{ tokenPreview }}</code>
          </div>
        </template>

        <p v-if="error" class="console-error" role="alert">{{ error }}</p>
        <p v-if="feedback" class="console-ok">{{ feedback }}</p>
      </section>
    </div>
  </Teleport>
</template>

<style scoped>
.console-backdrop {
  position: fixed;
  inset: 0;
  z-index: 2100;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 20px;
  background: rgba(8, 12, 22, 0.68);
  backdrop-filter: blur(10px);
}
.console-dialog {
  width: min(640px, 100%);
  max-height: 90vh;
  overflow: auto;
  border-radius: 20px;
  padding: 24px;
  background: #111827;
  color: #f3f4f6;
  border: 1px solid rgba(255, 255, 255, 0.12);
  box-shadow: 0 24px 64px rgba(0, 0, 0, 0.52);
  display: flex;
  flex-direction: column;
  gap: 16px;
}
.console-head {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
}
.console-eyebrow {
  font-size: 11px;
  color: #60a5fa;
  font-weight: 600;
  letter-spacing: 0.08em;
}
.console-head h3 {
  margin: 4px 0 0;
  font-size: 20px;
}
.console-close {
  width: 30px;
  height: 30px;
  border-radius: 10px;
  border: 1px solid rgba(255, 255, 255, 0.12);
  background: rgba(255, 255, 255, 0.06);
  color: #e5e7eb;
  font-size: 18px;
  cursor: pointer;
}
.console-loading {
  padding: 28px;
  text-align: center;
  color: #9ca3af;
}
.plan-hero {
  padding: 16px 18px;
  border-radius: 16px;
  background: linear-gradient(135deg, rgba(37, 99, 235, 0.2), rgba(16, 185, 129, 0.12));
  border: 1px solid rgba(96, 165, 250, 0.3);
  display: flex;
  justify-content: space-between;
  align-items: center;
  flex-wrap: wrap;
  gap: 14px;
}
.plan-pill {
  display: inline-block;
  padding: 4px 12px;
  border-radius: 999px;
  background: rgba(59, 130, 246, 0.25);
  color: #dbeafe;
  font-size: 13px;
  font-weight: 700;
}
.plan-pill[data-plan="pro"] { background: rgba(16, 185, 129, 0.24); color: #a7f3d0; }
.plan-pill[data-plan="team"] { background: rgba(139, 92, 246, 0.28); color: #ddd6fe; }
.plan-pill[data-plan="enterprise"] { background: rgba(245, 158, 11, 0.28); color: #fde68a; }
.plan-expire {
  margin: 8px 0 0;
  font-size: 12.5px;
  color: #cbd5e1;
}
.plan-quotas {
  display: flex;
  gap: 16px;
}
.plan-quotas div {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.plan-quotas small {
  font-size: 11px;
  color: #94a3b8;
}
.plan-quotas strong {
  font-size: 15px;
  color: #ffffff;
}
.ai-bar-wrap {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.ai-bar-head {
  display: flex;
  justify-content: space-between;
  font-size: 12px;
  color: #cbd5e1;
}
.ai-bar-track {
  height: 7px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.08);
  overflow: hidden;
}
.ai-bar-fill {
  height: 100%;
  background: linear-gradient(90deg, #3b82f6, #10b981);
}
.console-section {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.console-section h4 {
  margin: 0;
  font-size: 13.5px;
  color: #e2e8f0;
}
.entitlement-grid {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.entitlement-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 5px 10px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.06);
  border: 1px solid rgba(255, 255, 255, 0.1);
  font-size: 12px;
  color: #e2e8f0;
}
.redeem-row {
  display: flex;
  gap: 8px;
}
.redeem-row input {
  flex: 1;
  height: 38px;
  padding: 0 12px;
  border-radius: 10px;
  border: 1px solid rgba(255, 255, 255, 0.14);
  background: rgba(255, 255, 255, 0.05);
  color: #f8fafc;
  font-size: 13px;
}
.console-primary {
  height: 38px;
  padding: 0 16px;
  border: 0;
  border-radius: 10px;
  background: linear-gradient(135deg, #2563eb, #3b82f6);
  color: #fff;
  font-weight: 600;
  font-size: 13px;
  cursor: pointer;
}
.console-primary:disabled { opacity: 0.55; cursor: not-allowed; }
.console-secondary {
  padding: 5px 10px;
  border-radius: 8px;
  border: 1px solid rgba(255, 255, 255, 0.16);
  background: rgba(255, 255, 255, 0.06);
  color: #e2e8f0;
  font-size: 12px;
  cursor: pointer;
}
.token-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
}
.token-box {
  display: block;
  padding: 10px 12px;
  border-radius: 10px;
  background: rgba(0, 0, 0, 0.35);
  border: 1px solid rgba(255, 255, 255, 0.08);
  font-size: 12px;
  color: #93c5fd;
  word-break: break-all;
}
.console-error {
  margin: 0;
  padding: 9px 11px;
  border-radius: 10px;
  background: rgba(239, 68, 68, 0.14);
  border: 1px solid rgba(239, 68, 68, 0.35);
  color: #fca5a5;
  font-size: 12.5px;
}
.console-ok {
  margin: 0;
  padding: 9px 11px;
  border-radius: 10px;
  background: rgba(16, 185, 129, 0.14);
  border: 1px solid rgba(16, 185, 129, 0.35);
  color: #6ee7b7;
  font-size: 12.5px;
}
</style>
