<script setup lang="ts">
// 作者：Lethe；创建日期：2026-12-31。
// 外观市场：按需下载、启用、停用、更新与卸载签名扩展外观包；内置「云舵经典（默认）」置顶不可卸载。
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import Icon from './Icon.vue'
import SettingsSegmented from './SettingsSegmented.vue'
import SettingsToggle from './SettingsToggle.vue'
import { desktopAction } from './desktopClient'
import {
  THEMES_CHANGED_EVENT,
  THEMES_PROGRESS_EVENT,
  emptyThemeSnapshot,
  fetchThemeSnapshot,
  formatThemePackSize,
  themePackAction,
  themePackCapabilitiesOf,
  themePackCategoryOf,
  type ThemeChannel,
  type ThemePackCategory,
  type ThemePackItem,
  type ThemePerformanceTier,
  type ThemeSnapshot,
} from './themePacks'

const props = defineProps<{
  native: boolean
  initialChannel?: ThemeChannel | ''
}>()

const snapshot = ref<ThemeSnapshot>(emptyThemeSnapshot())
const category = ref<'all' | ThemePackCategory>('all')
const query = ref('')
const loading = ref(true)
const refreshing = ref(false)
const activeOpId = ref('')
const statusText = ref('')
const statusIsError = ref(false)
const detailItem = ref<ThemePackItem | null>(null)
const uninstallItem = ref<ThemePackItem | null>(null)
const clearDataOnUninstall = ref(false)
const dismissedRestartBanner = ref(false)
const restarting = ref(false)
const brokenPreviews = ref<Record<string, boolean>>({})
const searchInputRef = ref<HTMLInputElement | null>(null)
let statusTimer: ReturnType<typeof setTimeout> | undefined

const channelOptions: Array<{ value: ThemeChannel; label: string }> = [
  { value: 'stable', label: '稳定版' },
  { value: 'beta', label: '抢先版' },
]

const categoryOptions: Array<{ value: 'all' | ThemePackCategory; label: string }> = [
  { value: 'all', label: '全部' },
  { value: 'full', label: '完整主题' },
  { value: 'palette', label: '背景配色' },
  { value: 'seasonal', label: '节日特效' },
]

const categoryLabels: Record<ThemePackCategory, string> = {
  full: '完整主题',
  palette: '背景配色',
  seasonal: '节日特效',
}

const performanceMeta: Record<ThemePerformanceTier, { label: string; tone: string; hint: string }> = {
  light: { label: '轻量', tone: 'light', hint: '纯 CSS 令牌或极低开销，适合核显与续航优先' },
  medium: { label: '中等 GPU', tone: 'medium', hint: '含适度模糊或画布特效，常规设备流畅运行' },
  high: { label: '高 GPU', tone: 'high', hint: '含 WebGL 折射与多层合成，性能模式下自动降级' },
}

const capabilityLabels: Record<string, string> = {
  'liquid-glass-v1': 'WebGL 液态玻璃折射',
  'ui-effects-v2': '水滴融合交互动效',
  'seasonal-fx-v2': '动态节日粒子画布',
  'page-reveal-v1': '页面轻浮现过渡',
  'palettes-v1': '扩展背景渐变配色',
}

const hasActiveExtension = computed(() =>
  Boolean(snapshot.value.activeThemePack || snapshot.value.activePalettePack || snapshot.value.activeSeasonalPack),
)
const isClassicActive = computed(() => !snapshot.value.activeThemePack)
const mutatingBusy = computed(() => Boolean(activeOpId.value) || snapshot.value.busy)
const refreshBusy = computed(() => refreshing.value || mutatingBusy.value)
const showSkeleton = computed(() => loading.value && !snapshot.value.themes.length)
const showRestartBanner = computed(
  () => Boolean(snapshot.value.restartRequiredForTransparency && !dismissedRestartBanner.value),
)

const visibleThemes = computed(() => {
  const kw = query.value.trim().toLowerCase()
  return snapshot.value.themes.filter(item => {
    const cat = themePackCategoryOf(item)
    if (category.value !== 'all' && cat !== category.value) return false
    if (!kw) return true
    const mf = item.installedManifest || item.manifest
    const hay = `${mf?.name || ''} ${mf?.description || ''} ${mf?.author || ''} ${item.id} ${categoryLabels[cat]}`.toLowerCase()
    return hay.includes(kw)
  })
})

function isItemActive(item: ThemePackItem): boolean {
  const cat = themePackCategoryOf(item)
  if (cat === 'full') return snapshot.value.activeThemePack === item.id
  if (cat === 'palette') return snapshot.value.activePalettePack === item.id
  return snapshot.value.activeSeasonalPack === item.id
}

function isItemMutating(id: string): boolean {
  return activeOpId.value === id || snapshot.value.operation?.id === id
}

function itemTier(item: ThemePackItem): ThemePerformanceTier {
  const raw = item.performanceTier || item.installedManifest?.performanceTier || item.manifest?.performanceTier
  if (raw === 'high' || raw === 'high-gpu') return 'high'
  if (raw === 'medium' || raw === 'medium-gpu') return 'medium'
  if (raw === 'light') return 'light'
  const caps = themePackCapabilitiesOf(item)
  if (caps.includes('liquid-glass-v1')) return 'high'
  if (caps.includes('seasonal-fx-v2') || caps.includes('ui-effects-v2')) return 'medium'
  return 'light'
}

function itemRequiresTransparency(item: ThemePackItem): boolean {
  return Boolean(
    item.requiresTransparency ??
    item.installedManifest?.requiresTransparency ??
    item.manifest?.requiresTransparency,
  )
}

function itemPreviewUrl(item: ThemePackItem): string {
  const url = (item.previewUrl || item.installedManifest?.previewUrl || item.manifest?.previewUrl || '').trim()
  if (!url || brokenPreviews.value[url]) return ''
  return url
}

function itemSizeText(item: ThemePackItem): string {
  return formatThemePackSize(item.size ?? item.manifest?.size ?? item.installedManifest?.size)
}

function statusLabel(item: ThemePackItem): string {
  if (!item.installedVersion) return ''
  if (item.error) return '异常'
  if (item.updateAvailable) return '可更新'
  if (isItemActive(item) || item.enabled) return '已启用'
  return '已安装'
}

function statusTone(item: ThemePackItem): string {
  if (!item.installedVersion) return 'idle'
  if (item.error) return 'err'
  if (item.updateAvailable) return 'accent'
  if (isItemActive(item) || item.enabled) return 'ok'
  return 'muted'
}

function operationPercent(item: ThemePackItem): number {
  const op = snapshot.value.operation
  if (!op || op.id !== item.id || !op.total) return 0
  return Math.min(100, Math.max(0, Math.round((op.downloaded / op.total) * 100)))
}

function primaryLabel(item: ThemePackItem): string {
  if (isItemMutating(item.id)) return snapshot.value.operation?.phase || '处理中…'
  if (!item.installedVersion) return '下载安装'
  if (item.updateAvailable) return '更新'
  if (isItemActive(item) || item.enabled) return '已启用'
  return '启用'
}

function isPrimaryDisabled(item: ThemePackItem): boolean {
  if (!props.native || mutatingBusy.value) return true
  if (!item.installedVersion && (!item.compatible || item.revoked)) return true
  if (item.installedVersion && !item.updateAvailable && (isItemActive(item) || item.enabled)) return true
  return false
}

function setStatus(text: string, isError = false, autoClear = true) {
  clearTimeout(statusTimer)
  statusText.value = text
  statusIsError.value = isError
  if (text && autoClear && !isError) {
    statusTimer = setTimeout(() => {
      if (statusText.value === text) statusText.value = ''
    }, 3200)
  }
}

function previewStyle(item: ThemePackItem) {
  const cat = themePackCategoryOf(item)
  if (cat === 'palette') {
    return {
      background:
        'radial-gradient(circle at 18% 22%, rgba(89, 139, 253, 0.42), transparent 56%), radial-gradient(circle at 82% 76%, rgba(53, 179, 201, 0.36), transparent 54%), linear-gradient(135deg, rgba(154, 212, 203, 0.24), rgba(148, 95, 250, 0.22))',
    }
  }
  if (cat === 'seasonal') {
    return {
      background:
        'radial-gradient(circle at 24% 28%, rgba(244, 180, 94, 0.42), transparent 56%), radial-gradient(circle at 78% 72%, rgba(208, 79, 86, 0.34), transparent 55%), linear-gradient(135deg, rgba(46, 56, 86, 0.24), rgba(217, 138, 67, 0.18))',
    }
  }
  return {
    background:
      'radial-gradient(circle at 20% 24%, rgba(96, 165, 250, 0.38), transparent 58%), radial-gradient(circle at 80% 78%, rgba(45, 212, 191, 0.3), transparent 56%), linear-gradient(135deg, rgba(255, 255, 255, 0.12), rgba(15, 23, 42, 0.18))',
  }
}

async function syncSnapshot() {
  loading.value = true
  try {
    const next = await fetchThemeSnapshot()
    snapshot.value = next
    if (next.restartRequiredForTransparency) dismissedRestartBanner.value = false
    if (!props.native) {
      setStatus('当前为预览模式，请在云舵客户端中管理签名外观包', false, false)
    }
  } finally {
    loading.value = false
  }
}

async function runAction(
  action: Parameters<typeof themePackAction>[0],
  payload: Record<string, unknown> = {},
  id = '',
  successMessage = '',
) {
  if (!props.native) {
    setStatus('请在云舵客户端中操作外观包', true)
    return
  }
  if (action === 'refresh') refreshing.value = true
  if (id) activeOpId.value = id
  try {
    const next = await themePackAction(action, payload)
    snapshot.value = next
    if (next.restartRequiredForTransparency) dismissedRestartBanner.value = false
    if (detailItem.value) {
      detailItem.value = next.themes.find(t => t.id === detailItem.value!.id) || null
    }
    if (successMessage) setStatus(successMessage)
  } catch (error) {
    setStatus((error as Error).message || '外观操作未完成', true)
  } finally {
    if (action === 'refresh') refreshing.value = false
    if (id && activeOpId.value === id) activeOpId.value = ''
  }
}

async function handlePrimary(item: ThemePackItem) {
  const name = item.installedManifest?.name || item.manifest?.name || item.id
  if (!item.installedVersion) {
    await runAction('install', { id: item.id }, item.id, `已安装「${name}」`)
    return
  }
  if (item.updateAvailable) {
    await runAction('update', { id: item.id }, item.id, `已更新「${name}」`)
    return
  }
  if (!isItemActive(item) && !item.enabled) {
    await runAction('enable', { id: item.id }, item.id, `已启用「${name}」`)
  }
}

async function handleDisable(item: ThemePackItem) {
  const name = item.installedManifest?.name || item.manifest?.name || item.id
  await runAction('disable', { id: item.id }, item.id, `已停用「${name}」`)
}

async function handleResetDefault() {
  await runAction('reset', {}, 'reset', '已恢复云舵经典默认外观')
}

async function confirmUninstall() {
  const target = uninstallItem.value
  if (!target) return
  const name = target.installedManifest?.name || target.manifest?.name || target.id
  uninstallItem.value = null
  detailItem.value = null
  await runAction('remove', { id: target.id, clearData: clearDataOnUninstall.value }, target.id, `已卸载「${name}」`)
  clearDataOnUninstall.value = false
}

async function restartClientNow() {
  if (!props.native || restarting.value) return
  restarting.value = true
  try {
    await desktopAction('restart')
  } catch (error) {
    setStatus((error as Error).message || '请手动退出并重新打开云舵客户端以生效', true)
  } finally {
    restarting.value = false
  }
}

function onThemesChanged(event: Event) {
  const detail = (event as CustomEvent<ThemeSnapshot | undefined>).detail
  if (detail && Array.isArray(detail.themes)) {
    snapshot.value = detail
    if (detail.restartRequiredForTransparency) dismissedRestartBanner.value = false
    if (detailItem.value) {
      detailItem.value = detail.themes.find(t => t.id === detailItem.value!.id) || null
    }
    return
  }
  void syncSnapshot()
}

function onThemesProgress(event: Event) {
  const detail = (event as CustomEvent<ThemeSnapshot['operation'] | null>).detail
  snapshot.value = {
    ...snapshot.value,
    operation: detail || null,
    busy: Boolean(detail),
  }
}

function onDesktopEvent(event: Event) {
  const detail = (event as CustomEvent<{ action?: string }>).detail
  if (detail?.action === 'themes-changed') void syncSnapshot()
}

function onKeydown(event: KeyboardEvent) {
  const accel = /mac/i.test(navigator.platform || navigator.userAgent) ? event.metaKey : event.ctrlKey
  if (accel && event.key.toLowerCase() === 'f') {
    event.preventDefault()
    searchInputRef.value?.focus()
    searchInputRef.value?.select()
  } else if (event.key === 'Escape') {
    if (uninstallItem.value) uninstallItem.value = null
    else if (detailItem.value) detailItem.value = null
  }
}

watch(() => props.initialChannel, channel => {
  if ((channel === 'stable' || channel === 'beta') && props.native && snapshot.value.channel !== channel) {
    void runAction('set-channel', { channel })
  }
})

onMounted(async () => {
  window.addEventListener(THEMES_CHANGED_EVENT, onThemesChanged)
  window.addEventListener(THEMES_PROGRESS_EVENT, onThemesProgress)
  window.addEventListener('yunduo:desktop', onDesktopEvent)
  window.addEventListener('keydown', onKeydown)
  await syncSnapshot()
  let switchedChannel = false
  if (
    props.native &&
    (props.initialChannel === 'stable' || props.initialChannel === 'beta') &&
    snapshot.value.channel !== props.initialChannel
  ) {
    switchedChannel = true
    await runAction('set-channel', { channel: props.initialChannel })
  }
  if (props.native && !switchedChannel && !snapshot.value.themes.length) {
    await runAction('refresh')
  }
})

onUnmounted(() => {
  clearTimeout(statusTimer)
  window.removeEventListener(THEMES_CHANGED_EVENT, onThemesChanged)
  window.removeEventListener(THEMES_PROGRESS_EVENT, onThemesProgress)
  window.removeEventListener('yunduo:desktop', onDesktopEvent)
  window.removeEventListener('keydown', onKeydown)
})
</script>

<template>
  <div class="tm-shell">
    <header class="tm-header">
      <div class="tm-header-title">
        <h1>外观市场</h1>
        <span class="tm-count-chip">{{ snapshot.themes.length + 1 }}</span>
      </div>
      <div class="tm-header-actions">
        <button
          type="button"
          class="tm-ghost-btn"
          :class="{ spinning: refreshing }"
          :disabled="!native || refreshBusy"
          @click="runAction('refresh', {}, '', '外观目录已同步')"
        >
          <Icon name="refresh" :size="13" />
          <span>{{ refreshing ? '刷新中…' : '刷新' }}</span>
        </button>
      </div>
    </header>

    <!-- 工具条 -->
    <div class="tm-toolbar">
      <SettingsSegmented
        v-model="category"
        :options="categoryOptions"
        aria-label="外观分类"
      />
      <div class="tm-toolbar-right">
        <div class="tm-search">
          <Icon name="search" :size="13" class="tm-search-icon" />
          <input
            ref="searchInputRef"
            v-model="query"
            type="text"
            spellcheck="false"
            placeholder="搜索外观包…"
            aria-label="搜索外观包"
          >
          <button
            v-if="query"
            type="button"
            class="tm-search-clear"
            aria-label="清空搜索"
            @click="query = ''; searchInputRef?.focus()"
          >
            <Icon name="close" :size="11" />
          </button>
          <kbd v-else class="tm-search-kbd">Ctrl+F</kbd>
        </div>
        <SettingsSegmented
          :model-value="snapshot.channel"
          :options="channelOptions"
          :disabled="!native || refreshBusy"
          aria-label="发布通道"
          @change="(v: string) => runAction('set-channel', { channel: v })"
        />
      </div>
    </div>

    <!-- 透明窗口重启提示条 -->
    <Transition name="tm-fade">
      <div v-if="showRestartBanner" class="tm-banner warn" role="status">
        <Icon name="sparkles" :size="15" />
        <div class="tm-banner-copy">
          <strong>需要重启窗口以启用透明材质</strong>
          <small>已切换需要窗口透明度的外观包，重启云舵客户端后生效。</small>
        </div>
        <div class="tm-banner-actions">
          <button type="button" class="tm-btn-primary" :disabled="restarting" @click="restartClientNow()">
            {{ restarting ? '正在重启…' : '立即重启' }}
          </button>
          <button type="button" class="tm-ghost-btn" @click="dismissedRestartBanner = true">稍后重启</button>
        </div>
      </div>
    </Transition>

    <!-- 错误提示条 -->
    <Transition name="tm-fade">
      <div v-if="snapshot.marketError" class="tm-banner error" role="alert">
        <Icon name="shield" :size="14" />
        <span>{{ snapshot.marketError }}</span>
      </div>
    </Transition>

    <!-- 置顶固定内置卡片：云舵经典（默认） -->
    <section class="tm-classic-card" :class="{ active: isClassicActive }">
      <div class="tm-classic-preview" aria-hidden="true">
        <span class="tm-classic-split light"></span>
        <span class="tm-classic-split dark"></span>
        <span class="tm-classic-badge"><Icon name="compass" :size="16" /></span>
      </div>
      <div class="tm-classic-body">
        <div class="tm-classic-head">
          <strong>云舵经典（默认）</strong>
          <span class="tm-chip builtin">内置 · 不可卸载</span>
          <span class="tm-tier" data-tier="light">轻量</span>
          <span v-if="isClassicActive && !hasActiveExtension" class="tm-status" data-tone="ok"><i></i>当前使用中</span>
          <span v-else-if="isClassicActive" class="tm-status" data-tone="info"><i></i>基础主题</span>
        </div>
        <p>原版克制中性配色与默认节日外观，零 WebGL 折射与额外动效监听器，启动最快、最省电。</p>
      </div>
      <div class="tm-classic-actions">
        <button
          type="button"
          class="tm-btn-primary"
          :class="{ soft: !hasActiveExtension }"
          :disabled="!native || mutatingBusy || !hasActiveExtension"
          @click="handleResetDefault()"
        >
          {{ hasActiveExtension ? '恢复默认外观' : '已在使用' }}
        </button>
      </div>
    </section>

    <!-- 骨架屏 -->
    <div v-if="showSkeleton" class="tm-grid" aria-busy="true">
      <div v-for="n in 4" :key="n" class="tm-card tm-skeleton">
        <div class="tm-sk-preview"></div>
        <div class="tm-sk-lines"><i class="w-45"></i><i class="w-80"></i></div>
        <div class="tm-sk-foot"><i class="w-20"></i><i class="w-24 btn"></i></div>
      </div>
    </div>

    <!-- 扩展外观包网格 -->
    <div v-else-if="visibleThemes.length" class="tm-grid">
      <article
        v-for="item in visibleThemes"
        :key="item.id"
        class="tm-card"
        :class="{ 'is-active': isItemActive(item), 'is-update': item.updateAvailable }"
      >
        <div class="tm-preview" :style="previewStyle(item)">
          <img
            v-if="itemPreviewUrl(item)"
            :src="itemPreviewUrl(item)"
            :alt="item.manifest?.name || item.id"
            loading="lazy"
            @error="brokenPreviews[itemPreviewUrl(item)] = true"
          >
          <span v-else class="tm-preview-placeholder" aria-hidden="true">
            <Icon :name="themePackCategoryOf(item) === 'palette' ? 'palette' : themePackCategoryOf(item) === 'seasonal' ? 'sparkles' : 'grid'" :size="26" />
          </span>
          <span v-if="itemRequiresTransparency(item)" class="tm-corner-badge">
            透明窗口 · 需重启
          </span>
        </div>

        <div class="tm-card-head">
          <div class="tm-card-meta">
            <strong class="tm-card-name">{{ item.installedManifest?.name || item.manifest?.name || item.id }}</strong>
            <small class="tm-card-sub">
              <span>{{ item.manifest?.author || '云舵官方' }}</span>
              <span class="tm-dot">·</span>
              <span>v{{ item.installedVersion || item.manifest?.version || '—' }}</span>
              <template v-if="item.updateAvailable">
                <span class="tm-dot">→</span>
                <span class="tm-ver-new">v{{ item.manifest?.version }}</span>
              </template>
              <template v-if="itemSizeText(item)">
                <span class="tm-dot">·</span>
                <span>{{ itemSizeText(item) }}</span>
              </template>
            </small>
          </div>
          <span v-if="statusLabel(item)" class="tm-status" :data-tone="statusTone(item)">
            <i></i>{{ statusLabel(item) }}
          </span>
        </div>

        <div class="tm-tags">
          <span class="tm-chip">{{ categoryLabels[themePackCategoryOf(item)] }}</span>
          <span class="tm-tier" :data-tier="performanceMeta[itemTier(item)].tone" :title="performanceMeta[itemTier(item)].hint">
            {{ performanceMeta[itemTier(item)].label }}
          </span>
        </div>

        <p class="tm-card-desc">{{ item.manifest?.description || '签名扩展外观包，可随时启用或恢复默认。' }}</p>

        <div v-if="snapshot.operation?.id === item.id" class="tm-progress">
          <div class="tm-progress-track">
            <span
              class="tm-progress-fill"
              :class="{ indeterminate: !snapshot.operation.total }"
              :style="snapshot.operation.total ? { width: `${operationPercent(item)}%` } : undefined"
            ></span>
          </div>
          <small>{{ snapshot.operation.phase }}<template v-if="snapshot.operation.total"> · {{ operationPercent(item) }}%</template></small>
        </div>

        <p v-if="!item.compatible" class="tm-inline-warn">与当前系统或客户端版本不兼容</p>
        <p v-else-if="item.revoked" class="tm-inline-warn">市场版本已撤回，暂不可下载</p>
        <p v-else-if="item.error" class="tm-inline-warn">{{ item.error }}</p>

        <footer class="tm-card-foot">
          <div class="tm-foot-left">
            <button type="button" class="tm-link-btn" @click="detailItem = item">详情</button>
            <button
              v-if="item.installedVersion && (isItemActive(item) || item.enabled)"
              type="button"
              class="tm-link-btn subtle"
              :disabled="!native || mutatingBusy"
              @click="handleDisable(item)"
            >
              停用
            </button>
            <button
              v-else-if="item.installedVersion"
              type="button"
              class="tm-link-btn danger"
              :disabled="!native || mutatingBusy"
              @click="uninstallItem = item; clearDataOnUninstall = false"
            >
              卸载
            </button>
          </div>
          <button
            type="button"
            class="tm-btn-primary"
            :class="{ soft: item.installedVersion && !item.updateAvailable && (isItemActive(item) || item.enabled) }"
            :disabled="isPrimaryDisabled(item)"
            @click="handlePrimary(item)"
          >
            {{ primaryLabel(item) }}
          </button>
        </footer>
      </article>
    </div>

    <!-- 空状态 -->
    <div v-else class="tm-empty">
      <span class="tm-empty-icon">
        <Icon :name="query ? 'search' : 'palette'" :size="22" />
      </span>
      <strong>{{ query ? '未找到匹配外观包' : snapshot.marketError ? '外观市场暂不可用' : '暂无扩展外观包' }}</strong>
      <small>{{ query ? `没有与「${query}」相关的外观包。` : snapshot.marketError ? '内置「云舵经典（默认）」与已安装包不受影响。' : '当前通道暂未收录该分类的扩展外观包，点击右上角「刷新」重试。' }}</small>
      <div class="tm-empty-actions">
        <button v-if="query" type="button" class="tm-ghost-btn" @click="query = ''">清空搜索</button>
        <button v-else-if="category !== 'all'" type="button" class="tm-ghost-btn" @click="category = 'all'">查看全部分类</button>
        <button v-else type="button" class="tm-ghost-btn" :disabled="!native || refreshBusy" @click="runAction('refresh')">重新同步</button>
      </div>
    </div>

    <!-- Toast -->
    <Teleport to="body">
      <Transition name="tm-toast">
        <div v-if="statusText" class="tm-toast" :class="{ error: statusIsError }" role="status">
          <i class="tm-toast-dot"></i>
          <span>{{ statusText }}</span>
        </div>
      </Transition>
    </Teleport>

    <!-- 详情弹窗 -->
    <Teleport to="body">
      <Transition name="tm-modal">
        <div v-if="detailItem" class="tm-overlay" @click.self="detailItem = null">
          <div class="tm-modal" role="dialog" aria-modal="true" :aria-label="detailItem.manifest?.name || detailItem.id">
            <button type="button" class="tm-modal-close" aria-label="关闭详情" @click="detailItem = null">
              <Icon name="close" :size="14" />
            </button>
            <div class="tm-detail-preview" :style="previewStyle(detailItem)">
              <img
                v-if="itemPreviewUrl(detailItem)"
                :src="itemPreviewUrl(detailItem)"
                :alt="detailItem.manifest?.name || detailItem.id"
                @error="brokenPreviews[itemPreviewUrl(detailItem)] = true"
              >
              <span v-else class="tm-preview-placeholder">
                <Icon name="palette" :size="32" />
              </span>
              <span v-if="itemRequiresTransparency(detailItem)" class="tm-corner-badge">透明窗口 · 需重启生效</span>
            </div>
            <div class="tm-modal-body">
              <div class="tm-detail-head">
                <div>
                  <h2>{{ detailItem.installedManifest?.name || detailItem.manifest?.name || detailItem.id }}</h2>
                  <p>{{ detailItem.manifest?.author || '云舵官方' }} · v{{ detailItem.manifest?.version || '—' }}<template v-if="detailItem.installedVersion"> · 已装 v{{ detailItem.installedVersion }}</template></p>
                </div>
                <button
                  type="button"
                  class="tm-btn-primary"
                  :disabled="isPrimaryDisabled(detailItem)"
                  @click="handlePrimary(detailItem)"
                >
                  {{ primaryLabel(detailItem) }}
                </button>
              </div>
              <div class="tm-tags">
                <span class="tm-chip">{{ categoryLabels[themePackCategoryOf(detailItem)] }}</span>
                <span class="tm-tier" :data-tier="performanceMeta[itemTier(detailItem)].tone">{{ performanceMeta[itemTier(detailItem)].label }}</span>
                <span v-if="itemSizeText(detailItem)" class="tm-chip">{{ itemSizeText(detailItem) }}</span>
              </div>
              <p class="tm-detail-desc">{{ detailItem.manifest?.description || '暂无详细介绍' }}</p>
              <p class="tm-detail-hint">{{ performanceMeta[itemTier(detailItem)].hint }}</p>
              <div v-if="detailItem.manifest?.releaseNotes" class="tm-detail-notes">
                <strong>更新说明</strong>
                <p>{{ detailItem.manifest.releaseNotes }}</p>
              </div>
              <div v-if="themePackCapabilitiesOf(detailItem).length" class="tm-detail-block">
                <span class="tm-block-label">启用能力</span>
                <div class="tm-perm-list">
                  <span v-for="cap in themePackCapabilitiesOf(detailItem)" :key="cap" class="tm-perm-chip">
                    {{ capabilityLabels[cap] || cap }}
                  </span>
                </div>
              </div>
              <dl class="tm-meta-grid">
                <div><dt>扩展编号</dt><dd>{{ detailItem.id }}</dd></div>
                <div><dt>发布通道</dt><dd>{{ snapshot.channel === 'beta' ? '抢先版' : '稳定版' }}</dd></div>
              </dl>
            </div>
            <footer class="tm-modal-foot">
              <button
                v-if="detailItem.installedVersion"
                type="button"
                class="tm-danger-link"
                :disabled="!native || mutatingBusy"
                @click="uninstallItem = detailItem; clearDataOnUninstall = false"
              >
                卸载外观包
              </button>
              <span v-else></span>
              <button type="button" class="tm-ghost-btn" @click="detailItem = null">关闭</button>
            </footer>
          </div>
        </div>
      </Transition>
    </Teleport>

    <!-- 卸载确认 -->
    <Teleport to="body">
      <Transition name="tm-modal">
        <div v-if="uninstallItem" class="tm-overlay" @click.self="uninstallItem = null">
          <div class="tm-modal sm" role="dialog" aria-modal="true">
            <h2 class="tm-confirm-title">卸载「{{ uninstallItem.manifest?.name || uninstallItem.id }}」？</h2>
            <p class="tm-detail-desc">卸载后如该外观包正在生效，将自动回退至云舵经典默认外观并释放相关视觉引擎。</p>
            <div class="tm-toggle-bar">
              <div>
                <strong>同时清除关联缓存</strong>
                <small>移除该包保存的配色或本地缓存数据</small>
              </div>
              <SettingsToggle v-model="clearDataOnUninstall" aria-label="同时清除关联缓存" />
            </div>
            <footer class="tm-modal-foot">
              <button type="button" class="tm-ghost-btn" @click="uninstallItem = null">取消</button>
              <button type="button" class="tm-btn-danger" @click="confirmUninstall()">确认卸载</button>
            </footer>
          </div>
        </div>
      </Transition>
    </Teleport>
  </div>
</template>

<style scoped>
.tm-shell,
.tm-overlay,
.tm-toast {
  --tm-card-bg: #ffffff;
  --tm-card-hover: #fbfcfe;
  --tm-surface-soft: rgba(15, 23, 42, 0.035);
  --tm-border: rgba(15, 23, 42, 0.09);
  --tm-border-strong: rgba(15, 23, 42, 0.16);
  --tm-ink: #0f172a;
  --tm-muted: #64748b;
  --tm-subtle: #94a3b8;
  --tm-accent: #2563eb;
  --tm-shadow: 0 1px 3px rgba(15, 23, 42, 0.05);
  --tm-shadow-hover: 0 10px 26px rgba(15, 23, 42, 0.09);
  --tm-modal-bg: #ffffff;
  --tm-kbd-bg: rgba(15, 23, 42, 0.06);
}
:global(:root[data-rust-theme=dark] .tm-shell),
:global(:root[data-rust-theme=dark] .tm-overlay),
:global(:root[data-rust-theme=dark] .tm-toast) {
  --tm-card-bg: rgba(31, 33, 40, 0.88);
  --tm-card-hover: rgba(37, 40, 48, 0.94);
  --tm-surface-soft: rgba(255, 255, 255, 0.04);
  --tm-border: rgba(255, 255, 255, 0.085);
  --tm-border-strong: rgba(255, 255, 255, 0.16);
  --tm-ink: #f1f5f9;
  --tm-muted: #9aa4b4;
  --tm-subtle: #6e7787;
  --tm-accent: #3b82f6;
  --tm-shadow: 0 2px 8px rgba(0, 0, 0, 0.2);
  --tm-shadow-hover: 0 12px 30px rgba(0, 0, 0, 0.36);
  --tm-modal-bg: #1e2027;
  --tm-kbd-bg: rgba(255, 255, 255, 0.08);
}
:global(:root[data-rust-skin]:not([data-rust-skin=default]) .tm-shell),
:global(:root[data-rust-skin]:not([data-rust-skin=default]) .tm-overlay),
:global(:root[data-rust-skin]:not([data-rust-skin=default]) .tm-toast) {
  --tm-card-bg: var(--surface, #ffffff);
  --tm-card-hover: var(--glass-strong, #fbfcfe);
  --tm-surface-soft: var(--surface-2, rgba(15, 23, 42, 0.04));
  --tm-border: var(--border, rgba(15, 23, 42, 0.1));
  --tm-border-strong: var(--border-strong, rgba(15, 23, 42, 0.18));
  --tm-ink: var(--text-1, #0f172a);
  --tm-muted: var(--text-3, #64748b);
  --tm-subtle: var(--text-4, #94a3b8);
  --tm-accent: var(--glass-accent, #2563eb);
  --tm-modal-bg: var(--glass-solid, #ffffff);
  --tm-kbd-bg: var(--surface-3, rgba(15, 23, 42, 0.07));
}

.tm-shell { display: flex; flex-direction: column; gap: 14px; max-width: 980px; margin: 0 auto; color: var(--tm-ink); }
.tm-header { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
.tm-header-title { display: flex; align-items: center; gap: 10px; }
.tm-header-title h1 { margin: 0; font-size: 20px; font-weight: 650; letter-spacing: -0.02em; }
.tm-count-chip { display: inline-flex; align-items: center; justify-content: center; min-width: 22px; height: 20px; padding: 0 7px; border-radius: 99px; font-size: 11px; font-weight: 600; background: var(--tm-kbd-bg); color: var(--tm-muted); }
.tm-toolbar { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 10px; }
.tm-toolbar-right { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }

.tm-search { position: relative; display: flex; align-items: center; width: 210px; height: 34px; padding: 0 8px 0 10px; border-radius: 9px; border: 1px solid var(--tm-border); background: var(--tm-surface-soft); }
.tm-search:focus-within { border-color: var(--tm-accent); background: var(--tm-card-bg); box-shadow: 0 0 0 2px rgba(59, 130, 246, 0.18); }
.tm-search-icon { color: var(--tm-subtle); flex-shrink: 0; margin-right: 7px; }
.tm-search input { flex: 1; min-width: 0; height: 100% !important; min-height: 0 !important; padding: 0 !important; border: 0 !important; outline: none !important; background: transparent !important; box-shadow: none !important; color: var(--tm-ink) !important; font-size: 12.5px; }
.tm-search-kbd { flex-shrink: 0; padding: 1px 5px; border-radius: 5px; background: var(--tm-kbd-bg); color: var(--tm-muted); font-family: inherit; font-size: 10px; }
.tm-search-clear { display: grid; place-items: center; width: 18px; height: 18px; padding: 0; border: 0; border-radius: 50%; background: var(--tm-kbd-bg); color: var(--tm-muted); cursor: pointer; }

.tm-banner { display: flex; align-items: center; gap: 10px; padding: 11px 14px; border-radius: 12px; font-size: 12.5px; }
.tm-banner.error { border: 1px solid color-mix(in srgb, var(--err, #ef4444) 32%, transparent); background: var(--err-bg, rgba(239, 68, 68, 0.08)); color: var(--err, #f87171); }
.tm-banner.warn { border: 1px solid color-mix(in srgb, #f59e0b 40%, transparent); background: rgba(245, 158, 11, 0.11); color: var(--tm-ink); }
.tm-banner-copy { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.tm-banner-copy small { font-size: 11.5px; color: var(--tm-muted); }
.tm-banner-actions { display: flex; align-items: center; gap: 8px; flex-shrink: 0; }

.tm-classic-card { display: flex; align-items: center; gap: 16px; padding: 14px 18px; border-radius: 14px; border: 1px solid var(--tm-border); background: var(--tm-card-bg); box-shadow: var(--tm-shadow); }
.tm-classic-card.active { border-color: color-mix(in srgb, var(--ok, #10b981) 34%, var(--tm-border)); }
.tm-classic-preview { position: relative; display: flex; width: 92px; height: 58px; border-radius: 10px; overflow: hidden; flex-shrink: 0; border: 1px solid var(--tm-border-strong); }
.tm-classic-split { flex: 1; }
.tm-classic-split.light { background: linear-gradient(145deg, #f8fafc, #e2e8f0); }
.tm-classic-split.dark { background: linear-gradient(145deg, #1e2430, #0f172a); }
.tm-classic-badge { position: absolute; inset: 0; margin: auto; display: grid; place-items: center; width: 28px; height: 28px; border-radius: 8px; background: rgba(255, 255, 255, 0.9); color: #0f172a; box-shadow: 0 2px 8px rgba(0, 0, 0, 0.16); }
.tm-classic-body { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 4px; }
.tm-classic-head { display: flex; flex-wrap: wrap; align-items: center; gap: 7px; }
.tm-classic-head strong { font-size: 14.5px; font-weight: 600; }
.tm-classic-body p { margin: 0; font-size: 12px; color: var(--tm-muted); line-height: 1.5; }
.tm-classic-actions { flex-shrink: 0; }

.tm-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 14px; }
@media (max-width: 760px) { .tm-grid { grid-template-columns: 1fr; } .tm-classic-card { flex-wrap: wrap; } }

.tm-card { display: flex; flex-direction: column; gap: 11px; padding: 14px 16px; border-radius: 14px; border: 1px solid var(--tm-border); background: var(--tm-card-bg); box-shadow: var(--tm-shadow); overflow: hidden; transition: transform 180ms ease, border-color 180ms ease, box-shadow 180ms ease; }
.tm-card:hover { transform: translateY(-2px); border-color: var(--tm-border-strong); background: var(--tm-card-hover); box-shadow: var(--tm-shadow-hover); }
.tm-card.is-active { border-color: color-mix(in srgb, var(--ok, #10b981) 36%, var(--tm-border)); }
.tm-card.is-update { border-color: color-mix(in srgb, var(--tm-accent) 36%, var(--tm-border)); }

.tm-preview { position: relative; height: 116px; border-radius: 10px; overflow: hidden; display: grid; place-items: center; border: 1px solid var(--tm-border); }
.tm-preview img, .tm-detail-preview img { width: 100%; height: 100%; object-fit: cover; display: block; }
.tm-preview-placeholder { color: var(--tm-ink); opacity: 0.48; }
.tm-corner-badge { position: absolute; right: 8px; top: 8px; padding: 3px 8px; border-radius: 99px; font-size: 10.5px; font-weight: 550; background: rgba(15, 23, 42, 0.72); color: #fef3c7; border: 1px solid rgba(251, 191, 36, 0.36); backdrop-filter: blur(6px); }

.tm-card-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 10px; }
.tm-card-meta { min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.tm-card-name { font-size: 14.5px; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.tm-card-sub { display: flex; flex-wrap: wrap; align-items: center; gap: 5px; font-size: 11.5px; color: var(--tm-muted); font-variant-numeric: tabular-nums; }
.tm-dot { opacity: 0.48; }
.tm-ver-new { color: var(--tm-accent); font-weight: 600; }

.tm-tags { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
.tm-chip { display: inline-flex; align-items: center; height: 20px; padding: 0 7px; border-radius: 6px; font-size: 11px; background: var(--tm-surface-soft); color: var(--tm-muted); border: 1px solid var(--tm-border); }
.tm-chip.builtin { background: var(--tm-kbd-bg); color: var(--tm-ink); }
.tm-tier { display: inline-flex; align-items: center; height: 20px; padding: 0 7px; border-radius: 6px; font-size: 11px; font-weight: 550; border: 1px solid transparent; }
.tm-tier[data-tier="light"] { color: #047857; background: rgba(16, 185, 129, 0.12); border-color: rgba(16, 185, 129, 0.28); }
.tm-tier[data-tier="medium"] { color: #b45309; background: rgba(245, 158, 11, 0.13); border-color: rgba(245, 158, 11, 0.3); }
.tm-tier[data-tier="high"] { color: #be123c; background: rgba(244, 63, 94, 0.12); border-color: rgba(244, 63, 94, 0.28); }
:global(:root[data-rust-theme=dark] .tm-tier[data-tier="light"]) { color: #6ee7b7; }
:global(:root[data-rust-theme=dark] .tm-tier[data-tier="medium"]) { color: #fcd34d; }
:global(:root[data-rust-theme=dark] .tm-tier[data-tier="high"]) { color: #fda4af; }

.tm-status { display: inline-flex; align-items: center; gap: 5px; height: 22px; padding: 0 8px; border-radius: 99px; font-size: 11px; font-weight: 500; flex-shrink: 0; background: var(--tm-surface-soft); color: var(--tm-muted); border: 1px solid var(--tm-border); }
.tm-status i { width: 6px; height: 6px; border-radius: 50%; background: currentColor; }
.tm-status[data-tone="ok"] { color: var(--ok, #10b981); border-color: color-mix(in srgb, var(--ok, #10b981) 30%, transparent); background: var(--ok-bg, rgba(16, 185, 129, 0.1)); }
.tm-status[data-tone="accent"] { color: var(--tm-accent); border-color: color-mix(in srgb, var(--tm-accent) 32%, transparent); background: rgba(59, 130, 246, 0.12); }
.tm-status[data-tone="err"] { color: var(--err, #ef4444); border-color: color-mix(in srgb, var(--err, #ef4444) 30%, transparent); background: rgba(239, 68, 68, 0.1); }

.tm-card-desc { margin: 0; font-size: 12.5px; line-height: 1.55; color: var(--tm-muted); display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; min-height: 38px; }
.tm-progress { display: flex; flex-direction: column; gap: 5px; }
.tm-progress-track { height: 4px; border-radius: 99px; overflow: hidden; background: var(--tm-kbd-bg); }
.tm-progress-fill { display: block; height: 100%; background: var(--tm-accent); transition: width 220ms ease; }
.tm-progress-fill.indeterminate { width: 38%; animation: tm-indeterminate 1.15s ease-in-out infinite; }
.tm-progress small, .tm-inline-warn { margin: 0; font-size: 11.5px; }
.tm-inline-warn { color: var(--err, #ef4444); }

.tm-card-foot { display: flex; align-items: center; justify-content: space-between; gap: 10px; margin-top: auto; padding-top: 10px; border-top: 1px solid var(--tm-border); }
.tm-foot-left { display: flex; align-items: center; gap: 4px; }

.tm-btn-primary { display: inline-flex; align-items: center; justify-content: center; height: 30px; padding: 0 14px; border-radius: 8px; border: 1px solid var(--btn-primary-border, transparent); background: var(--btn-primary-bg, #18181b); color: var(--btn-primary-text, #ffffff); font-size: 12.5px; font-weight: 550; cursor: pointer; white-space: nowrap; }
.tm-btn-primary.soft { background: var(--tm-surface-soft); border-color: var(--tm-border-strong); color: var(--tm-ink); }
.tm-btn-primary:disabled { opacity: 0.48; cursor: not-allowed; }
.tm-ghost-btn { display: inline-flex; align-items: center; gap: 6px; height: 30px; padding: 0 11px; border-radius: 8px; border: 1px solid var(--tm-border); background: var(--tm-surface-soft); color: var(--tm-ink); font-size: 12px; font-weight: 500; cursor: pointer; white-space: nowrap; }
.tm-ghost-btn:disabled { opacity: 0.48; cursor: not-allowed; }
.tm-ghost-btn.spinning svg { animation: tm-spin 900ms linear infinite; }
.tm-link-btn { height: 26px; padding: 0 8px; border: 0; border-radius: 6px; background: transparent; color: var(--tm-muted); font-size: 12px; cursor: pointer; }
.tm-link-btn:hover:not(:disabled) { background: var(--tm-surface-soft); color: var(--tm-ink); }
.tm-link-btn.subtle { color: var(--tm-subtle); }
.tm-link-btn.danger { color: #ef4444; }
.tm-danger-link { border: 0; background: transparent; padding: 6px 8px; border-radius: 7px; font-size: 12.5px; color: #ef4444; cursor: pointer; }
.tm-btn-danger { height: 30px; padding: 0 14px; border-radius: 8px; border: 0; background: #ef4444; color: #fff; font-size: 12.5px; font-weight: 550; cursor: pointer; }

.tm-empty { display: flex; flex-direction: column; align-items: center; gap: 8px; padding: 48px 24px; border-radius: 14px; border: 1px dashed var(--tm-border-strong); background: var(--tm-surface-soft); text-align: center; }
.tm-empty-icon { display: grid; place-items: center; width: 44px; height: 44px; border-radius: 12px; background: var(--tm-kbd-bg); color: var(--tm-muted); }
.tm-empty strong { font-size: 14px; }
.tm-empty small { font-size: 12.5px; color: var(--tm-muted); }
.tm-empty-actions { margin-top: 6px; }

.tm-skeleton { pointer-events: none; }
.tm-sk-preview { height: 116px; border-radius: 10px; background: var(--tm-kbd-bg); animation: tm-pulse 1.4s ease-in-out infinite; }
.tm-sk-lines { display: flex; flex-direction: column; gap: 8px; }
.tm-sk-foot { display: flex; justify-content: space-between; padding-top: 10px; border-top: 1px solid var(--tm-border); }
.tm-skeleton i { display: block; height: 11px; border-radius: 6px; background: var(--tm-kbd-bg); animation: tm-pulse 1.4s ease-in-out infinite; }
.tm-skeleton i.btn { height: 28px; border-radius: 8px; }
.tm-skeleton i.w-20 { width: 20%; } .tm-skeleton i.w-24 { width: 24%; } .tm-skeleton i.w-45 { width: 45%; } .tm-skeleton i.w-80 { width: 80%; }

.tm-toast { position: fixed; left: 50%; bottom: 24px; transform: translateX(-50%); z-index: 1080; display: inline-flex; align-items: center; gap: 8px; padding: 8px 14px; border-radius: 999px; border: 1px solid var(--tm-border-strong); background: var(--tm-modal-bg); color: var(--tm-ink); font-size: 12.5px; box-shadow: 0 10px 28px rgba(0, 0, 0, 0.28); }
.tm-toast-dot { width: 7px; height: 7px; border-radius: 50%; background: var(--ok, #10b981); }
.tm-toast.error .tm-toast-dot { background: var(--err, #ef4444); }

.tm-overlay { position: fixed; inset: var(--desktop-height, 44px) 0 0; z-index: 1050; display: flex; align-items: center; justify-content: center; padding: 20px; background: rgba(9, 12, 18, 0.56); backdrop-filter: blur(8px); }
.tm-modal { position: relative; width: min(540px, 100%); max-height: 100%; display: flex; flex-direction: column; overflow: hidden; border-radius: 16px; border: 1px solid var(--tm-border-strong); background: var(--tm-modal-bg); color: var(--tm-ink); box-shadow: 0 24px 64px rgba(0, 0, 0, 0.42); }
.tm-modal.sm { width: min(410px, 100%); padding: 22px; overflow-y: auto; }
.tm-modal-close { position: absolute; top: 12px; right: 12px; z-index: 2; display: grid; place-items: center; width: 28px; height: 28px; padding: 0; border-radius: 50%; border: 1px solid rgba(255, 255, 255, 0.24); background: rgba(15, 23, 42, 0.62); color: #fff; cursor: pointer; }
.tm-detail-preview { position: relative; height: 180px; display: grid; place-items: center; flex-shrink: 0; }
.tm-modal-body { padding: 18px 20px; overflow-y: auto; display: flex; flex-direction: column; gap: 12px; }
.tm-detail-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; }
.tm-detail-head h2 { margin: 0; font-size: 18px; }
.tm-detail-head p { margin: 4px 0 0; font-size: 12px; color: var(--tm-muted); }
.tm-detail-desc, .tm-detail-hint { margin: 0; font-size: 13px; line-height: 1.55; color: var(--tm-ink); }
.tm-detail-hint { font-size: 12px; color: var(--tm-muted); }
.tm-detail-notes { padding: 10px 12px; border-radius: 10px; background: var(--tm-surface-soft); border: 1px solid var(--tm-border); font-size: 12px; }
.tm-detail-notes p { margin: 4px 0 0; color: var(--tm-muted); white-space: pre-wrap; }
.tm-block-label { display: block; font-size: 11.5px; font-weight: 600; color: var(--tm-muted); margin-bottom: 6px; }
.tm-perm-list { display: flex; flex-wrap: wrap; gap: 6px; }
.tm-perm-chip { padding: 3px 9px; border-radius: 99px; font-size: 11.5px; background: var(--tm-surface-soft); border: 1px solid var(--tm-border); }
.tm-meta-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; margin: 0; padding: 12px; border-radius: 10px; background: var(--tm-surface-soft); }
.tm-meta-grid dt { font-size: 11px; color: var(--tm-subtle); }
.tm-meta-grid dd { margin: 2px 0 0; font-size: 12.5px; word-break: break-all; }
.tm-modal-foot { display: flex; align-items: center; justify-content: space-between; padding: 12px 20px; border-top: 1px solid var(--tm-border); }
.tm-modal.sm .tm-modal-foot { padding: 14px 0 0; margin-top: 12px; }
.tm-confirm-title { margin: 0 0 8px; font-size: 16px; }
.tm-toggle-bar { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 10px 12px; border-radius: 10px; border: 1px solid var(--tm-border); background: var(--tm-surface-soft); margin-top: 12px; }
.tm-toggle-bar strong { display: block; font-size: 12.5px; }
.tm-toggle-bar small { display: block; font-size: 11px; color: var(--tm-muted); }

@keyframes tm-spin { to { transform: rotate(360deg); } }
@keyframes tm-pulse { 0%, 100% { opacity: 0.55; } 50% { opacity: 1; } }
@keyframes tm-indeterminate { 0% { transform: translateX(-100%); } 100% { transform: translateX(280%); } }
.tm-fade-enter-active, .tm-fade-leave-active, .tm-toast-enter-active, .tm-toast-leave-active, .tm-modal-enter-active, .tm-modal-leave-active { transition: opacity 180ms ease; }
.tm-fade-enter-from, .tm-fade-leave-to, .tm-toast-enter-from, .tm-toast-leave-to, .tm-modal-enter-from, .tm-modal-leave-to { opacity: 0; }
</style>
