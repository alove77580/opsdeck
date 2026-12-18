<script setup lang="ts">
// 作者：Lethe；创建日期：2026-12-11。
// 云舵官网首页：参考 opsdeck.dev 极简克制设计语言，支持明暗主题切换、宣传视频展示、
// 实时客户端版本与体积动态获取、平台自动识别引导，以及实时插件市场搜索与详情查看。
import { computed, nextTick, onMounted, onUnmounted, ref } from 'vue'
import Icon from './Icon.vue'
import LandingPipelineStage from './LandingPipelineStage.vue'
import CloudAuthModal from './CloudAuthModal.vue'
import { desktopEnvironment } from './desktopDownload.mjs'
import { loadDesktopDownloads, type DesktopDownloadItem as DownloadItem } from './desktopDownloads'
import { themeWaveTransition } from './uiEffects'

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

const permissionLabels: Record<string, string> = {
  windows: '独立窗口',
  tray: '托盘展示',
  settings: '设置入口',
  secrets: '本机加密凭据',
  storage: '插件数据',
  http: '网络请求',
  notifications: '系统通知',
  audio: '插件提示音',
  confirm: '操作确认',
  localSystem: '本机文件与进程',
  background: '后台常驻',
  session: '宿主会话（只读）'
}

const theme = ref<'dark' | 'light'>('dark')
const activeTab = ref<'home' | 'plugins'>('home')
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

// 云端账号与商业化状态
const cloudInfo = ref<{ cloudMode: boolean; registrationEnabled: boolean; smtpConfigured: boolean }>({
  cloudMode: false,
  registrationEnabled: false,
  smtpConfigured: false
})
const currentUser = ref<{ id: string; username: string; name?: string; email?: string; isSuper?: boolean; role?: string } | null>(null)
const currentPlan = ref('free')
const authModalOpen = ref(false)
const authModalMode = ref<'login' | 'register' | 'reset'>('login')
const accountMenuOpen = ref(false)

const planBadgeText = computed(() => {
  const map: Record<string, string> = { free: 'Free', pro: 'Pro', team: 'Team', enterprise: 'Enterprise' }
  return map[currentPlan.value] || currentPlan.value.toUpperCase()
})

function openAuthModal(mode: 'login' | 'register' | 'reset') {
  authModalMode.value = mode
  authModalOpen.value = true
}

async function loadCloudAndAccount() {
  try {
    const res = await fetch('/api/cloud/public-info', { cache: 'no-store' })
    if (res.ok) {
      const data = await res.json()
      cloudInfo.value = {
        cloudMode: Boolean(data.cloudMode),
        registrationEnabled: Boolean(data.registrationEnabled),
        smtpConfigured: Boolean(data.smtpConfigured)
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
    const subRes = await fetch('/api/account/subscription', { cache: 'no-store' })
    if (subRes.ok) {
      const subData = await subRes.json()
      currentPlan.value = subData?.subscription?.plan || 'free'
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

const preferredPlatform = computed<'windows' | 'mac'>(() => (env.platform === 'mac' ? 'mac' : 'windows'))
const primaryDownload = computed(() =>
  items.value.find(item => item.platform === preferredPlatform.value && item.available)
  || items.value.find(item => item.available)
  || null
)
const windowsDownload = computed(() => items.value.find(item => item.platform === 'windows'))
const macDownload = computed(() => items.value.find(item => item.platform === 'mac'))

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
    try { localStorage.setItem('yunduo-landing-theme', theme.value) } catch { /* 忽略存储异常 */ }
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
    error.value = '暂未获取到安装包信息，可直接进入网页版使用。'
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
    if (!res.ok) throw new Error('插件市场暂不可用')
    const data = await res.json()
    plugins.value = Array.isArray(data?.plugins) ? data.plugins : []
  } catch {
    pluginsError.value = '暂未获取到插件清单，请稍后刷新。'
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

const features = [
  {
    index: '01',
    icon: 'box',
    title: '安全发布与一键回滚',
    desc: '网站、JAR 与 Compose 发布前自动校验真实目录并保留备份，异常即刻回滚，严防全项目误重启。'
  },
  {
    index: '02',
    icon: 'database',
    title: '多库工作台与发布联动',
    desc: '内置 MySQL、PostgreSQL 与达梦 DM8 管理台，支持 Schema 切换、表格编辑与发布数据库同步变更。'
  },
  {
    index: '03',
    icon: 'terminal',
    title: '交互式 SSH 与远程文件',
    desc: '自带低延迟 SSH 终端、跟随目录的远程文件管理与脚本编排，生产环境全流程二次确认护航。'
  },
  {
    index: '04',
    icon: 'sparkles',
    title: '小柚 AI 助手与故障诊断',
    desc: '结合实时任务日志与只读排障工具辅助分析异常，支持多会话历史与项目上下文记忆。'
  },
  {
    index: '05',
    icon: 'package',
    title: '独立签名插件生态',
    desc: '配置对比、日志洞察、AI 用量监控与 Nginx 管理等插件独立签名分发，按需安装互不干扰。'
  },
  {
    index: '06',
    icon: 'bell',
    title: '原生轻量桌面与后台守护',
    desc: 'Windows 端采用 Rust + Tauri 2 内核，缩小到托盘自动释放内存，保留系统通知与静默覆盖升级。'
  }
] as const

onMounted(() => {
  try {
    const saved = localStorage.getItem('yunduo-landing-theme')
    if (saved === 'light' || saved === 'dark') theme.value = saved
  } catch { /* 忽略存储异常 */ }
  syncTabFromHash()
  window.addEventListener('hashchange', syncTabFromHash)
  void loadDownloads()
  void loadPlugins()
  void loadCloudAndAccount()
})

onUnmounted(() => {
  window.removeEventListener('hashchange', syncTabFromHash)
})
</script>

<template>
  <div class="yd-landing" :data-theme="theme">
    <div class="yd-bg" aria-hidden="true">
      <div class="yd-blob b1"></div>
      <div class="yd-blob b2"></div>
      <div class="yd-blob b3"></div>
      <div class="yd-grain"></div>
    </div>

    <!-- 居中悬浮胶囊导航（参考 opsdeck.dev 风格） -->
    <header class="yd-nav-wrap">
      <nav class="yd-nav" aria-label="云舵官网导航" @keydown.esc="accountMenuOpen = false">
        <a class="yd-brand" href="#top" @click.prevent="openTab('home')">
          <span class="yd-brand-dot"><Icon name="compass" :size="15" /></span>
          <strong>云舵</strong>
        </a>
        <a href="#top" :class="{ active: activeTab === 'home' }" @click.prevent="openTab('home')">首页</a>
        <a href="#features" @click.prevent="openTab('home', 'features')">核心能力</a>
        <a href="#showcase" @click.prevent="openTab('home', 'showcase')">产品演示</a>
        <a href="#downloads" @click.prevent="openTab('home', 'downloads')">客户端下载</a>
        <button
          type="button"
          class="yd-nav-tab"
          :class="{ active: activeTab === 'plugins' }"
          @click="openTab('plugins')"
        >
          <span>插件市场</span>
          <em v-if="plugins.length" class="yd-nav-count">{{ plugins.length }}</em>
        </button>
        <button
          type="button"
          class="yd-theme-btn"
          :aria-label="theme === 'dark' ? '切换浅色主题' : '切换深色主题'"
          :title="theme === 'dark' ? '切换浅色主题' : '切换深色主题'"
          @click="toggleTheme($event)"
        >
          <Icon :name="theme === 'dark' ? 'sun' : 'moon'" :size="15" />
        </button>
        <template v-if="currentUser">
          <div class="yd-account-menu">
            <button type="button" class="yd-nav-user" aria-haspopup="menu" :aria-expanded="accountMenuOpen" @click="accountMenuOpen = !accountMenuOpen">
              <span>{{ currentUser.name || currentUser.username }}</span><span aria-hidden="true">⌄</span>
            </button>
            <div v-if="accountMenuOpen" class="yd-account-dropdown" role="menu">
              <span class="yd-account-plan">{{ planBadgeText }} · 我的账号</span>
              <a href="/console">个人控制台</a>
              <a v-if="currentUser.isSuper || currentUser.role === 'admin'" href="/admin">管理后台</a>
            </div>
          </div>
          <a href="/web" class="yd-nav-cta" @click.prevent="emit('enterWeb')">
            <span>进入工作台</span>
            <Icon name="arrow" :size="13" />
          </a>
        </template>
        <template v-else>
          <button type="button" class="yd-nav-tab" @click="openAuthModal('login')">登录</button>
          <button v-if="cloudInfo.registrationEnabled" type="button" class="yd-nav-cta" @click="openAuthModal('register')">
            <span>免费注册</span>
            <Icon name="arrow" :size="13" />
          </button>
          <a v-else href="/web" class="yd-nav-cta" @click.prevent="emit('enterWeb')">
            <span>进入网页版</span>
            <Icon name="arrow" :size="13" />
          </a>
        </template>
      </nav>
    </header>

    <main id="top" class="yd-container">
      <template v-if="activeTab === 'home'">
      <!-- 首屏 Hero + 宣传视频（默认不自动播放） -->
      <section class="yd-hero">
        <div class="yd-hero-grid">
          <div class="yd-hero-copy">
            <span class="yd-badge">
              <i class="yd-pulse"></i>
              <span>云舵 · 统一云端运维与发布工作台</span>
            </span>
            <h1>
              把发布、数据库与 SSH<br>
              收进一块克制高效的桌面
            </h1>
            <p class="yd-lead">
              一套面向开发与运维团队的云端发布与多端管理工具。自动识别内外网入口、Ed25519 签名静默更新、实时插件生态，网页与桌面共享同一套安全边界。
            </p>

            <div class="yd-cta-group">
              <a
                v-if="primaryDownload?.available"
                class="yd-btn-primary"
                :href="primaryDownload.url"
                download
              >
                <Icon name="download" :size="16" />
                <span>
                  下载 {{ primaryDownload.platform === 'mac' ? 'macOS' : 'Windows' }} 客户端
                  <small v-if="primaryDownload.version">v{{ primaryDownload.version }} · {{ formatSize(primaryDownload.size) }}</small>
                </span>
              </a>
              <a v-else class="yd-btn-primary" href="#downloads">
                <Icon name="download" :size="16" />
                <span>查看客户端下载</span>
              </a>
              <a class="yd-btn-ghost" href="/web" @click.prevent="emit('enterWeb')">
                <Icon name="globe" :size="15" />
                <span>进入网页版</span>
              </a>
            </div>

            <div class="yd-detected-tip">
              <span>已自动识别当前系统：<strong>{{ preferredPlatform === 'mac' ? 'macOS' : 'Windows' }}</strong></span>
              <span class="yd-sep">·</span>
              <a href="#downloads">切换其他平台</a>
            </div>
          </div>

          <div id="showcase" class="yd-video-card">
            <div class="yd-video-bar">
              <span class="yd-win-dots"><i></i><i></i><i></i></span>
              <span class="yd-video-title">云舵桌面端 · 实时演示</span>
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
                aria-label="点击播放云舵演示视频"
                @click="playShowcaseVideo"
              >
                <span class="yd-video-play-btn" aria-hidden="true">
                  <svg viewBox="0 0 24 24" width="24" height="24" fill="currentColor"><path d="M8 5.14v14l11-7-11-7z" /></svg>
                </span>
                <strong>点击播放云舵演示视频</strong>
                <small>默认不自动播放 · 约 1 分钟了解核心流程</small>
              </button>
            </div>
          </div>
        </div>
      </section>

      <!-- 云舵像素吞吐流水线动画（参考 Mira 交互式吞吐叙事，贴合云舵 10 大运维场景） -->
      <LandingPipelineStage :theme="theme" />

      <!-- 核心能力 -->
      <section id="features" class="yd-section">
        <div class="yd-section-head">
          <h2>核心能力 <span>/ CAPABILITIES</span></h2>
          <p>聚焦高频运维场景，用确定性的备份、校验和权限边界替代繁琐的人工操作。</p>
        </div>
        <div class="yd-feature-grid">
          <article v-for="item in features" :key="item.index" class="yd-card yd-feature-card">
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
              <span>前往独立插件市场</span>
              <Icon name="arrow" :size="13" />
            </button>
          </article>
        </div>
      </section>

      <!-- 客户端实时下载 -->
      <section id="downloads" class="yd-section">
        <div class="yd-section-head">
          <h2>客户端下载 <span>/ DOWNLOAD</span></h2>
          <p>从 GitHub 官方发布目录获取最新版本，默认通过加速线路下载。</p>
        </div>

        <p v-if="loading" class="yd-status">正在读取最新客户端版本…</p>
        <p v-else-if="error" class="yd-status">{{ error }}</p>

        <div class="yd-dl-grid">
          <article class="yd-card yd-dl-card" :class="{ recommended: preferredPlatform === 'windows' }">
            <div class="yd-dl-top">
              <div>
                <span class="yd-dl-label">Windows 64 位 · Rust 原生版</span>
                <h3>Windows 客户端</h3>
              </div>
              <span v-if="windowsDownload?.version" class="yd-ver-badge">v{{ windowsDownload.version }}</span>
            </div>
            <p class="yd-dl-desc">
              采用 Rust + Tauri 2 轻量内核。缩小到后台自动释放内存，支持静默覆盖升级与多目录一键迁移。
            </p>
            <div class="yd-dl-meta">
              <span v-if="windowsDownload?.available">文件大小：{{ formatSize(windowsDownload.size) }}</span>
              <span v-else>暂未发布 Windows 安装包</span>
              <span v-if="preferredPlatform === 'windows'" class="yd-rec-tag">推荐当前系统</span>
            </div>
            <a
              v-if="windowsDownload?.available"
              class="yd-btn-primary yd-dl-btn"
              :href="windowsDownload.url"
              download
            >
              <Icon name="download" :size="15" />
              <span>下载 Windows 版</span>
            </a>
            <button v-else type="button" class="yd-btn-ghost yd-dl-btn" disabled>暂未发布</button>
            <div v-if="windowsDownload?.downloadUrls?.length" class="yd-download-lines">
              <a v-for="(address, index) in windowsDownload.downloadUrls.slice(1)" :key="address" :href="address" rel="noopener noreferrer">{{ index === (windowsDownload.downloadUrls.length - 2) ? 'GitHub 直连' : `备用线路 ${index + 1}` }}</a>
            </div>
          </article>

          <article class="yd-card yd-dl-card" :class="{ recommended: preferredPlatform === 'mac' }">
            <div class="yd-dl-top">
              <div>
                <span class="yd-dl-label">macOS · Intel / Apple Silicon</span>
                <h3>macOS 客户端</h3>
              </div>
              <span v-if="macDownload?.version" class="yd-ver-badge">v{{ macDownload.version }}</span>
            </div>
            <p class="yd-dl-desc">
              通用架构安装包，开箱即用，支持全局快捷键、菜单栏状态常驻与自动检测最新更新。
            </p>
            <div class="yd-dl-meta">
              <span v-if="macDownload?.available">文件大小：{{ formatSize(macDownload.size) }}</span>
              <span v-else>暂未发布 macOS 安装包</span>
              <span v-if="preferredPlatform === 'mac'" class="yd-rec-tag">推荐当前系统</span>
            </div>
            <a
              v-if="macDownload?.available"
              class="yd-btn-primary yd-dl-btn"
              :href="macDownload.url"
              download
            >
              <Icon name="download" :size="15" />
              <span>下载 macOS 版</span>
            </a>
            <button v-else type="button" class="yd-btn-ghost yd-dl-btn" disabled>暂未发布</button>
            <div v-if="macDownload?.downloadUrls?.length" class="yd-download-lines">
              <a v-for="(address, index) in macDownload.downloadUrls.slice(1)" :key="address" :href="address" rel="noopener noreferrer">{{ index === (macDownload.downloadUrls.length - 2) ? 'GitHub 直连' : `备用线路 ${index + 1}` }}</a>
            </div>
          </article>
        </div>
      </section>
      </template>

      <!-- 独立插件市场页面 -->
      <section v-else id="plugins" class="yd-plugins-page">
        <div class="yd-plugins-hero">
          <button type="button" class="yd-back-home" @click="openTab('home')">
            <Icon name="arrow" :size="13" class="yd-back-icon" />
            <span>返回官网首页</span>
          </button>
          <div class="yd-section-head yd-section-head-row">
            <div>
              <h1>插件市场 <span>/ PLUGIN MARKETPLACE</span></h1>
              <p>所有官方与扩展插件均采用 Ed25519 独立签名打包，按需安装、互不干扰，实时同步当前服务端版本。</p>
            </div>
            <div class="yd-plugin-controls">
              <div class="yd-search-box">
                <Icon name="search" :size="14" />
                <input
                  v-model="pluginQuery"
                  type="search"
                  placeholder="搜索插件名称、编号或说明…"
                  aria-label="搜索插件"
                >
              </div>
              <div class="yd-seg" role="tablist" aria-label="插件通道">
                <button type="button" :class="{ active: pluginChannel === 'stable' }" @click="switchPluginChannel('stable')">稳定版</button>
                <button type="button" :class="{ active: pluginChannel === 'beta' }" @click="switchPluginChannel('beta')">测试版</button>
              </div>
            </div>
          </div>
          <div class="yd-plugins-stats">
            <span>当前通道：<strong>{{ pluginChannel === 'stable' ? '稳定版' : '测试版' }}</strong></span>
            <span>·</span>
            <span>已收录 <strong>{{ plugins.length }}</strong> 款签名插件</span>
            <span v-if="pluginQuery.trim()">· 匹配 <strong>{{ filteredPlugins.length }}</strong> 项</span>
          </div>
        </div>

        <p v-if="pluginsLoading" class="yd-status">正在实时读取插件市场目录…</p>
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
            <p class="yd-plugin-desc">{{ plugin.description || '暂无插件简介' }}</p>
            <div class="yd-plugin-foot">
              <span class="yd-plugin-meta">大小 {{ formatSize(plugin.size) }} · {{ plugin.author || '云舵官方' }}</span>
              <button type="button" class="yd-link-btn" @click.stop="activePlugin = plugin">查看详情</button>
            </div>
          </article>
        </div>
        <p v-else class="yd-status">
          {{ pluginQuery.trim() ? '未找到匹配的插件，请更换关键词。' : '当前通道暂未发布插件。' }}
        </p>
      </section>
    </main>

    <!-- 极简页脚 -->
    <footer class="yd-footer">
      <div class="yd-container yd-footer-inner">
        <div>
          <strong>云舵</strong>
          <span> · 统一云端运维与发布工作台</span>
        </div>
        <div class="yd-footer-links">
          <span>作者：Lethe</span>
          <a href="https://github.com/alove77580/" target="_blank" rel="noopener noreferrer">GitHub</a>
          <a href="https://github.com/alove77580/opsdeck" target="_blank" rel="noopener noreferrer">opsdeck.dev</a>
          <a href="/web" @click.prevent="emit('enterWeb')">网页版入口</a>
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
          <button type="button" class="yd-modal-close" aria-label="关闭详情" @click="activePlugin = null">×</button>
        </header>
        <p class="yd-modal-desc">{{ activePlugin.description || '暂无详细介绍' }}</p>
        <dl class="yd-modal-meta">
          <div><dt>插件编号</dt><dd>{{ activePlugin.id }}</dd></div>
          <div><dt>当前版本</dt><dd>v{{ activePlugin.version }}</dd></div>
          <div><dt>安装包大小</dt><dd>{{ formatSize(activePlugin.size) }}</dd></div>
          <div><dt>作者</dt><dd>{{ activePlugin.author || '云舵官方' }}</dd></div>
          <div>
            <dt>声明能力</dt>
            <dd>{{ activePlugin.permissions.length ? activePlugin.permissions.map(p => permissionLabels[p] || p).join('、') : '基础只读能力' }}</dd>
          </div>
        </dl>
        <div v-if="activePlugin.releaseNotes" class="yd-modal-notes">
          <strong>更新说明</strong>
          <p>{{ activePlugin.releaseNotes }}</p>
        </div>
        <footer class="yd-modal-foot">
          <span class="yd-modal-hint">在云舵桌面端「设置 → 插件」中即可一键安装与更新</span>
          <a v-if="activePlugin.downloadUrl" class="yd-btn-ghost" :href="activePlugin.downloadUrl" download>下载插件包</a>
          <button type="button" class="yd-btn-primary" @click="activePlugin = null">知道了</button>
        </footer>
      </section>
    </div>

    <CloudAuthModal
      :open="authModalOpen"
      :initial-mode="authModalMode"
      :registration-enabled="cloudInfo.registrationEnabled"
      :smtp-configured="cloudInfo.smtpConfigured"
      @close="authModalOpen = false"
      @success="handleAuthSuccess"
    />
  </div>
</template>

<style scoped>
.yd-download-lines { display: flex; flex-wrap: wrap; gap: 16px; margin-top: 12px; font-size: 12px; color: #8596b4; }
.yd-download-lines a { color: inherit; text-decoration: none; }
.yd-account-menu { position: relative; }
.yd-account-dropdown { position: absolute; top: calc(100% + 16px); right: 0; min-width: 190px; padding: 8px; display: grid; gap: 4px; border-radius: 16px; border: 1px solid var(--border); background: var(--bg); box-shadow: 0 18px 48px #0005; z-index: 30; }
.yd-account-dropdown a { padding: 10px 12px; border-radius: 8px; white-space: nowrap; }
.yd-account-dropdown a:hover { background: #7d9eff18; }
.yd-account-plan { padding: 8px 12px; color: #8e9bb1; font-size: 11px; }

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

  min-height: 100vh;
  background: var(--bg);
  color: var(--text);
  position: relative;
  overflow-x: hidden;
  transition: background-color 0.45s var(--ease), color 0.45s var(--ease);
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
  justify-content: center;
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
  background: color-mix(in srgb, var(--bg) 76%, transparent);
  border: 1px solid var(--border);
  backdrop-filter: blur(16px) saturate(140%);
  -webkit-backdrop-filter: blur(16px) saturate(140%);
  box-shadow: var(--shadow);
  max-width: 100%;
  overflow: visible;
}
.yd-nav a,
.yd-nav button {
  font-size: 13.5px;
  color: var(--muted);
  padding: 7px 13px;
  border-radius: 999px;
  white-space: nowrap;
  border: 0;
  background: transparent;
  cursor: pointer;
  text-decoration: none;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  transition: color 0.25s var(--ease), background-color 0.25s var(--ease);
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
  padding-right: 14px !important;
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
.yd-theme-btn {
  width: 34px;
  height: 34px;
  padding: 0 !important;
  justify-content: center;
}
.yd-nav-cta {
  background: var(--text) !important;
  color: var(--bg) !important;
  font-weight: 600;
  padding: 7px 15px !important;
}
.yd-nav-cta:hover {
  opacity: 0.9;
}

/* 主体容器 */
.yd-container {
  position: relative;
  z-index: 1;
  width: min(1100px, 100% - 40px);
  margin: 0 auto;
}

/* 首屏 */
.yd-hero {
  padding: 132px 0 64px;
}
.yd-hero-grid {
  display: grid;
  grid-template-columns: 1.08fr 1fr;
  gap: 44px;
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
}
.yd-pulse {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--accent-3);
}
.yd-hero h1 {
  margin: 22px 0 18px;
  font-size: clamp(32px, 4vw, 46px);
  line-height: 1.2;
  letter-spacing: -0.025em;
  font-weight: 700;
}
.yd-lead {
  font-size: 15.5px;
  line-height: 1.75;
  color: var(--muted);
  margin: 0 0 28px;
  max-width: 520px;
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
.yd-detected-tip {
  margin-top: 16px;
  font-size: 12.5px;
  color: var(--muted);
  display: flex;
  align-items: center;
  gap: 8px;
}
.yd-detected-tip a {
  color: var(--accent);
  text-decoration: none;
}
.yd-detected-tip a:hover { text-decoration: underline; }

/* 视频卡片 */
.yd-video-card {
  border-radius: var(--radius);
  border: 1px solid var(--border);
  background: var(--card);
  box-shadow: var(--shadow);
  overflow: hidden;
}
.yd-video-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 10px 14px;
  border-bottom: 1px solid var(--border);
  background: var(--bg-soft);
}
.yd-win-dots {
  display: flex;
  gap: 6px;
}
.yd-win-dots i {
  width: 9px;
  height: 9px;
  border-radius: 50%;
  background: var(--border);
  display: block;
}
.yd-video-title {
  font-size: 12px;
  color: var(--muted);
  font-family: var(--mono);
}
.yd-video-frame {
  position: relative;
  background: #07090d;
  aspect-ratio: 16 / 10;
  display: flex;
  align-items: center;
  justify-content: center;
}
.yd-video-cover {
  position: absolute;
  inset: 0;
  z-index: 2;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  border: 0;
  background: radial-gradient(circle at 50% 45%, rgba(20, 26, 40, 0.56), rgba(7, 9, 13, 0.82));
  color: #f8fafc;
  cursor: pointer;
  transition: background-color 0.25s var(--ease);
}
.yd-video-cover:hover .yd-video-play-btn {
  transform: scale(1.08);
  box-shadow: 0 12px 32px rgba(59, 130, 246, 0.45);
}
.yd-video-play-btn {
  width: 58px;
  height: 58px;
  border-radius: 999px;
  display: grid;
  place-items: center;
  padding-left: 3px;
  background: linear-gradient(135deg, #3b82f6, #6366f1);
  color: #fff;
  box-shadow: 0 10px 26px rgba(37, 99, 235, 0.35);
  transition: transform 0.24s var(--ease), box-shadow 0.24s var(--ease);
}
.yd-video-cover strong {
  font-size: 14px;
  font-weight: 600;
}
.yd-video-cover small {
  font-size: 12px;
  color: rgba(226, 232, 240, 0.72);
}
.yd-feature-link {
  margin-top: 12px;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--accent);
  font-size: 13px;
  font-weight: 600;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  cursor: pointer;
}
.yd-feature-link:hover {
  text-decoration: underline;
}
.yd-plugins-page {
  padding: 120px 0 56px;
  min-height: calc(100vh - 120px);
}
.yd-plugins-hero {
  margin-bottom: 26px;
}
.yd-plugins-hero h1 {
  margin: 0 0 8px;
  font-size: clamp(26px, 3.2vw, 34px);
  font-weight: 700;
  letter-spacing: -0.02em;
}
.yd-plugins-hero h1 span {
  font-family: var(--mono);
  font-size: 12.5px;
  font-weight: 400;
  color: var(--accent);
  margin-left: 8px;
}
.yd-back-home {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  margin-bottom: 18px;
  padding: 6px 12px;
  border-radius: 999px;
  border: 1px solid var(--border);
  background: var(--card);
  color: var(--muted);
  font-size: 12.5px;
  cursor: pointer;
}
.yd-back-home:hover {
  color: var(--text);
  background: var(--card-hover);
}
.yd-back-icon {
  transform: rotate(180deg);
}
.yd-plugins-stats {
  margin-top: 14px;
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 13px;
  color: var(--muted);
}
.yd-plugins-stats strong {
  color: var(--text);
}
.yd-video-frame video {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}

/* 通用分区 */
.yd-section {
  padding: 72px 0 24px;
}
.yd-section-head {
  margin-bottom: 28px;
}
.yd-section-head-row {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 20px;
  flex-wrap: wrap;
}
.yd-section-head h2 {
  font-size: clamp(24px, 2.8vw, 30px);
  font-weight: 680;
  letter-spacing: -0.02em;
  margin: 0 0 8px;
}
.yd-section-head h2 span {
  font-family: var(--mono);
  font-size: 12.5px;
  font-weight: 400;
  color: var(--accent);
  margin-left: 8px;
}
.yd-section-head p {
  margin: 0;
  color: var(--muted);
  font-size: 14.5px;
}

.yd-card {
  border-radius: var(--radius);
  border: 1px solid var(--border);
  background: var(--card);
  padding: 22px;
  transition: border-color 0.25s var(--ease), background-color 0.25s var(--ease), transform 0.25s var(--ease);
}
.yd-card:hover {
  background: var(--card-hover);
  border-color: color-mix(in srgb, var(--accent) 34%, var(--border));
}

/* 核心能力 */
.yd-feature-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 16px;
}
.yd-feature-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 14px;
}
.yd-feature-icon {
  width: 36px;
  height: 36px;
  border-radius: 10px;
  display: grid;
  place-items: center;
  background: color-mix(in srgb, var(--accent) 14%, transparent);
  color: var(--accent);
}
.yd-mono-index {
  font-family: var(--mono);
  font-size: 12px;
  color: var(--muted);
}
.yd-feature-card h3 {
  margin: 0 0 8px;
  font-size: 16px;
  font-weight: 620;
}
.yd-feature-card p {
  margin: 0;
  font-size: 13.5px;
  line-height: 1.65;
  color: var(--muted);
}

/* 插件市场 */
.yd-plugin-controls {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}
.yd-search-box {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 0 12px;
  height: 38px;
  border-radius: 10px;
  border: 1px solid var(--border);
  background: var(--card);
  color: var(--muted);
  min-width: 240px;
}
.yd-search-box input {
  border: 0;
  outline: 0;
  background: transparent;
  color: var(--text);
  font-size: 13.5px;
  width: 100%;
}
.yd-seg {
  display: inline-flex;
  padding: 3px;
  border-radius: 10px;
  border: 1px solid var(--border);
  background: var(--card);
}
.yd-seg button {
  border: 0;
  background: transparent;
  color: var(--muted);
  font-size: 13px;
  padding: 5px 12px;
  border-radius: 7px;
  cursor: pointer;
}
.yd-seg button.active {
  background: var(--text);
  color: var(--bg);
  font-weight: 600;
}
.yd-plugin-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 16px;
}
.yd-plugin-card {
  cursor: pointer;
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.yd-plugin-head {
  display: flex;
  align-items: center;
  gap: 12px;
}
.yd-plugin-avatar {
  width: 38px;
  height: 38px;
  border-radius: 11px;
  display: grid;
  place-items: center;
  background: color-mix(in srgb, var(--accent-2) 18%, transparent);
  color: var(--accent-2);
  font-weight: 700;
  font-size: 15px;
  flex-shrink: 0;
}
.yd-plugin-title {
  min-width: 0;
  flex: 1;
}
.yd-plugin-title strong {
  display: block;
  font-size: 15px;
  font-weight: 620;
}
.yd-plugin-title small {
  display: block;
  font-size: 12px;
  color: var(--muted);
  font-family: var(--mono);
  overflow: hidden;
  text-overflow: ellipsis;
}
.yd-ver-badge {
  font-family: var(--mono);
  font-size: 12px;
  padding: 4px 9px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--accent) 14%, transparent);
  color: var(--accent);
  white-space: nowrap;
}
.yd-plugin-desc {
  margin: 0;
  font-size: 13.5px;
  color: var(--muted);
  line-height: 1.65;
  flex: 1;
}
.yd-plugin-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding-top: 10px;
  border-top: 1px solid var(--border);
}
.yd-plugin-meta {
  font-size: 12.5px;
  color: var(--muted);
}
.yd-link-btn {
  border: 0;
  background: transparent;
  color: var(--accent);
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
  padding: 0;
}
.yd-link-btn:hover { text-decoration: underline; }

/* 下载区 */
.yd-dl-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 18px;
}
.yd-dl-card {
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.yd-dl-card.recommended {
  border-color: color-mix(in srgb, var(--accent) 46%, var(--border));
}
.yd-dl-top {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}
.yd-dl-label {
  display: block;
  font-size: 12px;
  color: var(--muted);
  margin-bottom: 4px;
}
.yd-dl-top h3 {
  margin: 0;
  font-size: 19px;
  font-weight: 650;
}
.yd-dl-desc {
  margin: 0;
  font-size: 13.5px;
  line-height: 1.7;
  color: var(--muted);
  flex: 1;
}
.yd-dl-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 12.5px;
  color: var(--muted);
}
.yd-rec-tag {
  color: var(--accent-3);
  font-weight: 600;
}
.yd-dl-btn {
  width: 100%;
}

.yd-status {
  color: var(--muted);
  font-size: 14px;
  padding: 12px 0;
}

/* 页脚 */
.yd-footer {
  margin-top: 72px;
  border-top: 1px solid var(--border);
  padding: 28px 0 42px;
}
.yd-footer-inner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  flex-wrap: wrap;
  font-size: 13px;
  color: var(--muted);
}
.yd-footer-inner strong { color: var(--text); }
.yd-footer-links {
  display: flex;
  align-items: center;
  gap: 18px;
  flex-wrap: wrap;
}
.yd-footer-links a {
  color: var(--muted);
  text-decoration: none;
}
.yd-footer-links a:hover { color: var(--text); }

/* 插件详情弹窗 */
.yd-modal-backdrop {
  position: fixed;
  inset: 0;
  z-index: 60;
  background: rgba(8, 10, 15, 0.68);
  backdrop-filter: blur(8px);
  display: grid;
  place-items: center;
  padding: 20px;
}
.yd-modal {
  width: min(520px, 100%);
  border-radius: var(--radius);
  border: 1px solid var(--border);
  background: var(--bg-soft);
  color: var(--text);
  padding: 24px;
  box-shadow: var(--shadow);
}
.yd-modal-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 12px;
}
.yd-modal-head h3 {
  margin: 8px 0 0;
  font-size: 20px;
}
.yd-modal-close {
  width: 32px;
  height: 32px;
  border-radius: 8px;
  border: 1px solid var(--border);
  background: transparent;
  color: var(--muted);
  font-size: 18px;
  cursor: pointer;
}
.yd-modal-close:hover { color: var(--text); background: var(--card-hover); }
.yd-modal-desc {
  margin: 0 0 18px;
  font-size: 14px;
  line-height: 1.7;
  color: var(--muted);
}
.yd-modal-meta {
  display: grid;
  gap: 10px;
  margin: 0 0 18px;
  padding: 14px;
  border-radius: 12px;
  border: 1px solid var(--border);
  background: var(--card);
}
.yd-modal-meta > div {
  display: flex;
  justify-content: space-between;
  gap: 14px;
  font-size: 13px;
}
.yd-modal-meta dt { color: var(--muted); flex-shrink: 0; }
.yd-modal-meta dd { margin: 0; text-align: right; word-break: break-all; }
.yd-modal-notes {
  padding: 12px 14px;
  border-radius: 12px;
  border: 1px solid var(--border);
  background: var(--card);
  margin-bottom: 18px;
  font-size: 13px;
}
.yd-modal-notes p {
  margin: 6px 0 0;
  color: var(--muted);
  white-space: pre-wrap;
  line-height: 1.6;
}
.yd-modal-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}
.yd-modal-hint {
  font-size: 12.5px;
  color: var(--muted);
}
.yd-nav-user {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 5px 10px;
  border-radius: 999px;
  border: 1px solid var(--border);
  background: var(--card);
  color: var(--text);
  font-size: 12.5px;
  font-weight: 600;
  cursor: pointer;
}
.yd-plan-tag {
  font-style: normal;
  font-size: 10.5px;
  padding: 1px 6px;
  border-radius: 999px;
  background: rgba(59, 130, 246, 0.22);
  color: #93c5fd;
}
.yd-plan-tag[data-plan="pro"] { background: rgba(16, 185, 129, 0.22); color: #6ee7b7; }
.yd-plan-tag[data-plan="team"] { background: rgba(139, 92, 246, 0.24); color: #c4b5fd; }
.yd-plan-tag[data-plan="enterprise"] { background: rgba(245, 158, 11, 0.24); color: #fcd34d; }
.yd-nav-admin {
  color: #fbbf24 !important;
}

@media (max-width: 900px) {
  .yd-nav { flex-wrap: wrap; justify-content: center; border-radius: 22px; }
  .yd-nav > a[href="#features"], .yd-nav > a[href="#showcase"] { display: none; }
  .yd-hero-grid,
  .yd-feature-grid,
  .yd-plugin-grid,
  .yd-dl-grid {
    grid-template-columns: 1fr;
  }
  .yd-hero { padding-top: 148px; }
}
</style>
