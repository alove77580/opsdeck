<script setup lang="ts">
// 作者：Lethe；创建日期：2026-12-18。
// 桌面端个人控制台：展示套餐与配额、活跃设备列表与远程登出、头像上传、兑换码激活（不暴露短期签名令牌）。
import { computed, ref, watch } from 'vue'
import Icon from './Icon.vue'
import PlanAvatar from './PlanAvatar.vue'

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
}>()

const emit = defineEmits<{
  close: []
  updated: [plan: string]
  avatarUpdated: [avatar: string]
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

const activeTab = ref<'overview' | 'devices' | 'redeem'>('devices')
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
const serversUsed = ref(0)
const maxServers = ref(0)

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

const displayName = computed(() => props.user?.name || props.user?.username || 'OpsDeck')
const displayEmail = computed(() => props.user?.email || sub.value?.email || props.user?.username || '')
const effectiveAvatar = computed(() => currentAvatar.value || props.user?.avatar || '')
const effectivePlan = computed(() => sub.value?.plan || props.user?.plan || 'free')

const effectiveMaxDevices = computed(() => maxDevices.value || sub.value?.maxDevices || 0)
const effectiveMaxServers = computed(() => maxServers.value || sub.value?.maxServers || 0)

const deviceQuotaFull = computed(() => effectiveMaxDevices.value > 0 && devices.value.length >= effectiveMaxDevices.value)
const serverQuotaFull = computed(() => effectiveMaxServers.value > 0 && serversUsed.value >= effectiveMaxServers.value)

function formatLimit(n?: number) {
  if (n == null || n <= 0) return '不限'
  return String(n)
}

function formatDate(v?: string) {
  if (!v) return '长期有效 / 免费基础权益'
  const d = new Date(v)
  return Number.isNaN(d.getTime()) ? v : d.toLocaleString('zh-CN')
}

function formatRelativeTime(iso?: string) {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  const diffSec = Math.max(0, Math.floor((Date.now() - d.getTime()) / 1000))
  if (diffSec < 60) return '刚刚活跃'
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)} 分钟前`
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)} 小时前`
  return `${Math.floor(diffSec / 86400)} 天前`
}

function deviceMetaLine(d: DeviceItem): string {
  const parts: string[] = []
  if (d.platform) parts.push(d.platform)
  if (d.arch) parts.push(d.arch)
  if (d.appVersion) parts.push(`OpsDeck ${d.appVersion}`)
  else if (d.clientType === 'web' && d.ip) parts.push(d.ip)
  const rel = formatRelativeTime(d.lastActive)
  if (rel) parts.push(rel)
  return parts.join(' · ')
}

const licenseStatus = ref<any>(null)
const latestLicenseToken = ref('')
const latestPublicKey = ref('')
const offlineTokenInput = ref('')
const offlinePubKeyInput = ref('')
const showOfflineImport = ref(false)
const licenseBusy = ref(false)

async function loadLicenseStatus() {
  try {
    const res = await fetch('/_desktop/license', { cache: 'no-store' }).catch(() => null)
    if (res?.ok) {
      licenseStatus.value = await res.json()
      return
    }
    const fallback = await fetch('/api/license/status', { cache: 'no-store' }).catch(() => null)
    if (fallback?.ok) licenseStatus.value = await fallback.json()
  } catch { /* 静默忽略 */ }
}

async function syncCloudLicenseNow() {
  if (!latestLicenseToken.value || !latestPublicKey.value || licenseBusy.value) return
  licenseBusy.value = true
  error.value = ''
  feedback.value = ''
  try {
    const res = await fetch('/_desktop/license/sync', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-AutoShip-Request': '1' },
      body: JSON.stringify({ token: latestLicenseToken.value, publicKey: latestPublicKey.value, source: 'cloud' }),
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(data.error || '同步本机授权失败')
    licenseStatus.value = data
    feedback.value = 'Ed25519 授权令牌已校验并同步至本机引擎'
  } catch (e) {
    error.value = (e as Error).message || '同步本机授权失败'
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
    const res = await fetch('/_desktop/license/sync', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-AutoShip-Request': '1' },
      body: JSON.stringify({
        token,
        publicKey: offlinePubKeyInput.value.trim() || latestPublicKey.value || undefined,
        source: 'offline',
      }),
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(data.error || '离线 License 验签失败')
    licenseStatus.value = data
    offlineTokenInput.value = ''
    showOfflineImport.value = false
    feedback.value = `离线授权导入成功，当前生效套餐：${planNames[data.plan] || data.plan}`
    if (data.plan) emit('updated', data.plan)
  } catch (e) {
    error.value = (e as Error).message || '离线授权导入失败'
  } finally {
    licenseBusy.value = false
  }
}

function formatUnixTime(sec?: number) {
  if (!sec) return '长期有效'
  return new Date(sec * 1000).toLocaleString('zh-CN')
}

function licenseStatusText(status?: string) {
  if (status === 'active') return 'Ed25519 验签通过'
  if (status === 'grace') return '离线宽限期中'
  if (status === 'expired') return '已过期（回落免费版）'
  if (status === 'invalid') return '签名无效'
  return '尚未同步本机令牌'
}

async function loadAll() {
  loading.value = true
  error.value = ''
  try {
    const reqInit: RequestInit = {
      cache: 'no-store',
      headers: { 'X-OpsDeck-Client': 'desktop' },
    }
    const [subRes, devRes, srvRes] = await Promise.all([
      fetch('/api/account/subscription', reqInit),
      fetch('/api/account/devices', reqInit),
      fetch('/api/account/servers', reqInit),
    ])
    const subData = await subRes.json().catch(() => ({}))
    if (!subRes.ok) throw new Error(subData.error || '读取订阅信息失败')
    sub.value = subData.subscription || null
    latestLicenseToken.value = subData.licenseToken || ''
    latestPublicKey.value = subData.publicKey || ''
    if (latestLicenseToken.value && latestPublicKey.value) {
      void fetch('/_desktop/license/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-AutoShip-Request': '1' },
        body: JSON.stringify({ token: latestLicenseToken.value, publicKey: latestPublicKey.value, source: 'cloud' }),
      }).then(r => r.ok ? r.json() : null).then(d => { if (d) licenseStatus.value = d }).catch(() => {})
    } else {
      await loadLicenseStatus()
    }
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
      serversUsed.value = typeof srvData.used === 'number' ? srvData.used : (Array.isArray(srvData.servers) ? srvData.servers.length : 0)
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
      headers: { 'X-AutoShip-Request': '1', 'X-OpsDeck-Client': 'desktop' },
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(data.error || '登出设备失败')
    if (data.loggedOutCurrent) {
      emit('close')
      emit('logout')
      return
    }
    devices.value = devices.value.filter(item => item.id !== device.id)
    feedback.value = `已登出设备「${device.deviceName}」`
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
      headers: { 'Content-Type': 'application/json', 'X-AutoShip-Request': '1', 'X-OpsDeck-Client': 'desktop' },
      body: JSON.stringify({ code })
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(data.error || '核销兑换码失败')
    redeemInput.value = ''
    feedback.value = `兑换成功！当前套餐已更新为 ${planNames[data.subscription?.plan] || data.subscription?.plan}`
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

async function compressAvatarFile(file: File): Promise<string> {
  if (!file.type.startsWith('image/')) throw new Error('请选择 PNG、JPG 或 WebP 格式的图片')
  if (file.size > 5 * 1024 * 1024) throw new Error('原始图片不能超过 5MB')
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
  if (!ctx) throw new Error('当前环境不支持头像压缩')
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
      headers: { 'Content-Type': 'application/json', 'X-AutoShip-Request': '1', 'X-OpsDeck-Client': 'desktop' },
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
      headers: { 'X-AutoShip-Request': '1', 'X-OpsDeck-Client': 'desktop' },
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
      <section class="console-dialog" :role="embedded ? undefined : 'dialog'" :aria-modal="embedded ? undefined : true" aria-label="个人控制台">
        <header class="console-head">
          <div class="console-profile-row">
            <button
              type="button"
              class="console-avatar-btn"
              :title="uploadingAvatar ? '头像上传中…' : '点击更换头像'"
              :disabled="uploadingAvatar"
              @click="triggerAvatarSelect"
            >
              <PlanAvatar :avatar="effectiveAvatar" :name="displayName" :plan="effectivePlan" :size="44" show-badge editable />
            </button>
            <input ref="avatarInputRef" type="file" accept="image/png,image/jpeg,image/webp" class="avatar-file-hidden" @change="onAvatarFileChange" />
            <div>
              <span class="console-eyebrow">云舵账号与订阅</span>
              <h3>{{ displayName }}</h3>
              <div class="console-profile-sub">
                <small>{{ displayEmail }}</small>
                <button type="button" class="avatar-link-btn" :disabled="uploadingAvatar" @click="triggerAvatarSelect">
                  {{ uploadingAvatar ? '上传中…' : '更换头像' }}
                </button>
                <button v-if="effectiveAvatar" type="button" class="avatar-link-btn muted" :disabled="uploadingAvatar" @click="removeAvatar">
                  恢复默认
                </button>
              </div>
            </div>
          </div>
          <button v-if="!embedded" type="button" class="console-close" aria-label="关闭" @click="emit('close')">×</button>
        </header>

        <nav class="console-tabs" aria-label="控制台分区">
          <button type="button" :class="{ active: activeTab === 'devices' }" @click="activeTab = 'devices'">
            <Icon name="monitor" :size="14" />
            <span>已登录设备</span>
            <em class="tab-badge" :class="{ warn: deviceQuotaFull }">{{ devices.length }}/{{ formatLimit(effectiveMaxDevices) }}</em>
          </button>
          <button type="button" :class="{ active: activeTab === 'overview' }" @click="activeTab = 'overview'">
            <Icon name="grid" :size="14" />
            <span>套餐与配额</span>
          </button>
          <button type="button" :class="{ active: activeTab === 'redeem' }" @click="activeTab = 'redeem'">
            <Icon name="sparkles" :size="14" />
            <span>兑换码升级</span>
          </button>
        </nav>

        <div v-if="loading" class="console-loading">正在加载账号信息…</div>
        <template v-else>
          <!-- 设备管理 -->
          <div v-if="activeTab === 'devices'" class="console-stack">
            <div class="quota-banner" :class="{ warn: deviceQuotaFull }">
              <div>
                <strong>已登录设备：{{ devices.length }} / {{ formatLimit(effectiveMaxDevices) }} 台</strong>
                <p v-if="deviceQuotaFull">设备数量已达当前套餐上限，新设备将无法继续登录。请先登出闲置设备或升级会员套餐。</p>
                <p v-else>管理当前账号已登录的桌面端与网页端会话，可随时远程登出不需要的设备。</p>
              </div>
              <button v-if="deviceQuotaFull" type="button" class="console-primary sm" @click="activeTab = 'redeem'">升级会员</button>
            </div>

            <div v-if="devices.length" class="device-list">
              <div v-for="device in devices" :key="device.id" class="device-row">
                <div class="device-left">
                  <span class="device-icon"><Icon :name="device.clientType === 'desktop' ? 'monitor' : 'globe'" :size="16" /></span>
                  <div class="device-info">
                    <div class="device-title">
                      <strong>{{ device.deviceName }}</strong>
                      <span class="device-tag">{{ device.clientType === 'desktop' ? '桌面端' : '网页端' }}</span>
                      <span v-if="device.current" class="device-tag accent">当前设备</span>
                    </div>
                    <small>{{ deviceMetaLine(device) }}</small>
                  </div>
                </div>
                <button
                  type="button"
                  class="device-logout-btn"
                  :disabled="loggingOutId === device.id"
                  @click="logoutDevice(device)"
                >
                  <Icon name="logout" :size="13" />
                  <span>{{ loggingOutId === device.id ? '登出中…' : '登出' }}</span>
                </button>
              </div>
            </div>
            <div v-else class="console-empty">暂无活跃设备会话</div>
          </div>

          <!-- 套餐与配额 -->
          <div v-else-if="activeTab === 'overview' && sub" class="console-stack">
            <div class="plan-hero">
              <div>
                <span class="plan-pill" :data-plan="sub.plan">{{ planNames[sub.plan] || sub.plan }}</span>
                <p class="plan-expire">有效期：{{ formatDate(sub.expiresAt) }}</p>
              </div>
              <div class="plan-quotas">
                <div :class="{ warn: serverQuotaFull }">
                  <small>服务器配额</small>
                  <strong>{{ serversUsed }} / {{ formatLimit(effectiveMaxServers) }}</strong>
                </div>
                <div :class="{ warn: deviceQuotaFull }">
                  <small>设备配额</small>
                  <strong>{{ devices.length }} / {{ formatLimit(effectiveMaxDevices) }}</strong>
                </div>
              </div>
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
          </div>

          <!-- 兑换码升级 -->
          <div v-else-if="activeTab === 'redeem'" class="console-stack">
            <div class="console-section">
              <h4>兑换码激活 / 续费升级</h4>
              <p class="redeem-hint">升级后立即提升设备与服务器上限，并解锁对应套餐专属头像光环与高级权益。</p>
              <form class="redeem-row" @submit.prevent="redeemCode">
                <input v-model="redeemInput" type="text" placeholder="输入 OPSD-XXXX-XXXX-XXXX 兑换码" :disabled="redeeming">
                <button type="submit" class="console-primary" :disabled="redeeming || !redeemInput.trim()">
                  {{ redeeming ? '核销中…' : '立即激活' }}
                </button>
              </form>
            </div>

            <div class="console-section">
              <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap">
                <div>
                  <h4 style="margin:0">本机 Ed25519 授权状态</h4>
                  <p class="redeem-hint" style="margin:4px 0 0">
                    {{ licenseStatusText(licenseStatus?.status) }}
                    <template v-if="licenseStatus?.expiresAt"> · 有效期至 {{ formatUnixTime(licenseStatus.expiresAt) }}</template>
                    <template v-if="licenseStatus?.inGrace && licenseStatus?.graceUntil">（离线宽限至 {{ formatUnixTime(licenseStatus.graceUntil) }}）</template>
                  </p>
                </div>
                <div style="display:flex;gap:8px;flex-wrap:wrap">
                  <button v-if="latestLicenseToken" type="button" class="device-logout-btn" :disabled="licenseBusy" @click="syncCloudLicenseNow">
                    同步云端授权
                  </button>
                  <button type="button" class="device-logout-btn" @click="showOfflineImport = !showOfflineImport">
                    {{ showOfflineImport ? '收起离线导入' : '导入离线 License' }}
                  </button>
                </div>
              </div>
              <form v-if="showOfflineImport" style="display:flex;flex-direction:column;gap:8px;margin-top:12px" @submit.prevent="importOfflineLicense">
                <textarea v-model="offlineTokenInput" rows="3" placeholder="粘贴管理员签发的 OPS1. 开头企业离线授权令牌" style="width:100%;padding:10px;border-radius:10px;background:rgba(0,0,0,0.25);border:1px solid rgba(255,255,255,0.12);color:inherit;font-family:monospace;font-size:12px" required></textarea>
                <textarea v-model="offlinePubKeyInput" rows="2" placeholder="可选：粘贴 Ed25519 公钥 PEM（留空自动复用当前云端公钥）" style="width:100%;padding:10px;border-radius:10px;background:rgba(0,0,0,0.25);border:1px solid rgba(255,255,255,0.12);color:inherit;font-family:monospace;font-size:12px"></textarea>
                <div style="display:flex;justify-content:flex-end">
                  <button type="submit" class="console-primary" :disabled="licenseBusy || !offlineTokenInput.trim()">
                    {{ licenseBusy ? '验签激活中…' : '验签并激活离线授权' }}
                  </button>
                </div>
              </form>
            </div>
          </div>
        </template>

        <p v-if="error" class="console-error" role="alert">{{ error }}</p>
        <p v-if="feedback" class="console-ok">{{ feedback }}</p>
      </section>
    </div>
  </Teleport>
</template>

<style scoped>
.console-backdrop.embedded { position: static; padding: 0; display: block; background: none; backdrop-filter: none; }
.console-backdrop.embedded .console-dialog { max-height: none; margin: 0 auto; box-shadow: none; }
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
.console-dialog {
  width: min(700px, 100%);
  max-height: 90vh;
  overflow: auto;
  padding: 24px 26px;
  border-radius: 20px;
  background: #0f1629;
  border: 1px solid rgba(255, 255, 255, 0.12);
  color: #e8ecf8;
  box-shadow: 0 28px 80px rgba(0, 0, 0, 0.55);
}
.console-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 16px;
}
.console-profile-row {
  display: flex;
  align-items: center;
  gap: 14px;
}
.console-avatar-btn {
  padding: 0;
  border: 0;
  background: transparent;
  cursor: pointer;
}
.avatar-file-hidden { display: none; }
.console-profile-sub {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 3px;
}
.console-profile-sub small {
  font-size: 12px;
  color: #8f9bb6;
}
.avatar-link-btn {
  padding: 0;
  border: 0;
  background: transparent;
  color: #93c5fd;
  font-size: 11.5px;
  cursor: pointer;
}
.avatar-link-btn:hover { text-decoration: underline; }
.avatar-link-btn.muted { color: #8f9bb6; }
.console-eyebrow {
  font-size: 11px;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: #93c5fd;
  font-weight: 700;
}
.console-head h3 {
  margin: 2px 0 0;
  font-size: 18px;
}
.console-close {
  width: 32px;
  height: 32px;
  border-radius: 999px;
  border: 1px solid rgba(255, 255, 255, 0.12);
  background: rgba(255, 255, 255, 0.05);
  color: #cbd5e1;
  font-size: 18px;
  cursor: pointer;
}
.console-tabs {
  display: flex;
  gap: 8px;
  margin-bottom: 16px;
  padding: 4px;
  border-radius: 12px;
  background: rgba(255, 255, 255, 0.04);
  border: 1px solid rgba(255, 255, 255, 0.07);
}
.console-tabs button {
  flex: 1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 8px 10px;
  border: 0;
  border-radius: 9px;
  background: transparent;
  color: #94a3b8;
  font-size: 12.5px;
  font-weight: 600;
  cursor: pointer;
}
.console-tabs button.active {
  background: rgba(59, 130, 246, 0.18);
  color: #f1f5f9;
}
.tab-badge {
  font-style: normal;
  padding: 1px 6px;
  border-radius: 999px;
  font-size: 11px;
  background: rgba(255, 255, 255, 0.1);
  color: #cbd5e1;
}
.tab-badge.warn {
  background: rgba(239, 68, 68, 0.2);
  color: #fca5a5;
}
.console-loading,
.console-empty {
  padding: 32px 0;
  text-align: center;
  color: #94a3b8;
  font-size: 13px;
}
.console-stack {
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.quota-banner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  padding: 14px 16px;
  border-radius: 14px;
  background: rgba(255, 255, 255, 0.04);
  border: 1px solid rgba(255, 255, 255, 0.09);
}
.quota-banner.warn {
  background: rgba(239, 68, 68, 0.1);
  border-color: rgba(248, 113, 113, 0.35);
}
.quota-banner strong { font-size: 13.5px; color: #f1f5f9; }
.quota-banner p { margin: 4px 0 0; font-size: 12px; color: #94a3b8; line-height: 1.5; }
.device-list {
  border-radius: 14px;
  border: 1px solid rgba(255, 255, 255, 0.09);
  background: rgba(255, 255, 255, 0.025);
  overflow: hidden;
}
.device-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 14px;
  border-bottom: 1px solid rgba(255, 255, 255, 0.07);
}
.device-row:last-child { border-bottom: 0; }
.device-left {
  display: flex;
  align-items: center;
  gap: 11px;
  min-width: 0;
}
.device-icon {
  width: 34px;
  height: 34px;
  border-radius: 10px;
  display: grid;
  place-items: center;
  background: rgba(59, 130, 246, 0.14);
  color: #93c5fd;
  flex-shrink: 0;
}
.device-info { min-width: 0; }
.device-title {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}
.device-title strong { font-size: 13.5px; color: #f1f5f9; }
.device-info small { display: block; margin-top: 2px; font-size: 11.5px; color: #94a3b8; }
.device-tag {
  padding: 1px 6px;
  border-radius: 6px;
  font-size: 10.5px;
  background: rgba(255, 255, 255, 0.08);
  color: #cbd5e1;
}
.device-tag.accent {
  background: rgba(16, 185, 129, 0.18);
  color: #6ee7b7;
}
.device-logout-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 6px 11px;
  border-radius: 9px;
  border: 1px solid rgba(248, 113, 113, 0.35);
  background: rgba(239, 68, 68, 0.1);
  color: #fca5a5;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  flex-shrink: 0;
}
.device-logout-btn:hover { background: rgba(239, 68, 68, 0.2); }
.device-logout-btn:disabled { opacity: 0.5; cursor: not-allowed; }
.plan-hero {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 16px;
  padding: 16px 18px;
  border-radius: 14px;
  background: linear-gradient(135deg, rgba(59, 130, 246, 0.16), rgba(99, 102, 241, 0.12));
  border: 1px solid rgba(147, 197, 253, 0.25);
}
.plan-pill {
  display: inline-block;
  padding: 5px 12px;
  border-radius: 999px;
  font-size: 12.5px;
  font-weight: 700;
  background: rgba(255, 255, 255, 0.1);
  color: #fff;
}
.plan-pill[data-plan="pro"] { background: linear-gradient(135deg, #2563eb, #4f46e5); }
.plan-pill[data-plan="team"] { background: linear-gradient(135deg, #06b6d4, #7c3aed); }
.plan-pill[data-plan="enterprise"] { background: linear-gradient(135deg, #d97706, #92400e); }
.plan-expire {
  margin: 8px 0 0;
  font-size: 12.5px;
  color: #cbd5e1;
}
.plan-quotas {
  display: flex;
  gap: 18px;
}
.plan-quotas > div { text-align: right; }
.plan-quotas > div.warn strong { color: #fca5a5; }
.plan-quotas small {
  display: block;
  font-size: 11px;
  color: #94a3b8;
}
.plan-quotas strong {
  font-size: 16px;
  color: #f8fafc;
}
.console-section {
  padding: 16px;
  border-radius: 14px;
  background: rgba(255, 255, 255, 0.03);
  border: 1px solid rgba(255, 255, 255, 0.08);
}
.console-section h4 {
  margin: 0 0 10px;
  font-size: 13px;
  color: #cbd5e1;
}
.redeem-hint {
  margin: 0 0 12px;
  font-size: 12px;
  color: #94a3b8;
}
.entitlement-grid {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.entitlement-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 5px 10px;
  border-radius: 999px;
  background: rgba(16, 185, 129, 0.12);
  border: 1px solid rgba(16, 185, 129, 0.28);
  color: #a7f3d0;
  font-size: 12px;
}
.redeem-row {
  display: flex;
  gap: 10px;
}
.redeem-row input {
  flex: 1;
  padding: 10px 12px;
  border-radius: 10px;
  border: 1px solid rgba(255, 255, 255, 0.14);
  background: rgba(255, 255, 255, 0.04);
  color: #f1f5f9;
  font-size: 13px;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
}
.console-primary {
  padding: 10px 18px;
  border-radius: 10px;
  border: 0;
  background: linear-gradient(135deg, #2563eb, #4f46e5);
  color: #fff;
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
  white-space: nowrap;
}
.console-primary.sm {
  padding: 7px 13px;
  font-size: 12px;
}
.console-primary:disabled { opacity: 0.5; cursor: not-allowed; }
.console-error {
  margin: 14px 0 0;
  padding: 10px 12px;
  border-radius: 10px;
  background: rgba(239, 68, 68, 0.14);
  border: 1px solid rgba(239, 68, 68, 0.3);
  color: #fca5a5;
  font-size: 12.5px;
}
.console-ok {
  margin: 14px 0 0;
  padding: 10px 12px;
  border-radius: 10px;
  background: rgba(16, 185, 129, 0.14);
  border: 1px solid rgba(16, 185, 129, 0.3);
  color: #6ee7b7;
  font-size: 12.5px;
}
</style>
