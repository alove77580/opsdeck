<script setup lang="ts">
// 作者：Lethe；创建日期：2026-12-18。
// 云端登录 / 邮箱验证码注册 / 找回密码弹窗。
import { computed, onUnmounted, reactive, ref, watch } from 'vue'
import Icon from './Icon.vue'

const props = defineProps<{
  open: boolean
  initialMode?: 'login' | 'register' | 'reset'
  registrationEnabled?: boolean
  smtpConfigured?: boolean
}>()

const emit = defineEmits<{
  close: []
  success: [payload: { mode: 'login' | 'register' | 'reset' }]
}>()

const mode = ref<'login' | 'register' | 'reset'>(props.initialMode || 'login')
const busy = ref(false)
const sendingCode = ref(false)
const cooldown = ref(0)
const error = ref('')
const feedback = ref('')
let timer: ReturnType<typeof setInterval> | undefined

const form = reactive({
  username: '',
  name: '',
  email: '',
  code: '',
  password: '',
  confirmPassword: '',
  remember: true
})

const title = computed(() =>
  mode.value === 'register' ? '免费注册云舵账号' : mode.value === 'reset' ? '通过邮箱重置密码' : '登录云舵工作台'
)

watch(() => props.open, (v) => {
  if (v) {
    mode.value = props.initialMode || 'login'
    error.value = ''
    feedback.value = ''
  }
})

watch(() => props.initialMode, (m) => {
  if (m && props.open) mode.value = m
})

function switchMode(next: 'login' | 'register' | 'reset') {
  mode.value = next
  error.value = ''
  feedback.value = ''
}

function startCooldown(seconds = 60) {
  clearInterval(timer)
  cooldown.value = seconds
  timer = setInterval(() => {
    cooldown.value -= 1
    if (cooldown.value <= 0) {
      cooldown.value = 0
      clearInterval(timer)
    }
  }, 1000)
}

async function sendCode() {
  if (sendingCode.value || cooldown.value > 0) return
  const email = form.email.trim()
  if (!email) {
    error.value = '请先输入邮箱地址'
    return
  }
  sendingCode.value = true
  error.value = ''
  feedback.value = ''
  try {
    const res = await fetch('/api/auth/email/send-code', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-AutoShip-Request': '1' },
      body: JSON.stringify({ email, purpose: mode.value === 'reset' ? 'reset' : 'register' })
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(data.error || '发送验证码失败')
    feedback.value = '验证码已发送至邮箱，10 分钟内有效'
    startCooldown(Number(data.cooldownSeconds) || 60)
  } catch (e) {
    error.value = (e as Error).message || '发送验证码失败'
  } finally {
    sendingCode.value = false
  }
}

async function submit() {
  if (busy.value) return
  error.value = ''
  feedback.value = ''

  if (mode.value === 'login') {
    if (!form.username.trim() || !form.password) {
      error.value = '请输入用户名/邮箱和密码'
      return
    }
    busy.value = true
    try {
      const res = await fetch('/api/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-AutoShip-Request': '1' },
        body: JSON.stringify({ username: form.username.trim(), password: form.password, remember: form.remember })
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error || '登录失败')
      emit('success', { mode: 'login' })
      emit('close')
    } catch (e) {
      error.value = (e as Error).message || '登录失败'
    } finally {
      busy.value = false
    }
    return
  }

  if (form.password.length < 12) {
    error.value = '密码长度至少需要 12 位'
    return
  }
  if (form.password !== form.confirmPassword) {
    error.value = '两次输入的密码不一致'
    return
  }
  if (!form.email.trim() || !form.code.trim()) {
    error.value = '请填写邮箱地址和 6 位验证码'
    return
  }

  busy.value = true
  try {
    if (mode.value === 'register') {
      if (!form.username.trim()) {
        error.value = '请输入用户名（3–40 位字母、数字、下划线或短横线）'
        busy.value = false
        return
      }
      const res = await fetch('/api/auth/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-AutoShip-Request': '1' },
        body: JSON.stringify({
          email: form.email.trim(),
          code: form.code.trim(),
          username: form.username.trim(),
          name: form.name.trim(),
          password: form.password
        })
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error || '注册失败')
      emit('success', { mode: 'register' })
      emit('close')
    } else {
      const res = await fetch('/api/auth/reset-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-AutoShip-Request': '1' },
        body: JSON.stringify({
          email: form.email.trim(),
          code: form.code.trim(),
          password: form.password
        })
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error || '重置密码失败')
      feedback.value = '密码已重置，请使用新密码登录'
      form.username = form.email.trim()
      form.password = ''
      form.confirmPassword = ''
      form.code = ''
      mode.value = 'login'
      emit('success', { mode: 'reset' })
    }
  } catch (e) {
    error.value = (e as Error).message || '操作失败'
  } finally {
    busy.value = false
  }
}

onUnmounted(() => clearInterval(timer))
</script>

<template>
  <Teleport to="body">
    <div v-if="open" class="cloud-modal-backdrop" @click.self="emit('close')">
      <section class="cloud-auth-dialog" role="dialog" aria-modal="true" :aria-label="title">
        <header class="cloud-auth-head">
          <div>
            <span class="cloud-auth-eyebrow">云舵 OpsDeck</span>
            <h3>{{ title }}</h3>
          </div>
          <button type="button" class="cloud-close-btn" aria-label="关闭" @click="emit('close')">×</button>
        </header>

        <div class="cloud-auth-tabs" role="tablist">
          <button type="button" :class="{ active: mode === 'login' }" @click="switchMode('login')">账号登录</button>
          <button v-if="registrationEnabled !== false" type="button" :class="{ active: mode === 'register' }" @click="switchMode('register')">免费注册</button>
          <button v-if="registrationEnabled !== false" type="button" :class="{ active: mode === 'reset' }" @click="switchMode('reset')">找回密码</button>
        </div>

        <form class="cloud-auth-form" @submit.prevent="submit">
          <template v-if="mode === 'login'">
            <label class="cloud-field">
              <span>用户名或邮箱</span>
              <input v-model="form.username" type="text" autocomplete="username" placeholder="输入用户名或绑定邮箱" required>
            </label>
            <label class="cloud-field">
              <span>密码</span>
              <input v-model="form.password" type="password" autocomplete="current-password" placeholder="输入登录密码" required>
            </label>
            <label class="cloud-check">
              <input v-model="form.remember" type="checkbox">
              <span>在此设备保持登录 30 天</span>
            </label>
          </template>

          <template v-else>
            <div v-if="smtpConfigured === false" class="cloud-warn">
              当前实例尚未配置邮件发信服务（SMTP），请管理员先在商业后台配置后使用验证码功能。
            </div>
            <label class="cloud-field">
              <span>邮箱地址</span>
              <div class="cloud-code-row">
                <input v-model="form.email" type="email" autocomplete="email" placeholder="name@example.com" required>
                <button type="button" class="cloud-code-btn" :disabled="sendingCode || cooldown > 0" @click="sendCode">
                  {{ sendingCode ? '发送中…' : cooldown > 0 ? `${cooldown}s 后重试` : '获取验证码' }}
                </button>
              </div>
            </label>
            <label class="cloud-field">
              <span>邮箱验证码</span>
              <input v-model="form.code" type="text" inputmode="numeric" maxlength="6" placeholder="输入 6 位数字验证码" required>
            </label>
            <template v-if="mode === 'register'">
              <div class="cloud-field-grid">
                <label class="cloud-field">
                  <span>登录用户名</span>
                  <input v-model="form.username" type="text" placeholder="3-40 位字母/数字/下划线" required>
                </label>
                <label class="cloud-field">
                  <span>显示姓名（可选）</span>
                  <input v-model="form.name" type="text" placeholder="例如 张三">
                </label>
              </div>
            </template>
            <label class="cloud-field">
              <span>{{ mode === 'reset' ? '新密码（至少 12 位）' : '登录密码（至少 12 位）' }}</span>
              <input v-model="form.password" type="password" autocomplete="new-password" minlength="12" placeholder="至少 12 位安全密码" required>
            </label>
            <label class="cloud-field">
              <span>确认密码</span>
              <input v-model="form.confirmPassword" type="password" autocomplete="new-password" minlength="12" placeholder="再次输入密码" required>
            </label>
          </template>

          <p v-if="error" class="cloud-error" role="alert">{{ error }}</p>
          <p v-if="feedback" class="cloud-ok">{{ feedback }}</p>

          <button type="submit" class="cloud-submit-btn" :disabled="busy">
            <Icon name="arrow" :size="15" />
            <span>{{ busy ? '处理中…' : (mode === 'login' ? '立即登录' : mode === 'register' ? '注册并进入云舵' : '确认重置密码') }}</span>
          </button>
        </form>
      </section>
    </div>
  </Teleport>
</template>

<style scoped>
.cloud-modal-backdrop {
  position: fixed;
  inset: 0;
  z-index: 2100;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 20px;
  background: rgba(8, 12, 22, 0.66);
  backdrop-filter: blur(10px);
}
.cloud-auth-dialog {
  width: min(440px, 100%);
  border-radius: 20px;
  padding: 24px 24px 22px;
  background: #111827;
  color: #f3f4f6;
  border: 1px solid rgba(255, 255, 255, 0.12);
  box-shadow: 0 24px 64px rgba(0, 0, 0, 0.5);
  display: flex;
  flex-direction: column;
  gap: 16px;
}
.cloud-auth-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}
.cloud-auth-eyebrow {
  font-size: 11px;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: #60a5fa;
  font-weight: 600;
}
.cloud-auth-head h3 {
  margin: 4px 0 0;
  font-size: 19px;
  font-weight: 700;
}
.cloud-close-btn {
  width: 30px;
  height: 30px;
  border-radius: 10px;
  border: 1px solid rgba(255, 255, 255, 0.12);
  background: rgba(255, 255, 255, 0.06);
  color: #e5e7eb;
  font-size: 18px;
  cursor: pointer;
}
.cloud-auth-tabs {
  display: flex;
  gap: 6px;
  padding: 4px;
  border-radius: 12px;
  background: rgba(255, 255, 255, 0.05);
}
.cloud-auth-tabs button {
  flex: 1;
  height: 34px;
  border: 0;
  border-radius: 9px;
  background: transparent;
  color: #9ca3af;
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
}
.cloud-auth-tabs button.active {
  background: rgba(59, 130, 246, 0.22);
  color: #ffffff;
}
.cloud-auth-form {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.cloud-field-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 10px;
}
.cloud-field {
  display: flex;
  flex-direction: column;
  gap: 5px;
  font-size: 12.5px;
  color: #cbd5e1;
}
.cloud-field input {
  height: 38px;
  padding: 0 12px;
  border-radius: 10px;
  border: 1px solid rgba(255, 255, 255, 0.14);
  background: rgba(255, 255, 255, 0.05);
  color: #f8fafc;
  font-size: 13.5px;
}
.cloud-field input:focus {
  outline: none;
  border-color: #60a5fa;
  box-shadow: 0 0 0 3px rgba(59, 130, 246, 0.22);
}
.cloud-code-row {
  display: flex;
  gap: 8px;
}
.cloud-code-row input {
  flex: 1;
  min-width: 0;
}
.cloud-code-btn {
  flex-shrink: 0;
  padding: 0 12px;
  border-radius: 10px;
  border: 1px solid rgba(96, 165, 250, 0.45);
  background: rgba(59, 130, 246, 0.16);
  color: #bfdbfe;
  font-size: 12.5px;
  font-weight: 600;
  cursor: pointer;
}
.cloud-code-btn:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}
.cloud-check {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-size: 12.5px;
  color: #cbd5e1;
}
.cloud-warn {
  padding: 9px 11px;
  border-radius: 10px;
  background: rgba(245, 158, 11, 0.14);
  border: 1px solid rgba(245, 158, 11, 0.35);
  color: #fde68a;
  font-size: 12px;
  line-height: 1.5;
}
.cloud-error {
  margin: 0;
  padding: 9px 11px;
  border-radius: 10px;
  background: rgba(239, 68, 68, 0.14);
  border: 1px solid rgba(239, 68, 68, 0.35);
  color: #fca5a5;
  font-size: 12.5px;
}
.cloud-ok {
  margin: 0;
  padding: 9px 11px;
  border-radius: 10px;
  background: rgba(16, 185, 129, 0.14);
  border: 1px solid rgba(16, 185, 129, 0.35);
  color: #6ee7b7;
  font-size: 12.5px;
}
.cloud-submit-btn {
  height: 38px;
  border: 1px solid var(--btn-primary-border, rgba(255, 255, 255, 0.12));
  border-radius: 9px;
  background: var(--btn-primary-bg, #eceef2);
  color: var(--btn-primary-text, #14161a);
  font-size: 13.5px;
  font-weight: 550;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  cursor: pointer;
  transition: background-color 140ms ease, opacity 140ms ease;
}
.cloud-submit-btn:hover:not(:disabled) {
  background: var(--btn-primary-hover, #ffffff);
}
.cloud-submit-btn:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}
</style>
