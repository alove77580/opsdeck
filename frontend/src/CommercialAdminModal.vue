<script setup lang="ts">
// 作者：Lethe；创建日期：2026-12-18。
// 商业化管理后台（仅超级管理员可用）：采用与个人控制台一致的左侧悬浮导航卡片 + 右侧分组列表双栏布局，
// 完整涵盖运营概览、用户与套餐、兑换码、离线 License、发布分发、官方中继池、第三方登录、人机验证与 SMTP 发信。
import { computed, reactive, ref, watch } from 'vue'
import Icon from './Icon.vue'
import PlanAvatar from './PlanAvatar.vue'

interface AdminUser {
  id?: string
  username: string
  name?: string
  email?: string
  avatar?: string
  plan?: string
}

const props = defineProps<{
  open: boolean
  embedded?: boolean
  user?: AdminUser | null
}>()

const emit = defineEmits<{
  close: []
  openConsole: []
}>()

type AdminTab = 'overview' | 'pricing' | 'epay' | 'users' | 'redeem' | 'licenses' | 'smtp' | 'captcha' | 'distribution' | 'relays' | 'oauth' | 'announcements'
const tab = ref<AdminTab>('overview')
const busy = ref(false)
const error = ref('')
const feedback = ref('')

const overview = ref<any>(null)
interface DauPoint {
  date: string
  dau: number
  web: number
  desktop: number
}
interface DauReport {
  days: number
  timezone: string
  summary: {
    today: number
    yesterday: number
    avg7: number
    avg30: number
    peak: number
    peakDate: string
    totalUnique: number
    todayDesktop: number
    todayWeb: number
  }
  series: DauPoint[]
}
type DauMetric = 'dau' | 'desktop' | 'web'
const dauDays = ref<7 | 30 | 90>(30)
const dauReport = ref<DauReport | null>(null)
const dauLoading = ref(false)
const dauError = ref('')
const dauHover = ref<number | null>(null)
const dauChartElement = ref<HTMLElement | null>(null)
const dauChartWidth = ref(760)
const dauGradientId = `adm-dau-${Math.random().toString(36).slice(2)}`
const dauMetrics: { key: DauMetric; label: string }[] = [
  { key: 'dau', label: '总日活（DAU）' },
  { key: 'desktop', label: '桌面端' },
  { key: 'web', label: 'Web 端' },
]
const dauVisible = reactive<Record<DauMetric, boolean>>({ dau: true, desktop: true, web: true })
let dauRequestVersion = 0
const dauSeries = computed(() => dauReport.value?.series || [])
const dauSummary = computed(() => dauReport.value?.summary)
const dauDelta = computed(() => (dauSummary.value?.today || 0) - (dauSummary.value?.yesterday || 0))
const dauEmpty = computed(() => !dauSeries.value.some(point => point.dau || point.desktop || point.web))
const dauScale = computed(() => {
  const maximum = Math.max(0, ...dauSeries.value.flatMap(point => dauMetrics.map(metric => dauVisible[metric.key] ? point[metric.key] : 0)))
  const rawStep = Math.max(1, maximum / 4)
  const magnitude = 10 ** Math.floor(Math.log10(rawStep))
  const step = ([1, 2, 5, 10].find(value => value * magnitude >= rawStep) || 10) * magnitude
  return { maximum: step * 4, step }
})
const dauTicks = computed(() => Array.from({ length: 5 }, (_, index) => index * dauScale.value.step))
const dauActivePoint = computed(() => dauHover.value === null ? null : dauSeries.value[dauHover.value] || null)
const dauDateLabels = computed(() => {
  const count = dauSeries.value.length
  const limit = dauChartWidth.value < 480 ? 3 : dauDays.value === 7 ? 7 : 6
  const step = Math.max(1, Math.ceil((count - 1) / (limit - 1)))
  return dauSeries.value.map((point, index) => ({ ...point, index })).filter(point => point.index % step === 0 && point.index < count - Math.ceil(step / 2) || point.index === count - 1)
})
const dauTooltipStyle = computed(() => {
  const position = dauX(dauHover.value ?? 0) / dauChartWidth.value * 100
  return { left: `${position}%`, transform: position > 65 ? 'translateX(calc(-100% - 12px))' : position < 30 ? 'translateX(12px)' : 'translateX(-50%)' }
})

function dauX(index: number) {
  return 40 + (dauSeries.value.length < 2 ? 0.5 : index / (dauSeries.value.length - 1)) * (dauChartWidth.value - 56)
}
function dauY(value: number) {
  return 212 - value / dauScale.value.maximum * 188
}
// 使用水平控制点连接相邻数据，保证平滑曲线不越过两端数值范围。
function dauPath(metric: DauMetric) {
  return dauSeries.value.map((point, index) => {
    const x = dauX(index)
    const y = dauY(point[metric])
    if (!index) return `M ${x} ${y}`
    const previous = dauSeries.value[index - 1]!
    const middle = (dauX(index - 1) + x) / 2
    return `C ${middle} ${dauY(previous[metric])}, ${middle} ${y}, ${x} ${y}`
  }).join(' ')
}
const dauArea = computed(() => dauSeries.value.length ? `${dauPath('dau')} L ${dauX(dauSeries.value.length - 1)} 212 L ${dauX(0)} 212 Z` : '')

function moveDauPointer(event: PointerEvent) {
  const bounds = event.currentTarget instanceof SVGSVGElement ? event.currentTarget.getBoundingClientRect() : null
  if (!bounds || !dauSeries.value.length) return
  const x = (event.clientX - bounds.left) / bounds.width * dauChartWidth.value
  dauHover.value = Math.max(0, Math.min(dauSeries.value.length - 1, Math.round((x - 40) / (dauChartWidth.value - 56) * (dauSeries.value.length - 1))))
}
function moveDauKeyboard(event: KeyboardEvent) {
  if (event.key === 'Escape') { dauHover.value = null; return }
  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key) || !dauSeries.value.length) return
  event.preventDefault()
  const last = dauSeries.value.length - 1
  dauHover.value = event.key === 'Home' ? 0 : event.key === 'End' ? last : Math.max(0, Math.min(last, (dauHover.value ?? -1) + (event.key === 'ArrowLeft' ? -1 : 1)))
}
watch(dauChartElement, (element, _previous, cleanup) => {
  if (!element) return
  const observer = new ResizeObserver(([entry]) => {
    if (entry) dauChartWidth.value = Math.max(240, entry.contentRect.width)
  })
  observer.observe(element)
  cleanup(() => observer.disconnect())
})

async function loadDau(days = dauDays.value) {
  const version = ++dauRequestVersion
  dauDays.value = days
  dauLoading.value = true
  dauError.value = ''
  dauHover.value = null
  dauReport.value = null
  try {
    const report: DauReport = await request(`/api/admin/commercial/dau?days=${days}`)
    if (version === dauRequestVersion) dauReport.value = report
  } catch (e) {
    if (version === dauRequestVersion) dauError.value = (e as Error).message || '日活数据加载失败'
  } finally {
    if (version === dauRequestVersion) dauLoading.value = false
  }
}
const pricingPlans = ref<any[]>([])
const epayForm = reactive({
  enabled: false,
  gatewayUrl: '',
  pid: '',
  key: '',
  notifyBase: '',
  enabledTypes: ['alipay', 'wxpay'] as string[],
  hasSecret: false,
})
const epayConfigured = ref(false)
const paymentOrders = ref<any[]>([])
const paymentSummary = reactive({ paidCount: 0, totalPaidCents: 0 })
const users = ref<any[]>([])
const redeemCodes = ref<any[]>([])
const licenses = ref<any[]>([])
const issuedToken = ref('')

const redeemForm = reactive({ plan: 'pro', durationDays: 30, count: 5, note: '' })
const licenseForm = reactive({ subject: '', plan: 'enterprise', durationDays: 365, maxDevices: 20, offline: true, note: '' })
const smtpForm = reactive({ host: '', port: 465, username: '', password: '', from: '', fromName: '云舵 OpsDeck', useTLS: true, hasSecret: false })
const testEmailTo = ref('')
const captchaForm = reactive({ provider: 'builtin', turnstileSiteKey: '', turnstileSecret: '', hasSecret: false })
const captchaEffective = ref('builtin')
const distributionForm = reactive({ enabled: true, repository: 'alove77580/opsdeck', mirrors: 'https://gh-proxy.com/' })
const distributionStatus = ref<any>(null)
const relayNodes = ref<any[]>([])
const relayInstallCommand = ref('')
const relayForm = reactive({ name: '', host: '', port: 18443, monthlyQuotaGb: 0, resetDay: 1, note: '', isPremium: false })
const relayLatencies = reactive<Record<string, { ok: boolean; latencyMs: number; error?: string; checkedAt?: string }>>({})
const pingingRelays = ref(false)
const announcements = ref<any[]>([])
const editingAnnouncementId = ref('')
const announcementForm = reactive({
  title: '',
  content: '',
  category: 'info',
  pinned: false,
  popup: true,
  published: true,
})

function resetAnnouncementForm() {
  editingAnnouncementId.value = ''
  announcementForm.title = ''
  announcementForm.content = ''
  announcementForm.category = 'info'
  announcementForm.pinned = false
  announcementForm.popup = true
  announcementForm.published = true
}

function editAnnouncement(item: any) {
  editingAnnouncementId.value = item.id
  announcementForm.title = item.title || ''
  announcementForm.content = item.content || ''
  announcementForm.category = item.category || 'info'
  announcementForm.pinned = Boolean(item.pinned)
  announcementForm.popup = Boolean(item.popup)
  announcementForm.published = Boolean(item.published)
}

function announcementCategoryLabel(cat: string) {
  const map: Record<string, string> = {
    info: '通知',
    update: '更新',
    activity: '活动',
    maintenance: '维护',
    important: '重要',
  }
  return map[cat] || '通知'
}

async function saveAnnouncement() {
  error.value = ''
  feedback.value = ''
  try {
    const payload = {
      title: announcementForm.title.trim(),
      content: announcementForm.content.trim(),
      category: announcementForm.category,
      pinned: announcementForm.pinned,
      popup: announcementForm.popup,
      published: announcementForm.published,
    }
    if (editingAnnouncementId.value) {
      await request(`/api/admin/commercial/announcements/${encodeURIComponent(editingAnnouncementId.value)}`, 'PATCH', payload)
      feedback.value = '公告已更新'
    } else {
      await request('/api/admin/commercial/announcements', 'POST', payload)
      feedback.value = '公告已发布'
    }
    resetAnnouncementForm()
    const data = await request('/api/admin/commercial/announcements')
    announcements.value = data.items || []
  } catch (e) {
    error.value = (e as Error).message || '保存公告失败'
  }
}

async function toggleAnnouncementFlag(item: any, field: 'pinned' | 'popup' | 'published') {
  error.value = ''
  feedback.value = ''
  try {
    await request(`/api/admin/commercial/announcements/${encodeURIComponent(item.id)}`, 'PATCH', {
      [field]: !item[field],
    })
    const data = await request('/api/admin/commercial/announcements')
    announcements.value = data.items || []
  } catch (e) {
    error.value = (e as Error).message || '更新公告失败'
  }
}

async function deleteAnnouncement(item: any) {
  if (!window.confirm(`确认删除公告「${item.title}」吗？`)) return
  error.value = ''
  feedback.value = ''
  try {
    await request(`/api/admin/commercial/announcements/${encodeURIComponent(item.id)}`, 'DELETE')
    if (editingAnnouncementId.value === item.id) resetAnnouncementForm()
    feedback.value = '公告已删除'
    const data = await request('/api/admin/commercial/announcements')
    announcements.value = data.items || []
  } catch (e) {
    error.value = (e as Error).message || '删除公告失败'
  }
}

function relayLatencyText(id: string) {
  const res = relayLatencies[id]
  if (!res) return '未测速'
  if (!res.ok || res.latencyMs < 0) return res.error || '超时'
  return `${res.latencyMs} ms`
}

function relayLatencyTone(id: string) {
  const res = relayLatencies[id]
  if (!res) return 'muted'
  if (!res.ok || res.latencyMs < 0 || res.latencyMs > 200) return 'warn'
  if (res.latencyMs <= 80) return 'ok'
  return 'warn'
}

async function pingRelays(ids?: string[]) {
  if (pingingRelays.value) return
  pingingRelays.value = true
  error.value = ''
  try {
    const data = await request('/api/admin/commercial/relays/ping', 'POST', ids?.length ? { ids } : {})
    const results = Array.isArray(data.results) ? data.results : []
    for (const r of results) {
      if (r && r.id) relayLatencies[r.id] = r
    }
    feedback.value = ids?.length ? '已完成节点延迟测速' : `已完成 ${results.length} 个中继节点的批量测速`
  } catch (e) {
    error.value = (e as Error).message || '中继测速失败'
  } finally {
    pingingRelays.value = false
  }
}
const pointsConfig = reactive({ enabled: false, intervalSeconds: 3600, pointsPerInterval: 1, premiumMultiplier: 2, dailyCapPerNode: 48, maxRelaysPerUser: 5, products: [] as any[] })
const pointsLoaded = ref(false)
const intervalUnit = ref<'hours' | 'seconds'>('hours')
const intervalValue = computed({
  get: () => pointsConfig.intervalSeconds / (intervalUnit.value === 'hours' ? 3600 : 1),
  set: (value: number) => { pointsConfig.intervalSeconds = Number(value) * (intervalUnit.value === 'hours' ? 3600 : 1) },
})
type OAuthProvider = 'github' | 'google' | 'nodeloc'
const oauthProviders: { id: OAuthProvider; name: string; scope: string; applicationUrl?: string; explanation: string }[] = [
  { id: 'github', name: 'GitHub', scope: 'read:user user:email', applicationUrl: 'https://github.com/settings/developers', explanation: '默认权限 read:user user:email，用于读取昵称、头像与已验证主邮箱。' },
  { id: 'google', name: 'Google', scope: 'openid email profile', applicationUrl: 'https://console.cloud.google.com/apis/credentials', explanation: '需在 OAuth 同意屏幕中添加 openid email profile 权限范围。' },
  { id: 'nodeloc', name: 'NodeLoc（OpenID Connect / NL）', scope: 'openid profile email nodeloc.tier', explanation: '回调地址必须与 NodeLoc 应用登记完全一致，含协议、路径与末尾斜杠。' },
]
const nodeLocEndpoints = [
  { key: 'discoveryUrl', label: 'Discovery 接口地址', value: 'https://www.nodeloc.com/.well-known/openid-configuration' },
  { key: 'authorizeUrl', label: '授权（Authorize）', value: 'https://www.nodeloc.com/oauth-provider/authorize' },
  { key: 'tokenUrl', label: '换令牌（Token）', value: 'https://www.nodeloc.com/oauth-provider/token' },
  { key: 'userinfoUrl', label: '用户信息（UserInfo）', value: 'https://www.nodeloc.com/oauth-provider/userinfo' },
  { key: 'jwksUrl', label: '公钥（JWKS）', value: 'https://www.nodeloc.com/.well-known/jwks.json' },
  { key: 'logoutUrl', label: '退出登录（Logout）', value: 'https://www.nodeloc.com/oauth-provider/logout' },
]
const oauthForm = reactive({ publicBaseUrl: '', ...Object.fromEntries(oauthProviders.map(p => [p.id, { enabled: false, clientId: '', clientSecret: '', hasSecret: false, scope: p.scope }])) } as { publicBaseUrl: string } & Record<OAuthProvider, any>)
const oauthGuides = ref<any>(null)
const oauthLoaded = ref(false)
const oauthBase = computed(() => (oauthForm.publicBaseUrl.trim() || window.location.origin).replace(/\/+$/, ''))
const copied = reactive<Record<string, boolean>>({})

function oauthParameters(provider: OAuthProvider) {
  const callback = `${oauthBase.value}/api/auth/oauth/${provider}/callback`
  if (provider === 'github') return [{ label: 'Homepage URL', value: oauthBase.value }, { label: 'Authorization callback URL', value: callback }]
  if (provider === 'google') return [{ label: '已获授权的 JavaScript 来源', value: oauthBase.value }, { label: '已获授权的重定向 URI', value: callback }]
  return [{ label: '回调地址 (redirect_uri)', value: callback }, ...nodeLocEndpoints.map(endpoint => ({ ...endpoint, value: oauthForm.nodeloc[endpoint.key]?.trim() || endpoint.value })), { label: '默认权限范围（Scope）', value: 'openid profile email nodeloc.tier' }]
}

function oauthStatus(provider: OAuthProvider) {
  const config = oauthForm[provider]
  if (!config.clientId.trim() || !(config.hasSecret || config.clientSecret.trim())) return '未配置'
  return config.enabled ? '已启用' : '未启用'
}

async function saveOAuth() {
  busy.value = true; error.value = ''; feedback.value = ''
  try {
    const base = new URL(oauthBase.value)
    if (!['http:', 'https:'].includes(base.protocol) || base.username || base.password || base.pathname !== '/' || base.search || base.hash) throw new Error('站点公网根地址必须是 http:// 或 https:// 域名，不能包含路径、参数或账号信息')
    for (const provider of oauthProviders) {
      const c = oauthForm[provider.id]
      if (c.enabled && !c.clientId.trim()) throw new Error(`请填写 ${provider.name} 的 Client ID 后再启用`)
      if (c.enabled && !c.hasSecret && !c.clientSecret.trim()) throw new Error(`请填写 ${provider.name} 的 Client Secret 后再启用；当前没有已保存的密钥`)
    }
    const payload: { publicBaseUrl: string; providers: Record<string, any> } = { publicBaseUrl: oauthForm.publicBaseUrl.trim() ? base.origin : '', providers: {} }
    for (const provider of oauthProviders) {
      const config = oauthForm[provider.id]
      payload.providers[provider.id] = { enabled: config.enabled, clientId: config.clientId.trim(), clientSecret: config.clientSecret, scope: config.scope.trim() || provider.scope }
      for (const key of ['issuer', ...nodeLocEndpoints.map(endpoint => endpoint.key)]) {
        if (typeof config[key] === 'string') payload.providers[provider.id][key] = config[key].trim()
      }
    }
    await request('/api/admin/commercial/oauth', 'POST', payload)
    for (const provider of oauthProviders) {
      const c = oauthForm[provider.id]
      c.hasSecret = Boolean(c.hasSecret || c.clientSecret.trim())
      c.clientSecret = ''
    }
    oauthForm.publicBaseUrl = payload.publicBaseUrl
    feedback.value = '第三方登录配置已保存'
  } catch (e) { error.value = (e as Error).message || '请填写有效的站点公网根地址' }
  finally { busy.value = false }
}

function quotaLabel(u: any, kind: 'Servers' | 'Devices') {
  const base = u[`baseMax${kind}`] ?? u[`base${kind}`] ?? u[`max${kind}`]
  const bonus = Number(u[`bonus${kind}`]) || 0
  if (base === undefined || base === null) return `基础待同步 + ${bonus} = 待同步`
  return Number(base) <= 0 ? `不限 + ${bonus} = 不限` : `${base} + ${bonus} = ${Number(base) + bonus}`
}

function premiumLabel(value: string) {
  if (!value) return '未开通优质中继'
  const date = new Date(value)
  if (!Number.isFinite(date.getTime())) return '优质中继到期时间待同步'
  return `${date.getTime() > Date.now() ? '优质中继有效' : '优质中继已到期'} · ${date.toLocaleString('zh-CN')}`
}

function localDateTime(value: string) {
  if (!value) return ''
  const date = new Date(value)
  return Number.isFinite(date.getTime()) ? new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16) : ''
}

function adjustBonus(u: any, key: 'bonusServers' | 'bonusDevices', delta: number) {
  u[key] = Math.max(0, (Number(u[key]) || 0) + delta)
}

function setPremiumDays(u: any, days: number) {
  u._addPremiumRelayDays = days
  u._premiumExpiresInput = days ? undefined : ''
}

function formatOnlineTime(seconds = 0) {
  const minutes = Math.floor(Math.max(0, Number(seconds) || 0) / 60)
  return `${Math.floor(minutes / 60)} 小时 ${minutes % 60} 分钟`
}

async function savePointsConfig() {
  busy.value = true; error.value = ''; feedback.value = ''
  try {
    if (!Number.isInteger(pointsConfig.intervalSeconds) || pointsConfig.intervalSeconds < 1 || pointsConfig.intervalSeconds > 2592000) throw new Error('结算周期必须为 1 秒至 30 天之间的整数秒数')
    for (const key of ['pointsPerInterval', 'dailyCapPerNode', 'maxRelaysPerUser'] as const) {
      if (!Number.isSafeInteger(pointsConfig[key]) || pointsConfig[key] < 1) throw new Error('基础积分、每日积分上限和中继数量必须为正整数')
    }
    if (!Number.isSafeInteger(pointsConfig.premiumMultiplier) || pointsConfig.premiumMultiplier < 1 || pointsConfig.premiumMultiplier > 100) throw new Error('优质节点倍率必须为 1 至 100 的整数')
    for (const product of pointsConfig.products) {
      if (!product.name?.trim() || !['bonus_servers', 'bonus_devices', 'premium_relay_days'].includes(product.type) || !Number.isSafeInteger(product.quantity) || product.quantity < 1 || !Number.isSafeInteger(product.pointsCost) || product.pointsCost < 1) throw new Error('请完整填写商品名称、类型，以及大于 0 的整数奖励数量和所需积分')
    }
    const { products, ...config } = pointsConfig
    const items = products.map(product => ({ id: product.id, name: product.name.trim(), rewardType: product.type, rewardAmount: product.quantity, cost: product.pointsCost, enabled: Boolean(product.enabled) }))
    await request('/api/admin/commercial/points-config', 'POST', { config, items })
    feedback.value = '中继积分规则与兑换商品已保存'
  } catch (e) { error.value = (e as Error).message }
  finally { busy.value = false }
}

async function togglePremiumRelay(node: any) {
  busy.value = true; error.value = ''; feedback.value = ''
  try {
    await request(`/api/admin/commercial/relays/${encodeURIComponent(node.id)}`, 'PATCH', { isPremium: !node.isPremium })
    await loadTab('relays')
    feedback.value = node.isPremium ? '已取消优质中继' : '已设为优质中继'
  } catch (e) { error.value = (e as Error).message }
  finally { busy.value = false }
}

const displayName = computed(() => props.user?.name || props.user?.username || '超级管理员')
const displayEmail = computed(() => props.user?.email || props.user?.username || '商业化运营中心')

const onlineRelaysCount = computed(() => relayNodes.value.filter(n => n.status === 'online').length)

async function request(path: string, method = 'GET', body?: any) {
  const res = await fetch(path, {
    method,
    cache: 'no-store',
    headers: method === 'GET' ? {} : { 'Content-Type': 'application/json', 'X-AutoShip-Request': '1' },
    body: body ? JSON.stringify(body) : undefined
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data.error || '请求失败')
  return data
}

async function loadTab(nextTab = tab.value) {
  busy.value = true
  error.value = ''
  try {
    if (nextTab === 'overview') {
      await Promise.all([
        request('/api/admin/commercial/overview').then(data => { overview.value = data }),
        loadDau(),
      ])
    } else if (nextTab === 'pricing') {
      const data = await request('/api/admin/commercial/pricing')
      pricingPlans.value = (data.plans || []).map((p: any) => ({
        ...p,
        maxCreateOrgs: p.maxCreateOrgs ?? 0,
        maxJoinOrgs: p.maxJoinOrgs ?? 0,
        maxOrgMembers: p.maxOrgMembers ?? 0,
        monthlyYuan: Number(((p.monthlyPriceCents || 0) / 100).toFixed(2)),
        yearlyYuan: Number(((p.yearlyPriceCents || 0) / 100).toFixed(2)),
        featuresText: (p.features || []).join('\n'),
      }))
    } else if (nextTab === 'epay') {
      const [cfgData, orderData] = await Promise.all([
        request('/api/admin/commercial/epay'),
        request('/api/admin/commercial/orders'),
      ])
      const c = cfgData.config || {}
      epayForm.enabled = Boolean(c.enabled)
      epayForm.gatewayUrl = c.gatewayUrl || ''
      epayForm.pid = c.pid || ''
      epayForm.key = ''
      epayForm.notifyBase = c.notifyBase || ''
      epayForm.enabledTypes = Array.isArray(c.enabledTypes) && c.enabledTypes.length ? [...c.enabledTypes] : ['alipay', 'wxpay']
      epayForm.hasSecret = Boolean(c.hasSecret)
      epayConfigured.value = Boolean(cfgData.configured)
      paymentOrders.value = orderData.orders || []
      paymentSummary.paidCount = orderData.paidCount || 0
      paymentSummary.totalPaidCents = orderData.totalPaidCents || 0
    } else if (nextTab === 'users') {
      users.value = await request('/api/admin/commercial/users')
    } else if (nextTab === 'redeem') {
      redeemCodes.value = await request('/api/admin/commercial/redeem-codes')
    } else if (nextTab === 'licenses') {
      const data = await request('/api/admin/commercial/licenses')
      licenses.value = data.licenses || []
    } else if (nextTab === 'distribution') {
      const data = await request('/api/admin/commercial/distribution')
      distributionStatus.value = data
      Object.assign(distributionForm, data.config, { mirrors: (data.config?.mirrors || []).join('\n') })
    } else if (nextTab === 'announcements') {
      const data = await request('/api/admin/commercial/announcements')
      announcements.value = data.items || []
    } else if (nextTab === 'relays') {
      const data = await request('/api/admin/commercial/relays')
      relayNodes.value = data.nodes || []
      pointsLoaded.value = false
      const pointsData = await request('/api/admin/commercial/points-config')
      Object.assign(pointsConfig, pointsData.config || pointsData)
      pointsConfig.products = (pointsData.items || (pointsData.config || pointsData).products || []).map((item: any) => ({ ...item, type: item.rewardType ?? item.type, quantity: item.rewardAmount ?? item.quantity, pointsCost: item.cost ?? item.pointsCost }))
      intervalUnit.value = pointsConfig.intervalSeconds % 3600 === 0 ? 'hours' : 'seconds'
      pointsLoaded.value = true
    } else if (nextTab === 'oauth') {
      oauthLoaded.value = false
      const data = await request('/api/admin/commercial/oauth')
      const config = data.config || data
      oauthForm.publicBaseUrl = config.publicBaseUrl || ''
      for (const provider of oauthProviders) {
        const c = config.providers?.[provider.id] || config[provider.id] || {}
        oauthForm[provider.id] = { ...c, enabled: Boolean(c.enabled), clientId: c.clientId || '', clientSecret: '', hasSecret: Boolean(c.hasSecret || c.hasClientSecret), scope: c.scope || provider.scope }
      }
      oauthGuides.value = data.guides || data.guide || config.guides || config.guide || null
      oauthLoaded.value = true
    } else if (nextTab === 'captcha') {
      const data = await request('/api/admin/commercial/captcha')
      const c = data.config || {}
      captchaForm.provider = c.provider || 'builtin'
      captchaForm.turnstileSiteKey = c.turnstileSiteKey || ''
      captchaForm.turnstileSecret = ''
      captchaForm.hasSecret = Boolean(c.hasSecret)
      captchaEffective.value = data.effectiveProvider || captchaForm.provider
    } else if (nextTab === 'smtp') {
      const data = await request('/api/admin/commercial/smtp')
      const c = data.config || {}
      smtpForm.host = c.host || ''
      smtpForm.port = c.port || 465
      smtpForm.username = c.username || ''
      smtpForm.password = ''
      smtpForm.from = c.from || ''
      smtpForm.fromName = c.fromName || '云舵 OpsDeck'
      smtpForm.useTLS = c.useTLS !== false
      smtpForm.hasSecret = Boolean(c.hasSecret)
    }
  } catch (e) {
    error.value = (e as Error).message || '加载失败'
  } finally {
    busy.value = false
  }
}

function switchTab(next: AdminTab) {
  tab.value = next
  feedback.value = ''
  error.value = ''
  void loadTab(next)
}

async function saveUserRow(u: any) {
  if (busy.value) return
  busy.value = true
  error.value = ''
  feedback.value = ''
  try {
    for (const key of ['bonusServers', 'bonusDevices'] as const) {
      if (!Number.isSafeInteger(Number(u[key] ?? 0)) || Number(u[key] ?? 0) < 0) throw new Error('额外服务器数和在线设备数必须为非负整数')
    }
    const pointsDelta = Number(u._pointsDelta || 0)
    if (!Number.isSafeInteger(pointsDelta)) throw new Error('积分调整值必须是整数，可正可负')
    if (u._premiumExpiresInput && !Number.isFinite(new Date(u._premiumExpiresInput).getTime())) throw new Error('请选择有效的优质中继到期时间')
    await request(`/api/admin/commercial/users/${encodeURIComponent(u.id)}`, 'POST', {
      plan: u.plan,
      expiresAt: u._expiresInput !== undefined ? u._expiresInput : undefined,
      disabled: Boolean(u.disabled),
      bonusServers: Number(u.bonusServers ?? 0),
      bonusDevices: Number(u.bonusDevices ?? 0),
      premiumRelayExpiresAt: u._premiumExpiresInput === undefined ? undefined : u._premiumExpiresInput ? new Date(u._premiumExpiresInput).toISOString() : '',
      addPremiumRelayDays: u._addPremiumRelayDays || undefined,
      pointsDelta,
      pointsNote: String(u._pointsNote || '').trim(),
    })
    feedback.value = `已保存账号 ${u.username} 的套餐、权益与积分`
    await loadTab('users')
  } catch (e) {
    error.value = (e as Error).message
  } finally { busy.value = false }
}

async function createRedeemCodes() {
  error.value = ''
  feedback.value = ''
  try {
    const data = await request('/api/admin/commercial/redeem-codes', 'POST', {
      plan: redeemForm.plan,
      durationDays: Number(redeemForm.durationDays) || 30,
      count: Number(redeemForm.count) || 1,
      note: redeemForm.note
    })
    const list = (data.codes || []).map((c: any) => c.code)
    feedback.value = `已成功生成 ${list.length} 个兑换码`
    await loadTab('redeem')
  } catch (e) {
    error.value = (e as Error).message
  }
}

async function revokeRedeem(code: string) {
  error.value = ''
  try {
    await request(`/api/admin/commercial/redeem-codes/${encodeURIComponent(code)}/revoke`, 'POST', {})
    feedback.value = `已作废兑换码 ${code}`
    await loadTab('redeem')
  } catch (e) {
    error.value = (e as Error).message
  }
}

async function issueLicense() {
  error.value = ''
  feedback.value = ''
  issuedToken.value = ''
  try {
    const data = await request('/api/admin/commercial/licenses/issue', 'POST', {
      subject: licenseForm.subject,
      plan: licenseForm.plan,
      durationDays: Number(licenseForm.durationDays) || 365,
      maxDevices: Number(licenseForm.maxDevices) || 20,
      offline: licenseForm.offline,
      note: licenseForm.note
    })
    issuedToken.value = data.token || ''
    feedback.value = 'License 签发成功，请复制下方签名令牌交付客户'
    licenseForm.subject = ''
    licenseForm.note = ''
    await loadTab('licenses')
  } catch (e) {
    error.value = (e as Error).message
  }
}

async function revokeLicense(id: string) {
  error.value = ''
  try {
    await request(`/api/admin/commercial/licenses/${encodeURIComponent(id)}/revoke`, 'POST', {})
    feedback.value = `已吊销 License ${id}`
    await loadTab('licenses')
  } catch (e) {
    error.value = (e as Error).message
  }
}

async function saveSMTP() {
  error.value = ''
  feedback.value = ''
  try {
    await request('/api/admin/commercial/smtp', 'POST', {
      host: smtpForm.host,
      port: Number(smtpForm.port) || 465,
      username: smtpForm.username,
      password: smtpForm.password,
      from: smtpForm.from,
      fromName: smtpForm.fromName,
      useTLS: smtpForm.useTLS
    })
    smtpForm.password = ''
    smtpForm.hasSecret = true
    feedback.value = 'SMTP 发信配置已加密保存'
  } catch (e) {
    error.value = (e as Error).message
  }
}

async function testSMTP() {
  error.value = ''
  feedback.value = ''
  try {
    const data = await request('/api/admin/commercial/smtp/test', 'POST', { to: testEmailTo.value.trim() })
    feedback.value = data.message || '测试邮件发送成功'
  } catch (e) {
    error.value = (e as Error).message
  }
}

async function saveCaptcha() {
  busy.value = true
  error.value = ''
  feedback.value = ''
  try {
    const data = await request('/api/admin/commercial/captcha', 'POST', {
      provider: captchaForm.provider,
      turnstileSiteKey: captchaForm.turnstileSiteKey,
      turnstileSecret: captchaForm.turnstileSecret
    })
    captchaForm.turnstileSecret = ''
    captchaForm.hasSecret = Boolean(data.config?.hasSecret)
    captchaEffective.value = data.config?.provider || captchaForm.provider
    feedback.value = '人机验证配置已保存并立即生效'
  } catch (e) {
    error.value = (e as Error).message
  } finally {
    busy.value = false
  }
}

async function copyText(text: string, label = '内容') {
  try {
    await navigator.clipboard.writeText(text)
    copied[text] = true
    window.setTimeout(() => { delete copied[text] }, 1800)
    feedback.value = `已复制${label}到剪贴板`
  } catch {
    error.value = '复制失败，请手动选中复制'
  }
}

async function saveDistribution() {
  busy.value = true; error.value = ''; feedback.value = ''
  try {
    distributionStatus.value = await request('/api/admin/commercial/distribution', 'POST', { ...distributionForm, mirrors: distributionForm.mirrors.split(/\r?\n/).map(v => v.trim()).filter(Boolean) })
    feedback.value = '发布源已保存，可立即刷新目录'
  } catch (e) { error.value = (e as Error).message }
  finally { busy.value = false }
}

async function refreshDistribution() {
  busy.value = true; error.value = ''; feedback.value = ''
  try {
    await request('/api/admin/commercial/distribution/refresh', 'POST', {})
    await loadTab('distribution'); feedback.value = '发布目录已同步'
  } catch (e) { error.value = (e as Error).message }
  finally { busy.value = false }
}

function formatRelayBytes(bytes = 0) {
  if (!bytes || bytes <= 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let value = bytes
  let idx = 0
  while (value >= 1024 && idx < units.length - 1) {
    value /= 1024
    idx += 1
  }
  return `${value >= 100 ? value.toFixed(0) : value.toFixed(1)} ${units[idx]}`
}

function relayStatusLabel(status: string) {
  if (status === 'online') return '在线转发中'
  if (status === 'draining') return '90% 自动排空'
  if (status === 'pending') return '等待首次心跳'
  if (status === 'disabled') return '已停用'
  return '离线'
}

async function createRelayNode() {
  busy.value = true; error.value = ''; feedback.value = ''
  try {
    const data = await request('/api/admin/commercial/relays', 'POST', {
      name: relayForm.name.trim(),
      host: relayForm.host.trim(),
      port: Number(relayForm.port) || 18443,
      monthlyQuotaGb: Number(relayForm.monthlyQuotaGb) || 0,
      resetDay: Number(relayForm.resetDay) || 1,
      note: relayForm.note.trim(),
      isPremium: relayForm.isPremium,
    })
    relayInstallCommand.value = data.installCommand || ''
    relayForm.name = ''
    relayForm.host = ''
    relayForm.note = ''
    relayForm.isPremium = false
    await loadTab('relays')
    feedback.value = '中继节点已登记，请复制下方一键安装命令到服务器执行'
  } catch (e) { error.value = (e as Error).message }
  finally { busy.value = false }
}

async function toggleRelayNode(node: any) {
  busy.value = true; error.value = ''; feedback.value = ''
  try {
    await request(`/api/admin/commercial/relays/${encodeURIComponent(node.id)}`, 'PATCH', { enabled: !node.enabled })
    await loadTab('relays')
    feedback.value = node.enabled ? '中继节点已停用' : '中继节点已启用'
  } catch (e) { error.value = (e as Error).message }
  finally { busy.value = false }
}

async function rotateRelayToken(node: any) {
  busy.value = true; error.value = ''; feedback.value = ''
  try {
    const data = await request(`/api/admin/commercial/relays/${encodeURIComponent(node.id)}`, 'PATCH', { rotateToken: true })
    relayInstallCommand.value = data.installCommand || ''
    feedback.value = `已重置节点「${node.name}」的认证令牌，请重新在服务器应用下方命令`
  } catch (e) { error.value = (e as Error).message }
  finally { busy.value = false }
}

async function deleteRelayNode(node: any) {
  busy.value = true; error.value = ''; feedback.value = ''
  try {
    await request(`/api/admin/commercial/relays/${encodeURIComponent(node.id)}`, 'DELETE')
    await loadTab('relays')
    feedback.value = `已删除中继节点「${node.name}」`
  } catch (e) { error.value = (e as Error).message }
  finally { busy.value = false }
}

async function savePricing() {
  busy.value = true; error.value = ''; feedback.value = ''
  try {
    const payload = pricingPlans.value.map((p: any, idx: number) => ({
      code: p.code,
      name: (p.name || '').trim(),
      subtitle: (p.subtitle || '').trim(),
      badge: (p.badge || '').trim(),
      highlighted: Boolean(p.highlighted),
      purchasable: p.code === 'free' ? false : Boolean(p.purchasable),
      contactSales: Boolean(p.contactSales),
      monthlyPriceCents: p.code === 'free' ? 0 : Math.max(0, Math.round((Number(p.monthlyYuan) || 0) * 100)),
      yearlyPriceCents: p.code === 'free' ? 0 : Math.max(0, Math.round((Number(p.yearlyYuan) || 0) * 100)),
      maxServers: Math.max(0, Number(p.maxServers) || 0),
      maxDevices: Math.max(0, Number(p.maxDevices) || 0),
      maxCreateOrgs: Math.max(0, Math.floor(Number(p.maxCreateOrgs) || 0)),
      maxJoinOrgs: Math.max(0, Math.floor(Number(p.maxJoinOrgs) || 0)),
      maxOrgMembers: Math.max(0, Math.floor(Number(p.maxOrgMembers) || 0)),
      aiQuotaMonthly: 0,
      entitlements: Array.isArray(p.entitlements) ? p.entitlements : [],
      features: String(p.featuresText || '').split(/\r?\n/).map((line: string) => line.trim()).filter(Boolean),
      sortOrder: idx + 1,
    }))
    await request('/api/admin/commercial/pricing', 'POST', { plans: payload })
    await loadTab('pricing')
    feedback.value = '套餐定价已保存并即时同步到官网定价页与下单流程'
  } catch (e) { error.value = (e as Error).message }
  finally { busy.value = false }
}

function toggleEpayType(type: string) {
  const idx = epayForm.enabledTypes.indexOf(type)
  if (idx >= 0) {
    if (epayForm.enabledTypes.length > 1) epayForm.enabledTypes.splice(idx, 1)
  } else {
    epayForm.enabledTypes.push(type)
  }
}

async function saveEpay() {
  busy.value = true; error.value = ''; feedback.value = ''
  try {
    const data = await request('/api/admin/commercial/epay', 'POST', {
      enabled: epayForm.enabled,
      gatewayUrl: epayForm.gatewayUrl.trim(),
      pid: epayForm.pid.trim(),
      key: epayForm.key.trim(),
      notifyBase: epayForm.notifyBase.trim(),
      enabledTypes: epayForm.enabledTypes,
    })
    epayForm.key = ''
    epayForm.hasSecret = Boolean(data.config?.hasSecret)
    epayConfigured.value = Boolean(data.configured)
    feedback.value = data.configured ? '易支付配置已加密保存并立即生效' : '易支付配置已保存（当前未启用）'
  } catch (e) { error.value = (e as Error).message }
  finally { busy.value = false }
}

function formatCents(cents = 0) {
  return `¥${((Number(cents) || 0) / 100).toFixed(2)}`
}

function payTypeLabel(type: string) {
  if (type === 'alipay') return '支付宝'
  if (type === 'wxpay') return '微信支付'
  if (type === 'qqpay') return 'QQ 钱包'
  return type
}

function orderStatusLabel(status: string) {
  if (status === 'paid') return '已支付'
  if (status === 'pending') return '待支付'
  if (status === 'closed') return '已关闭'
  return status || '未知'
}

watch(() => props.open, (v) => {
  if (v) {
    tab.value = 'overview'
    feedback.value = ''
    error.value = ''
    void loadTab('overview')
  }
}, { immediate: true })
</script>

<template>
  <Teleport to="body" :disabled="embedded">
    <div v-if="open" class="adm-backdrop" :class="{ embedded }" @click.self="emit('close')">
      <section class="adm-shell" :class="{ embedded }" :role="embedded ? undefined : 'dialog'" :aria-modal="embedded ? undefined : true" aria-label="商业管理后台">
        <!-- 左侧悬浮导航卡片（与个人控制台同源美学） -->
        <aside class="adm-sidebar">
          <div class="adm-profile">
            <PlanAvatar
              :avatar="user?.avatar"
              :name="displayName"
              :plan="user?.plan || 'enterprise'"
              :size="38"
            />
            <div class="adm-profile-meta">
              <div class="adm-profile-top">
                <strong>商业管理后台</strong>
                <span class="adm-super-pill">超管</span>
              </div>
              <small>{{ displayEmail }}</small>
            </div>
          </div>

          <nav class="adm-nav" aria-label="商业管理导航">
            <span class="adm-nav-group">运营总览</span>
            <button type="button" :class="{ active: tab === 'overview' }" @click="switchTab('overview')">
              <Icon name="grid" :size="15" />
              <span>数据概览</span>
            </button>

            <span class="adm-nav-group">商业与授权</span>
            <button type="button" :class="{ active: tab === 'pricing' }" @click="switchTab('pricing')">
              <Icon name="tag" :size="15" />
              <span>套餐定价</span>
            </button>
            <button type="button" :class="{ active: tab === 'epay' }" @click="switchTab('epay')">
              <Icon name="credit-card" :size="15" />
              <span>易支付与订单</span>
            </button>
            <button type="button" :class="{ active: tab === 'users' }" @click="switchTab('users')">
              <Icon name="user" :size="15" />
              <span>用户与套餐</span>
              <em v-if="overview?.totalUsers != null" class="adm-count">{{ overview.totalUsers }}</em>
            </button>
            <button type="button" :class="{ active: tab === 'redeem' }" @click="switchTab('redeem')">
              <Icon name="sparkles" :size="15" />
              <span>兑换码管理</span>
              <em v-if="overview?.validCodes != null" class="adm-count">{{ overview.validCodes }}</em>
            </button>
            <button type="button" :class="{ active: tab === 'licenses' }" @click="switchTab('licenses')">
              <Icon name="key" :size="15" />
              <span>离线 License</span>
              <em v-if="overview?.activeLicenses != null" class="adm-count">{{ overview.activeLicenses }}</em>
            </button>

            <span class="adm-nav-group">平台基础设施</span>
            <button type="button" :class="{ active: tab === 'distribution' }" @click="switchTab('distribution')">
              <Icon name="download" :size="15" />
              <span>发布与下载</span>
            </button>
            <button type="button" :class="{ active: tab === 'announcements' }" @click="switchTab('announcements')">
              <Icon name="bell" :size="15" />
              <span>公告管理</span>
            </button>
            <button type="button" :class="{ active: tab === 'relays' }" @click="switchTab('relays')">
              <Icon name="globe" :size="15" />
              <span>官方中继池</span>
              <em v-if="relayNodes.length" class="adm-count">{{ onlineRelaysCount }}/{{ relayNodes.length }}</em>
            </button>
            <button type="button" :class="{ active: tab === 'oauth' }" @click="switchTab('oauth')">
              <Icon name="key" :size="15" />
              <span>第三方登录</span>
            </button>
            <button type="button" :class="{ active: tab === 'captcha' }" @click="switchTab('captcha')">
              <Icon name="shield" :size="15" />
              <span>人机验证</span>
            </button>
            <button type="button" :class="{ active: tab === 'smtp' }" @click="switchTab('smtp')">
              <Icon name="mail" :size="15" />
              <span>SMTP 发信</span>
            </button>
          </nav>

          <div v-if="embedded" class="adm-divider"></div>
          <div v-if="embedded" class="adm-sidebar-foot">
            <button type="button" @click="emit('openConsole')">
              <Icon name="user" :size="15" />
              <span>返回个人控制台</span>
            </button>
          </div>
        </aside>

        <!-- 右侧内容面板 -->
        <div class="adm-main">
          <button v-if="!embedded" type="button" class="adm-close" aria-label="关闭" @click="emit('close')">×</button>

          <p v-if="error" class="adm-alert adm-alert-error" role="alert">{{ error }}</p>
          <p v-if="feedback" class="adm-alert adm-alert-ok">{{ feedback }}</p>

          <!-- 1. 数据概览 -->
          <div v-if="tab === 'overview'" class="adm-panel">
            <header class="adm-panel-head">
              <div>
                <h2>运营概览</h2>
                <p>实时掌握账号增长、订阅转化、兑换码库存与平台基础服务状态。</p>
              </div>
              <button type="button" class="adm-btn-ghost" :disabled="busy" @click="loadTab('overview')">
                <Icon name="refresh" :size="14" />
                <span>{{ busy ? '刷新中…' : '刷新' }}</span>
              </button>
            </header>

            <div v-if="overview" class="adm-kpi-grid">
              <button type="button" class="adm-kpi-card" @click="switchTab('users')">
                <div class="adm-kpi-top"><span>总用户数</span><Icon name="user" :size="15" /></div>
                <strong>{{ overview.totalUsers }}</strong>
                <small>启用 {{ overview.enabledUsers }} · 禁用 {{ overview.disabledUsers }}</small>
              </button>
              <button type="button" class="adm-kpi-card" @click="switchTab('users')">
                <div class="adm-kpi-top"><span>付费订阅用户</span><Icon name="sparkles" :size="15" /></div>
                <strong>{{ overview.paidUsers }}</strong>
                <small>Pro / Team / Enterprise</small>
              </button>
              <button type="button" class="adm-kpi-card" @click="switchTab('redeem')">
                <div class="adm-kpi-top"><span>有效兑换码</span><Icon name="credit-card" :size="15" /></div>
                <strong>{{ overview.validCodes }}</strong>
                <small>已核销 {{ overview.usedCodes }}</small>
              </button>
              <button type="button" class="adm-kpi-card" @click="switchTab('licenses')">
                <div class="adm-kpi-top"><span>已签发 License</span><Icon name="key" :size="15" /></div>
                <strong>{{ overview.issuedLicenses }}</strong>
                <small>当前有效 {{ overview.activeLicenses }}</small>
              </button>
              <div class="adm-kpi-card static">
                <div class="adm-kpi-top"><span>云端 SaaS 模式</span><Icon name="globe" :size="15" /></div>
                <strong>{{ overview.cloudMode ? '已开启' : '自托管' }}</strong>
                <small>AUTOSHIP_CLOUD_MODE</small>
              </div>
              <button type="button" class="adm-kpi-card" @click="switchTab('smtp')">
                <div class="adm-kpi-top"><span>SMTP 邮件发信</span><Icon name="mail" :size="15" /></div>
                <strong>{{ overview.smtpConfigured ? '已配置' : '未配置' }}</strong>
                <small>注册验证与找回密码</small>
              </button>
            </div>
            <div v-else class="adm-empty">{{ busy ? '正在加载运营概览…' : '暂无概览数据' }}</div>

            <section class="adm-card dau-card" aria-label="软件日活趋势" :aria-busy="dauLoading">
              <header class="dau-header">
                <div><h3>软件日活（DAU）趋势</h3><p>观察软件使用趋势，了解每日活跃用户变化</p></div>
                <div class="dau-controls">
                  <span class="dau-timezone">{{ !dauReport?.timezone || dauReport.timezone === 'Asia/Shanghai' ? '北京时间' : dauReport.timezone }}</span>
                  <div class="dau-segments" role="group" aria-label="日活统计周期">
                    <button v-for="days in ([7, 30, 90] as const)" :key="days" type="button" :aria-pressed="dauDays === days" :class="{ active: dauDays === days }" @click="loadDau(days)">近 {{ days }} 天</button>
                  </div>
                </div>
              </header>
              <div v-if="dauLoading" class="dau-state" role="status"><span class="dau-loader" />正在加载近 {{ dauDays }} 天的日活趋势…</div>
              <div v-else-if="dauError" class="dau-state" role="alert"><span>{{ dauError }}</span><button type="button" class="adm-btn-ghost sm" @click="loadDau()">重新加载</button></div>
              <template v-else-if="dauSummary">
                <div class="dau-stats">
                  <div class="dau-stat"><span>今日日活</span><strong>{{ dauSummary.today }}</strong><small :class="{ 'dau-up': dauDelta > 0, 'dau-down': dauDelta < 0 }">{{ dauDelta > 0 ? '↑' : dauDelta < 0 ? '↓' : '—' }} 较昨日{{ dauDelta ? ` ${Math.abs(dauDelta)} 人` : '持平' }}</small><small>桌面 {{ dauSummary.todayDesktop }} · Web {{ dauSummary.todayWeb }}</small></div>
                  <div class="dau-stat"><span>昨日日活</span><strong>{{ dauSummary.yesterday }}</strong><small>昨日活跃去重用户</small></div>
                  <div class="dau-stat"><span>近 7 日均值</span><strong>{{ dauSummary.avg7.toFixed(1) }}</strong><small>每日平均活跃用户</small></div>
                  <div class="dau-stat"><span>周期去重用户 / 峰值</span><strong>{{ dauSummary.totalUnique }}</strong><small>峰值 {{ dauSummary.peak }} 人</small><small>{{ dauSummary.peakDate || '暂无峰值日期' }}</small></div>
                </div>
                <div class="dau-legend" role="group" aria-label="选择显示的日活曲线">
                  <button v-for="metric in dauMetrics" :key="metric.key" type="button" :class="['dau-legend-item', `dau-${metric.key}`, { inactive: !dauVisible[metric.key] }]" :aria-pressed="dauVisible[metric.key]" @click="dauVisible[metric.key] = !dauVisible[metric.key]"><i />{{ metric.label }}</button>
                  <small>单位：人</small>
                </div>
                <div ref="dauChartElement" class="dau-chart">
                  <svg :viewBox="`0 0 ${dauChartWidth} 250`" class="dau-svg" role="img" aria-label="日活趋势图，使用左右方向键查看日期，Home 和 End 跳转首尾，Escape 关闭提示" tabindex="0" @pointermove="moveDauPointer" @pointerdown="moveDauPointer" @pointerleave="dauHover = null" @keydown="moveDauKeyboard" @blur="dauHover = null">
                    <defs><linearGradient :id="dauGradientId" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="currentColor" stop-opacity="0.22" /><stop offset="100%" stop-color="currentColor" stop-opacity="0.01" /></linearGradient></defs>
                    <g v-for="tick in dauTicks" :key="tick" class="dau-grid">
                      <line x1="40" :x2="dauChartWidth - 16" :y1="dauY(tick)" :y2="dauY(tick)" />
                      <text x="30" :y="dauY(tick) + 4" text-anchor="end">{{ tick }}</text>
                    </g>
                    <path v-if="dauVisible.dau" :d="dauArea" :fill="`url(#${dauGradientId})`" />
                    <template v-for="metric in dauMetrics" :key="metric.key">
                      <path v-if="dauVisible[metric.key]" :d="dauPath(metric.key)" :class="['dau-line', `dau-${metric.key}`]" />
                      <circle v-if="dauVisible[metric.key] && dauSeries.length === 1" :cx="dauX(0)" :cy="dauY(dauSeries[0]![metric.key])" r="3" :class="['dau-dot', `dau-${metric.key}`]" />
                    </template>
                    <g v-for="point in dauDateLabels" :key="point.date" class="dau-axis"><text :x="dauX(point.index)" y="239" :text-anchor="point.index === 0 ? 'start' : point.index === dauSeries.length - 1 ? 'end' : 'middle'">{{ point.date.slice(5).replace('-', '/') }}</text></g>
                    <g v-if="dauActivePoint && dauHover !== null">
                      <line :x1="dauX(dauHover)" :x2="dauX(dauHover)" y1="18" y2="212" class="dau-reference" />
                      <template v-for="metric in dauMetrics" :key="metric.key"><circle v-if="dauVisible[metric.key]" :cx="dauX(dauHover)" :cy="dauY(dauActivePoint[metric.key])" r="4.5" :class="['dau-dot', `dau-${metric.key}`]" /></template>
                    </g>
                  </svg>
                  <div v-if="dauActivePoint" class="dau-tooltip" :style="dauTooltipStyle" role="status">
                    <strong>{{ dauActivePoint.date }}</strong>
                    <span v-for="metric in dauMetrics" :key="metric.key" :class="`dau-${metric.key}`"><i />{{ metric.label }}<b>{{ dauActivePoint[metric.key] }}</b></span>
                  </div>
                  <div v-if="!dauSeries.length || dauEmpty" class="dau-chart-empty">{{ dauSeries.length ? '本周期暂无活跃记录，静待下一次访问' : '本周期暂无日活数据' }}</div>
                  <div v-else-if="!dauMetrics.some(metric => dauVisible[metric.key])" class="dau-chart-empty">点击上方图例，显示日活曲线</div>
                </div>
                <p class="dau-footnote">总日活按用户去重；同一用户可同时使用桌面端与 Web 端，两端人数不直接相加。</p>
              </template>
              <div v-else class="dau-state">暂无日活统计数据</div>
            </section>
          </div>

          <!-- 2. 用户与套餐 -->
          <div v-else-if="tab === 'users'" class="adm-panel">
            <header class="adm-panel-head">
              <div>
                <h2>用户与套餐管理</h2>
                <p>调整套餐、配额、优质中继权益与积分；配额按基础 + 额外 = 生效上限展示。</p>
              </div>
              <span class="adm-quota-pill">共 {{ users.length }} 位用户</span>
            </header>

            <div v-if="users.length" class="adm-grouped-list">
              <div v-for="u in users" :key="u.id" class="adm-grouped-row user-row">
                <div class="adm-row-identity">
                  <PlanAvatar :name="u.name || u.username" :plan="u.plan || 'free'" :size="32" />
                  <div class="adm-row-meta">
                    <div class="adm-row-title">
                      <strong>{{ u.username }}</strong>
                      <span v-if="u.disabled" class="adm-tag danger">已禁用</span>
                    </div>
                    <small>{{ u.email || '未绑定邮箱' }}</small>
                    <small>服务器配额：{{ quotaLabel(u, 'Servers') }}</small>
                    <small>在线设备配额：{{ quotaLabel(u, 'Devices') }}</small>
                    <small>可用积分：{{ u.pointsBalance ?? 0 }} · {{ premiumLabel(u.premiumRelayExpiresAt) }}</small>
                  </div>
                </div>
                <div class="adm-user-controls">
                  <select v-model="u.plan" aria-label="套餐">
                    <option value="free">Free</option>
                    <option value="pro">Pro</option>
                    <option value="team">Team</option>
                    <option value="enterprise">Enterprise</option>
                  </select>
                  <input
                    :value="u._expiresInput !== undefined ? u._expiresInput : (u.expiresAt ? String(u.expiresAt).slice(0, 10) : '')"
                    placeholder="到期日 YYYY-MM-DD"
                    @input="u._expiresInput = ($event.target as HTMLInputElement).value"
                  >
                  <label class="adm-check">
                    <input v-model="u.disabled" type="checkbox">
                    <span>禁用</span>
                  </label>
                  <button type="button" class="adm-btn-primary sm" :disabled="busy" @click="saveUserRow(u)">保存</button>
                </div>
                <details class="adm-user-editor">
                  <summary>调整配额、优质中继与积分</summary>
                  <form class="adm-form-grid adm-details-body" @submit.prevent="saveUserRow(u)">
                    <label>
                      <span>额外服务器数</span>
                      <input v-model.number="u.bonusServers" type="number" min="0" step="1" placeholder="0">
                      <span class="adm-quick-chips"><button v-for="delta in [1, 5, -1]" :key="delta" type="button" class="adm-chip-btn" @click="adjustBonus(u, 'bonusServers', delta)">{{ delta > 0 ? '+' : '' }}{{ delta }}</button></span>
                    </label>
                    <label>
                      <span>额外在线设备数</span>
                      <input v-model.number="u.bonusDevices" type="number" min="0" step="1" placeholder="0">
                      <span class="adm-quick-chips"><button v-for="delta in [1, 5, -1]" :key="delta" type="button" class="adm-chip-btn" @click="adjustBonus(u, 'bonusDevices', delta)">{{ delta > 0 ? '+' : '' }}{{ delta }}</button></span>
                    </label>
                    <label class="span-2">
                      <span>优质中继到期时间（本地时间）</span>
                      <input type="datetime-local" :value="u._premiumExpiresInput !== undefined ? u._premiumExpiresInput : localDateTime(u.premiumRelayExpiresAt)" @input="u._premiumExpiresInput = ($event.target as HTMLInputElement).value; u._addPremiumRelayDays = 0">
                      <span class="adm-quick-chips"><button v-for="days in [7, 30, 0]" :key="days" type="button" class="adm-chip-btn" @click="setPremiumDays(u, days)">{{ days ? `+${days}天` : '清空' }}</button></span>
                      <small v-if="u._addPremiumRelayDays" class="adm-hint">保存后从当前有效到期时间或现在延长 {{ u._addPremiumRelayDays }} 天。</small>
                    </label>
                    <label><span>积分增减（正数增加，负数扣除）</span><input v-model.number="u._pointsDelta" type="number" step="1" placeholder="0"></label>
                    <label><span>积分调整备注</span><input v-model="u._pointsNote" placeholder="例如：活动奖励、人工纠正"></label>
                    <div class="adm-form-foot span-2"><small class="adm-hint">所有调整在保存后生效。</small><button type="submit" class="adm-btn-primary" :disabled="busy">保存账号与权益</button></div>
                  </form>
                </details>
              </div>
            </div>
            <div v-else class="adm-empty">{{ busy ? '正在加载用户列表…' : '暂无用户记录' }}</div>
          </div>

          <!-- 3. 兑换码管理 -->
          <div v-else-if="tab === 'redeem'" class="adm-panel">
            <header class="adm-panel-head">
              <div>
                <h2>兑换码管理</h2>
                <p>批量生成套餐激活码，支持一键复制或作废未核销的兑换码。</p>
              </div>
              <span class="adm-quota-pill">共 {{ redeemCodes.length }} 条</span>
            </header>

            <div class="adm-card">
              <form class="adm-inline-form" @submit.prevent="createRedeemCodes">
                <select v-model="redeemForm.plan">
                  <option value="pro">Pro 专业版</option>
                  <option value="team">Team 团队版</option>
                  <option value="enterprise">Enterprise 企业版</option>
                </select>
                <input v-model.number="redeemForm.durationDays" type="number" min="1" max="3650" placeholder="天数" style="width: 86px">
                <input v-model.number="redeemForm.count" type="number" min="1" max="100" placeholder="数量" style="width: 78px">
                <input v-model="redeemForm.note" type="text" placeholder="备注（如：首月活动）" style="flex: 1; min-width: 140px">
                <button type="submit" class="adm-btn-primary">批量生成</button>
              </form>
            </div>

            <div v-if="redeemCodes.length" class="adm-grouped-list">
              <div v-for="rc in redeemCodes" :key="rc.code" class="adm-grouped-row">
                <div class="adm-row-meta">
                  <div class="adm-row-title">
                    <code class="adm-code">{{ rc.code }}</code>
                    <span class="adm-tag" :class="rc.revoked ? 'danger' : rc.usedBy ? 'muted' : 'ok'">
                      {{ rc.revoked ? '已作废' : rc.usedBy ? `已核销 (${rc.usedByName || rc.usedBy})` : '可用' }}
                    </span>
                  </div>
                  <small>{{ rc.plan.toUpperCase() }} · {{ rc.durationDays }} 天<template v-if="rc.note"> · {{ rc.note }}</template></small>
                </div>
                <div class="adm-row-actions">
                  <button type="button" class="adm-btn-ghost sm" @click="copyText(rc.code, '兑换码')">复制</button>
                  <button v-if="!rc.revoked && !rc.usedBy" type="button" class="adm-btn-danger sm" @click="revokeRedeem(rc.code)">作废</button>
                </div>
              </div>
            </div>
            <div v-else class="adm-empty">{{ busy ? '正在加载兑换码…' : '暂无兑换码记录' }}</div>
          </div>

          <!-- 4. 离线 License -->
          <div v-else-if="tab === 'licenses'" class="adm-panel">
            <header class="adm-panel-head">
              <div>
                <h2>企业离线 License</h2>
                <p>面向内网或断网企业客户签发 Ed25519 签名授权令牌，并可随时吊销。</p>
              </div>
              <span class="adm-quota-pill">共 {{ licenses.length }} 份</span>
            </header>

            <div class="adm-card">
              <form class="adm-inline-form" @submit.prevent="issueLicense">
                <input v-model="licenseForm.subject" type="text" placeholder="授权主体（公司/团队名）" style="flex: 1; min-width: 160px" required>
                <select v-model="licenseForm.plan">
                  <option value="pro">Pro</option>
                  <option value="team">Team</option>
                  <option value="enterprise">Enterprise</option>
                </select>
                <input v-model.number="licenseForm.durationDays" type="number" min="1" max="3650" placeholder="天数" style="width: 86px">
                <input v-model.number="licenseForm.maxDevices" type="number" min="0" placeholder="设备数" style="width: 86px">
                <label class="adm-check"><input v-model="licenseForm.offline" type="checkbox"><span>离线</span></label>
                <button type="submit" class="adm-btn-primary">签发 License</button>
              </form>
            </div>

            <div v-if="issuedToken" class="adm-token-card">
              <div class="adm-token-head">
                <strong>最新签发签名令牌（请妥善交付客户）</strong>
                <button type="button" class="adm-btn-ghost sm" @click="copyText(issuedToken, 'License 令牌')">一键复制</button>
              </div>
              <code>{{ issuedToken }}</code>
            </div>

            <div v-if="licenses.length" class="adm-grouped-list">
              <div v-for="lic in licenses" :key="lic.id" class="adm-grouped-row">
                <div class="adm-row-meta">
                  <div class="adm-row-title">
                    <strong>{{ lic.subject }}</strong>
                    <code class="adm-code sm">{{ lic.id }}</code>
                    <span class="adm-tag" :class="lic.revoked ? 'danger' : 'ok'">{{ lic.revoked ? '已吊销' : '有效' }}</span>
                  </div>
                  <small>
                    {{ String(lic.plan || '').toUpperCase() }} · {{ lic.maxDevices <= 0 ? '不限' : lic.maxDevices }} 台{{ lic.offline ? ' · 离线授权' : '' }} · 到期 {{ String(lic.expiresAt || '').slice(0, 10) }}
                  </small>
                </div>
                <div class="adm-row-actions">
                  <button v-if="!lic.revoked" type="button" class="adm-btn-danger sm" @click="revokeLicense(lic.id)">吊销</button>
                </div>
              </div>
            </div>
            <div v-else class="adm-empty">{{ busy ? '正在加载 License 记录…' : '暂无已签发的 License' }}</div>
          </div>

          <!-- 5. 发布与下载 -->
          <div v-else-if="tab === 'distribution'" class="adm-panel">
            <header class="adm-panel-head">
              <div>
                <h2>发布与下载分发</h2>
                <p>配置桌面安装包与独立插件的 GitHub 仓库及国内镜像加速线路。</p>
              </div>
              <button type="button" class="adm-btn-ghost" :disabled="busy" @click="refreshDistribution">
                <Icon name="refresh" :size="14" />
                <span>{{ busy ? '同步中…' : '立即刷新目录' }}</span>
              </button>
            </header>

            <div class="adm-card">
              <form class="adm-form-grid" @submit.prevent="saveDistribution">
                <label class="adm-check span-2">
                  <input v-model="distributionForm.enabled" type="checkbox">
                  <span>启用 GitHub 统一分发</span>
                </label>
                <label class="span-2">
                  <span>发布仓库</span>
                  <input v-model="distributionForm.repository" placeholder="owner/repository" required>
                </label>
                <label class="span-2">
                  <span>加速线路（每行一个 HTTPS 前缀，依次尝试，最后自动回退 GitHub）</span>
                  <textarea v-model="distributionForm.mirrors" rows="4" placeholder="https://gh-proxy.com/" />
                </label>
                <div class="adm-form-foot span-2">
                  <small class="adm-hint">
                    最近同步：{{ distributionStatus?.updatedAt && !distributionStatus.updatedAt.startsWith('0001') ? new Date(distributionStatus.updatedAt).toLocaleString('zh-CN') : '尚未同步' }} · {{ distributionStatus?.entries || 0 }} 个发布文件
                  </small>
                  <button type="submit" class="adm-btn-primary" :disabled="busy">保存发布源</button>
                </div>
              </form>
              <p v-if="distributionStatus?.lastError" class="adm-alert adm-alert-error" style="margin-top: 12px">{{ distributionStatus.lastError }}</p>
            </div>
          </div>

          <!-- 公告管理 -->
          <div v-else-if="tab === 'announcements'" class="adm-panel">
            <header class="adm-panel-head">
              <div>
                <h2>公告管理</h2>
                <p>发布后可在官网首页弹窗提示用户（点击已读不再重复弹出），并在顶部小铃铛内分页浏览全部历史公告。</p>
              </div>
              <button type="button" class="adm-btn-ghost" :disabled="busy" @click="loadTab('announcements')">
                <Icon name="refresh" :size="14" />
                <span>刷新</span>
              </button>
            </header>

            <div class="adm-card">
              <form class="adm-form-grid" @submit.prevent="saveAnnouncement">
                <label class="span-2"><span>公告标题</span><input v-model="announcementForm.title" maxlength="120" placeholder="例如：云舵 v0.2.65 更新：支持多租户组织与第三方登录" required></label>
                <label><span>公告分类</span>
                  <select v-model="announcementForm.category">
                    <option value="info">通知</option>
                    <option value="update">更新</option>
                    <option value="activity">活动</option>
                    <option value="maintenance">维护</option>
                    <option value="important">重要</option>
                  </select>
                </label>
                <div class="adm-row-actions">
                  <label class="adm-check"><input v-model="announcementForm.pinned" type="checkbox"><span>置顶</span></label>
                  <label class="adm-check"><input v-model="announcementForm.popup" type="checkbox"><span>首页弹窗</span></label>
                  <label class="adm-check"><input v-model="announcementForm.published" type="checkbox"><span>立即发布</span></label>
                </div>
                <label class="span-2"><span>公告正文</span><textarea v-model="announcementForm.content" rows="5" maxlength="8000" placeholder="输入公告正文内容（支持换行）" required></textarea></label>
                <div class="adm-form-foot span-2">
                  <span class="adm-hint">首页仅自动弹出最新一条勾选了「首页弹窗」且用户尚未点已读的公告。</span>
                  <div class="adm-row-actions">
                    <button v-if="editingAnnouncementId" type="button" class="adm-btn-ghost" @click="resetAnnouncementForm">取消编辑</button>
                    <button type="submit" class="adm-btn-primary" :disabled="busy">{{ editingAnnouncementId ? '保存修改' : '发布公告' }}</button>
                  </div>
                </div>
              </form>
            </div>

            <div v-if="announcements.length" class="adm-grouped-list">
              <div v-for="item in announcements" :key="item.id" class="adm-grouped-row">
                <div class="adm-row-meta">
                  <div class="adm-row-title">
                    <strong>{{ item.title }}</strong>
                    <span class="adm-tag" :class="item.category === 'important' ? 'warn' : 'ok'">{{ announcementCategoryLabel(item.category) }}</span>
                    <span v-if="item.pinned" class="adm-tag ok">置顶</span>
                    <span v-if="item.popup" class="adm-tag warn">首页弹窗</span>
                    <span class="adm-tag" :class="item.published ? 'ok' : 'muted'">{{ item.published ? '已发布' : '草稿' }}</span>
                  </div>
                  <small>{{ item.content.slice(0, 140) }}{{ item.content.length > 140 ? '…' : '' }}</small>
                  <small>发布人：{{ item.createdBy || '管理员' }} · {{ new Date(item.createdAt).toLocaleString() }}</small>
                </div>
                <div class="adm-row-actions">
                  <button type="button" class="adm-btn-ghost sm" :disabled="busy" @click="toggleAnnouncementFlag(item, 'pinned')">{{ item.pinned ? '取消置顶' : '置顶' }}</button>
                  <button type="button" class="adm-btn-ghost sm" :disabled="busy" @click="toggleAnnouncementFlag(item, 'popup')">{{ item.popup ? '关弹窗' : '开弹窗' }}</button>
                  <button type="button" class="adm-btn-ghost sm" :disabled="busy" @click="toggleAnnouncementFlag(item, 'published')">{{ item.published ? '下线' : '发布' }}</button>
                  <button type="button" class="adm-btn-ghost sm" :disabled="busy" @click="editAnnouncement(item)">编辑</button>
                  <button type="button" class="adm-btn-danger sm" :disabled="busy" @click="deleteAnnouncement(item)">删除</button>
                </div>
              </div>
            </div>
            <div v-else class="adm-empty">暂无公告，填写上方表单即可发布第一条公告。</div>
          </div>

          <!-- 6. 官方中继池 -->
          <div v-else-if="tab === 'relays'" class="adm-panel">
            <header class="adm-panel-head">
              <div>
                <h2>官方中继池</h2>
                <p>端到端 TLS 密文透传（锁定官方域名 SNI，不解密不落盘），客户端自动测速优选低延迟节点。</p>
              </div>
              <div class="adm-row-actions">
                <button type="button" class="adm-btn-primary" :disabled="busy || pingingRelays || !relayNodes.length" @click="pingRelays()">
                  <Icon name="activity" :size="14" />
                  <span>{{ pingingRelays ? '测速中…' : '批量测速' }}</span>
                </button>
                <button type="button" class="adm-btn-ghost" :disabled="busy" @click="loadTab('relays')">
                  <Icon name="refresh" :size="14" />
                  <span>刷新状态</span>
                </button>
              </div>
            </header>

            <div class="adm-card">
              <form class="adm-form-grid" @submit.prevent="createRelayNode">
                <label><span>地区与线路名称</span><input v-model="relayForm.name" placeholder="例如：香港 · CMI / 上海 · 电信" required></label>
                <label><span>监听端口（避开 80/443）</span><input v-model.number="relayForm.port" type="number" min="1024" max="65535" required></label>
                <label><span>公网 IP / 地址（留空自动识别）</span><input v-model="relayForm.host" placeholder="留空则由节点首次心跳自动上报"></label>
                <label><span>月流量上限 GB（0 不限，90% 自动排空）</span><input v-model.number="relayForm.monthlyQuotaGb" type="number" min="0" max="1000000"></label>
                <label><span>每月流量重置日（1-28）</span><input v-model.number="relayForm.resetDay" type="number" min="1" max="28" required></label>
                <label><span>节点备注（仅管理员可见）</span><input v-model="relayForm.note" placeholder="例如：1C1G · 200GB/月"></label>
                <label class="adm-check span-2"><input v-model="relayForm.isPremium" type="checkbox"><span>标记为优质中继</span></label>
                <div class="adm-form-foot span-2">
                  <div class="adm-quick-chips">
                    <button type="button" class="adm-chip-btn" @click="relayForm.monthlyQuotaGb = 0">不限流量</button>
                    <button type="button" class="adm-chip-btn" @click="relayForm.monthlyQuotaGb = 100">100 GB</button>
                    <button type="button" class="adm-chip-btn" @click="relayForm.monthlyQuotaGb = 200">200 GB</button>
                    <button type="button" class="adm-chip-btn" @click="relayForm.monthlyQuotaGb = 500">500 GB</button>
                    <button type="button" class="adm-chip-btn" @click="relayForm.monthlyQuotaGb = 1024">1 TB</button>
                  </div>
                  <button type="submit" class="adm-btn-primary" :disabled="busy">生成一键安装命令</button>
                </div>
              </form>
            </div>

            <div v-if="relayInstallCommand" class="adm-token-card">
              <div class="adm-token-head">
                <strong>一键安装命令（仅展示一次，含节点认证令牌，请在目标 Linux 服务器以 root 执行）</strong>
                <button type="button" class="adm-btn-ghost sm" @click="copyText(relayInstallCommand, '中继一键安装命令')">复制命令</button>
              </div>
              <code>{{ relayInstallCommand }}</code>
            </div>

            <div v-if="relayNodes.length" class="adm-grouped-list">
              <div v-for="node in relayNodes" :key="node.id" class="adm-grouped-row">
                <div class="adm-row-meta">
                  <div class="adm-row-title">
                    <strong>{{ node.name }}</strong>
                    <span v-if="node.isPremium" class="adm-tag warn">优质 · {{ node.premiumMultiplier ?? pointsConfig.premiumMultiplier }} 倍积分</span>
                    <span class="adm-tag" :class="node.status === 'online' ? 'ok' : node.status === 'draining' ? 'warn' : 'muted'">
                      {{ relayStatusLabel(node.status) }}
                    </span>
                    <span class="adm-tag" :class="relayLatencyTone(node.id)" :title="relayLatencies[node.id]?.checkedAt || '点击测速获取延迟'">
                      {{ relayLatencyText(node.id) }}
                    </span>
                  </div>
                  <small>
                    {{ node.host ? `${node.host}:${node.port}` : `待上报:${node.port}` }} · 连接 {{ node.activeConns || 0 }}
                    · 本月 {{ formatRelayBytes(node.usedBytes) }} / {{ node.monthlyQuotaGb > 0 ? `${node.monthlyQuotaGb} GB` : '不限' }}
                    （每月 {{ node.resetDay || 1 }} 日重置）
                    <template v-if="node.note"> · {{ node.note }}</template>
                  </small>
                  <small>{{ node.ownerUserId ? `用户贡献：${node.ownerName || node.ownerUserId}` : '官方节点' }} · 累计在线 {{ formatOnlineTime(node.totalOnlineSeconds ?? node.onlineSeconds) }} · 累计产出 {{ node.totalPointsEarned ?? node.pointsEarned ?? 0 }} 积分</small>
                </div>
                <div class="adm-row-actions">
                  <button type="button" class="adm-btn-ghost sm" :disabled="busy || pingingRelays" @click="pingRelays([node.id])">测速</button>
                  <button type="button" class="adm-btn-ghost sm" :disabled="busy" @click="togglePremiumRelay(node)">{{ node.isPremium ? '取消优质' : '设为优质' }}</button>
                  <button type="button" class="adm-btn-ghost sm" :disabled="busy" @click="toggleRelayNode(node)">{{ node.enabled ? '停用' : '启用' }}</button>
                  <button type="button" class="adm-btn-ghost sm" :disabled="busy" @click="rotateRelayToken(node)">重置命令</button>
                  <button type="button" class="adm-btn-danger sm" :disabled="busy" @click="deleteRelayNode(node)">删除</button>
                </div>
              </div>
            </div>
            <div v-else class="adm-empty">暂未登记中继节点，新增节点并在服务器执行一键安装命令后即自动上线。</div>
            <details class="adm-card" open>
              <summary>中继积分规则与兑换商品</summary>
              <form v-if="pointsLoaded" class="adm-form-grid adm-details-body" @submit.prevent="savePointsConfig">
                <label class="adm-check span-2"><input v-model="pointsConfig.enabled" type="checkbox"><span>开启中继在线积分结算</span></label>
                <label><span>结算周期</span><span class="adm-interval"><input v-model.number="intervalValue" type="number" :min="intervalUnit === 'hours' ? 1 / 3600 : 1" :step="intervalUnit === 'hours' ? 'any' : 1" required><select v-model="intervalUnit" aria-label="结算周期单位"><option value="hours">小时</option><option value="seconds">秒</option></select></span><small class="adm-hint">实际 {{ pointsConfig.intervalSeconds }} 秒</small></label>
                <label><span>每周期基础积分</span><input v-model.number="pointsConfig.pointsPerInterval" type="number" min="1" max="1000000" step="1" required></label>
                <label><span>优质节点倍率</span><input v-model.number="pointsConfig.premiumMultiplier" type="number" min="1" max="100" step="1" required></label>
                <label><span>单节点每日积分上限</span><input v-model.number="pointsConfig.dailyCapPerNode" type="number" min="1" max="1000000000" step="1" required></label>
                <label><span>每用户最大可添加中继数</span><input v-model.number="pointsConfig.maxRelaysPerUser" type="number" min="1" max="100" step="1" required></label>
                <div class="span-2 adm-product-list">
                  <strong>兑换商品</strong>
                  <div v-for="(product, index) in pointsConfig.products" :key="product.id || index" class="adm-product adm-form-grid">
                    <label><span>商品名称</span><input v-model="product.name" required></label>
                    <label><span>奖励类型</span><select v-model="product.type"><option value="bonus_servers">服务器名额（bonus_servers）</option><option value="bonus_devices">在线设备名额（bonus_devices）</option><option value="premium_relay_days">优质中继天数（premium_relay_days）</option></select></label>
                    <label><span>奖励数量</span><input v-model.number="product.quantity" type="number" min="1" step="1" required></label>
                    <label><span>所需积分</span><input v-model.number="product.pointsCost" type="number" min="1" step="1" required></label>
                    <label class="adm-check"><input v-model="product.enabled" type="checkbox"><span>启用商品</span></label>
                  </div>
                  <div v-if="!pointsConfig.products.length" class="adm-hint">暂无兑换商品</div>
                </div>
                <div class="adm-form-foot span-2"><small class="adm-hint">规则和商品统一保存后生效。</small><button type="submit" class="adm-btn-primary" :disabled="busy">保存积分规则与商品</button></div>
              </form>
              <p v-else class="adm-hint">{{ busy ? '正在加载积分规则…' : '积分规则加载失败，请刷新状态重试。' }}</p>
            </details>
          </div>

          <!-- 第三方登录：回调地址随站点公网根地址实时预览。 -->
          <div v-else-if="tab === 'oauth'" class="adm-panel">
            <header class="adm-panel-head"><div><h2>第三方登录</h2><p>配置登录平台，将下方参数逐项复制到对应平台的应用设置。</p></div><button type="button" class="adm-btn-ghost" :disabled="busy" @click="loadTab('oauth')">重新加载</button></header>
            <form v-if="oauthLoaded" class="adm-panel" @submit.prevent="saveOAuth">
              <div class="adm-card adm-form-grid">
                <label class="span-2"><span>站点公网根地址（publicBaseUrl）</span><input v-model="oauthForm.publicBaseUrl" type="url" :placeholder="oauthBase"><small class="adm-hint">用于拼接下方所有第三方平台的回调地址，生产环境请填 https:// 域名（末尾无需斜杠）</small></label>
                <small class="adm-hint span-2">实时预览基准：{{ oauthBase }}{{ !oauthForm.publicBaseUrl.trim() ? '（当前 location.origin）' : '' }}</small>
              </div>
              <article v-for="provider in oauthProviders" :key="provider.id" class="adm-card adm-oauth-card">
                <div class="adm-pricing-head"><strong>{{ provider.name }}</strong><span class="adm-tag" :class="oauthStatus(provider.id) === '已启用' ? 'ok' : 'muted'">{{ oauthStatus(provider.id) }}</span></div>
                <div class="adm-form-grid">
                  <label class="adm-check span-2"><input v-model="oauthForm[provider.id].enabled" type="checkbox"><span>启用 {{ provider.name }} 登录</span></label>
                  <label><span>Client ID</span><input v-model="oauthForm[provider.id].clientId" autocomplete="off"></label>
                  <label><span>Client Secret</span><input v-model="oauthForm[provider.id].clientSecret" type="password" autocomplete="new-password" :placeholder="oauthForm[provider.id].hasSecret ? '已保存密钥，留空保持不变' : '尚未保存密钥，启用前请填写'"><small class="adm-hint">{{ oauthForm[provider.id].hasSecret ? '已有密钥，留空保持不变。' : '首次启用必须填写 Client Secret。' }}</small></label>
                  <label class="span-2"><span>Scope</span><input v-model="oauthForm[provider.id].scope" :placeholder="provider.scope"><small class="adm-hint">默认值：{{ provider.scope }}</small></label>
                </div>
                <section class="adm-oauth-guide" :aria-label="`${provider.name} 对接参数与回调地址`">
                  <strong>对接参数与回调地址（一键复制）</strong>
                  <p class="adm-hint" :class="{ 'adm-oauth-warning': provider.id === 'nodeloc' }">{{ provider.explanation }}</p>
                  <div v-for="parameter in oauthParameters(provider.id)" :key="parameter.label" class="adm-copy-row">
                    <div><small>{{ parameter.label }}</small><code>{{ parameter.value }}</code></div>
                    <button type="button" class="adm-btn-ghost sm" :aria-label="`复制 ${provider.name} ${parameter.label}`" @click="copyText(parameter.value, parameter.label)">{{ copied[parameter.value] ? '已复制' : '复制' }}</button>
                  </div>
                  <a v-if="provider.applicationUrl" :href="provider.applicationUrl" target="_blank" rel="noopener noreferrer">打开 {{ provider.name }} 应用申请入口 ↗</a>
                  <p v-if="typeof oauthGuides?.[provider.id] === 'string'" class="adm-hint">{{ oauthGuides[provider.id] }}</p>
                </section>
                <details v-if="provider.id === 'nodeloc'" class="adm-oauth-advanced">
                  <summary>高级端点覆盖（仅自建 Discourse/OIDC 兼容站点需要修改）</summary>
                  <div class="adm-form-grid adm-details-body">
                    <label class="span-2"><span>签发方（Issuer）</span><input v-model="oauthForm.nodeloc.issuer" type="url" placeholder="https://www.nodeloc.com"><small class="adm-hint">自建站点需同步配置签发方；留空使用 NodeLoc 默认值。</small></label>
                    <label v-for="endpoint in nodeLocEndpoints" :key="endpoint.key"><span>{{ endpoint.label }}</span><input v-model="oauthForm.nodeloc[endpoint.key]" type="url" :placeholder="endpoint.value"><small class="adm-hint">留空使用内置端点</small></label>
                  </div>
                </details>
              </article>
              <div class="adm-form-foot"><small class="adm-hint">密钥输入框留空时保留已有密钥。</small><button type="submit" class="adm-btn-primary" :disabled="busy">保存第三方登录配置</button></div>
            </form>
            <p v-else class="adm-empty">{{ busy ? '正在加载第三方登录配置…' : '配置加载失败，请重新加载后再保存。' }}</p>
          </div>

          <!-- 7. 人机验证 -->
          <div v-else-if="tab === 'captcha'" class="adm-panel">
            <header class="adm-panel-head">
              <div>
                <h2>人机验证策略</h2>
                <p>配置官网登录/注册的防刷验证方式；桌面客户端在 Turnstile 模式下自动兼容内置图形验证码。</p>
              </div>
              <span class="adm-quota-pill">
                生效中：{{ captchaEffective === 'turnstile' ? 'Turnstile' : captchaEffective === 'off' ? '已关闭' : '内置图形' }}
              </span>
            </header>

            <div class="adm-card">
              <form class="adm-form-grid" @submit.prevent="saveCaptcha">
                <label class="span-2">
                  <span>登录 / 注册人机验证方式</span>
                  <select v-model="captchaForm.provider">
                    <option value="builtin">内置 SVG 图形验证码（开箱即用，国内稳定）</option>
                    <option value="turnstile">Cloudflare Turnstile（公网防刷，无感/一键通过）</option>
                    <option value="off">关闭人机验证（仅内网受控环境建议）</option>
                  </select>
                </label>
                <template v-if="captchaForm.provider === 'turnstile'">
                  <label>
                    <span>Cloudflare Turnstile Site Key（站点公钥）</span>
                    <input v-model="captchaForm.turnstileSiteKey" placeholder="例如 0x4AAAAAAA..." required>
                  </label>
                  <label>
                    <span>Cloudflare Turnstile Secret Key {{ captchaForm.hasSecret ? '（已加密保存，留空不修改）' : '' }}</span>
                    <input v-model="captchaForm.turnstileSecret" type="password" placeholder="输入 Secret Key 或留空保持不变" :required="!captchaForm.hasSecret">
                  </label>
                </template>
                <div class="adm-form-foot span-2">
                  <small class="adm-hint">保存后立即对官网与登录页生效，无需重启服务。</small>
                  <button type="submit" class="adm-btn-primary" :disabled="busy">保存人机验证配置</button>
                </div>
              </form>
            </div>
          </div>

          <!-- 8. SMTP 发信 -->
          <div v-else-if="tab === 'smtp'" class="adm-panel">
            <header class="adm-panel-head">
              <div>
                <h2>SMTP 邮件发信</h2>
                <p>用于云端注册邮箱验证码与密码找回邮件，发信授权码加密存储不回传。</p>
              </div>
              <span class="adm-quota-pill">{{ smtpForm.hasSecret ? '已保存凭据' : '待配置' }}</span>
            </header>

            <div class="adm-card">
              <form class="adm-form-grid" @submit.prevent="saveSMTP">
                <label><span>SMTP 主机</span><input v-model="smtpForm.host" placeholder="例如 smtp.qq.com / smtp.exmail.qq.com" required></label>
                <label><span>端口（465 TLS / 587 STARTTLS）</span><input v-model.number="smtpForm.port" type="number" min="1" max="65535" required></label>
                <label><span>SMTP 用户名</span><input v-model="smtpForm.username" placeholder="通常与发件人邮箱一致"></label>
                <label><span>SMTP 密码 / 授权码 {{ smtpForm.hasSecret ? '（已加密保存，留空不修改）' : '' }}</span><input v-model="smtpForm.password" type="password" placeholder="输入新密码或留空保持不变"></label>
                <label><span>发件人邮箱</span><input v-model="smtpForm.from" type="email" placeholder="noreply@example.com" required></label>
                <label><span>发件人名称</span><input v-model="smtpForm.fromName" placeholder="云舵 OpsDeck"></label>
                <div class="adm-form-foot span-2">
                  <label class="adm-check"><input v-model="smtpForm.useTLS" type="checkbox"><span>启用隐式 TLS（端口 465 自动启用）</span></label>
                  <button type="submit" class="adm-btn-primary">加密保存 SMTP</button>
                </div>
              </form>
            </div>

            <div class="adm-card">
              <form class="adm-inline-form" @submit.prevent="testSMTP">
                <input v-model="testEmailTo" type="email" placeholder="输入测试收件邮箱，验证发信连通性" style="flex: 1" required>
                <button type="submit" class="adm-btn-ghost">发送测试邮件</button>
              </form>
            </div>
          </div>

          <!-- 9. 套餐定价管理 -->
          <div v-else-if="tab === 'pricing'" class="adm-panel">
            <header class="adm-panel-head">
              <div>
                <h2>套餐定价与权益配置</h2>
                <p>统一配置官网定价页价格、周期费用、服务器/设备上限及展示文案，保存后立即生效。</p>
              </div>
              <button type="button" class="adm-btn-primary" :disabled="busy" @click="savePricing">保存全部定价</button>
            </header>

            <div class="adm-pricing-stack">
              <div v-for="plan in pricingPlans" :key="plan.code" class="adm-card adm-pricing-card">
                <div class="adm-pricing-head">
                  <div class="adm-pricing-title">
                    <span class="adm-plan-code">{{ plan.code.toUpperCase() }}</span>
                    <strong>{{ plan.name }}</strong>
                  </div>
                  <div class="adm-pricing-toggles">
                    <label class="adm-check">
                      <input v-model="plan.highlighted" type="checkbox">
                      <span>官网推荐高亮</span>
                    </label>
                    <label v-if="plan.code !== 'free'" class="adm-check">
                      <input v-model="plan.purchasable" type="checkbox">
                      <span>开放易支付购买</span>
                    </label>
                    <label class="adm-check">
                      <input v-model="plan.contactSales" type="checkbox">
                      <span>联系商务/离线授权</span>
                    </label>
                  </div>
                </div>

                <div class="adm-form-grid">
                  <label><span>展示名称</span><input v-model="plan.name" placeholder="例如 专业版 Pro"></label>
                  <label><span>角标文案（选填）</span><input v-model="plan.badge" placeholder="例如 最受欢迎 / 团队首选"></label>
                  <label class="span-2"><span>定位副标题</span><input v-model="plan.subtitle" placeholder="一句话说明适用人群"></label>
                  <label v-if="plan.code !== 'free'"><span>月付价格（元）</span><input v-model.number="plan.monthlyYuan" type="number" step="0.01" min="0"></label>
                  <label v-if="plan.code !== 'free'"><span>年付价格（元）</span><input v-model.number="plan.yearlyYuan" type="number" step="0.01" min="0"></label>
                  <label><span>服务器上限（0 为不限）</span><input v-model.number="plan.maxServers" type="number" min="0"></label>
                  <label><span>可创建组织数（0 为不限）</span><input v-model.number="plan.maxCreateOrgs" type="number" min="0" step="1"></label>
                  <label><span>可加入组织数（0 为不限）</span><input v-model.number="plan.maxJoinOrgs" type="number" min="0" step="1"></label>
                  <label><span>单组织成员上限（0 为不限）</span><input v-model.number="plan.maxOrgMembers" type="number" min="0" step="1"></label>
                  <label><span>设备上限（0 为不限）</span><input v-model.number="plan.maxDevices" type="number" min="0"></label>
                  <label class="span-2">
                    <span>官网定价页特性清单（每行一条）</span>
                    <textarea v-model="plan.featuresText" rows="3" placeholder="每行填写一条核心特性"></textarea>
                  </label>
                </div>
              </div>
            </div>
          </div>

          <!-- 10. 易支付与订单 -->
          <div v-else-if="tab === 'epay'" class="adm-panel">
            <header class="adm-panel-head">
              <div>
                <h2>易支付配置与在线订单</h2>
                <p>对接彩虹易支付标准协议（MD5 验签），用户付款回调后自动升级或顺延套餐有效期。</p>
              </div>
              <span class="adm-quota-pill">{{ epayConfigured ? '已启用收款' : '未启用' }}</span>
            </header>

            <div class="adm-card">
              <form class="adm-form-grid" @submit.prevent="saveEpay">
                <label class="span-2 adm-check">
                  <input v-model="epayForm.enabled" type="checkbox">
                  <span>启用在线易支付（开启后官网定价页与个人控制台显示在线购买入口）</span>
                </label>
                <label>
                  <span>易支付网关地址</span>
                  <input v-model="epayForm.gatewayUrl" placeholder="例如 https://pay.example.com">
                </label>
                <label>
                  <span>商户 ID（PID）</span>
                  <input v-model="epayForm.pid" placeholder="例如 10001">
                </label>
                <label>
                  <span>商户密钥（KEY）{{ epayForm.hasSecret ? '（已加密保存，留空不修改）' : '' }}</span>
                  <input v-model="epayForm.key" type="password" placeholder="输入商户密钥或留空保持不变">
                </label>
                <label>
                  <span>回调根域名（选填，留空自动识别）</span>
                  <input v-model="epayForm.notifyBase" placeholder="例如 https://opsdeck.example.com">
                </label>
                <div class="span-2 adm-pay-types">
                  <span class="adm-field-label">启用的支付渠道</span>
                  <div class="adm-pay-type-row">
                    <label class="adm-check">
                      <input type="checkbox" :checked="epayForm.enabledTypes.includes('alipay')" @change="toggleEpayType('alipay')">
                      <span>支付宝</span>
                    </label>
                    <label class="adm-check">
                      <input type="checkbox" :checked="epayForm.enabledTypes.includes('wxpay')" @change="toggleEpayType('wxpay')">
                      <span>微信支付</span>
                    </label>
                    <label class="adm-check">
                      <input type="checkbox" :checked="epayForm.enabledTypes.includes('qqpay')" @change="toggleEpayType('qqpay')">
                      <span>QQ 钱包</span>
                    </label>
                  </div>
                </div>
                <div class="adm-form-foot span-2">
                  <small class="adm-hint">异步回调：<code>/api/payment/epay/notify</code> · 同步返回：<code>/api/payment/epay/return</code></small>
                  <button type="submit" class="adm-btn-primary" :disabled="busy">加密保存易支付配置</button>
                </div>
              </form>
            </div>

            <div class="adm-card">
              <div class="adm-orders-head">
                <strong>在线支付订单流水</strong>
                <span class="adm-hint">已成交 {{ paymentSummary.paidCount }} 笔 · 累计实收 {{ formatCents(paymentSummary.totalPaidCents) }}</span>
              </div>
              <div v-if="!paymentOrders.length" class="adm-empty">暂无在线支付订单记录</div>
              <div v-else class="adm-order-list">
                <div v-for="ord in paymentOrders" :key="ord.orderNo" class="adm-order-row">
                  <div class="adm-order-main">
                    <strong>{{ ord.planName || ord.plan }} · {{ ord.billingCycle === 'yearly' ? '年付' : '月付' }}</strong>
                    <small>{{ ord.orderNo }} · {{ ord.username || ord.email || ord.userId }} · {{ payTypeLabel(ord.payType) }}</small>
                  </div>
                  <div class="adm-order-right">
                    <strong>{{ formatCents(ord.amountCents) }}</strong>
                    <span class="adm-order-status" :data-status="ord.status">{{ orderStatusLabel(ord.status) }}</span>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>
    </div>
  </Teleport>
</template>

<style scoped>
/* 日活统计沿用后台主题变量，图表随容器宽度重新排布坐标。 */
.dau-card { min-width: 0; --dau-total: var(--accent, #60a5fa); --dau-desktop: #2bb99a; --dau-web: #9b8afb; }
.dau-header, .dau-controls { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
.dau-header h3 { margin: 0; font-size: 15px; letter-spacing: -0.01em; }
.dau-header p { margin: 6px 0 0; font-size: 12px; color: var(--muted, #94a3b8); line-height: 1.6; }
.dau-timezone { font-size: 11px; color: var(--muted, #94a3b8); }
.dau-segments { display: flex; gap: 3px; padding: 3px; border-radius: 9px; background: var(--bg-soft, #0d1221); border: 1px solid var(--border, #ffffff18); }
.dau-segments button { border: 0; background: transparent; color: var(--muted, #94a3b8); font: inherit; font-size: 11px; padding: 6px 8px; border-radius: 6px; cursor: pointer; white-space: nowrap; }
.dau-segments button.active { color: var(--text, #f8fafc); background: var(--card-hover, #ffffff12); box-shadow: 0 1px 4px #0000000a; }
.dau-segments button:focus-visible, .dau-legend-item:focus-visible, .dau-svg:focus-visible { outline: 2px solid var(--dau-total); outline-offset: 3px; }
.dau-stats { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 10px; margin: 20px 0 16px; }
.dau-stat { min-width: 0; display: flex; flex-direction: column; gap: 6px; border: 1px solid var(--border, #ffffff14); border-radius: 11px; padding: 13px 12px; background: var(--card, #ffffff04); }
.dau-stat > span { font-size: 11px; color: var(--muted, #94a3b8); line-height: 1.5; }
.dau-stat > strong { font-size: 25px; line-height: 1.3; font-variant-numeric: tabular-nums; letter-spacing: -0.03em; }
.dau-stat:first-child > strong { color: var(--dau-total); }
.dau-stat small { color: var(--muted, #94a3b8); font-size: 10px; line-height: 1.5; overflow-wrap: anywhere; }
.dau-stat small.dau-up { color: var(--dau-desktop); }
.dau-stat small.dau-down { color: #f27979; }
.dau-legend { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; margin-bottom: 8px; }
.dau-legend-item { display: inline-flex; align-items: center; gap: 6px; padding: 5px 0; border: 0; background: transparent; font-size: 11px; cursor: pointer; transition: opacity 0.15s; }
.dau-legend-item.inactive { opacity: 0.4; text-decoration: line-through; }
.dau-legend-item i, .dau-tooltip i { width: 7px; height: 7px; flex: 0 0 7px; border-radius: 50%; background: currentColor; }
.dau-legend > small { margin-left: auto; color: var(--muted, #94a3b8); font-size: 10px; }
.dau-dau { color: var(--dau-total); }
.dau-desktop { color: var(--dau-desktop); }
.dau-web { color: var(--dau-web); }
.dau-chart { position: relative; min-width: 0; }
.dau-svg { display: block; width: 100%; height: auto; color: var(--dau-total); overflow: visible; touch-action: pan-y; border-radius: 8px; }
.dau-grid line { stroke: var(--border, #ffffff14); stroke-dasharray: 3 5; }
.dau-grid text, .dau-axis text { fill: var(--muted, #94a3b8); font-size: 10px; font-family: inherit; }
.dau-line { fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
.dau-line.dau-dau { stroke-width: 2.7; }
.dau-line.dau-web { stroke-dasharray: 5 4; }
.dau-dot { fill: currentColor; stroke: var(--bg-soft, #0d1221); stroke-width: 2; }
.dau-reference { stroke: var(--muted, #94a3b8); stroke-dasharray: 4 4; opacity: 0.6; }
.dau-tooltip { position: absolute; z-index: 2; top: 6px; width: 154px; max-width: calc(100% - 24px); box-sizing: border-box; padding: 12px; border-radius: 10px; background: var(--bg-soft, #0d1221); color: var(--text, #f8fafc); border: 1px solid var(--border-strong, #ffffff24); box-shadow: 0 8px 24px #00000020; pointer-events: none; font-size: 11px; }
.dau-tooltip > strong { display: block; margin-bottom: 9px; font-size: 12px; }
.dau-tooltip > span { display: flex; align-items: center; gap: 6px; margin-top: 7px; }
.dau-tooltip b { margin-left: auto; font-variant-numeric: tabular-nums; }
.dau-chart-empty { position: absolute; inset: 35% 12px auto 40px; text-align: center; color: var(--muted, #94a3b8); font-size: 12px; pointer-events: none; }
.dau-footnote { margin: 10px 0 0; font-size: 11px; line-height: 1.7; color: var(--muted, #94a3b8); }
.dau-state { min-height: 260px; display: flex; align-items: center; justify-content: center; flex-wrap: wrap; gap: 12px; font-size: 13px; color: var(--muted, #94a3b8); }
.dau-loader { width: 16px; height: 16px; border: 2px solid var(--border, #ffffff20); border-top-color: var(--dau-total); border-radius: 50%; animation: dau-spin 0.8s linear infinite; }
@keyframes dau-spin { to { transform: rotate(360deg); } }
:global([data-theme="light"]) .dau-card { --dau-desktop: #09866d; --dau-web: #7760d5; }
@media (max-width: 1100px) { .dau-stats { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
@media (max-width: 480px) {
  .dau-card { padding: 16px 12px; }
  .dau-controls { width: 100%; gap: 8px; }
  .dau-legend { gap: 10px; }
  .dau-stat { padding: 10px; }
}
@media (prefers-reduced-motion: reduce) { .dau-loader { animation: none; } }
.adm-user-editor { flex: 1 0 100%; min-width: 0; }
summary { cursor: pointer; font-size: 13px; color: var(--text, #e8ecf8); line-height: 1.6; }
.adm-details-body { margin-top: 16px; }
.adm-interval { display: flex; gap: 8px; }
.adm-form-grid .adm-interval input { min-width: 0; width: 0; flex: 1 1 0; }
.adm-form-grid .adm-interval select { width: 90px; flex: 0 0 90px; }
.adm-product-list, .adm-oauth-card { display: flex; flex-direction: column; gap: 16px; min-width: 0; }
.adm-product { padding: 14px; border: 1px solid var(--border, rgba(255, 255, 255, 0.1)); border-radius: 12px; }
.adm-oauth-guide { padding: 16px; border: 1px solid color-mix(in srgb, var(--accent, #3b82f6) 40%, transparent); border-radius: 12px; background: color-mix(in srgb, var(--accent, #3b82f6) 7%, transparent); }
.adm-oauth-guide > strong { font-size: 13px; }
.adm-oauth-guide a { display: inline-block; margin-top: 12px; color: var(--accent, #60a5fa); font-size: 12px; }
.adm-oauth-warning { font-weight: 700; color: var(--text, #e8ecf8); }
.adm-copy-row { display: flex; align-items: center; gap: 12px; padding: 10px 0; border-bottom: 1px solid var(--border, rgba(255, 255, 255, 0.1)); }
.adm-copy-row > div { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 5px; }
.adm-copy-row small { color: var(--muted, #94a3b8); font-size: 12px; }
.adm-copy-row code { font-size: 12px; overflow-wrap: anywhere; color: var(--text, #e8ecf8); user-select: text; }
.adm-form-grid input, .adm-form-grid select { min-width: 0; width: 100%; }
.adm-form-grid input[type="checkbox"] { width: auto; }
.adm-oauth-advanced { min-width: 0; }
.adm-backdrop {
  position: fixed;
  inset: 0;
  z-index: 2150;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 20px;
  background: rgba(8, 12, 22, 0.72);
  backdrop-filter: blur(10px);
}
.adm-backdrop.embedded {
  position: static;
  padding: 0;
  display: block;
  background: none;
  backdrop-filter: none;
}

.adm-shell {
  width: min(1060px, 100%);
  max-height: 90vh;
  overflow: auto;
  display: grid;
  grid-template-columns: 248px minmax(0, 1fr);
  gap: 32px;
  align-items: start;
  padding: 24px;
  border-radius: 22px;
  background: var(--bg-soft, #0d1221);
  border: 1px solid var(--border, rgba(255, 255, 255, 0.09));
  color: var(--text, #e8ecf8);
  position: relative;
}
.adm-shell.embedded {
  width: 100%;
  max-height: none;
  overflow: visible;
  padding: 0;
  border: 0;
  border-radius: 0;
  background: transparent;
}

/* 左侧悬浮导航卡片（与个人控制台同款） */
.adm-sidebar {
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
.adm-profile {
  display: flex;
  align-items: center;
  gap: 11px;
  padding: 10px;
  border-radius: 12px;
  background: var(--card, rgba(255, 255, 255, 0.04));
  border: 1px solid var(--border, rgba(255, 255, 255, 0.06));
}
.adm-profile-meta {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.adm-profile-top {
  display: flex;
  align-items: center;
  gap: 6px;
}
.adm-profile-meta strong {
  font-size: 13.5px;
  color: var(--text, #f4f7ff);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.adm-super-pill {
  padding: 1px 6px;
  border-radius: 999px;
  font-size: 10px;
  font-weight: 700;
  background: rgba(245, 158, 11, 0.18);
  color: #f59e0b;
  flex-shrink: 0;
}
.adm-profile-meta small {
  font-size: 11.5px;
  color: var(--muted, #8f9bb6);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.adm-nav {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.adm-nav-group {
  margin-top: 12px;
  padding: 6px 10px 4px;
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.05em;
  color: var(--muted, #8f9bb6);
  opacity: 0.8;
}
.adm-nav-group:first-child {
  margin-top: 0;
}
.adm-nav button,
.adm-sidebar-foot button {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: flex-start;
  gap: 9px;
  min-height: 38px;
  padding: 9px 10px;
  line-height: 20px;
  border: 0;
  border-radius: 10px;
  background: transparent;
  color: var(--muted, #a7b3cc);
  font-size: 13px;
  font-weight: 500;
  cursor: pointer;
  text-align: left;
  transition: background 0.16s ease, color 0.16s ease;
}
.adm-nav button > svg,
.adm-sidebar-foot button > svg {
  flex: 0 0 15px;
}
.adm-nav button > span,
.adm-sidebar-foot button > span {
  min-width: 0;
  flex: 1;
}
.adm-nav button:hover,
.adm-sidebar-foot button:hover {
  background: var(--card-hover, rgba(255, 255, 255, 0.06));
  color: var(--text, #f8fafc);
}
.adm-nav button.active {
  background: color-mix(in srgb, var(--accent, #3b82f6) 16%, transparent);
  color: var(--text, #ffffff);
  font-weight: 600;
}
.adm-count {
  margin-left: auto;
  flex-shrink: 0;
  font-variant-numeric: tabular-nums;
  line-height: 18px;
  font-style: normal;
  font-size: 11px;
  padding: 1px 7px;
  border-radius: 999px;
  background: var(--card-hover, rgba(255, 255, 255, 0.08));
  color: var(--muted, #cbd5e1);
}
.adm-divider {
  height: 1px;
  background: var(--border, rgba(255, 255, 255, 0.08));
  margin: 2px 4px;
}

/* 右侧主内容 */
.adm-main {
  min-width: 0;
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 16px;
}
.adm-close {
  position: absolute;
  top: 0;
  right: 0;
  width: 32px;
  height: 32px;
  border-radius: 999px;
  border: 1px solid var(--border, rgba(255, 255, 255, 0.12));
  background: var(--card, rgba(255, 255, 255, 0.05));
  color: var(--text, #cbd5e1);
  font-size: 18px;
  cursor: pointer;
}
.adm-panel {
  display: flex;
  flex-direction: column;
  gap: 16px;
}
.adm-panel-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  flex-wrap: wrap;
}
.adm-panel-head h2 {
  margin: 0;
  font-size: 22px;
  font-weight: 700;
  letter-spacing: -0.02em;
  color: var(--text, #f8fafc);
}
.adm-panel-head p {
  margin: 6px 0 0;
  font-size: 13.5px;
  color: var(--muted, #8f9bb6);
  line-height: 1.55;
}
.adm-quota-pill {
  display: inline-flex;
  align-items: center;
  padding: 6px 12px;
  border-radius: 999px;
  font-size: 12px;
  font-weight: 600;
  background: var(--card, rgba(255, 255, 255, 0.05));
  border: 1px solid var(--border, rgba(255, 255, 255, 0.1));
  color: var(--text, #cbd5e1);
  white-space: nowrap;
}

/* KPI 卡片（同个人控制台总览卡片语言） */
.adm-kpi-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 14px;
}
.adm-kpi-card {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 18px 20px;
  border-radius: 16px;
  background: var(--card, rgba(255, 255, 255, 0.035));
  border: 1px solid var(--border, rgba(255, 255, 255, 0.08));
  color: var(--text, #f8fafc);
  text-align: left;
  cursor: pointer;
  transition: transform 0.18s ease, border-color 0.18s ease, background 0.18s ease;
}
.adm-kpi-card.static { cursor: default; }
.adm-kpi-card:not(.static):hover {
  transform: translateY(-2px);
  background: var(--card-hover, rgba(255, 255, 255, 0.06));
  border-color: var(--border-strong, rgba(255, 255, 255, 0.18));
}
.adm-kpi-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 12.5px;
  color: var(--muted, #94a3b8);
}
.adm-kpi-card strong {
  font-size: 26px;
  font-weight: 700;
  letter-spacing: -0.02em;
}
.adm-kpi-card small {
  font-size: 12px;
  color: var(--accent, #60a5fa);
}

/* 分组卡片与列表（对齐个人控制台 grouped-list） */
.adm-card {
  padding: 18px 20px;
  border-radius: 16px;
  background: var(--card, rgba(255, 255, 255, 0.035));
  border: 1px solid var(--border, rgba(255, 255, 255, 0.08));
}
.adm-grouped-list {
  border-radius: 16px;
  background: var(--card, rgba(255, 255, 255, 0.03));
  border: 1px solid var(--border, rgba(255, 255, 255, 0.08));
  overflow: hidden;
}
.adm-grouped-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  padding: 14px 18px;
  border-bottom: 1px solid var(--border, rgba(255, 255, 255, 0.07));
  flex-wrap: wrap;
}
.adm-grouped-row:last-child { border-bottom: 0; }
.adm-row-identity {
  display: flex;
  align-items: center;
  gap: 12px;
  min-width: 180px;
}
.adm-row-meta {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
  flex: 1;
}
.adm-row-title {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  font-size: 13.5px;
  color: var(--text, #f8fafc);
}
.adm-row-meta small {
  font-size: 12px;
  color: var(--muted, #94a3b8);
  line-height: 1.45;
}
.adm-user-controls {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.adm-row-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.adm-code {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 12.5px;
  padding: 2px 7px;
  border-radius: 6px;
  background: var(--card-hover, rgba(255, 255, 255, 0.08));
  color: var(--text, #e2e8f0);
}
.adm-code.sm { font-size: 11.5px; }

.adm-tag {
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 600;
}
.adm-tag.ok { background: rgba(16, 185, 129, 0.16); color: #34d399; }
.adm-tag.warn { background: rgba(245, 158, 11, 0.16); color: #fbbf24; }
.adm-tag.danger { background: rgba(239, 68, 68, 0.16); color: #f87171; }
.adm-tag.muted { background: var(--card-hover, rgba(255, 255, 255, 0.08)); color: var(--muted, #94a3b8); }

/* 表单与控件 */
.adm-inline-form {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
  align-items: center;
}
.adm-form-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 14px;
}
.adm-form-grid label {
  display: flex;
  flex-direction: column;
  gap: 6px;
  font-size: 12.5px;
  color: var(--muted, #cbd5e1);
}
.adm-form-grid .span-2 { grid-column: 1 / -1; }
.adm-form-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  padding-top: 4px;
}
.adm-hint {
  font-size: 12px;
  color: var(--muted, #94a3b8);
}

.adm-inline-form input,
.adm-inline-form select,
.adm-user-controls input,
.adm-user-controls select,
.adm-form-grid input:not([type="checkbox"]),
.adm-form-grid select,
.adm-form-grid textarea {
  height: 36px;
  padding: 0 11px;
  border-radius: 10px;
  border: 1px solid var(--border-strong, rgba(255, 255, 255, 0.14));
  background: var(--card, rgba(255, 255, 255, 0.04));
  color: var(--text, #f8fafc);
  font-size: 13px;
  font-family: inherit;
  box-sizing: border-box;
}
.adm-form-grid textarea {
  height: auto;
  padding: 10px 12px;
  resize: vertical;
}
.adm-check {
  display: inline-flex !important;
  flex-direction: row !important;
  align-items: center;
  gap: 7px;
  font-size: 12.5px;
  color: var(--text, #cbd5e1);
  cursor: pointer;
}
.adm-quick-chips {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
}
.adm-chip-btn {
  height: 28px;
  padding: 0 10px;
  border-radius: 999px;
  border: 1px solid var(--border, rgba(255, 255, 255, 0.12));
  background: var(--card, rgba(255, 255, 255, 0.04));
  color: var(--muted, #cbd5e1);
  font-size: 11.5px;
  cursor: pointer;
}
.adm-chip-btn:hover {
  color: var(--text, #fff);
  border-color: var(--accent, #60a5fa);
}

/* 按钮 */
.adm-btn-primary,
.adm-btn-ghost,
.adm-btn-danger {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  height: 36px;
  padding: 0 16px;
  border-radius: 10px;
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
  white-space: nowrap;
  transition: opacity 0.16s ease, background 0.16s ease;
}
.adm-btn-primary.sm,
.adm-btn-ghost.sm,
.adm-btn-danger.sm {
  height: 30px;
  padding: 0 11px;
  font-size: 12px;
  border-radius: 8px;
}
.adm-btn-primary {
  border: 0;
  background: linear-gradient(135deg, #2563eb, #4f46e5);
  color: #fff;
}
.adm-btn-primary:hover { opacity: 0.92; }
.adm-btn-ghost {
  border: 1px solid var(--border-strong, rgba(255, 255, 255, 0.14));
  background: var(--card, rgba(255, 255, 255, 0.05));
  color: var(--text, #e2e8f0);
}
.adm-btn-ghost:hover { background: var(--card-hover, rgba(255, 255, 255, 0.1)); }
.adm-btn-danger {
  border: 1px solid rgba(239, 68, 68, 0.4);
  background: rgba(239, 68, 68, 0.12);
  color: #f87171;
}
.adm-btn-danger:hover { background: rgba(239, 68, 68, 0.22); }
.adm-btn-primary:disabled,
.adm-btn-ghost:disabled,
.adm-btn-danger:disabled { opacity: 0.5; cursor: not-allowed; }

/* 令牌/命令展示卡 */
.adm-token-card {
  padding: 14px 16px;
  border-radius: 14px;
  background: rgba(16, 185, 129, 0.1);
  border: 1px solid rgba(16, 185, 129, 0.3);
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.adm-token-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  font-size: 13px;
}
.adm-token-card code {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 12px;
  word-break: break-all;
  color: #34d399;
}

.adm-alert {
  margin: 0;
  padding: 10px 14px;
  border-radius: 12px;
  font-size: 13px;
}
.adm-alert-error {
  background: rgba(239, 68, 68, 0.12);
  border: 1px solid rgba(239, 68, 68, 0.32);
  color: #f87171;
}
.adm-alert-ok {
  background: rgba(16, 185, 129, 0.12);
  border: 1px solid rgba(16, 185, 129, 0.32);
  color: #34d399;
}
.adm-empty {
  padding: 40px 20px;
  text-align: center;
  border-radius: 16px;
  border: 1px dashed var(--border, rgba(255, 255, 255, 0.12));
  color: var(--muted, #8f9bb6);
  font-size: 13.5px;
}

.adm-pricing-stack {
  display: flex;
  flex-direction: column;
  gap: 16px;
}
.adm-pricing-card {
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.adm-pricing-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}
.adm-pricing-title {
  display: flex;
  align-items: center;
  gap: 10px;
}
.adm-plan-code {
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.04em;
  background: rgba(99, 102, 241, 0.18);
  color: #a5b4fc;
}
.adm-pricing-toggles,
.adm-pay-type-row {
  display: flex;
  align-items: center;
  gap: 16px;
  flex-wrap: wrap;
}
.adm-pay-types {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.adm-field-label {
  font-size: 12.5px;
  color: var(--muted, #8f9bb6);
}
.adm-orders-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 12px;
  flex-wrap: wrap;
}
.adm-order-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.adm-order-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 14px;
  border-radius: 12px;
  background: rgba(255, 255, 255, 0.03);
  border: 1px solid var(--border, rgba(255, 255, 255, 0.08));
}
.adm-order-main,
.adm-order-right {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.adm-order-right {
  align-items: flex-end;
}
.adm-order-main small {
  color: var(--muted, #8f9bb6);
  font-size: 12px;
}
.adm-order-status {
  font-size: 11.5px;
  padding: 2px 8px;
  border-radius: 999px;
  background: rgba(148, 163, 184, 0.15);
  color: #cbd5e1;
}
.adm-order-status[data-status="paid"] {
  background: rgba(16, 185, 129, 0.18);
  color: #34d399;
}
.adm-order-status[data-status="pending"] {
  background: rgba(245, 158, 11, 0.18);
  color: #fbbf24;
}

@media (max-width: 860px) {
  .adm-shell { grid-template-columns: 1fr; gap: 20px; }
  .adm-sidebar { position: static; }
  .adm-kpi-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
@media (max-width: 600px) {
  .adm-kpi-grid,
  .adm-form-grid { grid-template-columns: 1fr; }
}
</style>
