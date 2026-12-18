<script setup lang="ts">
// 作者：Lethe；创建日期：2026-12-18。
// 云舵 Rust 桌面端结构化更新内容弹窗：支持更新完成回顾、发现新版升级与历史版本查看。
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import Icon from './Icon.vue'
import { openExternalUrl } from './desktopClient'
import {
  DETAIL_CATEGORY_ORDER,
  UPDATE_CATEGORIES,
  type DesktopReleaseEntry,
  type DesktopReleaseNote,
  type DesktopUpdateModalData,
  type UpdateCategoryKey,
} from './desktopReleases'

const props = defineProps<{
  data: DesktopUpdateModalData
  busy?: boolean
  phase?: 'idle' | 'downloading' | 'installing'
  error?: string
  allowDismiss?: boolean
}>()

const emit = defineEmits<{
  close: []
  upgrade: []
}>()

const selectedCategory = ref<UpdateCategoryKey | null>(null)
const expandedVersions = ref<Record<string, boolean>>({})

const categoryMeta = Object.fromEntries(
  UPDATE_CATEGORIES.map(item => [item.key, item])
) as Record<UpdateCategoryKey, (typeof UPDATE_CATEGORIES)[number]>

// 初始化展开状态：仅单个版本时自动展开；多版本时默认展开最新版本。
watch(
  () => props.data.releases,
  releases => {
    selectedCategory.value = null
    const next: Record<string, boolean> = {}
    releases.forEach((rel, index) => {
      next[rel.version] = index === 0
    })
    expandedVersions.value = next
  },
  { immediate: true }
)

const categoryCounts = computed(() => {
  const counts: Record<UpdateCategoryKey, number> = {
    feature: 0,
    fix: 0,
    performance: 0,
    breaking: 0,
    upgrade: 0,
  }
  for (const release of props.data.releases) {
    for (const item of release.items) {
      counts[item.category] = (counts[item.category] || 0) + 1
    }
  }
  return counts
})

const visibleCategoryPills = computed(() =>
  UPDATE_CATEGORIES.filter(cat => categoryCounts.value[cat.key] > 0)
)

const allExpanded = computed(() =>
  props.data.releases.length > 0 && props.data.releases.every(rel => Boolean(expandedVersions.value[rel.version]))
)

function toggleAllExpanded() {
  const target = !allExpanded.value
  const next: Record<string, boolean> = {}
  for (const rel of props.data.releases) {
    next[rel.version] = target
  }
  expandedVersions.value = next
}

function toggleVersion(version: string) {
  expandedVersions.value = {
    ...expandedVersions.value,
    [version]: !expandedVersions.value[version],
  }
}

function toggleCategoryFilter(key: UpdateCategoryKey) {
  if (selectedCategory.value === key) {
    selectedCategory.value = null
    return
  }
  selectedCategory.value = key
  // 选中某分类时自动展开包含该分类的版本，方便直接查看。
  const next = { ...expandedVersions.value }
  for (const rel of props.data.releases) {
    if (rel.items.some(item => item.category === key)) {
      next[rel.version] = true
    }
  }
  expandedVersions.value = next
}

function filteredItemsFor(release: DesktopReleaseNote): DesktopReleaseEntry[] {
  if (!selectedCategory.value) return release.items
  return release.items.filter(item => item.category === selectedCategory.value)
}

function groupedSections(release: DesktopReleaseNote) {
  const items = filteredItemsFor(release)
  return DETAIL_CATEGORY_ORDER
    .map(key => ({
      key,
      label: categoryMeta[key].label,
      layout: categoryMeta[key].layout,
      items: items.filter(item => item.category === key),
    }))
    .filter(group => group.items.length > 0)
}

const leftCompareLabel = computed(() => {
  if (props.data.mode === 'available') return '当前版本'
  if (props.data.mode === 'updated') return '更新前'
  return '上一版本'
})

const rightCompareLabel = computed(() => {
  if (props.data.mode === 'available') return '最新版本'
  return '当前版本'
})

const leftCompareVersion = computed(() => {
  if (props.data.fromVersion) return props.data.fromVersion
  if (props.data.releases.length > 1) return props.data.releases[props.data.releases.length - 1].version
  return props.data.targetVersion
})

const showVersionCompare = computed(() => {
  if (props.data.mode === 'available') return true
  if (props.data.mode === 'updated' && props.data.fromVersion && props.data.fromVersion !== props.data.targetVersion) return true
  return props.data.releases.length > 1
})

const canDismiss = computed(() => props.allowDismiss !== false && !props.busy)

function formatSize(bytes?: number) {
  if (!bytes || bytes <= 0) return ''
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

function onKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape' && canDismiss.value) {
    event.preventDefault()
    emit('close')
  }
}

onMounted(() => {
  document.addEventListener('keydown', onKeydown)
})

onUnmounted(() => {
  document.removeEventListener('keydown', onKeydown)
})
</script>

<template>
  <div
    class="desktop-overlay update-notes-overlay"
    role="dialog"
    aria-modal="true"
    aria-labelledby="update-notes-title"
    @click.self="canDismiss && emit('close')"
  >
    <section class="update-notes-modal">
      <header class="update-notes-header">
        <div class="update-notes-brand">
          <span class="update-notes-emblem" aria-hidden="true">
            <Icon name="compass" :size="26" />
          </span>
          <div class="update-notes-heading">
            <h2 id="update-notes-title">云舵 {{ data.targetVersion }} 的更新内容</h2>
            <p class="update-notes-date">
              <span v-if="data.publishedAt">{{ data.publishedAt }} 发布</span>
              <span v-if="data.mode === 'available' && data.size" class="update-notes-size">· 安装包 {{ formatSize(data.size) }}</span>
            </p>
          </div>
        </div>
        <button
          v-if="canDismiss"
          type="button"
          class="title-icon update-notes-close-x"
          aria-label="关闭更新内容"
          @click="emit('close')"
        >×</button>
      </header>

      <div class="update-notes-scroll">
        <!-- 版本对比条 -->
        <div v-if="showVersionCompare" class="update-compare-bar">
          <div class="update-compare-box">
            <span class="update-compare-label">{{ leftCompareLabel }}</span>
            <strong class="update-compare-ver">{{ leftCompareVersion }}</strong>
          </div>
          <span class="update-compare-arrow" aria-hidden="true">
            <Icon name="arrow" :size="16" />
          </span>
          <div class="update-compare-box current">
            <span class="update-compare-label">{{ rightCompareLabel }}</span>
            <strong class="update-compare-ver">{{ data.targetVersion }}</strong>
          </div>
        </div>

        <!-- 分类统计胶囊 + 展开所有 -->
        <div v-if="visibleCategoryPills.length" class="update-stats-bar">
          <div class="update-category-pills" role="group" aria-label="按更新分类筛选">
            <button
              v-for="cat in visibleCategoryPills"
              :key="cat.key"
              type="button"
              class="update-cat-pill"
              :class="[`cat-${cat.key}`, { active: selectedCategory === cat.key, dimmed: selectedCategory && selectedCategory !== cat.key }]"
              :aria-pressed="selectedCategory === cat.key"
              @click="toggleCategoryFilter(cat.key)"
            >
              <i class="cat-dot" aria-hidden="true"></i>
              <span>{{ cat.label }}</span>
              <em>{{ categoryCounts[cat.key] }}</em>
            </button>
          </div>
          <button
            v-if="data.releases.length > 0"
            type="button"
            class="update-expand-all"
            @click="toggleAllExpanded"
          >
            <span class="expand-chevron" aria-hidden="true">↕</span>
            <span>{{ allExpanded ? '收起所有' : '展开所有' }}</span>
          </button>
        </div>

        <!-- 版本折叠手风琴列表 -->
        <div class="update-release-list">
          <article
            v-for="release in data.releases"
            :key="release.version"
            class="update-release-accordion"
            :class="{ expanded: expandedVersions[release.version] }"
          >
            <button
              type="button"
              class="update-release-toggle"
              :aria-expanded="Boolean(expandedVersions[release.version])"
              @click="toggleVersion(release.version)"
            >
              <span class="release-toggle-left">
                <Icon :name="expandedVersions[release.version] ? 'chevron-down' : 'chevron-right'" :size="14" />
                <strong class="release-ver-tag">v{{ release.version }}</strong>
                <time v-if="release.date" class="release-date-text">{{ release.date }}</time>
              </span>
              <span class="release-count-text">{{ filteredItemsFor(release).length }} 项更改</span>
            </button>

            <div v-if="expandedVersions[release.version]" class="update-release-body">
              <div v-if="release.summary?.length && !selectedCategory" class="release-summary">
                <p v-for="(paragraph, idx) in release.summary" :key="idx">{{ paragraph }}</p>
              </div>

              <div v-if="!groupedSections(release).length" class="release-empty-filter">
                该版本下无「{{ selectedCategory ? categoryMeta[selectedCategory].label : '' }}」条目。
              </div>

              <section
                v-for="group in groupedSections(release)"
                :key="group.key"
                class="release-group"
                :class="`group-${group.key}`"
              >
                <div class="release-group-badge" :class="`cat-${group.key}`">
                  <i class="cat-dot" aria-hidden="true"></i>
                  <span>{{ group.label }}</span>
                  <em>{{ group.items.length }}</em>
                </div>

                <!-- 破坏性变更 / 升级提示：醒目圆点列表 -->
                <ul v-if="group.layout === 'list'" class="release-bullet-list">
                  <li v-for="(item, idx) in group.items" :key="idx">
                    <i class="bullet-dot" aria-hidden="true"></i>
                    <p>
                      <strong>{{ item.title }}</strong>
                      <span>{{ item.description }}</span>
                      <span v-if="item.issue" class="release-issue-ref">（{{ item.issue }}）</span>
                    </p>
                  </li>
                </ul>

                <!-- 新功能 / 性能 / 修复：双列卡片网格 -->
                <div v-else class="release-card-grid">
                  <div v-for="(item, idx) in group.items" :key="idx" class="release-feature-card">
                    <h4>{{ item.title }}</h4>
                    <p>
                      {{ item.description }}
                      <span v-if="item.issue" class="release-issue-ref">（{{ item.issue }}）</span>
                    </p>
                  </div>
                </div>
              </section>
            </div>
          </article>
        </div>

        <!-- 升级进度与错误提示（发现新版本模式） -->
        <div v-if="data.mode === 'available' && busy" class="update-notes-progress" role="status">
          <span class="progress-shimmer"></span>
          <small>{{ phase === 'installing' ? (data.installMode === 'manual' ? '正在打开安装包，请手动替换应用…' : '正在启动静默覆盖安装并准备重启…') : '正在下载安装包并校验 Ed25519 签名与 SHA-512 摘要…' }}</small>
        </div>
        <p v-if="error" class="desktop-error update-notes-error" role="alert">{{ error }}</p>
      </div>

      <footer class="update-notes-footer">
        <a
          class="update-github-link"
          :href="data.releaseUrl"
          target="_blank"
          rel="noopener noreferrer"
          @click.prevent="openExternalUrl(data.releaseUrl)"
        >
          <Icon name="link" :size="15" />
          <span>在 GitHub 上查看</span>
        </a>

        <div class="update-footer-actions">
          <template v-if="data.mode === 'available'">
            <button
              v-if="canDismiss"
              type="button"
              class="desktop-secondary"
              @click="emit('close')"
            >稍后提醒</button>
            <button
              type="button"
              class="desktop-primary update-action-btn"
              :disabled="busy"
              @click="emit('upgrade')"
            >
              {{ busy ? '正在处理…' : data.installMode === 'manual' ? (data.ready ? '打开安装包' : '下载并打开安装包') : (data.ready ? '立即静默覆盖升级' : '立即下载并静默升级') }}
            </button>
          </template>
          <button
            v-else
            type="button"
            class="desktop-primary update-action-btn"
            @click="emit('close')"
          >关闭</button>
        </div>
      </footer>
    </section>
  </div>
</template>

<style scoped>
.update-notes-overlay {
  z-index: 460;
  padding: 24px;
}

.update-notes-modal {
  width: min(760px, calc(100vw - 40px));
  max-height: min(780px, calc(100vh - 56px));
  display: flex;
  flex-direction: column;
  border-radius: 18px;
  background: var(--surface-elevated, #22242c);
  border: 1px solid var(--glass-line, rgb(255 255 255 / 0.12));
  box-shadow: 0 28px 80px rgb(0 0 0 / 0.48);
  color: var(--glass-ink, #f1f5f9);
  overflow: hidden;
  backdrop-filter: blur(26px) saturate(140%);
}

:root[data-rust-theme='light'] .update-notes-modal {
  background: rgb(252 253 255 / 0.94);
  border-color: rgb(15 23 42 / 0.12);
  box-shadow: 0 24px 64px rgb(15 23 42 / 0.18);
  color: #0f172a;
}

.update-notes-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  padding: 24px 26px 16px;
  flex-shrink: 0;
}

.update-notes-brand {
  display: flex;
  align-items: center;
  gap: 14px;
  min-width: 0;
}

.update-notes-emblem {
  width: 48px;
  height: 48px;
  border-radius: 13px;
  display: grid;
  place-items: center;
  flex-shrink: 0;
  color: #60a5fa;
  background: linear-gradient(145deg, rgb(30 41 59 / 0.96), rgb(15 23 42 / 0.96));
  border: 1px solid rgb(148 163 184 / 0.24);
  box-shadow: inset 0 1px 0 rgb(255 255 255 / 0.14), 0 8px 20px rgb(0 0 0 / 0.25);
}

:root[data-rust-theme='light'] .update-notes-emblem {
  color: #2563eb;
  background: linear-gradient(145deg, #eff6ff, #dbeafe);
  border-color: rgb(59 130 246 / 0.26);
  box-shadow: 0 6px 16px rgb(37 99 235 / 0.12);
}

.update-notes-heading h2 {
  margin: 0;
  font-size: 21px;
  font-weight: 700;
  letter-spacing: -0.01em;
  line-height: 1.25;
}

.update-notes-date {
  margin: 5px 0 0;
  font-size: 13px;
  color: var(--glass-muted, #94a3b8);
}

.update-notes-size {
  margin-left: 6px;
}

.update-notes-close-x {
  flex-shrink: 0;
}

.update-notes-scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 2px 26px 22px;
  scrollbar-gutter: stable;
}

/* 版本对比卡片 */
.update-compare-bar {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr);
  align-items: center;
  gap: 14px;
  margin-bottom: 18px;
}

.update-compare-box {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 13px 16px;
  border-radius: 12px;
  background: rgb(255 255 255 / 0.04);
  border: 1px solid rgb(255 255 255 / 0.1);
}

.update-compare-box.current {
  background: rgb(59 130 246 / 0.1);
  border-color: rgb(96 165 250 / 0.34);
}

:root[data-rust-theme='light'] .update-compare-box {
  background: rgb(15 23 42 / 0.03);
  border-color: rgb(15 23 42 / 0.1);
}

:root[data-rust-theme='light'] .update-compare-box.current {
  background: rgb(59 130 246 / 0.08);
  border-color: rgb(59 130 246 / 0.32);
}

.update-compare-label {
  font-size: 12px;
  color: var(--glass-muted, #94a3b8);
}

.update-compare-ver {
  font-size: 18px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  letter-spacing: -0.01em;
}

.update-compare-box.current .update-compare-ver {
  color: #60a5fa;
}

:root[data-rust-theme='light'] .update-compare-box.current .update-compare-ver {
  color: #2563eb;
}

.update-compare-arrow {
  color: var(--glass-muted, #94a3b8);
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

/* 分类统计胶囊 + 展开所有 */
.update-stats-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  margin-bottom: 16px;
}

.update-category-pills {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}

.update-cat-pill,
.release-group-badge {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 5px 11px;
  border-radius: 999px;
  font-size: 12.5px;
  font-weight: 600;
  line-height: 1.2;
  border: 1px solid transparent;
  transition: transform 140ms ease, opacity 140ms ease, border-color 140ms ease, background-color 140ms ease;
}

.update-cat-pill {
  cursor: pointer;
}

.update-cat-pill:hover {
  transform: translateY(-1px);
}

.update-cat-pill.dimmed {
  opacity: 0.46;
}

.update-cat-pill.active {
  box-shadow: 0 0 0 1px currentColor;
}

.update-cat-pill em,
.release-group-badge em {
  font-style: normal;
  opacity: 0.85;
  font-variant-numeric: tabular-nums;
}

.cat-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: currentColor;
  flex-shrink: 0;
}

/* 5 类主题配色 */
.cat-feature {
  color: #34d399;
  background: rgb(16 185 129 / 0.14);
  border-color: rgb(52 211 153 / 0.22);
}
.cat-fix {
  color: #38bdf8;
  background: rgb(14 165 233 / 0.14);
  border-color: rgb(56 189 248 / 0.22);
}
.cat-performance {
  color: #fbbf24;
  background: rgb(245 158 11 / 0.14);
  border-color: rgb(251 191 36 / 0.24);
}
.cat-breaking {
  color: #f472b6;
  background: rgb(236 72 153 / 0.14);
  border-color: rgb(244 114 182 / 0.24);
}
.cat-upgrade {
  color: #a78bfa;
  background: rgb(139 92 246 / 0.15);
  border-color: rgb(167 139 250 / 0.24);
}

:root[data-rust-theme='light'] .cat-feature { color: #059669; background: rgb(16 185 129 / 0.12); }
:root[data-rust-theme='light'] .cat-fix { color: #0284c7; background: rgb(14 165 233 / 0.12); }
:root[data-rust-theme='light'] .cat-performance { color: #d97706; background: rgb(245 158 11 / 0.12); }
:root[data-rust-theme='light'] .cat-breaking { color: #db2777; background: rgb(236 72 153 / 0.12); }
:root[data-rust-theme='light'] .cat-upgrade { color: #7c3aed; background: rgb(139 92 246 / 0.12); }

.update-expand-all {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 5px 10px;
  border-radius: 8px;
  border: 0;
  background: transparent;
  color: var(--glass-muted, #94a3b8);
  font-size: 13px;
  cursor: pointer;
  transition: color 140ms ease, background-color 140ms ease;
}

.update-expand-all:hover {
  color: var(--glass-ink, #f8fafc);
  background: rgb(255 255 255 / 0.06);
}

:root[data-rust-theme='light'] .update-expand-all:hover {
  color: #0f172a;
  background: rgb(15 23 42 / 0.06);
}

/* 版本折叠列表 */
.update-release-list {
  display: flex;
  flex-direction: column;
  border-radius: 14px;
  border: 1px solid rgb(255 255 255 / 0.1);
  background: rgb(255 255 255 / 0.025);
  overflow: hidden;
}

:root[data-rust-theme='light'] .update-release-list {
  border-color: rgb(15 23 42 / 0.1);
  background: rgb(15 23 42 / 0.02);
}

.update-release-accordion + .update-release-accordion {
  border-top: 1px solid rgb(255 255 255 / 0.08);
}

:root[data-rust-theme='light'] .update-release-accordion + .update-release-accordion {
  border-top-color: rgb(15 23 42 / 0.08);
}

.update-release-toggle {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 15px 18px;
  border: 0;
  background: transparent;
  color: inherit;
  cursor: pointer;
  text-align: left;
  transition: background-color 140ms ease;
}

.update-release-toggle:hover {
  background: rgb(255 255 255 / 0.04);
}

:root[data-rust-theme='light'] .update-release-toggle:hover {
  background: rgb(15 23 42 / 0.035);
}

.release-toggle-left {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}

.release-ver-tag {
  font-size: 15px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}

.release-date-text {
  font-size: 13px;
  color: var(--glass-muted, #94a3b8);
  font-variant-numeric: tabular-nums;
}

.release-count-text {
  font-size: 13px;
  color: var(--glass-muted, #94a3b8);
  flex-shrink: 0;
}

.update-release-body {
  padding: 2px 18px 20px;
  display: flex;
  flex-direction: column;
  gap: 18px;
}

.release-summary {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.release-summary p {
  margin: 0;
  font-size: 13.5px;
  line-height: 1.75;
  color: var(--glass-ink, #e2e8f0);
  opacity: 0.9;
}

.release-empty-filter {
  font-size: 13px;
  color: var(--glass-muted, #94a3b8);
  padding: 4px 0;
}

.release-group {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 12px;
}

/* 圆点列表（破坏性变更 / 升级提示） */
.release-bullet-list {
  width: 100%;
  margin: 0;
  padding: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.release-bullet-list li {
  display: flex;
  align-items: flex-start;
  gap: 10px;
}

.release-bullet-list .bullet-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  margin-top: 9px;
  flex-shrink: 0;
}

.group-breaking .bullet-dot { background: #f472b6; }
.group-upgrade .bullet-dot { background: #a78bfa; }

.release-bullet-list p {
  margin: 0;
  font-size: 13.5px;
  line-height: 1.7;
  color: var(--glass-muted, #cbd5e1);
}

:root[data-rust-theme='light'] .release-bullet-list p {
  color: #334155;
}

.release-bullet-list strong {
  color: var(--glass-ink, #f8fafc);
  font-weight: 700;
  margin-right: 8px;
}

:root[data-rust-theme='light'] .release-bullet-list strong {
  color: #0f172a;
}

/* 双列特性卡片网格（新功能 / 性能 / 修复） */
.release-card-grid {
  width: 100%;
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}

@media (max-width: 640px) {
  .release-card-grid {
    grid-template-columns: 1fr;
  }
}

.release-feature-card {
  padding: 14px 16px;
  border-radius: 12px;
  background: rgb(255 255 255 / 0.035);
  border: 1px solid rgb(255 255 255 / 0.1);
  display: flex;
  flex-direction: column;
  gap: 7px;
}

.group-feature .release-feature-card {
  border-color: rgb(52 211 153 / 0.28);
  background: rgb(16 185 129 / 0.05);
}

.group-fix .release-feature-card {
  border-color: rgb(56 189 248 / 0.26);
  background: rgb(14 165 233 / 0.045);
}

.group-performance .release-feature-card {
  border-color: rgb(251 191 36 / 0.26);
  background: rgb(245 158 11 / 0.045);
}

:root[data-rust-theme='light'] .release-feature-card {
  background: rgb(255 255 255 / 0.78);
}

.release-feature-card h4 {
  margin: 0;
  font-size: 14px;
  font-weight: 700;
  line-height: 1.4;
  color: var(--glass-ink, #f8fafc);
}

:root[data-rust-theme='light'] .release-feature-card h4 {
  color: #0f172a;
}

.release-feature-card p {
  margin: 0;
  font-size: 12.8px;
  line-height: 1.7;
  color: var(--glass-muted, #cbd5e1);
}

:root[data-rust-theme='light'] .release-feature-card p {
  color: #475569;
}

.release-issue-ref {
  opacity: 0.78;
  font-variant-numeric: tabular-nums;
}

/* 进度与错误 */
.update-notes-progress {
  margin-top: 16px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.update-notes-progress small {
  font-size: 12.5px;
  color: var(--glass-muted, #94a3b8);
}

.update-notes-error {
  margin: 12px 0 0;
}

/* 底部操作栏 */
.update-notes-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 15px 26px;
  border-top: 1px solid rgb(255 255 255 / 0.09);
  background: rgb(0 0 0 / 0.14);
  flex-shrink: 0;
}

:root[data-rust-theme='light'] .update-notes-footer {
  border-top-color: rgb(15 23 42 / 0.08);
  background: rgb(15 23 42 / 0.025);
}

.update-github-link {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  font-size: 13.5px;
  color: var(--glass-muted, #cbd5e1);
  text-decoration: none;
  transition: color 140ms ease;
}

.update-github-link:hover {
  color: #60a5fa;
}

:root[data-rust-theme='light'] .update-github-link {
  color: #475569;
}

:root[data-rust-theme='light'] .update-github-link:hover {
  color: #2563eb;
}

.update-footer-actions {
  display: flex;
  align-items: center;
  gap: 10px;
}

.update-action-btn {
  min-width: 108px;
  padding: 9px 22px;
  border-radius: 10px;
  font-weight: 600;
}
</style>
