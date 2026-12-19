<script setup lang="ts">
// 作者：Lethe；创建日期：2026-12-18。
// 云端登录 / 邮箱验证码注册 / 找回密码弹窗：支持内置图形验证码、Cloudflare Turnstile 与中英文切换。
import { computed, nextTick, onUnmounted, reactive, ref, watch } from 'vue'
import Icon from './Icon.vue'
import { accountMessages, messages } from './i18n'

declare global {
  interface Window {
    turnstile?: {
      render: (container: HTMLElement, options: Record<string, unknown>) => string
      reset: (widgetId?: string) => void
      remove: (widgetId?: string) => void
    }
  }
}

const props = defineProps<{
  open: boolean
  initialMode?: 'login' | 'register' | 'reset'
  initialEmail?: string
  registrationEnabled?: boolean
  smtpConfigured?: boolean
  captchaProvider?: 'builtin' | 'turnstile' | 'off'
  turnstileSiteKey?: string
  theme?: 'dark' | 'light'
}>()

const emit = defineEmits<{
  close: []
  success: [payload: { mode: 'login' | 'register' | 'reset' }]
}>()

const t = computed(() => messages.value.auth)
const detectedTheme = ref<'dark' | 'light'>('dark')
const oauthProviders = ref<{ provider: string; label: string; enabled: boolean }[]>([])
async function loadOAuthProviders() {
  oauthProviders.value = []
  try {
    const res = await fetch('/api/auth/oauth/providers', { cache: 'no-store' })
    if (!res.ok) return
    const data = await res.json()
    oauthProviders.value = (Array.isArray(data.providers) ? data.providers : []).filter((p: { provider: string; enabled: boolean }) => p.enabled && ['github', 'google', 'nodeloc'].includes(p.provider))
  } catch { /* 未挂载第三方登录接口时保留原登录表单。 */ }
}
function startOAuth(provider: string) {
  const next = encodeURIComponent(location.pathname + location.search)
  location.assign(`/api/auth/oauth/${provider}/start?intent=login&next=${next}`)
}
const mode = ref<'login' | 'register' | 'reset'>(props.initialMode || 'login')
const busy = ref(false)
const sendingCode = ref(false)
const cooldown = ref(0)
const error = ref('')
const feedback = ref('')
let timer: ReturnType<typeof setInterval> | undefined

// 验证码状态
const effectiveCaptchaProvider = ref<'builtin' | 'turnstile' | 'off'>(props.captchaProvider || 'builtin')
const effectiveSiteKey = ref(props.turnstileSiteKey || '')
const captchaId = ref('')
const captchaImage = ref('')
const captchaCode = ref('')
const captchaLoading = ref(false)
const turnstileToken = ref('')
const turnstileEl = ref<HTMLElement | null>(null)
const turnstileError = ref('')
let turnstileWidgetId: string | null = null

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
  mode.value === 'register'
    ? t.value.titleRegister
    : mode.value === 'reset'
      ? t.value.titleReset
      : t.value.titleLogin
)

function cleanupTurnstile() {
  if (turnstileWidgetId && window.turnstile) {
    try { window.turnstile.remove(turnstileWidgetId) } catch { /* 忽略清理异常 */ }
  }
  turnstileWidgetId = null
  turnstileToken.value = ''
}

function loadTurnstileScript(): Promise<void> {
  if (window.turnstile) return Promise.resolve()
  const existing = document.querySelector('script[data-turnstile-script="1"]') as HTMLScriptElement | null
  if (existing) {
    return new Promise((resolve, reject) => {
      existing.addEventListener('load', () => resolve(), { once: true })
      existing.addEventListener('error', () => reject(new Error('turnstile-load-failed')), { once: true })
    })
  }
  return new Promise((resolve, reject) => {
    const script = document.createElement('script')
    script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit'
    script.async = true
    script.defer = true
    script.dataset.turnstileScript = '1'
    script.onload = () => resolve()
    script.onerror = () => reject(new Error('turnstile-load-failed'))
    document.head.appendChild(script)
  })
}

async function mountTurnstile() {
  cleanupTurnstile()
  turnstileError.value = ''
  if (!effectiveSiteKey.value) return
  try {
    await loadTurnstileScript()
    await nextTick()
    if (!turnstileEl.value || !window.turnstile) return
    turnstileEl.value.innerHTML = ''
    turnstileWidgetId = window.turnstile.render(turnstileEl.value, {
      sitekey: effectiveSiteKey.value,
      theme: props.theme === 'light' ? 'light' : 'dark',
      callback: (token: string) => {
        turnstileToken.value = token
      },
      'expired-callback': () => {
        turnstileToken.value = ''
      },
      'error-callback': () => {
        turnstileToken.value = ''
        turnstileError.value = t.value.turnstileError
      }
    })
  } catch {
    turnstileError.value = t.value.turnstileError
  }
}

async function refreshCaptcha(forceRemount = false) {
  captchaCode.value = ''
  if (effectiveCaptchaProvider.value === 'off') return
  if (effectiveCaptchaProvider.value === 'turnstile') {
    await nextTick()
    const hasWidgetDom = Boolean(turnstileEl.value && turnstileEl.value.childElementCount > 0)
    if (!forceRemount && turnstileWidgetId && hasWidgetDom && window.turnstile) {
      turnstileToken.value = ''
      try {
        window.turnstile.reset(turnstileWidgetId)
      } catch {
        await mountTurnstile()
      }
    } else {
      await mountTurnstile()
    }
    return
  }
  captchaLoading.value = true
  try {
    const res = await fetch('/api/auth/captcha', { cache: 'no-store' })
    const data = await res.json().catch(() => ({}))
    if (data.provider === 'off') {
      effectiveCaptchaProvider.value = 'off'
      return
    }
    if (data.provider === 'turnstile' && data.siteKey) {
      effectiveCaptchaProvider.value = 'turnstile'
      effectiveSiteKey.value = data.siteKey
      await mountTurnstile()
      return
    }
    effectiveCaptchaProvider.value = 'builtin'
    captchaId.value = data.id || ''
    captchaImage.value = data.image || ''
  } catch {
    captchaId.value = ''
    captchaImage.value = ''
  } finally {
    captchaLoading.value = false
  }
}

function buildCaptchaPayload() {
  if (effectiveCaptchaProvider.value === 'turnstile') {
    return { turnstileToken: turnstileToken.value }
  }
  if (effectiveCaptchaProvider.value === 'builtin') {
    return { captchaId: captchaId.value, captchaCode: captchaCode.value.trim() }
  }
  return {}
}

function validateCaptchaReady(): boolean {
  if (effectiveCaptchaProvider.value === 'off') return true
  if (effectiveCaptchaProvider.value === 'turnstile') {
    if (!turnstileToken.value) {
      error.value = t.value.errCaptchaRequired
      return false
    }
    return true
  }
  if (!captchaId.value || !captchaCode.value.trim()) {
    error.value = t.value.errCaptchaRequired
    return false
  }
  return true
}

watch(() => props.captchaProvider, (v) => {
  if (v) effectiveCaptchaProvider.value = v
})
watch(() => props.turnstileSiteKey, (v) => {
  if (v !== undefined) effectiveSiteKey.value = v
})

watch(() => props.open, (v) => {
  if (v) {
    detectedTheme.value = document.querySelector('.yd-shell')?.getAttribute('data-theme') === 'light' ? 'light' : 'dark'
    mode.value = props.initialMode || 'login'
    if (props.initialEmail) form.email = props.initialEmail
    error.value = ''
    feedback.value = ''
    if (props.captchaProvider) effectiveCaptchaProvider.value = props.captchaProvider
    if (props.turnstileSiteKey) effectiveSiteKey.value = props.turnstileSiteKey
    void loadOAuthProviders()
    void refreshCaptcha(true)
  } else {
    cleanupTurnstile()
  }
}, { immediate: true })

watch(() => props.initialMode, (m) => {
  if (m && props.open) mode.value = m
})

function switchMode(next: 'login' | 'register' | 'reset') {
  if (mode.value === next) return
  mode.value = next
  error.value = ''
  feedback.value = ''
  // 切换 Tab 时仅在尚未拿到有效 Turnstile token 或使用图形验证码时刷新，避免重复打断已通过的验证
  if (effectiveCaptchaProvider.value === 'builtin' || !turnstileToken.value) {
    void refreshCaptcha()
  }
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
    error.value = t.value.errEmailRequired
    return
  }
  if (!validateCaptchaReady()) return
  sendingCode.value = true
  error.value = ''
  feedback.value = ''
  try {
    const res = await fetch('/api/auth/email/send-code', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-AutoShip-Request': '1' },
      body: JSON.stringify({
        email,
        purpose: mode.value === 'reset' ? 'reset' : 'register',
        ...buildCaptchaPayload()
      })
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(data.error || '发送验证码失败')
    feedback.value = t.value.okCodeSent
    startCooldown(Number(data.cooldownSeconds) || 60)
    void refreshCaptcha()
  } catch (e) {
    error.value = (e as Error).message || '发送验证码失败'
    void refreshCaptcha()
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
      error.value = t.value.errLoginRequired
      return
    }
    if (!validateCaptchaReady()) return
    busy.value = true
    try {
      const res = await fetch('/api/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-AutoShip-Request': '1' },
        body: JSON.stringify({
          username: form.username.trim(),
          password: form.password,
          remember: form.remember,
          ...buildCaptchaPayload()
        })
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error || '登录失败')
      emit('success', { mode: 'login' })
      emit('close')
    } catch (e) {
      error.value = (e as Error).message || '登录失败'
      void refreshCaptcha()
    } finally {
      busy.value = false
    }
    return
  }

  if (form.password.length < 12) {
    error.value = t.value.errPassLen
    return
  }
  if (form.password !== form.confirmPassword) {
    error.value = t.value.errPassMatch
    return
  }
  if (!form.email.trim() || !form.code.trim()) {
    error.value = t.value.errEmailCodeRequired
    return
  }

  busy.value = true
  try {
    if (mode.value === 'register') {
      if (!form.username.trim()) {
        error.value = t.value.errUsernameRequired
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
      feedback.value = t.value.okResetDone
      form.username = form.email.trim()
      form.password = ''
      form.confirmPassword = ''
      form.code = ''
      mode.value = 'login'
      void refreshCaptcha()
      emit('success', { mode: 'reset' })
    }
  } catch (e) {
    error.value = (e as Error).message || '操作失败'
  } finally {
    busy.value = false
  }
}

onUnmounted(() => {
  clearInterval(timer)
  cleanupTurnstile()
})
</script>

<template>
  <Teleport to="body">
    <div v-if="open" class="cloud-modal-backdrop" @click.self="emit('close')">
      <section class="cloud-auth-dialog" :data-theme="theme || detectedTheme" role="dialog" aria-modal="true" :aria-label="title">
        <header class="cloud-auth-head">
          <div>
            <span class="cloud-auth-eyebrow">{{ t.eyebrow }}</span>
            <h3>{{ title }}</h3>
          </div>
          <button type="button" class="cloud-close-btn" :aria-label="t.close" @click="emit('close')">×</button>
        </header>

        <div class="cloud-auth-tabs" role="tablist">
          <button type="button" :class="{ active: mode === 'login' }" @click="switchMode('login')">{{ t.tabLogin }}</button>
          <button v-if="registrationEnabled !== false" type="button" :class="{ active: mode === 'register' }" @click="switchMode('register')">{{ t.tabRegister }}</button>
          <button v-if="registrationEnabled !== false" type="button" :class="{ active: mode === 'reset' }" @click="switchMode('reset')">{{ t.tabReset }}</button>
        </div>

        <form class="cloud-auth-form" @submit.prevent="submit">
          <template v-if="mode === 'login'">
            <label class="cloud-field">
              <span>{{ t.usernameLabel }}</span>
              <input v-model="form.username" type="text" autocomplete="username" :placeholder="t.usernamePlaceholder" required>
            </label>
            <label class="cloud-field">
              <span>{{ t.passwordLabel }}</span>
              <input v-model="form.password" type="password" autocomplete="current-password" :placeholder="t.passwordPlaceholder" required>
            </label>
            <label class="cloud-check">
              <input v-model="form.remember" type="checkbox">
              <span>{{ t.rememberMe }}</span>
            </label>
          </template>

          <template v-else>
            <div v-if="smtpConfigured === false" class="cloud-warn">
              {{ t.smtpWarn }}
            </div>
            <label class="cloud-field">
              <span>{{ t.emailLabel }}</span>
              <div class="cloud-code-row">
                <input v-model="form.email" type="email" autocomplete="email" :placeholder="t.emailPlaceholder" required>
                <button type="button" class="cloud-code-btn" :disabled="sendingCode || cooldown > 0" @click="sendCode">
                  {{ sendingCode ? t.sending : cooldown > 0 ? t.retryAfter.replace('{s}', String(cooldown)) : t.sendCode }}
                </button>
              </div>
            </label>
            <label class="cloud-field">
              <span>{{ t.emailCodeLabel }}</span>
              <input v-model="form.code" type="text" inputmode="numeric" maxlength="6" :placeholder="t.emailCodePlaceholder" required>
            </label>
            <template v-if="mode === 'register'">
              <div class="cloud-field-grid">
                <label class="cloud-field">
                  <span>{{ t.regUsernameLabel }}</span>
                  <input v-model="form.username" type="text" :placeholder="t.regUsernamePlaceholder" required>
                </label>
                <label class="cloud-field">
                  <span>{{ t.displayNameLabel }}</span>
                  <input v-model="form.name" type="text" :placeholder="t.displayNamePlaceholder">
                </label>
              </div>
            </template>
            <label class="cloud-field">
              <span>{{ mode === 'reset' ? t.newPassLabel : t.regPassLabel }}</span>
              <input v-model="form.password" type="password" autocomplete="new-password" minlength="12" :placeholder="t.passMinPlaceholder" required>
            </label>
            <label class="cloud-field">
              <span>{{ t.confirmPassLabel }}</span>
              <input v-model="form.confirmPassword" type="password" autocomplete="new-password" minlength="12" :placeholder="t.confirmPassPlaceholder" required>
            </label>
          </template>

          <!-- 共享人机验证区域：统一固定在表单最下方、提交按钮正上方，切换 Tab 不销毁 DOM -->
          <div v-if="effectiveCaptchaProvider === 'builtin'" class="cloud-field">
            <span>{{ t.captchaLabel }}</span>
            <div class="cloud-captcha-row">
              <input
                v-model="captchaCode"
                type="text"
                maxlength="6"
                autocomplete="off"
                :placeholder="t.captchaPlaceholder"
                :required="mode === 'login'"
              >
              <button
                type="button"
                class="cloud-captcha-img-btn"
                :title="t.captchaRefresh"
                :disabled="captchaLoading"
                @click="refreshCaptcha()"
              >
                <img v-if="captchaImage" :src="captchaImage" alt="captcha">
                <span v-else>…</span>
              </button>
            </div>
          </div>
          <div v-else-if="effectiveCaptchaProvider === 'turnstile'" class="cloud-field">
            <span>{{ t.turnstileLabel }}</span>
            <div ref="turnstileEl" class="cloud-turnstile-box"></div>
            <small v-if="turnstileError" class="cloud-turnstile-err">{{ turnstileError }}</small>
          </div>

          <p v-if="error" class="cloud-error" role="alert">{{ error }}</p>
          <p v-if="feedback" class="cloud-ok">{{ feedback }}</p>

          <button type="submit" class="cloud-submit-btn" :disabled="busy">
            <Icon name="arrow" :size="15" />
            <span>{{ busy ? t.processing : (mode === 'login' ? t.submitLogin : mode === 'register' ? t.submitRegister : t.submitReset) }}</span>
          </button>
        </form>
        <div v-if="mode !== 'reset' && oauthProviders.length" class="cloud-oauth">
          <span>{{ accountMessages.oauthDivider }}</span>
          <div class="cloud-oauth-buttons">
            <button v-for="provider in oauthProviders" :key="provider.provider" type="button" :disabled="busy" @click="startOAuth(provider.provider)">
              <Icon v-if="provider.provider === 'github'" name="github" :size="15" />
              <span v-else aria-hidden="true">{{ provider.provider === 'google' ? 'G' : 'N' }}</span>
              {{ provider.provider === 'github' ? 'GitHub' : provider.provider === 'google' ? 'Google' : 'NodeLoc' }}
            </button>
          </div>
        </div>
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
  max-height: 92vh;
  overflow: auto;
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
  color: #eff6ff;
}
.cloud-auth-form {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.cloud-field {
  display: flex;
  flex-direction: column;
  gap: 6px;
  font-size: 12.5px;
  color: #cbd5e1;
}
.cloud-field input {
  height: 40px;
  padding: 0 12px;
  border-radius: 10px;
  border: 1px solid rgba(255, 255, 255, 0.13);
  background: rgba(255, 255, 255, 0.05);
  color: #f8fafc;
  font-size: 13.5px;
  outline: none;
}
.cloud-field input:focus {
  border-color: #60a5fa;
}
.cloud-field-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 10px;
}
.cloud-code-row,
.cloud-captcha-row {
  display: flex;
  gap: 8px;
  align-items: stretch;
}
.cloud-code-row input,
.cloud-captcha-row input {
  flex: 1;
  min-width: 0;
}
.cloud-code-btn {
  padding: 0 12px;
  border-radius: 10px;
  border: 1px solid rgba(96, 165, 250, 0.4);
  background: rgba(59, 130, 246, 0.18);
  color: #dbeafe;
  font-size: 12.5px;
  font-weight: 600;
  white-space: nowrap;
  cursor: pointer;
}
.cloud-code-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
.cloud-captcha-img-btn {
  padding: 0;
  width: 136px;
  height: 40px;
  border-radius: 10px;
  border: 1px solid rgba(255, 255, 255, 0.14);
  background: #0f172a;
  overflow: hidden;
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  color: #94a3b8;
  flex-shrink: 0;
}
.cloud-captcha-img-btn img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}
.cloud-turnstile-box {
  min-height: 65px;
}
.cloud-turnstile-err {
  color: #fca5a5;
  font-size: 12px;
}
.cloud-check {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12.5px;
  color: #9ca3af;
}
.cloud-warn {
  padding: 10px 12px;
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
  margin-top: 4px;
  height: 42px;
  border: 0;
  border-radius: 12px;
  background: linear-gradient(135deg, #2563eb, #3b82f6);
  color: #fff;
  font-size: 14px;
  font-weight: 600;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  cursor: pointer;
}
.cloud-submit-btn:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}
.cloud-oauth { display: grid; gap: 12px; text-align: center; color: var(--muted, #94a3b8); font-size: 12px; border-top: 1px solid var(--border, #334155); padding-top: 16px; }
.cloud-oauth-buttons { display: flex; gap: 8px; flex-wrap: wrap; }
.cloud-oauth-buttons button { flex: 1; padding: 10px; border-radius: 10px; border: 1px solid var(--border, #334155); background: var(--card, #1e293b); color: var(--text, #f1f5f9); cursor: pointer; }
.cloud-oauth-buttons button span { margin-right: 4px; }
.cloud-oauth-buttons button { display: inline-flex; align-items: center; justify-content: center; gap: 5px; }
.cloud-auth-dialog { --text: #f3f4f6; --card: #1e293b; --border: #334155; --muted: #94a3b8; }
.cloud-auth-dialog[data-theme="light"] { --text: #141821; --card: #f1f3f7; --border: #d6dbe4; --muted: #5d6474; background: #fafaf8; color: var(--text); border-color: var(--border); }
.cloud-auth-dialog[data-theme="light"] .cloud-field { color: #475569; }
.cloud-auth-dialog[data-theme="light"] .cloud-field input,
.cloud-auth-dialog[data-theme="light"] .cloud-close-btn { background: #fff; color: var(--text); border-color: var(--border); }
.cloud-auth-dialog[data-theme="light"] .cloud-auth-tabs { background: #e9edf2; }
.cloud-auth-dialog[data-theme="light"] .cloud-auth-tabs button { color: #475569; }
.cloud-auth-dialog[data-theme="light"] .cloud-auth-tabs button.active { color: #1d4ed8; background: #dbeafe; }
.cloud-auth-dialog[data-theme="light"] .cloud-check { color: #475569; }
.cloud-auth-dialog[data-theme="light"] .cloud-code-btn { color: #1d4ed8; }
.cloud-auth-dialog[data-theme="light"] .cloud-warn { color: #92400e; }
.cloud-auth-dialog[data-theme="light"] .cloud-error,
.cloud-auth-dialog[data-theme="light"] .cloud-turnstile-err { color: #b91c1c; }
.cloud-auth-dialog[data-theme="light"] .cloud-ok { color: #047857; }
</style>
