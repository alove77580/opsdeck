<script setup lang="ts">
// 作者：Lethe；创建日期：2026-12-21。
// 官网更新日志页面（/changelog）：沿用全站液态玻璃与明暗主题，按时间轴倒序展示桌面端与服务端发版记录。
// 桌面端记录直接复用 desktop-rust/src/desktop-releases.json 单一数据源，避免多处重复维护。
import { computed, onMounted, ref } from 'vue'
import Icon from './Icon.vue'
import desktopReleasesRaw from '../../desktop-rust/src/desktop-releases.json'
import { locale } from './i18n'
import { officialGithubMeta } from './officialState'
import type { ChangelogResponse } from './changelog'

type ReleaseChannelFilter = 'all' | 'desktop' | 'server'
type ReleaseCategoryKey = 'feature' | 'fix' | 'performance' | 'breaking' | 'upgrade'

interface UnifiedReleaseItem {
  category: ReleaseCategoryKey
  title: string
  description: string
}

interface UnifiedRelease {
  id: string
  platform: 'desktop' | 'server'
  version: string
  date: string
  summary: string[]
  items: UnifiedReleaseItem[]
  releaseUrl: string
  isLatest?: boolean
}

const isEn = computed(() => locale.value === 'en-US')
const filter = ref<ReleaseChannelFilter>('all')
const serverReleases = ref<UnifiedRelease[]>([])

const categoryMeta = computed<Record<ReleaseCategoryKey, { label: string; className: string }>>(() => ({
  breaking: { label: isEn.value ? 'Breaking' : '破坏性变更', className: 'is-breaking' },
  upgrade: { label: isEn.value ? 'Upgrade' : '升级提示', className: 'is-upgrade' },
  feature: { label: isEn.value ? 'Feature' : '新功能', className: 'is-feature' },
  performance: { label: isEn.value ? 'Perf' : '性能', className: 'is-performance' },
  fix: { label: isEn.value ? 'Fix' : '修复', className: 'is-fix' },
}))

function normalizeCategory(raw?: string): ReleaseCategoryKey {
  const value = (raw || '').trim().toLowerCase()
  if (['breaking', 'breaking-change', '破坏性变更', '不兼容变更'].includes(value)) return 'breaking'
  if (['upgrade', 'upgrade-note', 'notice', '升级提示', '迁移提示', '改进'].includes(value)) return 'upgrade'
  if (['performance', 'perf', '性能', '性能优化', '优化'].includes(value)) return 'performance'
  if (['fix', 'fixes', 'bugfix', '修复', '问题修复'].includes(value)) return 'fix'
  return 'feature'
}

const desktopReleases = computed<UnifiedRelease[]>(() => {
  const repoUrl = officialGithubMeta.value.url.replace(/\/$/, '')
  const list = Array.isArray(desktopReleasesRaw) ? desktopReleasesRaw : []
  return list.map((rel, index) => ({
    id: `desktop-${rel.version}`,
    platform: 'desktop' as const,
    version: rel.version,
    date: rel.date || '',
    summary: Array.isArray(rel.summary) ? rel.summary : [],
    items: Array.isArray(rel.items)
      ? rel.items.map(item => ({
          category: normalizeCategory(item.category),
          title: item.title,
          description: item.description,
        }))
      : [],
    releaseUrl: `${repoUrl}/releases/tag/desktop-v${rel.version}`,
    isLatest: index === 0,
  }))
})

const allReleases = computed<UnifiedRelease[]>(() => {
  const combined = [...desktopReleases.value, ...serverReleases.value]
  combined.sort((a, b) => {
    const dateDiff = (b.date || '').localeCompare(a.date || '')
    if (dateDiff !== 0) return dateDiff
    return b.version.localeCompare(a.version, undefined, { numeric: true })
  })
  return combined
})

const filteredReleases = computed<UnifiedRelease[]>(() => {
  if (filter.value === 'all') return allReleases.value
  return allReleases.value.filter(item => item.platform === filter.value)
})

const counts = computed(() => ({
  all: allReleases.value.length,
  desktop: desktopReleases.value.length,
  server: serverReleases.value.length,
}))

const githubReleasesUrl = computed(() => `${officialGithubMeta.value.url.replace(/\/$/, '')}/releases`)

function formatDisplayDate(raw: string): string {
  const match = raw.match(/^(\d{4})-(\d{2})-(\d{2})$/)
  if (!match) return raw
  const [, y, m, d] = match
  if (isEn.value) {
    const dt = new Date(Number(y), Number(m) - 1, Number(d))
    return dt.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' })
  }
  return `${y}年${Number(m)}月${Number(d)}日`
}

async function loadServerChangelog() {
  try {
    const res = await fetch('/api/changelog', { cache: 'no-store' })
    if (!res.ok) return
    const data = (await res.json()) as ChangelogResponse
    if (!Array.isArray(data?.releases)) return
    const repoUrl = officialGithubMeta.value.url.replace(/\/$/, '')
    const parsed: UnifiedRelease[] = []
    data.releases.forEach((rel, index) => {
      if (!rel?.version || !Array.isArray(rel.entries) || !rel.entries.length) return
      const dateRaw = (rel.deployedAt || rel.builtAt || rel.entries[0]?.date || '').slice(0, 10)
      parsed.push({
        id: `server-${rel.id || rel.version}`,
        platform: 'server',
        version: rel.version.replace(/^v/i, ''),
        date: dateRaw,
        summary: [],
        items: rel.entries.map(entry => ({
          category: normalizeCategory(entry.category),
          title: entry.title,
          description: entry.description,
        })),
        releaseUrl: `${repoUrl}/releases/tag/server-v${rel.version.replace(/^v/i, '')}`,
        isLatest: index === 0,
      })
    })
    serverReleases.value = parsed
  } catch {
    // 匿名或离线浏览时静默跳过服务端动态日志，保持桌面端发布记录完整可读。
  }
}

onMounted(() => {
  void loadServerChangelog()
})
</script>

<template>
  <main class="yd-cl-page">
    <section class="yd-cl-hero">
      <span class="yd-cl-eyebrow">{{ isEn ? 'RELEASE LOG' : '发版记录' }}</span>
      <h1 class="yd-cl-title">{{ isEn ? 'Changelog' : '更新日志' }}</h1>
      <p class="yd-cl-lead">
        {{ isEn
          ? 'Updates for the OpsDeck desktop client and cloud server, listed in reverse chronological order.'
          : '云舵桌面端与服务端的发版记录，按时间倒序排列。' }}
      </p>
    </section>

    <div class="yd-cl-toolbar">
      <div class="yd-cl-filters" role="tablist" :aria-label="isEn ? 'Filter releases' : '筛选发版平台'">
        <button
          type="button"
          class="yd-cl-chip"
          :class="{ active: filter === 'all' }"
          role="tab"
          :aria-selected="filter === 'all'"
          @click="filter = 'all'"
        >
          <span>{{ isEn ? 'All' : '全部' }}</span>
          <em class="yd-cl-chip-num">{{ counts.all }}</em>
        </button>
        <button
          type="button"
          class="yd-cl-chip"
          :class="{ active: filter === 'desktop' }"
          role="tab"
          :aria-selected="filter === 'desktop'"
          @click="filter = 'desktop'"
        >
          <Icon name="monitor" :size="14" />
          <span>{{ isEn ? 'Desktop' : '桌面端' }}</span>
          <em class="yd-cl-chip-num">{{ counts.desktop }}</em>
        </button>
        <button
          type="button"
          class="yd-cl-chip"
          :class="{ active: filter === 'server' }"
          role="tab"
          :aria-selected="filter === 'server'"
          @click="filter = 'server'"
        >
          <Icon name="server" :size="14" />
          <span>{{ isEn ? 'Server' : '服务端' }}</span>
          <em class="yd-cl-chip-num">{{ counts.server }}</em>
        </button>
      </div>

      <a
        class="yd-cl-gh-btn"
        :href="githubReleasesUrl"
        target="_blank"
        rel="noopener noreferrer"
      >
        <Icon name="github" :size="15" />
        <span>GitHub Releases</span>
        <Icon name="external" :size="13" />
      </a>
    </div>

    <div v-if="filteredReleases.length" class="yd-cl-timeline">
      <article v-for="(rel, idx) in filteredReleases" :key="rel.id" class="yd-cl-entry" :class="{ 'is-latest': idx === 0 }">
        <aside class="yd-cl-meta">
          <div class="yd-cl-meta-sticky">
            <div class="yd-cl-ver-row">
              <a :href="rel.releaseUrl" target="_blank" rel="noopener noreferrer" class="yd-cl-version">v{{ rel.version }}</a>
              <span v-if="rel.isLatest" class="yd-cl-latest-badge">{{ isEn ? 'Latest' : '最新' }}</span>
            </div>
            <div class="yd-cl-platform-badge" :class="`is-${rel.platform}`">
              <Icon :name="rel.platform === 'desktop' ? 'monitor' : 'server'" :size="12" />
              <span>{{ rel.platform === 'desktop' ? (isEn ? 'Desktop' : '桌面端') : (isEn ? 'Server' : '服务端') }}</span>
            </div>
            <div v-if="rel.date" class="yd-cl-date">
              <Icon name="history" :size="13" />
              <span>{{ formatDisplayDate(rel.date) }}</span>
            </div>
          </div>
        </aside>

        <div class="yd-cl-axis" aria-hidden="true">
          <span class="yd-cl-dot" :class="{ 'is-latest': idx === 0 }"></span>
          <span v-if="idx < filteredReleases.length - 1" class="yd-cl-line"></span>
        </div>

        <div class="yd-cl-card">
          <div v-if="rel.summary.length" class="yd-cl-summary">
            <p v-for="(para, pIdx) in rel.summary" :key="pIdx">{{ para }}</p>
          </div>

          <ul class="yd-cl-items">
            <li v-for="(item, iIdx) in rel.items" :key="iIdx" class="yd-cl-item">
              <span class="yd-cl-item-dot" aria-hidden="true"></span>
              <div class="yd-cl-item-body">
                <span class="yd-cl-cat" :class="categoryMeta[item.category].className">
                  {{ categoryMeta[item.category].label }}
                </span>
                <strong class="yd-cl-item-title">{{ item.title }}</strong>
                <span v-if="item.description && item.description !== item.title" class="yd-cl-item-desc">
                  {{ item.description }}
                </span>
              </div>
            </li>
          </ul>
        </div>
      </article>
    </div>

    <div v-else class="yd-cl-empty">
      <Icon name="server" :size="28" />
      <p>{{ isEn ? 'No server release entries available yet. Visit GitHub Releases for the full archive.' : '当前暂无服务端发版记录，可前往 GitHub Releases 查看完整归档。' }}</p>
      <a class="yd-cl-gh-btn" :href="githubReleasesUrl" target="_blank" rel="noopener noreferrer">
        <Icon name="github" :size="15" />
        <span>GitHub Releases</span>
        <Icon name="external" :size="13" />
      </a>
    </div>
  </main>
</template>

<style scoped>
.yd-cl-page {
  position: relative;
  z-index: 1;
  width: min(var(--yd-page-max, 1320px), calc(100% - var(--yd-page-gutter, 24px) * 2));
  margin: 0 auto;
  padding: 132px 0 96px;
  box-sizing: border-box;
}

.yd-cl-hero {
  max-width: 720px;
  margin-bottom: 34px;
}

.yd-cl-eyebrow {
  display: inline-block;
  margin-bottom: 12px;
  font-size: 13px;
  font-weight: 700;
  letter-spacing: 0.06em;
  color: #f59e0b;
}

.yd-cl-title {
  margin: 0 0 14px;
  font-size: clamp(34px, 5vw, 52px);
  font-weight: 800;
  letter-spacing: -0.03em;
  line-height: 1.08;
  color: var(--text);
}

.yd-cl-lead {
  margin: 0;
  font-size: 17px;
  line-height: 1.65;
  color: var(--muted);
}

.yd-cl-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  margin-bottom: 42px;
}

.yd-cl-filters {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.yd-cl-chip {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  height: 36px;
  padding: 0 14px;
  border-radius: 999px;
  border: 1px solid var(--border);
  background: var(--card);
  color: var(--muted);
  font-size: 13.5px;
  font-weight: 500;
  cursor: pointer;
  backdrop-filter: blur(12px);
  transition: background 0.18s var(--ease), border-color 0.18s var(--ease), color 0.18s var(--ease);
}

.yd-cl-chip:hover {
  color: var(--text);
  background: var(--card-hover);
  border-color: var(--border-strong);
}

.yd-cl-chip.active {
  color: var(--bg);
  background: var(--text);
  border-color: transparent;
  font-weight: 600;
}

.yd-cl-chip-num {
  font-style: normal;
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  opacity: 0.72;
}

.yd-cl-gh-btn {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  height: 36px;
  padding: 0 14px;
  border-radius: 999px;
  border: 1px solid var(--border);
  background: var(--card);
  color: var(--text);
  text-decoration: none;
  font-size: 13px;
  font-weight: 500;
  backdrop-filter: blur(12px);
  transition: background 0.18s var(--ease), border-color 0.18s var(--ease);
}

.yd-cl-gh-btn:hover {
  background: var(--card-hover);
  border-color: var(--border-strong);
}

.yd-cl-timeline {
  display: flex;
  flex-direction: column;
}

.yd-cl-entry {
  display: grid;
  grid-template-columns: 200px 36px minmax(0, 1fr);
  gap: 0 12px;
  align-items: stretch;
  padding-bottom: 28px;
}

.yd-cl-meta {
  text-align: right;
  padding-top: 6px;
}

.yd-cl-meta-sticky {
  position: sticky;
  top: 100px;
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 9px;
}

.yd-cl-ver-row {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}

.yd-cl-version {
  font-size: 20px;
  font-weight: 800;
  letter-spacing: -0.02em;
  color: var(--text);
  text-decoration: none;
  font-variant-numeric: tabular-nums;
  transition: color 0.18s ease;
}

.yd-cl-version:hover {
  color: var(--accent);
}

.yd-cl-latest-badge {
  padding: 2px 7px;
  border-radius: 6px;
  font-size: 11px;
  font-weight: 700;
  background: rgba(245, 158, 11, 0.18);
  color: #f59e0b;
  border: 1px solid rgba(245, 158, 11, 0.35);
}

.yd-cl-platform-badge {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 3px 9px;
  border-radius: 999px;
  font-size: 12px;
  font-weight: 600;
  border: 1px solid color-mix(in srgb, var(--accent) 30%, transparent);
  background: color-mix(in srgb, var(--accent) 12%, transparent);
  color: var(--accent);
}

.yd-cl-platform-badge.is-server {
  border-color: color-mix(in srgb, var(--accent-2) 32%, transparent);
  background: color-mix(in srgb, var(--accent-2) 12%, transparent);
  color: var(--accent-2);
}

.yd-cl-date {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 12.5px;
  color: var(--muted);
  font-variant-numeric: tabular-nums;
}

.yd-cl-axis {
  position: relative;
  display: flex;
  flex-direction: column;
  align-items: center;
}

.yd-cl-dot {
  margin-top: 12px;
  width: 10px;
  height: 10px;
  border-radius: 999px;
  background: var(--card-hover);
  border: 2px solid var(--border-strong);
  z-index: 1;
  flex-shrink: 0;
}

.yd-cl-dot.is-latest {
  width: 12px;
  height: 12px;
  background: var(--bg);
  border-color: #f59e0b;
  box-shadow: 0 0 0 5px rgba(245, 158, 11, 0.16);
}

.yd-cl-line {
  flex: 1;
  width: 1px;
  margin-top: 8px;
  background: var(--border-strong);
  opacity: 0.7;
}

.yd-cl-card {
  padding: 24px 26px;
  border-radius: 20px;
  border: 1px solid var(--border);
  background: var(--card);
  backdrop-filter: blur(18px);
  -webkit-backdrop-filter: blur(18px);
  box-shadow: var(--shadow);
  transition: border-color 0.2s var(--ease), background 0.2s var(--ease);
}

.yd-cl-card:hover {
  border-color: var(--border-strong);
  background: var(--card-hover);
}

.yd-cl-summary {
  margin-bottom: 16px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.yd-cl-summary p {
  margin: 0;
  font-size: 14.5px;
  line-height: 1.7;
  color: var(--text);
}

.yd-cl-items {
  margin: 0;
  padding: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 11px;
}

.yd-cl-item {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  font-size: 14px;
  line-height: 1.68;
  color: var(--muted);
}

.yd-cl-item-dot {
  width: 5px;
  height: 5px;
  border-radius: 999px;
  background: var(--muted);
  opacity: 0.6;
  margin-top: 9px;
  flex-shrink: 0;
}

.yd-cl-item-body {
  min-width: 0;
}

.yd-cl-cat {
  display: inline-block;
  margin-right: 8px;
  padding: 1px 7px;
  border-radius: 6px;
  font-size: 11.5px;
  font-weight: 700;
  vertical-align: 1px;
}

.yd-cl-cat.is-feature {
  background: rgba(16, 185, 129, 0.14);
  color: #34d399;
}

.yd-cl-cat.is-fix {
  background: rgba(59, 130, 246, 0.14);
  color: #60a5fa;
}

.yd-cl-cat.is-performance {
  background: rgba(245, 158, 11, 0.14);
  color: #fbbf24;
}

.yd-cl-cat.is-breaking {
  background: rgba(239, 68, 68, 0.16);
  color: #f87171;
}

.yd-cl-cat.is-upgrade {
  background: rgba(139, 92, 246, 0.16);
  color: #a78bfa;
}

:global(.yd-shell[data-theme="light"]) .yd-cl-cat.is-feature { color: #059669; }
:global(.yd-shell[data-theme="light"]) .yd-cl-cat.is-fix { color: #2563eb; }
:global(.yd-shell[data-theme="light"]) .yd-cl-cat.is-performance { color: #d97706; }
:global(.yd-shell[data-theme="light"]) .yd-cl-cat.is-breaking { color: #dc2626; }
:global(.yd-shell[data-theme="light"]) .yd-cl-cat.is-upgrade { color: #7c3aed; }

.yd-cl-item-title {
  color: var(--text);
  font-weight: 650;
  margin-right: 6px;
}

.yd-cl-item-desc {
  color: var(--muted);
}

.yd-cl-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 14px;
  padding: 64px 24px;
  border-radius: 20px;
  border: 1px solid var(--border);
  background: var(--card);
  color: var(--muted);
  text-align: center;
}

.yd-cl-empty p {
  margin: 0;
  font-size: 14.5px;
}

@media (max-width: 900px) {
  .yd-cl-page {
    padding-top: 108px;
  }
  .yd-cl-entry {
    grid-template-columns: 1fr;
    gap: 10px;
    padding-bottom: 24px;
  }
  .yd-cl-meta {
    text-align: left;
    padding-top: 0;
  }
  .yd-cl-meta-sticky {
    position: static;
    flex-direction: row;
    flex-wrap: wrap;
    align-items: center;
    gap: 10px;
  }
  .yd-cl-axis {
    display: none;
  }
  .yd-cl-card {
    padding: 18px 18px;
  }
}
</style>
