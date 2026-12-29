// 作者：Lethe；创建日期：2026-12-24（2026-12-26 升级为多节日主题状态机）。
// 多节日皮肤状态机：
// 1. 统一支持春节、元旦、端午、中秋、国庆、万圣节、圣诞节（节日前 3 天自动提示）；
// 2. 自动模式下节后保持期结束（次日 00:00 北京时间）自动恢复默认皮肤；
// 3. 设置页「外观 › 节日主题」支持按分类浏览并手动锁定任意节日主题；兼容旧版 "christmas" 配置。
import {
  getHolidayById,
  isValidHolidayId,
  resolveActiveHoliday,
  resolveNextUpcomingHoliday,
  type FxPreset,
  type HolidayDefinition,
  type HolidayOccurrence,
  type HolidayPhase,
} from './holidayRegistry'

export type SeasonalMode = 'auto' | 'manual' | 'off'

export interface SeasonalPreferenceFields {
  seasonalMode: SeasonalMode | string
  seasonalThemeId?: string
  seasonalPromptEnabled?: boolean
  seasonalDecorations: boolean
  seasonalFullTheme: boolean
  seasonalSnowfall: boolean
  seasonalAcceptedSeason: string
  seasonalDismissedSeason: string
  seasonalLastVersion: string
}

export interface ResolvedSeasonalState {
  /** 当前日期是否处于任意受支持节日窗口（节日前 3 天 ~ 节后保持期结束） */
  inWindow: boolean
  /** 当前生效/命中的节日定义（自动非窗口且未手动指定时为 null） */
  holiday: HolidayDefinition | null
  /** 当前命中的节日 ID（无则为空字符串） */
  holidayId: string
  /** 季节唯一键，如 "christmas-2026"、"spring_festival-2027" */
  seasonKey: string
  /** 归一化后的模式 */
  mode: SeasonalMode
  /** 当前皮肤层属性（holidayId 或 "default"） */
  skinId: string
  /** 当前装饰层属性（holidayId 或 "none"） */
  decorId: string
  /** 当前动态特效预设 */
  fxPreset: FxPreset | 'off'
  /** 当前是否处于节日皮肤总生效状态 */
  active: boolean
  /** 自动模式下是否已离开节日窗口但此前曾接受过某季皮肤 */
  expiredAuto: boolean
  /** 第一层：Logo 角标、右上角阻尼轻摆挂饰、导航细线 */
  decorActive: boolean
  /** 第二层：完整节日配色 + 四角氛围背景 */
  fullThemeActive: boolean
  /** 第三层：可选动态氛围粒子特效（飘雪/灯火/桂花/星尘等） */
  snowActive: boolean
  /** 是否应在顶部显示节日装扮轻提示条 */
  shouldPrompt: boolean
  /** 节日阶段 */
  phase: HolidayPhase | 'manual' | 'none'
  /** 距正日天数（>0 倒计时，0 当日，<0 节后） */
  daysUntil: number
  /** 节后恢复日期文字（如 12月26日） */
  endsAtLabel: string
  /** 即将到来的下一个节日（用于非节日时段提示） */
  nextHoliday: HolidayOccurrence | null
  /** 节日问候语 */
  greeting: string
  /** 提示条说明 */
  promptSubtitle: string
}

/** 归一化模式值并兼容旧版 "christmas" */
export function normalizeSeasonalMode(raw?: string): SeasonalMode {
  if (raw === 'manual' || raw === 'christmas') return 'manual'
  if (raw === 'off') return 'off'
  return 'auto'
}

export function resolveEffectiveManualThemeId(prefs: SeasonalPreferenceFields): string {
  if (prefs.seasonalThemeId && isValidHolidayId(prefs.seasonalThemeId)) {
    return prefs.seasonalThemeId.trim()
  }
  if (prefs.seasonalMode === 'christmas') return 'christmas'
  return 'christmas'
}

export interface SeasonalPreviewOverride {
  holidayId: string
  forceActive?: boolean
  decor?: boolean
  fullTheme?: boolean
  snow?: boolean
  prompt?: boolean
}

/** 读取浏览器调试预览参数：支持 ?previewHoliday=<id>&mode=full|decor|fx|snow|prompt 与旧 ?previewChristmas= */
export function readSeasonalPreviewOverride(): SeasonalPreviewOverride | null {
  if (typeof window === 'undefined') return null
  const params = new URLSearchParams(window.location.search)
  const holidayParam = params.get('previewHoliday')?.trim()
  if (holidayParam && isValidHolidayId(holidayParam)) {
    const mode = (params.get('mode') || 'full').trim()
    if (mode === 'prompt') {
      return { holidayId: holidayParam, forceActive: false, decor: false, fullTheme: false, snow: false, prompt: true }
    }
    if (mode === 'decor') {
      return { holidayId: holidayParam, forceActive: true, decor: true, fullTheme: false, snow: false, prompt: false }
    }
    return {
      holidayId: holidayParam,
      forceActive: true,
      decor: true,
      fullTheme: true,
      snow: mode === 'fx' || mode === 'snow' || params.get('previewSnow') === '1',
      prompt: false,
    }
  }
  const skin = params.get('previewChristmas')
  if (!skin) return null
  if (skin === 'prompt') {
    return { holidayId: 'christmas', forceActive: false, decor: false, fullTheme: false, snow: false, prompt: true }
  }
  if (skin === 'decor') {
    return { holidayId: 'christmas', forceActive: true, decor: true, fullTheme: false, snow: params.get('previewSnow') === '1', prompt: false }
  }
  if (skin === 'snow') {
    return { holidayId: 'christmas', forceActive: true, decor: true, fullTheme: true, snow: true, prompt: false }
  }
  return {
    holidayId: 'christmas',
    forceActive: true,
    decor: true,
    fullTheme: true,
    snow: params.get('previewSnow') === '1',
    prompt: false,
  }
}

/** 解析当前时刻的多节日主题生效状态 */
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
  const mode = normalizeSeasonalMode(prefs.seasonalMode)
  const promptEnabled = prefs.seasonalPromptEnabled !== false
  const versionChanged = Boolean(options.justUpdated && options.appVersion && prefs.seasonalLastVersion !== options.appVersion)

  const preview = options.preview
  if (preview) {
    const def = getHolidayById(preview.holidayId) ?? getHolidayById('christmas')!
    const active = Boolean(preview.forceActive)
    const decorActive = Boolean(preview.decor)
    const fullThemeActive = Boolean(preview.fullTheme)
    const snowActive = Boolean(preview.snow)
    return {
      inWindow: true,
      holiday: def,
      holidayId: def.id,
      seasonKey: `${def.id}-${now.getFullYear()}`,
      mode: active ? 'manual' : 'auto',
      skinId: fullThemeActive ? def.id : 'default',
      decorId: decorActive ? def.id : 'none',
      fxPreset: snowActive ? def.fxPreset : 'off',
      active,
      expiredAuto: false,
      decorActive,
      fullThemeActive,
      snowActive,
      shouldPrompt: Boolean(preview.prompt),
      phase: preview.prompt ? 'preview' : 'manual',
      daysUntil: preview.prompt ? 3 : 0,
      endsAtLabel: `${def.dateLabel}`,
      nextHoliday: null,
      greeting: preview.prompt ? def.greetings.preview.replace('{days}', '3') : def.greetings.active,
      promptSubtitle: '节日结束后将自动恢复默认外观，之后仍可在「设置 › 外观 › 节日主题」随时切换。',
    }
  }

  if (mode === 'manual') {
    const targetId = resolveEffectiveManualThemeId(prefs)
    const def = getHolidayById(targetId)
    if (def) {
      const decorActive = Boolean(prefs.seasonalDecorations)
      const fullThemeActive = Boolean(prefs.seasonalFullTheme)
      const snowActive = Boolean(prefs.seasonalSnowfall)
      return {
        inWindow: false,
        holiday: def,
        holidayId: def.id,
        seasonKey: `${def.id}-${now.getFullYear()}`,
        mode,
        skinId: fullThemeActive ? def.id : 'default',
        decorId: decorActive ? def.id : 'none',
        fxPreset: snowActive ? def.fxPreset : 'off',
        active: true,
        expiredAuto: false,
        decorActive,
        fullThemeActive,
        snowActive,
        shouldPrompt: false,
        phase: 'manual',
        daysUntil: 0,
        endsAtLabel: '',
        nextHoliday: resolveNextUpcomingHoliday(now),
        greeting: def.greetings.active,
        promptSubtitle: '当前为手动指定模式，不会随日期自动切换。',
      }
    }
  }

  const occurrence = resolveActiveHoliday(now)
  const nextHoliday = occurrence ? null : resolveNextUpcomingHoliday(now)
  const seasonKey = occurrence?.seasonKey ?? ''
  const accepted = Boolean(seasonKey && prefs.seasonalAcceptedSeason === seasonKey)
  const dismissed = Boolean(seasonKey && prefs.seasonalDismissedSeason === seasonKey)
  const expiredAuto = mode === 'auto' && !occurrence && Boolean(prefs.seasonalAcceptedSeason)

  const activeGate = mode === 'auto' && Boolean(occurrence) && accepted
  const decorActive = activeGate && Boolean(prefs.seasonalDecorations)
  const fullThemeActive = activeGate && Boolean(prefs.seasonalFullTheme)
  const snowActive = activeGate && Boolean(prefs.seasonalSnowfall)
  const def = occurrence?.def ?? null

  const shouldPrompt =
    mode === 'auto' &&
    promptEnabled &&
    Boolean(occurrence) &&
    !accepted &&
    (!dismissed || versionChanged)

  const endsAtLabel = occurrence?.endsAtLabel ?? ''
  const promptSubtitle = endsAtLabel
    ? `${endsAtLabel} 23:59 后自动恢复默认外观，随时可在「设置 › 外观 › 节日主题」调整或切换其他节日。`
    : '节日结束后将自动恢复默认外观，随时可在「设置 › 外观 › 节日主题」调整。'

  return {
    inWindow: Boolean(occurrence),
    holiday: def,
    holidayId: def?.id ?? '',
    seasonKey,
    mode,
    skinId: fullThemeActive && def ? def.id : 'default',
    decorId: decorActive && def ? def.id : 'none',
    fxPreset: snowActive && def ? def.fxPreset : 'off',
    active: activeGate,
    expiredAuto,
    decorActive,
    fullThemeActive,
    snowActive,
    shouldPrompt,
    phase: occurrence?.phase ?? 'none',
    daysUntil: occurrence?.daysUntil ?? 0,
    endsAtLabel,
    nextHoliday,
    greeting: occurrence?.greeting ?? '',
    promptSubtitle,
  }
}

/** 写入 DOM 属性供样式与子窗口读取 */
export function applySeasonalDom(state: {
  skinId?: string
  decorId?: string
  fxPreset?: string
  fullThemeActive: boolean
  decorActive: boolean
  snowActive: boolean
  holidayId?: string
}): void {
  if (typeof document === 'undefined') return
  const root = document.documentElement
  const skin = state.skinId || (state.fullThemeActive ? (state.holidayId || 'christmas') : 'default')
  const decor = state.decorId || (state.decorActive ? (state.holidayId || 'christmas') : 'none')
  const fx = state.snowActive ? (state.fxPreset && state.fxPreset !== 'off' ? state.fxPreset : 'snow') : 'off'
  root.dataset.rustSkin = skin
  root.dataset.rustDecor = decor
  root.dataset.rustFx = fx
  root.dataset.rustSnow = state.snowActive ? 'on' : 'off'
}
