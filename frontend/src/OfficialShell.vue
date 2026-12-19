<script setup lang="ts">
// 作者：Lethe；创建日期：2026-12-18。
// 官网统一壳层：承载首页、个人控制台与商业管理后台，共享居中悬浮胶囊导航栏、登录态与明暗主题，实现 SPA 零刷新秒切。
import { computed, defineAsyncComponent, onMounted, onUnmounted } from 'vue'
import OfficialNavbar from './OfficialNavbar.vue'
import CloudAuthModal from './CloudAuthModal.vue'
import LandingHome from './LandingHome.vue'
import { locale, messages, setLocale } from './i18n'
import {
  loadOfficialGithubMeta,
  loadOfficialSession,
  logoutOfficialSession,
  navigateOfficial,
  officialAccountLoaded,
  officialAccountLoading,
  officialAuthMode,
  officialAuthOpen,
  officialCanAdmin,
  officialCloudInfo,
  officialLocation,
  officialRoute,
  officialTheme,
  officialUser,
  openOfficialAuth,
  syncOfficialRouteFromLocation,
  updateOfficialAvatar,
  updateOfficialPlan,
} from './officialState'

const emit = defineEmits<{ enterWeb: [] }>()

const loadPricingChunk = () => import('./PricingPage.vue')
const loadConsoleChunk = () => import('./AccountConsoleModal.vue')
const loadAdminChunk = () => import('./CommercialAdminModal.vue')

const InvitePage = defineAsyncComponent(() => import('./InvitePage.vue'))
const DesktopAuthorizePage = defineAsyncComponent(() => import('./DesktopAuthorizePage.vue'))
const PricingPage = defineAsyncComponent(loadPricingChunk)
const AccountConsole = defineAsyncComponent(loadConsoleChunk)
const CommercialAdmin = defineAsyncComponent(loadAdminChunk)

const t = computed(() => messages.value.console)

function handlePrefetch(target: 'console' | 'admin') {
  if (target === 'console') void loadConsoleChunk()
  else void loadAdminChunk()
}

async function handleAuthSuccess(payload: { mode: 'login' | 'register' | 'reset' }) {
  if (payload.mode === 'login' || payload.mode === 'register') {
    await loadOfficialSession(true)
  }
}

async function handleLogout() {
  await logoutOfficialSession()
}

onMounted(() => {
  syncOfficialRouteFromLocation()
  window.addEventListener('popstate', syncOfficialRouteFromLocation)
  void loadOfficialGithubMeta()
  void loadOfficialSession()
})

onUnmounted(() => {
  window.removeEventListener('popstate', syncOfficialRouteFromLocation)
})
</script>

<template>
  <div class="yd-shell" :data-theme="officialTheme">
    <!-- 官网全站共享背景光晕 -->
    <div class="yd-bg" aria-hidden="true">
      <div class="yd-blob b1"></div>
      <div class="yd-blob b2"></div>
      <div class="yd-blob b3"></div>
      <div class="yd-grain"></div>
    </div>

    <!-- 全站统一居中悬浮毛玻璃胶囊导航栏 -->
    <OfficialNavbar @enter-web="emit('enterWeb')" @prefetch="handlePrefetch" />

    <!-- 官网首页 / 插件市场 -->
    <LandingHome
      v-if="officialRoute === 'home'"
      embedded-in-shell
      @enter-web="emit('enterWeb')"
    />

    <!-- 官网定价页面 (/pricing) -->
    <PricingPage
      v-else-if="officialRoute === 'pricing'"
      @enter-web="emit('enterWeb')"
    />

    <InvitePage v-else-if="officialRoute === 'invite'" :key="officialLocation" />
    <DesktopAuthorizePage v-else-if="officialRoute === 'desktop-authorize'" :key="officialLocation" />

    <!-- 个人控制台 (/console) 与商业管理后台 (/admin) -->
    <div v-else class="yd-account-stage">
      <main class="yd-account-main">
        <section v-if="officialAccountLoading && !officialAccountLoaded" class="yd-account-state">
          <div class="yd-state-card">{{ t.loading }}</div>
        </section>

        <section v-else-if="!officialUser" class="yd-account-state">
          <div class="yd-state-card">
            <h1>{{ t.loginTitle }}</h1>
            <p>{{ t.loginDesc }}</p>
            <button type="button" class="yd-state-primary" @click="openOfficialAuth('login')">{{ t.loginBtn }}</button>
          </div>
        </section>

        <section v-else-if="officialRoute === 'admin' && !officialCanAdmin" class="yd-account-state">
          <div class="yd-state-card">
            <h1>{{ t.noAdminTitle }}</h1>
            <p>{{ t.noAdminDesc }}</p>
            <button type="button" class="yd-state-primary" @click="navigateOfficial('console')">{{ t.backConsole }}</button>
          </div>
        </section>

        <CommercialAdmin
          v-else-if="officialRoute === 'admin'"
          :open="true"
          embedded
          :user="officialUser"
          @open-console="navigateOfficial('console')"
        />

        <AccountConsole
          v-else
          :open="true"
          embedded
          :user="officialUser"
          :can-admin="officialCanAdmin"
          @avatar-updated="updateOfficialAvatar"
          @updated="updateOfficialPlan"
          @open-admin="navigateOfficial('admin')"
          @open-web="emit('enterWeb')"
          @open-home="navigateOfficial('home')"
          @logout="handleLogout"
        />
      </main>

      <footer class="yd-account-footer">
        <a href="/" @click.prevent="navigateOfficial('home')">OpsDeck</a>
        <a href="https://github.com/alove77580/opsdeck" target="_blank" rel="noopener noreferrer">GitHub</a>
        <button type="button" @click="setLocale(locale === 'zh-CN' ? 'en-US' : 'zh-CN')">
          {{ locale === 'zh-CN' ? 'English' : '简体中文' }}
        </button>
      </footer>
    </div>

    <!-- 全站共享登录 / 注册 / 找回密码弹窗 -->
    <CloudAuthModal
      :open="officialAuthOpen"
      :initial-mode="officialAuthMode"
      :registration-enabled="officialCloudInfo.registrationEnabled"
      :smtp-configured="officialCloudInfo.smtpConfigured"
      :captcha-provider="officialCloudInfo.captchaProvider"
      :turnstile-site-key="officialCloudInfo.turnstileSiteKey"
      @close="officialAuthOpen = false"
      @success="handleAuthSuccess"
    />
  </div>
</template>

<style scoped>
.yd-shell {
  --bg: #0d0f14;
  --bg-soft: #141821;
  --text: #e8eaf0;
  --muted: #9097a8;
  --card: rgba(255, 255, 255, 0.038);
  --card-hover: rgba(255, 255, 255, 0.075);
  --border: rgba(255, 255, 255, 0.09);
  --border-strong: rgba(255, 255, 255, 0.16);
  --nav-bg: rgba(16, 19, 27, 0.72);
  --nav-bg-scrolled: rgba(14, 17, 24, 0.88);
  --nav-border: rgba(255, 255, 255, 0.12);
  --accent: #8fb3ff;
  --accent-2: #b59cff;
  --accent-3: #7fd6c2;
  --shadow: 0 12px 42px -14px rgba(0, 0, 0, 0.55);
  --ease: cubic-bezier(0.22, 1, 0.36, 1);

  /* 全站统一响应式宽度与边距基准 */
  --yd-page-gutter: 24px;
  --yd-page-max: 1320px;

  position: relative;
  min-height: 100vh;
  background: var(--bg);
  color: var(--text);
  overflow-x: clip;
  font-family: 'Inter', -apple-system, BlinkMacSystemFont, 'PingFang SC', 'Microsoft YaHei', sans-serif;
}

@media (min-width: 1441px) {
  .yd-shell {
    --yd-page-gutter: 32px;
    --yd-page-max: 1440px;
  }
}

@media (min-width: 1920px) {
  .yd-shell {
    --yd-page-gutter: 48px;
    --yd-page-max: 1560px;
  }
}

.yd-shell[data-theme="light"] {
  --bg: #f7f7f4;
  --bg-soft: #efefea;
  --text: #141821;
  --muted: #5d6474;
  --card: rgba(255, 255, 255, 0.74);
  --card-hover: rgba(255, 255, 255, 0.94);
  --border: rgba(20, 24, 33, 0.09);
  --border-strong: rgba(20, 24, 33, 0.16);
  --nav-bg: rgba(255, 255, 255, 0.76);
  --nav-bg-scrolled: rgba(255, 255, 255, 0.92);
  --nav-border: rgba(20, 24, 33, 0.11);
  --accent: #3d6fe0;
  --accent-2: #7a5ae0;
  --accent-3: #1f9c83;
  --shadow: 0 12px 36px -16px rgba(30, 40, 60, 0.16);
}

.yd-bg {
  position: fixed;
  inset: 0;
  pointer-events: none;
  z-index: 0;
  overflow: hidden;
}
.yd-blob {
  position: absolute;
  border-radius: 999px;
  filter: blur(110px);
  opacity: 0.28;
}
.yd-shell[data-theme="light"] .yd-blob { opacity: 0.14; }
.yd-blob.b1 { width: 520px; height: 520px; top: -160px; left: -120px; background: #2563eb; }
.yd-blob.b2 { width: 460px; height: 460px; top: 18%; right: -140px; background: #7c3aed; }
.yd-blob.b3 { width: 420px; height: 420px; bottom: -160px; left: 32%; background: #06b6d4; }
.yd-grain {
  position: absolute;
  inset: 0;
  opacity: 0.032;
  background-image: radial-gradient(var(--text) 1px, transparent 0);
  background-size: 24px 24px;
}
.yd-shell[data-theme="light"] .yd-grain {
  opacity: 0.04;
}

.yd-account-stage {
  position: relative;
  z-index: 1;
  min-height: 100vh;
  display: flex;
  flex-direction: column;
  padding-top: 96px;
}

.yd-account-main {
  flex: 1;
  width: min(var(--yd-page-max), calc(100% - var(--yd-page-gutter) * 2));
  margin: 0 auto;
  padding: 12px 0 48px;
  box-sizing: border-box;
}

.yd-account-state {
  min-height: 52vh;
  display: grid;
  place-items: center;
}

.yd-state-card {
  width: min(440px, 100%);
  padding: 36px 28px;
  border-radius: 22px;
  background: var(--card);
  border: 1px solid var(--border);
  backdrop-filter: blur(16px);
  text-align: center;
}
.yd-state-card h1 {
  margin: 0 0 10px;
  font-size: 22px;
  color: var(--text);
}
.yd-state-card p {
  margin: 0 0 22px;
  font-size: 14px;
  color: var(--muted);
  line-height: 1.6;
}
.yd-state-primary {
  height: 40px;
  padding: 0 22px;
  border: 0;
  border-radius: 999px;
  background: linear-gradient(135deg, #2563eb, #4f46e5);
  color: #fff;
  font-size: 13.5px;
  font-weight: 600;
  cursor: pointer;
}
.yd-state-primary:hover { filter: brightness(1.06); }

.yd-account-footer {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 24px;
  padding: 20px 24px 28px;
  border-top: 1px solid var(--border);
  font-size: 12.5px;
  color: var(--muted);
}
.yd-account-footer a,
.yd-account-footer button {
  color: var(--muted);
  text-decoration: none;
  background: transparent;
  border: 0;
  font: inherit;
  cursor: pointer;
  padding: 0;
}
.yd-account-footer a:hover,
.yd-account-footer button:hover {
  color: var(--text);
}

@media (max-width: 720px) {
  .yd-shell { --yd-page-gutter: 16px; }
  .yd-account-stage { padding-top: 84px; }
  .yd-account-main { padding: 8px 0 36px; }
}
</style>
