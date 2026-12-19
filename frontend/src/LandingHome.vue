<script setup lang="ts">
// 作者：Lethe；创建日期：2026-12-11。
// 云舵官网首页：保持居中悬浮胶囊与极简克制美学，支持明暗主题切换、中英文切换、
// GitHub 星标实时同步、动态客户端下载、独立插件市场与云端账号体系。
import { computed, nextTick, onMounted, onUnmounted, ref } from 'vue'
import Icon from './Icon.vue'
import PlanAvatar from './PlanAvatar.vue'
import LandingPipelineStage from './LandingPipelineStage.vue'
import CloudAuthModal from './CloudAuthModal.vue'
import { desktopEnvironment } from './desktopDownload.mjs'
import { loadDesktopDownloads, type DesktopDownloadItem as DownloadItem } from './desktopDownloads'
import { themeWaveTransition } from './uiEffects'
import { formatStarCount, locale, messages, setLocale, toggleLocale } from './i18n'
import {
  navigateOfficial,
  officialGithubMeta,
  officialHomeTab,
  officialPluginsCount,
  officialTheme,
  officialUser,
  openOfficialAuth,
} from './officialState'

const props = defineProps<{ embeddedInShell?: boolean }>()
const emit = defineEmits<{ enterWeb: [] }>()

interface PublicPluginItem {
  id: string
  name: string
  version: string
  author: string
  description: string
  permissions: string[]
  releaseNotes?: string
  size: number
  publishedAt?: string
  downloadUrl?: string
  downloadUrls?: string[]
}

interface GithubMeta {
  repository: string
  url: string
  stars: number
  forks?: number
  license?: string
}

const t = computed(() => messages.value)
const theme = computed({
  get: () => (props.embeddedInShell ? officialTheme.value : localTheme.value),
  set: (v: 'dark' | 'light') => {
    if (props.embeddedInShell) officialTheme.value = v
    else localTheme.value = v
  },
})
const localTheme = ref<'dark' | 'light'>('dark')
const activeTab = computed({
  get: () => (props.embeddedInShell ? officialHomeTab.value : localActiveTab.value),
  set: (v: 'home' | 'plugins') => {
    if (props.embeddedInShell) officialHomeTab.value = v
    else localActiveTab.value = v
  },
})
const localActiveTab = ref<'home' | 'plugins'>('home')
const videoRef = ref<HTMLVideoElement | null>(null)
const videoStarted = ref(false)
const env = desktopEnvironment(navigator)
const items = ref<DownloadItem[]>([])
const loading = ref(true)
const error = ref('')

const plugins = ref<PublicPluginItem[]>([])
const pluginsLoading = ref(true)
const pluginsError = ref('')
const pluginChannel = ref<'stable' | 'beta'>('stable')
const pluginQuery = ref('')
const activePlugin = ref<PublicPluginItem | null>(null)

// GitHub 仓库与星标实时同步（默认 alove77580/opsdeck）
const githubMeta = computed(() => (props.embeddedInShell ? officialGithubMeta.value : localGithubMeta.value))
const localGithubMeta = ref<GithubMeta>({
  repository: 'alove77580/opsdeck',
  url: 'https://github.com/alove77580/opsdeck',
  stars: -1,
})
const starText = computed(() => formatStarCount(githubMeta.value.stars))

// 云端账号与商业化状态
const cloudInfo = ref<{
  cloudMode: boolean
  registrationEnabled: boolean
  smtpConfigured: boolean
  captchaProvider: 'builtin' | 'turnstile' | 'off'
  turnstileSiteKey: string
}>({
  cloudMode: false,
  registrationEnabled: false,
  smtpConfigured: false,
  captchaProvider: 'builtin',
  turnstileSiteKey: '',
})
const currentUser = ref<{ id: string; username: string; name?: string; email?: string; avatar?: string; plan?: string; isSuper?: boolean; role?: string } | null>(null)
const currentPlan = ref('free')
const authModalOpen = ref(false)
const authModalMode = ref<'login' | 'register' | 'reset'>('login')
const accountMenuOpen = ref(false)
const mobileMenuOpen = ref(false)
const accountMenuRef = ref<HTMLElement | null>(null)
const navWrapRef = ref<HTMLElement | null>(null)
const loggingOut = ref(false)

const planBadgeText = computed(() => {
  const map: Record<string, string> = { free: 'Free', pro: 'Pro', team: 'Team', enterprise: 'Enterprise' }
  return map[currentPlan.value] || currentPlan.value.toUpperCase()
})

function goAccountRoute(target: 'console' | 'admin') {
  if (props.embeddedInShell) {
    navigateOfficial(target)
    return
  }
  window.location.href = target === 'admin' ? '/admin' : '/console'
}

function openAuthModal(mode: 'login' | 'register' | 'reset' = 'login') {
  mobileMenuOpen.value = false
  if (props.embeddedInShell) {
    openOfficialAuth(mode)
    return
  }
  authModalMode.value = mode
  authModalOpen.value = true
}

async function loadGithubMeta() {
  try {
    const res = await fetch('/api/public/github-meta', { cache: 'no-store' })
    if (!res.ok) return
    const data = await res.json()
    if (data?.repository) {
      localGithubMeta.value = {
        repository: data.repository,
        url: data.url || `https://github.com/${data.repository}`,
        stars: typeof data.stars === 'number' ? data.stars : -1,
        forks: data.forks,
        license: data.license,
      }
    }
  } catch { /* 静默忽略 GitHub 元数据拉取失败 */ }
}

async function loadCloudAndAccount() {
  try {
    const res = await fetch('/api/cloud/public-info', { cache: 'no-store' })
    if (res.ok) {
      const data = await res.json()
      cloudInfo.value = {
        cloudMode: Boolean(data.cloudMode),
        registrationEnabled: Boolean(data.registrationEnabled),
        smtpConfigured: Boolean(data.smtpConfigured),
        captchaProvider: (data.captchaProvider === 'turnstile' || data.captchaProvider === 'off') ? data.captchaProvider : 'builtin',
        turnstileSiteKey: typeof data.turnstileSiteKey === 'string' ? data.turnstileSiteKey : '',
      }
    }
  } catch { /* 静默忽略公开信息加载失败 */ }
  try {
    const meRes = await fetch('/api/me', { cache: 'no-store' })
    if (!meRes.ok) {
      currentUser.value = null
      currentPlan.value = 'free'
      return
    }
    currentUser.value = await meRes.json()
    currentPlan.value = currentUser.value?.plan || 'free'
    const subRes = await fetch('/api/account/subscription', { cache: 'no-store' })
    if (subRes.ok) {
      const subData = await subRes.json()
      currentPlan.value = subData?.subscription?.plan || currentPlan.value || 'free'
    }
  } catch {
    currentUser.value = null
  }
}

async function handleAuthSuccess(payload: { mode: 'login' | 'register' | 'reset' }) {
  if (payload.mode === 'login' || payload.mode === 'register') {
    await loadCloudAndAccount()
  }
}

async function logoutAccount() {
  if (loggingOut.value) return
  loggingOut.value = true
  try {
    await fetch('/api/logout', {
      method: 'POST',
      headers: { 'X-AutoShip-Request': '1' },
    })
  } catch { /* 忽略网络异常，强制清空前端态 */ }
  finally {
    currentUser.value = null
    currentPlan.value = 'free'
    accountMenuOpen.value = false
    mobileMenuOpen.value = false
    loggingOut.value = false
  }
}

function handleDocumentClick(e: MouseEvent) {
  const target = e.target as Node | null
  if (accountMenuOpen.value && accountMenuRef.value && target && !accountMenuRef.value.contains(target)) {
    accountMenuOpen.value = false
  }
  if (mobileMenuOpen.value && navWrapRef.value && target && !navWrapRef.value.contains(target)) {
    mobileMenuOpen.value = false
  }
}

const preferredPlatform = computed<'windows' | 'mac'>(() => (env.platform === 'mac' ? 'mac' : 'windows'))
const primaryDownload = computed(() =>
  items.value.find(item => item.platform === preferredPlatform.value && item.available)
  || items.value.find(item => item.available)
  || null
)
const windowsDownload = computed(() => items.value.find(item => item.platform === 'windows'))
const macDownload = computed(() => items.value.find(item => item.platform === 'mac'))
const latestVersion = computed(() => primaryDownload.value?.version || windowsDownload.value?.version || macDownload.value?.version || '')

const filteredPlugins = computed(() => {
  const kw = pluginQuery.value.trim().toLowerCase()
  if (!kw) return plugins.value
  return plugins.value.filter(item =>
    `${item.name} ${item.id} ${item.description} ${item.author}`.toLowerCase().includes(kw)
  )
})

function formatSize(bytes?: number) {
  if (!bytes || bytes <= 0) return '—'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

function toggleTheme(event?: MouseEvent) {
  const next = theme.value === 'dark' ? 'light' : 'dark'
  themeWaveTransition(event, () => {
    theme.value = next
    try { localStorage.setItem('opsdeck.landing.theme', theme.value) } catch { /* 忽略存储异常 */ }
  })
}

function playShowcaseVideo() {
  videoStarted.value = true
  void videoRef.value?.play().catch(() => { /* 用户交互播放异常时保留原生控件可点 */ })
}

function syncTabFromHash() {
  activeTab.value = location.hash === '#plugins' || location.pathname === '/plugins' ? 'plugins' : 'home'
}

function openTab(tab: 'home' | 'plugins', anchor?: string) {
  mobileMenuOpen.value = false
  activeTab.value = tab
  if (tab === 'plugins') {
    if (location.hash !== '#plugins') history.replaceState(null, '', '#plugins')
    window.scrollTo({ top: 0, behavior: 'smooth' })
    return
  }
  const nextHash = anchor ? `#${anchor}` : ''
  if (location.hash !== nextHash) history.replaceState(null, '', nextHash || location.pathname)
  void nextTick(() => {
    if (anchor) {
      document.getElementById(anchor)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    } else {
      window.scrollTo({ top: 0, behavior: 'smooth' })
    }
  })
}

async function loadDownloads() {
  loading.value = true
  error.value = ''
  try {
    items.value = await loadDesktopDownloads()
  } catch {
    error.value = t.value.downloads.error
    items.value = []
  } finally {
    loading.value = false
  }
}

async function loadPlugins() {
  pluginsLoading.value = true
  pluginsError.value = ''
  try {
    const res = await fetch(`/api/plugin-market/catalog?channel=${pluginChannel.value}`, { cache: 'no-store' })
    if (!res.ok) throw new Error('catalog-error')
    const data = await res.json()
    plugins.value = Array.isArray(data?.plugins) ? data.plugins : []
    officialPluginsCount.value = plugins.value.length
  } catch {
    pluginsError.value = t.value.plugins.error
    plugins.value = []
  } finally {
    pluginsLoading.value = false
  }
}

function switchPluginChannel(next: 'stable' | 'beta') {
  if (pluginChannel.value === next) return
  pluginChannel.value = next
  void loadPlugins()
}

onMounted(() => {
  if (!props.embeddedInShell) {
    try {
      const saved = localStorage.getItem('opsdeck.landing.theme') || localStorage.getItem('yunduo-landing-theme')
      if (saved === 'light' || saved === 'dark') theme.value = saved
    } catch { /* 忽略存储异常 */ }
    void loadCloudAndAccount()
    void loadGithubMeta()
  }
  syncTabFromHash()
  window.addEventListener('hashchange', syncTabFromHash)
  document.addEventListener('click', handleDocumentClick)
  void loadDownloads()
  void loadPlugins()
})

onUnmounted(() => {
  window.removeEventListener('hashchange', syncTabFromHash)
  document.removeEventListener('click', handleDocumentClick)
})
</script>

<template>
  <div class="yd-landing" :class="{ 'in-shell': embeddedInShell }" :data-theme="theme">
    <div v-if="!embeddedInShell" class="yd-bg" aria-hidden="true">
      <div class="yd-blob b1"></div>
      <div class="yd-blob b2"></div>
      <div class="yd-blob b3"></div>
      <div class="yd-grain"></div>
    </div>

    <!-- 居中悬浮毛玻璃胶囊导航（壳层模式下由 OfficialNavbar 全局托管，避免重复渲染） -->
    <header v-if="!embeddedInShell" ref="navWrapRef" class="yd-nav-wrap" @keydown.esc="accountMenuOpen = false; mobileMenuOpen = false">
      <nav class="yd-nav" :aria-label="t.nav.aria">
        <a class="yd-brand" href="#top" @click.prevent="openTab('home')">
          <span class="yd-brand-dot"><Icon name="compass" :size="15" /></span>
          <strong>{{ t.brand }}</strong>
        </a>

        <div class="yd-nav-links">
          <a href="#top" :class="{ active: activeTab === 'home' }" @click.prevent="openTab('home')">{{ t.nav.home }}</a>
          <a href="#features" @click.prevent="openTab('home', 'features')">{{ t.nav.features }}</a>
          <a href="#downloads" @click.prevent="openTab('home', 'downloads')">{{ t.nav.downloads }}</a>
          <button
            type="button"
            class="yd-nav-tab"
            :class="{ active: activeTab === 'plugins' }"
            @click="openTab('plugins')"
          >
            <span>{{ t.nav.plugins }}</span>
            <em v-if="plugins.length" class="yd-nav-count">{{ plugins.length }}</em>
          </button>
        </div>

        <span class="yd-nav-divider" aria-hidden="true"></span>

        <div class="yd-nav-utils">
          <!-- GitHub 星标实时徽章 -->
          <a
            class="yd-gh-pill"
            :href="githubMeta.url"
            target="_blank"
            rel="noopener noreferrer"
            :aria-label="t.nav.githubStar"
            :title="`${githubMeta.repository}${starText ? ` ★ ${starText}` : ''}`"
          >
            <Icon name="github" :size="14" />
            <template v-if="starText">
              <Icon name="star" :size="12" class="yd-star-icon" />
              <span class="yd-star-num">{{ starText }}</span>
            </template>
          </a>

          <!-- 中英文切换 -->
          <button
            type="button"
            class="yd-lang-btn"
            :aria-label="t.nav.switchLang"
            :title="t.nav.switchLang"
            @click="toggleLocale"
          >
            <span>{{ t.nav.langShort }}</span>
          </button>

          <!-- 明暗主题切换（已修复为太阳/新月图标） -->
          <button
            type="button"
            class="yd-theme-btn"
            :aria-label="theme === 'dark' ? t.nav.themeToLight : t.nav.themeToDark"
            :title="theme === 'dark' ? t.nav.themeToLight : t.nav.themeToDark"
            @click="toggleTheme($event)"
          >
            <Icon :name="theme === 'dark' ? 'sun' : 'moon'" :size="15" class="yd-theme-icon" />
          </button>

          <!-- 已登录：优化后的下拉触发器 + 含退出的完整菜单 + 进入工作台 -->
          <template v-if="currentUser">
            <div ref="accountMenuRef" class="yd-account-menu">
              <button
                type="button"
                class="yd-nav-user"
                :class="{ open: accountMenuOpen }"
                :data-plan="currentPlan"
                aria-haspopup="menu"
                :aria-expanded="accountMenuOpen"
                @click.stop="accountMenuOpen = !accountMenuOpen"
              >
                <PlanAvatar
                  :avatar="currentUser.avatar"
                  :name="currentUser.name || currentUser.username"
                  :plan="currentPlan"
                  :size="24"
                />
                <span class="yd-user-name">{{ currentUser.name || currentUser.username }}</span>
                <span v-if="currentPlan !== 'free'" class="yd-nav-plan-chip" :data-plan="currentPlan">{{ planBadgeText }}</span>
                <Icon name="chevron-down" :size="14" class="yd-chevron-icon" />
              </button>
              <div v-if="accountMenuOpen" class="yd-account-dropdown" :data-plan="currentPlan" role="menu">
                <div class="yd-account-summary" :data-plan="currentPlan">
                  <PlanAvatar
                    :avatar="currentUser.avatar"
                    :name="currentUser.name || currentUser.username"
                    :plan="currentPlan"
                    :size="36"
                    show-badge
                  />
                  <div class="yd-account-summary-meta">
                    <strong>{{ currentUser.name || currentUser.username }}</strong>
                    <span class="yd-account-plan">
                      <i class="yd-plan-tag" :data-plan="currentPlan">{{ planBadgeText }}</i>
                      <span>{{ currentUser.email || t.nav.myAccount }}</span>
                    </span>
                  </div>
                </div>
                <a href="/console" role="menuitem">
                  <Icon name="user" :size="14" />
                  <span>{{ t.nav.console }}</span>
                </a>
                <a v-if="currentUser.isSuper || currentUser.role === 'admin'" href="/admin" role="menuitem" class="yd-nav-admin-link">
                  <Icon name="shield" :size="14" />
                  <span>{{ t.nav.admin }}</span>
                </a>
                <div class="yd-dropdown-sep" role="separator"></div>
                <button type="button" class="yd-dropdown-logout" role="menuitem" :disabled="loggingOut" @click="logoutAccount">
                  <Icon name="logout" :size="14" />
                  <span>{{ t.nav.logout }}</span>
                </button>
              </div>
            </div>
            <a href="/web" class="yd-nav-cta" @click.prevent="emit('enterWeb')">
              <span>{{ t.nav.enterWorkbench }}</span>
              <Icon name="arrow" :size="13" />
            </a>
          </template>

          <!-- 未登录：右上角仅保留单一【登录 / 注册】按钮 -->
          <template v-else>
            <button type="button" class="yd-nav-cta" @click="openAuthModal('login')">
              <span>{{ cloudInfo.registrationEnabled ? t.nav.loginRegister : t.nav.loginOnly }}</span>
              <Icon name="arrow" :size="13" />
            </button>
          </template>

          <!-- 移动端折叠按钮 -->
          <button
            type="button"
            class="yd-mobile-toggle"
            :aria-label="mobileMenuOpen ? t.nav.menuClose : t.nav.menuOpen"
            :aria-expanded="mobileMenuOpen"
            @click="mobileMenuOpen = !mobileMenuOpen"
          >
            <Icon :name="mobileMenuOpen ? 'close' : 'menu'" :size="16" />
          </button>
        </div>
      </nav>

      <!-- 移动端抽屉菜单 -->
      <div v-if="mobileMenuOpen" class="yd-mobile-drawer">
        <a href="#top" :class="{ active: activeTab === 'home' }" @click.prevent="openTab('home')">{{ t.nav.home }}</a>
        <a href="#features" @click.prevent="openTab('home', 'features')">{{ t.nav.features }}</a>
        <a href="#downloads" @click.prevent="openTab('home', 'downloads')">{{ t.nav.downloads }}</a>
        <button type="button" :class="{ active: activeTab === 'plugins' }" @click="openTab('plugins')">
          <span>{{ t.nav.plugins }}</span>
          <em v-if="plugins.length" class="yd-nav-count">{{ plugins.length }}</em>
        </button>
        <a :href="githubMeta.url" target="_blank" rel="noopener noreferrer">
          <Icon name="github" :size="14" />
          <span>GitHub{{ starText ? ` ★ ${starText}` : '' }}</span>
        </a>
        <template v-if="currentUser">
          <a href="/console">{{ t.nav.console }}</a>
          <a v-if="currentUser.isSuper || currentUser.role === 'admin'" href="/admin">{{ t.nav.admin }}</a>
          <a href="/web" @click.prevent="mobileMenuOpen = false; emit('enterWeb')">{{ t.nav.enterWorkbench }}</a>
          <button type="button" class="yd-drawer-danger" @click="logoutAccount">{{ t.nav.logout }}</button>
        </template>
        <template v-else>
          <button type="button" class="yd-drawer-primary" @click="openAuthModal('login')">
            <span>{{ cloudInfo.registrationEnabled ? t.nav.loginRegister : t.nav.loginOnly }}</span>
            <Icon name="arrow" :size="13" />
          </button>
        </template>
      </div>
    </header>

    <main id="top" class="yd-container">
      <template v-if="activeTab === 'home'">
        <!-- 首屏 Hero + 宣传视频（默认不自动播放） -->
        <section class="yd-hero">
          <div class="yd-hero-grid">
            <div class="yd-hero-copy">
              <a
                class="yd-badge yd-badge-link"
                href="#downloads"
                @click.prevent="openTab('home', 'downloads')"
              >
                <i class="yd-pulse"></i>
                <span v-if="latestVersion">v{{ latestVersion }} · {{ t.hero.releaseLatest }}</span>
                <span v-else>{{ t.hero.badgeDefault }}</span>
                <Icon name="arrow" :size="12" />
              </a>
              <h1>
                {{ t.hero.titleLine1 }}<br>
                <span class="yd-hero-accent">{{ t.hero.titleLine2 }}</span>
              </h1>
              <p class="yd-lead">{{ t.hero.lead }}</p>

              <div class="yd-cta-group">
                <a
                  v-if="primaryDownload?.available"
                  class="yd-btn-primary"
                  :href="primaryDownload.url"
                  download
                >
                  <Icon name="download" :size="16" />
                  <span>
                    {{ t.hero.downloadFor.replace('{platform}', primaryDownload.platform === 'mac' ? 'macOS' : 'Windows') }}
                    <small v-if="primaryDownload.version">v{{ primaryDownload.version }} · {{ formatSize(primaryDownload.size) }}</small>
                  </span>
                </a>
                <a v-else class="yd-btn-primary" href="#downloads" @click.prevent="openTab('home', 'downloads')">
                  <Icon name="download" :size="16" />
                  <span>{{ t.hero.viewDownloads }}</span>
                </a>
                <a class="yd-btn-ghost" href="/web" @click.prevent="emit('enterWeb')">
                  <Icon name="globe" :size="15" />
                  <span>{{ t.hero.enterWeb }}</span>
                </a>
              </div>

              <div class="yd-detected-tip">
                <span>{{ t.hero.detectedPrefix }}<strong>{{ preferredPlatform === 'mac' ? 'macOS' : 'Windows' }}</strong></span>
                <span class="yd-sep">·</span>
                <a href="#downloads" @click.prevent="openTab('home', 'downloads')">Windows / macOS</a>
                <span class="yd-sep">·</span>
                <a href="/web" @click.prevent="emit('enterWeb')">{{ t.hero.webPlatform }}</a>
              </div>
            </div>

            <div id="showcase" class="yd-video-card">
              <div class="yd-video-bar">
                <span class="yd-win-dots"><i></i><i></i><i></i></span>
                <span class="yd-video-title">{{ t.hero.videoTitle }}</span>
              </div>
              <div class="yd-video-frame">
                <video
                  ref="videoRef"
                  src="/media/yunduo-intro.webm"
                  controls
                  playsinline
                  preload="metadata"
                  @play="videoStarted = true"
                ></video>
                <button
                  v-if="!videoStarted"
                  type="button"
                  class="yd-video-cover"
                  :aria-label="t.hero.videoPlayAria"
                  @click="playShowcaseVideo"
                >
                  <span class="yd-video-play-btn" aria-hidden="true">
                    <svg viewBox="0 0 24 24" width="24" height="24" fill="currentColor"><path d="M8 5.14v14l11-7-11-7z" /></svg>
                  </span>
                  <strong>{{ t.hero.videoPlayTitle }}</strong>
                  <small>{{ t.hero.videoPlaySub }}</small>
                </button>
              </div>
            </div>
          </div>

          <!-- 轻量信任指标条 -->
          <div class="yd-trust-strip" role="list">
            <div class="yd-trust-item" role="listitem">
              <strong>Windows / macOS</strong>
              <span>{{ t.hero.trustPlatforms }}</span>
            </div>
            <span class="yd-trust-sep" aria-hidden="true"></span>
            <div class="yd-trust-item" role="listitem">
              <strong>{{ githubMeta.license || 'MIT' }}</strong>
              <span>{{ t.hero.trustLicense }}</span>
            </div>
            <span class="yd-trust-sep" aria-hidden="true"></span>
            <div class="yd-trust-item" role="listitem">
              <strong>{{ (!pluginsLoading && !pluginsError) ? plugins.length : '—' }}</strong>
              <span>{{ t.hero.trustPlugins }}</span>
            </div>
            <template v-if="starText">
              <span class="yd-trust-sep" aria-hidden="true"></span>
              <div class="yd-trust-item" role="listitem">
                <strong>★ {{ starText }}</strong>
                <span>{{ t.hero.trustStars }}</span>
              </div>
            </template>
            <span class="yd-trust-sep" aria-hidden="true"></span>
            <div class="yd-trust-item" role="listitem">
              <strong>{{ t.hero.trustRollbackVal }}</strong>
              <span>{{ t.hero.trustRollback }}</span>
            </div>
          </div>
        </section>

        <!-- 云舵像素吞吐流水线动画 -->
        <LandingPipelineStage :theme="theme" />

        <!-- 核心能力 -->
        <section id="features" class="yd-section">
          <div class="yd-section-head">
            <h2>{{ t.features.title }} <span>/ CAPABILITIES</span></h2>
            <p>{{ t.features.sub }}</p>
          </div>
          <div class="yd-feature-grid">
            <article v-for="item in t.features.items" :key="item.index" class="yd-card yd-feature-card">
              <div class="yd-feature-top">
                <span class="yd-feature-icon"><Icon :name="item.icon" :size="18" /></span>
                <span class="yd-mono-index">{{ item.index }}</span>
              </div>
              <h3>{{ item.title }}</h3>
              <p>{{ item.desc }}</p>
              <button
                v-if="item.index === '05'"
                type="button"
                class="yd-feature-link"
                @click="openTab('plugins')"
              >
                <span>{{ t.features.goPlugins }}</span>
                <Icon name="arrow" :size="13" />
              </button>
            </article>
          </div>
        </section>

        <!-- 客户端实时下载 -->
        <section id="downloads" class="yd-section">
          <div class="yd-section-head">
            <h2>{{ t.downloads.title }} <span>/ DOWNLOAD</span></h2>
            <p>{{ t.downloads.sub }}</p>
          </div>

          <p v-if="loading" class="yd-status">{{ t.downloads.loading }}</p>
          <p v-else-if="error" class="yd-status">{{ error }}</p>

          <div class="yd-dl-grid">
            <article class="yd-card yd-dl-card" :class="{ recommended: preferredPlatform === 'windows' }">
              <div class="yd-dl-top">
                <div>
                  <span class="yd-dl-label">{{ t.downloads.winLabel }}</span>
                  <h3>{{ t.downloads.winTitle }}</h3>
                </div>
                <span v-if="windowsDownload?.version" class="yd-ver-badge">v{{ windowsDownload.version }}</span>
              </div>
              <p class="yd-dl-desc">{{ t.downloads.winDesc }}</p>
              <div class="yd-dl-meta">
                <span v-if="windowsDownload?.available">{{ t.downloads.fileSize }}{{ formatSize(windowsDownload.size) }}</span>
                <span v-else>{{ t.downloads.winNone }}</span>
                <span v-if="preferredPlatform === 'windows'" class="yd-rec-tag">{{ t.downloads.recommended }}</span>
              </div>
              <a
                v-if="windowsDownload?.available"
                class="yd-btn-primary yd-dl-btn"
                :href="windowsDownload.url"
                download
              >
                <Icon name="download" :size="15" />
                <span>{{ t.downloads.winBtn }}</span>
              </a>
              <button v-else type="button" class="yd-btn-ghost yd-dl-btn" disabled>{{ t.downloads.unavailable }}</button>
              <div v-if="windowsDownload?.downloadUrls?.length" class="yd-download-lines">
                <a v-for="(address, index) in windowsDownload.downloadUrls.slice(1)" :key="address" :href="address" rel="noopener noreferrer">
                  {{ index === (windowsDownload.downloadUrls.length - 2) ? t.downloads.githubDirect : `${t.downloads.mirrorLine} ${index + 1}` }}
                </a>
              </div>
            </article>

            <article class="yd-card yd-dl-card" :class="{ recommended: preferredPlatform === 'mac' }">
              <div class="yd-dl-top">
                <div>
                  <span class="yd-dl-label">{{ t.downloads.macLabel }}</span>
                  <h3>{{ t.downloads.macTitle }}</h3>
                </div>
                <span v-if="macDownload?.version" class="yd-ver-badge">v{{ macDownload.version }}</span>
              </div>
              <p class="yd-dl-desc">{{ t.downloads.macDesc }}</p>
              <div class="yd-dl-meta">
                <span v-if="macDownload?.available">{{ t.downloads.fileSize }}{{ formatSize(macDownload.size) }}</span>
                <span v-else>{{ t.downloads.macNone }}</span>
                <span v-if="preferredPlatform === 'mac'" class="yd-rec-tag">{{ t.downloads.recommended }}</span>
              </div>
              <a
                v-if="macDownload?.available"
                class="yd-btn-primary yd-dl-btn"
                :href="macDownload.url"
                download
              >
                <Icon name="download" :size="15" />
                <span>{{ t.downloads.macBtn }}</span>
              </a>
              <button v-else type="button" class="yd-btn-ghost yd-dl-btn" disabled>{{ t.downloads.unavailable }}</button>
              <div v-if="macDownload?.downloadUrls?.length" class="yd-download-lines">
                <a v-for="(address, index) in macDownload.downloadUrls.slice(1)" :key="address" :href="address" rel="noopener noreferrer">
                  {{ index === (macDownload.downloadUrls.length - 2) ? t.downloads.githubDirect : `${t.downloads.mirrorLine} ${index + 1}` }}
                </a>
              </div>
            </article>
          </div>
        </section>

        <!-- 开源与生态收尾区（吸收 kettu.sh 开源社区区块思路，保持云舵克制卡片风格） -->
        <section class="yd-section yd-community-section">
          <div class="yd-card yd-community-card">
            <div class="yd-community-copy">
              <span class="yd-community-eyebrow">{{ t.community.eyebrow }}</span>
              <h2>{{ t.community.title }}</h2>
              <p>{{ t.community.desc }}</p>
            </div>
            <div class="yd-community-actions">
              <a
                class="yd-btn-primary"
                :href="githubMeta.url"
                target="_blank"
                rel="noopener noreferrer"
              >
                <Icon name="github" :size="16" />
                <span>{{ t.community.starBtn }}</span>
                <span v-if="starText" class="yd-btn-star-chip">★ {{ starText }}</span>
              </a>
              <button type="button" class="yd-btn-ghost" @click="openTab('plugins')">
                <Icon name="package" :size="15" />
                <span>{{ t.community.pluginsBtn }}</span>
              </button>
              <a class="yd-btn-ghost" href="/web" @click.prevent="emit('enterWeb')">
                <Icon name="globe" :size="15" />
                <span>{{ t.community.webBtn }}</span>
              </a>
            </div>
          </div>
        </section>
      </template>

      <!-- 独立插件市场页面 -->
      <section v-else id="plugins" class="yd-plugins-page">
        <div class="yd-plugins-hero">
          <button type="button" class="yd-back-home" @click="openTab('home')">
            <Icon name="arrow" :size="13" class="yd-back-icon" />
            <span>{{ t.plugins.backHome }}</span>
          </button>
          <div class="yd-section-head yd-section-head-row">
            <div>
              <h1>{{ t.plugins.title }} <span>/ PLUGIN MARKETPLACE</span></h1>
              <p>{{ t.plugins.sub }}</p>
            </div>
            <div class="yd-plugin-controls">
              <div class="yd-search-box">
                <Icon name="search" :size="14" />
                <input
                  v-model="pluginQuery"
                  type="search"
                  :placeholder="t.plugins.searchPlaceholder"
                  :aria-label="t.plugins.searchAria"
                >
              </div>
              <div class="yd-seg" role="tablist" :aria-label="t.plugins.channelAria">
                <button type="button" :class="{ active: pluginChannel === 'stable' }" @click="switchPluginChannel('stable')">{{ t.plugins.stable }}</button>
                <button type="button" :class="{ active: pluginChannel === 'beta' }" @click="switchPluginChannel('beta')">{{ t.plugins.beta }}</button>
              </div>
            </div>
          </div>
          <div class="yd-plugins-stats">
            <span>{{ t.plugins.currentChannel }} <strong>{{ pluginChannel === 'stable' ? t.plugins.stable : t.plugins.beta }}</strong></span>
            <span>·</span>
            <span>{{ t.plugins.totalPrefix }} <strong>{{ plugins.length }}</strong> {{ t.plugins.totalSuffix }}</span>
            <span v-if="pluginQuery.trim()">· {{ t.plugins.matchedPrefix }} <strong>{{ filteredPlugins.length }}</strong> {{ t.plugins.matchedSuffix }}</span>
          </div>
        </div>

        <p v-if="pluginsLoading" class="yd-status">{{ t.plugins.loading }}</p>
        <p v-else-if="pluginsError" class="yd-status">{{ pluginsError }}</p>
        <div v-else-if="filteredPlugins.length" class="yd-plugin-grid">
          <article
            v-for="plugin in filteredPlugins"
            :key="plugin.id"
            class="yd-card yd-plugin-card"
            @click="activePlugin = plugin"
          >
            <div class="yd-plugin-head">
              <span class="yd-plugin-avatar">{{ (plugin.name || plugin.id).slice(0, 1) }}</span>
              <div class="yd-plugin-title">
                <strong>{{ plugin.name || plugin.id }}</strong>
                <small>{{ plugin.id }}</small>
              </div>
              <span class="yd-ver-badge">v{{ plugin.version }}</span>
            </div>
            <p class="yd-plugin-desc">{{ plugin.description || t.plugins.noDesc }}</p>
            <div class="yd-plugin-foot">
              <span class="yd-plugin-meta">{{ t.plugins.sizePrefix }} {{ formatSize(plugin.size) }} · {{ plugin.author || t.plugins.officialAuthor }}</span>
              <button type="button" class="yd-link-btn" @click.stop="activePlugin = plugin">{{ t.plugins.detailBtn }}</button>
            </div>
          </article>
        </div>
        <p v-else class="yd-status">
          {{ pluginQuery.trim() ? t.plugins.emptySearch : t.plugins.emptyChannel }}
        </p>
      </section>
    </main>

    <!-- 多列结构化页脚（参考 kettu.sh 分组与底部语言切换，延续云舵克制风格） -->
    <footer class="yd-footer">
      <div class="yd-container">
        <div class="yd-footer-grid">
          <div class="yd-footer-brand">
            <div class="yd-footer-brand-head">
              <span class="yd-brand-dot"><Icon name="compass" :size="14" /></span>
              <strong>{{ t.brand }}</strong>
              <span v-if="latestVersion" class="yd-footer-ver">v{{ latestVersion }}</span>
            </div>
            <p>{{ t.footer.tagline }}</p>
            <div class="yd-footer-badges">
              <span v-if="githubMeta.license" class="yd-footer-chip">{{ githubMeta.license }}</span>
              <a :href="githubMeta.url" target="_blank" rel="noopener noreferrer" class="yd-footer-chip yd-footer-chip-link">
                <Icon name="github" :size="12" />
                <span>{{ githubMeta.repository }}</span>
                <template v-if="starText"> · ★ {{ starText }}</template>
              </a>
            </div>
          </div>

          <div class="yd-footer-col">
            <h4>{{ t.footer.colProduct }}</h4>
            <a href="#downloads" @click.prevent="openTab('home', 'downloads')">{{ t.footer.linkDownload }}</a>
            <a href="#features" @click.prevent="openTab('home', 'features')">{{ t.footer.linkFeatures }}</a>
            <a href="#plugins" @click.prevent="openTab('plugins')">{{ t.footer.linkPlugins }}</a>
            <a href="/web" @click.prevent="emit('enterWeb')">{{ t.footer.linkWeb }}</a>
          </div>

          <div class="yd-footer-col">
            <h4>{{ t.footer.colResources }}</h4>
            <a :href="githubMeta.url" target="_blank" rel="noopener noreferrer">{{ t.footer.linkGithub }}</a>
            <a :href="`${githubMeta.url}/issues`" target="_blank" rel="noopener noreferrer">{{ t.footer.linkIssues }}</a>
            <a href="https://github.com/alove77580/opsdeck" target="_blank" rel="noopener noreferrer">{{ t.footer.linkSite }}</a>
          </div>

          <div class="yd-footer-col">
            <h4>{{ t.footer.colAccount }}</h4>
            <a v-if="!(embeddedInShell ? officialUser : currentUser)" href="#login" @click.prevent="openAuthModal('login')">{{ t.footer.linkLogin }}</a>
            <a href="/console" @click.prevent="goAccountRoute('console')">{{ t.footer.linkConsole }}</a>
            <a
              v-if="(embeddedInShell ? officialUser : currentUser) && ((embeddedInShell ? officialUser : currentUser)?.isSuper || (embeddedInShell ? officialUser : currentUser)?.role === 'admin')"
              href="/admin"
              @click.prevent="goAccountRoute('admin')"
            >{{ t.footer.linkAdmin }}</a>
          </div>
        </div>

        <div class="yd-footer-bottom">
          <span>© 2026 {{ t.brand }} · {{ t.footer.author }}</span>
          <div class="yd-footer-locale">
            <button type="button" :class="{ active: locale === 'zh-CN' }" @click="setLocale('zh-CN')">简体中文</button>
            <span>·</span>
            <button type="button" :class="{ active: locale === 'en-US' }" @click="setLocale('en-US')">English</button>
          </div>
        </div>
      </div>
    </footer>

    <!-- 插件详情弹窗 -->
    <div v-if="activePlugin" class="yd-modal-backdrop" @click.self="activePlugin = null">
      <section class="yd-modal" role="dialog" aria-modal="true" aria-labelledby="yd-plugin-modal-title">
        <header class="yd-modal-head">
          <div>
            <span class="yd-ver-badge">v{{ activePlugin.version }}</span>
            <h3 id="yd-plugin-modal-title">{{ activePlugin.name || activePlugin.id }}</h3>
          </div>
          <button type="button" class="yd-modal-close" :aria-label="t.plugins.modalClose" @click="activePlugin = null">×</button>
        </header>
        <p class="yd-modal-desc">{{ activePlugin.description || t.plugins.modalNoDesc }}</p>
        <dl class="yd-modal-meta">
          <div><dt>{{ t.plugins.metaId }}</dt><dd>{{ activePlugin.id }}</dd></div>
          <div><dt>{{ t.plugins.metaVer }}</dt><dd>v{{ activePlugin.version }}</dd></div>
          <div><dt>{{ t.plugins.metaSize }}</dt><dd>{{ formatSize(activePlugin.size) }}</dd></div>
          <div><dt>{{ t.plugins.metaAuthor }}</dt><dd>{{ activePlugin.author || t.plugins.officialAuthor }}</dd></div>
          <div>
            <dt>{{ t.plugins.metaPerms }}</dt>
            <dd>{{ activePlugin.permissions.length ? activePlugin.permissions.map(p => t.plugins.permissions[p] || p).join('、') : t.plugins.metaBasicRead }}</dd>
          </div>
        </dl>
        <div v-if="activePlugin.releaseNotes" class="yd-modal-notes">
          <strong>{{ t.plugins.releaseNotes }}</strong>
          <p>{{ activePlugin.releaseNotes }}</p>
        </div>
        <footer class="yd-modal-foot">
          <span class="yd-modal-hint">{{ t.plugins.installHint }}</span>
          <a v-if="activePlugin.downloadUrl" class="yd-btn-ghost" :href="activePlugin.downloadUrl" download>{{ t.plugins.downloadPkg }}</a>
          <button type="button" class="yd-btn-primary" @click="activePlugin = null">{{ t.plugins.gotIt }}</button>
        </footer>
      </section>
    </div>

    <CloudAuthModal
      v-if="!embeddedInShell"
      :open="authModalOpen"
      :initial-mode="authModalMode"
      :registration-enabled="cloudInfo.registrationEnabled"
      :smtp-configured="cloudInfo.smtpConfigured"
      :captcha-provider="cloudInfo.captchaProvider"
      :turnstile-site-key="cloudInfo.turnstileSiteKey"
      :theme="theme"
      @close="authModalOpen = false"
      @success="handleAuthSuccess"
    />
  </div>
</template>

<style scoped>
.yd-download-lines { display: flex; flex-wrap: wrap; gap: 16px; margin-top: 12px; font-size: 12px; color: var(--muted); }
.yd-download-lines a { color: inherit; text-decoration: none; }
.yd-download-lines a:hover { color: var(--text); text-decoration: underline; }

.yd-landing {
  --bg: #0d0f14;
  --bg-soft: #141821;
  --card: rgba(255, 255, 255, 0.035);
  --card-hover: rgba(255, 255, 255, 0.065);
  --border: rgba(255, 255, 255, 0.09);
  --text: #e8eaf0;
  --muted: #9097a8;
  --accent: #8fb3ff;
  --accent-2: #b59cff;
  --accent-3: #7fd6c2;
  --shadow: 0 12px 42px -14px rgba(0, 0, 0, 0.55);
  --radius: 18px;
  --ease: cubic-bezier(0.22, 1, 0.36, 1);
  --mono: "JetBrains Mono", "Cascadia Code", Consolas, ui-monospace, monospace;

  --yd-page-gutter: 24px;
  --yd-page-max: 1320px;

  min-height: 100vh;
  background: var(--bg);
  color: var(--text);
  position: relative;
  overflow-x: clip;
  transition: background-color 0.45s var(--ease), color 0.45s var(--ease);
}
@media (min-width: 1441px) {
  .yd-landing {
    --yd-page-gutter: 32px;
    --yd-page-max: 1440px;
  }
}
@media (min-width: 1920px) {
  .yd-landing {
    --yd-page-gutter: 48px;
    --yd-page-max: 1560px;
  }
}
.yd-landing.in-shell {
  background: transparent;
}

.yd-landing[data-theme="light"] {
  --bg: #f7f7f4;
  --bg-soft: #efefea;
  --card: rgba(255, 255, 255, 0.72);
  --card-hover: rgba(255, 255, 255, 0.96);
  --border: rgba(20, 24, 33, 0.09);
  --text: #1a1d24;
  --muted: #646b7a;
  --accent: #3d6fe0;
  --accent-2: #7a5ae0;
  --accent-3: #1f9c83;
  --shadow: 0 12px 36px -16px rgba(30, 40, 60, 0.16);
}

.yd-bg {
  position: fixed;
  inset: 0;
  z-index: 0;
  overflow: hidden;
  pointer-events: none;
}

.yd-blob {
  position: absolute;
  border-radius: 50%;
  filter: blur(92px);
  opacity: 0.2;
}
.yd-landing[data-theme="light"] .yd-blob { opacity: 0.24; }
.yd-blob.b1 { width: 520px; height: 520px; background: var(--accent); top: -150px; left: -120px; }
.yd-blob.b2 { width: 440px; height: 440px; background: var(--accent-2); top: 32%; right: -140px; }
.yd-blob.b3 { width: 400px; height: 400px; background: var(--accent-3); bottom: -160px; left: 28%; }
.yd-grain {
  position: absolute;
  inset: 0;
  opacity: 0.03;
  background-image: radial-gradient(currentColor 1px, transparent 1px);
  background-size: 3px 3px;
}

/* 居中悬浮胶囊导航 */
.yd-nav-wrap {
  position: fixed;
  top: 16px;
  left: 0;
  right: 0;
  z-index: 40;
  display: flex;
  flex-direction: column;
  align-items: center;
  padding: 0 16px;
  pointer-events: none;
}
.yd-nav {
  pointer-events: auto;
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 6px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--bg) 78%, transparent);
  border: 1px solid var(--border);
  backdrop-filter: blur(18px) saturate(145%);
  -webkit-backdrop-filter: blur(18px) saturate(145%);
  box-shadow: var(--shadow);
  max-width: 100%;
  overflow: visible;
}
.yd-nav-links,
.yd-nav-utils {
  display: flex;
  align-items: center;
  gap: 4px;
}
.yd-nav-divider {
  width: 1px;
  height: 18px;
  background: var(--border);
  margin: 0 4px;
}
.yd-nav a,
.yd-nav button {
  font-size: 13.5px;
  color: var(--muted);
  padding: 7px 12px;
  border-radius: 999px;
  white-space: nowrap;
  border: 0;
  background: transparent;
  cursor: pointer;
  text-decoration: none;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  transition: color 0.25s var(--ease), background-color 0.25s var(--ease), transform 0.25s var(--ease);
}
.yd-nav a:hover,
.yd-nav button:hover {
  color: var(--text);
  background: var(--card-hover);
}
.yd-nav a.active,
.yd-nav .yd-nav-tab.active {
  color: var(--text);
  background: color-mix(in srgb, var(--accent) 16%, var(--card-hover));
  font-weight: 600;
}
.yd-nav-count {
  font-style: normal;
  font-size: 11px;
  line-height: 1;
  padding: 2px 6px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--accent) 22%, transparent);
  color: var(--accent);
}
.yd-brand {
  color: var(--text) !important;
  font-weight: 650;
  padding-right: 12px !important;
}
.yd-brand-dot {
  width: 24px;
  height: 24px;
  border-radius: 999px;
  display: grid;
  place-items: center;
  background: color-mix(in srgb, var(--accent) 18%, transparent);
  color: var(--accent);
}
.yd-gh-pill {
  padding: 6px 10px !important;
  border: 1px solid var(--border) !important;
  background: var(--card) !important;
  color: var(--text) !important;
  font-size: 12.5px !important;
  gap: 5px !important;
}
.yd-star-icon {
  color: #f59e0b;
}
.yd-star-num {
  font-family: var(--mono);
  font-size: 12px;
  font-weight: 600;
}
.yd-lang-btn {
  padding: 6px 10px !important;
  font-size: 12px !important;
  font-weight: 600;
  letter-spacing: 0.02em;
}
.yd-theme-btn {
  width: 34px;
  height: 34px;
  padding: 0 !important;
  justify-content: center;
}
.yd-theme-btn:hover .yd-theme-icon {
  transform: rotate(18deg) scale(1.06);
}
.yd-theme-icon {
  transition: transform 0.3s var(--ease);
}
.yd-nav-cta {
  background: var(--text) !important;
  color: var(--bg) !important;
  font-weight: 600;
  padding: 7px 14px !important;
}
.yd-nav-cta:hover {
  opacity: 0.92;
}

/* 已登录账号下拉菜单 */
.yd-account-menu { position: relative; }
.yd-nav-user {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  padding: 3px 10px 3px 4px !important;
  border-radius: 999px;
  border: 1px solid var(--border) !important;
  background: var(--card) !important;
  color: var(--text) !important;
  font-size: 13px !important;
  font-weight: 600;
  transition: border-color 0.2s ease, box-shadow 0.2s ease, background-color 0.2s ease;
}
.yd-nav-user[data-plan="pro"] {
  border-color: rgba(96, 165, 250, 0.5) !important;
  box-shadow: 0 0 14px rgba(66, 133, 244, 0.18);
}
.yd-nav-user[data-plan="team"] {
  border-color: rgba(139, 92, 246, 0.55) !important;
  box-shadow: 0 0 14px rgba(139, 92, 246, 0.22);
}
.yd-nav-user[data-plan="enterprise"] {
  border-color: rgba(245, 158, 11, 0.6) !important;
  background: linear-gradient(135deg, rgba(245, 158, 11, 0.14), rgba(15, 23, 42, 0.85)) !important;
  box-shadow: 0 0 16px rgba(245, 158, 11, 0.24);
}
.yd-nav-plan-chip {
  padding: 1px 6px;
  border-radius: 999px;
  font-size: 10px;
  font-weight: 800;
  letter-spacing: 0.04em;
  line-height: 1.4;
}
.yd-nav-plan-chip[data-plan="pro"] {
  background: linear-gradient(90deg, #4285f4, #a855f7);
  color: #fff;
}
.yd-nav-plan-chip[data-plan="team"] {
  background: linear-gradient(90deg, #06b6d4, #6366f1);
  color: #fff;
}
.yd-nav-plan-chip[data-plan="enterprise"] {
  background: linear-gradient(90deg, #f59e0b, #fef3c7);
  color: #2b1903;
}
.yd-user-name {
  max-width: 110px;
  overflow: hidden;
  text-overflow: ellipsis;
}
.yd-chevron-icon {
  color: var(--muted);
  transition: transform 0.22s var(--ease), color 0.22s var(--ease);
}
.yd-nav-user.open .yd-chevron-icon {
  transform: rotate(180deg);
  color: var(--text);
}
.yd-account-dropdown {
  position: absolute;
  top: calc(100% + 12px);
  right: 0;
  min-width: 248px;
  padding: 8px;
  display: flex;
  flex-direction: column;
  gap: 2px;
  border-radius: 16px;
  border: 1px solid var(--border);
  background: color-mix(in srgb, var(--bg-soft) 96%, transparent);
  backdrop-filter: blur(18px);
  box-shadow: 0 20px 50px rgba(0, 0, 0, 0.42);
  z-index: 50;
}
.yd-account-dropdown[data-plan="pro"] { border-color: rgba(96, 165, 250, 0.35); }
.yd-account-dropdown[data-plan="team"] { border-color: rgba(139, 92, 246, 0.38); }
.yd-account-dropdown[data-plan="enterprise"] { border-color: rgba(245, 158, 11, 0.45); }
.yd-account-summary-meta {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.yd-account-summary {
  display: flex !important;
  flex-direction: row !important;
  align-items: center;
  gap: 11px;
  border-radius: 11px;
  padding: 10px !important;
  margin-bottom: 4px;
}
.yd-account-summary[data-plan="pro"] {
  background: linear-gradient(135deg, rgba(66, 133, 244, 0.14), rgba(168, 85, 247, 0.1));
}
.yd-account-summary[data-plan="team"] {
  background: linear-gradient(135deg, rgba(6, 182, 212, 0.14), rgba(139, 92, 246, 0.12));
}
.yd-account-summary[data-plan="enterprise"] {
  background: linear-gradient(135deg, rgba(245, 158, 11, 0.18), rgba(120, 53, 15, 0.16));
}
.yd-account-summary strong {
  font-size: 13.5px;
  color: var(--text);
}
.yd-account-plan {
  display: flex;
  align-items: center;
  gap: 6px;
  color: var(--muted);
  font-size: 11.5px;
}
.yd-account-dropdown a,
.yd-account-dropdown button {
  width: 100%;
  justify-content: flex-start;
  padding: 9px 10px !important;
  border-radius: 10px !important;
  color: var(--text) !important;
  font-size: 13px !important;
}
.yd-account-dropdown a:hover,
.yd-account-dropdown button:hover {
  background: color-mix(in srgb, var(--accent) 14%, transparent) !important;
}
.yd-nav-admin-link {
  color: #f59e0b !important;
}
.yd-dropdown-sep {
  height: 1px;
  background: var(--border);
  margin: 4px 6px;
}
.yd-dropdown-logout {
  color: #f87171 !important;
}
.yd-dropdown-logout:hover {
  background: rgba(239, 68, 68, 0.14) !important;
}

.yd-mobile-toggle {
  display: none !important;
  width: 34px;
  height: 34px;
  padding: 0 !important;
  justify-content: center;
}
.yd-mobile-drawer {
  pointer-events: auto;
  margin-top: 10px;
  width: min(360px, 100%);
  padding: 10px;
  border-radius: 18px;
  border: 1px solid var(--border);
  background: color-mix(in srgb, var(--bg-soft) 95%, transparent);
  backdrop-filter: blur(18px);
  box-shadow: var(--shadow);
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.yd-mobile-drawer a,
.yd-mobile-drawer button {
  padding: 10px 12px;
  border-radius: 10px;
  border: 0;
  background: transparent;
  color: var(--text);
  text-decoration: none;
  font-size: 14px;
  display: flex;
  align-items: center;
  gap: 8px;
  cursor: pointer;
  text-align: left;
}
.yd-mobile-drawer a:hover,
.yd-mobile-drawer button:hover,
.yd-mobile-drawer a.active,
.yd-mobile-drawer button.active {
  background: var(--card-hover);
}
.yd-drawer-primary {
  justify-content: center;
  background: var(--text) !important;
  color: var(--bg) !important;
  font-weight: 600 !important;
  margin-top: 4px;
}
.yd-drawer-danger {
  color: #f87171 !important;
}

/* 主体容器 */
.yd-container {
  position: relative;
  z-index: 1;
  width: min(var(--yd-page-max), calc(100% - var(--yd-page-gutter) * 2));
  margin: 0 auto;
}

/* 首屏 */
.yd-hero {
  padding: 132px 0 44px;
}
.yd-hero-grid {
  display: grid;
  grid-template-columns: 1fr 1.16fr;
  gap: clamp(32px, 4vw, 64px);
  align-items: center;
}
.yd-badge {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-size: 13px;
  color: var(--muted);
  padding: 6px 14px;
  border-radius: 999px;
  border: 1px solid var(--border);
  background: var(--card);
  text-decoration: none;
  transition: border-color 0.25s var(--ease), color 0.25s var(--ease), background-color 0.25s var(--ease);
}
.yd-badge-link:hover {
  color: var(--text);
  background: var(--card-hover);
  border-color: color-mix(in srgb, var(--accent) 42%, var(--border));
}
.yd-pulse {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--accent-3);
}
.yd-hero h1 {
  margin: 22px 0 20px;
  font-size: clamp(34px, 4vw, 54px);
  line-height: 1.15;
  letter-spacing: -0.03em;
  font-weight: 760;
}
.yd-hero-accent {
  background: linear-gradient(110deg, var(--text) 12%, var(--accent) 62%, var(--accent-2));
  -webkit-background-clip: text;
  background-clip: text;
  color: transparent;
}
.yd-lead {
  font-size: 16px;
  line-height: 1.75;
  color: var(--muted);
  margin: 0 0 30px;
  max-width: 560px;
}

/* 轻量信任指标条 */
.yd-trust-strip {
  margin-top: 44px;
  padding: 16px 24px;
  border-radius: 16px;
  border: 1px solid var(--border);
  background: color-mix(in srgb, var(--card) 92%, transparent);
  backdrop-filter: blur(12px);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  flex-wrap: wrap;
}
.yd-trust-item {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 110px;
}
.yd-trust-item strong {
  font-size: 15.5px;
  font-weight: 700;
  color: var(--text);
  font-variant-numeric: tabular-nums;
  letter-spacing: -0.01em;
}
.yd-trust-item span {
  font-size: 12px;
  color: var(--muted);
}
.yd-trust-sep {
  width: 1px;
  height: 28px;
  background: var(--border);
}
.yd-cta-group {
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
  align-items: center;
}
.yd-btn-primary,
.yd-btn-ghost {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 9px;
  padding: 12px 20px;
  border-radius: 12px;
  font-size: 14px;
  font-weight: 600;
  text-decoration: none;
  cursor: pointer;
  transition: transform 0.25s var(--ease), background-color 0.25s var(--ease), border-color 0.25s var(--ease);
}
.yd-btn-primary {
  background: var(--text);
  color: var(--bg);
  border: 1px solid transparent;
}
.yd-btn-primary small {
  display: block;
  font-size: 11.5px;
  font-weight: 500;
  opacity: 0.72;
}
.yd-btn-primary:hover { transform: translateY(-1px); opacity: 0.94; }
.yd-btn-ghost {
  background: var(--card);
  color: var(--text);
  border: 1px solid var(--border);
}
.yd-btn-ghost:hover:not(:disabled) {
  background: var(--card-hover);
  border-color: color-mix(in srgb, var(--accent) 40%, var(--border));
}
.yd-btn-ghost:disabled { opacity: 0.5; cursor: not-allowed; }
.yd-btn-star-chip {
  font-family: var(--mono);
  font-size: 12px;
  padding: 2px 7px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--bg) 18%, transparent);
}
.yd-detected-tip {
  margin-top: 16px;
  font-size: 12.5px;
  color: var(--muted);
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}
.yd-detected-tip a {
  color: var(--accent);
  text-decoration: none;
}
.yd-detected-tip a:hover { text-decoration: underline; }

/* 视频卡片 */
.yd-video-card {
  position: relative;
  border-radius: calc(var(--radius) + 2px);
  border: 1px solid color-mix(in srgb, var(--accent) 20%, var(--border));
  background: var(--card);
  box-shadow:
    0 24px 60px -18px rgba(0, 0, 0, 0.55),
    0 0 0 1px rgba(255, 255, 255, 0.04) inset,
    0 0 48px -18px color-mix(in srgb, var(--accent) 32%, transparent);
  overflow: hidden;
  transition: transform 0.35s var(--ease), border-color 0.35s var(--ease), box-shadow 0.35s var(--ease);
}
.yd-video-card:hover {
  transform: translateY(-2px);
  border-color: color-mix(in srgb, var(--accent) 38%, var(--border));
}
.yd-video-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 10px 14px;
  border-bottom: 1px solid var(--border);
  background: var(--bg-soft);
}
.yd-win-dots { display: flex; gap: 6px; }
.yd-win-dots i { width: 9px; height: 9px; border-radius: 50%; background: var(--border); display: block; }
.yd-video-title { font-size: 12px; color: var(--muted); font-family: var(--mono); }
.yd-video-frame { position: relative; background: #07090d; aspect-ratio: 16 / 10; display: flex; align-items: center; justify-content: center; }
.yd-video-frame video { width: 100%; height: 100%; object-fit: cover; display: block; }
.yd-video-cover {
  position: absolute; inset: 0; z-index: 2;
  display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 10px;
  border: 0; background: radial-gradient(circle at 50% 45%, rgba(20, 26, 40, 0.56), rgba(7, 9, 13, 0.82));
  color: #f8fafc; cursor: pointer; transition: background-color 0.25s var(--ease);
}
.yd-video-cover:hover .yd-video-play-btn { transform: scale(1.08); box-shadow: 0 12px 32px rgba(59, 130, 246, 0.45); }
.yd-video-play-btn {
  width: 58px; height: 58px; border-radius: 999px; display: grid; place-items: center; padding-left: 3px;
  background: linear-gradient(135deg, #3b82f6, #6366f1); color: #fff;
  box-shadow: 0 10px 26px rgba(37, 99, 235, 0.35);
  transition: transform 0.24s var(--ease), box-shadow 0.24s var(--ease);
}
.yd-video-cover strong { font-size: 14px; font-weight: 600; }
.yd-video-cover small { font-size: 12px; color: rgba(226, 232, 240, 0.72); }

/* 通用分区 */
.yd-section { padding: 72px 0 24px; }
.yd-section-head { margin-bottom: 28px; }
.yd-section-head-row { display: flex; align-items: flex-end; justify-content: space-between; gap: 20px; flex-wrap: wrap; }
.yd-section-head h2 { font-size: clamp(24px, 2.8vw, 30px); font-weight: 680; letter-spacing: -0.02em; margin: 0 0 8px; }
.yd-section-head h2 span { font-family: var(--mono); font-size: 12.5px; font-weight: 400; color: var(--accent); margin-left: 8px; }
.yd-section-head p { margin: 0; color: var(--muted); font-size: 14.5px; }

.yd-card {
  border-radius: var(--radius);
  border: 1px solid var(--border);
  background: var(--card);
  padding: 22px;
  transition: border-color 0.25s var(--ease), background-color 0.25s var(--ease), transform 0.25s var(--ease);
}
.yd-card:hover { background: var(--card-hover); border-color: color-mix(in srgb, var(--accent) 34%, var(--border)); }

/* 核心能力 */
.yd-feature-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 16px; }
.yd-feature-top { display: flex; align-items: center; justify-content: space-between; margin-bottom: 14px; }
.yd-feature-icon { width: 36px; height: 36px; border-radius: 10px; display: grid; place-items: center; background: color-mix(in srgb, var(--accent) 14%, transparent); color: var(--accent); }
.yd-mono-index { font-family: var(--mono); font-size: 12px; color: var(--muted); }
.yd-feature-card h3 { margin: 0 0 8px; font-size: 16px; font-weight: 620; }
.yd-feature-card p { margin: 0; font-size: 13.5px; line-height: 1.65; color: var(--muted); }
.yd-feature-link { margin-top: 12px; padding: 0; border: 0; background: transparent; color: var(--accent); font-size: 13px; font-weight: 600; display: inline-flex; align-items: center; gap: 5px; cursor: pointer; }
.yd-feature-link:hover { text-decoration: underline; }

/* 下载区 */
.yd-dl-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 18px; }
.yd-dl-card { display: flex; flex-direction: column; gap: 14px; }
.yd-dl-card.recommended { border-color: color-mix(in srgb, var(--accent) 46%, var(--border)); }
.yd-dl-top { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; }
.yd-dl-label { display: block; font-size: 12px; color: var(--muted); margin-bottom: 4px; }
.yd-dl-top h3 { margin: 0; font-size: 19px; font-weight: 650; }
.yd-dl-desc { margin: 0; font-size: 13.5px; line-height: 1.7; color: var(--muted); flex: 1; }
.yd-dl-meta { display: flex; align-items: center; justify-content: space-between; font-size: 12.5px; color: var(--muted); }
.yd-rec-tag { color: var(--accent-3); font-weight: 600; }
.yd-dl-btn { width: 100%; }

/* 开源社区收尾区 */
.yd-community-section { padding-top: 48px; }
.yd-community-card {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 28px;
  flex-wrap: wrap;
  padding: 28px 30px;
  background: linear-gradient(135deg, color-mix(in srgb, var(--accent) 10%, var(--card)), color-mix(in srgb, var(--accent-2) 8%, var(--card)));
}
.yd-community-copy { max-width: 560px; }
.yd-community-eyebrow {
  display: inline-block;
  font-size: 11.5px;
  font-weight: 650;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--accent);
  margin-bottom: 8px;
}
.yd-community-copy h2 { margin: 0 0 10px; font-size: clamp(20px, 2.4vw, 26px); font-weight: 680; letter-spacing: -0.02em; }
.yd-community-copy p { margin: 0; font-size: 14px; line-height: 1.7; color: var(--muted); }
.yd-community-actions { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; }

/* 插件市场 */
.yd-plugins-page { padding: 120px 0 56px; min-height: calc(100vh - 120px); }
.yd-plugins-hero { margin-bottom: 26px; }
.yd-plugins-hero h1 { margin: 0 0 8px; font-size: clamp(26px, 3.2vw, 34px); font-weight: 700; letter-spacing: -0.02em; }
.yd-plugins-hero h1 span { font-family: var(--mono); font-size: 12.5px; font-weight: 400; color: var(--accent); margin-left: 8px; }
.yd-back-home { display: inline-flex; align-items: center; gap: 6px; margin-bottom: 18px; padding: 6px 12px; border-radius: 999px; border: 1px solid var(--border); background: var(--card); color: var(--muted); font-size: 12.5px; cursor: pointer; }
.yd-back-home:hover { color: var(--text); background: var(--card-hover); }
.yd-back-icon { transform: rotate(180deg); }
.yd-plugins-stats { margin-top: 14px; display: flex; align-items: center; gap: 8px; font-size: 13px; color: var(--muted); }
.yd-plugins-stats strong { color: var(--text); }
.yd-plugin-controls { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.yd-search-box { display: flex; align-items: center; gap: 8px; padding: 0 12px; height: 38px; border-radius: 10px; border: 1px solid var(--border); background: var(--card); color: var(--muted); min-width: 240px; }
.yd-search-box input { border: 0; outline: 0; background: transparent; color: var(--text); font-size: 13.5px; width: 100%; }
.yd-seg { display: inline-flex; padding: 3px; border-radius: 10px; border: 1px solid var(--border); background: var(--card); }
.yd-seg button { border: 0; background: transparent; color: var(--muted); font-size: 13px; padding: 5px 12px; border-radius: 7px; cursor: pointer; }
.yd-seg button.active { background: var(--text); color: var(--bg); font-weight: 600; }
.yd-plugin-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 18px; }
.yd-plugin-card { cursor: pointer; display: flex; flex-direction: column; gap: 12px; }
.yd-plugin-head { display: flex; align-items: center; gap: 12px; }
.yd-plugin-avatar { width: 38px; height: 38px; border-radius: 11px; display: grid; place-items: center; background: color-mix(in srgb, var(--accent-2) 18%, transparent); color: var(--accent-2); font-weight: 700; font-size: 15px; flex-shrink: 0; }
.yd-plugin-title { min-width: 0; flex: 1; }
.yd-plugin-title strong { display: block; font-size: 15px; font-weight: 620; }
.yd-plugin-title small { display: block; font-size: 12px; color: var(--muted); font-family: var(--mono); overflow: hidden; text-overflow: ellipsis; }
.yd-ver-badge { font-family: var(--mono); font-size: 12px; padding: 4px 9px; border-radius: 999px; background: color-mix(in srgb, var(--accent) 14%, transparent); color: var(--accent); white-space: nowrap; }
.yd-plugin-desc { margin: 0; font-size: 13.5px; color: var(--muted); line-height: 1.65; flex: 1; }
.yd-plugin-foot { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding-top: 10px; border-top: 1px solid var(--border); }
.yd-plugin-meta { font-size: 12.5px; color: var(--muted); }
.yd-link-btn { border: 0; background: transparent; color: var(--accent); font-size: 13px; font-weight: 600; cursor: pointer; padding: 0; }
.yd-link-btn:hover { text-decoration: underline; }
.yd-status { color: var(--muted); font-size: 14px; padding: 12px 0; }

/* 多列结构化页脚 */
.yd-footer {
  margin-top: 84px;
  border-top: 1px solid var(--border);
  padding: 44px 0 36px;
}
.yd-footer-grid {
  display: grid;
  grid-template-columns: 1.6fr 1fr 1fr 1fr;
  gap: 32px;
  padding-bottom: 32px;
  border-bottom: 1px solid var(--border);
}
.yd-footer-brand-head {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 10px;
}
.yd-footer-brand-head strong { font-size: 15px; color: var(--text); }
.yd-footer-ver {
  font-family: var(--mono);
  font-size: 11px;
  padding: 2px 7px;
  border-radius: 999px;
  background: var(--card);
  border: 1px solid var(--border);
  color: var(--muted);
}
.yd-footer-brand p {
  margin: 0 0 14px;
  font-size: 13px;
  line-height: 1.65;
  color: var(--muted);
  max-width: 300px;
}
.yd-footer-badges {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.yd-footer-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 11.5px;
  font-family: var(--mono);
  padding: 4px 9px;
  border-radius: 999px;
  border: 1px solid var(--border);
  background: var(--card);
  color: var(--muted);
  text-decoration: none;
}
.yd-footer-chip-link:hover { color: var(--text); border-color: color-mix(in srgb, var(--accent) 40%, var(--border)); }
.yd-footer-col {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.yd-footer-col h4 {
  margin: 0 0 4px;
  font-size: 12.5px;
  font-weight: 650;
  color: var(--text);
}
.yd-footer-col a {
  font-size: 13px;
  color: var(--muted);
  text-decoration: none;
}
.yd-footer-col a:hover { color: var(--text); }
.yd-footer-bottom {
  padding-top: 22px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  flex-wrap: wrap;
  font-size: 12.5px;
  color: var(--muted);
}
.yd-footer-locale {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}
.yd-footer-locale button {
  border: 0;
  background: transparent;
  color: var(--muted);
  font-size: 12.5px;
  cursor: pointer;
  padding: 2px 4px;
}
.yd-footer-locale button.active,
.yd-footer-locale button:hover {
  color: var(--text);
  font-weight: 600;
}

/* 插件详情弹窗 */
.yd-modal-backdrop { position: fixed; inset: 0; z-index: 60; background: rgba(8, 10, 15, 0.68); backdrop-filter: blur(8px); display: grid; place-items: center; padding: 20px; }
.yd-modal { width: min(520px, 100%); border-radius: var(--radius); border: 1px solid var(--border); background: var(--bg-soft); color: var(--text); padding: 24px; box-shadow: var(--shadow); }
.yd-modal-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; margin-bottom: 12px; }
.yd-modal-head h3 { margin: 8px 0 0; font-size: 20px; }
.yd-modal-close { width: 32px; height: 32px; border-radius: 8px; border: 1px solid var(--border); background: transparent; color: var(--muted); font-size: 18px; cursor: pointer; }
.yd-modal-close:hover { color: var(--text); background: var(--card-hover); }
.yd-modal-desc { margin: 0 0 18px; font-size: 14px; line-height: 1.7; color: var(--muted); }
.yd-modal-meta { display: grid; gap: 10px; margin: 0 0 18px; padding: 14px; border-radius: 12px; border: 1px solid var(--border); background: var(--card); }
.yd-modal-meta > div { display: flex; justify-content: space-between; gap: 14px; font-size: 13px; }
.yd-modal-meta dt { color: var(--muted); flex-shrink: 0; }
.yd-modal-meta dd { margin: 0; text-align: right; word-break: break-all; }
.yd-modal-notes { padding: 12px 14px; border-radius: 12px; border: 1px solid var(--border); background: var(--card); margin-bottom: 18px; font-size: 13px; }
.yd-modal-notes p { margin: 6px 0 0; color: var(--muted); white-space: pre-wrap; line-height: 1.6; }
.yd-modal-foot { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
.yd-modal-hint { font-size: 12.5px; color: var(--muted); }

.yd-plan-tag { font-style: normal; font-size: 10.5px; padding: 1px 6px; border-radius: 999px; background: rgba(59, 130, 246, 0.22); color: #93c5fd; font-weight: 600; }
.yd-plan-tag[data-plan="pro"] { background: rgba(16, 185, 129, 0.22); color: #6ee7b7; }
.yd-plan-tag[data-plan="team"] { background: rgba(139, 92, 246, 0.24); color: #c4b5fd; }
.yd-plan-tag[data-plan="enterprise"] { background: rgba(245, 158, 11, 0.24); color: #fcd34d; }

@media (max-width: 1279px) {
  .yd-feature-grid,
  .yd-plugin-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

@media (max-width: 960px) {
  .yd-nav-links,
  .yd-nav-divider,
  .yd-nav .yd-gh-pill {
    display: none;
  }
  .yd-mobile-toggle {
    display: inline-flex !important;
  }
  .yd-hero-grid {
    grid-template-columns: 1fr;
  }
  .yd-footer-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .yd-hero { padding-top: 118px; }
  .yd-trust-sep { display: none; }
}

@media (max-width: 720px) {
  .yd-landing { --yd-page-gutter: 16px; }
  .yd-feature-grid,
  .yd-plugin-grid,
  .yd-dl-grid,
  .yd-footer-grid {
    grid-template-columns: 1fr;
  }
  .yd-trust-strip {
    padding: 14px 16px;
    gap: 14px 20px;
    justify-content: flex-start;
  }
}

@media (max-width: 640px) {
  .yd-nav .yd-user-name,
  .yd-nav .yd-nav-plan-chip,
  .yd-nav .yd-chevron-icon,
  .yd-nav .yd-nav-cta {
    display: none;
  }
  .yd-nav .yd-nav-user {
    padding: 3px !important;
  }
}
</style>
