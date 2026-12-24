// 作者：Lethe；创建日期：2026-12-24。
// 双层圣诞暖冬皮肤状态机（参考 WinShun SeasonalTheme）：
// 1. 每年 12 月 1–25 日为圣诞活动窗口，窗口内提示用户换上节日装扮；
// 2. 自动模式下 12 月 26 日 00:00 起自动恢复原皮肤；
// 3. 设置页始终保留开关，25 日过后可切为“手动开启”随时重新启用。

export type SeasonalMode = 'auto' | 'christmas' | 'off'

export interface SeasonalPreferenceFields {
  seasonalMode: SeasonalMode | string
  seasonalDecorations: boolean
  seasonalFullTheme: boolean
  seasonalSnowfall: boolean
  seasonalAcceptedSeason: string
  seasonalDismissedSeason: string
  seasonalLastVersion: string
}

export interface ResolvedSeasonalState {
  /** 当前日期是否处于 12 月 1 日 ~ 12 月 25 日活动窗口 */
  inWindow: boolean
  /** 季节唯一键，如 "christmas-2026" */
  seasonKey: string
  /** 归一化后的模式 */
  mode: SeasonalMode
  /** 当前是否处于圣诞皮肤总生效状态（手动常驻，或自动模式+窗口期+已接受本季） */
  active: boolean
  /** 是否因已过 12 月 25 日而在自动模式下处于待恢复/已恢复态 */
  expiredAuto: boolean
  /** 第一层：Logo 圣诞帽、右上角轻晃挂饰、导航金红/松金细竖条 */
  decorActive: boolean
  /** 第二层：完整暖冬主题（暖奶油松绿 / 烘焙可可烛光金 + 四角松枝插画 + 静雪点） */
  fullThemeActive: boolean
  /** 可选动态飘雪 */
  snowActive: boolean
  /** 是否应在顶部显示节日装扮轻提示条 */
  shouldPrompt: boolean
  /** 节日问候语 */
  greeting: string
  /** 提示条说明 */
  promptSubtitle: string
}

/** 归一化模式值，防止损坏配置 */
export function normalizeSeasonalMode(raw?: string): SeasonalMode {
  if (raw === 'christmas' || raw === 'off' || raw === 'auto') return raw
  return 'auto'
}

/** 每年 12 月 1 日 00:00 至 12 月 25 日 23:59:59 视为圣诞活动窗口 */
export function isChristmasWindow(date = new Date()): boolean {
  const month = date.getMonth() // 0-based: 11 = 12 月
  const day = date.getDate()
  return month === 11 && day >= 1 && day <= 25
}

/** 返回本季唯一键，例如 christmas-2026 */
export function getChristmasSeasonKey(date = new Date()): string {
  return `christmas-${date.getFullYear()}`
}

/** 返回当前日期对应的节日问候 */
export function getChristmasGreeting(date = new Date()): string {
  const month = date.getMonth()
  const day = date.getDate()
  if (month === 11 && day === 24) return '平安夜快乐 · 圣诞装扮已就绪'
  if (month === 11 && day === 25) return '圣诞快乐 · 换上暖冬限定皮肤'
  return '圣诞季已至 · 体验暖冬限定装扮'
}

export interface SeasonalPreviewOverride {
  forceActive?: boolean
  decor?: boolean
  fullTheme?: boolean
  snow?: boolean
  prompt?: boolean
}

/** 读取浏览器调试预览参数，便于在不改本机配置下核对皮肤各状态 */
export function readSeasonalPreviewOverride(): SeasonalPreviewOverride | null {
  if (typeof window === 'undefined') return null
  const params = new URLSearchParams(window.location.search)
  const skin = params.get('previewChristmas')
  if (!skin) return null
  if (skin === 'prompt') {
    return { forceActive: false, decor: false, fullTheme: false, snow: false, prompt: true }
  }
  if (skin === 'decor') {
    return { forceActive: true, decor: true, fullTheme: false, snow: params.get('previewSnow') === '1', prompt: false }
  }
  if (skin === 'snow') {
    return { forceActive: true, decor: true, fullTheme: true, snow: true, prompt: false }
  }
  return {
    forceActive: true,
    decor: true,
    fullTheme: true,
    snow: params.get('previewSnow') === '1',
    prompt: false,
  }
}

/** 解析当前时刻的圣诞双层皮肤生效状态 */
export function resolveSeasonalState(
  prefs: SeasonalPreferenceFields,
  options: {
    appVersion?: string
    justUpdated?: boolean
    now?: Date
    preview?: SeasonalPreviewOverride | null
  } = {},
): ResolvedSeasonalState {
  const now = options.now ?? new Date()
  const inWindow = isChristmasWindow(now)
  const seasonKey = getChristmasSeasonKey(now)
  const mode = normalizeSeasonalMode(prefs.seasonalMode)
  const accepted = prefs.seasonalAcceptedSeason === seasonKey
  const dismissed = prefs.seasonalDismissedSeason === seasonKey
  const versionChanged = Boolean(options.justUpdated && options.appVersion && prefs.seasonalLastVersion !== options.appVersion)
  const greeting = getChristmasGreeting(now)
  const promptSubtitle = '25 日过后将自动恢复原皮肤，之后仍可在「设置 › 外观」随时重新开启。'

  const preview = options.preview
  if (preview) {
    return {
      inWindow: true,
      seasonKey,
      mode: preview.forceActive ? 'christmas' : 'auto',
      active: Boolean(preview.forceActive),
      expiredAuto: false,
      decorActive: Boolean(preview.decor),
      fullThemeActive: Boolean(preview.fullTheme),
      snowActive: Boolean(preview.snow),
      shouldPrompt: Boolean(preview.prompt),
      greeting,
      promptSubtitle,
    }
  }

  const activeGate = mode === 'christmas' || (mode === 'auto' && inWindow && accepted)
  const expiredAuto = mode === 'auto' && !inWindow && accepted
  const decorActive = activeGate && Boolean(prefs.seasonalDecorations)
  const fullThemeActive = activeGate && Boolean(prefs.seasonalFullTheme)
  const snowActive = activeGate && Boolean(prefs.seasonalSnowfall)

  // 25 日及之前且未关闭、或在活动期内刚更新到新版时提示一次
  const shouldPrompt =
    mode === 'auto' &&
    inWindow &&
    !accepted &&
    (!dismissed || versionChanged)

  return {
    inWindow,
    seasonKey,
    mode,
    active: activeGate,
    expiredAuto,
    decorActive,
    fullThemeActive,
    snowActive,
    shouldPrompt,
    greeting,
    promptSubtitle,
  }
}

/** 写入 DOM 属性并缓存到 localStorage，供托盘等子窗口读取 */
export function applySeasonalDom(state: { fullThemeActive: boolean; decorActive: boolean; snowActive: boolean }): void {
  if (typeof document === 'undefined') return
  const root = document.documentElement
  root.dataset.rustSkin = state.fullThemeActive ? 'christmas' : 'default'
  root.dataset.rustDecor = state.decorActive ? 'christmas' : 'none'
  root.dataset.rustSnow = state.snowActive ? 'on' : 'off'
}
