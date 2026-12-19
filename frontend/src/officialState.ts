// 作者：Lethe；创建日期：2026-12-18。
// 官网全站共享状态与无刷新路由：统一管理首页、个人控制台与商业管理后台的登录态、套餐、头像、主题与导航。
import { computed, ref } from 'vue'
import { themeWaveTransition } from './uiEffects'

export type OfficialRoute = 'home' | 'pricing' | 'console' | 'admin' | 'invite' | 'desktop-authorize'
export type OfficialHomeTab = 'home' | 'plugins'

export interface OfficialUser {
  id: string
  username: string
  name?: string
  email?: string
  avatar?: string
  plan?: string
  role?: string
  isSuper?: boolean
}

export interface OfficialCloudInfo {
  cloudMode: boolean
  registrationEnabled: boolean
  smtpConfigured: boolean
  captchaProvider: 'builtin' | 'turnstile' | 'off'
  turnstileSiteKey: string
}

export interface OfficialGithubMeta {
  repository: string
  url: string
  stars: number
  forks?: number
  license?: string
}

export function resolveOfficialRoute(pathname = location.pathname): OfficialRoute {
  if (/^\/invite\/[^/]+\/?$/.test(pathname)) return 'invite'
  if (pathname.replace(/\/$/, '') === '/desktop/authorize') return 'desktop-authorize'
  if (pathname === '/pricing') return 'pricing'
  if (pathname === '/console') return 'console'
  if (pathname === '/admin') return 'admin'
  return 'home'
}

export const officialLocation = ref(location.pathname + location.search)
export const officialRoute = ref<OfficialRoute>(resolveOfficialRoute())
export const officialHomeTab = ref<OfficialHomeTab>('home')
export const officialTheme = ref<'dark' | 'light'>(
  (typeof localStorage !== 'undefined' && localStorage.getItem('opsdeck.landing.theme') === 'light') ? 'light' : 'dark'
)

export const officialUser = ref<OfficialUser | null>(null)
export const officialPlan = ref<string>('free')
export const officialAccountLoading = ref<boolean>(false)
export const officialAccountLoaded = ref<boolean>(false)
export const officialLoggingOut = ref<boolean>(false)
export const officialPluginsCount = ref<number>(0)

export const officialCloudInfo = ref<OfficialCloudInfo>({
  cloudMode: false,
  registrationEnabled: false,
  smtpConfigured: false,
  captchaProvider: 'builtin',
  turnstileSiteKey: '',
})

export const officialGithubMeta = ref<OfficialGithubMeta>({
  repository: 'alove77580/opsdeck',
  url: 'https://github.com/alove77580/opsdeck',
  stars: -1,
})

export const officialAuthOpen = ref<boolean>(false)
export const officialAuthMode = ref<'login' | 'register' | 'reset'>('login')

export const officialCanAdmin = computed(() =>
  Boolean(officialUser.value && (officialUser.value.isSuper || officialUser.value.role === 'admin'))
)

export function toggleOfficialTheme(event?: MouseEvent) {
  const next = officialTheme.value === 'dark' ? 'light' : 'dark'
  themeWaveTransition(event || null, () => {
    officialTheme.value = next
    try {
      localStorage.setItem('opsdeck.landing.theme', next)
    } catch { /* 忽略本地存储受限 */ }
  })
}

export function syncOfficialRouteFromLocation() {
  officialLocation.value = location.pathname + location.search
  officialRoute.value = resolveOfficialRoute(location.pathname)
}

export function navigateOfficial(
  target: OfficialRoute,
  options?: { homeTab?: OfficialHomeTab; anchor?: string; token?: string; search?: string }
) {
  const path = target === 'invite' ? `/invite/${encodeURIComponent(options?.token || '')}` : target === 'desktop-authorize' ? '/desktop/authorize' : target === 'pricing' ? '/pricing' : target === 'console' ? '/console' : target === 'admin' ? '/admin' : '/'
  const hash = target === 'home' && options?.anchor ? `#${options.anchor}` : ''
  const search = options?.search ? `?${options.search.replace(/^\?/, '')}` : ''
  const nextUrl = path + search + hash
  if (location.pathname + location.search + location.hash !== nextUrl) {
    history.pushState({}, '', nextUrl)
  }
  officialLocation.value = location.pathname + location.search
  officialRoute.value = target
  if (target === 'home') {
    if (options?.homeTab) {
      officialHomeTab.value = options.homeTab
    }
    if (options?.anchor) {
      requestAnimationFrame(() => {
        setTimeout(() => {
          document.getElementById(options.anchor!)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
        }, 40)
      })
    } else {
      window.scrollTo({ top: 0, behavior: 'smooth' })
    }
  } else {
    window.scrollTo({ top: 0, behavior: 'smooth' })
  }
}

export function openOfficialAuth(mode: 'login' | 'register' | 'reset' = 'login') {
  officialAuthMode.value = mode
  officialAuthOpen.value = true
}

let githubLoaded = false
export async function loadOfficialGithubMeta() {
  if (githubLoaded) return
  githubLoaded = true
  try {
    const res = await fetch('/api/public/github-meta', { cache: 'no-store' })
    if (!res.ok) return
    const data = await res.json()
    if (data?.repository) {
      officialGithubMeta.value = {
        repository: data.repository,
        url: data.url || `https://github.com/${data.repository}`,
        stars: typeof data.stars === 'number' ? data.stars : -1,
        forks: data.forks,
        license: data.license,
      }
    }
  } catch { /* 静默忽略 GitHub 元数据拉取失败 */ }
}

let inFlightAccountLoad: Promise<void> | null = null
export async function loadOfficialSession(force = false) {
  if (officialAccountLoaded.value && !force) return
  if (inFlightAccountLoad && !force) return inFlightAccountLoad
  officialAccountLoading.value = true
  const task = (async () => {
    try {
      const [infoRes, meRes] = await Promise.all([
        fetch('/api/cloud/public-info', { cache: 'no-store' }).catch(() => null),
        fetch('/api/me', { cache: 'no-store' }).catch(() => null),
      ])
      if (infoRes?.ok) {
        const data = await infoRes.json().catch(() => ({}))
        officialCloudInfo.value = {
          cloudMode: Boolean(data.cloudMode),
          registrationEnabled: Boolean(data.registrationEnabled),
          smtpConfigured: Boolean(data.smtpConfigured),
          captchaProvider: (data.captchaProvider === 'turnstile' || data.captchaProvider === 'off') ? data.captchaProvider : 'builtin',
          turnstileSiteKey: typeof data.turnstileSiteKey === 'string' ? data.turnstileSiteKey : '',
        }
      }
      if (!meRes || !meRes.ok) {
        officialUser.value = null
        officialPlan.value = 'free'
        return
      }
      const me = await meRes.json().catch(() => null)
      if (!me || !me.id) {
        officialUser.value = null
        officialPlan.value = 'free'
        return
      }
      officialUser.value = me
      officialPlan.value = me.plan || 'free'
    } catch {
      officialUser.value = null
      officialPlan.value = 'free'
    } finally {
      officialAccountLoading.value = false
      officialAccountLoaded.value = true
      inFlightAccountLoad = null
    }
  })()
  inFlightAccountLoad = task
  return task
}

export async function logoutOfficialSession() {
  if (officialLoggingOut.value) return
  officialLoggingOut.value = true
  try {
    await fetch('/api/logout', { method: 'POST', headers: { 'X-AutoShip-Request': '1' } })
  } catch { /* 忽略退出异常 */ }
  finally {
    officialUser.value = null
    officialPlan.value = 'free'
    officialLoggingOut.value = false
  }
}

export function updateOfficialAvatar(avatar: string) {
  if (officialUser.value) {
    officialUser.value = { ...officialUser.value, avatar }
  }
}

export function updateOfficialPlan(plan: string) {
  officialPlan.value = plan || 'free'
  if (officialUser.value) {
    officialUser.value = { ...officialUser.value, plan: officialPlan.value }
  }
}
