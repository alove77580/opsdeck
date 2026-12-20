<script setup lang="ts">
// 作者：Lethe；创建日期：2026-12-18。
import { onMounted, onUnmounted, ref } from 'vue'
import DesktopPlugins from './DesktopPlugins.vue'
import DesktopDialogHost from './DesktopDialogHost.vue'
import DesktopSelectHost from './DesktopSelectHost.vue'
import WindowControls from './WindowControls.vue'
import StarSupport from './StarSupport.vue'
import Icon from './Icon.vue'
import { desktopRequest } from './desktopClient'
import { setPerformanceMode } from './performanceMode'
const native = ref(false)
const statusReady = ref(false)
const failure = ref('')
const urlParams = new URLSearchParams(location.search)
const initialPluginId = ref(urlParams.get('plugin') || '')
const rawChannel = urlParams.get('channel')
const initialChannel = ref<'stable' | 'beta' | ''>(rawChannel === 'stable' || rawChannel === 'beta' ? rawChannel : '')
function theme(event: Event) {
  const value = (event as CustomEvent).detail
  const resolved = value?.resolvedTheme === 'dark' || value?.resolvedTheme === 'light'
    ? value.resolvedTheme
    : value?.theme === 'system'
      ? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')
      : value?.theme
  if (resolved) document.documentElement.dataset.rustTheme = resolved
  if (value?.glass) { document.documentElement.dataset.rustGlass = value.glass; setPerformanceMode(value.glass === 'reduced') }
}
async function windowAction(action: string) {
  if (!native.value) return
  try { await desktopRequest('window/market/' + action, {}) } catch (error) { failure.value = (error as Error).message }
}
onMounted(async () => {
  window.addEventListener('yunduo:theme-sync', theme)
  try {
    const status = await desktopRequest('status')
    native.value = status.native
    theme(new CustomEvent('theme', { detail: status.config }))
  } catch {
    // 浏览器预览复用本机外观选择，不连接业务服务器。
    try { theme(new CustomEvent('theme', { detail: JSON.parse(localStorage.getItem('opsdeck-rust-appearance') || '{}') })) } catch { /* 外观记录损坏时使用默认配色。 */ }
  } finally {
    statusReady.value = true
  }
})
onUnmounted(() => window.removeEventListener('yunduo:theme-sync', theme))
</script>

<template>
  <div class="rust-desktop desktop-market-window">
    <header class="desktop-titlebar">
      <div class="desktop-title" @pointerdown="event => { if (event.button === 0) void windowAction('drag') }" @dblclick="windowAction('maximize')"><span class="desktop-app-mark"><Icon name="package" :size="19" /></span><strong>插件市场</strong></div>
      <WindowControls @action="windowAction" />
    </header>
    <main class="desktop-market-content"><p v-if="failure" role="alert">{{ failure }}</p><DesktopPlugins v-if="statusReady" :native="native" :initial-plugin-id="initialPluginId" :initial-channel="initialChannel" /></main>
    <StarSupport /><DesktopDialogHost /><DesktopSelectHost />
  </div>
</template>
