<script setup lang="ts">
// 作者：Lethe；创建日期：2026-12-18。
// 个人控制台：左侧悬浮导航卡片 + 右侧分组列表形态，支持总览、服务器、设备远程登出、头像上传与订阅兑换。
import { computed, reactive, ref, watch } from 'vue'
import Icon from './Icon.vue'
import PlanAvatar from './PlanAvatar.vue'
import CloudAuthModal from './CloudAuthModal.vue'
import { workspaceMessages, accountMessages, formatRelativeTime, locale, messages } from './i18n'

interface AccountUser {
  id?: string
  username: string
  name?: string
  email?: string
  avatar?: string
  plan?: string
  role?: string
  isSuper?: boolean
}

const props = defineProps<{
  open: boolean
  embedded?: boolean
  user?: AccountUser | null
  canAdmin?: boolean
}>()

const emit = defineEmits<{
  close: []
  updated: [plan: string]
  avatarUpdated: [avatar: string]
  openAdmin: []
  openWeb: []
  openHome: []
  logout: []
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

interface DeviceItem {
  id: string
  deviceName: string
  clientType: 'desktop' | 'web'
  platform: string
  arch?: string
  appVersion?: string
  ip?: string
  lastActive: string
  expiresAt: string
  current: boolean
}

interface ServerItem {
  id: string
  name: string
  host: string
  port: number
  username: string
  production: boolean
  readOnly: boolean
  hasCredentials: boolean
}

const t = computed(() => messages.value.console)
const activeSection = ref<'overview' | 'servers' | 'devices' | 'subscription' | 'relays' | 'points' | 'profile' | 'workspaces'>('devices')
const loading = ref(false)
const redeeming = ref(false)
const uploadingAvatar = ref(false)
const loggingOutId = ref('')
const error = ref('')
const feedback = ref('')
const redeemInput = ref('')
const avatarInputRef = ref<HTMLInputElement | null>(null)
const currentAvatar = ref<string | null>(null)

const sub = ref<SubscriptionData | null>(null)
const devices = ref<DeviceItem[]>([])
const maxDevices = ref(0)
const servers = ref<ServerItem[]>([])
const maxServers = ref(0)

// 在线易支付下单与本机/离线 License 授权状态
const pricingPlans = ref<any[]>([])
const epayEnabled = ref(false)
const paymentTypes = ref<string[]>([])
const buyPlan = ref('pro')
const buyCycle = ref<'monthly' | 'yearly'>('monthly')
const buyPayType = ref('alipay')
const creatingOrder = ref(false)

const licenseStatus = ref<any>(null)
const latestLicenseToken = ref('')
const latestPublicKey = ref('')
const offlineTokenInput = ref('')
const showOfflineImport = ref(false)
const licenseBusy = ref(false)

const purchasablePlans = computed(() =>
  pricingPlans.value.filter(p => p.purchasable && ((buyCycle.value === 'yearly' ? p.yearlyPriceCents : p.monthlyPriceCents) > 0))
)
const selectedBuyPlan = computed(() =>
  purchasablePlans.value.find(p => p.code === buyPlan.value) || purchasablePlans.value[0] || null
)
const selectedBuyAmountText = computed(() => {
  const p = selectedBuyPlan.value
  if (!p) return '¥0.00'
  const cents = buyCycle.value === 'yearly' ? p.yearlyPriceCents : p.monthlyPriceCents
  return `¥${((Number(cents) || 0) / 100).toFixed(2)}`
})

const planNames = computed<Record<string, string>>(() => ({
  free: locale.value === 'en-US' ? 'Free' : '免费版 Free',
  pro: locale.value === 'en-US' ? 'Pro' : '专业版 Pro',
  team: locale.value === 'en-US' ? 'Team' : '团队版 Team',
  enterprise: locale.value === 'en-US' ? 'Enterprise' : '企业版 Enterprise',
}))

const entitlementLabels = computed<Record<string, string>>(() =>
  locale.value === 'en-US'
    ? {
        'core.release': 'Safe Releases & Rollback',
        'local.accelerate': 'Desktop Local Acceleration',
        'plugins.official': 'Signed Plugin Marketplace',
        'db.workspace': 'Multi-DB Workspace',
        'db.release_link': 'Release-Linked SQL',
        'db.dm8': 'Dameng DM8 Enterprise',
        'ai.gateway': 'AI Diagnostics & Memory',
        'sync.cloud': 'Multi-Device Cloud Sync',
        'team.approval': 'Team Release Approvals',
        'team.audit': 'Team Audit Logs',
        'license.offline': 'Offline License Support',
      }
    : {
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
        'license.offline': '企业离线 License 授权',
      }
)

const displayName = computed(() => profile.value?.name || props.user?.name || props.user?.username || 'OpsDeck')
const displayEmail = computed(() => profile.value?.email || props.user?.email || sub.value?.email || props.user?.username || '')
const effectiveAvatar = computed(() => currentAvatar.value ?? props.user?.avatar ?? '')
const effectivePlan = computed(() => sub.value?.plan || props.user?.plan || 'free')

const devicesQuotaText = computed(() => {
  const limit = maxDevices.value || sub.value?.maxDevices || 0
  if (limit <= 0) return t.value.devicesQuotaUnlimited.replace('{used}', String(devices.value.length))
  return t.value.devicesQuota.replace('{used}', String(devices.value.length)).replace('{max}', String(limit))
})

const serversQuotaText = computed(() => {
  const limit = serverWorkspaceId.value ? maxServers.value : (sub.value?.maxServers || 0)
  if (limit <= 0) return t.value.serversQuotaUnlimited.replace('{used}', String(servers.value.length))
  return t.value.serversQuota.replace('{used}', String(servers.value.length)).replace('{max}', String(limit))
})

function formatLimit(n?: number) {
  if (n == null || n <= 0) return t.value.unlimited
  return String(n)
}

function formatDate(v?: string) {
  if (!v) return t.value.forever
  const d = new Date(v)
  return Number.isNaN(d.getTime()) ? v : d.toLocaleString(locale.value)
}

function deviceMetaLine(d: DeviceItem): string {
  const parts: string[] = []
  if (d.platform) parts.push(d.platform)
  if (d.arch) parts.push(d.arch)
  if (d.appVersion) parts.push(`OpsDeck ${d.appVersion}`)
  else if (d.clientType === 'web' && d.ip) parts.push(d.ip)
  parts.push(formatRelativeTime(d.lastActive, locale.value))
  return parts.join(' · ')
}

async function loadAll() {
  loading.value = true
  error.value = ''
  try {
    const [subRes, devRes, pricingRes] = await Promise.all([
      fetch('/api/account/subscription', { cache: 'no-store' }),
      fetch('/api/account/devices', { cache: 'no-store' }),
      fetch('/api/public/pricing', { cache: 'no-store' }).catch(() => null),
    ])
    const subData = await subRes.json().catch(() => ({}))
    if (!subRes.ok) throw new Error(subData.error || '读取订阅信息失败')
    sub.value = subData.subscription || null
    latestLicenseToken.value = subData.licenseToken || ''
    latestPublicKey.value = subData.publicKey || ''
    if (props.user?.avatar !== undefined) {
      currentAvatar.value = props.user.avatar || ''
    }

    if (devRes.ok) {
      const devData = await devRes.json().catch(() => ({}))
      devices.value = Array.isArray(devData.devices) ? devData.devices : []
      maxDevices.value = typeof devData.maxDevices === 'number' ? devData.maxDevices : (sub.value?.maxDevices || 0)
    }
    await loadServerTabs()
    if (pricingRes?.ok) {
      const pData = await pricingRes.json().catch(() => ({}))
      pricingPlans.value = Array.isArray(pData.plans) ? pData.plans : []
      epayEnabled.value = Boolean(pData.epayEnabled)
      paymentTypes.value = Array.isArray(pData.paymentTypes) ? pData.paymentTypes : []
      if (paymentTypes.value.length && !paymentTypes.value.includes(buyPayType.value)) {
        buyPayType.value = paymentTypes.value[0]
      }
      if (purchasablePlans.value.length && !purchasablePlans.value.some(p => p.code === buyPlan.value)) {
        buyPlan.value = purchasablePlans.value[0].code
      }
    }
    // 桌面端或已激活离线授权实例同步读取 Ed25519 授权状态
    await loadLicenseStatus()
    // 若是从易支付同步跳转返回，自动切到订阅页并提示支付成功
    if (typeof window !== 'undefined') {
      const params = new URLSearchParams(window.location.search)
      if (params.get('paid') === '1') {
        activeSection.value = 'subscription'
        feedback.value = '支付已确认，套餐权益已自动生效！'
        params.delete('paid')
        params.delete('order')
        const nextUrl = window.location.pathname + (params.toString() ? `?${params.toString()}` : '')
        window.history.replaceState({}, '', nextUrl)
      }
    }
  } catch (e) {
    error.value = (e as Error).message || '读取账号信息失败'
  } finally {
    loading.value = false
  }
}

async function loadLicenseStatus() {
  try {
    const deskRes = await fetch('/_desktop/license', { cache: 'no-store' }).catch(() => null)
    if (deskRes?.ok) {
      licenseStatus.value = await deskRes.json()
      return
    }
    const apiRes = await fetch('/api/license/status', { cache: 'no-store' }).catch(() => null)
    if (apiRes?.ok) {
      licenseStatus.value = await apiRes.json()
    }
  } catch { /* 静默忽略 */ }
}

async function syncCloudLicenseNow() {
  if (!latestLicenseToken.value || !latestPublicKey.value || licenseBusy.value) return
  licenseBusy.value = true
  error.value = ''
  feedback.value = ''
  try {
    const payload = { token: latestLicenseToken.value, publicKey: latestPublicKey.value, source: 'cloud' }
    let res = await fetch('/_desktop/license/sync', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-AutoShip-Request': '1' },
      body: JSON.stringify(payload),
    }).catch(() => null)
    if (!res || res.status === 404 || res.status === 405) {
      res = await fetch('/api/license/activate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-AutoShip-Request': '1' },
        body: JSON.stringify(payload),
      })
    }
    const data = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(data.error || '同步授权令牌失败')
    licenseStatus.value = data
    feedback.value = 'Ed25519 授权令牌已校验并同步至本机生效'
  } catch (e) {
    error.value = (e as Error).message || '同步授权失败'
  } finally {
    licenseBusy.value = false
  }
}

async function importOfflineLicense() {
  const token = offlineTokenInput.value.trim()
  if (!token || licenseBusy.value) return
  licenseBusy.value = true
  error.value = ''
  feedback.value = ''
  try {
    const payload = {
      token,
      source: 'offline',
    }
    let res = await fetch('/_desktop/license/sync', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-AutoShip-Request': '1' },
      body: JSON.stringify(payload),
    }).catch(() => null)
    if (!res || res.status === 404 || res.status === 405) {
      res = await fetch('/api/license/activate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-AutoShip-Request': '1' },
        body: JSON.stringify(payload),
      })
    }
    const data = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(data.error || '离线 License 验签失败')
    licenseStatus.value = data
    offlineTokenInput.value = ''
    showOfflineImport.value = false
    feedback.value = `离线授权导入成功，当前生效套餐：${planNames.value[data.plan] || data.plan}`
    if (data.plan) emit('updated', data.plan)
  } catch (e) {
    error.value = (e as Error).message || '离线 License 导入失败'
  } finally {
    licenseBusy.value = false
  }
}

async function createEpayOrder() {
  if (!selectedBuyPlan.value || creatingOrder.value) return
  creatingOrder.value = true
  error.value = ''
  feedback.value = ''
  try {
    const res = await fetch('/api/account/orders', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-AutoShip-Request': '1' },
      body: JSON.stringify({
        plan: selectedBuyPlan.value.code,
        billingCycle: buyCycle.value,
        payType: buyPayType.value,
      }),
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(data.error || '创建支付订单失败')
    if (data.payUrl) {
      window.location.assign(data.payUrl)
    }
  } catch (e) {
    error.value = (e as Error).message || '发起支付失败'
  } finally {
    creatingOrder.value = false
  }
}

function formatUnixTime(sec?: number) {
  if (!sec) return '长期有效'
  return new Date(sec * 1000).toLocaleString(locale.value)
}

function licenseStatusText(status?: string) {
  if (status === 'active') return 'Ed25519 验签通过'
  if (status === 'grace') return '离线宽限期中'
  if (status === 'expired') return '已过期（回落免费版）'
  if (status === 'invalid') return '签名无效'
  return '尚未同步本机令牌'
}

function payTypeLabel(type: string) {
  if (type === 'alipay') return '支付宝'
  if (type === 'wxpay') return '微信支付'
  if (type === 'qqpay') return 'QQ 钱包'
  return type
}

async function logoutDevice(device: DeviceItem) {
  if (loggingOutId.value) return
  loggingOutId.value = device.id
  error.value = ''
  feedback.value = ''
  try {
    const res = await fetch(`/api/account/devices/${encodeURIComponent(device.id)}/logout`, {
      method: 'POST',
      headers: { 'X-AutoShip-Request': '1' },
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(data.error || '登出设备失败')
    if (data.loggedOutCurrent) {
      emit('logout')
      return
    }
    devices.value = devices.value.filter(item => item.id !== device.id)
  } catch (e) {
    error.value = (e as Error).message || '登出设备失败'
  } finally {
    loggingOutId.value = ''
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
    const nextPlan = planNames.value[data.subscription?.plan] || data.subscription?.plan
    feedback.value = t.value.redeemSuccess.replace('{plan}', nextPlan)
    await loadAll()
    if (sub.value?.plan) emit('updated', sub.value.plan)
  } catch (e) {
    error.value = (e as Error).message || '核销兑换码失败'
  } finally {
    redeeming.value = false
  }
}

function triggerAvatarSelect() {
  if (uploadingAvatar.value) return
  avatarInputRef.value?.click()
}

// 将用户选择的图片居中裁剪为 256×256 并压缩，控制体积小且清晰
async function compressAvatarFile(file: File): Promise<string> {
  if (!file.type.startsWith('image/')) {
    throw new Error('请选择 PNG、JPG 或 WebP 格式的图片')
  }
  if (file.size > 5 * 1024 * 1024) {
    throw new Error('原始图片不能超过 5MB')
  }
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result || ''))
    reader.onerror = () => reject(new Error('读取图片失败'))
    reader.readAsDataURL(file)
  })
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image()
    el.onload = () => resolve(el)
    el.onerror = () => reject(new Error('图片解析失败，请更换其他图片'))
    el.src = dataUrl
  })
  const side = Math.min(img.naturalWidth || img.width, img.naturalHeight || img.height)
  const sx = Math.max(0, Math.floor(((img.naturalWidth || img.width) - side) / 2))
  const sy = Math.max(0, Math.floor(((img.naturalHeight || img.height) - side) / 2))
  const canvas = document.createElement('canvas')
  canvas.width = 256
  canvas.height = 256
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('浏览器不支持头像压缩')
  ctx.drawImage(img, sx, sy, side, side, 0, 0, 256, 256)

  let out = canvas.toDataURL('image/webp', 0.86)
  if (!out.startsWith('data:image/webp;base64,') || out.length > 260_000) {
    out = canvas.toDataURL('image/jpeg', 0.84)
  }
  if (out.length > 320_000) {
    out = canvas.toDataURL('image/jpeg', 0.68)
  }
  return out
}

async function onAvatarFileChange(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file || uploadingAvatar.value) return
  uploadingAvatar.value = true
  error.value = ''
  feedback.value = ''
  try {
    const compressed = await compressAvatarFile(file)
    const res = await fetch('/api/account/avatar', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-AutoShip-Request': '1' },
      body: JSON.stringify({ avatar: compressed }),
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(data.error || '上传头像失败')
    currentAvatar.value = data.avatar || compressed
    feedback.value = a.value.success
    emit('avatarUpdated', currentAvatar.value || '')
  } catch (e) {
    error.value = (e as Error).message || '上传头像失败'
  } finally {
    uploadingAvatar.value = false
  }
}

async function removeAvatar() {
  if (uploadingAvatar.value || !effectiveAvatar.value) return
  uploadingAvatar.value = true
  error.value = ''
  feedback.value = ''
  try {
    const res = await fetch('/api/account/avatar', {
      method: 'DELETE',
      headers: { 'X-AutoShip-Request': '1' },
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(data.error || '清除头像失败')
    currentAvatar.value = ''
    feedback.value = a.value.success
    emit('avatarUpdated', '')
  } catch (e) {
    error.value = (e as Error).message || '清除头像失败'
  } finally {
    uploadingAvatar.value = false
  }
}


// 仅允许维护个人中继配置，优质标记由管理员评审。
const a = accountMessages
interface RelayItem {
  id: string; name: string; host: string; port: number; enabled: boolean; status: string
  monthlyQuotaGb: number; resetDay: number; note?: string; usedBytes?: number; quotaBytes?: number
  isPremium?: boolean; onlineSeconds?: number; totalPointsEarned?: number
}
interface OAuthBinding { provider: string; enabled?: boolean; bound?: boolean; nickname?: string; avatar?: string; tierName?: string; trustLevel?: number; boundAt?: string }
interface AccountProfile { id: string; username: string; name?: string; email?: string; avatar?: string; role?: string; hasPassword: boolean; smtpConfigured: boolean; cloudMode?: boolean; oauthBindings?: OAuthBinding[] }
interface PointItem { id: string; name: string; description?: string; cost: number; rewardType?: string; rewardAmount?: number }
interface PointLedger { id?: string; at: string; reason: string; delta: number; balance: number; note?: string }
interface PointData { balance: number; totalEarned: number; totalSpent: number; premiumRelayExpiresAt?: string; bonusServers: number; bonusDevices: number; ledger: PointLedger[]; config?: Record<string, number>; items: PointItem[] }
const sectionLoading = ref(false)
const actionBusy = ref(false)
const profile = ref<AccountProfile | null>(null)
const profileName = ref('')
const bindings = ref<OAuthBinding[]>([])
const oauthProviders = ref<{ provider: string; enabled: boolean }[]>([])
const relayNodes = ref<RelayItem[]>([])
const maxUserRelays = ref(0)
const pointsConfig = ref<Record<string, number>>({})
const pointData = ref<PointData | null>(null)
const quantities = reactive<Record<string, number>>({})
const relayEditor = ref(false)
const relayEditingId = ref('')
const relayForm = reactive({ name: '', host: '', port: 18443, monthlyQuotaGb: 0, resetDay: 1, note: '' })
const relaySecret = ref<{ token: string; installCommand: string } | null>(null)
const passwordForm = reactive({ currentPassword: '', newPassword: '', confirmPassword: '' })
const emailForm = reactive({ email: '', code: '', oldCode: '', password: '', method: 'code' })
const changingEmail = ref(false)
const showReset = ref(false)
const codeCooldowns = reactive<Record<string, number>>({})
const codeSending = ref('')
const premiumDays = computed(() => Math.max(0, Math.ceil((new Date(pointData.value?.premiumRelayExpiresAt || '').getTime() - Date.now()) / 86400000)) || 0)
const relayRules = computed(() => a.value.rules.replace('{hours}', String((pointsConfig.value.intervalSeconds ?? 3600) / 3600)).replace('{points}', String(pointsConfig.value.pointsPerInterval ?? 1)).replace('{multiplier}', String(pointsConfig.value.premiumMultiplier ?? 2)).replace('{cap}', String(pointsConfig.value.dailyCapPerNode ?? 0)))
const providerCards = computed(() => ['github', 'google', 'nodeloc'].map(provider => ({ provider, label: provider === 'github' ? 'GitHub' : provider === 'google' ? 'Google' : 'NodeLoc', binding: bindings.value.find(b => b.provider === provider && b.bound !== false), enabled: bindings.value.some(b => b.provider === provider && b.enabled) || oauthProviders.value.some(p => p.provider === provider && p.enabled) })))
const oauthNotice = ref<{ error: string; feedback: string } | null>(null)
async function accountRequest(path: string, method = 'GET', payload?: unknown) {
  const response = await fetch(path, { method, cache: 'no-store', headers: { 'Content-Type': 'application/json', 'X-AutoShip-Request': '1' }, ...(payload === undefined ? {} : { body: JSON.stringify(payload) }) })
  const data = await response.json().catch(() => ({}))
  if (!response.ok) throw new Error(data.error || a.value.failed)
  return data
}
// 组织管理复用账号请求与操作锁，所有权限仍由服务端最终校验。
interface ConsoleWorkspace {
  id: string
  name: string
  type: string
  role?: string
  myRole?: string
  ownerId?: string
  ownerUserId?: string
  serverCount?: number
  memberCount?: number
  maxMembers?: number
  maxOrgMembers?: number
}
interface WorkspaceMember {
  userId: string
  username?: string
  name?: string
  email?: string
  role: string
  restrictServers?: boolean
  allowedServerIds?: string[]
}
interface WorkspaceInvite {
  token: string
  role: string
  inviteUrl?: string
  expiresAt?: string
  maxUses?: number
  usedCount?: number
  uses?: number
  revoked?: boolean
  revokedAt?: string
}
const w = workspaceMessages
const workspaces = ref<ConsoleWorkspace[]>([])
const workspaceQuota = reactive({ createdOrgs: 0, maxCreateOrgs: 0, joinedOrgs: 0, maxJoinOrgs: 0 })
const currentWorkspaceId = ref('')
const organizationName = ref('')
const selectedWorkspace = ref<ConsoleWorkspace | null>(null)
const workspacePanel = ref<'members' | 'invites' | 'settings'>('members')
const workspaceMembers = ref<WorkspaceMember[]>([])
const workspaceInvites = ref<WorkspaceInvite[]>([])
const workspaceRename = ref('')
const dissolveConfirmation = ref('')
const workspaceDetailLoading = ref(false)
const workspaceDetailError = ref('')
const inviteForm = reactive({ role: 'viewer', expiresHours: 168, maxUses: 1 })
const createdInviteUrl = ref('')
const editingServerMemberId = ref('')
const orgServers = ref<Array<{ id: string; name: string; host: string; port: number }>>([])
const orgServersLoading = ref(false)
const memberRestrictServers = ref(false)
const memberAllowedServerIds = ref<string[]>([])
let workspaceDetailVersion = 0
function personalWorkspace(ws: ConsoleWorkspace) { return ws.type === 'personal' }
function workspaceRole(ws: ConsoleWorkspace) { return ws.role || ws.myRole || ((ws.ownerUserId || ws.ownerId) === props.user?.id ? 'owner' : 'member') }
function manageWorkspace(ws: ConsoleWorkspace) { return !personalWorkspace(ws) && ['owner', 'admin'].includes(workspaceRole(ws)) }
function editableMember(ws: ConsoleWorkspace, member: WorkspaceMember) {
  return manageWorkspace(ws) && member.role !== 'owner' && member.userId !== props.user?.id && (workspaceRole(ws) === 'owner' || member.role !== 'admin')
}
function roleName(role?: string) { return role === 'owner' ? w.value.owner : role === 'admin' ? w.value.admin : role === 'ops' ? w.value.ops : role === 'developer' ? w.value.developer : role === 'viewer' ? w.value.viewer : w.value.member }
function workspacePath(ws: ConsoleWorkspace) { return `/api/workspaces/${encodeURIComponent(ws.id)}` }
async function loadWorkspaces() {
  const data = await accountRequest('/api/workspaces')
  workspaces.value = Array.isArray(data.workspaces) ? data.workspaces : []
  currentWorkspaceId.value = data.currentWorkspaceId || ''
  Object.assign(workspaceQuota, { createdOrgs: 0, maxCreateOrgs: 0, joinedOrgs: 0, maxJoinOrgs: 0 }, data.quota || {})
  if (selectedWorkspace.value) {
    selectedWorkspace.value = workspaces.value.find(ws => ws.id === selectedWorkspace.value?.id) || null
  }
}
function createOrganization() {
  if (!organizationName.value.trim()) return
  void perform(async () => {
    await accountRequest('/api/workspaces', 'POST', { name: organizationName.value.trim() })
    organizationName.value = ''
    await loadWorkspaces()
  })
}
function clearWorkspaceSelection(id: string) {
  try { if (localStorage.getItem('opsdeck_active_workspace') === id) localStorage.removeItem('opsdeck_active_workspace') }
  catch { /* 清理失败不影响已完成的退出或解散操作，工作台仍会校验空间权限。 */ }
}
function enterWorkspace(ws: ConsoleWorkspace) {
  try { localStorage.setItem('opsdeck_active_workspace', ws.id); location.assign('/web') }
  catch { error.value = w.value.storageError }
}
async function openWorkspacePanel(ws: ConsoleWorkspace, panel: 'members' | 'invites' | 'settings') {
  const version = ++workspaceDetailVersion
  selectedWorkspace.value = ws
  workspacePanel.value = panel
  inviteForm.role = 'viewer'
  workspaceRename.value = ws.name
  dissolveConfirmation.value = ''
  createdInviteUrl.value = ''
  workspaceMembers.value = []; workspaceInvites.value = []
  editingServerMemberId.value = ''
  workspaceDetailError.value = ''
  workspaceDetailLoading.value = true
  try {
    if (panel === 'members') {
      const data = await accountRequest(`${workspacePath(ws)}/members`)
      if (version === workspaceDetailVersion) workspaceMembers.value = Array.isArray(data) ? data : data.members || []
    } else if (panel === 'invites') {
      const data = await accountRequest(`${workspacePath(ws)}/invites`)
      if (version === workspaceDetailVersion) workspaceInvites.value = Array.isArray(data) ? data : data.invites || []
    }
  } catch (e) { if (version === workspaceDetailVersion) workspaceDetailError.value = (e as Error).message }
  finally { if (version === workspaceDetailVersion) workspaceDetailLoading.value = false }
}
function closeWorkspacePanel() { ++workspaceDetailVersion; selectedWorkspace.value = null; editingServerMemberId.value = ''; workspaceDetailLoading.value = false }
async function toggleMemberServerEditor(ws: ConsoleWorkspace, member: WorkspaceMember) {
  if (editingServerMemberId.value === member.userId) {
    editingServerMemberId.value = ''
    return
  }
  editingServerMemberId.value = member.userId
  memberRestrictServers.value = Boolean(member.restrictServers)
  memberAllowedServerIds.value = Array.isArray(member.allowedServerIds) ? [...member.allowedServerIds] : []
  orgServersLoading.value = true
  try {
    const data = await accountRequest(`/api/account/servers?workspaceId=${encodeURIComponent(ws.id)}`)
    const list = Array.isArray(data?.servers) ? data.servers : Array.isArray(data) ? data : []
    orgServers.value = list.map((s: any) => ({ id: s.id, name: s.name || s.host, host: s.host, port: Number(s.port || 22) }))
  } catch (e) {
    error.value = (e as Error).message
  } finally {
    orgServersLoading.value = false
  }
}
function toggleAllowedServer(serverId: string) {
  const idx = memberAllowedServerIds.value.indexOf(serverId)
  if (idx >= 0) memberAllowedServerIds.value.splice(idx, 1)
  else memberAllowedServerIds.value.push(serverId)
}
function saveMemberServers(ws: ConsoleWorkspace, member: WorkspaceMember) {
  void perform(async () => {
    await accountRequest(`${workspacePath(ws)}/members/${encodeURIComponent(member.userId)}`, 'PATCH', {
      restrictServers: memberRestrictServers.value,
      allowedServerIds: memberRestrictServers.value ? memberAllowedServerIds.value : [],
    })
    editingServerMemberId.value = ''
    await openWorkspacePanel(ws, 'members')
  })
}
function changeMemberRole(ws: ConsoleWorkspace, member: WorkspaceMember, event: Event) {
  const control = event.target as HTMLSelectElement
  const role = control.value
  control.value = member.role
  void perform(async () => {
    await accountRequest(`${workspacePath(ws)}/members/${encodeURIComponent(member.userId)}`, 'PATCH', { role })
    await openWorkspacePanel(ws, 'members')
  })
}
function removeWorkspaceMember(ws: ConsoleWorkspace, member?: WorkspaceMember) {
  const userId = member?.userId || props.user?.id
  if (!userId || !window.confirm(member ? w.value.removeConfirm : w.value.leaveConfirm)) return
  void perform(async () => {
    await accountRequest(`${workspacePath(ws)}/members/${encodeURIComponent(userId)}`, 'DELETE')
    if (!member) {
      clearWorkspaceSelection(ws.id)
      closeWorkspacePanel()
    } else await openWorkspacePanel(ws, 'members')
    await loadWorkspaces()
  })
}
function generateInvite(ws: ConsoleWorkspace) {
  void perform(async () => {
    const data = await accountRequest(`${workspacePath(ws)}/invites`, 'POST', {
      role: inviteForm.role, expiresHours: Math.max(1, Math.floor(inviteForm.expiresHours)), maxUses: Math.max(0, Math.floor(inviteForm.maxUses)),
    })
    await openWorkspacePanel(ws, 'invites')
    createdInviteUrl.value = data.inviteUrl || data.invite?.inviteUrl || ''
  })
}
function revokeInvite(ws: ConsoleWorkspace, invite: WorkspaceInvite) {
  if (!window.confirm(w.value.revokeConfirm)) return
  void perform(async () => {
    await accountRequest(`${workspacePath(ws)}/invites/${encodeURIComponent(invite.token)}`, 'DELETE')
    await openWorkspacePanel(ws, 'invites')
  })
}
function renameWorkspace(ws: ConsoleWorkspace) {
  if (!workspaceRename.value.trim()) return
  void perform(async () => {
    await accountRequest(workspacePath(ws), 'PATCH', { name: workspaceRename.value.trim() })
    await loadWorkspaces()
  })
}
function dissolveWorkspace(ws: ConsoleWorkspace) {
  if (dissolveConfirmation.value !== ws.name || !window.confirm(w.value.dissolveConfirm)) return
  void perform(async () => {
    await accountRequest(workspacePath(ws), 'DELETE')
    clearWorkspaceSelection(ws.id)
    closeWorkspacePanel()
    await loadWorkspaces()
  })
}
// 服务器按个人空间与组织隔离请求，过期响应不能覆盖刚切换的空间。
const serverWorkspaceId = ref('')
const serverLoading = ref(false)
const serverError = ref('')
const serverCounts = reactive<Record<string, number>>({})
const serverWorkspaces = computed(() => [...workspaces.value].sort((a, b) => Number(personalWorkspace(b)) - Number(personalWorkspace(a))))
const selectedServerWorkspace = computed(() => workspaces.value.find(ws => ws.id === serverWorkspaceId.value))
let serverRequestVersion = 0
async function loadServerTabs() {
  serverLoading.value = true; serverError.value = ''
  try {
    await loadWorkspaces()
    const selected = workspaces.value.find(ws => ws.id === serverWorkspaceId.value) || serverWorkspaces.value[0]
    if (selected) await selectServerWorkspace(selected)
    else { servers.value = []; serverWorkspaceId.value = ''; serverLoading.value = false }
  } catch (e) { serverError.value = (e as Error).message; serverLoading.value = false }
}
async function selectServerWorkspace(ws: ConsoleWorkspace) {
  const version = ++serverRequestVersion
  serverWorkspaceId.value = ws.id
  serverLoading.value = true; serverError.value = ''; servers.value = []; maxServers.value = 0
  try {
    const response = await fetch(`/api/account/servers?workspaceId=${encodeURIComponent(ws.id)}`, {
      cache: 'no-store', headers: { 'X-OpsDeck-Workspace': ws.id },
    })
    const data = await response.json().catch(() => ({}))
    if (!response.ok) throw new Error(data.error || a.value.failed)
    const rows: ServerItem[] = Array.isArray(data.servers) ? data.servers : []
    if (version !== serverRequestVersion) return
    servers.value = rows
    serverCounts[ws.id] = rows.length
    maxServers.value = typeof data.maxServers === 'number' ? data.maxServers : 0
  } catch (e) { if (version === serverRequestVersion) serverError.value = (e as Error).message }
  finally { if (version === serverRequestVersion) serverLoading.value = false }
}
function moveServerTab(event: KeyboardEvent, index: number) {
  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
  event.preventDefault()
  const count = serverWorkspaces.value.length
  const next = event.key === 'Home' ? 0 : event.key === 'End' ? count - 1 : (index + (event.key === 'ArrowRight' ? 1 : -1) + count) % count
  const ws = serverWorkspaces.value[next]
  if (ws) { void selectServerWorkspace(ws); document.getElementById(`server-space-tab-${ws.id}`)?.focus() }
}

function inviteLink(invite: WorkspaceInvite) { return invite.inviteUrl || `${location.origin}/invite/${encodeURIComponent(invite.token)}` }
function inviteInactive(invite: WorkspaceInvite) {
  return Boolean(invite.revoked || invite.revokedAt || (invite.expiresAt && new Date(invite.expiresAt).getTime() <= Date.now()) || (invite.maxUses && (invite.usedCount ?? invite.uses ?? 0) >= invite.maxUses))
}

async function loadRelays() {
  const data = await accountRequest('/api/account/relays')
  relayNodes.value = Array.isArray(data.nodes) ? data.nodes : []
  maxUserRelays.value = data.maxUserRelays ?? 0
  pointsConfig.value = data.pointsConfig || {}
}
async function loadPoints() { pointData.value = await accountRequest('/api/account/points') }
async function loadProfile() {
  const data = await accountRequest('/api/account/profile')
  profile.value = data.profile || data
  profileName.value = profile.value?.name || ''
  if (profile.value?.avatar !== undefined) currentAvatar.value = profile.value.avatar
  if (Array.isArray(profile.value?.oauthBindings)) bindings.value = profile.value.oauthBindings
  else {
    const result = await accountRequest('/api/account/oauth/bindings')
    bindings.value = Array.isArray(result.bindings) ? result.bindings : Array.isArray(result.oauthBindings) ? result.oauthBindings : []
  }
  const providers = await accountRequest('/api/auth/oauth/providers').catch(() => ({ providers: [] }))
  oauthProviders.value = providers.providers || []
}
async function loadSection() {
  sectionLoading.value = true
  error.value = ''
  try {
    if (activeSection.value === 'servers') await loadServerTabs()
    if (activeSection.value === 'workspaces') await loadWorkspaces()
    if (activeSection.value === 'relays') await loadRelays()
    if (activeSection.value === 'points') await loadPoints()
    if (activeSection.value === 'profile') await loadProfile()
  } catch (e) { error.value = (e as Error).message }
  finally {
    sectionLoading.value = false
    if (activeSection.value === 'profile' && oauthNotice.value) {
      if (oauthNotice.value.error) error.value = oauthNotice.value.error
      feedback.value = oauthNotice.value.feedback
      oauthNotice.value = null
    }
  }
}
async function perform(action: () => Promise<void>) {
  if (actionBusy.value) return
  actionBusy.value = true
  error.value = ''; feedback.value = ''
  try { await action(); feedback.value = a.value.success }
  catch (e) { error.value = (e as Error).message || a.value.failed }
  finally { actionBusy.value = false }
}
function openRelayEditor(node?: RelayItem) {
  relayEditingId.value = node?.id || ''
  Object.assign(relayForm, { name: node?.name || '', host: node?.host || '', port: node?.port || 18443, monthlyQuotaGb: node?.monthlyQuotaGb || 0, resetDay: node?.resetDay || 1, note: node?.note || '' })
  relayEditor.value = true
}
function saveRelay() {
  void perform(async () => {
    const { host, ...editable } = relayForm
    const data = await accountRequest(`/api/account/relays${relayEditingId.value ? '/' + encodeURIComponent(relayEditingId.value) : ''}`, relayEditingId.value ? 'PATCH' : 'POST', relayEditingId.value ? editable : { ...editable, host })
    if (data.token || data.installCommand) relaySecret.value = { token: data.token || '', installCommand: data.installCommand || '' }
    relayEditor.value = false
    await loadRelays()
  })
}
function relayAction(node: RelayItem, action: 'toggle' | 'rotate' | 'delete') {
  if (action === 'delete' && !window.confirm(a.value.confirmDelete)) return
  if (action === 'rotate' && !window.confirm(a.value.confirmRotate)) return
  void perform(async () => {
    const data = await accountRequest(`/api/account/relays/${encodeURIComponent(node.id)}`, action === 'delete' ? 'DELETE' : 'PATCH', action === 'delete' ? undefined : action === 'rotate' ? { rotateToken: true } : { enabled: !node.enabled })
    if (data.token || data.installCommand) relaySecret.value = { token: data.token || '', installCommand: data.installCommand || '' }
    await loadRelays()
  })
}
function formatUptime(seconds = 0) { const minutes = Math.floor(seconds / 60); return `${Math.floor(minutes / 60)} ${a.value.hours} ${minutes % 60} ${a.value.minutes}` }
function relayStatus(status: string) {
  const labels: Record<string, string> = { online: a.value.online, draining: a.value.draining, offline: a.value.offline, pending: a.value.pending, disabled: a.value.disabled }
  return labels[status] || status
}
function relayQuota(node: RelayItem) { return node.quotaBytes || node.monthlyQuotaGb * 1024 ** 3 }
function trafficPercent(node: RelayItem) { return relayQuota(node) > 0 ? Math.min(100, (node.usedBytes || 0) / relayQuota(node) * 100) : 0 }
function gigabytes(bytes = 0) { return (bytes / 1024 ** 3).toFixed(2) + ' GB' }
function pointCost(item: PointItem) { return Number(item.cost || 0) }
function itemDescription(item: PointItem) {
  if (item.description) return item.description
  const amount = item.rewardAmount || 1
  if (item.rewardType === 'bonus_servers') return a.value.serverReward.replace('{count}', String(amount))
  if (item.rewardType === 'bonus_devices') return a.value.deviceReward.replace('{count}', String(amount))
  if (item.rewardType === 'premium_relay_days') return a.value.premiumReward.replace('{days}', String(amount))
  return item.name
}
function itemName(item: PointItem) {
  const defaultNames = ['+1 台服务器（永久）', '+1 台在线设备（永久）', '优质中继自动连接 7 天', '优质中继自动连接 30 天']
  return locale.value === 'en-US' && defaultNames.includes(item.name) ? itemDescription({ ...item, description: undefined }) : item.name
}
function redeemPoints(item: PointItem) {
  const quantity = Number(quantities[item.id] || 1)
  if (!Number.isInteger(quantity) || quantity < 1) return
  void perform(async () => {
    await accountRequest('/api/account/points/redeem', 'POST', { itemId: item.id, quantity })
    await Promise.all([loadPoints(), loadAll()])
    if (sub.value?.plan) emit('updated', sub.value.plan)
  })
}
function ledgerReason(reason: string) { return ({ relay_uptime: a.value.relay_uptime, redeem_server: a.value.redeem_server, redeem_device: a.value.redeem_device, redeem_premium_relay: a.value.redeem_premium_relay, admin_adjust: a.value.admin_adjust } as Record<string, string>)[reason] || reason }
function saveProfile() { void perform(async () => { await accountRequest('/api/account/profile', 'POST', { name: profileName.value.trim() }); await loadProfile() }) }
function savePassword() {
  if (passwordForm.newPassword.length < 12 || passwordForm.newPassword !== passwordForm.confirmPassword) { error.value = a.value.passwordMismatch; return }
  void perform(async () => {
    await accountRequest('/api/account/password', 'POST', { currentPassword: passwordForm.currentPassword, newPassword: passwordForm.newPassword })
    Object.assign(passwordForm, { currentPassword: '', newPassword: '', confirmPassword: '' })
    await loadProfile()
  })
}
async function sendEmailCode(purpose: string) {
  if (codeSending.value || (codeCooldowns[purpose] || 0) > Date.now()) return
  codeSending.value = purpose; error.value = ''; feedback.value = ''
  try {
    await accountRequest('/api/account/email/send-code', 'POST', { purpose, email: purpose === 'change_email_old' ? profile.value?.email : emailForm.email.trim() })
    codeCooldowns[purpose] = Date.now() + 60000
    feedback.value = a.value.codeSent
    // 冷却结束后恢复按钮，不保存验证码或密码。
    window.setTimeout(() => { delete codeCooldowns[purpose] }, 60000)
  } catch (e) { error.value = (e as Error).message }
  finally { codeSending.value = '' }
}
function saveEmail() {
  void perform(async () => {
    const existing = Boolean(profile.value?.email)
    await accountRequest(existing ? '/api/account/email/change' : '/api/account/email/bind', 'POST', existing ? { newEmail: emailForm.email.trim(), newCode: emailForm.code, ...(emailForm.method === 'password' ? { currentPassword: emailForm.password } : { oldCode: emailForm.oldCode }) } : { email: emailForm.email.trim(), code: emailForm.code })
    Object.assign(emailForm, { email: '', code: '', oldCode: '', password: '', method: 'code' }); changingEmail.value = false
    await loadProfile()
  })
}
function bindOAuth(provider: string) { location.assign(`/api/auth/oauth/${provider}/start?intent=bind&next=/console`) }
function unbindOAuth(provider: string) { void perform(async () => { await accountRequest(`/api/account/oauth/${provider}`, 'DELETE'); await loadProfile() }) }
async function copySecret(value: string) {
  try { await navigator.clipboard.writeText(value); feedback.value = a.value.copied }
  catch {
    const field = document.createElement('textarea')
    field.value = value
    field.style.position = 'fixed'; field.style.opacity = '0'
    document.body.appendChild(field); field.select()
    try {
      if (!document.execCommand('copy')) throw new Error()
      feedback.value = a.value.copied
    } catch { error.value = a.value.failed }
    finally { field.remove() }
  }
}
function consumeOAuthResult() {
  const url = new URL(window.location.href)
  const bound = url.searchParams.get('oauth_bound'); const oauthError = url.searchParams.get('oauth_error')
  if (!bound && !oauthError) return
  oauthNotice.value = { error: oauthError || '', feedback: oauthError ? '' : `${a.value.oauthSuccess} · ${bound}` }
  activeSection.value = 'profile'
  url.searchParams.delete('oauth_bound'); url.searchParams.delete('oauth_error')
  history.replaceState(history.state, '', url.pathname + url.search + url.hash)
}
watch(activeSection, () => { if (props.open) { feedback.value = ''; void loadSection() } })
watch(() => props.open, async open => {
  if (open) {
    consumeOAuthResult()
    await loadSection()
  } else {
    relaySecret.value = null
    Object.assign(passwordForm, { currentPassword: '', newPassword: '', confirmPassword: '' })
    emailForm.password = ''; showReset.value = false
  }
}, { immediate: true })

watch(() => props.open, (v) => {
  if (v) {
    feedback.value = ''
    error.value = ''
    void loadAll()
  }
}, { immediate: true })
</script>

<template>
  <Teleport to="body" :disabled="embedded">
    <div v-if="open" class="console-backdrop" :class="{ embedded }" @click.self="emit('close')">
      <section class="console-shell" :class="{ embedded }" :role="embedded ? undefined : 'dialog'" :aria-modal="embedded ? undefined : true" :aria-label="messages.nav.console">
        <!-- 左侧悬浮导航卡片（参考图 2 形态） -->
        <aside class="console-sidebar">
          <div class="sidebar-profile">
            <button
              type="button"
              class="sidebar-avatar-btn"
              :title="uploadingAvatar ? a.loading : a.avatar"
              :disabled="uploadingAvatar"
              @click="triggerAvatarSelect"
            >
              <PlanAvatar :avatar="effectiveAvatar" :name="displayName" :plan="effectivePlan" :size="40" show-badge editable />
            </button>
            <input ref="avatarInputRef" type="file" accept="image/png,image/jpeg,image/webp" class="avatar-file-hidden" @change="onAvatarFileChange" />
            <div class="sidebar-profile-meta">
              <strong>{{ displayName }}</strong>
              <small>{{ displayEmail }}</small>
              <div class="avatar-actions-inline">
                <button type="button" class="avatar-link-btn" :disabled="uploadingAvatar" @click="triggerAvatarSelect">
                  {{ uploadingAvatar ? a.loading : a.avatar }}
                </button>
                <button v-if="effectiveAvatar" type="button" class="avatar-link-btn muted" :disabled="uploadingAvatar" @click="removeAvatar">
                  {{ a.clearAvatar }}
                </button>
              </div>
            </div>
          </div>

          <nav class="sidebar-nav" :aria-label="messages.nav.console">
            <button type="button" :class="{ active: activeSection === 'overview' }" @click="activeSection = 'overview'">
              <Icon name="grid" :size="15" />
              <span>{{ t.navOverview }}</span>
            </button>
            <button type="button" :class="{ active: activeSection === 'servers' }" @click="activeSection = 'servers'">
              <Icon name="server" :size="15" />
              <span>{{ t.navServers }}</span>
              <em class="sidebar-count">{{ servers.length }}</em>
            </button>
            <button type="button" :class="{ active: activeSection === 'devices' }" @click="activeSection = 'devices'">
              <Icon name="monitor" :size="15" />
              <span>{{ t.navDevices }}</span>
              <em class="sidebar-count">{{ devices.length }}</em>
            </button>
            <button type="button" :class="{ active: activeSection === 'subscription' }" @click="activeSection = 'subscription'">
              <Icon name="credit-card" :size="15" />
              <span>{{ t.navSubscription }}</span>
            </button>
            <button type="button" :class="{ active: activeSection === 'workspaces' }" @click="activeSection = 'workspaces'">
              <Icon name="user" :size="15" /><span>{{ w.title }}</span>
            </button>
            <button v-for="section in (['relays', 'points', 'profile'] as const)" :key="section" type="button" :class="{ active: activeSection === section }" @click="activeSection = section">
              <Icon :name="section === 'relays' ? 'globe' : section === 'points' ? 'credit-card' : 'user'" :size="15" /><span>{{ a[section] }}</span>
            </button>
          </nav>

          <div class="sidebar-divider"></div>

          <div class="sidebar-footer-links">
            <a href="/web" @click.prevent="emit('openWeb')">
              <Icon name="globe" :size="15" />
              <span>{{ t.linkWorkbench }}</span>
            </a>
            <a v-if="canAdmin" href="/admin" class="sidebar-admin-link" @click.prevent="emit('openAdmin')">
              <Icon name="shield" :size="15" />
              <span>{{ t.linkAdmin }}</span>
            </a>
            <button type="button" class="sidebar-logout-btn" @click="emit('logout')">
              <Icon name="logout" :size="15" />
              <span>{{ t.logout }}</span>
            </button>
          </div>
        </aside>

        <!-- 右侧内容面板 -->
        <div class="console-main">
          <button v-if="!embedded" type="button" class="console-close" :aria-label="a.close" @click="emit('close')">×</button>

          <div v-if="loading" class="console-loading">{{ t.loading }}</div>

          <template v-else>
            <div v-if="activeSection === 'workspaces'" class="panel-block account-extra account-stack">
              <header class="panel-head"><div><h2>{{ w.title }}</h2><p>{{ w.description }}</p></div><button type="button" class="console-ghost" :disabled="sectionLoading || actionBusy" @click="loadSection">{{ a.retry }}</button></header>
              <p v-if="sectionLoading" role="status">{{ a.loading }}</p>
              <template v-else>
                <div class="account-grid">
                  <div class="grouped-card account-stats"><small>{{ w.created }}</small><strong>{{ workspaceQuota.createdOrgs }} / {{ formatLimit(workspaceQuota.maxCreateOrgs) }}</strong></div>
                  <div class="grouped-card account-stats"><small>{{ w.joined }}</small><strong>{{ workspaceQuota.joinedOrgs }} / {{ formatLimit(workspaceQuota.maxJoinOrgs) }}</strong></div>
                </div>
                <form class="grouped-card account-form" @submit.prevent="createOrganization">
                  <label>{{ w.orgName }}<input v-model="organizationName" required maxlength="100" :placeholder="w.orgName" :disabled="actionBusy"></label>
                  <div class="account-actions"><button type="submit" class="console-primary" :disabled="actionBusy || !organizationName.trim() || (workspaceQuota.maxCreateOrgs > 0 && workspaceQuota.createdOrgs >= workspaceQuota.maxCreateOrgs)">{{ w.create }}</button><small>{{ w.quotaHint }}</small></div>
                </form>
                <p v-if="!workspaces.length" class="panel-empty">{{ a.empty }}</p>
                <article v-for="ws in workspaces" :key="ws.id" class="grouped-card">
                  <div class="grouped-card-head"><h4>{{ ws.name }} <small v-if="ws.id === currentWorkspaceId">· {{ w.current }}</small></h4><span class="row-tag">{{ personalWorkspace(ws) ? w.personal : roleName(workspaceRole(ws)) }}</span></div>
                  <p v-if="!personalWorkspace(ws)">{{ w.members }} {{ ws.memberCount ?? 0 }} / {{ formatLimit(ws.maxMembers ?? ws.maxOrgMembers) }}</p>
                  <div class="account-actions">
                    <button type="button" class="console-primary" :disabled="actionBusy" @click="enterWorkspace(ws)">{{ w.enter }}</button>
                    <template v-if="!personalWorkspace(ws)">
                      <button type="button" class="console-ghost" :disabled="actionBusy" @click="openWorkspacePanel(ws, 'members')">{{ w.manageMembers }}</button>
                      <button v-if="manageWorkspace(ws)" type="button" class="console-ghost" :disabled="actionBusy" @click="openWorkspacePanel(ws, 'invites')">{{ w.invites }}</button>
                      <button v-if="manageWorkspace(ws)" type="button" class="console-ghost" :disabled="actionBusy" @click="openWorkspacePanel(ws, 'settings')">{{ w.settings }}</button>
                      <button v-if="workspaceRole(ws) !== 'owner'" type="button" class="console-ghost account-danger" :disabled="actionBusy" @click="removeWorkspaceMember(ws)">{{ w.leave }}</button>
                    </template>
                  </div>
                </article>
                <section v-if="selectedWorkspace" class="grouped-card account-stack workspace-detail" :aria-label="selectedWorkspace.name">
                  <div class="grouped-card-head"><h4>{{ selectedWorkspace.name }} · {{ workspacePanel === 'members' ? w.manageMembers : workspacePanel === 'invites' ? w.invites : w.settings }}</h4><button type="button" class="console-ghost" :disabled="actionBusy" @click="closeWorkspacePanel">{{ a.close }}</button></div>
                  <p v-if="workspaceDetailLoading" role="status">{{ a.loading }}</p>
                  <div v-else-if="workspaceDetailError" class="account-stack"><p class="console-error" role="alert">{{ workspaceDetailError }}</p><button type="button" class="console-ghost" @click="openWorkspacePanel(selectedWorkspace!, workspacePanel)">{{ a.retry }}</button></div>
                  <template v-else-if="workspacePanel === 'members'">
                    <div v-for="member in workspaceMembers" :key="member.userId" class="account-stack">
                      <div class="grouped-row">
                        <div class="row-title">
                          <strong>{{ member.name || member.username || member.userId }}</strong>
                          <small>{{ member.email }} · {{ roleName(member.role) }}<template v-if="member.role !== 'owner' && member.role !== 'admin' && member.restrictServers"> · 仅限 {{ (member.allowedServerIds || []).length }} 台服务器</template><template v-else-if="member.role !== 'owner' && member.role !== 'admin'"> · 全部组织服务器</template></small>
                        </div>
                        <div v-if="editableMember(selectedWorkspace, member)" class="account-actions account-form">
                          <label><span class="workspace-sr">{{ w.role }}</span><select :value="member.role" :disabled="actionBusy" @change="changeMemberRole(selectedWorkspace!, member, $event)"><option value="viewer">{{ w.viewer }}</option><option value="developer">{{ w.developer }}</option><option value="ops">{{ w.ops }}</option><option v-if="workspaceRole(selectedWorkspace) === 'owner'" value="admin">{{ w.admin }}</option></select></label>
                          <button v-if="member.role !== 'admin'" type="button" class="console-ghost" :disabled="actionBusy" @click="toggleMemberServerEditor(selectedWorkspace!, member)">分配服务器</button>
                          <button type="button" class="console-ghost account-danger" :disabled="actionBusy" @click="removeWorkspaceMember(selectedWorkspace!, member)">{{ w.remove }}</button>
                        </div>
                      </div>
                      <div v-if="editingServerMemberId === member.userId" class="grouped-card account-stack" style="margin-top: 4px; padding: 12px;">
                        <label style="display:flex; align-items:center; gap:8px; cursor:pointer; font-size:13px;">
                          <input v-model="memberRestrictServers" type="checkbox" :disabled="actionBusy">
                          <span>限制该成员仅可查看与操作指定服务器（及其相关任务）</span>
                        </label>
                        <p v-if="orgServersLoading" role="status" style="font-size:12px; opacity:0.75;">正在加载组织服务器...</p>
                        <template v-else-if="memberRestrictServers">
                          <p v-if="!orgServers.length" style="font-size:12px; opacity:0.75;">当前组织还没有添加服务器。</p>
                          <div v-else style="display:flex; flex-wrap:wrap; gap:8px;">
                            <label v-for="srv in orgServers" :key="srv.id" style="display:flex; align-items:center; gap:6px; padding:6px 10px; border:1px solid rgba(255,255,255,0.14); border-radius:8px; cursor:pointer; font-size:12px;">
                              <input type="checkbox" :checked="memberAllowedServerIds.includes(srv.id)" :disabled="actionBusy" @change="toggleAllowedServer(srv.id)">
                              <span>{{ srv.name }} ({{ srv.host }}:{{ srv.port }})</span>
                            </label>
                          </div>
                        </template>
                        <div class="account-actions">
                          <button type="button" class="console-primary" :disabled="actionBusy" @click="saveMemberServers(selectedWorkspace!, member)">保存分配</button>
                          <button type="button" class="console-ghost" :disabled="actionBusy" @click="editingServerMemberId = ''">取消</button>
                        </div>
                      </div>
                    </div>
                    <p v-if="!workspaceMembers.length">{{ a.empty }}</p>
                  </template>
                  <template v-else-if="workspacePanel === 'invites' && manageWorkspace(selectedWorkspace)">
                    <form class="account-form" @submit.prevent="generateInvite(selectedWorkspace!)">
                      <div class="account-grid">
                        <label>{{ w.role }}<select v-model="inviteForm.role" :disabled="actionBusy"><option value="viewer">{{ w.viewer }}</option><option value="developer">{{ w.developer }}</option><option value="ops">{{ w.ops }}</option><option v-if="workspaceRole(selectedWorkspace) === 'owner'" value="admin">{{ w.admin }}</option></select></label>
                        <label>{{ w.expiryHours }}<input v-model.number="inviteForm.expiresHours" type="number" min="1" max="720" step="1" required :disabled="actionBusy"></label>
                        <label>{{ w.maxUses }}<input v-model.number="inviteForm.maxUses" type="number" min="0" step="1" required :disabled="actionBusy"></label>
                      </div>
                      <div><button type="submit" class="console-primary" :disabled="actionBusy">{{ w.generate }}</button></div>
                    </form>
                    <div v-if="createdInviteUrl" class="account-stack"><code class="workspace-link">{{ createdInviteUrl }}</code><button type="button" class="console-ghost" @click="copySecret(createdInviteUrl)">{{ w.copyLink }}</button></div>
                    <div v-for="invite in workspaceInvites" :key="invite.token" class="account-stack workspace-invite">
                      <code class="workspace-link">{{ inviteLink(invite) }}</code>
                      <small>{{ roleName(invite.role) }} · {{ w.expires }} {{ formatDate(invite.expiresAt) }} · {{ w.used }} {{ invite.usedCount ?? invite.uses ?? 0 }} / {{ formatLimit(invite.maxUses) }}<template v-if="inviteInactive(invite)"> · {{ w.inactive }}</template></small>
                      <div class="account-actions"><button type="button" class="console-ghost" :disabled="inviteInactive(invite)" @click="copySecret(inviteLink(invite))">{{ w.copyLink }}</button><button type="button" class="console-ghost account-danger" :disabled="actionBusy || inviteInactive(invite)" @click="revokeInvite(selectedWorkspace!, invite)">{{ w.revoke }}</button></div>
                    </div>
                    <p v-if="!workspaceInvites.length">{{ a.empty }}</p>
                  </template>
                  <template v-else-if="workspacePanel === 'settings' && manageWorkspace(selectedWorkspace)">
                    <form class="account-form" @submit.prevent="renameWorkspace(selectedWorkspace!)"><label>{{ w.orgName }}<input v-model="workspaceRename" required maxlength="100" :disabled="actionBusy"></label><div><button type="submit" class="console-primary" :disabled="actionBusy || !workspaceRename.trim()">{{ w.rename }}</button></div></form>
                    <form v-if="workspaceRole(selectedWorkspace) === 'owner'" class="account-form" @submit.prevent="dissolveWorkspace(selectedWorkspace!)"><p class="account-notice">{{ w.dissolveHint }}</p><label>{{ w.confirmName }}<input v-model="dissolveConfirmation" :placeholder="selectedWorkspace.name" autocomplete="off" :disabled="actionBusy"></label><div><button type="submit" class="console-ghost account-danger" :disabled="actionBusy || dissolveConfirmation !== selectedWorkspace.name">{{ w.dissolve }}</button></div></form>
                  </template>
                </section>
              </template>
            </div>
            <div v-else-if="['relays', 'points', 'profile'].includes(activeSection)" class="panel-block account-extra">
              <header class="panel-head">
                <h2>
                  {{ a[activeSection as 'relays' | 'points' | 'profile'] }}
                </h2>
                <button class="console-ghost" type="button" :disabled="sectionLoading || actionBusy" @click="loadSection">
                  {{ a.retry }}
                </button>
              </header>
              <p v-if="sectionLoading" class="panel-empty">
                {{ a.loading }}
              </p>
              <template v-else-if="activeSection === 'relays'">
                <div class="grouped-card account-stack">
                  <div class="account-actions">
                    <span class="quota-pill">
                      {{ a.quota.replace('{used}', String(relayNodes.length)).replace('{max}', String(maxUserRelays)) }}
                    </span>
                    <button class="console-primary" type="button" :disabled="actionBusy || relayNodes.length >= maxUserRelays" @click="openRelayEditor()">
                      {{ a.addRelay }}
                    </button>
                  </div>
                  <p>
                    {{ relayRules }}
                  </p>
                  <strong class="account-notice">
                    {{ a.review }}
                  </strong>
                </div>
                <form v-if="relayEditor" class="grouped-card account-form" @submit.prevent="saveRelay">
                  <h4>
                    {{ relayEditingId ? a.edit : a.addRelay }}
                  </h4>
                  <label>
                    {{ a.name }}
                    <input v-model="relayForm.name" maxlength="80" required>
                  </label>
                  <label v-if="!relayEditingId">
                    {{ a.host }}
                    <input v-model="relayForm.host" maxlength="253">
                  </label>
                  <div class="account-grid">
                    <label>
                      {{ a.port }}
                      <input v-model.number="relayForm.port" type="number" min="1024" max="65535" required>
                    </label>
                    <label>
                      {{ a.monthly }}
                      <input v-model.number="relayForm.monthlyQuotaGb" type="number" min="0" max="1000000" required>
                    </label>
                    <label>
                      {{ a.resetDay }}
                      <input v-model.number="relayForm.resetDay" type="number" min="1" max="28" required>
                    </label>
                  </div>
                  <label>
                    {{ a.note }}
                    <textarea v-model="relayForm.note" maxlength="200" rows="2">
                    </textarea>
                  </label>
                  <div class="account-actions">
                    <button class="console-primary" :disabled="actionBusy">
                      {{ relayEditingId ? a.save : (locale === 'en-US' ? 'Create & Generate Install Command' : '创建并生成安装命令') }}
                    </button>
                    <button type="button" class="console-ghost" :disabled="actionBusy" @click="relayEditor = false">
                      {{ a.cancel }}
                    </button>
                  </div>
                </form>
                <div v-if="relayNodes.length" class="grouped-list">
                  <div v-for="node in relayNodes" :key="node.id" class="grouped-row">
                    <div class="account-stack account-node-main">
                      <div class="row-title">
                        <strong>
                          {{ node.name }}
                        </strong>
                        <span class="row-tag" :class="{ 'row-tag-accent': node.status === 'online', 'row-tag-warn': node.status === 'draining' }">
                          {{ relayStatus(node.status) }}
                        </span>
                        <span class="row-tag">
                          {{ node.isPremium ? a.premium + ' · ' + (pointsConfig.premiumMultiplier || 2) + 'x' : a.regular }}
                        </span>
                      </div>
                      <small>
                        {{ node.host || '—' }}:{{ node.port }}
                      </small>
                      <label class="account-traffic">
                        {{ a.traffic }} · {{ gigabytes(node.usedBytes) }} / {{ relayQuota(node) ? gigabytes(relayQuota(node)) : t.unlimited }}
                        <progress :value="trafficPercent(node)" max="100">
                        </progress>
                      </label>
                      <small>
                        {{ a.uptime }} {{ formatUptime(node.onlineSeconds) }} · {{ a.earned }} {{ node.totalPointsEarned ?? 0 }}
                      </small>
                      <small v-if="node.note">
                        {{ node.note }}
                      </small>
                      <div class="account-actions">
                        <button type="button" class="console-ghost" :disabled="actionBusy" @click="openRelayEditor(node)">
                          {{ a.edit }}
                        </button>
                        <button type="button" class="console-ghost" :disabled="actionBusy" @click="relayAction(node, 'toggle')">
                          {{ node.enabled ? a.disable : a.enable }}
                        </button>
                        <button type="button" class="console-ghost" :disabled="actionBusy" @click="relayAction(node, 'rotate')">
                          {{ a.rotate }}
                        </button>
                        <button type="button" class="console-ghost account-danger" :disabled="actionBusy" @click="relayAction(node, 'delete')">
                          {{ a.delete }}
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
                <p v-else class="panel-empty">
                  {{ a.empty }}
                </p>
              </template>
              <template v-else-if="activeSection === 'points' && pointData">
                <div class="account-grid account-stats">
                  <div v-for="stat in [{ label: a.balance, value: pointData.balance }, { label: a.earned, value: pointData.totalEarned }, { label: a.spent, value: pointData.totalSpent }, { label: a.bonusServers, value: '+' + pointData.bonusServers }, { label: a.bonusDevices, value: '+' + pointData.bonusDevices }]" :key="stat.label" class="grouped-card">
                    <small>
                      {{ stat.label }}
                    </small>
                    <strong>
                      {{ stat.value }}
                    </strong>
                  </div>
                </div>
                <div class="grouped-card account-stack">
                  <strong>
                    {{ a.premiumAccess }}
                  </strong>
                  <span>
                    {{ !pointData.premiumRelayExpiresAt ? a.inactive : premiumDays > 0 ? formatDate(pointData.premiumRelayExpiresAt) + ' · ' + a.remaining.replace('{days}', String(premiumDays)) : a.expired + ' · ' + formatDate(pointData.premiumRelayExpiresAt) }}
                  </span>
                </div>
                <div class="account-grid">
                  <form v-for="item in pointData.items || []" :key="item.id" class="grouped-card account-form" @submit.prevent="redeemPoints(item)">
                    <strong>
                      {{ itemName(item) }}
                    </strong>
                    <p>
                      {{ itemDescription(item) }}
                    </p>
                    <span>
                      {{ pointCost(item) }} {{ a.pointUnit }}
                    </span>
                    <label>
                      {{ a.quantity }}
                      <input v-model.number="quantities[item.id]" type="number" min="1" max="1000" placeholder="1">
                    </label>
                    <button class="console-primary" :disabled="actionBusy || pointCost(item) * (quantities[item.id] || 1) > pointData.balance">
                      {{ a.redeem }} · {{ pointCost(item) * (quantities[item.id] || 1) }}
                    </button>
                  </form>
                </div>
                <h4>
                  {{ a.ledger }}
                </h4>
                <div v-if="pointData.ledger?.length" class="grouped-list">
                  <div v-for="(entry, index) in pointData.ledger" :key="entry.id || index" class="grouped-row">
                    <div class="account-stack">
                      <strong>
                        {{ ledgerReason(entry.reason) }}
                      </strong>
                      <small>
                        {{ formatDate(entry.at) }}
                      </small>
                      <small>
                        {{ a.afterBalance }} {{ entry.balance }}
                        <template v-if="entry.note">
                          · {{ entry.note }}
                        </template>
                      </small>
                    </div>
                    <strong :class="entry.delta >= 0 ? 'account-positive' : 'account-negative'">
                      {{ entry.delta >= 0 ? '+' : '' }}{{ entry.delta }}
                    </strong>
                  </div>
                </div>
                <p v-else class="panel-empty">
                  {{ a.empty }}
                </p>
              </template>
              <template v-else-if="activeSection === 'profile' && profile">
                <form class="grouped-card account-form" @submit.prevent="saveProfile">
                  <h4>
                    {{ a.basic }}
                  </h4>
                  <div class="account-actions">
                    <PlanAvatar :avatar="effectiveAvatar" :name="displayName" :plan="effectivePlan" :size="48"/>
                    <button class="console-ghost" type="button" :disabled="uploadingAvatar" @click="triggerAvatarSelect">
                      {{ a.avatar }}
                    </button>
                    <button v-if="effectiveAvatar" class="console-ghost" type="button" :disabled="uploadingAvatar" @click="removeAvatar">
                      {{ a.clearAvatar }}
                    </button>
                  </div>
                  <label>
                    {{ a.displayName }}
                    <input v-model="profileName" maxlength="80" autocomplete="name" required>
                  </label>
                  <div>
                    <button class="console-primary" :disabled="actionBusy">
                      {{ a.save }}
                    </button>
                  </div>
                </form>
                <form class="grouped-card account-form" @submit.prevent="savePassword">
                  <h4>
                    {{ a.password }}
                  </h4>
                  <p v-if="!profile.hasPassword">
                    {{ a.noPassword }}
                  </p>
                  <label v-if="profile.hasPassword">
                    {{ a.currentPassword }}
                    <input v-model="passwordForm.currentPassword" type="password" autocomplete="current-password" required>
                  </label>
                  <label>
                    {{ a.newPassword }}
                    <input v-model="passwordForm.newPassword" type="password" minlength="12" autocomplete="new-password" required>
                  </label>
                  <label>
                    {{ a.confirmPassword }}
                    <input v-model="passwordForm.confirmPassword" type="password" minlength="12" autocomplete="new-password" required>
                  </label>
                  <div>
                    <button class="console-primary" :disabled="actionBusy">
                      {{ a.save }}
                    </button>
                  </div>
                </form>
                <div class="grouped-card account-stack">
                  <h4>
                    {{ a.email }}
                  </h4>
                  <p v-if="!profile.smtpConfigured" class="account-notice">
                    {{ a.smtp }}
                  </p>
                  <div v-if="profile.email" class="account-actions">
                    <span>
                      {{ profile.email }}
                    </span>
                    <button type="button" class="console-ghost" :disabled="!profile.smtpConfigured || actionBusy" @click="changingEmail = !changingEmail">
                      {{ changingEmail ? a.cancel : a.changeEmail }}
                    </button>
                  </div>
                  <form v-if="!profile.email || changingEmail" class="account-form" @submit.prevent="saveEmail">
                    <template v-if="profile.email">
                      <label>
                        {{ a.verifyBy }}
                        <select v-model="emailForm.method">
                          <option value="code">
                            {{ a.oldEmailCode }}
                          </option>
                          <option v-if="profile.hasPassword" value="password">
                            {{ a.currentPassword }}
                          </option>
                        </select>
                      </label>
                      <label v-if="emailForm.method === 'password'">
                        {{ a.currentPassword }}
                        <input v-model="emailForm.password" type="password" autocomplete="current-password" required>
                      </label>
                      <label v-else>
                        {{ a.oldEmailCode }}
                        <div class="account-code">
                          <input v-model="emailForm.oldCode" inputmode="numeric" pattern="[0-9]{6}" maxlength="6" required>
                          <button type="button" class="console-ghost" :disabled="!profile.smtpConfigured || !!codeSending || !!codeCooldowns.change_email_old" @click="sendEmailCode('change_email_old')">
                            {{ a.sendCode }}
                          </button>
                        </div>
                      </label>
                    </template>
                    <label>
                      {{ a.newEmail }}
                      <input v-model="emailForm.email" type="email" autocomplete="email" required :disabled="!profile.smtpConfigured">
                    </label>
                    <label>
                      {{ a.code }}
                      <div class="account-code">
                        <input v-model="emailForm.code" inputmode="numeric" pattern="[0-9]{6}" maxlength="6" required :disabled="!profile.smtpConfigured">
                        <button type="button" class="console-ghost" :disabled="!profile.smtpConfigured || !emailForm.email || !!codeSending || !!codeCooldowns[profile.email ? 'change_email_new' : 'bind_email']" @click="sendEmailCode(profile.email ? 'change_email_new' : 'bind_email')">
                          {{ a.sendCode }}
                        </button>
                      </div>
                    </label>
                    <div>
                      <button class="console-primary" :disabled="actionBusy || !profile.smtpConfigured">
                        {{ profile.email ? a.changeEmail : a.bindEmail }}
                      </button>
                    </div>
                  </form>
                </div>
                <div class="grouped-card account-stack">
                  <div class="account-actions">
                    <h4>
                      {{ a.resetPassword }}
                    </h4>
                    <button type="button" class="console-ghost" :disabled="!profile.email || !profile.smtpConfigured || actionBusy" @click="showReset = !showReset">
                      {{ showReset ? a.cancel : a.resetPassword }}
                    </button>
                  </div>
                  <small v-if="!profile.email">
                    {{ a.bindFirst }}
                  </small>
                  <p v-else-if="!profile.smtpConfigured" class="account-notice">
                    {{ a.smtp }}
                  </p>
                </div>
                <h4>
                  {{ a.oauth }}
                </h4>
                <div class="grouped-list">
                  <div v-for="provider in providerCards" :key="provider.provider" class="grouped-row">
                    <div class="row-left">
                      <img v-if="provider.binding?.avatar" :src="provider.binding.avatar" class="account-provider-avatar" alt="">
                      <span v-else class="account-provider-icon" aria-hidden="true">
                        {{ provider.provider === 'github' ? '◉' : provider.provider === 'google' ? 'G' : 'N' }}
                      </span>
                      <div class="account-stack">
                        <strong>
                          {{ provider.label }}
                        </strong>
                        <small>
                          {{ provider.binding ? a.bound + ' · ' + (provider.binding.nickname || '') : provider.enabled ? a.unbound : a.notEnabled }}
                        </small>
                        <small v-if="provider.provider === 'nodeloc' && provider.binding && (provider.binding.tierName || (provider.binding.trustLevel ?? 0) > 0)">
                          {{ a.rank }} {{ provider.binding.tierName || provider.binding.trustLevel }}
                        </small>
                        <small v-if="provider.binding?.boundAt">
                          {{ a.boundAt }} {{ formatDate(provider.binding.boundAt) }}
                        </small>
                      </div>
                    </div>
                    <button class="console-ghost" type="button" :disabled="actionBusy || (!provider.binding && !provider.enabled)" @click="provider.binding ? unbindOAuth(provider.provider) : bindOAuth(provider.provider)">
                      {{ provider.binding ? a.unbind : a.bind }}
                    </button>
                  </div>
                </div>
              </template>
            </div>

            <!-- 设备页（重点参考图 2） -->
            <div v-else-if="activeSection === 'devices'" class="panel-block">
              <header class="panel-head">
                <div>
                  <h2>{{ t.devicesTitle }}</h2>
                  <p>{{ t.devicesDesc }}</p>
                </div>
                <span class="quota-pill">{{ devicesQuotaText }}</span>
              </header>

              <div v-if="devices.length" class="grouped-list">
                <div v-for="device in devices" :key="device.id" class="grouped-row">
                  <div class="row-left">
                    <span class="row-icon">
                      <Icon :name="device.clientType === 'desktop' ? 'monitor' : 'globe'" :size="16" />
                    </span>
                    <div class="row-info">
                      <div class="row-title">
                        <strong>{{ device.deviceName }}</strong>
                        <span class="row-tag">{{ device.clientType === 'desktop' ? t.deviceTypeDesktop : t.deviceTypeWeb }}</span>
                        <span v-if="device.current" class="row-tag row-tag-accent">{{ t.deviceCurrent }}</span>
                      </div>
                      <small class="row-sub">{{ deviceMetaLine(device) }}</small>
                    </div>
                  </div>
                  <button
                    type="button"
                    class="row-action-btn"
                    :disabled="loggingOutId === device.id"
                    @click="logoutDevice(device)"
                  >
                    <Icon name="logout" :size="13" />
                    <span>{{ loggingOutId === device.id ? t.deviceLoggingOut : t.deviceLogout }}</span>
                  </button>
                </div>
              </div>
              <div v-else class="panel-empty">{{ t.devicesEmpty }}</div>

              <p class="panel-footnote">{{ t.deviceFootnote }}</p>
            </div>

            <!-- 服务器页（同款图 2 分组列表形态） -->
            <div v-else-if="activeSection === 'servers'" class="panel-block">
              <header class="panel-head">
                <div>
                  <h2>{{ t.serversTitle }}</h2>
                  <p>{{ t.serversDesc }}</p>
                </div>
                <span v-if="!serverLoading && !serverError" class="quota-pill">{{ serversQuotaText }}</span>
              </header>

              <div class="server-space-tabs" role="tablist" :aria-label="w.serverSpaces">
                <button v-for="(ws, index) in serverWorkspaces" :id="`server-space-tab-${ws.id}`" :key="ws.id" type="button" role="tab" :aria-selected="serverWorkspaceId === ws.id" aria-controls="account-space-servers" :tabindex="serverWorkspaceId === ws.id ? 0 : -1" :class="{ active: serverWorkspaceId === ws.id }" @click="selectServerWorkspace(ws)" @keydown="moveServerTab($event, index)">
                  <Icon :name="personalWorkspace(ws) ? 'user' : 'grid'" :size="14" /><span>{{ personalWorkspace(ws) ? w.personalServers : ws.name }}</span><em>{{ serverCounts[ws.id] ?? ws.serverCount ?? 0 }}</em>
                </button>
              </div>
              <div class="server-space-actions"><button type="button" class="console-ghost" :disabled="serverLoading" @click="loadServerTabs">{{ a.retry }}</button><button v-if="selectedServerWorkspace" type="button" class="console-primary" @click="enterWorkspace(selectedServerWorkspace)">{{ t.serverManageBtn }}</button></div>
              <div id="account-space-servers" role="tabpanel" :aria-labelledby="serverWorkspaceId ? `server-space-tab-${serverWorkspaceId}` : undefined" :aria-busy="serverLoading">
              <p v-if="serverLoading" class="panel-empty" role="status">{{ a.loading }}</p>
              <p v-else-if="serverError" class="console-error" role="alert">{{ serverError }}</p>
              <div v-else-if="servers.length" class="grouped-list">
                <div v-for="srv in servers" :key="srv.id" class="grouped-row">
                  <div class="row-left">
                    <span class="row-icon">
                      <Icon name="server" :size="16" />
                    </span>
                    <div class="row-info">
                      <div class="row-title">
                        <strong>{{ srv.name }}</strong>
                        <span class="row-tag" :class="{ 'row-tag-warn': srv.production }">{{ srv.production ? t.serverProd : t.serverTest }}</span>
                        <span v-if="srv.readOnly" class="row-tag">{{ t.serverReadOnly }}</span>
                      </div>
                      <small class="row-sub">{{ srv.username }}@{{ srv.host }}:{{ srv.port || 22 }}</small>
                    </div>
                  </div>
                  <a href="/web" class="row-action-btn" @click.prevent="selectedServerWorkspace && enterWorkspace(selectedServerWorkspace)">
                    <Icon name="external" :size="13" />
                    <span>{{ t.serverManageBtn }}</span>
                  </a>
                </div>
              </div>
              <div v-else class="panel-empty">{{ t.serversEmpty }}</div>
              </div>
            </div>

            <!-- 总览页 -->
            <div v-else-if="activeSection === 'overview' && sub" class="panel-block">
              <header class="panel-head">
                <div>
                  <h2>{{ t.overviewTitle }}</h2>
                  <p>{{ t.overviewDesc }}</p>
                </div>
                <span class="plan-pill" :data-plan="sub.plan">{{ planNames[sub.plan] || sub.plan }}</span>
              </header>

              <div class="overview-cards">
                <button type="button" class="stat-card" @click="activeSection = 'servers'">
                  <div class="stat-card-top">
                    <span>{{ t.quotaServers }}</span>
                    <Icon name="server" :size="16" />
                  </div>
                  <strong>{{ servers.length }} <small>/ {{ formatLimit(maxServers || sub.maxServers) }}</small></strong>
                </button>
                <button type="button" class="stat-card" @click="activeSection = 'devices'">
                  <div class="stat-card-top">
                    <span>{{ t.quotaDevices }}</span>
                    <Icon name="monitor" :size="16" />
                  </div>
                  <strong>{{ devices.length }} <small>/ {{ formatLimit(maxDevices || sub.maxDevices) }}</small></strong>
                </button>
              </div>

              <div class="grouped-card">
                <div class="grouped-card-head">
                  <h4>{{ t.entitlementsTitle }}</h4>
                  <small>{{ t.planExpire }}{{ formatDate(sub.expiresAt) }}</small>
                </div>
                <div class="entitlement-grid">
                  <span v-for="item in sub.entitlements || []" :key="item" class="entitlement-chip">
                    <Icon name="check" :size="12" />
                    <span>{{ entitlementLabels[item] || item }}</span>
                  </span>
                </div>
              </div>
            </div>

            <!-- 订阅与兑换页 -->
            <div v-else-if="activeSection === 'subscription' && sub" class="panel-block">
              <header class="panel-head">
                <div>
                  <h2>{{ t.subTitle }}</h2>
                  <p>{{ t.subDesc }}</p>
                </div>
                <span class="plan-pill" :data-plan="sub.plan">{{ planNames[sub.plan] || sub.plan }}</span>
              </header>

              <div class="grouped-card">
                <div class="sub-summary-row">
                  <span>{{ t.planExpire }}{{ formatDate(sub.expiresAt) }}</span>
                  <span>{{ serversQuotaText }} · {{ devicesQuotaText }}</span>
                </div>
                <form class="redeem-row" @submit.prevent="redeemCode">
                  <input v-model="redeemInput" type="text" :placeholder="t.redeemPlaceholder" :disabled="redeeming">
                  <button type="submit" class="console-primary" :disabled="redeeming || !redeemInput.trim()">
                    {{ redeeming ? t.redeeming : t.redeemBtn }}
                  </button>
                </form>
              </div>

              <!-- 在线易支付升级 / 续费 -->
              <div v-if="epayEnabled && purchasablePlans.length" class="grouped-card epay-card">
                <div class="sub-card-head">
                  <strong>在线升级 / 续费套餐</strong>
                  <div class="cycle-switch">
                    <button type="button" :class="{ active: buyCycle === 'monthly' }" @click="buyCycle = 'monthly'">按月</button>
                    <button type="button" :class="{ active: buyCycle === 'yearly' }" @click="buyCycle = 'yearly'">按年</button>
                  </div>
                </div>
                <div class="buy-plan-grid">
                  <button
                    v-for="p in purchasablePlans"
                    :key="p.code"
                    type="button"
                    class="buy-plan-item"
                    :class="{ active: selectedBuyPlan?.code === p.code }"
                    @click="buyPlan = p.code"
                  >
                    <strong>{{ p.name }}</strong>
                    <span class="buy-price">
                      ¥{{ (((buyCycle === 'yearly' ? p.yearlyPriceCents : p.monthlyPriceCents) || 0) / 100).toFixed(2) }}
                      <small>/ {{ buyCycle === 'yearly' ? '年' : '月' }}</small>
                    </span>
                  </button>
                </div>
                <div class="buy-foot-row">
                  <div class="pay-type-pills">
                    <button
                      v-for="pt in paymentTypes"
                      :key="pt"
                      type="button"
                      class="pay-type-pill"
                      :class="{ active: buyPayType === pt }"
                      @click="buyPayType = pt"
                    >
                      {{ payTypeLabel(pt) }}
                    </button>
                  </div>
                  <button type="button" class="console-primary" :disabled="creatingOrder" @click="createEpayOrder">
                    {{ creatingOrder ? '正在创建订单...' : `立即支付 ${selectedBuyAmountText}` }}
                  </button>
                </div>
              </div>

              <!-- 本机授权验签状态 & 企业离线 License 导入 -->
              <div class="grouped-card license-card">
                <div class="sub-card-head">
                  <div>
                    <strong>本机 Ed25519 授权状态</strong>
                    <small class="lic-sub">
                      {{ licenseStatusText(licenseStatus?.status) }}
                      <template v-if="licenseStatus?.expiresAt"> · 有效期至 {{ formatUnixTime(licenseStatus.expiresAt) }}</template>
                      <template v-if="licenseStatus?.inGrace && licenseStatus?.graceUntil">（离线宽限至 {{ formatUnixTime(licenseStatus.graceUntil) }}）</template>
                    </small>
                  </div>
                  <div class="lic-actions">
                    <button v-if="latestLicenseToken" type="button" class="console-ghost" :disabled="licenseBusy" @click="syncCloudLicenseNow">
                      同步云端授权
                    </button>
                    <button type="button" class="console-ghost" @click="showOfflineImport = !showOfflineImport">
                      {{ showOfflineImport ? '收起离线导入' : '导入离线 License' }}
                    </button>
                  </div>
                </div>
                <form v-if="showOfflineImport" class="offline-form" @submit.prevent="importOfflineLicense">
                  <textarea v-model="offlineTokenInput" rows="3" placeholder="粘贴管理员签发的 OPS1. 开头企业离线授权令牌" required></textarea>
                  <p>仅接受本实例已信任的发行方签发的离线授权。</p>
                  <div class="offline-foot">
                    <button type="submit" class="console-primary" :disabled="licenseBusy || !offlineTokenInput.trim()">
                      {{ licenseBusy ? '验签激活中...' : '验签并激活离线授权' }}
                    </button>
                  </div>
                </form>
              </div>
            </div>
          </template>

          <div v-if="relaySecret" class="account-secret-backdrop" @click.self="relaySecret = null">
            <section class="grouped-card account-secret account-stack" role="dialog" aria-modal="true" :aria-label="a.secret" tabindex="-1" @keydown.esc="relaySecret = null">
              <div class="account-actions"><strong>{{ a.secret }}</strong><button type="button" class="console-ghost" @click="relaySecret = null">{{ a.close }}</button></div>
              <div v-if="relaySecret.token" class="account-stack"><small>{{ a.token }}</small><code>{{ relaySecret.token }}</code><button type="button" class="console-ghost" @click="copySecret(relaySecret.token)">{{ a.copy }}</button></div>
              <div class="account-stack"><small>{{ a.command }}</small><code>{{ relaySecret.installCommand }}</code><button type="button" class="console-ghost" @click="copySecret(relaySecret.installCommand)">{{ a.copy }}</button></div>
              <p v-if="feedback" class="console-ok" role="status">{{ feedback }}</p><p v-if="error" class="console-error" role="alert">{{ error }}</p>
            </section>
          </div>
          <p v-if="error" class="console-error" role="alert">{{ error }}</p>
          <p v-if="feedback" class="console-ok" role="status">{{ feedback }}</p>
        </div>
      </section>
    </div>
    <CloudAuthModal :open="showReset" initial-mode="reset" :initial-email="profile?.email" :smtp-configured="profile?.smtpConfigured" :registration-enabled="true" @close="showReset = false" @success="showReset = false; loadSection()" />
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
  background: rgba(8, 12, 22, 0.72);
  backdrop-filter: blur(10px);
}
.console-backdrop.embedded {
  position: static;
  padding: 0;
  display: block;
  background: none;
  backdrop-filter: none;
}

.console-shell {
  width: min(980px, 100%);
  max-height: 90vh;
  overflow: auto;
  display: grid;
  grid-template-columns: 248px minmax(0, 1fr);
  gap: 32px;
  align-items: start;
  padding: 24px;
  border-radius: 22px;
  background: var(--bg-soft, #0d1221);
  border: 1px solid var(--border, rgba(255, 255, 255, 0.08));
  color: var(--text, #e8ecf8);
  position: relative;
}
.console-shell.embedded {
  width: 100%;
  max-height: none;
  overflow: visible;
  padding: 0;
  border: 0;
  border-radius: 0;
  background: transparent;
}

/* 左侧悬浮导航卡片 */
.console-sidebar {
  padding: 14px;
  border-radius: 18px;
  background: var(--card, rgba(255, 255, 255, 0.035));
  border: 1px solid var(--border, rgba(255, 255, 255, 0.08));
  backdrop-filter: blur(16px);
  display: flex;
  flex-direction: column;
  gap: 10px;
  position: sticky;
  top: 96px;
}
.sidebar-profile {
  display: flex;
  align-items: center;
  gap: 11px;
  padding: 10px 10px 12px;
  border-radius: 12px;
  background: var(--card, rgba(255, 255, 255, 0.035));
  border: 1px solid var(--border, rgba(255, 255, 255, 0.06));
  margin-bottom: 4px;
}
.sidebar-avatar-btn {
  padding: 0;
  border: 0;
  background: transparent;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}
.avatar-file-hidden {
  display: none;
}
.avatar-actions-inline {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 3px;
}
.avatar-link-btn {
  padding: 0;
  border: 0;
  background: transparent;
  color: #93c5fd;
  font-size: 11px;
  cursor: pointer;
}
.avatar-link-btn:hover {
  text-decoration: underline;
}
.avatar-link-btn.muted {
  color: #8f9bb6;
}
.sidebar-profile-meta {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.sidebar-profile-meta strong {
  font-size: 14px;
  color: var(--text, #f4f7ff);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.sidebar-profile-meta small {
  font-size: 11.5px;
  color: var(--muted, #8f9bb6);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.sidebar-nav,
.sidebar-footer-links {
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.sidebar-nav button,
.sidebar-footer-links a,
.sidebar-footer-links button {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: flex-start;
  gap: 10px;
  min-height: 38px;
  padding: 9px 12px;
  line-height: 20px;
  border: 0;
  border-radius: 11px;
  background: transparent;
  color: var(--muted, #9ba7c2);
  font-size: 13.5px;
  text-decoration: none;
  cursor: pointer;
  text-align: left;
  transition: background-color 0.2s ease, color 0.2s ease;
}
.sidebar-nav button > svg,
.sidebar-footer-links a > svg,
.sidebar-footer-links button > svg {
  flex: 0 0 15px;
}
.sidebar-nav button > span,
.sidebar-footer-links a > span,
.sidebar-footer-links button > span {
  min-width: 0;
  flex: 1;
}
.sidebar-nav button:hover,
.sidebar-footer-links a:hover,
.sidebar-footer-links button:hover {
  background: var(--card-hover, rgba(255, 255, 255, 0.055));
  color: var(--text, #f3f6ff);
}
.sidebar-nav button.active {
  background: color-mix(in srgb, var(--accent, #3b82f6) 16%, transparent);
  color: var(--text, #ffffff);
  font-weight: 600;
}
.sidebar-count {
  margin-left: auto;
  flex-shrink: 0;
  font-variant-numeric: tabular-nums;
  font-style: normal;
  font-size: 11px;
  min-width: 20px;
  height: 20px;
  padding: 0 6px;
  border-radius: 999px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  background: var(--card-hover, rgba(255, 255, 255, 0.08));
  color: var(--muted, #cbd5eb);
}
.sidebar-divider {
  height: 1px;
  background: var(--border, rgba(255, 255, 255, 0.07));
  margin: 4px 4px;
}
.sidebar-admin-link {
  color: #fbbf24 !important;
}
.sidebar-logout-btn:hover {
  color: #fca5a5 !important;
  background: rgba(239, 68, 68, 0.12) !important;
}

/* 右侧主视图 */
.console-main {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 16px;
}
.console-close {
  position: absolute;
  top: 16px;
  right: 16px;
  width: 30px;
  height: 30px;
  border-radius: 10px;
  border: 1px solid rgba(255, 255, 255, 0.12);
  background: rgba(255, 255, 255, 0.05);
  color: #e5e7eb;
  font-size: 18px;
  cursor: pointer;
}
.console-loading {
  padding: 48px 20px;
  text-align: center;
  color: #94a3b8;
  font-size: 14px;
}
.panel-block {
  display: flex;
  flex-direction: column;
  gap: 18px;
}
.panel-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  flex-wrap: wrap;
}
.panel-head h2 {
  margin: 0 0 6px;
  font-size: 24px;
  font-weight: 700;
  color: var(--text, #f4f7ff);
  letter-spacing: -0.02em;
}
.panel-head p {
  margin: 0;
  font-size: 13.5px;
  color: var(--muted, #8f9bb6);
  line-height: 1.6;
}
.quota-pill {
  padding: 6px 12px;
  border-radius: 999px;
  font-size: 12px;
  font-weight: 600;
  color: var(--text, #c7d4f2);
  background: var(--card, rgba(255, 255, 255, 0.05));
  border: 1px solid var(--border, rgba(255, 255, 255, 0.09));
  white-space: nowrap;
}

/* 图 2 风格单一大圆角分组列表 */
.grouped-list {
  border-radius: 16px;
  background: var(--card, rgba(255, 255, 255, 0.038));
  border: 1px solid var(--border, rgba(255, 255, 255, 0.08));
  overflow: hidden;
}
.grouped-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 15px 18px;
  border-bottom: 1px solid var(--border, rgba(255, 255, 255, 0.065));
}
.grouped-row:last-child {
  border-bottom: 0;
}
.row-left {
  display: flex;
  align-items: flex-start;
  gap: 12px;
  min-width: 0;
}
.row-icon {
  margin-top: 2px;
  color: #9ba7c2;
  flex-shrink: 0;
}
.row-info {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.row-title {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}
.row-title strong {
  font-size: 14.5px;
  font-weight: 600;
  color: #f3f6ff;
}
.row-tag {
  font-size: 11px;
  padding: 2px 8px;
  border-radius: 6px;
  background: rgba(255, 255, 255, 0.08);
  color: #b7c3dd;
  font-weight: 500;
}
.row-tag-accent {
  background: rgba(59, 130, 246, 0.22);
  color: #93c5fd;
}
.row-tag-warn {
  background: rgba(245, 158, 11, 0.2);
  color: #fcd34d;
}
.row-sub {
  font-size: 12.5px;
  color: #8491ad;
}
.row-action-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 7px 12px;
  border-radius: 10px;
  border: 1px solid rgba(255, 255, 255, 0.11);
  background: rgba(255, 255, 255, 0.04);
  color: #d6dff2;
  font-size: 12.5px;
  font-weight: 500;
  text-decoration: none;
  cursor: pointer;
  white-space: nowrap;
  flex-shrink: 0;
  transition: background-color 0.2s ease, border-color 0.2s ease;
}
.row-action-btn:hover:not(:disabled) {
  background: rgba(255, 255, 255, 0.1);
  border-color: rgba(255, 255, 255, 0.2);
}
.row-action-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.panel-empty {
  padding: 36px 20px;
  border-radius: 16px;
  border: 1px dashed rgba(255, 255, 255, 0.12);
  text-align: center;
  color: #8f9bb6;
  font-size: 13.5px;
}
.panel-footnote {
  margin: 0;
  font-size: 12.5px;
  color: #7784a1;
  line-height: 1.6;
}

/* 总览与卡片 */
.overview-cards {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 14px;
}
.stat-card {
  padding: 18px 20px;
  border-radius: 16px;
  border: 1px solid rgba(255, 255, 255, 0.08);
  background: rgba(255, 255, 255, 0.038);
  color: #f3f6ff;
  text-align: left;
  cursor: pointer;
  display: flex;
  flex-direction: column;
  gap: 10px;
  transition: border-color 0.2s ease, background-color 0.2s ease;
}
.stat-card:hover {
  background: rgba(255, 255, 255, 0.065);
  border-color: rgba(143, 179, 255, 0.36);
}
.stat-card-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 13px;
  color: #9ba7c2;
}
.stat-card strong {
  font-size: 26px;
  font-weight: 700;
}
.stat-card strong small {
  font-size: 14px;
  font-weight: 500;
  color: #8491ad;
}

.grouped-card {
  padding: 18px 20px;
  border-radius: 16px;
  border: 1px solid rgba(255, 255, 255, 0.08);
  background: rgba(255, 255, 255, 0.038);
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.grouped-card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}
.grouped-card-head h4 {
  margin: 0;
  font-size: 14px;
  color: #e8ecf8;
}
.grouped-card-head small {
  font-size: 12px;
  color: #8f9bb6;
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
  border: 1px solid rgba(255, 255, 255, 0.09);
  font-size: 12px;
  color: #dce4f7;
}
.sub-summary-row {
  display: flex;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  font-size: 13px;
  color: #9ba7c2;
}
.redeem-row {
  display: flex;
  gap: 10px;
}
.redeem-row input {
  flex: 1;
  height: 40px;
  padding: 0 12px;
  border-radius: 10px;
  border: 1px solid rgba(255, 255, 255, 0.13);
  background: rgba(255, 255, 255, 0.05);
  color: #f8fafc;
  font-size: 13.5px;
}
.console-primary {
  height: 40px;
  padding: 0 18px;
  border: 0;
  border-radius: 10px;
  background: linear-gradient(135deg, #2563eb, #3b82f6);
  color: #fff;
  font-weight: 600;
  font-size: 13px;
  cursor: pointer;
}
.console-primary:disabled { opacity: 0.55; cursor: not-allowed; }
.token-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}
.token-head code {
  font-size: 12.5px;
  color: #93c5fd;
  word-break: break-all;
}

.plan-pill {
  display: inline-block;
  padding: 5px 12px;
  border-radius: 999px;
  background: rgba(59, 130, 246, 0.24);
  color: #dbeafe;
  font-size: 12.5px;
  font-weight: 700;
}
.plan-pill[data-plan="pro"] { background: rgba(16, 185, 129, 0.24); color: #a7f3d0; }
.plan-pill[data-plan="team"] { background: rgba(139, 92, 246, 0.28); color: #ddd6fe; }
.plan-pill[data-plan="enterprise"] { background: rgba(245, 158, 11, 0.28); color: #fde68a; }

.console-error {
  margin: 0;
  padding: 10px 12px;
  border-radius: 10px;
  background: rgba(239, 68, 68, 0.14);
  border: 1px solid rgba(239, 68, 68, 0.35);
  color: #fca5a5;
  font-size: 12.5px;
}
.console-ok {
  margin: 0;
  padding: 10px 12px;
  border-radius: 10px;
  background: rgba(16, 185, 129, 0.14);
  border: 1px solid rgba(16, 185, 129, 0.35);
  color: #6ee7b7;
  font-size: 12.5px;
}

.epay-card,
.license-card {
  margin-top: 14px;
  display: flex;
  flex-direction: column;
  gap: 14px;
  padding: 16px;
}
.sub-card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}
.lic-sub {
  display: block;
  margin-top: 4px;
  font-size: 12px;
  color: var(--muted, #8f9bb6);
}
.lic-actions,
.pay-type-pills {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.cycle-switch {
  display: inline-flex;
  padding: 3px;
  border-radius: 10px;
  background: rgba(255, 255, 255, 0.05);
  border: 1px solid var(--border, rgba(255, 255, 255, 0.08));
}
.cycle-switch button {
  padding: 5px 12px;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: var(--muted, #8f9bb6);
  font-size: 12.5px;
  cursor: pointer;
}
.cycle-switch button.active {
  background: rgba(99, 102, 241, 0.25);
  color: #fff;
}
.buy-plan-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(170px, 1fr));
  gap: 10px;
}
.buy-plan-item {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 6px;
  padding: 12px 14px;
  border-radius: 12px;
  background: rgba(255, 255, 255, 0.03);
  border: 1px solid var(--border, rgba(255, 255, 255, 0.08));
  color: inherit;
  cursor: pointer;
  text-align: left;
}
.buy-plan-item.active {
  border-color: rgba(99, 102, 241, 0.65);
  background: rgba(99, 102, 241, 0.14);
}
.buy-price {
  font-size: 18px;
  font-weight: 700;
}
.buy-price small {
  font-size: 12px;
  font-weight: 400;
  color: var(--muted, #8f9bb6);
}
.buy-foot-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}
.pay-type-pill {
  padding: 6px 12px;
  border-radius: 999px;
  border: 1px solid var(--border, rgba(255, 255, 255, 0.1));
  background: transparent;
  color: var(--muted, #8f9bb6);
  font-size: 12.5px;
  cursor: pointer;
}
.pay-type-pill.active {
  border-color: rgba(16, 185, 129, 0.6);
  background: rgba(16, 185, 129, 0.16);
  color: #6ee7b7;
}
.console-ghost {
  padding: 7px 12px;
  border-radius: 10px;
  border: 1px solid var(--border, rgba(255, 255, 255, 0.12));
  background: rgba(255, 255, 255, 0.04);
  color: inherit;
  font-size: 12.5px;
  cursor: pointer;
}
.offline-form {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.offline-form textarea {
  width: 100%;
  box-sizing: border-box;
  padding: 10px 12px;
  border-radius: 10px;
  border: 1px solid var(--border, rgba(255, 255, 255, 0.12));
  background: rgba(0, 0, 0, 0.22);
  color: inherit;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 12px;
  resize: vertical;
}
.offline-foot {
  display: flex;
  justify-content: flex-end;
}

@media (max-width: 780px) {
  .console-shell {
    grid-template-columns: 1fr;
    gap: 20px;
  }
  .overview-cards {
    grid-template-columns: 1fr;
  }
  .grouped-row {
    flex-direction: column;
    align-items: flex-start;
  }
}

/* 新增分组沿用控制台配色变量，随主题同步。 */
.account-extra { color: var(--text, #e8ecf8); }
.account-stack, .account-form { display: flex; flex-direction: column; gap: 12px; min-width: 0; }
.account-extra .grouped-card, .account-secret { background: var(--card, rgba(255,255,255,.035)); border-color: var(--border, rgba(255,255,255,.1)); color: inherit; }
.account-extra h4, .account-extra p { margin: 0; }
.account-extra p, .account-extra small { line-height: 1.6; color: var(--muted, #94a3b8); overflow-wrap: anywhere; }
.account-extra .row-title strong { color: inherit; }
.account-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.account-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; }
.account-form label { display: flex; flex-direction: column; gap: 7px; font-size: 12px; min-width: 0; }
.account-form input, .account-form select, .account-form textarea { box-sizing: border-box; width: 100%; min-width: 0; border: 1px solid var(--border, #334155); background: var(--bg-soft, #151e30); color: var(--text, #e8ecf8); padding: 10px 12px; border-radius: 10px; font: inherit; }
.account-form select option { background: var(--bg-soft, #151e30); }
.account-form input:focus-visible, .account-form textarea:focus-visible, .account-form select:focus-visible { outline: 2px solid #60a5fa; outline-offset: 2px; }
.account-extra .console-ghost, .account-secret .console-ghost { color: var(--text, #d6dff2); border-color: var(--border, #334155); }
.account-extra .row-tag { color: var(--text, #b7c3dd); background: var(--bg-soft, rgba(255,255,255,.08)); }
.account-extra .quota-pill { color: var(--text, #cbd5e1); }
.account-extra .console-primary:disabled, .account-extra .console-ghost:disabled { opacity: .5; cursor: not-allowed; }
.account-notice { border-left: 3px solid #f59e0b; padding: 8px 12px; background: rgba(245,158,11,.1); font-size: 13px; line-height: 1.6; }
.account-traffic { display: grid; gap: 5px; font-size: 12px; }
.account-traffic progress { width: 100%; height: 6px; accent-color: #60a5fa; }
.account-node-main { width: 100%; }
.account-stats strong { display: block; margin-top: 10px; font-size: 24px; }
.account-positive { color: #16a34a; }
.account-negative, .account-extra .account-danger { color: #ef4444; }
.account-code { display: flex; gap: 8px; }
.account-code input { flex: 1; }
.account-code button { flex-shrink: 0; }
.account-provider-avatar, .account-provider-icon { width: 32px; height: 32px; border-radius: 50%; object-fit: cover; }
.account-provider-icon { display: grid; place-items: center; background: var(--bg-soft, #1e293b); font-weight: 700; }
.account-secret-backdrop { position: fixed; inset: 0; z-index: 2200; display: grid; place-items: center; padding: 20px; background: rgba(8,12,22,.7); backdrop-filter: blur(10px); }
.account-secret { width: min(540px, 100%); max-height: 80vh; overflow: auto; box-sizing: border-box; color: var(--text, #e8ecf8); background: var(--bg-soft, #111827); }
.account-secret code { white-space: pre-wrap; overflow-wrap: anywhere; padding: 12px; border-radius: 8px; background: var(--card, #1e293b); user-select: all; }
@media (max-width: 640px) { .account-grid { grid-template-columns: 1fr; } .account-code { flex-wrap: wrap; } .account-extra .grouped-row { flex-wrap: wrap; gap: 12px; } }
.workspace-detail { border-color: var(--accent, #60a5fa) !important; }
.workspace-link { overflow-wrap: anywhere; user-select: all; font-size: 13px; }
.workspace-invite { border-top: 1px solid var(--border, #334155); padding-top: 12px; }
.workspace-sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
.server-space-tabs { display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 16px; }
.server-space-tabs button { display: inline-flex; align-items: center; gap: 8px; max-width: 100%; padding: 9px 13px; border: 1px solid var(--border, #334155); border-radius: 12px; background: var(--card, #182033); color: var(--text, #d6dff2); font: inherit; font-size: 13px; cursor: pointer; }
.server-space-tabs button span { overflow-wrap: anywhere; }.server-space-tabs button.active { border-color: var(--accent, #60a5fa); background: color-mix(in srgb, var(--accent, #60a5fa) 14%, transparent); }
.server-space-tabs button em { border-radius: 999px; padding: 2px 7px; font-size: 11px; font-style: normal; background: var(--bg-soft, #10192c); }
.server-space-tabs button:focus-visible { outline: 2px solid var(--accent, #60a5fa); outline-offset: 3px; }
.server-space-actions { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 8px; margin-bottom: 16px; }
</style>
