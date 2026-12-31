<script setup lang="ts">
// 作者：Lethe；创建日期：2026-12-11。
// 2026-12-22：参考 WinShun 设置窗口重构为分页卡片布局 + 实时检索 + 浏览历史。
import { computed, defineAsyncComponent, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import Icon from './Icon.vue'
import SettingsSectionCard from './SettingsSectionCard.vue'
import SettingsRow from './SettingsRow.vue'
import SettingsToggle from './SettingsToggle.vue'
import SettingsSegmented from './SettingsSegmented.vue'
import SettingsThemePicker from './SettingsThemePicker.vue'
import HolidayThemePicker from './HolidayThemePicker.vue'
import {
  SETTINGS_SECTIONS,
  SETTINGS_TABS,
  matchSettingsCatalog,
  type SettingsPageId,
  type SettingsSearchMatch
} from './settingsCatalog'
import { desktopAction, desktopRequest, openExternalUrl, PROJECT_GITHUB_URL, type DesktopPreferences } from './desktopClient'
import { desktopConfirm } from './desktopDialogs'
import { isBackgroundInactive, onBackgroundActivityChange } from './backgroundActivity'
import {
  THEMES_CHANGED_EVENT,
  emptyThemeSnapshot,
  fetchThemeSnapshot,
  findThemePack,
  loadThemePackPalettes,
  normalizeThemeSnapshot,
  themePackAction,
  themePackCategoryOf,
  themePackHolidayOverridesOf,
  type ThemePackItem,
  type ThemePaletteItem,
  type ThemeSnapshot,
} from './themePacks'
import {
  normalizeSeasonalMode,
  readSeasonalPreviewOverride,
  resolveEffectiveManualThemeId,
  resolveSeasonalState,
} from './seasonalTheme'

const SettingsBackgroundPicker = defineAsyncComponent(() => import('./extensions/marry/SettingsBackgroundPicker.vue'))

const props = defineProps<{
  preferences: DesktopPreferences
  config: { service_profile: string; setup_completed?: boolean; theme: string; glass: string; mode: string; local_accelerate: boolean; lan: string; wan: string }
  native: boolean
  origin: string
  officialEndpoint?: string
  connected: boolean
  localMode?: boolean
  localAccelerate?: boolean
  pending: boolean
  failure: string
  message?: string
  version?: string
  initialPage?: string
  focusNonce?: number
  warning?: string
  resolvedTheme?: string
}>()

const emit = defineEmits<{
  close: []
  save: []
  connect: []
  'switch-service-profile': [profile: 'official' | 'self_hosted']
  action: [action: string]
  'show-update-notes': [payload?: { mode?: 'available' | 'history'; version?: string; publishedAt?: string; notes?: string; releaseUrl?: string; releases?: any[]; size?: number; ready?: boolean; installMode?: string }]
}>()

const scrollPaneRef = ref<HTMLElement | null>(null)
const searchInputRef = ref<HTMLInputElement | null>(null)
const scrolled = ref(false)

const tabs = SETTINGS_TABS

function normalizePageId(raw?: string): SettingsPageId {
  return tabs.some(t => t.id === raw) ? (raw as SettingsPageId) : 'general'
}

const page = ref<SettingsPageId>(normalizePageId(props.initialPage))
const historyStack = ref<Array<{ page: SettingsPageId; scrollTop: number }>>([{ page: page.value, scrollTop: 0 }])
const historyIndex = ref(0)

// 搜索与输入法组词态
const searchText = ref('')
const composingText = ref('')
const searchFocused = ref(false)
const activeSearchIndex = ref(0)
const beforeSearchState = ref<{ page: SettingsPageId; scrollTop: number } | null>(null)
const flashingId = ref('')
let flashTimer: ReturnType<typeof setTimeout> | undefined

const effectiveQuery = computed(() => `${searchText.value}${composingText.value.replace(/['\s]/g, '')}`.trim())
const isSearching = computed(() => effectiveQuery.value.length > 0)

const isMac = /mac/i.test(navigator.platform || navigator.userAgent)
const searchShortcutLabel = isMac ? '⌘F' : 'Ctrl+F'

function isItemEnabled(id: string): boolean {
  if (id === 'quietEnabled') return Boolean(props.preferences.quietEnabled)
  return true
}

const searchOutcome = computed(() =>
  matchSettingsCatalog(effectiveQuery.value, props.config.service_profile, isItemEnabled)
)

const groupedSearchResults = computed(() => {
  if (!isSearching.value) return []
  const byPage = new Map<SettingsPageId, Map<string, SettingsSearchMatch[]>>()
  for (const match of searchOutcome.value.matches) {
    let secMap = byPage.get(match.item.page)
    if (!secMap) {
      secMap = new Map()
      byPage.set(match.item.page, secMap)
    }
    const secId = match.item.section
    const list = secMap.get(secId) || []
    list.push(match)
    secMap.set(secId, list)
  }

  let flatIndex = 0
  return tabs
    .filter(tab => byPage.has(tab.id))
    .map(tab => {
      const secMap = byPage.get(tab.id)!
      const sections = [...secMap.entries()].map(([secId, items]) => ({
        meta: SETTINGS_SECTIONS[secId] || { id: secId, page: tab.id, title: tab.label, icon: tab.icon },
        items: items.map(entry => ({ ...entry, flatIndex: flatIndex++ }))
      }))
      return { tab, sections }
    })
})

const flatSearchResults = computed(() =>
  groupedSearchResults.value.flatMap(g => g.sections.flatMap(s => s.items))
)

watch(effectiveQuery, (next, prev) => {
  if (!prev && next) {
    beforeSearchState.value = {
      page: page.value,
      scrollTop: scrollPaneRef.value?.scrollTop || 0
    }
    activeSearchIndex.value = 0
    nextTick(() => {
      if (scrollPaneRef.value) scrollPaneRef.value.scrollTop = 0
      scrolled.value = false
    })
  } else if (prev && !next && beforeSearchState.value) {
    const restore = beforeSearchState.value
    beforeSearchState.value = null
    page.value = restore.page
    nextTick(() => {
      if (scrollPaneRef.value) {
        scrollPaneRef.value.scrollTop = restore.scrollTop
        scrolled.value = restore.scrollTop > 2
      }
    })
  } else {
    activeSearchIndex.value = 0
  }
})

const canGoBack = computed(() => isSearching.value || historyIndex.value > 0)
const canGoForward = computed(() => !isSearching.value && historyIndex.value < historyStack.value.length - 1)

function getTabLabel(id: SettingsPageId) {
  return tabs.find(t => t.id === id)?.label || ''
}

function getTabHitCount(id: SettingsPageId) {
  return isSearching.value ? (searchOutcome.value.countsByPage[id] || 0) : -1
}

function clearSearch(restorePage = true) {
  if (!restorePage) {
    beforeSearchState.value = null
  }
  searchText.value = ''
  composingText.value = ''
  activeSearchIndex.value = 0
}

function triggerPageSideEffects(target: SettingsPageId, autoCheck = false) {
  if (target === 'performance') syncMetricsPolling()
  else stopMetricsPolling()
  if (target === 'storage') void inspect('storage', true)
  if (target === 'connection') {
    if (props.config.service_profile === 'official') void loadRelayStatus(false)
    else void inspect('diagnose', true)
  }
  if (target === 'updates' && autoCheck && props.native) void inspect('update-status', false)
}

function navigateTo(
  target: SettingsPageId,
  options: { pushHistory?: boolean; autoCheck?: boolean; scrollTop?: number; focusSettingId?: string } = {}
) {
  const { pushHistory = true, autoCheck = false, scrollTop = 0, focusSettingId } = options
  if (isSearching.value) {
    clearSearch(false)
  }
  if (pushHistory && historyStack.value[historyIndex.value]?.page !== target) {
    const cur = historyStack.value[historyIndex.value]
    if (cur) cur.scrollTop = scrollPaneRef.value?.scrollTop || 0
    historyStack.value = historyStack.value.slice(0, historyIndex.value + 1)
    historyStack.value.push({ page: target, scrollTop: 0 })
    historyIndex.value = historyStack.value.length - 1
  }
  page.value = target
  feedback.value = ''
  triggerPageSideEffects(target, autoCheck)

  nextTick(() => {
    const pane = scrollPaneRef.value
    if (!pane) return
    if (focusSettingId) {
      // 等待分页淡入完成后定位并闪烁高亮
      setTimeout(() => {
        const el = pane.querySelector<HTMLElement>(`[data-setting-id="${focusSettingId}"]`)
        if (el) {
          el.scrollIntoView({ behavior: 'smooth', block: 'center' })
          triggerFlash(focusSettingId)
        }
      }, 110)
    } else {
      pane.scrollTop = scrollTop
      scrolled.value = scrollTop > 2
    }
  })
}

function goBack() {
  if (isSearching.value) {
    clearSearch(true)
    return
  }
  if (historyIndex.value <= 0) return
  const cur = historyStack.value[historyIndex.value]
  if (cur) cur.scrollTop = scrollPaneRef.value?.scrollTop || 0
  historyIndex.value--
  const entry = historyStack.value[historyIndex.value]
  navigateTo(entry.page, { pushHistory: false, scrollTop: entry.scrollTop })
}

function goForward() {
  if (isSearching.value || historyIndex.value >= historyStack.value.length - 1) return
  const cur = historyStack.value[historyIndex.value]
  if (cur) cur.scrollTop = scrollPaneRef.value?.scrollTop || 0
  historyIndex.value++
  const entry = historyStack.value[historyIndex.value]
  navigateTo(entry.page, { pushHistory: false, scrollTop: entry.scrollTop })
}

function triggerFlash(id: string) {
  clearTimeout(flashTimer)
  flashingId.value = ''
  nextTick(() => {
    flashingId.value = id
    flashTimer = setTimeout(() => {
      if (flashingId.value === id) flashingId.value = ''
    }, 1500)
  })
}

const JUMP_ONLY_IDS = new Set(['memoryOverview', 'storageOverview', 'storageFolders', 'officialRelayPool', 'aboutProduct', 'themeExtensions'])

function isJumpOnlySetting(id: string): boolean {
  return JUMP_ONLY_IDS.has(id)
}

function openSearchResult(match: SettingsSearchMatch) {
  navigateTo(match.item.page, {
    pushHistory: true,
    focusSettingId: match.item.id
  })
}

function onCompositionUpdate(event: CompositionEvent) {
  composingText.value = event.data || ''
}

function onCompositionEnd() {
  composingText.value = ''
}

function onGlobalKeydown(event: KeyboardEvent) {
  const accel = isMac ? event.metaKey : event.ctrlKey
  if (accel && event.key.toLowerCase() === 'f') {
    event.preventDefault()
    event.stopPropagation()
    searchInputRef.value?.focus()
    searchInputRef.value?.select()
    return
  }
  if (event.key === 'Escape') {
    if (isSearching.value) {
      event.preventDefault()
      event.stopPropagation()
      clearSearch(true)
      searchInputRef.value?.focus()
    } else if (!props.pending) {
      event.preventDefault()
      emit('close')
    }
  }
}

function onSearchKeydown(event: KeyboardEvent) {
  if (event.key === 'ArrowDown') {
    if (!flatSearchResults.value.length) return
    event.preventDefault()
    activeSearchIndex.value = (activeSearchIndex.value + 1) % flatSearchResults.value.length
  } else if (event.key === 'ArrowUp') {
    if (!flatSearchResults.value.length) return
    event.preventDefault()
    activeSearchIndex.value = (activeSearchIndex.value - 1 + flatSearchResults.value.length) % flatSearchResults.value.length
  } else if (event.key === 'Enter') {
    const picked = flatSearchResults.value[activeSearchIndex.value]
    if (picked) {
      event.preventDefault()
      openSearchResult(picked)
    }
  }
}

function onPaneScroll() {
  scrolled.value = (scrollPaneRef.value?.scrollTop || 0) > 2
}

const sounds = [
  { id: 'system', label: '系统默认' },
  { id: 'chime', label: '双音' },
  { id: 'dingdong', label: '叮咚' },
  { id: 'droplet', label: '水滴' },
  { id: 'windbell', label: '风铃' },
  { id: 'marimba', label: '木琴' },
  { id: 'pulse', label: '电子' },
  { id: 'soft', label: '柔和' },
  { id: 'starlight', label: '星光' }
]

const soundOptions = sounds.map(s => ({ value: s.id, label: s.label }))
const closeActionOptions = [
  { value: 'tray', label: '收起到托盘' },
  { value: 'quit', label: '退出应用' }
]
const serviceProfileOptions = [
  { value: 'official', label: '官方云端' },
  { value: 'self_hosted', label: '私有部署' }
]
const connectionModeOptions = [
  { value: 'auto', label: '自动' },
  { value: 'lan', label: '仅内网' },
  { value: 'wan', label: '仅外网' }
]
const memoryPolicyOptions = [
  { value: 'immediate', label: '立即释放' },
  { value: 'idle', label: '闲置释放' },
  { value: 'off', label: '关闭' }
]
const updateChannelOptions = [
  { value: 'stable', label: '稳定版' },
  { value: 'beta', label: '抢先版' }
]
const themeSegOptions = [
  { value: 'system', label: '跟随系统' },
  { value: 'light', label: '浅色' },
  { value: 'dark', label: '深色' }
]
const seasonalModeOptions = [
  { value: 'auto', label: '自动跟随' },
  { value: 'manual', label: '手动指定' },
  { value: 'off', label: '关闭' }
]
const seasonalModeValue = computed({
  get: () => normalizeSeasonalMode(props.preferences.seasonalMode),
  set: (val: string) => {
    const next = val === 'manual' ? 'manual' : val === 'off' ? 'off' : 'auto'
    props.preferences.seasonalMode = next
    if (next === 'manual' && !props.preferences.seasonalThemeId) {
      props.preferences.seasonalThemeId = seasonalState.value.holidayId || 'spring_festival'
    }
    if (next === 'auto' && seasonalState.value.inWindow && seasonalState.value.seasonKey) {
      props.preferences.seasonalAcceptedSeason = seasonalState.value.seasonKey
      props.preferences.seasonalDismissedSeason = ''
    }
  }
})
const seasonalPreview = readSeasonalPreviewOverride()
const seasonalState = computed(() =>
  resolveSeasonalState(props.preferences, { appVersion: props.version, preview: seasonalPreview })
)
const selectedHolidayId = computed(() =>
  normalizeSeasonalMode(props.preferences.seasonalMode) === 'manual'
    ? resolveEffectiveManualThemeId(props.preferences)
    : ''
)
const seasonalStatusText = computed(() => {
  const s = seasonalState.value
  if (s.mode === 'off') return '已关闭'
  if (s.mode === 'manual' && s.holiday) return `手动常驻 · ${s.holiday.name}`
  if (s.inWindow && s.active && s.holiday) return `${s.holiday.name}生效中 · ${s.endsAtLabel} 后自动恢复`
  if (s.inWindow && s.holiday) return `${s.holiday.name}窗口期内 · 可一键换上`
  if (s.nextHoliday) {
    return s.daysUntil > 0
      ? `非节日时段 · 下一节日 ${s.nextHoliday.def.name}（${s.nextHoliday.daysUntil} 天后）`
      : `非节日时段 · 下一节日 ${s.nextHoliday.def.name}（${s.nextHoliday.peakDate}）`
  }
  return '非节日时段 · 节日前 3 天自动提醒'
})
const seasonalModeDesc = computed(() => {
  const s = seasonalState.value
  const tail = s.nextHoliday
    ? `下一节日：${s.nextHoliday.def.name}（${s.nextHoliday.peakDate}，提前 ${s.nextHoliday.def.leadDays || 3} 天提醒）。`
    : '每个节日前 3 天自动提醒，节后自动恢复默认外观。'
  return `当前状态：${seasonalStatusText.value}。${tail}`
})
const themeSnapshot = ref<ThemeSnapshot>(emptyThemeSnapshot())
const themeBusy = ref(false)
const activePalettes = ref<ThemePaletteItem[]>([])
let paletteLoadSeq = 0

const installedThemePacks = computed(() =>
  themeSnapshot.value.themes.filter(item => Boolean(item.installedVersion)),
)
const hasActiveThemePack = computed(() =>
  Boolean(
    themeSnapshot.value.activeThemePack ||
    themeSnapshot.value.activePalettePack ||
    themeSnapshot.value.activeSeasonalPack,
  ),
)
const activePalettePackItem = computed(() => {
  const item = findThemePack(themeSnapshot.value, themeSnapshot.value.activePalettePack)
  return item && item.installedVersion && item.enabled ? item : null
})
const activeThemeSummary = computed(() => {
  const parts: string[] = []
  const full = findThemePack(themeSnapshot.value, themeSnapshot.value.activeThemePack)
  if (full?.enabled) parts.push(full.installedManifest?.name || full.manifest?.name || full.id)
  if (activePalettePackItem.value) parts.push(activePalettePackItem.value.installedManifest?.name || activePalettePackItem.value.manifest?.name || activePalettePackItem.value.id)
  const seasonal = findThemePack(themeSnapshot.value, themeSnapshot.value.activeSeasonalPack)
  if (seasonal?.enabled) parts.push(seasonal.installedManifest?.name || seasonal.manifest?.name || seasonal.id)
  return parts.length ? `当前已启用：${parts.join('、')}` : '当前使用内置「云舵经典（默认）」外观，零额外 GPU 开销。'
})
const activeHolidayOverride = computed(() => {
  const holidayId = seasonalState.value.holidayId
  if (!holidayId) return undefined
  const pack = findThemePack(themeSnapshot.value, themeSnapshot.value.activeSeasonalPack)
  if (!pack || !pack.enabled) return undefined
  return themePackHolidayOverridesOf(pack)?.[holidayId]
})

function themeCategoryLabel(item: ThemePackItem): string {
  const cat = themePackCategoryOf(item)
  if (cat === 'palette') return '背景配色'
  if (cat === 'seasonal') return '节日特效'
  return '完整主题'
}

async function syncActivePalettes() {
  const seq = ++paletteLoadSeq
  const pack = activePalettePackItem.value
  if (!pack) {
    activePalettes.value = []
    return
  }
  const list = await loadThemePackPalettes(pack)
  if (seq === paletteLoadSeq) activePalettes.value = list
}

function applyThemeSnapshotState(snap: ThemeSnapshot) {
  themeSnapshot.value = snap
  props.preferences.activeThemePack = snap.activeThemePack
  props.preferences.activePalettePack = snap.activePalettePack
  props.preferences.activePaletteId = snap.activePaletteId
  props.preferences.activeSeasonalPack = snap.activeSeasonalPack
  void syncActivePalettes()
}

async function refreshThemeSnapshotState() {
  if (!props.native) return
  const snap = await fetchThemeSnapshot()
  applyThemeSnapshotState(snap)
}

function onThemesChangedEvent(event: Event) {
  const detail = (event as CustomEvent).detail
  if (detail && typeof detail === 'object' && Array.isArray(detail.themes)) {
    applyThemeSnapshotState(normalizeThemeSnapshot(detail))
  } else {
    void refreshThemeSnapshotState()
  }
}

function onDesktopThemeEvent(event: Event) {
  const detail = (event as CustomEvent).detail
  if (detail?.action !== 'themes-changed') return
  const value = detail.value
  if (value && typeof value === 'object' && Array.isArray(value.themes)) {
    applyThemeSnapshotState(normalizeThemeSnapshot(value))
  } else {
    void refreshThemeSnapshotState()
  }
}

async function openThemeMarket() {
  if (!props.native) {
    showFeedback('请在桌面客户端中打开外观市场')
    return
  }
  try {
    await desktopRequest('window/market/open', { tab: 'themes' })
  } catch (error) {
    feedback.value = (error as Error).message || '打开外观市场失败'
  }
}

async function toggleInstalledThemePack(item: ThemePackItem, enabled: boolean) {
  if (!props.native || themeBusy.value) return
  themeBusy.value = true
  feedback.value = ''
  try {
    const snap = await themePackAction(enabled ? 'enable' : 'disable', { id: item.id })
    applyThemeSnapshotState(snap)
    showFeedback(enabled ? `已启用「${item.installedManifest?.name || item.manifest?.name || item.id}」` : `已停用「${item.installedManifest?.name || item.manifest?.name || item.id}」`)
  } catch (error) {
    feedback.value = (error as Error).message || '切换扩展外观失败'
  } finally {
    themeBusy.value = false
  }
}

async function resetThemePacks() {
  if (!props.native || themeBusy.value) return
  themeBusy.value = true
  feedback.value = ''
  try {
    const snap = await themePackAction('reset')
    applyThemeSnapshotState(snap)
    showFeedback('已恢复内置「云舵经典（默认）」外观')
  } catch (error) {
    feedback.value = (error as Error).message || '恢复默认主题失败'
  } finally {
    themeBusy.value = false
  }
}

async function selectThemePalette(paletteId: string) {
  if (!props.native || themeBusy.value) return
  themeBusy.value = true
  feedback.value = ''
  try {
    const snap = await themePackAction('set-palette', { paletteId })
    applyThemeSnapshotState(snap)
    const picked = activePalettes.value.find(p => p.id === paletteId)
    if (picked && props.config.theme !== picked.mode) {
      props.config.theme = picked.mode
      emit('save')
    }
    showFeedback(paletteId ? `已切换背景配色「${picked?.name || paletteId}」` : '已恢复默认背景')
  } catch (error) {
    feedback.value = (error as Error).message || '切换背景配色失败'
  } finally {
    themeBusy.value = false
  }
}

const seasonalDecorDesc = computed(() =>
  activeHolidayOverride.value?.decorDesc ||
  seasonalState.value.holiday?.decorDesc ||
  '为左上角云舵图标点缀对应节日角标，并在右上角悬挂阻尼轻摆挂饰与导航渐变细条（平时零空闲开销）。'
)
const seasonalThemeDesc = computed(() =>
  activeHolidayOverride.value?.themeDesc ||
  seasonalState.value.holiday?.themeDesc ||
  '启用当前节日专属明暗双套配色方案与四角氛围插画或极简矢量纹样。'
)
const seasonalFxDesc = computed(() =>
  activeHolidayOverride.value?.fxDesc ||
  seasonalState.value.holiday?.fxDesc ||
  '随节日自动切换飘雪、灯火金屑、星尘礼花、竹影、桂花、暖金光斑或南瓜萤火。窗口隐藏、性能模式或系统减少动态效果时自动暂停。'
)
const seasonalFxTitle = computed(() => {
  const fxLabel = activeHolidayOverride.value?.fxLabel || seasonalState.value.holiday?.fxLabel
  return fxLabel ? `动态氛围特效 · ${fxLabel}` : '动态氛围特效'
})
function ensureSeasonalActiveOnToggle(key: 'seasonalDecorations' | 'seasonalFullTheme' | 'seasonalSnowfall', value: boolean) {
  props.preferences[key] = value
  if (!value) return
  if (seasonalState.value.mode === 'off') {
    if (seasonalState.value.inWindow && seasonalState.value.seasonKey) {
      props.preferences.seasonalMode = 'auto'
      props.preferences.seasonalAcceptedSeason = seasonalState.value.seasonKey
      props.preferences.seasonalDismissedSeason = ''
    } else {
      props.preferences.seasonalMode = 'manual'
      if (!props.preferences.seasonalThemeId) {
        props.preferences.seasonalThemeId = seasonalState.value.holidayId || seasonalState.value.nextHoliday?.def.id || 'spring_festival'
      }
    }
  } else if (seasonalState.value.mode === 'auto' && !seasonalState.value.inWindow) {
    props.preferences.seasonalMode = 'manual'
    if (!props.preferences.seasonalThemeId) {
      props.preferences.seasonalThemeId = seasonalState.value.nextHoliday?.def.id || 'spring_festival'
    }
  } else if (seasonalState.value.mode === 'auto' && seasonalState.value.seasonKey) {
    props.preferences.seasonalAcceptedSeason = seasonalState.value.seasonKey
    props.preferences.seasonalDismissedSeason = ''
  }
}
function onSelectHolidayTheme(id: string) {
  if (id === 'default') {
    props.preferences.seasonalMode = 'off'
    props.preferences.seasonalThemeId = ''
    emit('save')
    return
  }
  props.preferences.seasonalMode = 'manual'
  props.preferences.seasonalThemeId = id
  props.preferences.seasonalDecorations = true
  props.preferences.seasonalFullTheme = true
  props.preferences.seasonalDismissedSeason = ''
  emit('save')
}
function enableCurrentHolidaySkin() {
  if (seasonalState.value.inWindow && seasonalState.value.seasonKey) {
    props.preferences.seasonalMode = 'auto'
    props.preferences.seasonalAcceptedSeason = seasonalState.value.seasonKey
    props.preferences.seasonalDismissedSeason = ''
    props.preferences.seasonalDecorations = true
    props.preferences.seasonalFullTheme = true
    props.preferences.seasonalSnowfall = true
  } else {
    props.preferences.seasonalMode = 'manual'
    props.preferences.seasonalThemeId =
      props.preferences.seasonalThemeId ||
      seasonalState.value.nextHoliday?.def.id ||
      'spring_festival'
    props.preferences.seasonalDecorations = true
    props.preferences.seasonalFullTheme = true
  }
  emit('save')
}

function onPickServiceProfile(val: string) {
  const next = val === 'self_hosted' ? 'self_hosted' : 'official'
  emit('switch-service-profile', next)
}

const notificationFields = [
  { key: 'notifications', label: '系统通知', hint: '在后台收到发布、AI 与项目消息时显示系统通知。' },
  { key: 'sound', label: '通知声音', hint: '使用系统或自带提示音，免打扰期间保持安静。' },
  { key: 'trayBlink', label: '新消息时闪动托盘', hint: '仅后台新消息触发，打开主窗口后停止闪动。' },
  { key: 'taskbarFlash', label: '任务栏提醒', hint: '后台新消息到达时提醒你返回工作区。' },
  { key: 'showUnreadCount', label: '显示未读消息数量', hint: '在托盘图标提示中显示当前未读数。' }
] as const

const busy = ref(false)
const feedback = ref('')
let feedbackTimer: ReturnType<typeof setTimeout> | undefined
function showFeedback(text: string, autoClearMs = 2800) {
  clearTimeout(feedbackTimer)
  feedback.value = text
  if (text && autoClearMs > 0) {
    feedbackTimer = setTimeout(() => {
      if (feedback.value === text) feedback.value = ''
    }, autoClearMs)
  }
}
function dismissFeedback() {
  clearTimeout(feedbackTimer)
  feedback.value = ''
}
const diagnostics = ref<any[]>([])

// 官方中继加速与故障切换状态（官网域名仅用于发现节点列表，不在界面暴露节点 IP/端口）
interface RelayNodeProbe {
  id: string
  groupId: string
  name: string
  online: boolean
  milliseconds: number
  selected: boolean
  version?: string
}
interface RelaySnapshotState {
  strategy: 'auto' | 'order'
  officialPoolEnabled: boolean
  officialNodes: RelayNodeProbe[]
  activeRelay: { id: string; groupId: string; name: string; latencyMs: number } | null
  probedAt: number | null
}
const relayState = ref<RelaySnapshotState>({
  strategy: 'auto',
  officialPoolEnabled: true,
  officialNodes: [],
  activeRelay: null,
  probedAt: null
})
const relayBusy = ref(false)
const relayPoolExpanded = ref(true)

const officialOnlineNodes = computed(() => relayState.value.officialNodes.filter(n => n.online))
const officialBestNode = computed(() => {
  const list = officialOnlineNodes.value
  if (!list.length) return null
  return list.slice().sort((a, b) => a.milliseconds - b.milliseconds)[0]
})
const officialPoolSummary = computed(() => {
  const s = relayState.value
  const best = officialBestNode.value
  const connectedHere = s.activeRelay?.groupId === 'official_pool'
  return {
    enabled: s.officialPoolEnabled,
    online: officialOnlineNodes.value.length > 0,
    connected: connectedHere,
    latencyMs: connectedHere ? s.activeRelay!.latencyMs : best?.milliseconds ?? null,
    nodeCount: s.officialNodes.length,
    onlineCount: officialOnlineNodes.value.length,
  }
})

async function loadRelayStatus(forceProbe = false) {
  if (!props.native) {
    relayState.value = {
      strategy: 'auto',
      officialPoolEnabled: true,
      officialNodes: [
        { id: 'rly_hk2', groupId: 'official_pool', name: '香港节点', online: true, milliseconds: 58, selected: true, version: '1.0.0' }
      ],
      activeRelay: { id: 'rly_hk2', groupId: 'official_pool', name: '香港节点', latencyMs: 58 },
      probedAt: Date.now()
    }
    return
  }
  if (relayBusy.value) return
  relayBusy.value = true
  try {
    const res = await desktopAction(forceProbe ? 'relay-probe' : 'relay-status')
    if (res?.relay) relayState.value = res.relay
  } catch (error) {
    feedback.value = (error as Error).message || '中继测速失败'
  } finally {
    relayBusy.value = false
  }
}

async function commitRelayConfig(patch: Partial<Pick<RelaySnapshotState, 'strategy' | 'officialPoolEnabled'>>) {
  const next = {
    strategy: patch.strategy ?? relayState.value.strategy,
    officialPoolEnabled: patch.officialPoolEnabled ?? relayState.value.officialPoolEnabled,
    groupOrder: ['official_pool'],
    customRelays: []
  }
  if (!props.native) {
    relayState.value = { ...relayState.value, strategy: next.strategy, officialPoolEnabled: next.officialPoolEnabled }
    return
  }
  relayBusy.value = true
  feedback.value = ''
  try {
    const res = await desktopAction('relay-config', next)
    if (res?.relay) relayState.value = res.relay
    feedback.value = '官方中继策略已更新并完成测速切换'
  } catch (error) {
    feedback.value = (error as Error).message || '保存中继配置失败'
  } finally {
    relayBusy.value = false
  }
}

const updateInfo = ref<{
  current?: string
  hasUpdate?: boolean
  ready?: boolean
  installMode?: string
  version?: string
  publishedAt?: string
  notes?: string
  releaseUrl?: string
  releases?: any[]
  size?: number
  message?: string
} | null>(null)
let updateRevision = 0
watch(() => props.preferences.updateChannel, () => {
  updateRevision++
  updateInfo.value = null
  feedback.value = ''
}, { flush: 'sync' })

// 性能监控数据
interface RuntimeGroup { name: string; description?: string; workingSetSize: number }
interface RuntimeProcess { pid: number; name: string; role?: string; detail?: string; workingSetSize: number; cpu: number }
const metricsData = ref<{
  total: number
  cpu: number
  sampled: boolean
  groups: RuntimeGroup[]
  processes: RuntimeProcess[]
  at: number
  message?: string
} | null>(null)
const metricsStatus = ref('')
let metricsTimer: ReturnType<typeof setInterval> | undefined
let offMetricsActivity: (() => void) | undefined

// 存储统计数据
interface StorageCategory { id: string; name: string; bytes: number }
interface StorageFolder { name: 'data' | 'logs' | 'updates'; path: string; bytes: number }
const storageData = ref<{
  total: number
  categories: StorageCategory[]
  incomplete: boolean
  at: number
  folders: StorageFolder[]
} | null>(null)
const storageStatus = ref('')
const migrateLogsChecked = ref(true)
const logDirDraft = ref(props.preferences.logDirectory || '')

const groupDescriptions: Record<string, string> = {
  主进程: '应用调度、连接和通知',
  GPU: '界面绘制与图形加速',
  业务页: 'WebView 界面渲染进程',
  网络服务: 'HTTP/WebSocket 请求与代理',
  辅助服务: '存储、音频与后台工作线程',
  'WebView 内核': '浏览器内核调度进程',
  其他: '内部服务及辅助进程'
}

const runtimeSegments = computed(() => {
  const groups = metricsData.value?.groups || []
  const sum = groups.reduce((acc, g) => acc + Math.max(0, Number(g.workingSetSize) || 0), 0)
  let offset = 0
  return groups.map((group, index) => {
    const mb = Math.max(0, Number(group.workingSetSize) || 0)
    const width = sum > 0 ? (mb / sum) * 1000 : 0
    const percent = sum > 0 ? (mb / sum) * 100 : 0
    const seg = { ...group, mb, percent, x: offset, width, tone: index % 8 }
    offset += width
    return seg
  })
})

const storageSegments = computed(() => {
  const cats = storageData.value?.categories || []
  const sum = cats.reduce((acc, c) => acc + Math.max(0, Number(c.bytes) || 0), 0)
  let offset = 0
  return cats.map(item => {
    const bytes = Math.max(0, Number(item.bytes) || 0)
    const width = sum > 0 ? (bytes / sum) * 1000 : 0
    const percent = sum > 0 ? (bytes / sum) * 100 : 0
    const seg = { ...item, bytes, percent, x: offset, width }
    offset += width
    return seg
  })
})

const maxProcessMb = computed(() => {
  const list = metricsData.value?.processes || []
  return Math.max(1, ...list.map(p => Number(p.workingSetSize) || 0))
})

const backgroundMemoryPolicy = computed({
  get: () => props.preferences.suspendInBackground ? 'immediate' : props.preferences.unloadWhenIdle ? 'idle' : 'off',
  set: (val: string) => {
    props.preferences.suspendInBackground = val === 'immediate'
    props.preferences.unloadWhenIdle = val === 'idle'
  }
})

const performanceMode = computed({
  get: () => props.config.glass === 'reduced',
  set: (val: boolean) => { props.config.glass = val ? 'reduced' : 'full' }
})

const isQuietActive = computed(() => {
  if (!props.preferences.quietEnabled) return false
  const now = new Date()
  const cur = now.getHours() * 60 + now.getMinutes()
  const toMin = (s: string) => s.split(':').reduce((h, m) => Number(h) * 60 + Number(m), 0)
  const start = toMin(props.preferences.quietStart || '22:00')
  const end = toMin(props.preferences.quietEnd || '08:00')
  return start === end || (start < end ? cur >= start && cur < end : cur >= start || cur < end)
})

function formatBytes(value: number) {
  if (!value || value <= 0) return '0 B'
  const idx = Math.min(4, Math.floor(Math.log(value) / Math.log(1024)))
  return `${(value / 1024 ** idx).toFixed(idx ? 1 : 0)} ${['B', 'KB', 'MB', 'GB', 'TB'][idx]}`
}

function formatMb(value: number) {
  const safe = Number.isFinite(value) ? Math.max(0, value) : 0
  return `${safe.toLocaleString('zh-CN', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} MB`
}

function formatCpu(value: number) {
  const safe = Number.isFinite(value) ? Math.max(0, value) : 0
  return `${safe.toFixed(1)}%`
}

function normalizeMetrics(result: any) {
  if (result && typeof result === 'object' && Array.isArray(result.groups)) {
    return {
      total: Number(result.total) || 0,
      cpu: Number(result.cpu) || 0,
      sampled: Boolean(result.sampled),
      groups: result.groups as RuntimeGroup[],
      processes: (result.processes || []) as RuntimeProcess[],
      at: Number(result.at) || Date.now(),
      message: result.message || ''
    }
  }
  const rows = Array.isArray(result) ? result : result?.Id ? [result] : []
  const processes: RuntimeProcess[] = rows.map((r: any) => ({
    pid: Number(r.Id) || 0,
    name: String(r.ProcessName || 'process'),
    role: '进程',
    workingSetSize: (Number(r.WorkingSet64) || 0) / (1024 * 1024),
    cpu: 0
  }))
  const total = processes.reduce((s, p) => s + p.workingSetSize, 0)
  return {
    total,
    cpu: 0,
    sampled: false,
    groups: total > 0 ? [{ name: '云舵进程', description: '当前运行中的桌面端进程', workingSetSize: total }] : [],
    processes,
    at: Date.now(),
    message: result?.message || ''
  }
}

function normalizeStorage(result: any) {
  const folders: StorageFolder[] = result?.folders || []
  const categories: StorageCategory[] = Array.isArray(result?.categories)
    ? result.categories
    : [
        { id: 'logs', name: '运行日志', bytes: folders.find(f => f.name === 'logs')?.bytes || 0 },
        { id: 'updates', name: '更新安装包', bytes: folders.find(f => f.name === 'updates')?.bytes || 0 },
        { id: 'other', name: '应用数据与缓存', bytes: folders.find(f => f.name === 'data')?.bytes || 0 }
      ]
  const total = Number(result?.total) || categories.reduce((s, c) => s + (Number(c.bytes) || 0), 0)
  return { total, categories, incomplete: Boolean(result?.incomplete), at: Number(result?.at) || Date.now(), folders }
}

function loadPreviewFallback(kind: 'metrics' | 'storage') {
  if (kind === 'metrics') {
    metricsData.value = {
      total: 142.6,
      cpu: 1.4,
      sampled: true,
      groups: [
        { name: '业务页', description: 'WebView 界面渲染进程', workingSetSize: 64.2 },
        { name: 'GPU', description: '界面绘制与图形加速', workingSetSize: 38.5 },
        { name: '主进程', description: '应用调度、连接和通知', workingSetSize: 21.4 },
        { name: '网络服务', description: 'HTTP/WebSocket 请求与代理', workingSetSize: 12.1 },
        { name: '辅助服务', description: '存储、音频与后台工作线程', workingSetSize: 6.4 }
      ],
      processes: [
        { pid: 18420, name: 'msedgewebview2', role: '业务页', detail: 'WebView 界面渲染进程', workingSetSize: 64.2, cpu: 0.7 },
        { pid: 18432, name: 'msedgewebview2', role: 'GPU', detail: '界面绘制与图形加速', workingSetSize: 38.5, cpu: 0.4 },
        { pid: 18104, name: 'yunduo', role: '主进程', detail: '应用调度、连接和通知', workingSetSize: 21.4, cpu: 0.2 },
        { pid: 18456, name: 'msedgewebview2', role: '网络服务', detail: 'HTTP/WebSocket 请求与代理', workingSetSize: 12.1, cpu: 0.1 },
        { pid: 18480, name: 'msedgewebview2', role: '辅助服务', detail: '存储、音频与后台工作线程', workingSetSize: 6.4, cpu: 0.0 }
      ],
      at: Date.now()
    }
    metricsStatus.value = '浏览器预览示意数据 · 原生桌面端每 3 秒实时采样'
  } else {
    storageData.value = {
      total: 186 * 1024 * 1024,
      categories: [
        { id: 'cache', name: '网页缓存', bytes: 98 * 1024 * 1024 },
        { id: 'updates', name: '更新安装包', bytes: 42 * 1024 * 1024 },
        { id: 'session', name: '站点与会话数据', bytes: 24 * 1024 * 1024 },
        { id: 'logs', name: '运行日志', bytes: 14 * 1024 * 1024 },
        { id: 'other', name: '配置与其他', bytes: 8 * 1024 * 1024 }
      ],
      incomplete: false,
      at: Date.now(),
      folders: [
        { name: 'data', path: '%APPDATA%\\cn.opsdeck.rust.v1', bytes: 130 * 1024 * 1024 },
        { name: 'logs', path: '%APPDATA%\\cn.opsdeck.rust.v1\\logs', bytes: 14 * 1024 * 1024 },
        { name: 'updates', path: '%APPDATA%\\cn.opsdeck.rust.v1\\updates', bytes: 42 * 1024 * 1024 }
      ]
    }
    storageStatus.value = '浏览器预览示意数据 · 原生桌面端实时统计本机目录'
  }
}

async function startStandaloneUpdate() {
  if (busy.value || props.pending || !props.native) return
  const isReady = Boolean(updateInfo.value?.ready && updateInfo.value?.installMode !== 'manual')
  if (
    (document.documentElement.dataset.opsdeckUnsaved === 'true' ||
      document.documentElement.dataset.opsdeckBusy === 'true') &&
    !(await desktopConfirm(
      isReady
        ? '更新将重启客户端并自动应用新版，当前存在未保存内容或进行中的操作，确定继续？'
        : '更新将关闭主窗口并切换为独立更新窗口，当前存在未保存内容或进行中的操作，确定继续？'
    ))
  ) {
    return
  }
  busy.value = true
  feedback.value = ''
  try {
    if (isReady) {
      await desktopAction('update-install', { channel: props.preferences.updateChannel })
      return
    }
    await desktopAction('update-start', {
      channel: props.preferences.updateChannel,
      version: updateInfo.value?.version,
      size: updateInfo.value?.size,
    })
  } catch (error) {
    feedback.value = (error as Error).message || (isReady ? '无法启动重启更新，请重试' : '无法启动独立更新窗口，请重试')
    busy.value = false
  }
}

async function inspect(action: string, silent = false) {
  const revision = updateRevision
  const isUpdate = action.startsWith('update-')
  if (!props.native) {
    if (action === 'metrics') loadPreviewFallback('metrics')
    else if (action === 'storage') loadPreviewFallback('storage')
    else if (action === 'diagnose') {
      diagnostics.value = [
        { name: '内网入口', online: true, milliseconds: 12 },
        { name: '外网入口', online: true, milliseconds: 46 }
      ]
    }
    return
  }
  if (busy.value && !silent) return
  if (!silent) { busy.value = true; feedback.value = '' }
  try {
    const payload = action === 'sound'
      ? { soundName: props.preferences.soundName }
      : action === 'migrate-logs'
        ? { directory: logDirDraft.value.trim(), migrate: migrateLogsChecked.value }
        : isUpdate ? { channel: props.preferences.updateChannel } : undefined
    const result = await desktopAction(action, payload)
    if (isUpdate && revision !== updateRevision) return
    if (action === 'metrics') {
      metricsData.value = normalizeMetrics(result)
      metricsStatus.value = metricsData.value.message || `更新于 ${new Date(metricsData.value.at).toLocaleTimeString('zh-CN')} · 每 3 秒自动刷新`
    } else if (action === 'storage') {
      storageData.value = normalizeStorage(result)
      storageStatus.value = `${storageData.value.incomplete ? '部分文件正在使用，显示已统计占用 · ' : '统计完成 · '}${new Date(storageData.value.at).toLocaleTimeString('zh-CN')}`
    } else if (action === 'migrate-logs') {
      props.preferences.logDirectory = logDirDraft.value.trim()
      await inspect('storage', true)
      feedback.value = `日志目录已更新，迁移 ${result.migrated || 0} 个日志文件。${result.retained ? '部分旧文件无法移除，已在原目录保留副本。' : ''}`
    } else if (action === 'diagnose') {
      diagnostics.value = result.results || []
      if (result.relay) relayState.value = result.relay
    } else if (action === 'update-status' || action === 'update-download' || action === 'update-install') {
      updateInfo.value = { ...(updateInfo.value || {}), ...result }
      showFeedback(result.message || '已检查更新')
    } else if (action === 'sound') {
      // 试听提示音时声音本身即反馈，不弹“已完成”横条
    } else if (result?.message) {
      showFeedback(result.message)
    }
  } catch (error) {
    if (isUpdate && revision !== updateRevision) return
    if (action === 'metrics') metricsStatus.value = '占用读取失败，将自动重试，也可点击立即刷新。'
    else if (action === 'storage') storageStatus.value = '存储统计失败，请稍后刷新。'
    else feedback.value = (error as Error).message
  } finally {
    if (!silent) busy.value = false
  }
}

function stopMetricsPolling() {
  clearInterval(metricsTimer)
  metricsTimer = undefined
}

function syncMetricsPolling() {
  stopMetricsPolling()
  if (page.value === 'performance' && !isBackgroundInactive()) {
    void inspect('metrics', true)
    if (props.native) {
      metricsTimer = setInterval(() => {
        if (page.value === 'performance' && !isBackgroundInactive()) void inspect('metrics', true)
      }, 3000)
    }
  }
}

async function pickAndMigrate(kind: 'data' | 'logs' | 'updates', currentPath = '') {
  if (!props.native) {
    feedback.value = '请在桌面客户端中使用目录选择与迁移功能'
    return
  }
  const labels = { data: '应用数据目录', logs: '本地运行日志目录', updates: '更新安装包目录' }
  busy.value = true
  feedback.value = ''
  try {
    const picked = await desktopAction<{ directory?: string | null }>('pick-directory', {
      title: `请选择新的${labels[kind]}`,
      initial: currentPath || ''
    })
    const dir = (picked?.directory || '').trim()
    if (!dir) return
    const result = await desktopAction<any>('migrate-folder', {
      kind,
      directory: dir,
      migrate: kind === 'logs' ? migrateLogsChecked.value : true
    })
    if (kind === 'logs') {
      props.preferences.logDirectory = dir
      logDirDraft.value = dir
    } else if (kind === 'updates') {
      props.preferences.updatesDirectory = dir
    } else if (kind === 'data') {
      props.preferences.dataDirectory = dir
    }
    await inspect('storage', true)
    feedback.value = `${labels[kind]}已迁移至 ${dir}（迁移 ${result?.migrated || 0} 个文件）${result?.restartRecommended ? '，重启客户端后完全生效' : ''}`
  } catch (error) {
    feedback.value = (error as Error).message || '目录迁移失败'
  } finally {
    busy.value = false
  }
}

async function migrateAllToDDrive() {
  if (!props.native) {
    feedback.value = '请在桌面客户端中使用一键迁移到 D 盘功能'
    return
  }
  busy.value = true
  feedback.value = ''
  try {
    const result = await desktopAction<any>('migrate-d-drive')
    await inspect('storage', true)
    feedback.value = result?.message || '已一键迁移到 D 盘，重启客户端后完全生效'
  } catch (error) {
    feedback.value = (error as Error).message || '一键迁移到 D 盘失败'
  } finally {
    busy.value = false
  }
}

async function cleanOldUpdatesNow() {
  if (!props.native) {
    feedback.value = '请在桌面客户端中清理旧更新包'
    return
  }
  busy.value = true
  feedback.value = ''
  try {
    const result = await desktopAction<any>('clean-updates')
    await inspect('storage', true)
    feedback.value = result?.message || '旧更新包清理完成'
  } catch (error) {
    feedback.value = (error as Error).message || '清理旧更新包失败'
  } finally {
    busy.value = false
  }
}

function formatShortcutDisplay(raw: string) {
  if (!raw) return ''
  const parts = raw.split('+').map(part => part.trim()).filter(Boolean)
  const mapped = parts.map(part => {
    const key = part.toLowerCase()
    if (key === 'commandorcontrol' || key === 'cmdorctrl') return isMac ? '⌘' : 'Ctrl'
    if (key === 'control' || key === 'ctrl') return isMac ? '⌃' : 'Ctrl'
    if (key === 'alt' || key === 'option') return isMac ? '⌥' : 'Alt'
    if (key === 'shift') return isMac ? '⇧' : 'Shift'
    if (key === 'super' || key === 'meta' || key === 'command' || key === 'cmd') return isMac ? '⌘' : 'Win'
    if (key === ' ') return 'Space'
    return part.length === 1 ? part.toUpperCase() : part
  })
  return isMac ? mapped.join(' ') : mapped.join(' + ')
}

const shortcutHintText = computed(() =>
  isMac
    ? '点击输入框后按下组合键，例如 ⌘ ⌥ O；按 Delete 清空。'
    : '点击输入框后按下组合键，例如 Ctrl + Alt + O；按 Backspace 清空。'
)

function shortcut(event: KeyboardEvent) {
  if (event.key === 'Escape') return
  event.preventDefault()
  event.stopPropagation()
  if (['Backspace', 'Delete'].includes(event.key)) {
    props.preferences.globalShortcut = ''
    feedback.value = ''
    return
  }
  if (['Control', 'Alt', 'Shift', 'Meta', 'Tab'].includes(event.key)) return
  if (isMac ? (!event.metaKey && !event.ctrlKey && !event.altKey) : (!event.ctrlKey && !event.altKey)) {
    feedback.value = isMac ? '请搭配 ⌘、⌃ 或 ⌥ 使用。' : '请搭配 Ctrl 或 Alt 使用。'
    return
  }
  let mainKey = event.code.startsWith('Key')
    ? event.code.slice(3)
    : event.code.startsWith('Digit')
      ? event.code.slice(5)
      : event.code === 'Space'
        ? 'Space'
        : event.key.length === 1
          ? event.key.toUpperCase()
          : event.key
  if (mainKey === ' ') mainKey = 'Space'
  const parts = [
    event.ctrlKey ? 'Control' : '',
    event.metaKey ? 'Super' : '',
    event.altKey ? 'Alt' : '',
    event.shiftKey ? 'Shift' : '',
    mainKey
  ]
  props.preferences.globalShortcut = parts.filter(Boolean).join('+')
  feedback.value = ''
}

watch(() => props.preferences.logDirectory, value => { logDirDraft.value = value || '' })

watch(
  () => [props.initialPage, props.focusNonce] as const,
  ([nextPage]) => {
    const target = normalizePageId(nextPage)
    navigateTo(target, { pushHistory: true, autoCheck: target === 'updates' })
  }
)

onMounted(() => {
  window.addEventListener('keydown', onGlobalKeydown, true)
  window.addEventListener(THEMES_CHANGED_EVENT, onThemesChangedEvent)
  window.addEventListener('yunduo:desktop', onDesktopThemeEvent)
  offMetricsActivity = onBackgroundActivityChange(syncMetricsPolling)
  void inspect('storage', true)
  if (props.config.service_profile === 'official') void loadRelayStatus(false)
  else void inspect('diagnose', true)
  void inspect('metrics', true)
  void refreshThemeSnapshotState()
  triggerPageSideEffects(page.value, page.value === 'updates')
})

onUnmounted(() => {
  window.removeEventListener('keydown', onGlobalKeydown, true)
  window.removeEventListener(THEMES_CHANGED_EVENT, onThemesChangedEvent)
  window.removeEventListener('yunduo:desktop', onDesktopThemeEvent)
  clearTimeout(flashTimer)
  clearTimeout(feedbackTimer)
  stopMetricsPolling()
  offMetricsActivity?.()
})
</script>

<template>
  <div class="desktop-overlay ws-overlay" @click.self="emit('close')">
    <section class="ws-settings-shell" role="dialog" aria-modal="true" aria-labelledby="ws-settings-title">
      <!-- 左侧一体化导航栏 -->
      <aside class="ws-sidebar">
        <div class="ws-sidebar-top">
          <div class="ws-brand">
            <span class="ws-brand-icon"><Icon name="settings" :size="15" /></span>
            <span>桌面设置</span>
          </div>
          <div class="ws-history-nav" aria-label="浏览历史">
            <button
              type="button"
              class="ws-icon-btn"
              :disabled="!canGoBack"
              :title="isSearching ? '返回原页面' : '后退'"
              aria-label="后退"
              @click="goBack"
            >
              <Icon name="arrow-left" :size="14" />
            </button>
            <button
              type="button"
              class="ws-icon-btn"
              :disabled="!canGoForward"
              title="前进"
              aria-label="前进"
              @click="goForward"
            >
              <Icon name="arrow-right" :size="14" />
            </button>
          </div>
        </div>

        <div class="ws-search-box" :class="{ focused: searchFocused, filled: !!effectiveQuery }">
          <Icon name="search" :size="14" class="ws-search-icon" />
          <input
            ref="searchInputRef"
            v-model="searchText"
            type="text"
            class="ws-search-input"
            placeholder="查找设置"
            aria-label="查找设置"
            @focus="searchFocused = true"
            @blur="searchFocused = false"
            @compositionupdate="onCompositionUpdate"
            @compositionend="onCompositionEnd"
            @keydown="onSearchKeydown"
          >
          <button
            v-if="effectiveQuery"
            type="button"
            class="ws-search-clear"
            aria-label="清空搜索"
            @mousedown.prevent
            @click="clearSearch(true); searchInputRef?.focus()"
          >
            <Icon name="close" :size="12" />
          </button>
          <kbd v-else-if="!searchFocused" class="ws-search-kbd" aria-hidden="true">{{ searchShortcutLabel }}</kbd>
        </div>

        <nav class="ws-nav-list" aria-label="设置分类">
          <button
            v-for="tab in tabs"
            :key="tab.id"
            type="button"
            class="ws-nav-item"
            :class="{
              active: !isSearching && page === tab.id,
              dimmed: isSearching && getTabHitCount(tab.id) === 0
            }"
            :aria-current="!isSearching && page === tab.id ? 'page' : undefined"
            @click="navigateTo(tab.id, { pushHistory: true })"
          >
            <Icon :name="tab.icon" :size="15" class="ws-nav-icon" />
            <span class="ws-nav-label">{{ tab.label }}</span>
            <span v-if="isSearching && getTabHitCount(tab.id) > 0" class="ws-nav-count">
              {{ getTabHitCount(tab.id) }}
            </span>
          </button>
        </nav>

        <div class="ws-sidebar-foot">
          <span class="ws-foot-ver">云舵 v{{ version || updateInfo?.current || '0.2.38' }}</span>
        </div>
      </aside>

      <!-- 右侧内容区 -->
      <div class="ws-main">
        <header class="ws-page-header" :class="{ scrolled }">
          <div class="ws-page-title-row">
            <h2 id="ws-settings-title">{{ isSearching ? '搜索结果' : getTabLabel(page) }}</h2>
            <span v-if="isSearching" class="ws-result-count">{{ searchOutcome.total }} 项</span>
          </div>
          <button type="button" class="ws-icon-btn ws-close-btn" aria-label="关闭设置" :disabled="pending" @click="emit('close')">
            <Icon name="close" :size="15" />
          </button>
        </header>

        <main ref="scrollPaneRef" class="ws-scroll-pane" @scroll.passive="onPaneScroll">
          <!-- 搜索结果聚合视图 -->
          <div v-if="isSearching" class="ws-search-results">
            <template v-if="groupedSearchResults.length">
              <div v-for="group in groupedSearchResults" :key="group.tab.id" class="ws-search-group">
                <div class="ws-search-group-lead">
                  <div class="ws-search-group-title">
                    <Icon :name="group.tab.icon" :size="15" />
                    <span>{{ group.tab.label }}</span>
                  </div>
                  <button
                    type="button"
                    class="ws-search-jump"
                    @click="navigateTo(group.tab.id, { pushHistory: true })"
                  >
                    在“{{ group.tab.label }}”中查看 ›
                  </button>
                </div>

                <SettingsSectionCard
                  v-for="sec in group.sections"
                  :key="sec.meta.id"
                  :title="sec.meta.title"
                  :icon="sec.meta.icon"
                >
                  <SettingsRow
                    v-for="entry in sec.items"
                    :key="entry.item.id"
                    :title="entry.item.title"
                    :title-parts="entry.titleParts"
                    :description="entry.item.description"
                    :desc-parts="entry.descParts"
                    :unlocked-titles="entry.unlockedTitles"
                    :active="entry.flatIndex === activeSearchIndex"
                    :clickable="isJumpOnlySetting(entry.item.id)"
                    @mouseenter="activeSearchIndex = entry.flatIndex"
                    @click="isJumpOnlySetting(entry.item.id) ? openSearchResult(entry) : undefined"
                  >
                    <!-- 直接在搜索结果内提供真实可操作控件（全部采用 Win顺 分段切换风格） -->
                    <SettingsSegmented
                      v-if="entry.item.id === 'theme'"
                      v-model="config.theme"
                      :options="themeSegOptions"
                      size="sm"
                      aria-label="外观主题"
                    />
                    <input
                      v-else-if="entry.item.id === 'globalShortcut'"
                      :value="formatShortcutDisplay(preferences.globalShortcut)"
                      readonly
                      placeholder="未设置"
                      aria-label="唤起快捷键"
                      @click.stop
                      @keydown="shortcut"
                    >
                    <SettingsToggle v-else-if="entry.item.id === 'openAtLogin'" v-model="preferences.openAtLogin" aria-label="开机自启动" />
                    <SettingsToggle v-else-if="entry.item.id === 'startHidden'" v-model="preferences.startHidden" aria-label="启动时收起到托盘" />
                    <SettingsSegmented
                      v-else-if="entry.item.id === 'closeAction'"
                      v-model="preferences.closeAction"
                      :options="closeActionOptions"
                      size="sm"
                      aria-label="关闭主窗口时"
                    />
                    <SettingsToggle v-else-if="entry.item.id === 'auroraGlow'" v-model="preferences.auroraGlow" aria-label="炫彩流光效果" />
                    <SettingsToggle v-else-if="entry.item.id === 'desktopPet'" v-model="preferences.desktopPet" aria-label="显示小柚助手" />
                    <SettingsSegmented
                      v-else-if="entry.item.id === 'seasonalMode'"
                      v-model="seasonalModeValue"
                      :options="seasonalModeOptions"
                      size="sm"
                      aria-label="节日主题模式"
                    />
                    <button
                      v-else-if="entry.item.id === 'themeExtensions'"
                      type="button"
                      class="desktop-secondary ws-head-btn"
                      @click.stop="openThemeMarket()"
                    >前往外观市场 ›</button>
                    <button
                      v-else-if="entry.item.id === 'seasonalThemePicker'"
                      type="button"
                      class="desktop-secondary ws-head-btn"
                      @click.stop="navigateTo('appearance', { focusSettingId: 'seasonalThemePicker' })"
                    >浏览节日库</button>
                    <SettingsToggle
                      v-else-if="entry.item.id === 'seasonalPromptEnabled'"
                      v-model="preferences.seasonalPromptEnabled"
                      aria-label="节日前 3 天自动提醒"
                    />
                    <SettingsToggle
                      v-else-if="entry.item.id === 'seasonalDecorations'"
                      :model-value="preferences.seasonalDecorations"
                      aria-label="节日装扮"
                      @update:model-value="(val: boolean) => ensureSeasonalActiveOnToggle('seasonalDecorations', val)"
                    />
                    <SettingsToggle
                      v-else-if="entry.item.id === 'seasonalFullTheme'"
                      :model-value="preferences.seasonalFullTheme"
                      aria-label="完整主题配色"
                      @update:model-value="(val: boolean) => ensureSeasonalActiveOnToggle('seasonalFullTheme', val)"
                    />
                    <SettingsToggle
                      v-else-if="entry.item.id === 'seasonalSnowfall'"
                      :model-value="preferences.seasonalSnowfall"
                      aria-label="动态氛围特效"
                      @update:model-value="(val: boolean) => ensureSeasonalActiveOnToggle('seasonalSnowfall', val)"
                    />

                    <!-- 通知 -->
                    <SettingsToggle v-else-if="entry.item.id === 'notifications'" v-model="preferences.notifications" aria-label="系统通知" />
                    <SettingsToggle v-else-if="entry.item.id === 'sound'" v-model="preferences.sound" aria-label="通知声音" />
                    <SettingsToggle v-else-if="entry.item.id === 'trayBlink'" v-model="preferences.trayBlink" aria-label="新消息时闪动托盘" />
                    <SettingsToggle v-else-if="entry.item.id === 'taskbarFlash'" v-model="preferences.taskbarFlash" aria-label="任务栏提醒" />
                    <SettingsToggle v-else-if="entry.item.id === 'showUnreadCount'" v-model="preferences.showUnreadCount" aria-label="显示未读消息数量" />
                    <button v-else-if="entry.item.id === 'soundName'" type="button" class="desktop-secondary ws-head-btn" @click.stop="inspect('sound')">
                      试听当前
                    </button>
                    <SettingsToggle v-else-if="entry.item.id === 'quietEnabled'" v-model="preferences.quietEnabled" aria-label="定时免打扰" />
                    <div v-else-if="entry.item.id === 'quietRange'" class="ws-time-range" @click.stop>
                      <label>开始<input v-model="preferences.quietStart" type="time"></label>
                      <span class="ws-time-sep">至</span>
                      <label>结束<input v-model="preferences.quietEnd" type="time"></label>
                      <span class="quiet-badge" :class="{ active: isQuietActive }">
                        {{ preferences.quietEnabled ? (isQuietActive ? '生效中' : '非时段') : '未开启' }}
                      </span>
                    </div>

                    <!-- 连接 -->
                    <SettingsSegmented
                      v-else-if="entry.item.id === 'serviceProfile'"
                      :model-value="config.service_profile"
                      :options="serviceProfileOptions"
                      :disabled="pending"
                      size="sm"
                      aria-label="服务模式"
                      @change="onPickServiceProfile"
                    />
                    <input v-else-if="entry.item.id === 'lanUrl'" v-model="config.lan" type="url" placeholder="http://192.168.1.10:8088" :disabled="pending" @click.stop>
                    <input v-else-if="entry.item.id === 'wanUrl'" v-model="config.wan" type="url" placeholder="https://ops.example.com" :disabled="pending" @click.stop>
                    <SettingsSegmented
                      v-else-if="entry.item.id === 'connectionMode'"
                      v-model="config.mode"
                      :options="connectionModeOptions"
                      :disabled="pending"
                      size="sm"
                      aria-label="连接方式"
                    />
                    <SettingsToggle
                      v-else-if="entry.item.id === 'localAccelerate'"
                      :model-value="config.service_profile === 'official' ? true : config.local_accelerate"
                      :disabled="pending || config.service_profile === 'official'"
                      aria-label="本机直连加速"
                      @update:model-value="(val: boolean) => { if (config.service_profile !== 'official') config.local_accelerate = val }"
                    />

                    <!-- 性能 -->
                    <SettingsSegmented
                      v-else-if="entry.item.id === 'backgroundMemoryPolicy'"
                      v-model="backgroundMemoryPolicy"
                      :options="memoryPolicyOptions"
                      size="sm"
                      aria-label="后台内存回收策略"
                    />
                    <input
                      v-else-if="entry.item.id === 'unloadAfterMinutes'"
                      v-model.number="preferences.unloadAfterMinutes"
                      type="number"
                      min="5"
                      max="120"
                      aria-label="闲置时长"
                      @click.stop
                    >
                    <SettingsToggle v-else-if="entry.item.id === 'performanceMode'" v-model="performanceMode" aria-label="性能模式" />

                    <!-- 存储 -->
                    <SettingsToggle v-else-if="entry.item.id === 'migrateLogs'" v-model="migrateLogsChecked" aria-label="迁移日志时自动转移旧文件" />
                    <SettingsToggle v-else-if="entry.item.id === 'autoCleanUpdates'" v-model="preferences.autoCleanUpdates" aria-label="更新安装包自动清理" />
                    <button v-else-if="entry.item.id === 'resetCache'" type="button" class="desktop-secondary ws-head-btn" @click.stop="emit('action', 'reset')">
                      重建页面缓存
                    </button>

                    <!-- 更新 -->
                    <SettingsSegmented
                      v-else-if="entry.item.id === 'updateChannel'"
                      v-model="preferences.updateChannel"
                      :options="updateChannelOptions"
                      :disabled="busy || pending"
                      size="sm"
                      aria-label="更新通道"
                      @change="emit('save')"
                    />
                    <SettingsToggle v-else-if="entry.item.id === 'autoCheckUpdates'" v-model="preferences.autoCheckUpdates" aria-label="自动检查更新" />
                    <SettingsToggle v-else-if="entry.item.id === 'autoDownloadUpdates'" v-model="preferences.autoDownloadUpdates" aria-label="自动下载更新" />

                    <!-- 综合卡片类（内存/存储概览、中继池、关于）跳转到对应页面查看详情 -->
                    <button v-else type="button" class="ws-search-go-btn" @click.stop="openSearchResult(entry)">
                      前往 ›
                    </button>
                    <template v-if="entry.item.id === 'soundName'" #body>
                      <SettingsSegmented
                        v-model="preferences.soundName"
                        :options="soundOptions"
                        size="sm"
                        wrap
                        aria-label="通知提示音"
                      />
                    </template>
                  </SettingsRow>
                </SettingsSectionCard>
              </div>
            </template>

            <div v-else class="ws-search-empty">
              <Icon name="search" :size="24" />
              <strong>未找到与“{{ effectiveQuery }}”相关的设置</strong>
              <p>可以尝试搜索“主题”“快捷键”“托盘”“免打扰”“中继”或“D盘”。</p>
              <button type="button" class="desktop-secondary" @click="clearSearch(true); searchInputRef?.focus()">清空搜索</button>
            </div>
          </div>

          <!-- 分页内容视图 -->
          <Transition v-else name="ws-page" mode="out-in">
            <!-- 通用 -->
            <div v-if="page === 'general'" key="general" class="ws-page-stack">
              <SettingsSectionCard title="启动与窗口" icon="sliders">
                <SettingsRow
                  item-id="globalShortcut"
                  title="唤起全局快捷键"
                  :description="shortcutHintText"
                  :flashing="flashingId === 'globalShortcut'"
                >
                  <input
                    :value="formatShortcutDisplay(preferences.globalShortcut)"
                    readonly
                    placeholder="未设置"
                    aria-label="唤起快捷键"
                    @keydown="shortcut"
                  >
                </SettingsRow>
                <SettingsRow
                  item-id="openAtLogin"
                  title="开机自启动"
                  description="登录电脑后自动运行云舵。"
                  :flashing="flashingId === 'openAtLogin'"
                >
                  <SettingsToggle v-model="preferences.openAtLogin" aria-label="开机自启动" />
                </SettingsRow>
                <SettingsRow
                  item-id="startHidden"
                  title="启动时收起到托盘"
                  description="在后台自动连接服务并接收消息提醒。"
                  :flashing="flashingId === 'startHidden'"
                >
                  <SettingsToggle v-model="preferences.startHidden" aria-label="启动时收起到托盘" />
                </SettingsRow>
                <SettingsRow
                  item-id="closeAction"
                  title="关闭主窗口时"
                  description="收起后继续接收后台消息，退出则停止接收。"
                  :flashing="flashingId === 'closeAction'"
                >
                  <SettingsSegmented v-model="preferences.closeAction" :options="closeActionOptions" aria-label="关闭主窗口时" />
                </SettingsRow>
              </SettingsSectionCard>
            </div>

            <!-- 外观（独立分类，参考 Win顺 外观设置） -->
            <div v-else-if="page === 'appearance'" key="appearance" class="ws-page-stack">
              <SettingsSectionCard title="主题与窗口质感" icon="palette">
                <SettingsRow
                  item-id="theme"
                  title="主题"
                  description="“跟随系统”时随 Windows 的浅色、深色模式自动切换。"
                  :flashing="flashingId === 'theme'"
                >
                  <template #body>
                    <SettingsThemePicker v-model="config.theme" :christmas="seasonalState.fullThemeActive" />
                  </template>
                </SettingsRow>
              </SettingsSectionCard>

              <SettingsSectionCard title="节日主题" icon="sparkles">
                <template #action>
                  <button
                    v-if="!seasonalState.active"
                    type="button"
                    class="desktop-secondary ws-head-btn"
                    @click="enableCurrentHolidaySkin"
                  >
                    {{
                      seasonalState.inWindow && seasonalState.holiday
                        ? `立即换上${seasonalState.holiday.shortName}主题`
                        : seasonalState.expiredAuto
                          ? '重新开启节日主题'
                          : '立即体验节日主题'
                    }}
                  </button>
                  <span v-else class="quiet-badge active">{{ seasonalStatusText }}</span>
                </template>
                <SettingsRow
                  item-id="seasonalMode"
                  title="节日主题模式"
                  :description="seasonalModeDesc"
                  :flashing="flashingId === 'seasonalMode'"
                >
                  <SettingsSegmented
                    v-model="seasonalModeValue"
                    :options="seasonalModeOptions"
                    size="sm"
                    aria-label="节日主题模式"
                  />
                </SettingsRow>
                <SettingsRow
                  item-id="seasonalThemePicker"
                  title="节日主题库"
                  description="按分类浏览中国节日与国际节日主题，点击卡片即可常驻体验；选择“默认外观”恢复克制中性配色。"
                  :flashing="flashingId === 'seasonalThemePicker'"
                >
                  <template #body>
                    <HolidayThemePicker
                      :active-mode="seasonalState.mode"
                      :selected-id="selectedHolidayId"
                      :active-holiday-id="seasonalState.active ? seasonalState.holidayId : ''"
                      @select="onSelectHolidayTheme"
                    />
                  </template>
                </SettingsRow>
                <SettingsRow
                  item-id="seasonalPromptEnabled"
                  title="节日前 3 天自动提醒"
                  description="处于自动模式时，进入任意节日窗口前 3 天弹出轻提示条，由你决定一键换肤、仅装扮或本季暂不。"
                  :flashing="flashingId === 'seasonalPromptEnabled'"
                >
                  <SettingsToggle v-model="preferences.seasonalPromptEnabled" aria-label="节日前 3 天自动提醒" />
                </SettingsRow>
                <SettingsRow
                  item-id="seasonalDecorations"
                  title="节日装扮"
                  :description="seasonalDecorDesc"
                  :flashing="flashingId === 'seasonalDecorations'"
                >
                  <SettingsToggle
                    :model-value="preferences.seasonalDecorations"
                    aria-label="节日装扮"
                    @update:model-value="(val: boolean) => ensureSeasonalActiveOnToggle('seasonalDecorations', val)"
                  />
                </SettingsRow>
                <SettingsRow
                  item-id="seasonalFullTheme"
                  title="完整主题配色"
                  :description="seasonalThemeDesc"
                  :flashing="flashingId === 'seasonalFullTheme'"
                >
                  <SettingsToggle
                    :model-value="preferences.seasonalFullTheme"
                    aria-label="完整主题配色"
                    @update:model-value="(val: boolean) => ensureSeasonalActiveOnToggle('seasonalFullTheme', val)"
                  />
                </SettingsRow>
                <SettingsRow
                  item-id="seasonalSnowfall"
                  :title="seasonalFxTitle"
                  :description="seasonalFxDesc"
                  :flashing="flashingId === 'seasonalSnowfall'"
                >
                  <SettingsToggle
                    :model-value="preferences.seasonalSnowfall"
                    :aria-label="seasonalFxTitle"
                    @update:model-value="(val: boolean) => ensureSeasonalActiveOnToggle('seasonalSnowfall', val)"
                  />
                </SettingsRow>
              </SettingsSectionCard>

              <SettingsSectionCard title="视觉与显示" icon="sparkles">
                <SettingsRow
                  item-id="auroraGlow"
                  title="炫彩流光效果"
                  description="为窗口边缘、标题栏与液态玻璃底景增加柔和流动的极光炫彩高光，性能模式下自动暂停。"
                  :flashing="flashingId === 'auroraGlow'"
                >
                  <SettingsToggle v-model="preferences.auroraGlow" aria-label="炫彩流光效果" />
                </SettingsRow>
                <SettingsRow
                  item-id="desktopPet"
                  title="显示小柚助手"
                  description="在工作区中显示悬浮助手入口。"
                  :flashing="flashingId === 'desktopPet'"
                >
                  <SettingsToggle v-model="preferences.desktopPet" aria-label="显示小柚助手" />
                </SettingsRow>
                <SettingsRow
                  item-id="performanceMode"
                  title="性能模式"
                  description="降低透明度，关闭业务页动画、毛玻璃与 3D 特效。"
                  :flashing="flashingId === 'performanceMode'"
                >
                  <SettingsToggle v-model="performanceMode" aria-label="性能模式" />
                </SettingsRow>
              </SettingsSectionCard>

              <SettingsSectionCard title="扩展外观" icon="palette">
                <template #action>
                  <button type="button" class="desktop-secondary ws-head-btn" @click="openThemeMarket()">
                    前往外观市场 ›
                  </button>
                </template>
                <SettingsRow
                  item-id="themeExtensions"
                  title="已安装扩展外观"
                  :description="activeThemeSummary"
                  :flashing="flashingId === 'themeExtensions'"
                >
                  <button
                    type="button"
                    class="desktop-secondary ws-head-btn"
                    :disabled="themeBusy || !hasActiveThemePack"
                    @click="resetThemePacks()"
                  >
                    恢复默认主题
                  </button>
                </SettingsRow>
                <p v-if="themeSnapshot.restartRequiredForTransparency" class="ws-ext-restart-note">
                  当前外观包包含透明窗口能力，请重启客户端窗口后完整生效。
                </p>
                <template v-if="installedThemePacks.length">
                  <div v-for="item in installedThemePacks" :key="item.id" class="ws-ext-pack-row">
                    <div class="ws-ext-pack-meta">
                      <strong>{{ item.installedManifest?.name || item.manifest?.name || item.id }}</strong>
                      <span class="ws-ext-pack-badge">{{ themeCategoryLabel(item) }}</span>
                      <small>v{{ item.installedVersion || item.manifest?.version || '—' }}</small>
                    </div>
                    <SettingsToggle
                      :model-value="Boolean(item.enabled)"
                      :disabled="themeBusy || item.revoked || !item.compatible"
                      :aria-label="`启用 ${item.installedManifest?.name || item.manifest?.name || item.id}`"
                      @update:model-value="(val: boolean) => toggleInstalledThemePack(item, val)"
                    />
                  </div>
                </template>
                <p v-else class="ws-ext-empty">尚未安装扩展外观包，可在外观市场按需下载主题、配色或节日特效。</p>
                <SettingsRow
                  v-if="activePalettePackItem && activePalettes.length"
                  item-id="themeExtensionPalettes"
                  title="扩展背景配色"
                  :description="`来自已启用配色包「${activePalettePackItem.installedManifest?.name || activePalettePackItem.manifest?.name || activePalettePackItem.id}」`"
                >
                  <template #body>
                    <SettingsBackgroundPicker
                      :model-value="themeSnapshot.activePaletteId"
                      :palettes="activePalettes"
                      :disabled="themeBusy"
                      @update:model-value="selectThemePalette"
                    />
                  </template>
                </SettingsRow>
              </SettingsSectionCard>
            </div>

            <!-- 通知 -->
            <div v-else-if="page === 'notifications'" key="notifications" class="ws-page-stack">
              <SettingsSectionCard title="消息提醒" icon="bell">
                <template #action>
                  <button type="button" class="desktop-secondary ws-head-btn" :disabled="busy || !native" @click="inspect('test-notification')">
                    测试系统通知
                  </button>
                </template>
                <SettingsRow
                  v-for="field in notificationFields"
                  :key="field.key"
                  :item-id="field.key"
                  :title="field.label"
                  :description="field.hint"
                  :flashing="flashingId === field.key"
                >
                  <SettingsToggle v-model="preferences[field.key]" :aria-label="field.label" />
                </SettingsRow>
                <SettingsRow
                  item-id="soundName"
                  title="通知提示音"
                  description="可选系统默认或云舵自带音色，点击右侧试听。"
                  :flashing="flashingId === 'soundName'"
                >
                  <button type="button" class="desktop-secondary ws-head-btn" @click="inspect('sound')">试听</button>
                  <template #body>
                    <SettingsSegmented v-model="preferences.soundName" :options="soundOptions" size="sm" wrap aria-label="通知提示音" />
                  </template>
                </SettingsRow>
              </SettingsSectionCard>

              <SettingsSectionCard title="免打扰时段" icon="moon">
                <SettingsRow
                  item-id="quietEnabled"
                  title="定时免打扰"
                  description="按本机时间暂停系统通知、声音与托盘闪动，未读消息保留。"
                  :flashing="flashingId === 'quietEnabled'"
                >
                  <SettingsToggle v-model="preferences.quietEnabled" aria-label="定时免打扰" />
                </SettingsRow>
                <SettingsRow
                  item-id="quietRange"
                  title="免打扰时间范围"
                  description="支持跨午夜时段；开始与结束相同表示全天免打扰。"
                  sub
                  :flashing="flashingId === 'quietRange'"
                >
                  <div class="ws-time-range">
                    <label>开始<input v-model="preferences.quietStart" type="time"></label>
                    <span class="ws-time-sep">至</span>
                    <label>结束<input v-model="preferences.quietEnd" type="time"></label>
                    <span class="quiet-badge" :class="{ active: isQuietActive }">
                      {{ preferences.quietEnabled ? (isQuietActive ? '生效中' : '非时段') : '未开启' }}
                    </span>
                  </div>
                </SettingsRow>
              </SettingsSectionCard>
            </div>

            <!-- 连接 -->
            <div v-else-if="page === 'connection'" key="connection" class="ws-page-stack">
              <SettingsSectionCard title="服务模式与连接" icon="globe">
                <template #action>
                  <button type="button" class="desktop-secondary ws-head-btn" :disabled="busy" @click="inspect('diagnose')">
                    诊断远程通道
                  </button>
                </template>
                <SettingsRow
                  item-id="serviceProfile"
                  title="服务模式"
                  description="随时在官方云端与私有部署间切换，切换后自动关闭设置页并重连。"
                  :flashing="flashingId === 'serviceProfile'"
                >
                  <SettingsSegmented
                    :model-value="config.service_profile"
                    :options="serviceProfileOptions"
                    :disabled="pending"
                    aria-label="服务模式"
                    @change="onPickServiceProfile"
                  />
                </SettingsRow>

                <SettingsRow
                  title="当前连接状态"
                  :description="connected
                    ? (config.service_profile === 'official'
                        ? (relayState.activeRelay ? `已通过「${relayState.activeRelay.name}」连接（${relayState.activeRelay.latencyMs} ms）` : '官方云端 + 本机加速已连接')
                        : (localAccelerate ? '远程工作台已连接（本机直连加速已开启）' : '远程工作台已连接'))
                    : '等待连接远程工作台'"
                  sub
                >
                  <span class="ws-status-pill" :class="{ online: connected }">
                    <i></i>{{ connected ? '已连接' : '等待连接' }}
                  </span>
                </SettingsRow>

                <template v-if="config.service_profile !== 'official'">
                  <SettingsRow
                    item-id="lanUrl"
                    title="内网地址"
                    description="局域网或 VPN 直连地址。"
                    :flashing="flashingId === 'lanUrl'"
                  >
                    <input v-model="config.lan" type="url" placeholder="http://192.168.1.10:8088" :disabled="pending">
                  </SettingsRow>
                  <SettingsRow
                    item-id="wanUrl"
                    title="外网地址"
                    description="公网域名或端口映射地址。"
                    :flashing="flashingId === 'wanUrl'"
                  >
                    <input v-model="config.wan" type="url" placeholder="https://ops.example.com" :disabled="pending">
                  </SettingsRow>
                  <SettingsRow
                    item-id="connectionMode"
                    title="连接方式"
                    description="默认自动优先内网通道，内网不可达时自动切换外网。"
                    :flashing="flashingId === 'connectionMode'"
                  >
                    <SettingsSegmented v-model="config.mode" :options="connectionModeOptions" :disabled="pending" aria-label="连接方式" />
                  </SettingsRow>
                  <SettingsRow
                    item-id="localAccelerate"
                    title="本机直连加速"
                    description="文档与协作保留在远程工作台，仅将大文件直读发布、SSH 与日志切换为本机直连。"
                    :flashing="flashingId === 'localAccelerate'"
                  >
                    <SettingsToggle v-model="config.local_accelerate" :disabled="pending" aria-label="本机直连加速" />
                  </SettingsRow>
                  <SettingsRow v-if="diagnostics.length" title="通道诊断结果" sub>
                    <template #body>
                      <div class="settings-diagnostics ws-diag-grid">
                        <article v-for="item in diagnostics" :key="item.name" :class="{ online: item.online }">
                          <div class="diag-head">
                            <strong>{{ item.name }}</strong>
                            <span class="diag-pill" :class="{ online: item.online }"><i></i>{{ item.online ? '正常' : '不可用' }}</span>
                          </div>
                          <small>响应延迟 {{ item.milliseconds }} ms</small>
                        </article>
                      </div>
                    </template>
                  </SettingsRow>
                </template>
                <template v-else>
                  <SettingsRow
                    item-id="localAccelerate"
                    title="本机直连加速（官方云端强制开启）"
                    :description="`发现服务：${officialEndpoint || '官方发现服务'}（仅拉取在线中继池，大文件与 SSH 凭据 100% 留在本机）。`"
                    :flashing="flashingId === 'localAccelerate'"
                  >
                    <SettingsToggle :model-value="true" disabled aria-label="本机直连加速" />
                  </SettingsRow>
                </template>

                <SettingsRow title="应用连接变更" description="修改服务模式或地址后，点击右侧按钮立即应用并重连。">
                  <button type="button" class="desktop-primary ws-apply-btn" :disabled="pending" @click="emit('connect')">
                    {{ pending ? '正在应用…' : '应用连接设置' }}
                  </button>
                </SettingsRow>
              </SettingsSectionCard>

              <SettingsSectionCard
                v-if="config.service_profile === 'official'"
                title="官方中继与故障切换"
                icon="zap"
                note="端到端 TLS 密文透传、不解密不落盘，实时优选最低延迟线路。"
              >
                <template #action>
                  <button type="button" class="desktop-secondary ws-head-btn" :disabled="relayBusy" @click="loadRelayStatus(true)">
                    {{ relayBusy ? '测速中…' : '↻ 重新测速' }}
                  </button>
                </template>

                <SettingsRow
                  item-id="officialRelayPool"
                  title="官方中继池"
                  :description="officialPoolSummary.connected
                    ? `已连接 · ${officialPoolSummary.onlineCount} 个可用 · ${officialPoolSummary.latencyMs} ms`
                    : officialPoolSummary.online
                      ? `待命 · ${officialPoolSummary.onlineCount} 个可用${officialPoolSummary.latencyMs !== null ? ` · ${officialPoolSummary.latencyMs} ms` : ''}`
                      : (officialPoolSummary.nodeCount === 0 ? '暂未发现节点' : '暂不可用')"
                  :flashing="flashingId === 'officialRelayPool'"
                >
                  <button type="button" class="relay-expand-btn" @click="relayPoolExpanded = !relayPoolExpanded">
                    {{ officialPoolSummary.nodeCount }} 个节点 {{ relayPoolExpanded ? '⌃' : '⌄' }}
                  </button>
                  <SettingsToggle
                    :model-value="officialPoolSummary.enabled"
                    :disabled="relayBusy"
                    aria-label="启用官方中继池"
                    @change="(val: boolean) => commitRelayConfig({ officialPoolEnabled: val })"
                  />
                </SettingsRow>

                <SettingsRow v-if="relayPoolExpanded" title="官方可用线路" sub>
                  <template #action></template>
                  <template #body>
                    <div v-if="relayState.officialNodes.length" class="ws-relay-nodes">
                      <div v-for="node in relayState.officialNodes" :key="node.id" class="ws-relay-node" :class="{ selected: node.selected }">
                        <strong>{{ node.name }}</strong>
                        <span class="relay-node-metric" :class="{ selected: node.selected, online: node.online }">
                          <template v-if="node.selected">● 已连接 · {{ node.milliseconds }} ms</template>
                          <template v-else-if="node.online">待命 · {{ node.milliseconds }} ms</template>
                          <template v-else>暂不可用</template>
                        </span>
                      </div>
                    </div>
                    <p v-else class="ws-muted-line">暂未发现可用官方中继，请点击右上角「重新测速」刷新。</p>
                  </template>
                </SettingsRow>
              </SettingsSectionCard>
            </div>

            <!-- 性能 -->
            <div v-else-if="page === 'performance'" key="performance" class="ws-page-stack">
              <SettingsSectionCard title="运行状况" icon="activity" note="统计当前桌面端进程的工作集，不包含远程服务器。">
                <template #action>
                  <button type="button" class="desktop-secondary ws-head-btn" :disabled="busy" @click="inspect('metrics')">立即刷新</button>
                </template>
                <div class="ws-card-pad" data-setting-id="memoryOverview" :class="{ flashing: flashingId === 'memoryOverview' }">
                  <div class="metric-card-head">
                    <div>
                      <span class="metric-caption">云舵当前内存占用</span>
                      <p class="settings-memory-total">{{ metricsData ? formatMb(metricsData.total) : '正在读取…' }}</p>
                    </div>
                    <div class="metric-cpu-pill">
                      <span v-if="metricsData?.sampled">CPU {{ formatCpu(metricsData.cpu) }} · {{ metricsData.processes.length }} 个进程</span>
                      <span v-else>{{ metricsData ? `采样基线建立中 · ${metricsData.processes.length} 个进程` : '读取中…' }}</span>
                    </div>
                  </div>
                  <svg class="segmented-bar" viewBox="0 0 1000 12" preserveAspectRatio="none" role="img" aria-label="各进程分组内存占比">
                    <rect
                      v-for="seg in runtimeSegments"
                      :key="seg.name"
                      :x="seg.x"
                      y="0"
                      :width="Math.max(seg.width, 0)"
                      height="12"
                      :class="`bar-tone-${seg.tone}`"
                    >
                      <title>{{ seg.name }}：{{ formatMb(seg.mb) }}（{{ seg.percent.toFixed(1) }}%）</title>
                    </rect>
                  </svg>
                  <div class="metric-legend">
                    <div v-for="seg in runtimeSegments" :key="seg.name" class="metric-legend-row">
                      <div class="metric-legend-left">
                        <i :class="`bar-tone-${seg.tone}`"></i>
                        <strong>{{ seg.name }}</strong>
                        <span class="metric-desc">{{ seg.description || groupDescriptions[seg.name] || '桌面端运行进程' }}</span>
                      </div>
                      <div class="metric-legend-right">
                        <span class="metric-pct">{{ seg.percent.toFixed(0) }}%</span>
                        <strong>{{ formatMb(seg.mb) }}</strong>
                      </div>
                    </div>
                  </div>
                  <p v-if="metricsStatus" class="metric-footnote">{{ metricsStatus }}</p>
                </div>
              </SettingsSectionCard>

              <SettingsSectionCard title="各个进程" icon="list">
                <template #action>
                  <button type="button" class="desktop-secondary ws-head-btn" @click="emit('action', 'memory')">释放工作区内存</button>
                </template>
                <div class="ws-card-pad">
                  <div v-if="metricsData?.processes?.length" class="runtime-process-list ws-proc-list">
                    <div v-for="proc in metricsData.processes" :key="proc.pid" class="runtime-process-item ws-inset-item">
                      <div class="runtime-process-main">
                        <div class="runtime-process-id">
                          <strong>{{ proc.name }}</strong>
                          <span v-if="proc.role" class="process-role-tag">{{ proc.role }}</span>
                          <small>PID {{ proc.pid || '—' }}</small>
                        </div>
                        <div class="runtime-process-nums">
                          <span class="process-cpu">CPU {{ formatCpu(proc.cpu) }}</span>
                          <strong>{{ formatMb(proc.workingSetSize) }}</strong>
                        </div>
                      </div>
                      <div class="process-mini-track">
                        <span :style="{ width: Math.min(100, (proc.workingSetSize / maxProcessMb) * 100).toFixed(1) + '%' }"></span>
                      </div>
                    </div>
                  </div>
                  <p v-else class="ws-muted-line">暂无进程明细</p>
                </div>
              </SettingsSectionCard>

              <SettingsSectionCard title="内存回收策略" icon="cpu">
                <SettingsRow
                  item-id="backgroundMemoryPolicy"
                  title="后台内存回收策略"
                  description="收起窗口后释放业务页资源，保留系统通知、托盘与常驻插件，重新打开自动恢复。"
                  :flashing="flashingId === 'backgroundMemoryPolicy'"
                >
                  <SettingsSegmented v-model="backgroundMemoryPolicy" :options="memoryPolicyOptions" aria-label="后台内存回收策略" />
                </SettingsRow>
                <SettingsRow
                  v-if="backgroundMemoryPolicy === 'idle'"
                  item-id="unloadAfterMinutes"
                  title="闲置时长（分钟）"
                  description="范围 5–120 分钟。"
                  sub
                  :flashing="flashingId === 'unloadAfterMinutes'"
                >
                  <input v-model.number="preferences.unloadAfterMinutes" type="number" min="5" max="120" aria-label="闲置时长">
                </SettingsRow>
              </SettingsSectionCard>
            </div>

            <!-- 存储 -->
            <div v-else-if="page === 'storage'" key="storage" class="ws-page-stack">
              <SettingsSectionCard title="本机存储占用" icon="hard-drive" note="服务器上的安装包、备份与业务日志不计入此处。运行日志默认保留最近 7 天，单日上限 5 MB。">
                <template #action>
                  <button type="button" class="desktop-primary ws-head-btn" :disabled="busy" @click="migrateAllToDDrive()">一键迁移到 D 盘</button>
                  <button type="button" class="desktop-secondary ws-head-btn" :disabled="busy" @click="inspect('storage')">刷新</button>
                </template>
                <div class="ws-card-pad" data-setting-id="storageOverview" :class="{ flashing: flashingId === 'storageOverview' }">
                  <div class="metric-card-head">
                    <div>
                      <span class="metric-caption">云舵本机总占用</span>
                      <p class="settings-memory-total">{{ storageData ? formatBytes(storageData.total) : '正在统计…' }}</p>
                    </div>
                    <span class="metric-cpu-pill">仅统计本机文件</span>
                  </div>
                  <svg class="segmented-bar storage-bar" viewBox="0 0 1000 16" preserveAspectRatio="none" role="img" aria-label="本机存储分类占用">
                    <rect
                      v-for="seg in storageSegments"
                      :key="seg.id"
                      :x="seg.x"
                      y="0"
                      :width="Math.max(seg.width, 0)"
                      height="16"
                      :class="`storage-tone-${seg.id}`"
                    >
                      <title>{{ seg.name }}：{{ formatBytes(seg.bytes) }}（{{ seg.percent.toFixed(1) }}%）</title>
                    </rect>
                  </svg>
                  <div class="storage-legend-grid">
                    <div v-for="seg in storageSegments" :key="seg.id" class="storage-legend-item">
                      <i :class="`storage-tone-${seg.id}`"></i>
                      <span class="storage-legend-name">{{ seg.name }}</span>
                      <strong>{{ formatBytes(seg.bytes) }}</strong>
                    </div>
                  </div>
                  <p v-if="storageStatus" class="metric-footnote">{{ storageStatus }}</p>
                </div>
              </SettingsSectionCard>

              <SettingsSectionCard title="文件夹用量与迁移" icon="folder">
                <template v-if="storageData?.folders?.length">
                  <SettingsRow
                    v-for="folder in storageData.folders"
                    :key="folder.name"
                    item-id="storageFolders"
                    :title="{ data: '应用数据', logs: '本地运行日志', updates: '更新安装包' }[folder.name]"
                    :description="folder.path"
                    :flashing="flashingId === 'storageFolders'"
                  >
                    <span class="storage-folder-size">{{ formatBytes(folder.bytes) }}</span>
                    <button type="button" class="desktop-secondary ws-head-btn" :disabled="busy" @click="pickAndMigrate(folder.name, folder.path)">迁移</button>
                    <button type="button" class="desktop-secondary ws-head-btn" @click="inspect('open-' + folder.name)">浏览</button>
                  </SettingsRow>
                </template>
                <div v-else class="ws-card-pad">
                  <p class="ws-muted-line">正在读取文件夹用量…</p>
                </div>
              </SettingsSectionCard>

              <SettingsSectionCard title="自动清理与维护" icon="trash" note="本地日志仅记录运行事件，不记录账号、Cookie 或消息正文。">
                <SettingsRow
                  item-id="migrateLogs"
                  title="迁移日志时自动转移旧文件"
                  description="更改日志目录时，同时转移原目录中的云舵日志文件。"
                  :flashing="flashingId === 'migrateLogs'"
                >
                  <SettingsToggle v-model="migrateLogsChecked" aria-label="迁移日志时自动转移旧文件" />
                </SettingsRow>
                <SettingsRow
                  item-id="autoCleanUpdates"
                  title="更新安装包自动清理"
                  description="启动客户端及安装新版后，自动清理过期的旧安装包和下载残留。"
                  :flashing="flashingId === 'autoCleanUpdates'"
                >
                  <SettingsToggle v-model="preferences.autoCleanUpdates" aria-label="更新安装包自动清理" />
                </SettingsRow>
                <SettingsRow
                  item-id="resetCache"
                  title="维护操作"
                  description="手动清理旧更新包，或在页面异常时重建网页缓存。"
                  :flashing="flashingId === 'resetCache'"
                >
                  <button type="button" class="desktop-secondary ws-head-btn" :disabled="busy" @click="cleanOldUpdatesNow()">清理旧更新包</button>
                  <button type="button" class="desktop-secondary ws-head-btn" @click="emit('action', 'reset')">重建页面缓存</button>
                </SettingsRow>
              </SettingsSectionCard>
            </div>

            <!-- 更新 -->
            <div v-else-if="page === 'updates'" key="updates" class="ws-page-stack">
              <SettingsSectionCard
                title="软件更新"
                icon="refresh"
                :note="`当前版本 v${version || updateInfo?.current || '0.2.38'} · ${preferences.updateChannel === 'beta' ? '抢先版' : '稳定版'}更新通道`"
              >
                <SettingsRow
                  item-id="updateChannel"
                  title="更新通道"
                  :description="`${preferences.updateChannel === 'beta' ? '提前体验新功能，可能包含尚未充分验证的改动。' : '接收经过验证的正式版本，适合日常使用。'}切回稳定版不会自动降级。`"
                  :flashing="flashingId === 'updateChannel'"
                >
                  <SettingsSegmented
                    v-model="preferences.updateChannel"
                    :options="updateChannelOptions"
                    :disabled="busy || pending"
                    aria-label="更新通道"
                    @change="emit('save')"
                  />
                </SettingsRow>
                <SettingsRow
                  item-id="autoCheckUpdates"
                  title="自动检查更新"
                  description="启动后及每 15 分钟自动检测更新通道，Windows 与 macOS 均支持自动覆盖升级并重启。"
                  :flashing="flashingId === 'autoCheckUpdates'"
                >
                  <SettingsToggle v-model="preferences.autoCheckUpdates" aria-label="自动检查更新" />
                </SettingsRow>
                <SettingsRow
                  item-id="autoDownloadUpdates"
                  title="自动下载更新"
                  description="检测到新版本后在后台静默下载，下载完成后提示重启并自动更新。"
                  :flashing="flashingId === 'autoDownloadUpdates'"
                >
                  <SettingsToggle v-model="preferences.autoDownloadUpdates" aria-label="自动下载更新" />
                </SettingsRow>
                <SettingsRow title="检查与更新日志" description="手动检查当前通道是否有新版本，或查看历史更新内容。">
                  <button type="button" class="desktop-secondary ws-head-btn" :disabled="busy || pending" @click="inspect('update-status')">
                    {{ busy ? '正在检查…' : '检查更新' }}
                  </button>
                  <button type="button" class="desktop-secondary ws-head-btn" @click="emit('show-update-notes', { mode: 'history' })">
                    更新内容
                  </button>
                </SettingsRow>
              </SettingsSectionCard>

              <SettingsSectionCard v-if="updateInfo?.hasUpdate" title="发现可升级版本" icon="download">
                <div class="ws-card-pad">
                  <div class="metric-card-head" style="margin-bottom:8px">
                    <div>
                      <span class="metric-caption">新版本已就绪</span>
                      <p class="settings-memory-total" style="font-size:20px">v{{ updateInfo.version }}</p>
                    </div>
                    <span v-if="updateInfo.size" class="metric-cpu-pill">{{ formatBytes(updateInfo.size) }}</span>
                  </div>
                  <p v-if="updateInfo.notes" class="ws-muted-line" style="white-space:pre-wrap;margin-bottom:12px">{{ updateInfo.notes }}</p>
                  <div class="settings-button-row">
                    <button type="button" class="desktop-primary ws-apply-btn" :disabled="busy || pending" @click="startStandaloneUpdate()">
                      {{ busy ? '正在打开更新窗口…' : updateInfo.ready ? (updateInfo.installMode === 'manual' ? '前往安装新版' : '立即重启更新') : '立即更新' }}
                    </button>
                    <button
                      type="button"
                      class="desktop-secondary ws-head-btn"
                      @click="emit('show-update-notes', { mode: 'available', version: updateInfo.version, publishedAt: updateInfo.publishedAt, notes: updateInfo.notes, releaseUrl: updateInfo.releaseUrl, releases: updateInfo.releases, size: updateInfo.size, ready: updateInfo.ready, installMode: updateInfo.installMode })"
                    >
                      查看更新详情
                    </button>
                  </div>
                </div>
              </SettingsSectionCard>
            </div>

            <!-- 关于 -->
            <div v-else-if="page === 'about'" key="about" class="ws-page-stack">
              <SettingsSectionCard>
                <div class="ws-card-pad ws-about-banner" data-setting-id="aboutProduct" :class="{ flashing: flashingId === 'aboutProduct' }">
                  <div class="ws-about-hero-left">
                    <span class="about-emblem ws-about-emblem"><Icon name="compass" :size="30" /></span>
                    <div class="ws-about-title-group">
                      <div class="ws-about-name-row">
                        <strong>云舵</strong>
                        <span class="ws-about-ver-pill">v{{ version || updateInfo?.current || '0.2.38' }}</span>
                        <span class="ws-status-pill" :class="{ online: connected }">
                          <i></i>{{ connected ? '已连接' : '等待连接' }}
                        </span>
                      </div>
                      <small>统一运维、数据库、SSH 终端与自动化发布工作台</small>
                    </div>
                  </div>
                  <div class="ws-about-actions">
                    <button type="button" class="desktop-primary ws-apply-btn" @click="openExternalUrl('https://opsdeck.itzkb.cn/')">访问官网 ↗</button>
                    <button type="button" class="desktop-secondary ws-head-btn" @click="openExternalUrl(PROJECT_GITHUB_URL)">GitHub 点 Star ↗</button>
                    <button type="button" class="desktop-secondary ws-head-btn" @click="emit('show-update-notes', { mode: 'history' })">更新日志</button>
                  </div>
                </div>
              </SettingsSectionCard>

              <SettingsSectionCard title="产品与链接" icon="globe">
                <SettingsRow title="官方网站" description="获取最新版本、使用文档与官方云端服务。">
                  <a class="ws-about-link" href="https://opsdeck.itzkb.cn/" target="_blank" rel="noopener noreferrer" @click.prevent="openExternalUrl('https://opsdeck.itzkb.cn/')">opsdeck.itzkb.cn ↗</a>
                </SettingsRow>
                <SettingsRow title="开源仓库" description="查看完整源码、提交 Issue 或参与贡献。">
                  <a class="ws-about-link" href="https://github.com/alove77580/opsdeck" target="_blank" rel="noopener noreferrer" @click.prevent="openExternalUrl(PROJECT_GITHUB_URL)">github.com/alove77580/opsdeck ↗</a>
                </SettingsRow>
                <SettingsRow title="个人网站" description="作者主页与技术分享。">
                  <a class="ws-about-link" href="https://github.com/alove77580/opsdeck" target="_blank" rel="noopener noreferrer" @click.prevent="openExternalUrl('https://github.com/alove77580/opsdeck')">opsdeck.dev ↗</a>
                </SettingsRow>
                <SettingsRow title="作者" description="云舵桌面端与服务端维护者。">
                  <span class="ws-about-value">Lethe</span>
                </SettingsRow>
              </SettingsSectionCard>

              <SettingsSectionCard title="运行环境" icon="cpu">
                <SettingsRow title="客户端版本" :description="`当前更新通道：${preferences.updateChannel === 'beta' ? '抢先版' : '稳定版'}`">
                  <span class="ws-about-value mono">v{{ version || updateInfo?.current || '0.2.38' }}</span>
                </SettingsRow>
                <SettingsRow title="桌面架构" description="原生高性能桌面壳与本机直连加速引擎。">
                  <span class="ws-about-value">Rust · Tauri 2</span>
                </SettingsRow>
                <SettingsRow title="服务模式" description="可在顶部栏插件旁或「连接」页随时切换。">
                  <span class="ws-about-value">{{ config.service_profile === 'official' ? '官方云端 + 本机加速' : '私有 / 自托管部署' }}</span>
                </SettingsRow>
              </SettingsSectionCard>

              <p class="ws-about-note">如果云舵帮到了你，欢迎前往 GitHub 点一颗 Star 支持持续完善。</p>
            </div>
          </Transition>
        </main>

        <!-- 轻量悬浮胶囊提示（自适应宽度、无双层框、普通反馈自动消失） -->
        <Transition name="ws-toast">
          <div v-if="warning || failure || feedback" class="ws-status-toast" :class="{ error: !!failure, warn: !failure && !!warning }">
            <span class="ws-toast-dot" aria-hidden="true"></span>
            <p v-if="failure" role="alert">{{ failure }}</p>
            <p v-else-if="warning" role="status">{{ warning }}</p>
            <p v-else role="status">{{ feedback }}</p>
            <button v-if="failure || feedback" type="button" class="ws-toast-close" aria-label="关闭提示" @click="dismissFeedback()">
              <Icon name="close" :size="12" />
            </button>
          </div>
        </Transition>
      </div>
    </section>
  </div>
</template>

<style scoped>
/* ========== 一体化双栏设置外壳（参考 WinShun SettingsWindow） ========== */
.ws-overlay {
  padding: 24px;
}
.ws-settings-shell {
  --ws-shell-bg: var(--desktop-popover, rgba(248, 250, 254, 0.92));
  --ws-sidebar-bg: rgba(15, 23, 42, 0.03);
  --ws-border: rgba(15, 23, 42, 0.09);
  --ws-nav-hover: rgba(15, 23, 42, 0.048);
  --ws-nav-active: rgba(15, 23, 42, 0.075);
  --ws-input-bg: rgba(255, 255, 255, 0.72);
  --ws-input-border: rgba(15, 23, 42, 0.12);
  --ws-kbd-bg: rgba(15, 23, 42, 0.055);
  --ws-toast-bg: rgba(255, 255, 255, 0.92);

  display: grid;
  grid-template-columns: 192px minmax(0, 1fr);
  width: min(940px, calc(100vw - 32px));
  height: min(650px, calc(100dvh - var(--desktop-height, 44px) - 44px));
  min-height: 460px;
  border-radius: 16px;
  border: 1px solid var(--ws-border);
  background: var(--ws-shell-bg);
  box-shadow: var(--shadow-modal);
  backdrop-filter: var(--glass-blur);
  -webkit-backdrop-filter: var(--glass-blur);
  overflow: hidden;
  color: var(--glass-ink);
}
:global(:root[data-rust-theme=dark] .ws-settings-shell) {
  --ws-shell-bg: linear-gradient(160deg, rgba(26, 27, 32, 0.96) 0%, rgba(19, 20, 24, 0.96) 100%);
  --ws-sidebar-bg: rgba(0, 0, 0, 0.22);
  --ws-border: rgba(255, 255, 255, 0.085);
  --ws-nav-hover: rgba(255, 255, 255, 0.06);
  --ws-nav-active: rgba(255, 255, 255, 0.1);
  --ws-input-bg: rgba(255, 255, 255, 0.07);
  --ws-input-border: rgba(255, 255, 255, 0.13);
  --ws-kbd-bg: rgba(255, 255, 255, 0.09);
  --ws-toast-bg: rgba(32, 34, 41, 0.96);
}
:global(:root[data-rust-glass=reduced] .ws-settings-shell) {
  backdrop-filter: none;
  -webkit-backdrop-filter: none;
  background: var(--glass-solid);
}

/* ========== 左侧导航栏 ========== */
.ws-sidebar {
  display: flex;
  flex-direction: column;
  padding: 14px 12px 12px;
  background: var(--ws-sidebar-bg);
  border-right: 1px solid var(--ws-border);
  min-height: 0;
  gap: 12px;
}
.ws-sidebar-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 2px 4px 0;
}
.ws-brand {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-size: 13.5px;
  font-weight: 650;
  color: var(--glass-ink);
  letter-spacing: -0.01em;
}
.ws-brand-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  border-radius: 7px;
  background: var(--glass-accent-soft);
  color: var(--glass-accent);
}
.ws-history-nav {
  display: inline-flex;
  align-items: center;
  gap: 2px;
}
.ws-icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  padding: 0;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: var(--glass-muted);
  cursor: pointer;
  transition: background-color 120ms ease, color 120ms ease, opacity 120ms ease;
}
.ws-icon-btn:hover:not(:disabled) {
  background: var(--ws-nav-hover);
  color: var(--glass-ink);
}
.ws-icon-btn:disabled {
  opacity: 0.32;
  cursor: default;
}

/* 搜索框 */
.ws-search-box {
  position: relative;
  display: flex;
  align-items: center;
  height: 34px;
  padding: 0 8px 0 10px;
  border-radius: 9px;
  border: 1px solid var(--ws-input-border);
  background: var(--ws-input-bg);
  transition: border-color 140ms ease, box-shadow 140ms ease;
}
.ws-search-box.focused {
  border-color: var(--glass-accent);
  box-shadow: 0 0 0 2px var(--glass-accent-ring);
}
.ws-search-icon {
  color: var(--glass-muted);
  flex-shrink: 0;
  margin-right: 7px;
}
.ws-search-input {
  flex: 1;
  min-width: 0;
  min-height: 0;
  height: 100%;
  border: 0;
  border-radius: 0;
  background: transparent;
  box-shadow: none;
  color: var(--glass-ink);
  font-size: 12.5px;
  outline: none;
  padding: 0;
}
.ws-search-input:hover:not(:disabled):not(:focus),
.ws-search-input:focus {
  border: 0;
  background: transparent;
  box-shadow: none;
}
.ws-search-input::placeholder {
  color: var(--glass-muted);
  opacity: 0.85;
}
.ws-search-clear {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--glass-muted);
  cursor: pointer;
  flex-shrink: 0;
}
.ws-search-clear:hover {
  background: var(--ws-nav-hover);
  color: var(--glass-ink);
}
.ws-search-kbd {
  flex-shrink: 0;
  font-family: inherit;
  font-size: 10.5px;
  line-height: 1;
  padding: 3px 6px;
  border-radius: 5px;
  background: var(--ws-kbd-bg);
  border: 1px solid var(--ws-border);
  color: var(--glass-muted);
  user-select: none;
}

/* 分类列表 */
.ws-nav-list {
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 2px;
  overflow-y: auto;
  min-height: 0;
  scrollbar-width: thin;
}
.ws-nav-item {
  position: relative;
  display: flex;
  align-items: center;
  gap: 10px;
  height: 36px;
  padding: 0 11px;
  border: 0;
  border-radius: 9px;
  background: transparent;
  color: var(--text-2, var(--glass-muted));
  font-size: 13px;
  font-weight: 500;
  text-align: left;
  cursor: pointer;
  transition: background-color 120ms ease, color 120ms ease, opacity 140ms ease;
}
.ws-nav-item:hover {
  background: var(--ws-nav-hover);
  color: var(--glass-ink);
}
.ws-nav-item.active {
  background: var(--ws-nav-active);
  color: var(--glass-ink);
  font-weight: 600;
}
.ws-nav-item.active::before {
  content: "";
  position: absolute;
  left: 0;
  top: 9px;
  bottom: 9px;
  width: 3px;
  border-radius: 99px;
  background: var(--glass-accent);
}
.ws-nav-item.active .ws-nav-icon {
  color: var(--glass-accent);
}
.ws-nav-item.dimmed {
  opacity: 0.42;
}
.ws-nav-icon {
  flex-shrink: 0;
  color: var(--glass-muted);
  transition: color 120ms ease;
}
.ws-nav-label {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ws-nav-count {
  font-size: 11.5px;
  font-variant-numeric: tabular-nums;
  color: var(--glass-muted);
  padding: 1px 6px;
  border-radius: 99px;
  background: var(--ws-kbd-bg);
}

.ws-sidebar-foot {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 8px 8px 0;
  border-top: 1px solid var(--ws-border);
  font-size: 11px;
  color: var(--glass-muted);
}
.ws-foot-ver {
  font-weight: 550;
  font-variant-numeric: tabular-nums;
}

/* ========== 右侧内容区 ========== */
.ws-main {
  position: relative;
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
}
.ws-page-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 18px 24px 12px;
  flex-shrink: 0;
  border-bottom: 1px solid transparent;
  transition: border-color 120ms ease;
}
.ws-page-header.scrolled {
  border-bottom-color: var(--ws-border);
}
.ws-page-title-row {
  display: flex;
  align-items: baseline;
  gap: 10px;
  min-width: 0;
}
.ws-page-title-row h2 {
  margin: 0;
  font-size: 22px;
  font-weight: 650;
  letter-spacing: -0.025em;
  color: var(--glass-ink);
}
.ws-result-count {
  font-size: 13px;
  color: var(--glass-muted);
  font-variant-numeric: tabular-nums;
}
.ws-close-btn {
  width: 30px;
  height: 30px;
}

.ws-scroll-pane {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overflow-x: hidden;
  padding: 8px 24px 28px;
  scrollbar-width: thin;
  overscroll-behavior: contain;
}
.ws-page-stack {
  display: flex;
  flex-direction: column;
  gap: 20px;
}

/* 分页平顺切换过渡 */
.ws-page-enter-active,
.ws-page-leave-active {
  transition: opacity 140ms cubic-bezier(0.22, 1, 0.36, 1), transform 140ms cubic-bezier(0.22, 1, 0.36, 1);
}
.ws-page-enter-from {
  opacity: 0;
  transform: translateY(5px);
}
.ws-page-leave-to {
  opacity: 0;
  transform: translateY(-3px);
}
:global(:root[data-rust-glass=reduced] .ws-page-enter-active),
:global(:root[data-rust-glass=reduced] .ws-page-leave-active) {
  transition: none;
}

/* 搜索结果视图 */
.ws-search-results {
  display: flex;
  flex-direction: column;
  gap: 22px;
}
.ws-search-group {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.ws-search-group-lead {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 0 2px;
}
.ws-search-group-title {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-size: 16px;
  font-weight: 650;
  color: var(--glass-ink);
}
.ws-search-jump {
  border: 0;
  background: transparent;
  color: var(--glass-accent);
  font-size: 12px;
  cursor: pointer;
  padding: 3px 6px;
  border-radius: 6px;
}
.ws-search-jump:hover {
  text-decoration: underline;
}
.ws-search-go-btn {
  border: 1px solid var(--ws-input-border);
  background: var(--ws-input-bg);
  color: var(--glass-ink);
  font-size: 12px;
  padding: 4px 10px;
  border-radius: 7px;
  cursor: pointer;
  white-space: nowrap;
  transition: background-color 120ms ease, border-color 120ms ease;
}
.ws-search-go-btn:hover {
  background: var(--ws-nav-hover);
  border-color: var(--glass-accent);
}
.ws-search-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  text-align: center;
  gap: 8px;
  padding: 64px 20px;
  color: var(--glass-muted);
}
.ws-search-empty strong {
  font-size: 14px;
  color: var(--glass-ink);
  margin-top: 4px;
}
.ws-search-empty p {
  margin: 0 0 8px;
  font-size: 12px;
}

/* 卡片内部辅助样式 */
.ws-card-pad {
  padding: 16px 18px;
  position: relative;
}
.ws-card-pad.flashing::after {
  content: "";
  position: absolute;
  inset: 3px;
  border-radius: 9px;
  background: var(--glass-accent);
  opacity: 0;
  pointer-events: none;
  animation: wsCardFlash 1.4s ease-out forwards;
}
@keyframes wsCardFlash {
  0% { opacity: 0; }
  14% { opacity: 0.14; }
  40% { opacity: 0.03; }
  58% { opacity: 0.14; }
  100% { opacity: 0; }
}
.ws-head-btn {
  height: 29px;
  padding: 0 11px;
  font-size: 12px;
  border-radius: 8px;
  width: auto;
  white-space: nowrap;
}
.ws-apply-btn {
  height: 32px;
  padding: 0 15px;
  font-size: 12.5px;
  border-radius: 8px;
  width: auto;
  white-space: nowrap;
}
.ws-time-range {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  font-size: 12px;
  color: var(--glass-muted);
}
.ws-time-range label {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.ws-time-range input[type=time] {
  width: 98px;
  height: 30px;
  padding: 0 8px;
  border-radius: 8px;
  border: 1px solid var(--ws-input-border);
  background: var(--ws-input-bg);
  color: var(--glass-ink);
  font-size: 12px;
}
.ws-time-sep {
  opacity: 0.7;
}
.ws-status-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px 10px;
  border-radius: 99px;
  font-size: 11.5px;
  font-weight: 550;
  color: var(--glass-muted);
  background: var(--ws-kbd-bg);
}
.ws-status-pill i {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: #94a3b8;
}
.ws-status-pill.online {
  color: var(--ok, #16a34a);
  background: var(--ok-bg, rgba(22, 163, 74, 0.12));
}
.ws-status-pill.online i {
  background: var(--ok, #16a34a);
}
.ws-diag-grid {
  margin-top: 0;
}
.ws-relay-nodes {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.ws-relay-node {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 8px 12px;
  border-radius: 8px;
  border: 1px solid var(--ws-border);
  background: transparent;
}
.ws-relay-node strong {
  font-size: 12.5px;
  font-weight: 550;
  color: var(--glass-ink);
}
.ws-relay-node.selected {
  border-color: rgba(22, 163, 74, 0.4);
  background: rgba(22, 163, 74, 0.08);
}
.relay-expand-btn {
  border: 1px solid var(--ws-input-border);
  background: var(--ws-input-bg);
  color: var(--glass-ink);
  border-radius: 7px;
  padding: 4px 9px;
  font-size: 12px;
  cursor: pointer;
}
.relay-expand-btn:hover {
  background: var(--ws-nav-hover);
}
.relay-node-metric {
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  color: var(--glass-muted);
}
.relay-node-metric.online {
  color: var(--warn, #d97706);
}
.relay-node-metric.selected {
  color: var(--ok, #16a34a);
  font-weight: 600;
}
.ws-proc-list {
  margin-bottom: 0;
}
.ws-inset-item {
  background: transparent;
  border-color: var(--ws-border);
}
.ws-muted-line {
  margin: 0;
  font-size: 12px;
  color: var(--glass-muted);
  line-height: 1.55;
}
.ws-about-banner {
  display: flex;
  flex-direction: column;
  gap: 16px;
}
.ws-about-hero-left {
  display: flex;
  align-items: center;
  gap: 14px;
}
.ws-about-emblem {
  flex-shrink: 0;
}
.ws-about-title-group {
  min-width: 0;
}
.ws-about-name-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.ws-about-name-row strong {
  font-size: 20px;
  font-weight: 700;
  color: var(--glass-ink);
  letter-spacing: -0.02em;
}
.ws-about-ver-pill {
  padding: 2px 8px;
  border-radius: 99px;
  font-size: 11.5px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  background: var(--glass-accent-soft);
  color: var(--glass-accent);
}
.ws-about-title-group small {
  display: block;
  margin-top: 4px;
  font-size: 12.5px;
  color: var(--glass-muted);
}
.ws-about-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.ws-about-link {
  font-size: 12.5px;
  font-weight: 500;
  color: var(--glass-accent);
  text-decoration: none;
  white-space: nowrap;
}
.ws-about-link:hover {
  text-decoration: underline;
}
.ws-about-value {
  font-size: 12.5px;
  color: var(--glass-ink);
  font-weight: 500;
  white-space: nowrap;
}
.ws-about-value.mono {
  font-variant-numeric: tabular-nums;
}
.ws-about-note {
  margin: -4px 0 0;
  text-align: center;
  font-size: 11.5px;
  color: var(--glass-muted);
}

/* 轻量悬浮胶囊提示（自适应宽度、无双层套娃边框） */
.ws-status-toast {
  position: absolute;
  left: 50%;
  bottom: 16px;
  transform: translateX(-50%);
  z-index: 20;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  max-width: calc(100% - 48px);
  width: fit-content;
  padding: 8px 10px 8px 14px;
  border-radius: 99px;
  border: 1px solid var(--ws-border);
  background: var(--ws-toast-bg);
  box-shadow: 0 10px 28px rgba(0, 0, 0, 0.24);
  backdrop-filter: blur(14px);
  color: var(--glass-ink);
}
.ws-toast-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--glass-accent);
  flex-shrink: 0;
}
.ws-status-toast.error .ws-toast-dot {
  background: var(--err, #ef4444);
}
.ws-status-toast.warn .ws-toast-dot {
  background: var(--warn, #f59e0b);
}
.ws-status-toast p {
  margin: 0;
  padding: 0;
  border: 0;
  background: transparent;
  font-size: 12px;
  line-height: 1.4;
  color: var(--glass-ink);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.ws-status-toast.error p {
  color: var(--err, #f87171);
}
.ws-toast-close {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  border: 0;
  border-radius: 50%;
  background: transparent;
  color: var(--glass-muted);
  cursor: pointer;
  flex-shrink: 0;
}
.ws-toast-close:hover {
  background: var(--ws-nav-hover);
  color: var(--glass-ink);
}
.ws-toast-enter-active,
.ws-toast-leave-active {
  transition: opacity 150ms ease, transform 150ms ease;
}
.ws-toast-enter-from,
.ws-toast-leave-to {
  opacity: 0;
  transform: translate(-50%, 6px);
}

.ws-ext-pack-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 16px;
  border-top: 1px solid var(--ws-border);
}
.ws-ext-pack-meta {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.ws-ext-pack-meta strong {
  font-size: 13px;
  font-weight: 500;
  color: var(--glass-ink);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.ws-ext-pack-meta small {
  font-size: 11px;
  color: var(--glass-muted);
}
.ws-ext-pack-badge {
  font-size: 11px;
  line-height: 18px;
  padding: 0 7px;
  border-radius: 999px;
  border: 1px solid var(--ws-border);
  background: var(--ws-nav-hover);
  color: var(--glass-muted);
  flex-shrink: 0;
}
.ws-ext-empty,
.ws-ext-restart-note {
  margin: 0;
  padding: 10px 16px;
  border-top: 1px solid var(--ws-border);
  font-size: 12px;
  line-height: 1.5;
  color: var(--glass-muted);
}
.ws-ext-restart-note {
  color: var(--warn, #b45309);
  background: rgb(245 158 11 / 0.08);
}

@media (max-width: 720px) {
  .ws-settings-shell {
    grid-template-columns: 1fr;
    height: min(90dvh, 720px);
  }
  .ws-sidebar {
    border-right: 0;
    border-bottom: 1px solid var(--ws-border);
    max-height: 210px;
  }
  .ws-nav-list {
    flex-direction: row;
    flex-wrap: nowrap;
    overflow-x: auto;
  }
  .ws-sidebar-foot {
    display: none;
  }
}
</style>
