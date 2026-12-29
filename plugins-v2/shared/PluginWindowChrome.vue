<script setup lang="ts">
// 作者：Lethe；创建日期：2026-12-12。
// 独立插件窗口统一液态玻璃标题栏：与宿主窗口保持完全一致的磨砂质感、主题切换与窗口控制。
import { computed, onMounted, onUnmounted, ref } from 'vue'
import Icon from './Icon.vue'


const props = withDefaults(defineProps<{
  pluginId: string
  windowId?: string
  title: string
  subtitle?: string
  icon?: string
}>(), {
  windowId: 'main',
  subtitle: '',
  icon: 'package'
})

function resolveInitialTheme(): 'dark' | 'light' {
  // 仅当宿主未注入外观状态（旧版宿主或独立浏览器预览）时回退读取本机记录，覆盖 index.html 默认 dark
  if (!(window as any).__yunduoThemeState) {
    try {
      const saved = localStorage.getItem('opsdeck-plugin-theme')
      if (saved === 'light' || saved === 'dark') {
        document.documentElement.dataset.rustTheme = saved
        return saved
      }
    } catch { /* 无存储权限时忽略 */ }
  }
  return document.documentElement.dataset.rustTheme === 'light' ? 'light' : 'dark'
}

const theme = ref<'dark' | 'light'>(resolveInitialTheme())

const isDark = computed(() => theme.value === 'dark')

function syncThemeFromDom() {
  theme.value = document.documentElement.dataset.rustTheme === 'light' ? 'light' : 'dark'
}

async function winOp(op: 'drag' | 'minimize' | 'maximize' | 'close') {
  try {
    await (window as any).opsdeckPlugin?.window.control(op)
  } catch {
    if (op === 'close') window.close()
  }
}

function applyLocalTheme(next: 'dark' | 'light') {
  theme.value = next
  const hostState = (window as any).__yunduoThemeState
  if (hostState && typeof hostState.apply === 'function') {
    hostState.t = next
    hostState.apply()
  } else {
    document.documentElement.dataset.rustTheme = next
    window.dispatchEvent(new CustomEvent('yunduo:theme-sync', { detail: { theme: next, resolvedTheme: next } }))
  }
}

async function toggleTheme() {
  const prev: 'dark' | 'light' = theme.value
  const next: 'dark' | 'light' = isDark.value ? 'light' : 'dark'
  applyLocalTheme(next)
  const themeApi = (window as any).opsdeckPlugin?.theme
  if (themeApi && typeof themeApi.set === 'function') {
    try {
      await themeApi.set(next)
      return
    } catch {
      applyLocalTheme(prev)
      return
    }
  }
  // 兼容未提供 theme.set 的旧版宿主或独立浏览器预览
  try {
    localStorage.setItem('opsdeck-plugin-theme', next)
  } catch { /* 无存储权限时忽略 */ }
}

onMounted(() => {
  syncThemeFromDom()
  window.addEventListener('yunduo:theme-sync', syncThemeFromDom)
})
onUnmounted(() => window.removeEventListener('yunduo:theme-sync', syncThemeFromDom))
</script>

<template>
  <header class="desktop-titlebar plugin-window-titlebar">
    <div
      class="desktop-title plugin-window-drag"
      @pointerdown="(e: PointerEvent) => { if (e.button === 0) void winOp('drag') }"
      @dblclick="winOp('maximize')"
    >
      <span class="desktop-app-mark plugin-window-mark">
        <Icon :name="icon" :size="15" />
      </span>
      <strong class="plugin-window-title">{{ title }}</strong>
      <span v-if="subtitle" class="plugin-window-sub">{{ subtitle }}</span>
    </div>
    <div class="desktop-title-actions">
      <button
        class="title-icon"
        :title="isDark ? '切换到浅色液态玻璃' : '切换到深色液态玻璃'"
        :aria-label="isDark ? '切换到浅色液态玻璃' : '切换到深色液态玻璃'"
        @click="toggleTheme()"
      >
        <Icon :name="isDark ? 'sun' : 'moon'" :size="16" />
      </button>
      <span class="title-divider"></span>
      <button class="title-icon" aria-label="最小化" @click="winOp('minimize')">−</button>
      <button class="title-icon" aria-label="最大化或还原" @click="winOp('maximize')">□</button>
      <button class="title-icon title-close" aria-label="关闭窗口" @click="winOp('close')">×</button>
    </div>
  </header>
</template>
