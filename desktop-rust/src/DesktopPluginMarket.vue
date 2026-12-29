<script setup lang="ts">
// 作者：Lethe；创建日期：2026-12-18（2026-12-27 同步宿主多节日主题与背景）。
import { onMounted, onUnmounted, ref } from 'vue'
import DesktopPlugins from './DesktopPlugins.vue'
import DesktopDialogHost from './DesktopDialogHost.vue'
import DesktopSelectHost from './DesktopSelectHost.vue'
import SeasonalBackdrop from './SeasonalBackdrop.vue'
import WindowControls from './WindowControls.vue'
import StarSupport from './StarSupport.vue'
import Icon from './Icon.vue'
import { desktopRequest } from './desktopClient'
import { setPerformanceMode } from './performanceMode'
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
function handleSystemChange() {
  if (themeMode.value !== 'system') return
  isDark.value = resolveDark('system')
  document.documentElement.dataset.rustTheme = isDark.value ? 'dark' : 'light'
}
async function windowAction(action: string) {
  if (!native.value) return
  try { await desktopRequest('window/market/' + action, {}) } catch (error) { failure.value = (error as Error).message }
}
onMounted(async () => {
  window.addEventListener('yunduo:theme-sync', theme)
  systemMedia?.addEventListener('change', handleSystemChange)
  // 先读取宿主首帧注入脚本写入的 DOM 状态，避免请求返回前闪回默认主题。
  if (document.documentElement.dataset.rustSkin) {
    skinId.value = document.documentElement.dataset.rustSkin
  }
  isDark.value = document.documentElement.dataset.rustTheme !== 'light'
  try {
    const status = await desktopRequest('status')
    native.value = status.native
    applyTheme(status.config)
  } catch {
    // 浏览器预览复用本机外观选择，不连接业务服务器。
    try { applyTheme(JSON.parse(localStorage.getItem('opsdeck-rust-appearance') || '{}')) } catch { /* 外观记录损坏时使用默认配色。 */ }
  } finally {
    statusReady.value = true
  }
})
onUnmounted(() => {
  window.removeEventListener('yunduo:theme-sync', theme)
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
      <div class="desktop-title" @pointerdown="event => { if (event.button === 0) void windowAction('drag') }" @dblclick="windowAction('maximize')"><span class="desktop-app-mark"><Icon name="package" :size="19" /></span><strong>插件市场</strong></div>
      <WindowControls @action="windowAction" />
    </header>
    <main class="desktop-market-content" style="position: relative; z-index: 1;"><p v-if="failure" role="alert">{{ failure }}</p><DesktopPlugins v-if="statusReady" :native="native" :initial-plugin-id="initialPluginId" :initial-channel="initialChannel" :initial-view="initialView" /></main>
    <StarSupport /><DesktopDialogHost /><DesktopSelectHost />
  </div>
</template>
