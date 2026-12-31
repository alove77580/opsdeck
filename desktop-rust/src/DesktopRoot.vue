<script setup lang="ts">
// 作者：Lethe；创建日期：2026-12-11。
import { computed, defineAsyncComponent, nextTick, onMounted, onUnmounted, reactive, ref, watch, type CSSProperties } from 'vue'
import Icon from './Icon.vue'
import AuraNoticeHost from './AuraNoticeHost.vue'
import EdgeAuraFlash from './EdgeAuraFlash.vue'
import DesktopDialogHost from './DesktopDialogHost.vue'
import DesktopSelectHost from './DesktopSelectHost.vue'
import DesktopSettings from './DesktopSettings.vue'
import SettingsSegmented from './SettingsSegmented.vue'
import WindowControls from './WindowControls.vue'
import StarSupport from './StarSupport.vue'
import DesktopTray from './DesktopTray.vue'
import DesktopUpdater from './DesktopUpdater.vue'
import DesktopUpdateNotesModal from './DesktopUpdateNotesModal.vue'
import DesktopClientAnnouncementModal, { type ClientAnnouncementItem } from './DesktopClientAnnouncementModal.vue'
import SeasonalBackdrop from './SeasonalBackdrop.vue'
import SeasonalOrnament from './SeasonalOrnament.vue'
import SeasonalSnowOverlay from './SeasonalSnowOverlay.vue'
import SeasonalEffectsOverlay from './SeasonalEffectsOverlay.vue'
import SeasonalPrompt from './SeasonalPrompt.vue'
import { applySeasonalDom, readSeasonalPreviewOverride, resolveSeasonalState } from './seasonalTheme'
import { getHolidayById, isValidHolidayId } from './holidayRegistry'
import { buildUpdateModalData, type DesktopUpdateModalData } from './desktopReleases'
import { desktopConfirm } from './desktopDialogs'
import { defaultDesktopPreferences, desktopAction, desktopRequest as desktop, officialDesktopAuth, openExternalUrl, type OfficialDesktopSession } from './desktopClient'
import { DESKTOP_UNREAD_SYNC_EVENT, notify, type DesktopUnreadSyncDetail } from './noticeCenter'
import { installSpotlightCards, themeWaveTransition, triggerEdgeAura } from './uiEffects'
import { setPerformanceMode } from './performanceMode'
import { BACKGROUND_ACTIVITY_EVENT } from './backgroundActivity'
import {
  THEMES_CHANGED_EVENT,
  applyThemePackDom,
  clearAllThemePackDom,
  emptyThemeSnapshot,
  fetchThemeSnapshot,
  findThemePack,
  hasThemeCapability,
  loadThemePackPalettes,
  normalizeThemeSnapshot,
  type ThemePaletteItem,
  type ThemeSnapshot,
} from './themePacks'

// 扩展外观引擎全部按需懒加载：默认外观下不请求 chunk、不挂载 WebGL、不注册增强动画监听器。
const MarryLiquidGlassRenderer = defineAsyncComponent(() => import('./extensions/marry/LiquidGlassRenderer.vue'))
const MarrySeasonalEffectsOverlay = defineAsyncComponent(() => import('./extensions/marry/MarrySeasonalEffectsOverlay.vue'))
const MarrySeasonalOrnament = defineAsyncComponent(() => import('./extensions/marry/MarrySeasonalOrnament.vue'))

const DesktopPluginMarket = defineAsyncComponent(() => import('./DesktopPluginMarket.vue'))
const BusinessApp = defineAsyncComponent(() => import('./App.vue'))
const urlParams = new URLSearchParams(location.search)
const marketMode = urlParams.get('desktopMarket') === '1'
const trayMode = urlParams.get('desktopTray') === '1'
const updaterMode = urlParams.get('desktopUpdater') === '1'
const native = ref(false), ready = ref(false), connected = ref(false), localMode = ref(false), localAccelerate = ref(false), settings = ref(false), pending = ref(false), businessMounted = ref(true)
const business = ref<any>(), settingsPage = ref('general'), settingsFocusNonce = ref(0), origin = ref(''), failure = ref(''), feedback = ref(''), warning = ref(''), appVersion = ref('')
const pendingBusinessAction = ref('')
const mandatoryUpdate = ref<{ current?: string; version?: string; publishedAt?: string; notes?: string; releaseUrl?: string; releases?: any[]; size?: number; ready?: boolean; installMode?: string; message?: string } | null>(null)
const updateNotesModal = ref<DesktopUpdateModalData | null>(null)
const updateBusy = ref(false)
const updatePhase = ref<'idle' | 'downloading' | 'installing'>('idle')
const updateError = ref('')
const clientAnnouncement = ref<ClientAnnouncementItem | null>(null)
const announcementAckBusy = ref(false)
const announcementAckError = ref('')
const ackedClientAnnouncementIds = new Set<string>()
let announcementTimer: ReturnType<typeof setInterval> | undefined
let announcementInitTimer: ReturnType<typeof setTimeout> | undefined
let announcementChecking = false
let lastAnnouncementCheckAt = 0
const mandatoryUpdateModalData = computed<DesktopUpdateModalData | null>(() => {
  if (!mandatoryUpdate.value) return null
  return buildUpdateModalData({
    mode: 'available',
    currentVersion: mandatoryUpdate.value.current || appVersion.value,
    targetVersion: mandatoryUpdate.value.version,
    publishedAt: mandatoryUpdate.value.publishedAt,
    notes: mandatoryUpdate.value.notes,
    releaseUrl: mandatoryUpdate.value.releaseUrl,
    releases: mandatoryUpdate.value.releases,
    size: mandatoryUpdate.value.size,
    ready: mandatoryUpdate.value.ready,
    installMode: mandatoryUpdate.value.installMode,
  })
})
const pluginLauncherOpen = ref(false)
const pluginDockRef = ref<HTMLElement | null>(null)
interface QuickPluginItem {
  id: string
  name: string
  icon: string
  window: string
  settingsWindow: string
  enabled: boolean
  running: boolean
  background: boolean
  version: string
  updateAvailable: boolean
}
const quickPlugins = ref<QuickPluginItem[]>([])
const enabledQuickPlugins = computed(() => quickPlugins.value.filter(p => p.enabled))

function pluginIconFor(id: string) {
  if (id.includes('ai-usage')) return 'activity'
  if (id.includes('config-diff')) return 'file'
  if (id.includes('log-insight')) return 'history'
  if (id.includes('nginx')) return 'globe'
  return 'box'
}

async function refreshQuickPlugins() {
  if (!native.value) return
  try {
    const snap = await desktopAction<any>('plugins', { action: 'list' })
    const list = Array.isArray(snap?.plugins) ? snap.plugins : []
    quickPlugins.value = list
      .filter((p: any) => p?.installedVersion)
      .map((p: any) => {
        const mf = p.installedManifest || p.manifest || {}
        const id = mf.id || p.id || ''
        const settingsWin = mf?.contributes?.settings || ''
        const windows = Array.isArray(mf?.contributes?.windows) ? mf.contributes.windows : []
        const primary = windows.find((w: any) => w.id !== settingsWin)?.id || windows[0]?.id || 'main'
        return {
          id,
          name: mf.name || id,
          icon: pluginIconFor(id),
          window: primary,
          settingsWindow: settingsWin,
          enabled: !!p.enabled,
          running: !!p.running,
          background: !!p.background,
          version: p.installedVersion || mf.version || '',
          updateAvailable: !!p.updateAvailable
        }
      })
      .sort((a: QuickPluginItem, b: QuickPluginItem) => Number(b.enabled) - Number(a.enabled) || a.name.localeCompare(b.name, 'zh-CN'))
  } catch { /* 静默忽略插件列表读取失败 */ }
}
function pushDesktopNotice(message: string, isError = false) {
  if (!message) return
  if (connected.value && !settings.value) {
    if (isError) notify.error(message)
    else notify.success(message)
    return
  }
  if (isError) failure.value = message
  else feedback.value = message
}
async function launchQuickPlugin(item: QuickPluginItem, targetWindow?: string) {
  pluginLauncherOpen.value = false
  try {
    if (!item.enabled) {
      await desktopAction('plugins', { action: 'enable', id: item.id })
      await refreshQuickPlugins()
    }
    await desktopAction('plugins', { action: 'open', id: item.id, window: targetWindow || item.window })
  } catch (error) {
    pushDesktopNotice((error as Error).message, true)
  }
}
function togglePluginLauncher() {
  pluginLauncherOpen.value = !pluginLauncherOpen.value
  if (pluginLauncherOpen.value) void refreshQuickPlugins()
}
function handleDocumentPointerDown(event: PointerEvent) {
  if (!pluginLauncherOpen.value) return
  const target = event.target as Node | null
  if (pluginDockRef.value && target && !pluginDockRef.value.contains(target)) {
    pluginLauncherOpen.value = false
  }
}
watch(business, value => { if (value && pendingBusinessAction.value) { const action = pendingBusinessAction.value; pendingBusinessAction.value = ''; void runAction(action) } })
const config = reactive({ service_profile: 'official', setup_completed: false, mode: 'auto', local_accelerate: false, lan: '', wan: '', theme: 'dark', glass: 'full' })
const setupCompleted = ref(true)
const officialEndpoint = ref('')
const officialSession = ref<OfficialDesktopSession>({ authenticated: false, workspaces: [] })
const authStage = ref<'entry' | 'waiting' | 'workspaces'>('entry')
const selfHostedEntry = ref(false), authorizationUrl = ref(''), manualCode = ref(''), authBusy = ref(false)
const workspacePicker = ref(false)
const activeWorkspace = computed(() => officialSession.value.workspaces.find(w => w.id === officialSession.value.activeWorkspaceId))
let authPoll: ReturnType<typeof setInterval> | undefined
let authPolling = false
function stopAuthPoll() { clearInterval(authPoll); authPoll = undefined }
async function beginOfficialLogin() {
  if (authBusy.value) return
  authBusy.value = true; failure.value = ''; config.service_profile = 'official'; selfHostedEntry.value = false
  try {
    const result = await officialDesktopAuth.begin()
    authorizationUrl.value = result.authorizationUrl; authStage.value = 'waiting'; manualCode.value = ''
    stopAuthPoll()
    authPoll = setInterval(() => { void pollAuthCallback() }, 1200)
    await openExternalUrl(authorizationUrl.value)
  } catch (error) { failure.value = (error as Error).message }
  finally { authBusy.value = false }
}
async function pollAuthCallback() {
  if (authPolling || authBusy.value || authStage.value !== 'waiting') return
  authPolling = true
  try {
    const session = await officialDesktopAuth.session()
    if (session.callback) await exchangeOfficialCode(session.callback.code, session.callback.state)
    else if (!session.authorizationUrl) { stopAuthPoll(); authStage.value = 'entry'; failure.value = '授权已超时，请重新登录' }
  } catch { /* 网络短暂中断时保留手动授权入口。 */ }
  finally { authPolling = false }
}
async function exchangeOfficialCode(code: string, state?: string) {
  if (authBusy.value || authStage.value !== 'waiting' || !code.trim()) return
  authBusy.value = true; failure.value = ''
  try {
    officialSession.value = await officialDesktopAuth.exchange(code, state)
    stopAuthPoll(); manualCode.value = ''; authStage.value = 'workspaces'; workspacePicker.value = true
  } catch (error) { failure.value = (error as Error).message }
  finally { authBusy.value = false }
}
async function cancelOfficialLogin() {
  if (authBusy.value) return
  try { await officialDesktopAuth.cancel(); stopAuthPoll(); authStage.value = 'entry'; manualCode.value = ''; failure.value = '' }
  catch (error) { failure.value = (error as Error).message }
}
async function refreshWorkspaces() {
  authBusy.value = true; failure.value = ''
  try { officialSession.value = await officialDesktopAuth.refresh() }
  catch (error) { failure.value = (error as Error).message }
  finally { authBusy.value = false }
}
async function selectWorkspace(id: string) {
  if (authBusy.value || pending.value) return
  if (connected.value && unsafe()) { failure.value = '请先完成操作或保存内容，再切换空间'; return }
  if (connected.value && !await desktopConfirm('切换工作空间会刷新工作台并关闭当前终端，是否继续？')) return
  authBusy.value = true; failure.value = ''
  try {
    officialSession.value = await officialDesktopAuth.select(id)
    workspacePicker.value = false
    if (connected.value) { location.reload(); return }
    config.service_profile = 'official'
    await completeSetup()
  } catch (error) { failure.value = (error as Error).message }
  finally { authBusy.value = false }
}
async function showWorkspaces() { workspacePicker.value = true; authStage.value = 'workspaces'; await refreshWorkspaces() }
function officialSessionCleared() {
  if (config.service_profile !== 'official') return
  stopAuthPoll(); connected.value = false; setupCompleted.value = false; config.setup_completed = false
  officialSession.value = { authenticated: false, workspaces: [] }; authStage.value = 'entry'; workspacePicker.value = false
  clearTimeout(retryTimer)
}
const preferences = reactive({ ...defaultDesktopPreferences })
const connectionLabel = computed(() => {
  if (config.service_profile === 'official') return '官方云端 + 本机加速'
  const base = origin.value === config.lan ? '远程 · 内网' : '远程 · 外网'
  return localAccelerate.value ? `${base} + 本机加速` : base
})
function syncLocalAccelerateFlag(active: boolean) {
  localAccelerate.value = active
  localMode.value = false
  document.documentElement.dataset.opsdeckLocalAccelerate = active ? 'true' : 'false'
  document.documentElement.dataset.opsdeckLocalMode = active ? 'true' : 'false'
  window.dispatchEvent(new CustomEvent('opsdeck:local-accelerate-changed', { detail: { active } }))
}
const systemTheme = matchMedia('(prefers-color-scheme: dark)')
const systemDark = ref(systemTheme.matches)
const resolvedTheme = computed(() => config.theme === 'system' ? (systemDark.value ? 'dark' : 'light') : config.theme)
const themeSnapshot = ref<ThemeSnapshot>(emptyThemeSnapshot())
const loadedPalettes = ref<ThemePaletteItem[]>([])
const backgroundStyle = ref<CSSProperties>({})
let paletteSyncSeq = 0
let bgStyleSeq = 0
let extensionGen = 0
let disposeUiEffectsV2: (() => void) | undefined
let disposeDecorativeClock: (() => void) | undefined
let disposePageReveal: (() => void) | undefined

const activeFullPackItem = computed(() => {
  const item = findThemePack(themeSnapshot.value, themeSnapshot.value.activeThemePack)
  return item && item.installedVersion && item.enabled ? item : null
})
const activePalettePackItem = computed(() => {
  const item = findThemePack(themeSnapshot.value, themeSnapshot.value.activePalettePack)
  return item && item.installedVersion && item.enabled ? item : null
})
const activeSeasonalPackItem = computed(() => {
  const item = findThemePack(themeSnapshot.value, themeSnapshot.value.activeSeasonalPack)
  return item && item.installedVersion && item.enabled ? item : null
})
const activeBackgroundPalette = computed(() => {
  if (!activePalettePackItem.value || !themeSnapshot.value.activePaletteId) return undefined
  return loadedPalettes.value.find(item => item.id === themeSnapshot.value.activePaletteId)
})
const mountLiquidGlass = computed(() =>
  Boolean(
    activeFullPackItem.value &&
    hasThemeCapability(activeFullPackItem.value, 'liquid-glass-v1') &&
    config.glass !== 'reduced',
  ),
)
const useUiEffectsV2 = computed(() =>
  Boolean(
    activeFullPackItem.value &&
    hasThemeCapability(activeFullPackItem.value, 'ui-effects-v2') &&
    config.glass !== 'reduced',
  ),
)
const useDecorativeClock = computed(() =>
  Boolean(
    activeFullPackItem.value &&
    (hasThemeCapability(activeFullPackItem.value, 'ui-effects-v2') || hasThemeCapability(activeFullPackItem.value, 'liquid-glass-v1')) &&
    config.glass !== 'reduced',
  ),
)
const usePageReveal = computed(() =>
  Boolean(
    activeFullPackItem.value &&
    hasThemeCapability(activeFullPackItem.value, 'page-reveal-v1') &&
    config.glass !== 'reduced',
  ),
)
const useMarrySeasonal = computed(() =>
  Boolean(
    activeSeasonalPackItem.value &&
    hasThemeCapability(activeSeasonalPackItem.value, 'seasonal-fx-v2') &&
    config.glass !== 'reduced',
  ),
)

function disposeExtensionEngines() {
  extensionGen++
  disposeUiEffectsV2?.(); disposeUiEffectsV2 = undefined
  disposeDecorativeClock?.(); disposeDecorativeClock = undefined
  disposePageReveal?.(); disposePageReveal = undefined
}

function syncExtensionEngines() {
  const wantUi = useUiEffectsV2.value
  const wantClock = useDecorativeClock.value
  const wantReveal = usePageReveal.value
  if (!wantUi && disposeUiEffectsV2) { disposeUiEffectsV2(); disposeUiEffectsV2 = undefined }
  if (!wantClock && disposeDecorativeClock) { disposeDecorativeClock(); disposeDecorativeClock = undefined }
  if (!wantReveal && disposePageReveal) { disposePageReveal(); disposePageReveal = undefined }
  if (!wantUi && !wantClock && !wantReveal) {
    extensionGen++
    return
  }
  const gen = ++extensionGen
  if (wantUi && !disposeUiEffectsV2) {
    void import('./extensions/marry/uiEffectsV2').then(mod => {
      if (disposed || gen !== extensionGen || !useUiEffectsV2.value || disposeUiEffectsV2) return
      disposeUiEffectsV2 = mod.installLiquidControls()
    }).catch(() => {})
  }
  if (wantClock && !disposeDecorativeClock) {
    void import('./extensions/marry/decorativeAnimationClock').then(mod => {
      if (disposed || gen !== extensionGen || !useDecorativeClock.value || disposeDecorativeClock) return
      disposeDecorativeClock = mod.installDecorativeAnimationClock()
    }).catch(() => {})
  }
  if (wantReveal && !disposePageReveal) {
    void import('./extensions/marry/pageReveal').then(mod => {
      if (disposed || gen !== extensionGen || !usePageReveal.value || disposePageReveal) return
      disposePageReveal = mod.installPageRevealObserver()
    }).catch(() => {})
  }
}

watch(activeBackgroundPalette, palette => {
  const seq = ++bgStyleSeq
  if (!palette) {
    backgroundStyle.value = {}
    return
  }
  void import('./extensions/marry/backgroundPalettes').then(mod => {
    if (disposed || seq !== bgStyleSeq || activeBackgroundPalette.value?.id !== palette.id) return
    backgroundStyle.value = mod.backgroundPaletteStyle(palette)
  }).catch(() => {
    if (seq === bgStyleSeq) backgroundStyle.value = {}
  })
}, { immediate: true })

watch([useUiEffectsV2, useDecorativeClock, usePageReveal], () => {
  if (ready.value) syncExtensionEngines()
})

async function syncLoadedPalettes() {
  const seq = ++paletteSyncSeq
  const pack = activePalettePackItem.value
  if (!pack) {
    loadedPalettes.value = []
    return
  }
  const list = await loadThemePackPalettes(pack)
  if (!disposed && seq === paletteSyncSeq) loadedPalettes.value = list
}

function applyThemeSnapshot(snap: ThemeSnapshot) {
  themeSnapshot.value = snap
  preferences.activeThemePack = snap.activeThemePack
  preferences.activePalettePack = snap.activePalettePack
  preferences.activePaletteId = snap.activePaletteId
  preferences.activeSeasonalPack = snap.activeSeasonalPack
  applyThemePackDom(snap)
  void syncLoadedPalettes()
  if (ready.value) syncExtensionEngines()
}

async function refreshThemeSnapshot(incoming?: unknown) {
  if (incoming && typeof incoming === 'object' && Array.isArray((incoming as any).themes)) {
    applyThemeSnapshot(normalizeThemeSnapshot(incoming))
    return
  }
  if (!native.value) return
  const snap = await fetchThemeSnapshot()
  if (!disposed) applyThemeSnapshot(snap)
}

function onThemesChangedEvent(event: Event) {
  const detail = (event as CustomEvent).detail
  void refreshThemeSnapshot(detail)
}
const seasonalNow = ref(new Date())
const justUpdatedSeasonal = ref(false)
const promptHiddenInSession = ref(false)
const seasonalPreview = readSeasonalPreviewOverride()
let seasonalClockTimer: ReturnType<typeof setInterval> | undefined
let notifiedExpiredSeason = ''
const seasonalState = computed(() =>
  resolveSeasonalState(preferences, {
    appVersion: appVersion.value,
    justUpdated: justUpdatedSeasonal.value,
    now: seasonalNow.value,
    preview: seasonalPreview,
  })
)
const activeBackdropHolidayId = computed(() =>
  seasonalState.value.skinId !== 'default'
    ? seasonalState.value.skinId
    : (seasonalState.value.holidayId || 'christmas')
)
const activeDecorHolidayId = computed(() =>
  seasonalState.value.decorId !== 'none'
    ? seasonalState.value.decorId
    : (seasonalState.value.holidayId || 'christmas')
)
const activeDecorBadgeSrc = computed(() =>
  getHolidayById(activeDecorHolidayId.value)?.assets.badge || '/seasonal/santa-hat.svg'
)
let focusBefore: HTMLElement | null = null, retryTimer: ReturnType<typeof setTimeout> | undefined, idleTimer: ReturnType<typeof setTimeout> | undefined
let noticeTimer: ReturnType<typeof setInterval> | undefined, updateTimer: ReturnType<typeof setInterval> | undefined
let disposed = false, polling = false, nativeSuspended = false, account = '', seen = new Set<string>()
let updateRevision = 0, savedUpdateChannel = preferences.updateChannel
let autoDownloadKey = ''
let autoDownloadBusy = false
watch(() => preferences.updateChannel, () => {
  updateRevision++
  autoDownloadKey = ''
  autoDownloadBusy = false
  mandatoryUpdate.value = null
  updateError.value = ''
}, { flush: 'sync' })
let disposeSpotlight: (() => void) | undefined
function persistAppearanceLocal() {
  const skin = seasonalState.value.skinId
  const decor = seasonalState.value.decorId
  try {
    localStorage.setItem('opsdeck-rust-appearance', JSON.stringify({
      theme: config.theme,
      glass: config.glass,
      skin,
      decor,
      seasonalMode: preferences.seasonalMode,
      seasonalThemeId: preferences.seasonalThemeId,
      seasonalPromptEnabled: preferences.seasonalPromptEnabled,
      seasonalDecorations: preferences.seasonalDecorations,
      seasonalFullTheme: preferences.seasonalFullTheme,
      seasonalSnowfall: preferences.seasonalSnowfall,
      seasonalAcceptedSeason: preferences.seasonalAcceptedSeason,
      seasonalDismissedSeason: preferences.seasonalDismissedSeason,
      seasonalLastVersion: preferences.seasonalLastVersion,
    }))
  } catch { /* 存储受限时仅本次生效。 */ }
}
function appearance() {
  systemDark.value = systemTheme.matches
  const resolved = config.theme === 'system' ? systemTheme.matches ? 'dark' : 'light' : config.theme
  document.documentElement.dataset.rustTheme = resolved
  document.documentElement.dataset.rustGlass = config.glass
  document.documentElement.dataset.rustAurora = String(preferences.auroraGlow !== false && config.glass !== 'reduced')
  document.documentElement.dataset.desktopPet = String(preferences.desktopPet)
  applySeasonalDom(seasonalState.value)
  setPerformanceMode(config.glass === 'reduced')
  if (ready.value && !seasonalPreview) persistAppearanceLocal()
}
watch(
  () => [
    config.theme,
    config.glass,
    preferences.desktopPet,
    preferences.auroraGlow,
    seasonalState.value.skinId,
    seasonalState.value.decorId,
    seasonalState.value.fxPreset,
    seasonalState.value.snowActive,
  ],
  appearance,
  { immediate: true },
)
async function applySeasonalAction(kind: 'full' | 'decor' | 'dismiss', event?: MouseEvent) {
  promptHiddenInSession.value = true
  const seasonKey = seasonalState.value.seasonKey
  const holidayId = seasonalState.value.holidayId || 'christmas'
  const holidayName = seasonalState.value.holiday?.name || '节日'
  const holidayShort = seasonalState.value.holiday?.shortName || '节日'
  const endsAtLabel = seasonalState.value.endsAtLabel
  const mutate = () => {
    preferences.seasonalLastVersion = appVersion.value || ''
    if (kind === 'dismiss') {
      preferences.seasonalDismissedSeason = seasonKey
    } else {
      preferences.seasonalMode = seasonalState.value.inWindow ? 'auto' : 'manual'
      preferences.seasonalThemeId = holidayId
      preferences.seasonalAcceptedSeason = seasonKey
      preferences.seasonalDismissedSeason = ''
      preferences.seasonalDecorations = true
      preferences.seasonalFullTheme = kind === 'full'
      if (kind === 'full') preferences.seasonalSnowfall = true
    }
    appearance()
  }
  if (kind === 'dismiss') mutate()
  else themeWaveTransition(event, mutate)
  if (native.value) {
    try {
      await desktop('preferences', {
        theme: config.theme,
        glass: config.glass,
        skin: seasonalState.value.skinId,
        decor: seasonalState.value.decorId,
        desktop: { ...preferences },
      })
    } catch { /* 本地状态已立即生效，静默忽略后台同步失败 */ }
  } else if (!seasonalPreview) {
    persistAppearanceLocal()
  }
  if (kind === 'full') {
    const endDesc = endsAtLabel ? `${endsAtLabel} 过后将自动恢复默认外观，` : ''
    notify.aurora(`已换上${holidayShort}主题`, {
      eyebrow: '节日主题',
      body: `${endDesc}随时可在「设置 › 外观 › 节日主题」切换或关闭特效。`,
      duration: 6000,
    })
  } else if (kind === 'decor') {
    notify.success(`已开启${holidayName}装扮`)
  }
}
function checkSeasonalRollover() {
  const prevActive = seasonalState.value.active
  const prevHolidayName = seasonalState.value.holiday?.name || '节日'
  const prevSeasonKey = seasonalState.value.seasonKey
  seasonalNow.value = new Date()
  if (prevActive && !seasonalState.value.active && seasonalState.value.expiredAuto && notifiedExpiredSeason !== prevSeasonKey) {
    notifiedExpiredSeason = prevSeasonKey
    appearance()
    if (native.value) {
      void desktop('preferences', {
        theme: config.theme,
        glass: config.glass,
        skin: 'default',
        decor: 'none',
        desktop: { ...preferences },
      }).catch(() => {})
    }
    notify.aurora(`${prevHolidayName}已过，已自动恢复原外观`, {
      eyebrow: '节日主题',
      body: '如需继续体验该主题或其他节日皮肤，可在「设置 › 外观 › 节日主题」随时开启。',
      duration: 7000,
    })
  }
}
let themeToggleSeq = 0
let pendingThemeValue: 'dark' | 'light' | null = null
async function toggleTheme(event?: MouseEvent) {
  const base = pendingThemeValue ?? (resolvedTheme.value === 'dark' ? 'dark' : 'light')
  const next: 'dark' | 'light' = base === 'dark' ? 'light' : 'dark'
  const seq = ++themeToggleSeq
  pendingThemeValue = next
  // startViewTransition 的回调在下一帧微任务执行，后端请求必须直接发送目标值 next，避免把旧主题广播回覆盖界面。
  themeWaveTransition(event, () => {
    config.theme = next
    appearance()
  })
  if (native.value) {
    try {
      await desktop('preferences', {
        theme: next,
        glass: config.glass,
        skin: seasonalState.value.skinId,
        decor: seasonalState.value.decorId,
        desktop: { ...preferences },
      })
    } catch { /* 外观已即时生效，静默忽略后台同步失败。 */ }
    finally {
      if (seq === themeToggleSeq) pendingThemeValue = null
    }
  } else if (seq === themeToggleSeq) {
    pendingThemeValue = null
  }
}
function scheduleRetry() {
  clearTimeout(retryTimer)
  if (!disposed && native.value && !connected.value && setupCompleted.value) retryTimer = setTimeout(() => { if (settings.value) scheduleRetry(); else void connect() }, 15000)
}
async function completeSetup() {
  config.setup_completed = true
  setupCompleted.value = true
  await connect(false)
  if (!connected.value && failure.value) {
    setupCompleted.value = false
  }
}
const serviceProfileQuickOptions = [
  { value: 'official', label: '官方云端' },
  { value: 'self_hosted', label: '私有部署' }
]

async function switchServiceProfile(nextProfile: 'official' | 'self_hosted') {
  if (pending.value || config.service_profile === nextProfile) return
  config.service_profile = nextProfile
  // 切换服务模式后自动关闭设置页
  settings.value = false
  failure.value = ''
  if (nextProfile === 'self_hosted' && !config.lan.trim() && !config.wan.trim()) {
    pushDesktopNotice('请先填写私有部署的内网或外网地址后再应用连接')
    openSettings('connection')
    return
  }
  await connect(true)
}

async function connect(manual = false) {
  if (!native.value || pending.value || disposed) return
  if (config.service_profile === 'official' && (!officialSession.value.authenticated || !officialSession.value.activeWorkspaceId)) {
    connected.value = false; setupCompleted.value = false
    if (officialSession.value.authenticated) { authStage.value = 'workspaces'; workspacePicker.value = true }
    return
  }
  if (!config.setup_completed && !manual) return
  const prevOrigin = origin.value
  const prevAccelerate = localAccelerate.value
  if (manual && connected.value && !await desktopConfirm('应用连接设置可能会刷新工作区或重连终端，确定继续？')) return
  if (manual && unsafe()) { failure.value = '请先完成当前操作或保存编辑内容，再调整连接设置。'; return }
  clearTimeout(retryTimer); const wasConnected = connected.value; pending.value = true; failure.value = ''
  try {
    const payload = { ...config, setup_completed: true }
    const result = await desktop<{ origin: string; localMode?: boolean; localAccelerate?: boolean; setupCompleted?: boolean; serviceProfile?: string; officialEndpoint?: string }>('connect', payload)
    if (disposed) return
    config.setup_completed = true
    setupCompleted.value = true
    if (result.serviceProfile) config.service_profile = result.serviceProfile
    if (result.officialEndpoint) officialEndpoint.value = result.officialEndpoint
    origin.value = result.origin
    const nextAccel = Boolean(result.localAccelerate)
    syncLocalAccelerateFlag(nextAccel)
    if (wasConnected && prevOrigin && prevOrigin !== result.origin) {
      location.reload()
    } else if (wasConnected) {
      settings.value = false
      if (prevAccelerate !== nextAccel) {
        pushDesktopNotice(nextAccel ? '已开启本机直连加速（远程协作与历史数据保持不变）' : '已关闭本机直连加速，恢复纯远程工作台通道')
      }
    } else {
      connected.value = true; settings.value = false; businessMounted.value = true; void pollNotifications()
    }
    visibility()
  } catch (error) { if (!disposed) failure.value = (error as Error).message }
  finally { pending.value = false; scheduleRetry() }
}
function unsafe() { return document.documentElement.dataset.opsdeckUnsaved === 'true' || document.documentElement.dataset.opsdeckBusy === 'true' }
async function windowAction(action: string) {
  if (!native.value) return
  if (action === 'close' && unsafe() && !await desktopConfirm('当前存在未保存内容或进行中的操作，确定关闭客户端？')) return
  try { await desktop('window/' + action, {}) } catch (error) { pushDesktopNotice((error as Error).message, true) }
}
function closeRequested() { void windowAction('close') }
async function openPluginMarket(tab?: 'plugins' | 'themes') {
  pluginLauncherOpen.value = false
  try {
    if (tab) await desktop('window/market/open', { tab })
    else await desktopAction('plugin-market')
  } catch (error) { pushDesktopNotice((error as Error).message, true) }
}
function openSettings(page = 'general') {
  if (page === 'plugins') { void openPluginMarket(); return }
  if (!settings.value) focusBefore = document.activeElement as HTMLElement
  settingsPage.value = page
  settingsFocusNonce.value += 1
  settings.value = true
}
async function openUpdateNotes(payload?: {
  mode?: 'available' | 'history'
  version?: string
  publishedAt?: string
  notes?: string
  releaseUrl?: string
  releases?: any[]
  size?: number
  ready?: boolean
  installMode?: string
}) {
  if (settings.value) {
    if (!await saveSettings()) {
      if (failure.value) pushDesktopNotice(failure.value, true)
      return
    }
    settings.value = false
  }
  updateNotesModal.value = buildUpdateModalData({
    mode: payload?.mode || 'history',
    currentVersion: appVersion.value,
    targetVersion: payload?.version || appVersion.value,
    publishedAt: payload?.publishedAt,
    notes: payload?.notes,
    releaseUrl: payload?.releaseUrl,
    releases: payload?.releases,
    size: payload?.size,
    ready: payload?.ready,
    installMode: payload?.installMode,
  })
}
async function saveSettings() {
  if (pending.value) return false
  pending.value = true; failure.value = ''; feedback.value = ''
  try {
    const channel = preferences.updateChannel
    if (native.value) {
      await desktop('preferences', {
        theme: config.theme,
        glass: config.glass,
        skin: seasonalState.value.skinId,
        decor: seasonalState.value.decorId,
        desktop: { ...preferences },
      })
    }
    if (savedUpdateChannel !== channel) {
      savedUpdateChannel = channel
      if (preferences.autoCheckUpdates) void checkForMandatoryUpdate()
    }
    appearance(); visibility(); return true
  } catch (error) { failure.value = (error as Error).message; return false }
  finally { pending.value = false }
}
async function closeSettings() { if (await saveSettings()) { settings.value = false; focusBefore?.focus() } }
function keydown(event: KeyboardEvent) {
  if (event.defaultPrevented) return
  if (event.key === 'Escape' && updateNotesModal.value) { updateNotesModal.value = null; return }
  if (event.key === 'Escape' && pluginLauncherOpen.value) { pluginLauncherOpen.value = false; return }
  if (event.key === 'Escape' && settings.value) void closeSettings()
  if (event.key === 'Tab' && settings.value) {
    const elements = [...(document.querySelector('.desktop-settings')?.querySelectorAll<HTMLElement>('button:not(:disabled),input:not(:disabled),select:not(:disabled),textarea:not(:disabled)') || [])], first = elements[0], last = elements.at(-1)
    if (event.shiftKey && document.activeElement === first) { last?.focus(); event.preventDefault() }
    else if (!event.shiftKey && document.activeElement === last) { first?.focus(); event.preventDefault() }
  }
}
watch(settings, async value => {
  if (value) {
    pluginLauncherOpen.value = false
    await nextTick()
    document.querySelector<HTMLElement>('.desktop-settings button')?.focus()
  } else if (native.value) {
    void refreshQuickPlugins()
  }
})
watch(connected, value => { if (value && native.value) void refreshQuickPlugins() })
function setSuspendedFlag(suspended: boolean) {
  const value = suspended ? 'true' : 'false'
  if (document.documentElement.dataset.rustSuspended === value) return
  document.documentElement.dataset.rustSuspended = value
  window.dispatchEvent(new Event(BACKGROUND_ACTIVITY_EVENT))
}
function visibility() {
  clearTimeout(idleTimer)
  if (!document.hidden && !nativeSuspended) { checkSeasonalRollover(); setSuspendedFlag(false); businessMounted.value = true; return }
  setSuspendedFlag(true)
  if (preferences.suspendInBackground && !settings.value && !unsafe()) {
    businessMounted.value = false
    if (native.value) void desktopAction('trim-memory').catch(() => {})
    return
  }
  if (preferences.unloadWhenIdle && !settings.value) idleTimer = setTimeout(() => { if ((document.hidden || nativeSuspended) && !unsafe()) businessMounted.value = false }, preferences.unloadAfterMinutes * 60000)
}
async function silentDownloadUpdate(version: string, channel: string, revision: number) {
  const key = `${channel}:${version}`
  if (!native.value || disposed || autoDownloadBusy || autoDownloadKey === key) return
  autoDownloadBusy = true
  autoDownloadKey = key
  try {
    const result = await desktopAction<any>('update-download', { channel })
    if (disposed || revision !== updateRevision || preferences.updateChannel !== channel) return
    if (mandatoryUpdate.value && mandatoryUpdate.value.version === version) {
      mandatoryUpdate.value = {
        ...mandatoryUpdate.value,
        ready: true,
        installMode: result?.installMode || mandatoryUpdate.value.installMode,
        message: result?.message || '更新包已下载完成，点击重启并自动更新',
      }
      notify.aurora(`新版本 v${version} 已下载完成`, {
        eyebrow: '云舵客户端更新',
        body: '已在后台静默下载完成，点击顶部更新按钮或弹窗即可重启并自动更新。',
        duration: 10000,
        dedupeKey: `desktop:update-ready:${version}`,
      })
    }
  } catch {
    // 静默下载失败时不打扰用户，保留重试机会并允许手动点击更新；仅清理同代同通道状态
    if (revision === updateRevision && preferences.updateChannel === channel) autoDownloadKey = ''
  } finally {
    if (revision === updateRevision && preferences.updateChannel === channel) autoDownloadBusy = false
  }
}
watch(() => preferences.autoDownloadUpdates, enabled => {
  if (enabled && mandatoryUpdate.value && !mandatoryUpdate.value.ready && mandatoryUpdate.value.version && mandatoryUpdate.value.installMode !== 'manual') {
    void silentDownloadUpdate(mandatoryUpdate.value.version, preferences.updateChannel, updateRevision)
  }
})
async function checkClientAnnouncement(force = false) {
  if (!native.value || disposed || announcementChecking || clientAnnouncement.value) return
  const now = Date.now()
  if (!force && now - lastAnnouncementCheckAt < 5 * 60000) return
  announcementChecking = true
  lastAnnouncementCheckAt = now
  try {
    const result = await desktop<{ item?: ClientAnnouncementItem | null }>('client-announcement')
    if (disposed || clientAnnouncement.value) return
    const item = result?.item
    if (item && item.id && !ackedClientAnnouncementIds.has(item.id)) {
      announcementAckError.value = ''
      clientAnnouncement.value = item
    }
  } catch { /* 网络或官方公告接口暂不可达时静默等待下轮检查 */ }
  finally {
    announcementChecking = false
  }
}
async function ackClientAnnouncement() {
  const item = clientAnnouncement.value
  if (!item || announcementAckBusy.value) return
  announcementAckBusy.value = true
  announcementAckError.value = ''
  try {
    await desktop('client-announcement/ack', { id: item.id })
    ackedClientAnnouncementIds.add(item.id)
    clientAnnouncement.value = null
  } catch (error) {
    announcementAckError.value = (error as Error).message || '确认状态保存失败，请重试'
  } finally {
    announcementAckBusy.value = false
  }
}
function handleWindowFocusAnnouncement() {
  if (!document.hidden) void checkClientAnnouncement(false)
}
async function checkForMandatoryUpdate() {
  if (!native.value || disposed) return
  const revision = updateRevision
  const channel = preferences.updateChannel
  try {
    const info = await desktopAction<any>('update-status', { channel })
    if (disposed || revision !== updateRevision || info.channel !== channel) return
    if (info?.current) appVersion.value = info.current
    if (info?.hasUpdate) {
      mandatoryUpdate.value = {
        current: info.current || appVersion.value,
        version: info.version,
        publishedAt: info.publishedAt || '',
        notes: info.notes || '',
        releaseUrl: info.releaseUrl || '',
        releases: Array.isArray(info.releases) ? info.releases : undefined,
        size: info.size || 0,
        ready: !!info.ready,
        installMode: info.installMode,
        message: info.message || ''
      }
      updateError.value = ''
      if (preferences.autoDownloadUpdates && !info.ready && info.version && info.installMode !== 'manual') {
        void silentDownloadUpdate(info.version, channel, revision)
      }
    } else mandatoryUpdate.value = null
  } catch { /* 网络暂不可达时等待下轮检测 */ }
}
async function performMandatoryUpdate() {
  if (updateBusy.value || !mandatoryUpdate.value) return
  const isReady = Boolean(mandatoryUpdate.value.ready && mandatoryUpdate.value.installMode !== 'manual')
  if (unsafe() && !await desktopConfirm(
    isReady
      ? '更新将重启客户端并自动应用新版，当前存在未保存内容或进行中的操作，确定继续？'
      : '更新将关闭主窗口并切换为独立更新窗口，当前存在未保存内容或进行中的操作，确定继续？'
  )) return
  updateBusy.value = true
  updateError.value = ''
  const revision = updateRevision
  const channel = preferences.updateChannel
  try {
    if (isReady) {
      updatePhase.value = 'installing'
      await desktopAction('update-install', { channel })
      return
    }
    updatePhase.value = 'downloading'
    await desktopAction('update-start', {
      channel,
      version: mandatoryUpdate.value.version,
      size: mandatoryUpdate.value.size,
    })
  } catch (error) {
    if (revision !== updateRevision) return
    updatePhase.value = 'idle'
    updateError.value = (error as Error).message || (isReady ? '无法启动重启更新，请重试' : '无法启动独立更新窗口，请重试')
    updateBusy.value = false
  }
}
function performPreviewUpgrade() {
  if (mandatoryUpdate.value) {
    updateNotesModal.value = null
    void performMandatoryUpdate()
    return
  }
  if (!native.value) return
  updateNotesModal.value = null
  openSettings('updates')
}
async function runAction(action: string, value?: any) {
  failure.value = ''; feedback.value = ''
  if (action === 'official-auth-callback') { await exchangeOfficialCode(value.code, value.state); return }
  if (action === 'official-auth-error') { failure.value = value; return }
  if (action === 'official-auth-cleared') { officialSessionCleared(); return }
  if (action === 'preferences') { Object.assign(preferences, value.preferences); warning.value = value.warning || ''; appearance(); visibility(); return }
  if (action === 'background-suspend') { nativeSuspended = true; visibility(); return }
  if (action === 'resume' || action === 'open') { nativeSuspended = false; visibility(); return }
  if (action === 'themes-changed') { await refreshThemeSnapshot(value); return }
  if (action === 'plugins' || action === 'plugin-market') {
    const tab = value?.tab === 'themes' || value?.tab === 'plugins' ? value.tab : undefined
    await openPluginMarket(tab)
    return
  }
  if (action === 'settings' || action === 'check-update') { openSettings(action === 'check-update' ? 'updates' : 'general'); return }
  if (['auto', 'lan', 'wan'].includes(action)) { const previous = config.mode; config.mode = action; await connect(true); if (failure.value) config.mode = previous; return }
  if (action === 'local-accelerate' || action === 'local') { const previous = config.local_accelerate; config.local_accelerate = !config.local_accelerate; await connect(false); if (failure.value) config.local_accelerate = previous; return }
  if (action === 'assistant' || action === 'inbox') { businessMounted.value = true; await nextTick(); if (!business.value) { pendingBusinessAction.value = action; return }; await business.value.openDesktopPanel(action); return }
  if (action === 'quit') { if (await desktopConfirm((unsafe() ? '当前存在未保存内容。' : '') + '退出云舵后停止接收桌面消息，已提交的后台任务会继续执行。确定退出？')) await desktopAction('exit'); return }
  if (action === 'memory') {
    if (unsafe()) { pushDesktopNotice('请先保存编辑内容并完成当前操作，再释放内存。', true); return }
    if (await desktopConfirm('释放工作区内存会关闭当前终端并卸载业务页，已提交的后台任务会继续执行。确定继续？')) { settings.value = false; businessMounted.value = false }
    return
  }
  if (action === 'reset') {
    if (unsafe()) { pushDesktopNotice('请先保存编辑内容并完成当前操作，再重建缓存。', true); return }
    if (!await desktopConfirm('重建页面缓存并重新载入工作区？当前终端将关闭，本机设置和登录状态保留。')) return
    if ('caches' in window) await Promise.all((await caches.keys()).map(key => caches.delete(key)))
    location.reload()
  }
}
function desktopEvent(event: Event) { const detail = (event as CustomEvent).detail; void runAction(detail.action, detail.value).catch(error => { pushDesktopNotice(error.message, true) }) }
function handleThemeSync(event: Event) {
  const detail = (event as CustomEvent<{ theme?: string; glass?: string }>).detail
  if (!detail) return
  if (pendingThemeValue && detail.theme && detail.theme !== pendingThemeValue) return
  let changed = false
  if (detail.theme && ['system', 'light', 'dark'].includes(detail.theme) && config.theme !== detail.theme) {
    config.theme = detail.theme
    changed = true
  }
  if (detail.glass && ['full', 'reduced'].includes(detail.glass) && config.glass !== detail.glass) {
    config.glass = detail.glass
    changed = true
  }
  if (changed) appearance()
}
function handleFlightProgress(event: Event) {
  if (!native.value || disposed) return
  const detail = (event as CustomEvent<{ status?: string; progress?: number }>).detail
  if (!detail?.status) return
  void desktopAction('taskbar-progress', {
    status: detail.status,
    progress: typeof detail.progress === 'number' ? Math.round(detail.progress) : undefined,
  }).catch(() => { /* 任务栏进度条不支持时静默忽略 */ })
}
function handleUnreadSync(event: Event) {
  if (!native.value || disposed) return
  const detail = (event as CustomEvent<DesktopUnreadSyncDetail>).detail
  if (!detail) return
  let hasUnseenFresh = false
  if (detail.reset) {
    account = ''
    seen.clear()
  } else {
    if (detail.userId) {
      const identity = origin.value + ':' + detail.userId
      if (account && account !== identity) seen.clear()
      account = identity
    }
    if (Array.isArray(detail.keys)) {
      if (detail.fresh) {
        hasUnseenFresh = detail.keys.some(key => !seen.has(key))
      }
      for (const key of detail.keys) seen.add(key)
    }
  }
  const now = new Date()
  void desktopAction('notify', {
    unread: Math.max(0, Number(detail.unread) || 0),
    fresh: hasUnseenFresh,
    title: hasUnseenFresh ? (detail.title || '云舵收到新消息') : undefined,
    body: hasUnseenFresh ? (detail.body || '打开云舵查看详情') : undefined,
    minute: now.getHours() * 60 + now.getMinutes(),
  }).catch(() => { /* 短暂异常等待下轮同步 */ })
}
async function pollNotifications() {
  if (!native.value || !connected.value || polling || disposed) return
  // 仅当业务工作区在前台且窗口实际聚焦时交由 ReleaseInbox 统一拉取；窗口失焦或隐藏到托盘时由宿主兜底轮询，避免漏发系统通知。
  if (businessMounted.value && !document.hidden && document.hasFocus()) return
  polling = true
  try {
    const response = await fetch('/api/me')
    if (!response.ok) { account = ''; seen.clear(); return }
    const user = await response.json(), identity = origin.value + ':' + user.id
    const result = await fetch('/api/my-notifications')
    if (!result.ok) return
    const items = await result.json()
    if (!Array.isArray(items)) return
    const first = identity !== account
    if (first) { account = identity; seen.clear() }
    const unread = items.filter(item => !item.read), fresh = first ? [] : unread.filter(item => !seen.has(item.key))
    seen = new Set(items.map(item => item.key))
    const item = fresh[0], now = new Date()
    await desktopAction('notify', { unread: unread.length, fresh: fresh.length > 0, title: item?.title || '云舵收到新消息', body: fresh.length > 1 ? '收到 ' + fresh.length + ' 条新消息，请打开云舵查看。' : item?.summary || item?.context || '打开云舵查看详情', minute: now.getHours() * 60 + now.getMinutes() })
  } catch { /* 短暂断网时保留状态，下轮继续同步。 */ }
  finally { polling = false }
}
function quietNow() { const now = new Date(), current = now.getHours() * 60 + now.getMinutes(), toMinute = (value: string) => value.split(':').reduce((hours, minutes) => Number(hours) * 60 + Number(minutes), 0), start = toMinute(preferences.quietStart), end = toMinute(preferences.quietEnd); return preferences.quietEnabled && (start === end || (start < end ? current >= start && current < end : current >= start || current < end)) }
onMounted(async () => {
  if (trayMode || updaterMode || marketMode) return
  disposeSpotlight = installSpotlightCards()
  window.addEventListener('opsdeck:close-request', closeRequested); window.addEventListener('yunduo:desktop', desktopEvent); window.addEventListener('yunduo:plugins-changed', refreshQuickPlugins); window.addEventListener(THEMES_CHANGED_EVENT, onThemesChangedEvent); window.addEventListener(DESKTOP_UNREAD_SYNC_EVENT, handleUnreadSync); window.addEventListener('yunduo:flight-progress', handleFlightProgress); window.addEventListener('yunduo:theme-sync', handleThemeSync); document.addEventListener('keydown', keydown); document.addEventListener('pointerdown', handleDocumentPointerDown); document.addEventListener('visibilitychange', visibility); systemTheme.addEventListener('change', appearance)
  try {
    const value = await desktop<any>('status')
    if (disposed) return
    native.value = value.native; connected.value = value.connected; Object.assign(config, value.config); setupCompleted.value = value.setupCompleted !== false; officialEndpoint.value = value.officialEndpoint || ''; syncLocalAccelerateFlag(Boolean(value.localAccelerate)); origin.value = value.origin || ''; appVersion.value = value.version || value.desktop?.version || ''; Object.assign(preferences, value.desktop?.preferences); savedUpdateChannel = preferences.updateChannel; warning.value = value.desktop?.warning || ''
    officialSession.value = await officialDesktopAuth.session()
    if (config.service_profile === 'official') {
      if (!officialSession.value.authenticated || !officialSession.value.activeWorkspaceId) {
        connected.value = false; setupCompleted.value = false; config.setup_completed = false
        if (officialSession.value.authenticated) { authStage.value = 'workspaces'; workspacePicker.value = true }
        else if (officialSession.value.authorizationUrl) {
          authStage.value = 'waiting'; authorizationUrl.value = officialSession.value.authorizationUrl
          authPoll = setInterval(() => { void pollAuthCallback() }, 1200)
        }
      }
    }
    if (value.desktop?.justUpdated?.version) {
      justUpdatedSeasonal.value = true
      const updated = value.desktop.justUpdated
      notify.aurora('静默更新完成', {
        eyebrow: '云舵客户端更新',
        body: updated.message || `当前已是最新版本 v${updated.version}`,
        duration: 8500,
        dedupeKey: `desktop:updated:${updated.version}`,
      })
      triggerEdgeAura('aurora')
      updateNotesModal.value = buildUpdateModalData({
        mode: 'updated',
        fromVersion: updated.fromVersion || '',
        targetVersion: updated.version,
        publishedAt: updated.publishedAt || '',
        notes: updated.notes || '',
        releaseUrl: updated.releaseUrl || '',
        releases: Array.isArray(updated.releases) ? updated.releases : undefined,
      })
    }
    window.opsdeckNotification = { playSound: async () => { if (preferences.sound && !quietNow() && document.hasFocus()) await desktopAction('sound'); return true } }
  } catch {
    connected.value = urlParams.get('previewDesktopAuth') !== '1'
    if (!connected.value) { native.value = true; setupCompleted.value = false; officialEndpoint.value = 'https://opsdeck.itzkb.cn' }
    try {
      const saved = JSON.parse(localStorage.getItem('opsdeck-rust-appearance') || '{}')
      if (['system', 'light', 'dark'].includes(saved.theme)) config.theme = saved.theme
      if (['full', 'reduced'].includes(saved.glass)) config.glass = saved.glass
      if (['auto', 'manual', 'christmas', 'off'].includes(saved.seasonalMode)) {
        preferences.seasonalMode = saved.seasonalMode === 'christmas' ? 'manual' : saved.seasonalMode
        if (saved.seasonalMode === 'christmas' && !saved.seasonalThemeId) preferences.seasonalThemeId = 'christmas'
      }
      if (typeof saved.seasonalThemeId === 'string' && (!saved.seasonalThemeId || isValidHolidayId(saved.seasonalThemeId))) {
        preferences.seasonalThemeId = saved.seasonalThemeId
      }
      if (typeof saved.seasonalPromptEnabled === 'boolean') preferences.seasonalPromptEnabled = saved.seasonalPromptEnabled
      if (typeof saved.seasonalDecorations === 'boolean') preferences.seasonalDecorations = saved.seasonalDecorations
      if (typeof saved.seasonalFullTheme === 'boolean') preferences.seasonalFullTheme = saved.seasonalFullTheme
      if (typeof saved.seasonalSnowfall === 'boolean') preferences.seasonalSnowfall = saved.seasonalSnowfall
      if (typeof saved.seasonalAcceptedSeason === 'string') preferences.seasonalAcceptedSeason = saved.seasonalAcceptedSeason
      if (typeof saved.seasonalDismissedSeason === 'string') preferences.seasonalDismissedSeason = saved.seasonalDismissedSeason
      if (typeof saved.seasonalLastVersion === 'string') preferences.seasonalLastVersion = saved.seasonalLastVersion
    } catch { /* 损坏的外观设置使用默认值。 */ }
    if (urlParams.get('previewTheme') === 'light' || urlParams.get('previewTheme') === 'dark') {
      config.theme = urlParams.get('previewTheme') as 'light' | 'dark'
    }
    // 浏览器预览调试参数，便于直接核对更新内容弹窗与设置页定位效果。
    if (urlParams.get('previewUpdateNotes') === '1') {
      updateNotesModal.value = buildUpdateModalData({
        mode: 'updated',
        fromVersion: '0.2.25',
        targetVersion: '0.2.26',
      })
    } else if (urlParams.get('previewSettings')) {
      openSettings(urlParams.get('previewSettings') || 'updates')
    }
  }
  ready.value = true; appearance(); visibility()
  seasonalClockTimer = setInterval(checkSeasonalRollover, 5 * 60000)
  if (native.value && !connected.value && setupCompleted.value) void connect()
  if (native.value) {
    void refreshQuickPlugins()
    void refreshThemeSnapshot()
    void pollNotifications(); noticeTimer = setInterval(() => { void pollNotifications() }, 15000)
    updateTimer = setInterval(() => { if (preferences.autoCheckUpdates && connected.value) void checkForMandatoryUpdate() }, 15 * 60000)
    if (preferences.autoCheckUpdates) setTimeout(() => { if (!disposed && connected.value) void checkForMandatoryUpdate() }, 4000)
    announcementInitTimer = setTimeout(() => { if (!disposed) void checkClientAnnouncement(true) }, 5000)
    announcementTimer = setInterval(() => { void checkClientAnnouncement(true) }, 15 * 60000)
    window.addEventListener('focus', handleWindowFocusAnnouncement)
  }
})
onUnmounted(() => { stopAuthPoll(); disposed = true; disposeSpotlight?.(); disposeExtensionEngines(); clearAllThemePackDom(); clearTimeout(retryTimer); clearTimeout(idleTimer); clearTimeout(announcementInitTimer); clearInterval(noticeTimer); clearInterval(updateTimer); clearInterval(announcementTimer); clearInterval(seasonalClockTimer); window.removeEventListener('focus', handleWindowFocusAnnouncement); window.removeEventListener('opsdeck:close-request', closeRequested); window.removeEventListener('yunduo:desktop', desktopEvent); window.removeEventListener('yunduo:plugins-changed', refreshQuickPlugins); window.removeEventListener(THEMES_CHANGED_EVENT, onThemesChangedEvent); window.removeEventListener(DESKTOP_UNREAD_SYNC_EVENT, handleUnreadSync); window.removeEventListener('yunduo:flight-progress', handleFlightProgress); window.removeEventListener('yunduo:theme-sync', handleThemeSync); document.removeEventListener('keydown', keydown); document.removeEventListener('pointerdown', handleDocumentPointerDown); document.removeEventListener('visibilitychange', visibility); systemTheme.removeEventListener('change', appearance); delete window.opsdeckNotification })
</script>
<template>
  <DesktopPluginMarket v-if="marketMode" />
  <DesktopTray v-else-if="trayMode" />
  <DesktopUpdater v-else-if="updaterMode" />
  <div v-else class="rust-desktop" :data-background-palette="activeBackgroundPalette?.id" :style="backgroundStyle">
    <div class="liquid-landscape" aria-hidden="true"><div class="landscape-orb orb-one"></div><div class="landscape-orb orb-two"></div><div class="landscape-orb orb-three"></div><div class="landscape-ridge"></div></div>
    <MarryLiquidGlassRenderer v-if="mountLiquidGlass" />
    <SeasonalBackdrop :active="seasonalState.fullThemeActive" :dark="resolvedTheme === 'dark'" :holiday-id="activeBackdropHolidayId" />
    <MarrySeasonalOrnament v-if="useMarrySeasonal" :visible="seasonalState.decorActive" :holiday-id="activeDecorHolidayId" />
    <SeasonalOrnament v-else :visible="seasonalState.decorActive" :holiday-id="activeDecorHolidayId" />
    <MarrySeasonalEffectsOverlay
      v-if="useMarrySeasonal && seasonalState.snowActive"
      :active="true"
      :dark="resolvedTheme === 'dark'"
      :preset="seasonalState.fxPreset"
      :background-palette="activeBackgroundPalette?.id"
      :palettes="loadedPalettes"
    />
    <SeasonalSnowOverlay v-else-if="seasonalState.snowActive && seasonalState.fxPreset === 'snow'" :active="true" :dark="resolvedTheme === 'dark'" />
    <SeasonalEffectsOverlay v-else-if="seasonalState.snowActive" :active="true" :dark="resolvedTheme === 'dark'" :preset="seasonalState.fxPreset" />
    <SeasonalPrompt
      :visible="ready && seasonalState.shouldPrompt && !promptHiddenInSession && !settings"
      :greeting="seasonalState.greeting"
      :subtitle="seasonalState.promptSubtitle"
      :holiday-id="seasonalState.holidayId"
      @apply-full="e => applySeasonalAction('full', e)"
      @apply-decor="e => applySeasonalAction('decor', e)"
      @dismiss="() => applySeasonalAction('dismiss')"
    />
    <header class="desktop-titlebar"><div class="desktop-title" @pointerdown="event => { if (event.button === 0 && native) void windowAction('drag') }" @dblclick="windowAction('maximize')"><span class="desktop-app-mark"><img v-if="seasonalState.decorActive" class="christmas-logo-hat" :src="activeDecorBadgeSrc" alt="" draggable="false"><Icon name="compass" :size="19" /></span><strong>云舵</strong><button type="button" class="desktop-version-pill" title="查看版本更新内容" @pointerdown.stop @dblclick.stop @click.stop="openUpdateNotes({ mode: 'history' })">v{{ appVersion || '0.2.27' }}</button></div><div class="desktop-title-actions"><button v-if="connected && config.service_profile === 'official' && officialSession.authenticated" class="desktop-secondary" @click="showWorkspaces()">{{ activeWorkspace?.name || '切换工作空间' }} ▾</button><button v-if="mandatoryUpdate" type="button" class="desktop-update-pill" @click="performMandatoryUpdate()"><span class="update-pill-dot"></span><span>{{ mandatoryUpdate.ready && mandatoryUpdate.installMode !== 'manual' ? `已下载 v${mandatoryUpdate.version} · 重启并更新` : `新版本 v${mandatoryUpdate.version} · 立即更新` }}</span></button><SettingsSegmented v-if="native && setupCompleted" class="titlebar-profile-switch" :model-value="config.service_profile" :options="serviceProfileQuickOptions" :disabled="pending" size="sm" aria-label="快速切换服务模式" @change="(v: string) => switchServiceProfile(v === 'self_hosted' ? 'self_hosted' : 'official')" /><div v-if="native" ref="pluginDockRef" class="desktop-plugin-dock" aria-label="快捷插件"><button type="button" class="plugin-dock-launcher" :class="{ active: pluginLauncherOpen }" :aria-expanded="pluginLauncherOpen" title="已安装插件快捷入口" @click="togglePluginLauncher()"><Icon name="grid" :size="14" /><span>插件</span><em v-if="enabledQuickPlugins.length" class="plugin-dock-count">{{ enabledQuickPlugins.length }}</em><Icon name="chevron-down" :size="12" /></button><div v-if="pluginLauncherOpen" class="plugin-launcher-popover" role="menu" aria-label="已安装插件列表"><div class="plugin-launcher-head"><strong>已安装插件</strong><button type="button" class="plugin-launcher-link" @click="openPluginMarket()">管理 / 市场</button></div><div v-if="quickPlugins.length" class="plugin-launcher-list"><div v-for="item in quickPlugins" :key="item.id" class="plugin-launcher-row" :class="{ disabled: !item.enabled }"><button type="button" class="plugin-launcher-main" role="menuitem" :title="item.enabled ? `打开 ${item.name}` : `启用并打开 ${item.name}`" @click="launchQuickPlugin(item)"><span class="plugin-launcher-icon"><Icon :name="item.icon" :size="15" /></span><span class="plugin-launcher-meta"><strong>{{ item.name }}</strong><small>{{ !item.enabled ? '已停用 · 点击启用并打开' : item.running ? (item.background ? '后台常驻中' : '运行中') : `v${item.version || '—'}` }}</small></span><span v-if="item.updateAvailable" class="plugin-launcher-badge">可更新</span></button><button v-if="item.enabled && item.settingsWindow" type="button" class="plugin-launcher-setting" :title="`${item.name}设置`" :aria-label="`${item.name}设置`" @click.stop="launchQuickPlugin(item, item.settingsWindow)"><Icon name="settings" :size="14" /></button></div></div><div v-else class="plugin-launcher-empty"><p>尚未安装任何插件</p><button type="button" class="desktop-primary plugin-launcher-empty-btn" @click="openPluginMarket()">前往插件市场安装</button></div></div></div><span v-if="native" class="desktop-connection" :class="{ online: connected, local: connected && localAccelerate }" :title="connected ? (localAccelerate ? '当前已连接远程工作台并开启本机直连加速（协作与历史留在远程）' : '当前为远程团队工作台模式') : '正在连接服务'"><i></i>{{ connected ? connectionLabel : pending ? '正在检测连接…' : '等待连接' }}</span><button
  type="button"
  class="theme-pill-switch"
  :class="{ 'is-dark': resolvedTheme === 'dark' }"
  role="switch"
  :aria-checked="resolvedTheme === 'dark'"
  :aria-label="resolvedTheme === 'dark' ? '切换到浅色模式' : '切换到深色模式'"
  :title="resolvedTheme === 'dark' ? '切换到浅色模式' : '切换到深色模式'"
  @click="toggleTheme($event)"
>
  <span class="theme-pill-thumb" aria-hidden="true"></span>
  <span class="theme-pill-icon sun" aria-hidden="true"><Icon name="sun" :size="13" /></span>
  <span class="theme-pill-icon moon" aria-hidden="true"><Icon name="moon" :size="13" /></span>
</button><button class="title-icon desktop-settings-trigger" aria-label="设置" title="设置" @click="openSettings()"><Icon name="settings" :size="20" /></button><template v-if="native"><span class="title-divider"></span><WindowControls @action="windowAction" /></template></div></header>
    <main v-if="ready && workspacePicker && officialSession.authenticated" class="connection-state onboarding-stage">
      <div class="onboarding-card official-login-card">
        <div class="onboarding-head"><div class="connection-state-mark"><Icon name="grid" :size="30" /></div><h1>选择工作空间</h1><p>{{ officialSession.user?.name || officialSession.user?.username }}，选择本次使用的个人空间或组织。</p></div>
        <div class="workspace-cards">
          <button v-for="space in officialSession.workspaces" :key="space.id" class="onboarding-option" :class="{ selected: space.id === officialSession.activeWorkspaceId }" :disabled="authBusy || pending" @click="selectWorkspace(space.id)">
            <div class="onboarding-option-top"><Icon :name="space.type === 'personal' ? 'user' : 'server'" :size="20" /><strong>{{ space.type === 'personal' ? '个人空间' : space.name }}</strong></div>
            <p>{{ ({ owner: '所有者', admin: '管理员', member: '成员', viewer: '只读成员' } as Record<string, string>)[space.role] || space.role }} · {{ space.memberCount }} 位成员 · {{ space.serverCount }} 台服务器</p>
          </button>
        </div>
        <p v-if="!officialSession.workspaces.length">暂无可用空间，请刷新或前往官网管理。</p>
        <p v-if="failure" class="onboarding-error" role="alert">{{ failure }}</p>
        <div class="onboarding-actions"><button class="desktop-secondary" :disabled="authBusy" @click="refreshWorkspaces()">刷新空间</button><button v-if="connected" class="desktop-secondary" :disabled="authBusy" @click="workspacePicker = false">返回工作台</button></div>
        <button class="official-manage-link" @click="openExternalUrl(officialEndpoint + '/console')">在官网创建或加入组织 ↗</button>
      </div>
    </main>
    <div v-else-if="ready && connected && businessMounted" class="rust-business"><BusinessApp ref="business" :official-cloud="config.service_profile === 'official'" @reauthorize="officialSessionCleared(); beginOfficialLogin()" /></div>
    <main v-else-if="ready && native && !setupCompleted" class="connection-state onboarding-stage">
      <div class="onboarding-card" :class="{ 'official-login-card': authStage === 'waiting' }">
        <div class="onboarding-head">
          <div class="connection-state-mark"><Icon name="compass" :size="30" /></div>
          <h1>{{ authStage === 'waiting' ? '正在浏览器中完成授权…' : '欢迎使用云舵 OpsDeck · 选择服务模式' }}</h1>
          <p>{{ authStage === 'waiting' ? '授权完成后将自动返回；若未唤起客户端，可粘贴一次性授权码。' : '你可以随时在右上角「设置 → 连接」中切换官方云端服务与私有自托管部署。' }}</p>
        </div>
        <template v-if="authStage === 'waiting'">
          <div class="onboarding-actions">
            <button type="button" class="desktop-primary" :disabled="authBusy" @click="openExternalUrl(authorizationUrl)">重新打开浏览器</button>
            <button type="button" class="desktop-secondary" :disabled="authBusy" @click="cancelOfficialLogin()">取消</button>
          </div>
          <details class="official-manual-code">
            <summary>兜底：粘贴一次性授权码</summary>
            <form class="onboarding-selfhosted-form" @submit.prevent="exchangeOfficialCode(manualCode)">
              <label class="onboarding-field">
                <span>一次性授权码</span>
                <input v-model.trim="manualCode" autocomplete="off" spellcheck="false" placeholder="粘贴官网提供的授权码或完整回调链接" :disabled="authBusy" />
              </label>
              <button type="submit" class="desktop-primary" :disabled="authBusy || !manualCode">{{ authBusy ? '正在验证…' : '确认授权' }}</button>
            </form>
          </details>
        </template>
        <template v-else>
          <div class="onboarding-grid">
            <button
              type="button"
              class="onboarding-option"
              :class="{ selected: config.service_profile === 'official' }"
              @click="config.service_profile = 'official'; selfHostedEntry = false; failure = ''"
            >
              <div class="onboarding-option-top">
                <span class="onboarding-icon"><Icon name="sparkles" :size="18" /></span>
                <strong>官方云端服务</strong>
                <span class="onboarding-badge">推荐</span>
              </div>
              <p>无需自建后端，开箱即用。点击下方按钮将打开官网浏览器登录并授权，授权后自动返回选择个人空间或组织。</p>
              <small class="onboarding-endpoint">服务入口：{{ officialEndpoint || '官方云端端点' }}</small>
            </button>
            <button
              type="button"
              class="onboarding-option"
              :class="{ selected: config.service_profile === 'self_hosted' }"
              @click="config.service_profile = 'self_hosted'; selfHostedEntry = true; failure = ''"
            >
              <div class="onboarding-option-top">
                <span class="onboarding-icon"><Icon name="server" :size="18" /></span>
                <strong>私有 / 自托管部署</strong>
              </div>
              <p>适合公司内网或团队自建后端，支持内网/外网自动切换，并可按需开启本机直连加速。</p>
              <small class="onboarding-endpoint">自定义内网与外网服务地址</small>
            </button>
          </div>
          <div v-if="config.service_profile === 'self_hosted'" class="onboarding-selfhosted-form">
            <label class="onboarding-field">
              <span>内网地址</span>
              <input v-model.trim="config.lan" type="url" placeholder="例如 http://192.168.1.10:8088" :disabled="pending">
            </label>
            <label class="onboarding-field">
              <span>外网地址</span>
              <input v-model.trim="config.wan" type="url" placeholder="例如 https://ops.example.com" :disabled="pending">
            </label>
            <div class="onboarding-row">
              <label class="onboarding-field">
                <span>连接通道</span>
                <select v-model="config.mode" :disabled="pending">
                  <option value="auto">自动（内网优先）</option>
                  <option value="lan">仅内网</option>
                  <option value="wan">仅外网</option>
                </select>
              </label>
              <label class="onboarding-check">
                <input v-model="config.local_accelerate" type="checkbox" :disabled="pending">
                <span>开启本机直连加速（大文件/SSH 走本机直连）</span>
              </label>
            </div>
          </div>
          <p v-if="failure" class="onboarding-error" role="alert">{{ failure }}</p>
          <div class="onboarding-actions">
            <button
              v-if="config.service_profile === 'official'"
              type="button"
              class="desktop-primary"
              :disabled="authBusy || pending"
              @click="beginOfficialLogin()"
            >
              {{ authBusy ? '正在打开浏览器…' : '前往官网登录并授权客户端' }}
            </button>
            <button
              v-else
              type="button"
              class="desktop-primary"
              :disabled="pending"
              @click="completeSetup()"
            >
              {{ pending ? '正在连接服务…' : '连接私有服务并开始使用' }}
            </button>
          </div>
        </template>
        <p v-if="authStage === 'waiting' && failure" class="onboarding-error" role="alert">{{ failure }}</p>
      </div>
    </main>
    <main v-else class="connection-state" :aria-busy="!ready || pending"><div class="connection-state-mark" :class="{ checking: !ready || pending }"><Icon :name="failure ? 'globe' : 'compass'" :size="32" /></div><h1>{{ connected ? '工作区已收起' : failure ? '暂时无法连接远程服务' : '正在连接远程服务…' }}</h1><template v-if="connected"><p>后台消息仍在同步，打开工作区后继续使用。</p><button class="desktop-secondary" @click="businessMounted = true">打开工作区</button></template><template v-else><p v-if="failure" role="alert">{{ failure }}</p><p v-else>{{ config.service_profile === 'official' ? '正在连接官方云端服务并启动本机加速引擎' : '正在自动检测远程工作台内外网通道' }}</p><template v-if="failure"><div class="settings-button-row"><button class="desktop-primary" :disabled="pending" @click="connect()">重试连接</button><button class="desktop-secondary" :disabled="pending" @click="openSettings('connection')">连接设置</button></div><small>也可在右上角设置中切换官方云端服务或检查私有地址</small></template></template></main>
    <AuraNoticeHost offset-top="calc(var(--desktop-height, 42px) + 14px)" />
    <EdgeAuraFlash />
    <StarSupport />
    <DesktopSettings v-if="settings" :preferences="preferences" :config="config" :native="native" :origin="origin" :official-endpoint="officialEndpoint" :connected="connected" :local-mode="localMode" :local-accelerate="localAccelerate" :pending="pending" :failure="failure" :message="feedback" :warning="warning" :version="appVersion" :resolved-theme="resolvedTheme" :initial-page="settingsPage" :focus-nonce="settingsFocusNonce" @close="closeSettings" @save="saveSettings" @connect="connect(true)" @switch-service-profile="switchServiceProfile" @action="action => runAction(action)" @show-update-notes="openUpdateNotes" />
    <DesktopUpdateNotesModal
      v-if="mandatoryUpdateModalData"
      :data="mandatoryUpdateModalData"
      :busy="updateBusy"
      :phase="updatePhase"
      :error="updateError"
      :allow-dismiss="false"
      @upgrade="performMandatoryUpdate()"
    />
    <DesktopUpdateNotesModal
      v-else-if="updateNotesModal"
      :data="updateNotesModal"
      :allow-dismiss="true"
      @close="updateNotesModal = null"
      @upgrade="performPreviewUpgrade()"
    />
    <DesktopClientAnnouncementModal
      v-if="clientAnnouncement && !mandatoryUpdateModalData && setupCompleted"
      :item="clientAnnouncement"
      :busy="announcementAckBusy"
      :error="announcementAckError"
      @ack="ackClientAnnouncement()"
    />
  </div>
  <DesktopSelectHost /><DesktopDialogHost />
</template>

<style scoped>
.official-login-card{max-width:600px;width:min(600px,calc(100vw - 48px))}
.official-manual-code{margin-top:28px;text-align:left;color:var(--text-2)}
.official-manual-code summary{cursor:pointer;padding:10px 0;font-size:13px}
.workspace-cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:12px;max-height:48vh;overflow:auto;margin:24px 0}
.workspace-cards .onboarding-option{min-height:112px}
.official-manage-link{margin-top:24px;color:var(--accent);font-size:13px;padding:8px}
.theme-pill-switch{
  position:relative;
  display:inline-grid;
  grid-template-columns:1fr 1fr;
  align-items:center;
  justify-items:center;
  box-sizing:border-box;
  width:54px;
  height:28px;
  padding:2px;
  margin:0 2px;
  border-radius:999px;
  border:1px solid rgb(15 23 42 / 0.12);
  background:rgb(15 23 42 / 0.06);
  color:rgb(15 23 42 / 0.45);
  cursor:pointer;
  -webkit-app-region:no-drag;
  transition:background-color 180ms ease,border-color 180ms ease;
}
.theme-pill-switch:hover{
  background:rgb(15 23 42 / 0.09);
  border-color:rgb(15 23 42 / 0.18);
}
.theme-pill-switch:focus-visible{
  outline:2px solid var(--accent, #2563eb);
  outline-offset:2px;
}
.theme-pill-thumb{
  position:absolute;
  box-sizing:border-box;
  top:2px;
  left:3px;
  width:22px;
  height:22px;
  border-radius:50%;
  background:#ffffff;
  border:1px solid rgb(15 23 42 / 0.08);
  box-shadow:0 1px 3px rgb(15 23 42 / 0.14);
  transform:translateX(0);
  transition:transform 200ms cubic-bezier(0.2, 0.8, 0.2, 1),background-color 180ms ease,border-color 180ms ease;
}
.theme-pill-switch.is-dark .theme-pill-thumb{
  transform:translateX(24px);
}
.theme-pill-icon{
  position:relative;
  z-index:1;
  display:inline-flex;
  align-items:center;
  justify-content:center;
  width:20px;
  height:20px;
  transition:color 180ms ease,opacity 180ms ease;
}
.theme-pill-switch:not(.is-dark) .theme-pill-icon.sun{
  color:#d97706;
  opacity:1;
}
.theme-pill-switch:not(.is-dark) .theme-pill-icon.moon{
  opacity:0.55;
}
:global(:root[data-rust-theme=dark] .theme-pill-switch){
  border-color:rgb(255 255 255 / 0.14);
  background:rgb(255 255 255 / 0.06);
  color:rgb(255 255 255 / 0.48);
}
:global(:root[data-rust-theme=dark] .theme-pill-switch:hover){
  background:rgb(255 255 255 / 0.09);
  border-color:rgb(255 255 255 / 0.2);
}
:global(:root[data-rust-theme=dark] .theme-pill-thumb){
  background:rgb(42 46 58 / 0.96);
  border-color:rgb(255 255 255 / 0.16);
  box-shadow:0 1px 4px rgb(0 0 0 / 0.35);
}
:global(:root[data-rust-theme=dark] .theme-pill-switch.is-dark .theme-pill-icon.moon){
  color:#f8fafc;
  opacity:1;
}
:global(:root[data-rust-theme=dark] .theme-pill-switch.is-dark .theme-pill-icon.sun){
  opacity:0.48;
}
</style>
