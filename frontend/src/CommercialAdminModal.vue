<script setup lang="ts">
// 作者：Lethe；创建日期：2026-12-18。
// 商业化管理后台弹窗（仅超级管理员可用）：概览、用户与套餐管理、兑换码、企业离线 License 与 SMTP 配置。
import { reactive, ref, watch } from 'vue'

const props = defineProps<{
  open: boolean
  embedded?: boolean
}>()

const emit = defineEmits<{
  close: []
}>()

type AdminTab = 'overview' | 'users' | 'redeem' | 'licenses' | 'smtp' | 'captcha' | 'distribution' | 'relays'
const tab = ref<AdminTab>('overview')
const busy = ref(false)
const error = ref('')
const feedback = ref('')

const overview = ref<any>(null)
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
const relayForm = reactive({ name: '', host: '', port: 18443, monthlyQuotaGb: 0, resetDay: 1, note: '' })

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
      overview.value = await request('/api/admin/commercial/overview')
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
    } else if (nextTab === 'relays') {
      const data = await request('/api/admin/commercial/relays')
      relayNodes.value = data.nodes || []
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
  error.value = ''
  feedback.value = ''
  try {
    await request(`/api/admin/commercial/users/${encodeURIComponent(u.id)}`, 'POST', {
      plan: u.plan,
      expiresAt: u._expiresInput !== undefined ? u._expiresInput : undefined,
      disabled: Boolean(u.disabled)
    })
    feedback.value = `已保存账号 ${u.username} 的套餐与状态`
    await loadTab('users')
  } catch (e) {
    error.value = (e as Error).message
  }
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
      note: relayForm.note.trim()
    })
    relayInstallCommand.value = data.installCommand || ''
    relayForm.name = ''
    relayForm.host = ''
    relayForm.note = ''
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
    <div v-if="open" class="comm-backdrop" :class="{ embedded }" @click.self="emit('close')">
      <section class="comm-dialog" :role="embedded ? undefined : 'dialog'" :aria-modal="embedded ? undefined : true" aria-label="商业化管理后台">
        <header class="comm-head">
          <div>
            <span class="comm-eyebrow">超级管理员专属</span>
            <h3>云舵商业化管理后台</h3>
          </div>
          <button v-if="!embedded" type="button" class="comm-close" aria-label="关闭" @click="emit('close')">×</button>
        </header>

        <nav class="comm-tabs">
          <button type="button" :class="{ active: tab === 'overview' }" @click="switchTab('overview')">概览</button>
          <button type="button" :class="{ active: tab === 'users' }" @click="switchTab('users')">用户与套餐</button>
          <button type="button" :class="{ active: tab === 'redeem' }" @click="switchTab('redeem')">兑换码</button>
          <button type="button" :class="{ active: tab === 'licenses' }" @click="switchTab('licenses')">离线 License</button>
          <button type="button" :class="{ active: tab === 'smtp' }" @click="switchTab('smtp')">SMTP 发信</button>
          <button type="button" :class="{ active: tab === 'captcha' }" @click="switchTab('captcha')">人机验证</button>
          <button type="button" :class="{ active: tab === 'distribution' }" @click="switchTab('distribution')">发布与下载</button>
          <button type="button" :class="{ active: tab === 'relays' }" @click="switchTab('relays')">官方中继池</button>
        </nav>

        <p v-if="error" class="comm-error" role="alert">{{ error }}</p>
        <p v-if="feedback" class="comm-ok">{{ feedback }}</p>

        <main class="comm-body">
          <!-- 概览 -->
          <div v-if="tab === 'overview' && overview" class="comm-kpi-grid">
            <article class="comm-kpi"><span>总用户数</span><strong>{{ overview.totalUsers }}</strong><small>启用 {{ overview.enabledUsers }} / 禁用 {{ overview.disabledUsers }}</small></article>
            <article class="comm-kpi"><span>付费订阅用户</span><strong>{{ overview.paidUsers }}</strong><small>Pro / Team / Enterprise</small></article>
            <article class="comm-kpi"><span>有效兑换码</span><strong>{{ overview.validCodes }}</strong><small>已核销 {{ overview.usedCodes }}</small></article>
            <article class="comm-kpi"><span>已签发 License</span><strong>{{ overview.issuedLicenses }}</strong><small>有效 {{ overview.activeLicenses }}</small></article>
            <article class="comm-kpi"><span>云端 SaaS 模式</span><strong>{{ overview.cloudMode ? '已开启' : '自托管模式' }}</strong><small>AUTOSHIP_CLOUD_MODE</small></article>
            <article class="comm-kpi"><span>SMTP 邮件发信</span><strong>{{ overview.smtpConfigured ? '已配置' : '未配置' }}</strong><small>注册与找回密码发信</small></article>
          </div>

          <!-- 用户与套餐 -->
          <div v-else-if="tab === 'users'" class="comm-table-wrap">
            <table class="comm-table">
              <thead>
                <tr>
                  <th>账号 / 邮箱</th>
                  <th>套餐</th>
                  <th>到期日 (YYYY-MM-DD)</th>
                  <th>禁用</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="u in users" :key="u.id">
                  <td>
                    <strong>{{ u.username }}</strong>
                    <div class="comm-sub">{{ u.email || '未绑定邮箱' }}</div>
                  </td>
                  <td>
                    <select v-model="u.plan">
                      <option value="free">free</option>
                      <option value="pro">pro</option>
                      <option value="team">team</option>
                      <option value="enterprise">enterprise</option>
                    </select>
                  </td>
                  <td>
                    <input
                      :value="u._expiresInput !== undefined ? u._expiresInput : (u.expiresAt ? String(u.expiresAt).slice(0, 10) : '')"
                      placeholder="留空不限"
                      @input="u._expiresInput = ($event.target as HTMLInputElement).value"
                    >
                  </td>
                  <td><input v-model="u.disabled" type="checkbox"></td>
                  <td><button type="button" class="comm-btn-sm" @click="saveUserRow(u)">保存</button></td>
                </tr>
              </tbody>
            </table>
          </div>

          <!-- 兑换码 -->
          <div v-else-if="tab === 'redeem'" class="comm-stack">
            <form class="comm-inline-form" @submit.prevent="createRedeemCodes">
              <select v-model="redeemForm.plan">
                <option value="pro">Pro 专业版</option>
                <option value="team">Team 团队版</option>
                <option value="enterprise">Enterprise 企业版</option>
              </select>
              <input v-model.number="redeemForm.durationDays" type="number" min="1" max="3650" placeholder="天数" style="width: 84px">
              <input v-model.number="redeemForm.count" type="number" min="1" max="100" placeholder="数量" style="width: 74px">
              <input v-model="redeemForm.note" type="text" placeholder="备注（如：首月活动）" style="flex: 1">
              <button type="submit" class="comm-btn-primary">批量生成</button>
            </form>
            <div class="comm-table-wrap">
              <table class="comm-table">
                <thead><tr><th>兑换码</th><th>套餐 / 天数</th><th>状态</th><th>备注</th><th>操作</th></tr></thead>
                <tbody>
                  <tr v-for="rc in redeemCodes" :key="rc.code">
                    <td><code>{{ rc.code }}</code></td>
                    <td>{{ rc.plan }} · {{ rc.durationDays }} 天</td>
                    <td>{{ rc.revoked ? '已作废' : rc.usedBy ? `已核销 (${rc.usedByName || rc.usedBy})` : '可用' }}</td>
                    <td>{{ rc.note || '—' }}</td>
                    <td class="comm-actions">
                      <button type="button" class="comm-btn-sm" @click="copyText(rc.code, '兑换码')">复制</button>
                      <button v-if="!rc.revoked && !rc.usedBy" type="button" class="comm-btn-danger" @click="revokeRedeem(rc.code)">作废</button>
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>

          <!-- 离线 License -->
          <div v-else-if="tab === 'licenses'" class="comm-stack">
            <form class="comm-inline-form" @submit.prevent="issueLicense">
              <input v-model="licenseForm.subject" type="text" placeholder="授权主体（公司/团队名）" style="flex: 1" required>
              <select v-model="licenseForm.plan">
                <option value="pro">Pro</option>
                <option value="team">Team</option>
                <option value="enterprise">Enterprise</option>
              </select>
              <input v-model.number="licenseForm.durationDays" type="number" min="1" max="3650" placeholder="天数" style="width: 84px">
              <input v-model.number="licenseForm.maxDevices" type="number" min="0" placeholder="设备数" style="width: 84px">
              <label class="comm-check"><input v-model="licenseForm.offline" type="checkbox"><span>离线</span></label>
              <button type="submit" class="comm-btn-primary">签发 License</button>
            </form>
            <div v-if="issuedToken" class="comm-token-card">
              <div class="comm-token-head">
                <strong>最新签发签名令牌（请妥善交付）</strong>
                <button type="button" class="comm-btn-sm" @click="copyText(issuedToken, 'License 令牌')">一键复制</button>
              </div>
              <code>{{ issuedToken }}</code>
            </div>
            <div class="comm-table-wrap">
              <table class="comm-table">
                <thead><tr><th>编号</th><th>主体</th><th>套餐 / 设备</th><th>到期</th><th>状态</th><th>操作</th></tr></thead>
                <tbody>
                  <tr v-for="lic in licenses" :key="lic.id">
                    <td><code>{{ lic.id }}</code></td>
                    <td>{{ lic.subject }}</td>
                    <td>{{ lic.plan }} · {{ lic.maxDevices <= 0 ? '不限' : lic.maxDevices }} 台 {{ lic.offline ? '· 离线' : '' }}</td>
                    <td>{{ String(lic.expiresAt || '').slice(0, 10) }}</td>
                    <td>{{ lic.revoked ? '已吊销' : '有效' }}</td>
                    <td><button v-if="!lic.revoked" type="button" class="comm-btn-danger" @click="revokeLicense(lic.id)">吊销</button></td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>

          <div v-else-if="tab === 'distribution'" class="comm-stack">
            <form class="comm-smtp-grid" @submit.prevent="saveDistribution">
              <label class="comm-check"><input v-model="distributionForm.enabled" type="checkbox"><span>启用 GitHub 统一分发</span></label>
              <label><span>发布仓库</span><input v-model="distributionForm.repository" placeholder="owner/repository" required></label>
              <label style="grid-column:1/-1"><span>加速线路（每行一个 HTTPS 前缀，依次尝试，最后自动回退 GitHub）</span><textarea v-model="distributionForm.mirrors" rows="4" placeholder="https://gh-proxy.com/" /></label>
              <div><button type="submit" class="comm-btn-primary" :disabled="busy">保存发布源</button></div>
            </form>
            <p class="comm-sub">最近成功同步：{{ distributionStatus?.updatedAt && !distributionStatus.updatedAt.startsWith('0001') ? new Date(distributionStatus.updatedAt).toLocaleString('zh-CN') : '尚未同步' }} · {{ distributionStatus?.entries || 0 }} 个发布文件</p>
            <p v-if="distributionStatus?.lastError" class="comm-error">{{ distributionStatus.lastError }}</p>
            <div><button type="button" class="comm-btn-sm" :disabled="busy" @click="refreshDistribution">{{ busy ? '同步中…' : '立即刷新版本与插件目录' }}</button></div>
            <p class="comm-sub">安装包与插件由客户端直接下载；同步失败时保留上次可用目录。</p>
          </div>
          <!-- 人机验证配置 -->
          <div v-else-if="tab === 'captcha'" class="comm-stack">
            <form class="comm-smtp-grid" @submit.prevent="saveCaptcha">
              <label style="grid-column:1/-1">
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
              <div style="grid-column:1/-1;display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap">
                <span class="comm-sub">当前生效模式：<strong>{{ captchaEffective === 'turnstile' ? 'Cloudflare Turnstile' : captchaEffective === 'off' ? '已关闭' : '内置图形验证码' }}</strong>（保存后立即对官网与登录页生效，无需重启服务）</span>
                <button type="submit" class="comm-btn-primary" :disabled="busy">保存人机验证配置</button>
              </div>
            </form>
          </div>

          <!-- SMTP 配置 -->
          <div v-else-if="tab === 'smtp'" class="comm-stack">
            <form class="comm-smtp-grid" @submit.prevent="saveSMTP">
              <label><span>SMTP 主机</span><input v-model="smtpForm.host" placeholder="例如 smtp.qq.com / smtp.exmail.qq.com" required></label>
              <label><span>端口（465 TLS / 587 STARTTLS）</span><input v-model.number="smtpForm.port" type="number" min="1" max="65535" required></label>
              <label><span>SMTP 用户名</span><input v-model="smtpForm.username" placeholder="通常与发件人邮箱一致"></label>
              <label><span>SMTP 密码 / 授权码 {{ smtpForm.hasSecret ? '（已加密保存，留空不修改）' : '' }}</span><input v-model="smtpForm.password" type="password" placeholder="输入新密码或留空保持不变"></label>
              <label><span>发件人邮箱</span><input v-model="smtpForm.from" type="email" placeholder="noreply@example.com" required></label>
              <label><span>发件人名称</span><input v-model="smtpForm.fromName" placeholder="云舵 OpsDeck"></label>
              <label class="comm-check"><input v-model="smtpForm.useTLS" type="checkbox"><span>启用隐式 TLS（端口 465 自动启用）</span></label>
              <div style="display:flex;justify-content:flex-end"><button type="submit" class="comm-btn-primary">加密保存 SMTP</button></div>
            </form>
            <form class="comm-inline-form" @submit.prevent="testSMTP">
              <input v-model="testEmailTo" type="email" placeholder="输入测试收件邮箱" style="flex: 1" required>
              <button type="submit" class="comm-btn-sm">发送测试邮件</button>
            </form>
          </div>

          <!-- 官方中继池 -->
          <div v-else-if="tab === 'relays'" class="comm-stack">
            <p class="comm-sub">
              官方多中继池仅做端到端 TLS 密文透传（严格锁定官方域名 SNI，不解密、不落盘）；官网可安心开启 EdgeOne 缓存发现接口（30 秒），客户端自动并发测速并直连延迟最低的在线中继。
            </p>
            <form class="comm-smtp-grid" @submit.prevent="createRelayNode">
              <label><span>地区与线路名称</span><input v-model="relayForm.name" placeholder="例如：香港 · CMI / 上海 · 电信 / 东京 · IIJ" required></label>
              <label><span>监听端口（避开 80/443）</span><input v-model.number="relayForm.port" type="number" min="1024" max="65535" required></label>
              <label><span>公网 IP / 地址（可选，留空心跳自动识别）</span><input v-model="relayForm.host" placeholder="留空则由节点首次心跳自动上报"></label>
              <label><span>每月流量上限 GB（0 为不限，达 90% 自动排空）</span><input v-model.number="relayForm.monthlyQuotaGb" type="number" min="0" max="1000000"></label>
              <label><span>每月流量重置日（1-28）</span><input v-model.number="relayForm.resetDay" type="number" min="1" max="28" required></label>
              <label><span>节点备注（仅管理员可见）</span><input v-model="relayForm.note" placeholder="例如：1C1G · 200GB/月 · 预计服役至 2027-06"></label>
              <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">
                <button type="button" class="comm-btn-sm" @click="relayForm.monthlyQuotaGb = 0">不限流量</button>
                <button type="button" class="comm-btn-sm" @click="relayForm.monthlyQuotaGb = 100">100 GB</button>
                <button type="button" class="comm-btn-sm" @click="relayForm.monthlyQuotaGb = 200">200 GB</button>
                <button type="button" class="comm-btn-sm" @click="relayForm.monthlyQuotaGb = 500">500 GB</button>
                <button type="button" class="comm-btn-sm" @click="relayForm.monthlyQuotaGb = 1024">1 TB</button>
              </div>
              <div style="display:flex;justify-content:flex-end;gap:8px">
                <button type="button" class="comm-btn-sm" :disabled="busy" @click="loadTab('relays')">刷新状态</button>
                <button type="submit" class="comm-btn-primary" :disabled="busy">生成一键安装命令</button>
              </div>
            </form>

            <div v-if="relayInstallCommand" class="comm-token-box">
              <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:6px">
                <strong>一键安装命令（仅展示一次，含节点认证令牌，请在目标 Linux 服务器以 root 执行）</strong>
                <button type="button" class="comm-btn-sm" @click="copyText(relayInstallCommand, '中继一键安装命令')">复制命令</button>
              </div>
              <code style="word-break:break-all;font-size:12px">{{ relayInstallCommand }}</code>
            </div>

            <div class="comm-table-wrap">
              <table class="comm-table">
                <thead>
                  <tr>
                    <th>节点名称 / 备注</th>
                    <th>接入地址</th>
                    <th>状态</th>
                    <th>本月流量</th>
                    <th>操作</th>
                  </tr>
                </thead>
                <tbody>
                  <tr v-for="node in relayNodes" :key="node.id">
                    <td>
                      <strong>{{ node.name }}</strong>
                      <div class="comm-sub">{{ node.id }}<span v-if="node.note"> · {{ node.note }}</span></div>
                    </td>
                    <td>
                      <div>{{ node.host ? `${node.host}:${node.port}` : `待上报:${node.port}` }}</div>
                      <div class="comm-sub">活跃连接 {{ node.activeConns || 0 }}<span v-if="node.version"> · v{{ node.version }}</span></div>
                    </td>
                    <td>{{ relayStatusLabel(node.status) }}</td>
                    <td>
                      <div>{{ formatRelayBytes(node.usedBytes) }} / {{ node.monthlyQuotaGb > 0 ? `${node.monthlyQuotaGb} GB` : '不限' }}</div>
                      <div class="comm-sub">每月 {{ node.resetDay || 1 }} 日重置</div>
                    </td>
                    <td style="display:flex;gap:6px;flex-wrap:wrap">
                      <button type="button" class="comm-btn-sm" :disabled="busy" @click="toggleRelayNode(node)">{{ node.enabled ? '停用' : '启用' }}</button>
                      <button type="button" class="comm-btn-sm" :disabled="busy" @click="rotateRelayToken(node)">重置命令</button>
                      <button type="button" class="comm-btn-sm" :disabled="busy" @click="deleteRelayNode(node)">删除</button>
                    </td>
                  </tr>
                  <tr v-if="!relayNodes.length">
                    <td colspan="5" class="comm-sub" style="text-align:center;padding:18px">暂未登记中继节点，新增节点并在服务器执行一键安装命令后即自动上线。</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>
        </main>
      </section>
    </div>
  </Teleport>
</template>

<style scoped>
.comm-backdrop.embedded { position: static; display: block; padding: 0; background: none; backdrop-filter: none; }
.comm-backdrop.embedded .comm-dialog { width: 100%; max-height: none; box-sizing: border-box; box-shadow: none; padding: 32px; }
.comm-smtp-grid textarea { padding: 12px; border: 1px solid #ffffff24; border-radius: 10px; background: #ffffff08; color: #e5e7eb; resize: vertical; font: inherit; }

.comm-backdrop {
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
.comm-dialog {
  width: min(920px, 100%);
  max-height: 90vh;
  border-radius: 20px;
  padding: 22px 24px;
  background: #111827;
  color: #f3f4f6;
  border: 1px solid rgba(255, 255, 255, 0.12);
  box-shadow: 0 28px 72px rgba(0, 0, 0, 0.56);
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.comm-head { display: flex; justify-content: space-between; align-items: flex-start; }
.comm-eyebrow { font-size: 11px; color: #f59e0b; font-weight: 600; letter-spacing: 0.08em; }
.comm-head h3 { margin: 4px 0 0; font-size: 20px; }
.comm-close {
  width: 30px; height: 30px; border-radius: 10px;
  border: 1px solid rgba(255, 255, 255, 0.12); background: rgba(255, 255, 255, 0.06);
  color: #e5e7eb; font-size: 18px; cursor: pointer;
}
.comm-tabs { display: flex; gap: 6px; flex-wrap: wrap; border-bottom: 1px solid rgba(255, 255, 255, 0.1); padding-bottom: 10px; }
.comm-tabs button {
  padding: 7px 14px; border-radius: 10px; border: 1px solid transparent;
  background: transparent; color: #9ca3af; font-size: 13px; font-weight: 600; cursor: pointer;
}
.comm-tabs button.active {
  background: rgba(59, 130, 246, 0.22); border-color: rgba(96, 165, 250, 0.4); color: #fff;
}
.comm-body { overflow: auto; min-height: 280px; }
.comm-kpi-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 12px; }
.comm-kpi {
  padding: 16px; border-radius: 14px;
  background: rgba(255, 255, 255, 0.04); border: 1px solid rgba(255, 255, 255, 0.08);
  display: flex; flex-direction: column; gap: 6px;
}
.comm-kpi span { font-size: 12px; color: #9ca3af; }
.comm-kpi strong { font-size: 22px; color: #fff; }
.comm-kpi small { font-size: 11.5px; color: #60a5fa; }
.comm-stack { display: flex; flex-direction: column; gap: 12px; }
.comm-inline-form { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
.comm-inline-form input, .comm-inline-form select, .comm-table input, .comm-table select, .comm-smtp-grid input {
  height: 34px; padding: 0 10px; border-radius: 8px;
  border: 1px solid rgba(255, 255, 255, 0.14); background: rgba(255, 255, 255, 0.05);
  color: #f8fafc; font-size: 12.5px;
}
.comm-smtp-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; }
.comm-smtp-grid label { display: flex; flex-direction: column; gap: 5px; font-size: 12px; color: #cbd5e1; }
.comm-check { display: inline-flex; flex-direction: row !important; align-items: center; gap: 6px; font-size: 12.5px; color: #cbd5e1; }
.comm-table-wrap { overflow: auto; border-radius: 12px; border: 1px solid rgba(255, 255, 255, 0.08); }
.comm-table { width: 100%; border-collapse: collapse; font-size: 12.5px; }
.comm-table th, .comm-table td { padding: 10px 12px; border-bottom: 1px solid rgba(255, 255, 255, 0.07); text-align: left; }
.comm-table th { background: rgba(255, 255, 255, 0.04); color: #94a3b8; font-weight: 600; }
.comm-sub { font-size: 11.5px; color: #94a3b8; }
.comm-actions { display: flex; gap: 6px; }
.comm-btn-primary {
  height: 34px; padding: 0 14px; border: 0; border-radius: 8px;
  background: linear-gradient(135deg, #2563eb, #3b82f6); color: #fff; font-weight: 600; font-size: 12.5px; cursor: pointer;
}
.comm-btn-sm {
  height: 30px; padding: 0 10px; border-radius: 8px;
  border: 1px solid rgba(96, 165, 250, 0.4); background: rgba(59, 130, 246, 0.16); color: #dbeafe; font-size: 12px; cursor: pointer;
}
.comm-btn-danger {
  height: 30px; padding: 0 10px; border-radius: 8px;
  border: 1px solid rgba(239, 68, 68, 0.45); background: rgba(239, 68, 68, 0.16); color: #fecaca; font-size: 12px; cursor: pointer;
}
.comm-token-card {
  padding: 12px; border-radius: 12px;
  background: rgba(16, 185, 129, 0.1); border: 1px solid rgba(16, 185, 129, 0.3);
  display: flex; flex-direction: column; gap: 8px;
}
.comm-token-head { display: flex; justify-content: space-between; align-items: center; }
.comm-token-card code { font-size: 11.5px; color: #a7f3d0; word-break: break-all; }
.comm-error { margin: 0; padding: 9px 11px; border-radius: 10px; background: rgba(239, 68, 68, 0.14); border: 1px solid rgba(239, 68, 68, 0.35); color: #fca5a5; font-size: 12.5px; }
.comm-ok { margin: 0; padding: 9px 11px; border-radius: 10px; background: rgba(16, 185, 129, 0.14); border: 1px solid rgba(16, 185, 129, 0.35); color: #6ee7b7; font-size: 12.5px; }
@media (max-width: 720px) {
  .comm-kpi-grid, .comm-smtp-grid { grid-template-columns: 1fr; }
}
</style>
