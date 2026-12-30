<script setup lang="ts">
// 作者：Lethe；创建日期：2026-12-20。
// 官网公告中心：导航栏小铃铛（默认加载前 10 条，滚动到底部自动加载后续）与首页未读公告弹窗（点击已读不再重复弹出）。
import { computed, onMounted, onUnmounted, ref } from 'vue'
import Icon from './Icon.vue'
import { locale } from './i18n'

interface AnnouncementItem {
  id: string
  title: string
  content: string
  category: string
  pinned?: boolean
  popup?: boolean
  published?: boolean
  createdBy?: string
  createdAt: string
  updatedAt?: string
}

const READ_STORAGE_KEY = 'opsdeck_read_announcements'
const PAGE_SIZE = 10

const open = ref(false)
const loading = ref(false)
const loadingMore = ref(false)
const error = ref('')
const items = ref<AnnouncementItem[]>([])
const total = ref(0)
const hasMore = ref(false)
const nextOffset = ref(0)
const popupItem = ref<AnnouncementItem | null>(null)
const readIds = ref<string[]>([])
const rootRef = ref<HTMLElement | null>(null)
const listRef = ref<HTMLElement | null>(null)

const isEn = computed(() => locale.value === 'en-US')

const categoryLabel = (cat: string) => {
  const zh: Record<string, string> = {
    info: '通知',
    update: '更新',
    activity: '活动',
    maintenance: '维护',
    important: '重要',
  }
  const en: Record<string, string> = {
    info: 'Notice',
    update: 'Update',
    activity: 'Event',
    maintenance: 'Maintenance',
    important: 'Important',
  }
  return (isEn.value ? en : zh)[cat] || (isEn.value ? 'Notice' : '通知')
}

const unreadCount = computed(() =>
  items.value.filter(it => !readIds.value.includes(it.id)).length
)

function loadReadIds() {
  try {
    const raw = localStorage.getItem(READ_STORAGE_KEY)
    const parsed = raw ? JSON.parse(raw) : []
    readIds.value = Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string') : []
  } catch {
    readIds.value = []
  }
}

function saveReadIds() {
  try {
    localStorage.setItem(READ_STORAGE_KEY, JSON.stringify(readIds.value.slice(-300)))
  } catch { /* 忽略本地存储受限异常 */ }
}

function markAsRead(id: string) {
  if (!id) return
  if (!readIds.value.includes(id)) {
    readIds.value = [...readIds.value, id]
    saveReadIds()
  }
}

function markAllVisibleRead() {
  let changed = false
  const next = [...readIds.value]
  for (const it of items.value) {
    if (!next.includes(it.id)) {
      next.push(it.id)
      changed = true
    }
  }
  if (changed) {
    readIds.value = next
    saveReadIds()
  }
}

function dismissPopupAsRead() {
  if (popupItem.value) {
    markAsRead(popupItem.value.id)
  }
  popupItem.value = null
}

function formatDate(raw?: string) {
  if (!raw) return ''
  const d = new Date(raw)
  return Number.isNaN(d.getTime()) ? raw : d.toLocaleString(locale.value)
}

let fetchGeneration = 0
async function fetchPage(reset = false) {
  if (!reset && (loadingMore.value || !hasMore.value)) return
  const generation = ++fetchGeneration
  if (reset) {
    loading.value = true
    loadingMore.value = false
    error.value = ''
    nextOffset.value = 0
  } else {
    loadingMore.value = true
  }
  try {
    const offset = reset ? 0 : nextOffset.value
    const res = await fetch(`/api/announcements?offset=${offset}&limit=${PAGE_SIZE}`, { cache: 'no-store' })
    const data = await res.json().catch(() => ({}))
    if (generation !== fetchGeneration) return
    if (!res.ok) throw new Error(data.error || '加载公告失败')
    const page: AnnouncementItem[] = Array.isArray(data.items) ? data.items : []
    if (reset) {
      items.value = page
    } else {
      const seen = new Set(items.value.map(it => it.id))
      items.value = [...items.value, ...page.filter(it => !seen.has(it.id))]
    }
    total.value = typeof data.total === 'number' ? data.total : items.value.length
    hasMore.value = Boolean(data.hasMore)
    nextOffset.value = typeof data.nextOffset === 'number' ? data.nextOffset : items.value.length
  } catch (e) {
    if (generation !== fetchGeneration) return
    error.value = (e as Error).message || '加载公告失败'
  } finally {
    if (generation === fetchGeneration) {
      loading.value = false
      loadingMore.value = false
    }
  }
}

async function checkLatestPopup() {
  try {
    const res = await fetch('/api/announcements/latest', { cache: 'no-store' })
    if (!res.ok) return
    const data = await res.json().catch(() => ({}))
    const latest: AnnouncementItem | null = data?.item || null
    if (latest && latest.id && latest.popup && !readIds.value.includes(latest.id)) {
      popupItem.value = latest
    }
  } catch { /* 静默忽略网络异常 */ }
}

function togglePanel() {
  open.value = !open.value
  if (open.value) {
    void fetchPage(true)
  }
}

function onListScroll() {
  const el = listRef.value
  if (!el || loadingMore.value || !hasMore.value) return
  if (el.scrollTop + el.clientHeight >= el.scrollHeight - 48) {
    void fetchPage(false)
  }
}

function onDocClick(e: MouseEvent) {
  const target = e.target as Node | null
  if (open.value && rootRef.value && target && !rootRef.value.contains(target)) {
    open.value = false
  }
}

function onEsc(e: KeyboardEvent) {
  if (e.key === 'Escape' && open.value) open.value = false
}

onMounted(() => {
  loadReadIds()
  void fetchPage(true)
  void checkLatestPopup()
  document.addEventListener('click', onDocClick)
  window.addEventListener('keydown', onEsc)
})

onUnmounted(() => {
  document.removeEventListener('click', onDocClick)
  window.removeEventListener('keydown', onEsc)
})
</script>

<template>
  <div ref="rootRef" class="yd-bell-wrap">
    <button
      type="button"
      class="yd-bell-btn"
      :class="{ open }"
      :aria-label="isEn ? 'Announcements' : '公告通知'"
      :title="isEn ? 'Announcements' : '公告通知'"
      @click.stop="togglePanel"
    >
      <Icon name="bell" :size="15" />
      <span v-if="unreadCount > 0" class="yd-bell-dot" aria-hidden="true"></span>
    </button>

    <div v-if="open" class="yd-bell-panel" role="dialog" :aria-label="isEn ? 'Announcements' : '公告列表'">
      <header class="yd-bell-head">
        <div>
          <strong>{{ isEn ? 'Announcements' : '官网公告' }}</strong>
          <small>{{ total }} {{ isEn ? 'total' : '条' }}</small>
        </div>
        <button v-if="unreadCount > 0" type="button" class="yd-bell-read-all" @click="markAllVisibleRead">
          {{ isEn ? 'Mark all read' : '全部已读' }}
        </button>
      </header>

      <div ref="listRef" class="yd-bell-list" @scroll="onListScroll">
        <div v-if="loading" class="yd-bell-state">{{ isEn ? 'Loading…' : '加载中…' }}</div>
        <div v-else-if="error" class="yd-bell-state yd-bell-error">{{ error }}</div>
        <div v-else-if="!items.length" class="yd-bell-state">{{ isEn ? 'No announcements yet.' : '暂无已发布的公告' }}</div>
        <template v-else>
          <article
            v-for="item in items"
            :key="item.id"
            class="yd-bell-item"
            :class="{ unread: !readIds.includes(item.id) }"
            @click="markAsRead(item.id)"
          >
            <div class="yd-bell-item-top">
              <span class="yd-bell-tag" :data-cat="item.category">{{ categoryLabel(item.category) }}</span>
              <span v-if="item.pinned" class="yd-bell-pin">{{ isEn ? 'Pinned' : '置顶' }}</span>
              <span v-if="!readIds.includes(item.id)" class="yd-bell-unread-dot"></span>
              <time>{{ formatDate(item.createdAt) }}</time>
            </div>
            <h4>{{ item.title }}</h4>
            <p>{{ item.content }}</p>
          </article>
          <div v-if="loadingMore" class="yd-bell-more">{{ isEn ? 'Loading more…' : '正在加载更多公告…' }}</div>
          <div v-else-if="hasMore" class="yd-bell-more">
            <button type="button" class="yd-bell-read-all" @click="fetchPage(false)">
              {{ isEn ? 'Load more' : '加载更多' }}
            </button>
          </div>
          <div v-else class="yd-bell-end">{{ isEn ? 'All announcements loaded' : '已加载全部公告' }}</div>
        </template>
      </div>
    </div>

    <!-- 首页未读公告弹窗 -->
    <Teleport to="body">
      <div v-if="popupItem" class="yd-ann-modal-backdrop" @click.self="dismissPopupAsRead">
        <div class="yd-ann-modal" role="dialog" aria-modal="true" :aria-label="popupItem.title">
          <div class="yd-ann-modal-head">
            <span class="yd-bell-tag" :data-cat="popupItem.category">{{ categoryLabel(popupItem.category) }}</span>
            <span v-if="popupItem.pinned" class="yd-bell-pin">{{ isEn ? 'Pinned' : '置顶' }}</span>
            <time>{{ formatDate(popupItem.createdAt) }}</time>
          </div>
          <h3>{{ popupItem.title }}</h3>
          <div class="yd-ann-modal-body">{{ popupItem.content }}</div>
          <div class="yd-ann-modal-actions">
            <button type="button" class="yd-ann-read-btn" @click="dismissPopupAsRead">
              {{ isEn ? 'Got it' : '已读，不再弹出' }}
            </button>
          </div>
        </div>
      </div>
    </Teleport>
  </div>
</template>

<style scoped>
.yd-bell-wrap {
  position: relative;
  display: inline-flex;
  align-items: center;
}
.yd-bell-btn {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  border-radius: 999px;
  border: 1px solid var(--border);
  background: var(--card);
  color: var(--text);
  cursor: pointer;
  transition: background 0.18s ease, border-color 0.18s ease, transform 0.18s ease;
}
.yd-bell-btn:hover,
.yd-bell-btn.open {
  background: var(--card-hover);
  border-color: var(--border-strong);
}
.yd-bell-dot {
  position: absolute;
  top: 5px;
  right: 6px;
  width: 7px;
  height: 7px;
  border-radius: 999px;
  background: #f43f5e;
  box-shadow: 0 0 0 2px var(--nav-bg);
}
.yd-bell-panel {
  position: fixed;
  top: 72px;
  right: max(16px, calc((100vw - var(--yd-page-max, 1320px)) / 2 + 16px));
  width: min(400px, calc(100vw - 24px));
  max-height: min(560px, calc(100vh - 104px));
  display: flex;
  flex-direction: column;
  border-radius: 18px;
  border: 1px solid var(--border-strong);
  background: rgba(16, 20, 30, 0.96);
  backdrop-filter: blur(22px);
  color: var(--text);
  box-shadow: 0 24px 60px rgba(0, 0, 0, 0.45);
  z-index: 2200;
  overflow: hidden;
}
@media (max-width: 640px) {
  .yd-bell-panel {
    top: 68px;
    left: 12px;
    right: 12px;
    width: auto;
    max-height: calc(100dvh - 96px);
  }
}
:global([data-theme="light"]) .yd-bell-panel {
  background: rgba(255, 255, 255, 0.96);
  box-shadow: 0 24px 60px rgba(20, 28, 48, 0.18);
}
.yd-bell-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 14px 16px;
  border-bottom: 1px solid var(--border);
}
.yd-bell-head div {
  display: flex;
  align-items: baseline;
  gap: 8px;
}
.yd-bell-head strong { font-size: 14px; font-weight: 600; }
.yd-bell-head small { font-size: 12px; color: var(--muted); }
.yd-bell-read-all {
  border: 0;
  background: transparent;
  color: var(--accent);
  font-size: 12px;
  cursor: pointer;
  padding: 4px 6px;
  border-radius: 8px;
}
.yd-bell-read-all:hover { background: var(--card-hover); }
.yd-bell-list {
  flex: 1;
  overflow-y: auto;
  padding: 10px 12px 14px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.yd-bell-item {
  padding: 12px;
  border-radius: 12px;
  border: 1px solid var(--border);
  background: var(--card);
  cursor: pointer;
  transition: border-color 0.18s ease, background 0.18s ease;
}
.yd-bell-item.unread {
  border-color: rgba(143, 179, 255, 0.42);
  background: rgba(143, 179, 255, 0.08);
}
.yd-bell-item:hover { background: var(--card-hover); }
.yd-bell-item-top {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-bottom: 6px;
  font-size: 11px;
  color: var(--muted);
}
.yd-bell-item-top time { margin-left: auto; }
.yd-bell-unread-dot {
  width: 6px;
  height: 6px;
  border-radius: 999px;
  background: #f43f5e;
}
.yd-bell-tag {
  display: inline-flex;
  align-items: center;
  padding: 2px 7px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 600;
  white-space: nowrap;
  flex-shrink: 0;
  background: rgba(143, 179, 255, 0.18);
  color: #8fb3ff;
}
.yd-bell-tag[data-cat="important"] { background: rgba(244, 63, 94, 0.18); color: #fb7185; }
.yd-bell-tag[data-cat="maintenance"] { background: rgba(245, 158, 11, 0.18); color: #fbbf24; }
.yd-bell-tag[data-cat="activity"] { background: rgba(16, 185, 129, 0.18); color: #34d399; }
.yd-bell-tag[data-cat="update"] { background: rgba(139, 92, 246, 0.18); color: #c4b5fd; }
.yd-bell-pin {
  font-size: 11px;
  padding: 2px 6px;
  border-radius: 999px;
  border: 1px solid var(--border);
  color: var(--muted);
}
.yd-bell-item h4 {
  margin: 0 0 4px;
  font-size: 13px;
  font-weight: 600;
  color: var(--text);
}
.yd-bell-item p {
  margin: 0;
  font-size: 12px;
  line-height: 1.55;
  color: var(--muted);
  white-space: pre-wrap;
  word-break: break-word;
}
.yd-bell-state,
.yd-bell-more,
.yd-bell-end {
  text-align: center;
  padding: 14px 8px;
  font-size: 12px;
  color: var(--muted);
}
.yd-bell-error { color: #fb7185; }

.yd-ann-modal-backdrop {
  position: fixed;
  inset: 0;
  z-index: 3000;
  background: rgba(6, 9, 15, 0.62);
  backdrop-filter: blur(8px);
  display: grid;
  place-items: center;
  padding: 20px;
}
.yd-ann-modal {
  width: min(520px, 100%);
  border-radius: 20px;
  border: 1px solid rgba(255, 255, 255, 0.16);
  background: #121723;
  color: #edf1f8;
  padding: 22px 24px 20px;
  box-shadow: 0 28px 80px rgba(0, 0, 0, 0.55);
}
.yd-ann-modal-head {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12px;
  color: #96a0b5;
  margin-bottom: 12px;
}
.yd-ann-modal-head time { margin-left: auto; }
.yd-ann-modal h3 {
  margin: 0 0 12px;
  font-size: 18px;
  line-height: 1.4;
}
.yd-ann-modal-body {
  max-height: 52vh;
  overflow-y: auto;
  font-size: 14px;
  line-height: 1.7;
  color: #c7d0e0;
  white-space: pre-wrap;
  word-break: break-word;
  padding-right: 4px;
}
.yd-ann-modal-actions {
  display: flex;
  justify-content: flex-end;
  margin-top: 20px;
}
.yd-ann-read-btn {
  border: 0;
  border-radius: 12px;
  padding: 10px 20px;
  font-size: 14px;
  font-weight: 600;
  color: #0d1220;
  background: linear-gradient(135deg, #8fb3ff, #b59cff);
  cursor: pointer;
}
.yd-ann-read-btn:hover { filter: brightness(1.06); }
</style>
