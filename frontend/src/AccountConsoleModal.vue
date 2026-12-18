<script setup lang="ts">
// 作者：Lethe；创建日期：2026-12-18。
// 个人控制台：左侧悬浮导航卡片 + 右侧分组列表形态，支持总览、服务器、设备远程登出、头像上传与订阅兑换。
import { computed, ref, watch } from 'vue'
import Icon from './Icon.vue'
import PlanAvatar from './PlanAvatar.vue'
import { formatRelativeTime, locale, messages } from './i18n'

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
const activeSection = ref<'overview' | 'servers' | 'devices' | 'subscription'>('devices')
const loading = ref(false)
const redeeming = ref(false)
const uploadingAvatar = ref(false)
const loggingOutId = ref('')
const error = ref('')
const feedback = ref('')
const redeemInput = ref('')
const avatarInputRef = ref<HTMLInputElement | null>(null)
const currentAvatar = ref('')

const sub = ref<SubscriptionData | null>(null)
const devices = ref<DeviceItem[]>([])
const maxDevices = ref(0)
const servers = ref<ServerItem[]>([])
const maxServers = ref(0)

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

const displayName = computed(() => props.user?.name || props.user?.username || 'OpsDeck')
const displayEmail = computed(() => props.user?.email || sub.value?.email || props.user?.username || '')
const effectiveAvatar = computed(() => currentAvatar.value || props.user?.avatar || '')
const effectivePlan = computed(() => sub.value?.plan || props.user?.plan || 'free')

const devicesQuotaText = computed(() => {
  const limit = maxDevices.value || sub.value?.maxDevices || 0
  if (limit <= 0) return t.value.devicesQuotaUnlimited.replace('{used}', String(devices.value.length))
  return t.value.devicesQuota.replace('{used}', String(devices.value.length)).replace('{max}', String(limit))
})

const serversQuotaText = computed(() => {
  const limit = maxServers.value || sub.value?.maxServers || 0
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
    const [subRes, devRes, srvRes] = await Promise.all([
      fetch('/api/account/subscription', { cache: 'no-store' }),
      fetch('/api/account/devices', { cache: 'no-store' }),
      fetch('/api/account/servers', { cache: 'no-store' }),
    ])
    const subData = await subRes.json().catch(() => ({}))
    if (!subRes.ok) throw new Error(subData.error || '读取订阅信息失败')
    sub.value = subData.subscription || null
    if (props.user?.avatar !== undefined) {
      currentAvatar.value = props.user.avatar || ''
    }

    if (devRes.ok) {
      const devData = await devRes.json().catch(() => ({}))
      devices.value = Array.isArray(devData.devices) ? devData.devices : []
      maxDevices.value = typeof devData.maxDevices === 'number' ? devData.maxDevices : (sub.value?.maxDevices || 0)
    }
    if (srvRes.ok) {
      const srvData = await srvRes.json().catch(() => ({}))
      servers.value = Array.isArray(srvData.servers) ? srvData.servers : []
      maxServers.value = typeof srvData.maxServers === 'number' ? srvData.maxServers : (sub.value?.maxServers || 0)
    }
  } catch (e) {
    error.value = (e as Error).message || '读取账号信息失败'
  } finally {
    loading.value = false
  }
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
    feedback.value = '头像已更新'
    emit('avatarUpdated', currentAvatar.value)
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
    feedback.value = '已恢复默认头像'
    emit('avatarUpdated', '')
  } catch (e) {
    error.value = (e as Error).message || '清除头像失败'
  } finally {
    uploadingAvatar.value = false
  }
}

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
      <section class="console-shell" :class="{ embedded }" :role="embedded ? undefined : 'dialog'" :aria-modal="embedded ? undefined : true" aria-label="个人控制台">
        <!-- 左侧悬浮导航卡片（参考图 2 形态） -->
        <aside class="console-sidebar">
          <div class="sidebar-profile">
            <button
              type="button"
              class="sidebar-avatar-btn"
              :title="uploadingAvatar ? '头像上传中…' : '点击更换头像（支持 PNG/JPG/WebP）'"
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
                  {{ uploadingAvatar ? '上传中…' : '更换头像' }}
                </button>
                <button v-if="effectiveAvatar" type="button" class="avatar-link-btn muted" :disabled="uploadingAvatar" @click="removeAvatar">
                  恢复默认
                </button>
              </div>
            </div>
          </div>

          <nav class="sidebar-nav" aria-label="个人控制台导航">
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
          <button v-if="!embedded" type="button" class="console-close" aria-label="关闭" @click="emit('close')">×</button>

          <div v-if="loading" class="console-loading">{{ t.loading }}</div>

          <template v-else>
            <!-- 设备页（重点参考图 2） -->
            <div v-if="activeSection === 'devices'" class="panel-block">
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
                <span class="quota-pill">{{ serversQuotaText }}</span>
              </header>

              <div v-if="servers.length" class="grouped-list">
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
                  <a href="/web" class="row-action-btn">
                    <Icon name="external" :size="13" />
                    <span>{{ t.serverManageBtn }}</span>
                  </a>
                </div>
              </div>
              <div v-else class="panel-empty">{{ t.serversEmpty }}</div>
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
            </div>
          </template>

          <p v-if="error" class="console-error" role="alert">{{ error }}</p>
          <p v-if="feedback" class="console-ok">{{ feedback }}</p>
        </div>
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
  gap: 10px;
  padding: 9px 12px;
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
</style>
