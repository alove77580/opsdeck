<script setup lang="ts">
// 作者：Lethe；创建日期：2026-12-11。
import { computed, nextTick, onMounted, onUnmounted, ref } from 'vue'
import Icon from './Icon.vue'
import { desktopAction, desktopRequest } from './desktopClient'
import { themeWaveTransition } from './uiEffects'
import { resolveSeasonalState } from './seasonalTheme'
import { getHolidayById, isValidHolidayId } from './holidayRegistry'

const state = ref<any>(null)
const error = ref('')
const pending = ref(false)
const localTheme = ref<'dark' | 'light'>('dark')
const localSkin = ref<string>('default')
const localDecor = ref<string>('none')
const trayBadgeSrc = computed(() =>
  getHolidayById(localDecor.value)?.assets.badge || '/seasonal/santa-hat.svg'
)

const resolvedTheme = computed<'dark' | 'light'>(() => {
  const configured = state.value?.config?.theme
  if (configured === 'system') return matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
  if (configured === 'dark' || configured === 'light') return configured
  return localTheme.value
})

const unreadCount = computed(() => Number(state.value?.desktop?.unread || 0))
const pluginCards = computed<any[]>(() => state.value?.pluginCenter?.cards || [])
const pluginUpdatesCount = computed(() =>
  (state.value?.pluginCenter?.plugins || []).filter((p: any) => p.updateAvailable).length
)
const versionText = computed(() => state.value?.desktop?.version || '0.1.0')
const connected = computed(() => Boolean(state.value?.connected))
const routeMode = computed(() => state.value?.config?.mode || 'auto')
const serviceProfile = computed(() => state.value?.serviceProfile || state.value?.config?.service_profile || 'self_hosted')
const isOfficialProfile = computed(() => serviceProfile.value === 'official')
const localAccelerate = computed(() => Boolean(state.value?.localAccelerate ?? state.value?.effectiveLocalAccelerate ?? state.value?.config?.local_accelerate))
const routeLabel = computed(() => {
  if (!connected.value) return '等待连接服务'
  if (isOfficialProfile.value) return '官方云端 + 本机加速'
  const base = state.value?.origin && state.value?.origin === state.value?.config?.lan ? '远程 · 内网' : '远程 · 外网'
  return localAccelerate.value ? `${base} + 本机加速` : base
})

function applyTheme(theme: 'dark' | 'light', glass = 'full', skin?: string, decor?: string) {
  document.documentElement.dataset.rustTheme = theme
  document.documentElement.dataset.rustGlass = glass
  if (skin === 'default' || isValidHolidayId(skin)) localSkin.value = skin!
  if (decor === 'none' || isValidHolidayId(decor)) localDecor.value = decor!
  document.documentElement.dataset.rustSkin = localSkin.value
  document.documentElement.dataset.rustDecor = localDecor.value
}

const trayEl = ref<HTMLElement | null>(null)
const scrollEl = ref<HTMLElement | null>(null)
const scrollContentEl = ref<HTMLElement | null>(null)
let trayResizeObserver: ResizeObserver | null = null
let lastSyncedHeight = 0

function measureTrayContentHeight(): number {
  const el = trayEl.value
  if (!el) return 0
  const style = getComputedStyle(el)
  const padY = (parseFloat(style.paddingTop) || 0) + (parseFloat(style.paddingBottom) || 0)
  const borderY = (parseFloat(style.borderTopWidth) || 0) + (parseFloat(style.borderBottomWidth) || 0)
  const gap = parseFloat(style.rowGap || style.gap) || 0
  const children = Array.from(el.children) as HTMLElement[]
  let total = 0
  for (const child of children) {
    // 中间区域在窗口达到工作区上限时会内部滚动，这里测量内层容器以准确处理展开与收缩。
    total += child === scrollEl.value && scrollContentEl.value
      ? Math.ceil(scrollContentEl.value.getBoundingClientRect().height)
      : Math.ceil(child.getBoundingClientRect().height)
  }
  return Math.ceil(padY + borderY + total + Math.max(0, children.length - 1) * gap)
}

async function syncTrayHeight(force = false) {
  await nextTick()
  const h = measureTrayContentHeight()
  if (h >= 240 && (force || Math.abs(h - lastSyncedHeight) >= 1)) {
    lastSyncedHeight = h
    try { await desktopAction('tray-resize', { height: h }) } catch { /* 忽略 */ }
  }
}

async function refresh() {
  try {
    state.value = await desktopRequest('status')
    if (!pendingThemeValue) {
      const prefs = state.value?.desktop?.preferences
      if (prefs) {
        const s = resolveSeasonalState(prefs, { appVersion: state.value?.desktop?.version })
        applyTheme(resolvedTheme.value, state.value?.config?.glass || 'full', s.skinId, s.decorId)
      } else {
        applyTheme(resolvedTheme.value, state.value?.config?.glass || 'full')
      }
    }
    void syncTrayHeight(true)
  } catch (cause) {
    // 浏览器预览模式降级展示本地主题
    try {
      const saved = JSON.parse(localStorage.getItem('opsdeck-rust-appearance') || '{}')
      localTheme.value = saved.theme === 'light' ? 'light' : 'dark'
      if (saved.skin === 'default' || isValidHolidayId(saved.skin)) localSkin.value = saved.skin
      if (saved.decor === 'none' || isValidHolidayId(saved.decor)) localDecor.value = saved.decor
    } catch {
      localTheme.value = 'dark'
    }
    applyTheme(localTheme.value, 'full', localSkin.value, localDecor.value)
    if (location.protocol !== 'http:' && location.protocol !== 'https:') {
      error.value = (cause as Error).message
    }
  }
}

let themeToggleSeq = 0
let pendingThemeValue: 'dark' | 'light' | null = null
async function toggleTheme(event?: MouseEvent) {
  const base = pendingThemeValue ?? resolvedTheme.value
  const next: 'dark' | 'light' = base === 'dark' ? 'light' : 'dark'
  const seq = ++themeToggleSeq
  pendingThemeValue = next
  themeWaveTransition(event, () => {
    localTheme.value = next
    if (state.value?.config) state.value.config.theme = next
    applyTheme(next, state.value?.config?.glass || 'full')
  })
  try { localStorage.setItem('opsdeck-rust-appearance', JSON.stringify({ theme: next, glass: state.value?.config?.glass || 'full', skin: localSkin.value, decor: localDecor.value })) } catch { /* 忽略 */ }
  if (state.value?.config) {
    try {
      await desktopRequest('preferences', {
        theme: next,
        glass: state.value.config.glass || 'full',
        skin: localSkin.value,
        decor: localDecor.value,
        desktop: state.value.desktop?.preferences
      })
    } catch { /* 静默忽略后台同步失败 */ }
    finally {
      if (seq === themeToggleSeq) pendingThemeValue = null
    }
  } else if (seq === themeToggleSeq) {
    pendingThemeValue = null
  }
}

async function run(action: string) {
  if (pending.value) return
  pending.value = true
  error.value = ''
  try {
    await desktopAction(action)
    await refresh()
  } catch (cause) {
    error.value = (cause as Error).message
  } finally {
    pending.value = false
  }
}

const primaryItems = [
  { action: 'open', label: '打开云舵工作台', icon: 'compass' },
  { action: 'assistant', label: '打开小柚聊天', icon: 'sparkles' },
  { action: 'inbox', label: '我的通知', icon: 'bell', badge: 'unread' },
  { action: 'plugin-market', label: '插件市场', icon: 'package', badge: 'updates' },
  { action: 'settings', label: '桌面设置', icon: 'settings' },
  { action: 'check-update', label: '检查软件更新', icon: 'refresh' }
] as const

async function runPluginCard(card: any) {
  if (pending.value) return
  pending.value = true
  error.value = ''
  try {
    await desktopAction('plugins', { action: 'command', id: card.id, command: card.command })
  } catch (cause) {
    error.value = (cause as Error).message
  } finally {
    pending.value = false
  }
}

const routes = [
  { value: 'auto', label: '自动' },
  { value: 'lan', label: '内网' },
  { value: 'wan', label: '外网' }
] as const

function handleThemeSync(event: Event) {
  const detail = (event as CustomEvent<{ theme?: string; resolvedTheme?: 'dark' | 'light'; glass?: string; skin?: string; decor?: string }>).detail
  if (!detail) return
  const rawTheme = detail.theme
  const resolved: 'dark' | 'light' =
    detail.resolvedTheme === 'dark' || detail.resolvedTheme === 'light'
      ? detail.resolvedTheme
      : rawTheme === 'system'
        ? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')
        : rawTheme === 'light'
          ? 'light'
          : 'dark'
  if (pendingThemeValue && resolved !== pendingThemeValue) return
  localTheme.value = resolved
  if (state.value?.config && rawTheme) state.value.config.theme = rawTheme
  if (state.value?.config && detail.glass) state.value.config.glass = detail.glass
  applyTheme(resolved, detail.glass || state.value?.config?.glass || 'full', detail.skin, detail.decor)
}

onMounted(() => {
  void refresh()
  if (typeof ResizeObserver !== 'undefined') {
    trayResizeObserver = new ResizeObserver(() => {
      void syncTrayHeight()
    })
    if (scrollContentEl.value) trayResizeObserver.observe(scrollContentEl.value)
    else if (trayEl.value) trayResizeObserver.observe(trayEl.value)
  }
  if (document.fonts?.ready) {
    void document.fonts.ready.then(() => syncTrayHeight(true))
  }
  window.addEventListener('yunduo:tray-refresh', refresh)
  window.addEventListener('yunduo:theme-sync', handleThemeSync)
})
onUnmounted(() => {
  trayResizeObserver?.disconnect()
  trayResizeObserver = null
  window.removeEventListener('yunduo:tray-refresh', refresh)
  window.removeEventListener('yunduo:theme-sync', handleThemeSync)
})
</script>

<template>
  <main ref="trayEl" class="desktop-tray">
    <header class="tray-hero">
      <div class="desktop-tray-brand">
        <span class="tray-emblem"><img v-if="localDecor !== 'none'" class="tray-christmas-hat" :src="trayBadgeSrc" alt="" draggable="false"><Icon name="compass" :size="18" /></span>
        <div class="tray-brand-text">
          <div class="tray-brand-row">
            <strong>云舵</strong>
            <span class="desktop-tray-version">v{{ versionText }}</span>
          </div>
          <small class="tray-status-line" :class="{ online: connected }">
            <i></i>{{ routeLabel }}
          </small>
        </div>
      </div>
      <button
        class="tray-theme-toggle"
        :title="resolvedTheme === 'dark' ? '切换到纯净浅色' : '切换到深邃石墨'"
        :aria-label="resolvedTheme === 'dark' ? '切换到纯净浅色' : '切换到深邃石墨'"
        @click="toggleTheme($event)"
      >
        <Icon :name="resolvedTheme === 'dark' ? 'sun' : 'moon'" :size="15" />
      </button>
    </header>

    <div ref="scrollEl" class="tray-scroll">
      <div ref="scrollContentEl" class="tray-scroll-inner">
        <section v-if="pluginCards.length" class="tray-plugin-cards" aria-label="插件状态卡片">
          <button v-for="card in pluginCards" :key="card.id" class="tray-usage" :title="`${card.title} · ${card.detail}`" @click="runPluginCard(card)">
            <div class="tray-usage-head">
              <span class="tray-usage-title">{{ card.title || '用量概览' }}</span>
              <span v-if="card.status" class="tray-usage-status">{{ card.status }}</span>
            </div>
            <div v-if="card.metrics?.length" class="tray-metrics-grid" :class="{ multi: card.metrics.length > 2 }">
              <div v-for="m in card.metrics" :key="m.label" class="tray-metric">
                <div class="tray-metric-row">
                  <span class="tray-metric-label">{{ m.shortLabel || m.label }}</span>
                  <strong
                    class="tray-metric-val"
                    :data-tone="m.percent == null ? 'unknown' : m.percent >= 90 ? 'danger' : m.percent >= 75 ? 'warning' : 'normal'"
                  >
                    {{ m.percent == null ? '—' : `${Math.round(m.percent * 10) / 10}%` }}
                  </strong>
                </div>
                <span class="tray-bar-track">
                  <span
                    class="tray-bar-fill"
                    :data-tone="m.percent == null ? 'unknown' : m.percent >= 90 ? 'danger' : m.percent >= 75 ? 'warning' : 'normal'"
                    :style="{ width: `${Math.min(100, Math.max(0, Number(m.percent) || 0))}%` }"
                  ></span>
                </span>
              </div>
            </div>
            <small v-else class="tray-usage-detail">{{ card.detail }}</small>
          </button>
        </section>

        <nav class="tray-section" aria-label="快捷入口">
          <button
            v-for="item in primaryItems"
            :key="item.action"
            class="tray-item"
            :disabled="pending"
            @click="run(item.action)"
          >
            <Icon :name="item.icon" :size="15" class="tray-item-svg" />
            <span class="tray-item-label">{{ item.label }}</span>
            <span v-if="'badge' in item && item.badge === 'unread' && unreadCount > 0" class="tray-badge">{{ unreadCount > 99 ? '99+' : unreadCount }}</span>
            <span v-else-if="'badge' in item && item.badge === 'updates' && pluginUpdatesCount > 0" class="tray-badge">{{ pluginUpdatesCount }}</span>
            <Icon v-else name="arrow" :size="12" class="tray-chevron" />
          </button>
        </nav>

        <section class="tray-control-card" aria-label="连接与提醒控制">
          <button class="tray-quiet-row" :disabled="pending" @click="run('quiet')">
            <Icon name="bell" :size="14" class="tray-item-svg" />
            <span class="tray-item-label">定时免打扰</span>
            <i class="tray-switch" :class="{ on: state?.desktop?.preferences?.quietEnabled }"></i>
          </button>

          <button class="tray-quiet-row" :disabled="pending || isOfficialProfile" :title="isOfficialProfile ? '官方云端模式自动锁定开启本机直连加速' : '切换本机直连加速'" @click="run('local-accelerate')">
            <Icon name="activity" :size="14" class="tray-item-svg" />
            <span class="tray-item-label">{{ isOfficialProfile ? '本机直连加速（官方锁定）' : '本机直连加速' }}</span>
            <i class="tray-switch" :class="{ on: localAccelerate }"></i>
          </button>

          <div v-if="!isOfficialProfile" class="tray-route-block">
            <span class="tray-route-caption">连接方式</span>
            <div class="desktop-tray-routes" role="group" aria-label="连接方式">
              <button
                v-for="item in routes"
                :key="item.value"
                :aria-pressed="routeMode === item.value"
                :disabled="pending"
                @click="run(item.value)"
              >
                {{ item.label }}
              </button>
            </div>
          </div>
        </section>

        <div class="tray-quick-grid" aria-label="维护操作">
          <button class="tray-chip" :disabled="pending" @click="run('memory')">
            <Icon name="activity" :size="14" />
            <span>释放内存</span>
          </button>
          <button class="tray-chip" :disabled="pending" @click="run('reset')">
            <Icon name="refresh" :size="14" />
            <span>重建缓存</span>
          </button>
        </div>

        <p v-if="error" class="tray-error" role="alert">{{ error }}</p>
      </div>
    </div>

    <footer class="tray-footer">
      <button class="tray-quit-btn" :disabled="pending" @click="run('quit')">
        <Icon name="logout" :size="15" />
        <span>退出云舵</span>
      </button>
    </footer>
  </main>
</template>
