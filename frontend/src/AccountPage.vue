<script setup lang="ts">
// 作者：Lethe；创建日期：2026-12-18。
// 独立个人控制台（/console）与管理后台（/admin）页面：参考图 2 克制双栏形态，支持中英文切换与退出登录。
import { computed, defineAsyncComponent, onMounted, ref } from 'vue'
import CloudAuthModal from './CloudAuthModal.vue'
import { locale, messages, setLocale } from './i18n'

const AccountConsole = defineAsyncComponent(() => import('./AccountConsoleModal.vue'))
const CommercialAdmin = defineAsyncComponent(() => import('./CommercialAdminModal.vue'))

const t = computed(() => messages.value.console)
const adminPage = location.pathname === '/admin'
const loading = ref(true)
const user = ref<{ id?: string; username: string; name?: string; email?: string; avatar?: string; plan?: string; role?: string; isSuper?: boolean } | null>(null)
const cloudInfo = ref<{ registrationEnabled: boolean; smtpConfigured: boolean; captchaProvider: 'builtin' | 'turnstile' | 'off'; turnstileSiteKey: string }>({
  registrationEnabled: false,
  smtpConfigured: false,
  captchaProvider: 'builtin',
  turnstileSiteKey: '',
})
const authOpen = ref(false)
const error = ref('')
const canAdmin = computed(() => !!user.value && (user.value.isSuper || user.value.role === 'admin'))

async function loadAccount() {
  loading.value = true
  error.value = ''
  try {
    const infoRes = await fetch('/api/cloud/public-info', { cache: 'no-store' }).catch(() => null)
    if (infoRes?.ok) {
      const info = await infoRes.json().catch(() => ({}))
      cloudInfo.value = {
        registrationEnabled: Boolean(info.registrationEnabled),
        smtpConfigured: Boolean(info.smtpConfigured),
        captchaProvider: (info.captchaProvider === 'turnstile' || info.captchaProvider === 'off') ? info.captchaProvider : 'builtin',
        turnstileSiteKey: typeof info.turnstileSiteKey === 'string' ? info.turnstileSiteKey : '',
      }
    }
    const response = await fetch('/api/me', { cache: 'no-store' })
    if (response.status === 401) { user.value = null; return }
    if (!response.ok) throw new Error('账号信息暂时不可用，请重试')
    user.value = await response.json()
  } catch (e) { error.value = (e as Error).message }
  finally { loading.value = false }
}

async function handleLogout() {
  try {
    await fetch('/api/logout', { method: 'POST', headers: { 'X-AutoShip-Request': '1' } })
  } catch { /* 忽略退出异常 */ }
  user.value = null
}

onMounted(loadAccount)
</script>

<template>
  <div class="account-page">
    <!-- 仅在管理后台页保留顶部导航栏；个人控制台页直接使用图 2 沉浸式双栏布局 -->
    <header v-if="adminPage" class="account-header">
      <a class="account-brand" href="/">云舵 <small>OpsDeck</small></a>
      <nav aria-label="账号导航">
        <a href="/console">{{ t.backConsole }}</a>
        <a v-if="canAdmin" href="/admin" class="active">{{ t.linkAdmin }}</a>
        <a href="/web">{{ t.linkWorkbench }} ↗</a>
      </nav>
      <div v-if="user" class="account-header-right">
        <span class="account-user">{{ user.name || user.username }}</span>
        <button type="button" class="account-logout-mini" @click="handleLogout">{{ t.logout }}</button>
      </div>
    </header>

    <main class="account-content" :class="{ 'console-immersive': !adminPage }">
      <section v-if="loading" class="account-empty">{{ t.loading }}</section>
      <section v-else-if="error" class="account-empty">
        <p role="alert">{{ error }}</p>
        <button type="button" @click="loadAccount">{{ t.retry }}</button>
      </section>
      <section v-else-if="!user" class="account-empty">
        <h1>{{ t.loginTitle }}</h1>
        <p>{{ t.loginDesc }}</p>
        <button type="button" @click="authOpen = true">{{ t.loginBtn }}</button>
      </section>
      <section v-else-if="adminPage && !canAdmin" class="account-empty">
        <h1>{{ t.noAdminTitle }}</h1>
        <p>{{ t.noAdminDesc }}</p>
        <a href="/console">{{ t.backConsole }}</a>
      </section>
      <CommercialAdmin v-else-if="adminPage" :open="true" embedded />
      <AccountConsole
        v-else
        :open="true"
        embedded
        :user="user"
        :can-admin="canAdmin"
        @avatar-updated="avatar => { if (user) user.avatar = avatar }"
        @updated="plan => { if (user) user.plan = plan }"
        @logout="handleLogout"
      />
    </main>

    <!-- 底部极简文字链接栏（参考图 2 底部风格） -->
    <footer class="account-footer">
      <a href="/">OpsDeck</a>
      <a href="https://github.com/alove77580/opsdeck" target="_blank" rel="noopener noreferrer">GitHub</a>
      <button type="button" @click="setLocale(locale === 'zh-CN' ? 'en-US' : 'zh-CN')">
        {{ locale === 'zh-CN' ? 'English' : '简体中文' }}
      </button>
    </footer>

    <CloudAuthModal
      :open="authOpen"
      initial-mode="login"
      :registration-enabled="cloudInfo.registrationEnabled"
      :smtp-configured="cloudInfo.smtpConfigured"
      :captcha-provider="cloudInfo.captchaProvider"
      :turnstile-site-key="cloudInfo.turnstileSiteKey"
      @close="authOpen = false"
      @success="loadAccount"
    />
  </div>
</template>

<style scoped>
.account-page {
  min-height: 100vh;
  display: flex;
  flex-direction: column;
  background: radial-gradient(circle at 20% 0%, #151c33 0%, #0b101d 55%, #090d18 100%);
  color: #e5eaf3;
  font-family: inherit;
}
.account-header {
  min-height: 72px;
  display: flex;
  align-items: center;
  gap: 32px;
  padding: 14px max(24px, calc((100vw - 1140px) / 2));
  border-bottom: 1px solid rgba(255, 255, 255, 0.08);
}
.account-brand { font-size: 20px; font-weight: 750; white-space: nowrap; }
.account-brand small { font-size: 12px; color: #8996ad; font-weight: 500; margin-left: 6px; }
.account-header nav { display: flex; gap: 22px; flex: 1; flex-wrap: wrap; }
.account-page a { color: #9eabc1; text-decoration: none; }
.account-page a:hover, .account-page a.active, .account-brand { color: #f2f6ff; }
.account-header nav a.active { color: #9ebcff; }
.account-header-right { display: flex; align-items: center; gap: 12px; }
.account-user { font-size: 13px; color: #a6b3c9; }
.account-logout-mini {
  padding: 6px 12px;
  border-radius: 8px;
  border: 1px solid rgba(255, 255, 255, 0.12);
  background: rgba(255, 255, 255, 0.05);
  color: #cbd5e1;
  font-size: 12.5px;
  cursor: pointer;
}
.account-logout-mini:hover { color: #fca5a5; border-color: rgba(239, 68, 68, 0.35); }

.account-content {
  flex: 1;
  width: min(1100px, 100%);
  margin: 0 auto;
  padding: 36px 24px 64px;
  box-sizing: border-box;
}
.account-content.console-immersive {
  padding-top: 48px;
}
.account-empty {
  max-width: 520px;
  margin: 48px auto;
  padding: 56px 28px;
  text-align: center;
  background: rgba(255, 255, 255, 0.035);
  border: 1px solid rgba(255, 255, 255, 0.08);
  border-radius: 20px;
}
.account-empty h1 { font-size: 24px; margin: 0 0 12px; }
.account-empty p { color: #9eabc1; font-size: 14px; }
.account-empty button {
  margin-top: 16px;
  padding: 11px 24px;
  background: linear-gradient(135deg, #2563eb, #3b82f6);
  border: 0;
  border-radius: 10px;
  color: white;
  font-weight: 600;
  cursor: pointer;
}

.account-footer {
  padding: 18px 24px 28px;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 22px;
  font-size: 12.5px;
  color: #7784a1;
}
.account-footer a,
.account-footer button {
  color: #7784a1;
  background: transparent;
  border: 0;
  font-size: 12.5px;
  cursor: pointer;
  padding: 0;
}
.account-footer a:hover,
.account-footer button:hover {
  color: #d6dff2;
}
</style>
