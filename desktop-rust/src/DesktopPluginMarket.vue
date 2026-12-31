<script setup lang="ts">
// 作者：Lethe；创建日期：2026-12-18（2026-12-31 升级为双标签市场窗口：插件市场 | 外观市场）。
import { defineAsyncComponent, onMounted, onUnmounted, ref, watch } from 'vue'
import DesktopPlugins from './DesktopPlugins.vue'
import DesktopDialogHost from './DesktopDialogHost.vue'
import DesktopSelectHost from './DesktopSelectHost.vue'
import SeasonalBackdrop from './SeasonalBackdrop.vue'
import WindowControls from './WindowControls.vue'
import StarSupport from './StarSupport.vue'
import Icon from './Icon.vue'
import { desktopRequest } from './desktopClient'
import { setPerformanceMode } from './performanceMode'
import {
  THEMES_CHANGED_EVENT,
  applyThemePackDom,
  fetchThemeSnapshot,
  type ThemeSnapshot,
} from './themePacks'

const DesktopThemes = defineAsyncComponent(() => import('./DesktopThemes.vue'))

const native = ref(false)
const statusReady = ref(false)
const failure = ref('')
const themeMode = ref<'system' | 'light' | 'dark'>('dark')
const isDark = ref(true)
const skinId = ref('default')
const systemMedia = typeof window !== 'undefined' && window.matchMedia
  ? window.matchMedia('(prefers-color-scheme: dark)')
  : null
const urlParams = new URLSearchParams(location.search)
const activeTab = ref<'plugins' | 'themes'>(urlParams.get('tab') === 'themes' ? 'themes' : 'plugins')
const initialPluginId = ref(urlParams.get('plugin') || '')
const rawChannel = urlParams.get('channel')
const initialChannel = ref<'stable' | 'beta' | ''>(rawChannel === 'stable' || rawChannel === 'beta' ? rawChannel : '')
const initialView = ref<'updates' | ''>(urlParams.get('view') === 'updates' ? 'updates' : '')

function resolveDark(mode: string, explicit?: string) {
  if (explicit === 'dark' || explicit === 'light') return explicit === 'dark'
  if (mode === 'system') return systemMedia ? systemMedia.matches : true
  return mode !== 'light'
}
function applyTheme(value?: any) {
  if (!value) return
  if (value.theme === 'system' || value.theme === 'light' || value.theme === 'dark') {
    themeMode.value = value.theme
  }
  const resolvedDark = resolveDark(themeMode.value, value.resolvedTheme)
  isDark.value = resolvedDark
  document.documentElement.dataset.rustTheme = resolvedDark ? 'dark' : 'light'
  if (value.glass === 'full' || value.glass === 'reduced') {
    document.documentElement.dataset.rustGlass = value.glass
    setPerformanceMode(value.glass === 'reduced')
  }
  if (typeof value.skin === 'string' && value.skin) {
    skinId.value = value.skin
    document.documentElement.dataset.rustSkin = value.skin
  }
  if (typeof value.decor === 'string' && value.decor) {
    document.documentElement.dataset.rustDecor = value.decor
  }
}
function theme(event: Event) {
  applyTheme((event as CustomEvent).detail)
}
function handleMarketTabEvent(event: Event) {
  const detail = (event as CustomEvent<string | { tab?: string }>).detail
  const raw = typeof detail === 'string' ? detail : detail?.tab
  if (raw === 'themes' || raw === 'plugins') {
    activeTab.value = raw
  }
}
function handleThemesChanged(event: Event) {
  const detail = (event as CustomEvent<ThemeSnapshot | undefined>).detail
  if (detail) {
    applyThemePackDom(detail)
    return
  }
  void syncActiveThemePacks()
}
function handleDesktopEvent(event: Event) {
  const detail = (event as CustomEvent<{ action?: string }>).detail
  if (detail?.action === 'themes-changed') void syncActiveThemePacks()
}
async function syncActiveThemePacks() {
  const snap = await fetchThemeSnapshot()
  applyThemePackDom(snap)
}
function handleSystemChange() {
  if (themeMode.value !== 'system') return
  isDark.value = resolveDark('system')
  document.documentElement.dataset.rustTheme = isDark.value ? 'dark' : 'light'
}
function marketWindowTitle(tab: 'plugins' | 'themes') {
  return tab === 'themes' ? '云舵 · 外观市场' : '云舵 · 插件市场'
}
async function syncMarketWindowTitle(tab: 'plugins' | 'themes') {
  document.title = marketWindowTitle(tab)
  if (!native.value) return
  try { await desktopRequest('window/market/title', { tab }) } catch { /* 忽略标题同步瞬态异常。 */ }
}
watch(activeTab, tab => { void syncMarketWindowTitle(tab) })
async function windowAction(action: string) {
  if (!native.value) return
  try { await desktopRequest('window/market/' + action, {}) } catch (error) { failure.value = (error as Error).message }
}
onMounted(async () => {
  window.addEventListener('yunduo:theme-sync', theme)
  window.addEventListener('yunduo:market-tab', handleMarketTabEvent)
  window.addEventListener(THEMES_CHANGED_EVENT, handleThemesChanged)
  window.addEventListener('yunduo:desktop', handleDesktopEvent)
  systemMedia?.addEventListener('change', handleSystemChange)
  if (document.documentElement.dataset.rustSkin) {
    skinId.value = document.documentElement.dataset.rustSkin
  }
  isDark.value = document.documentElement.dataset.rustTheme !== 'light'
  document.title = marketWindowTitle(activeTab.value)
  try {
    const status = await desktopRequest('status')
    native.value = status.native
    applyTheme(status.config)
    void syncMarketWindowTitle(activeTab.value)
    await syncActiveThemePacks()
  } catch {
    try { applyTheme(JSON.parse(localStorage.getItem('opsdeck-rust-appearance') || '{}')) } catch { /* 外观记录损坏时使用默认配色。 */ }
  } finally {
    statusReady.value = true
  }
})
onUnmounted(() => {
  window.removeEventListener('yunduo:theme-sync', theme)
  window.removeEventListener('yunduo:market-tab', handleMarketTabEvent)
  window.removeEventListener(THEMES_CHANGED_EVENT, handleThemesChanged)
  window.removeEventListener('yunduo:desktop', handleDesktopEvent)
  systemMedia?.removeEventListener('change', handleSystemChange)
})
</script>

<template>
  <div class="rust-desktop desktop-market-window">
    <div class="liquid-landscape" aria-hidden="true">
      <div class="landscape-orb orb-one"></div>
      <div class="landscape-orb orb-two"></div>
      <div class="landscape-ridge"></div>
    </div>
    <SeasonalBackdrop
      :active="skinId !== 'default'"
      :dark="isDark"
      :holiday-id="skinId === 'default' ? 'christmas' : skinId"
    />
    <header class="desktop-titlebar">
      <div class="desktop-title" @pointerdown="event => { if (event.button === 0) void windowAction('drag') }" @dblclick="windowAction('maximize')">
        <span class="desktop-app-mark"><Icon :name="activeTab === 'themes' ? 'palette' : 'package'" :size="19" /></span>
        <strong>{{ activeTab === 'themes' ? '外观市场' : '插件市场' }}</strong>
        <nav class="market-tab-switch" role="tablist" aria-label="市场分类" @pointerdown.stop @dblclick.stop>
          <button
            type="button"
            role="tab"
            :aria-selected="activeTab === 'plugins'"
            :class="{ active: activeTab === 'plugins' }"
            @click="activeTab = 'plugins'"
          >
            插件市场
          </button>
          <button
            type="button"
            role="tab"
            :aria-selected="activeTab === 'themes'"
            :class="{ active: activeTab === 'themes' }"
            @click="activeTab = 'themes'"
          >
            外观市场
          </button>
        </nav>
      </div>
      <WindowControls @action="windowAction" />
    </header>
    <main class="desktop-market-content" style="position: relative; z-index: 1;">
      <p v-if="failure" role="alert">{{ failure }}</p>
      <template v-if="statusReady">
        <DesktopPlugins
          v-if="activeTab === 'plugins'"
          :native="native"
          :initial-plugin-id="initialPluginId"
          :initial-channel="initialChannel"
          :initial-view="initialView"
        />
        <DesktopThemes
          v-else
          :native="native"
          :initial-channel="initialChannel"
        />
      </template>
    </main>
    <StarSupport /><DesktopDialogHost /><DesktopSelectHost />
  </div>
</template>

<style scoped>
.market-tab-switch {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  margin-left: 12px;
  padding: 2px;
  border-radius: 9px;
  border: 1px solid rgba(15, 23, 42, 0.1);
  background: rgba(15, 23, 42, 0.055);
  -webkit-app-region: no-drag;
}
.market-tab-switch button {
  height: 24px;
  min-height: 24px;
  padding: 0 11px;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: var(--text-2, #475569);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  transition: background-color 140ms ease, color 140ms ease, box-shadow 140ms ease;
}
.market-tab-switch button.active {
  background: #ffffff;
  color: #0f172a;
  font-weight: 600;
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.12);
}
:global(:root[data-rust-theme=dark] .market-tab-switch) {
  border-color: rgba(255, 255, 255, 0.12);
  background: rgba(255, 255, 255, 0.06);
}
:global(:root[data-rust-theme=dark] .market-tab-switch button) {
  color: rgba(241, 245, 249, 0.68);
}
:global(:root[data-rust-theme=dark] .market-tab-switch button.active) {
  background: rgba(255, 255, 255, 0.14);
  color: #f8fafc;
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.3);
}
</style>
