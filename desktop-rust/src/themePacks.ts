// 作者：Lethe；创建日期：2026-12-31。
// 扩展外观包（主题 / 背景配色 / 节日特效）客户端协议封装与动态样式注入。
// 默认内置外观下不加载任何扩展 CSS 或异步引擎 chunk；停用或恢复默认时立即移除节点与属性。
import { desktopRequest } from './desktopClient'

export type ThemePackCategory = 'full' | 'palette' | 'seasonal'
export type ThemePerformanceTier = 'light' | 'medium' | 'high'
export type ThemeChannel = 'stable' | 'beta'
export type ThemePackActionName =
  | 'list'
  | 'refresh'
  | 'install'
  | 'enable'
  | 'disable'
  | 'update'
  | 'remove'
  | 'reset'
  | 'set-palette'
  | 'set-channel'

export interface ThemePaletteItem {
  id: string
  name: string
  mode: 'light' | 'dark'
  colors: string[]
}

export interface ThemeHolidayOverride {
  fxLabel?: string
  decorDesc?: string
  themeDesc?: string
  fxDesc?: string
}

export interface ThemePackManifest {
  id: string
  name: string
  version: string
  author?: string
  description?: string
  kind?: string
  category?: ThemePackCategory | string
  performanceTier?: ThemePerformanceTier | string
  requiresTransparency?: boolean
  requiresWindowTransparency?: boolean
  capabilities?: string[]
  renderEngines?: string[]
  releaseNotes?: string
  preview?: string
  previewUrl?: string
  size?: number
  css?: string
  entryCss?: string
  cssUrl?: string
  pluginCss?: Record<string, string>
  pluginCssUrls?: Record<string, string>
  palettes?: ThemePaletteItem[]
  palettesFile?: string
  palettesUrl?: string
  holidayOverrides?: Record<string, ThemeHolidayOverride> | string
}

export interface ThemePackItem {
  id: string
  manifest: ThemePackManifest
  installedManifest?: ThemePackManifest | null
  installedVersion?: string | null
  installDir?: string | null
  inCatalog?: boolean
  enabled: boolean
  compatible: boolean
  revoked: boolean
  updateAvailable: boolean
  error?: string
  cssUrl?: string
  previewUrl?: string
  size?: number
  category?: ThemePackCategory
  performanceTier?: ThemePerformanceTier
  requiresTransparency?: boolean
  capabilities?: string[]
  palettes?: ThemePaletteItem[]
  holidayOverrides?: Record<string, ThemeHolidayOverride>
}

export interface ThemeOperation {
  id: string
  phase: string
  downloaded: number
  total: number
}

export interface ThemeSnapshot {
  busy: boolean
  marketError: string
  operation: ThemeOperation | null
  channel: ThemeChannel
  activeThemePack: string
  activePalettePack: string
  activePaletteId: string
  activeSeasonalPack: string
  restartRequiredForTransparency?: boolean
  themes: ThemePackItem[]
}

export const THEMES_CHANGED_EVENT = 'yunduo:themes-changed'
export const THEMES_PROGRESS_EVENT = 'yunduo:themes-progress'

export const THEME_LINK_IDS: Record<ThemePackCategory, string> = {
  full: 'opsdeck-theme-pack-full',
  palette: 'opsdeck-theme-pack-palette',
  seasonal: 'opsdeck-theme-pack-seasonal',
}

export const emptyThemeSnapshot = (): ThemeSnapshot => ({
  busy: false,
  marketError: '',
  operation: null,
  channel: 'stable',
  activeThemePack: '',
  activePalettePack: '',
  activePaletteId: '',
  activeSeasonalPack: '',
  restartRequiredForTransparency: false,
  themes: [],
})

const palettesCache = new Map<string, ThemePaletteItem[]>()

function isSafeThemeUrl(raw?: string | null): string {
  const url = (raw || '').trim()
  if (!url) return ''
  if (url.startsWith('/') || url.startsWith('./') || /^https?:\/\//i.test(url)) return url
  return ''
}

function normalizeCategory(raw: unknown): ThemePackCategory {
  if (raw === 'palette') return 'palette'
  if (raw === 'seasonal' || raw === 'seasonal-fx') return 'seasonal'
  return 'full'
}

function normalizePerformanceTier(raw: unknown): ThemePerformanceTier {
  if (raw === 'high' || raw === 'high-gpu') return 'high'
  if (raw === 'medium' || raw === 'medium-gpu') return 'medium'
  return 'light'
}

function normalizeCapabilities(manifest?: any, entry?: any): string[] {
  const raw = entry?.capabilities ?? manifest?.capabilities ?? manifest?.renderEngines ?? entry?.renderEngines
  return Array.isArray(raw) ? raw.filter((cap): cap is string => typeof cap === 'string') : []
}

function joinAssetUrl(baseUrl: unknown, rel: unknown): string {
  const rawRel = typeof rel === 'string' ? rel.trim() : ''
  if (!rawRel) return ''
  if (rawRel.startsWith('/') || /^https?:\/\//i.test(rawRel)) return rawRel
  const base = typeof baseUrl === 'string' ? baseUrl.trim() : ''
  if (!base) return ''
  const cleanBase = base.endsWith('/') ? base : `${base}/`
  const cleanRel = rawRel.replace(/^\/+/, '')
  return isSafeThemeUrl(`${cleanBase}${cleanRel}`)
}

function normalizeHolidayOverrides(raw: unknown): Record<string, ThemeHolidayOverride> | undefined {
  return raw && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, ThemeHolidayOverride>)
    : undefined
}

function normalizeOperation(raw: any): ThemeOperation | null {
  if (!raw || typeof raw !== 'object' || typeof raw.id !== 'string') return null
  return {
    id: raw.id,
    phase: typeof raw.phase === 'string' ? raw.phase : '处理中…',
    downloaded: Number(raw.downloaded) || 0,
    total: Number(raw.total) || 0,
  }
}

export function normalizeThemeSnapshot(raw: any): ThemeSnapshot {
  if (!raw || typeof raw !== 'object') return emptyThemeSnapshot()
  const channel: ThemeChannel = raw.channel === 'beta' ? 'beta' : 'stable'
  const activeObj = raw.active && typeof raw.active === 'object' ? raw.active : {}
  const activeThemePack =
    typeof raw.activeThemePack === 'string'
      ? raw.activeThemePack
      : typeof activeObj.themePack === 'string'
        ? activeObj.themePack
        : ''
  const activePalettePack =
    typeof raw.activePalettePack === 'string'
      ? raw.activePalettePack
      : typeof activeObj.palettePack === 'string'
        ? activeObj.palettePack
        : ''
  const activePaletteId =
    typeof raw.activePaletteId === 'string'
      ? raw.activePaletteId
      : typeof activeObj.paletteId === 'string'
        ? activeObj.paletteId
        : ''
  const activeSeasonalPack =
    typeof raw.activeSeasonalPack === 'string'
      ? raw.activeSeasonalPack
      : typeof activeObj.seasonalPack === 'string'
        ? activeObj.seasonalPack
        : ''

  // 兼容后端 themes.rs 的 { installed, catalog, active, activeOp, error } 协议与前端内部已规范化快照。
  let themes: ThemePackItem[] = []
  if (Array.isArray(raw.themes)) {
    themes = raw.themes
      .filter((item: any) => item && typeof item.id === 'string')
      .map((item: any) => ({
        ...item,
        compatible: item.compatible !== false,
        revoked: Boolean(item.revoked),
        enabled: Boolean(item.enabled),
        updateAvailable: Boolean(item.updateAvailable),
        category: normalizeCategory(item.category ?? item.installedManifest?.category ?? item.installedManifest?.kind ?? item.manifest?.category ?? item.manifest?.kind),
        performanceTier: normalizePerformanceTier(item.performanceTier ?? item.installedManifest?.performanceTier ?? item.manifest?.performanceTier),
        requiresTransparency: Boolean(
          item.requiresTransparency ??
          item.installedManifest?.requiresTransparency ??
          item.installedManifest?.requiresWindowTransparency ??
          item.manifest?.requiresTransparency ??
          item.manifest?.requiresWindowTransparency,
        ),
        capabilities: normalizeCapabilities(item.installedManifest || item.manifest, item),
        holidayOverrides: normalizeHolidayOverrides(
          item.holidayOverrides ?? item.installedManifest?.holidayOverrides ?? item.manifest?.holidayOverrides,
        ),
      }))
  } else {
    const merged = new Map<string, ThemePackItem>()
    const catalogList = Array.isArray(raw.catalog) ? raw.catalog : []
    const installedList = Array.isArray(raw.installed) ? raw.installed : []

    for (const entry of catalogList) {
      const m = entry?.manifest
      if (!m || typeof m.id !== 'string') continue
      merged.set(m.id, {
        id: m.id,
        manifest: m,
        installedManifest: null,
        installedVersion: typeof entry.installedVersion === 'string' ? entry.installedVersion : null,
        inCatalog: true,
        enabled: false,
        compatible: entry.compatible !== false,
        revoked: Boolean(entry.revoked),
        updateAvailable: Boolean(entry.updateAvailable),
        previewUrl: isSafeThemeUrl(entry.previewUrl || m.previewUrl) || undefined,
        size: typeof entry.size === 'number' ? entry.size : m.size,
        category: normalizeCategory(m.category ?? m.kind),
        performanceTier: normalizePerformanceTier(m.performanceTier),
        requiresTransparency: Boolean(m.requiresTransparency ?? m.requiresWindowTransparency),
        capabilities: normalizeCapabilities(m, entry),
        palettes: Array.isArray(m.palettes) ? m.palettes : undefined,
        holidayOverrides: normalizeHolidayOverrides(m.holidayOverrides),
      })
    }

    for (const inst of installedList) {
      const m = inst?.manifest
      if (!m || typeof m.id !== 'string') continue
      const existing = merged.get(m.id)
      const baseUrl = typeof inst.baseUrl === 'string' ? inst.baseUrl : ''
      const cssUrl = isSafeThemeUrl(inst.cssUrl || m.cssUrl) || joinAssetUrl(baseUrl, m.css || m.entryCss)
      const previewUrl =
        existing?.previewUrl ||
        isSafeThemeUrl(inst.previewUrl || m.previewUrl) ||
        joinAssetUrl(baseUrl, m.preview)
      const palettesUrl = isSafeThemeUrl(inst.palettesUrl || m.palettesUrl) || joinAssetUrl(baseUrl, m.palettesFile)
      const installedManifest: ThemePackManifest = {
        ...m,
        cssUrl: cssUrl || m.cssUrl,
        palettesUrl: palettesUrl || m.palettesUrl,
      }
      const isActive = Boolean(
        inst.enabled ||
        m.id === activeThemePack ||
        m.id === activePalettePack ||
        m.id === activeSeasonalPack,
      )
      const palettes = Array.isArray(inst.palettes)
        ? inst.palettes
        : Array.isArray(m.palettes)
          ? m.palettes
          : existing?.palettes
      const holidayOverrides =
        normalizeHolidayOverrides(inst.holidayOverrides) ||
        normalizeHolidayOverrides(m.holidayOverrides) ||
        existing?.holidayOverrides

      merged.set(m.id, {
        ...(existing || {}),
        id: m.id,
        manifest: existing?.manifest || installedManifest,
        installedManifest,
        installedVersion: typeof inst.version === 'string' ? inst.version : m.version,
        installDir: baseUrl || null,
        inCatalog: Boolean(existing?.inCatalog),
        enabled: isActive,
        compatible: inst.compatible !== false && (existing ? existing.compatible : true),
        revoked: Boolean(existing?.revoked),
        updateAvailable: Boolean(inst.updateAvailable ?? existing?.updateAvailable),
        cssUrl: cssUrl || undefined,
        previewUrl: previewUrl || undefined,
        size: existing?.size ?? m.size,
        category: normalizeCategory(m.category ?? m.kind ?? existing?.category),
        performanceTier: normalizePerformanceTier(m.performanceTier ?? existing?.performanceTier),
        requiresTransparency: Boolean(
          m.requiresTransparency ?? m.requiresWindowTransparency ?? existing?.requiresTransparency,
        ),
        capabilities: normalizeCapabilities(installedManifest, inst),
        palettes,
        holidayOverrides,
      })
    }

    themes = [...merged.values()]
  }

  const operation = normalizeOperation(raw.operation ?? raw.activeOp)
  return {
    busy: Boolean(raw.busy ?? operation),
    marketError: typeof raw.marketError === 'string' ? raw.marketError : typeof raw.error === 'string' ? raw.error : '',
    operation,
    channel,
    activeThemePack,
    activePalettePack,
    activePaletteId,
    activeSeasonalPack,
    restartRequiredForTransparency: Boolean(raw.restartRequiredForTransparency),
    themes,
  }
}

export function themePackCategoryOf(item?: ThemePackItem | null): ThemePackCategory {
  const raw =
    item?.category ||
    item?.installedManifest?.category ||
    item?.installedManifest?.kind ||
    item?.manifest?.category ||
    item?.manifest?.kind
  return normalizeCategory(raw)
}

export function themePackCapabilitiesOf(item?: ThemePackItem | null): string[] {
  const list =
    item?.capabilities ||
    item?.installedManifest?.capabilities ||
    item?.installedManifest?.renderEngines ||
    item?.manifest?.capabilities ||
    item?.manifest?.renderEngines
  return Array.isArray(list) ? list.filter((cap): cap is string => typeof cap === 'string') : []
}

export function hasThemeCapability(item: ThemePackItem | null | undefined, capability: string): boolean {
  return themePackCapabilitiesOf(item).includes(capability)
}

export function themePackCssUrlOf(item?: ThemePackItem | null): string {
  return isSafeThemeUrl(item?.cssUrl || item?.installedManifest?.cssUrl || item?.manifest?.cssUrl)
}

export function themePackHolidayOverridesOf(
  item?: ThemePackItem | null,
): Record<string, ThemeHolidayOverride> | undefined {
  return (
    normalizeHolidayOverrides(item?.holidayOverrides) ||
    normalizeHolidayOverrides(item?.installedManifest?.holidayOverrides) ||
    normalizeHolidayOverrides(item?.manifest?.holidayOverrides)
  )
}

export function findThemePack(snapshot: ThemeSnapshot | null | undefined, id?: string): ThemePackItem | null {
  if (!snapshot || !id) return null
  return snapshot.themes.find(item => item.id === id) || null
}

function syncThemeLink(slot: ThemePackCategory, url: string): void {
  if (typeof document === 'undefined') return
  const linkId = THEME_LINK_IDS[slot]
  const existing = document.getElementById(linkId) as HTMLLinkElement | null
  const safeUrl = isSafeThemeUrl(url)
  if (!safeUrl) {
    existing?.remove()
    return
  }
  if (existing) {
    if (existing.getAttribute('href') !== safeUrl) existing.href = safeUrl
    return
  }
  const link = document.createElement('link')
  link.id = linkId
  link.rel = 'stylesheet'
  link.href = safeUrl
  document.head.appendChild(link)
}

export function clearAllThemePackDom(): void {
  if (typeof document === 'undefined') return
  Object.values(THEME_LINK_IDS).forEach(id => document.getElementById(id)?.remove())
  const root = document.documentElement
  delete root.dataset.appearancePack
  delete root.dataset.palettePack
  delete root.dataset.seasonalPack
}

export function applyThemePackDom(snapshot?: ThemeSnapshot | null): void {
  if (typeof document === 'undefined') return
  if (!snapshot) {
    clearAllThemePackDom()
    return
  }
  const root = document.documentElement

  const fullPack = findThemePack(snapshot, snapshot.activeThemePack)
  if (snapshot.activeThemePack && (!fullPack || (fullPack.installedVersion && fullPack.enabled))) {
    root.dataset.appearancePack = snapshot.activeThemePack
    syncThemeLink('full', themePackCssUrlOf(fullPack))
  } else {
    delete root.dataset.appearancePack
    syncThemeLink('full', '')
  }

  const palettePack = findThemePack(snapshot, snapshot.activePalettePack)
  if (snapshot.activePalettePack && (!palettePack || (palettePack.installedVersion && palettePack.enabled))) {
    root.dataset.palettePack = snapshot.activePalettePack
    syncThemeLink('palette', themePackCssUrlOf(palettePack))
  } else {
    delete root.dataset.palettePack
    syncThemeLink('palette', '')
  }

  const seasonalPack = findThemePack(snapshot, snapshot.activeSeasonalPack)
  if (snapshot.activeSeasonalPack && (!seasonalPack || (seasonalPack.installedVersion && seasonalPack.enabled))) {
    root.dataset.seasonalPack = snapshot.activeSeasonalPack
    syncThemeLink('seasonal', themePackCssUrlOf(seasonalPack))
  } else {
    delete root.dataset.seasonalPack
    syncThemeLink('seasonal', '')
  }
}

export async function loadThemePackPalettes(item?: ThemePackItem | null): Promise<ThemePaletteItem[]> {
  if (!item) return []
  const normalize = (list: unknown): ThemePaletteItem[] => {
    if (!Array.isArray(list)) return []
    return list.filter((entry: any): entry is ThemePaletteItem =>
      Boolean(
        entry &&
        typeof entry.id === 'string' &&
        typeof entry.name === 'string' &&
        (entry.mode === 'light' || entry.mode === 'dark') &&
        Array.isArray(entry.colors) &&
        entry.colors.length >= 3,
      ),
    )
  }

  if (Array.isArray(item.palettes) && item.palettes.length) {
    return normalize(item.palettes)
  }

  const url = isSafeThemeUrl(item.installedManifest?.palettesUrl || item.manifest?.palettesUrl)
  if (!url) return []
  const cacheKey = `${item.id}@${item.installedVersion || item.manifest?.version || '0'}:${url}`
  const cached = palettesCache.get(cacheKey)
  if (cached) return cached

  try {
    const response = await fetch(url, { credentials: 'same-origin' })
    if (!response.ok) return []
    const payload = await response.json()
    const items = normalize(Array.isArray(payload) ? payload : payload?.palettes)
    if (items.length) palettesCache.set(cacheKey, items)
    return items
  } catch {
    return []
  }
}

export function emitThemesChanged(snapshot?: ThemeSnapshot): void {
  if (typeof window === 'undefined') return
  window.dispatchEvent(new CustomEvent(THEMES_CHANGED_EVENT, { detail: snapshot }))
}

export async function fetchThemeSnapshot(): Promise<ThemeSnapshot> {
  try {
    const result = await desktopRequest<any>('themes')
    return normalizeThemeSnapshot(result)
  } catch {
    // 浏览器预览模式或桌面端未连接时降级为内置经典空列表，不抛错干扰默认启动。
    return emptyThemeSnapshot()
  }
}

export async function themePackAction(
  action: ThemePackActionName,
  payload: Record<string, unknown> = {},
): Promise<ThemeSnapshot> {
  const result = await desktopRequest<any>('themes', { action, ...payload })
  const snapshot = normalizeThemeSnapshot(result)
  applyThemePackDom(snapshot)
  emitThemesChanged(snapshot)
  return snapshot
}

export function formatThemePackSize(bytes?: number): string {
  if (!bytes || bytes <= 0) return ''
  const units = ['B', 'KB', 'MB', 'GB']
  const index = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)))
  return `${(bytes / 1024 ** index).toFixed(index ? 1 : 0)} ${units[index]}`
}
