<script lang="ts">
// 作者：Lethe；创建日期：2026-12-13。
// 全局命令面板条目契约：供桌面端与 Web 端统一注册页面跳转、服务器/站点/容器定位及快捷操作。
export interface CommandPaletteItem {
  id: string
  group: string
  title: string
  subtitle?: string
  keywords?: string
  icon?: string
  badge?: string
  tone?: 'default' | 'prod' | 'ok' | 'warn'
  shortcut?: string
  run: () => void | Promise<void>
}
</script>

<script setup lang="ts">
// 作者：Lethe；创建日期：2026-12-13。
import { computed, nextTick, onBeforeUnmount, ref, watch, type ComponentPublicInstance } from 'vue'
import Icon from './Icon.vue'
import './command-palette.css'

const props = defineProps<{
  open: boolean
  items: CommandPaletteItem[]
}>()

const emit = defineEmits<{
  close: []
}>()

interface PaletteGroup {
  name: string
  items: { item: CommandPaletteItem; flatIndex: number }[]
}

const query = ref('')
const activeIndex = ref(0)
const inputRef = ref<HTMLInputElement | null>(null)
const listRef = ref<HTMLElement | null>(null)
const itemEls = new Map<string, HTMLElement>()

// 磁吸高亮滑块状态
const highlightTop = ref(0)
const highlightHeight = ref(0)
const highlightVisible = ref(false)
const highlightAnimated = ref(false)

// 记录鼠标最后一次真实坐标，避免键盘滚动时静止光标误触发悬停切换
let lastPointerX = -1
let lastPointerY = -1
let rafId = 0

function normalizeText(value?: string): string {
  return (value || '').trim().toLowerCase()
}

// 有序子序列模糊匹配：输入 "fwq" 或 "prod-api" 等均可匹配目标文本
function isSubsequence(needle: string, haystack: string): boolean {
  let ni = 0
  for (let hi = 0; hi < haystack.length && ni < needle.length; hi += 1) {
    if (haystack[hi] === needle[ni]) ni += 1
  }
  return ni === needle.length
}

// 计算单条命令对查询词元的匹配得分，0 表示不匹配
function matchScore(item: CommandPaletteItem, tokens: string[]): number {
  const title = normalizeText(item.title)
  const subtitle = normalizeText(item.subtitle)
  const group = normalizeText(item.group)
  const keywords = normalizeText(item.keywords)
  const combined = `${title} ${subtitle} ${group} ${keywords}`

  let score = 0
  for (const token of tokens) {
    if (title === token) {
      score += 120
    } else if (title.startsWith(token)) {
      score += 90
    } else if (title.includes(token)) {
      score += 65
    } else if (subtitle.includes(token)) {
      score += 45
    } else if (keywords.includes(token) || group.includes(token)) {
      score += 35
    } else if (isSubsequence(token, title)) {
      score += 22
    } else if (isSubsequence(token, combined)) {
      score += 12
    } else {
      return 0
    }
  }
  return score
}

// 按组过滤并保持全局扁平索引连续，供键盘上下导航无缝跨组移动
const groupedResult = computed<{ groups: PaletteGroup[]; flat: CommandPaletteItem[] }>(() => {
  const tokens = normalizeText(query.value).split(/\s+/).filter(Boolean)
  const bucket = new Map<string, { item: CommandPaletteItem; score: number; order: number }[]>()

  props.items.forEach((item, order) => {
    const score = tokens.length ? matchScore(item, tokens) : 1
    if (score <= 0) return
    const groupName = item.group || '常用操作'
    const list = bucket.get(groupName)
    if (list) {
      list.push({ item, score, order })
    } else {
      bucket.set(groupName, [{ item, score, order }])
    }
  })

  const groups: PaletteGroup[] = []
  const flat: CommandPaletteItem[] = []

  bucket.forEach((entries, name) => {
    if (tokens.length) {
      entries.sort((a, b) => (b.score - a.score) || (a.order - b.order))
    }
    const mapped = entries.map((entry) => {
      const flatIndex = flat.length
      flat.push(entry.item)
      return { item: entry.item, flatIndex }
    })
    groups.push({ name, items: mapped })
  })

  return { groups, flat }
})

const activeItem = computed<CommandPaletteItem | null>(() => {
  return groupedResult.value.flat[activeIndex.value] || null
})

const highlightStyle = computed(() => ({
  transform: `translate3d(0, ${highlightTop.value}px, 0)`,
  height: `${highlightHeight.value}px`,
}))

function setItemEl(id: string, el: Element | ComponentPublicInstance | null) {
  if (el instanceof HTMLElement) {
    itemEls.set(id, el)
  } else {
    itemEls.delete(id)
  }
}

function updateHighlight(allowAnimate: boolean) {
  if (rafId) {
    cancelAnimationFrame(rafId)
    rafId = 0
  }
  rafId = requestAnimationFrame(() => {
    rafId = 0
    const current = activeItem.value
    if (!props.open || !current) {
      highlightVisible.value = false
      return
    }
    const el = itemEls.get(current.id)
    const listEl = listRef.value
    if (!el || !listEl) {
      highlightVisible.value = false
      return
    }
    const listRect = listEl.getBoundingClientRect()
    const itemRect = el.getBoundingClientRect()
    highlightAnimated.value = allowAnimate && highlightVisible.value
    highlightTop.value = itemRect.top - listRect.top + listEl.scrollTop
    highlightHeight.value = itemRect.height
    highlightVisible.value = true
  })
}

function scrollActiveIntoView() {
  const current = activeItem.value
  if (!current) return
  const el = itemEls.get(current.id)
  el?.scrollIntoView({ block: 'nearest' })
}

function handleClose() {
  emit('close')
}

function clearQuery() {
  query.value = ''
  activeIndex.value = 0
  nextTick(() => {
    inputRef.value?.focus()
    updateHighlight(false)
  })
}

function executeItem(item: CommandPaletteItem) {
  emit('close')
  void Promise.resolve(item.run()).catch(() => {
    // 交由各业务动作自身处理错误提示，避免面板关闭后产生未捕获 Promise 拒绝。
  })
}

function handlePointerMove(index: number, event: PointerEvent) {
  if (event.clientX === lastPointerX && event.clientY === lastPointerY) return
  lastPointerX = event.clientX
  lastPointerY = event.clientY
  if (activeIndex.value !== index) {
    activeIndex.value = index
  }
}

function moveActive(delta: number) {
  const total = groupedResult.value.flat.length
  if (!total) return
  activeIndex.value = (activeIndex.value + delta + total) % total
  nextTick(() => {
    scrollActiveIntoView()
    updateHighlight(true)
  })
}

function handleGlobalKeydown(event: KeyboardEvent) {
  if (!props.open) return
  if (event.isComposing) return

  if (event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    handleClose()
    return
  }

  if (event.key === 'ArrowDown') {
    event.preventDefault()
    event.stopPropagation()
    moveActive(1)
    return
  }

  if (event.key === 'ArrowUp') {
    event.preventDefault()
    event.stopPropagation()
    moveActive(-1)
    return
  }

  if (event.key === 'Enter') {
    const current = activeItem.value
    if (!current) return
    event.preventDefault()
    event.stopPropagation()
    executeItem(current)
  }
}

watch(
  () => props.open,
  (isOpen) => {
    if (isOpen) {
      query.value = ''
      activeIndex.value = 0
      highlightVisible.value = false
      highlightAnimated.value = false
      lastPointerX = -1
      lastPointerY = -1
      window.addEventListener('keydown', handleGlobalKeydown, true)
      nextTick(() => {
        if (listRef.value) listRef.value.scrollTop = 0
        inputRef.value?.focus()
        updateHighlight(false)
      })
    } else {
      window.removeEventListener('keydown', handleGlobalKeydown, true)
      highlightVisible.value = false
      highlightAnimated.value = false
    }
  },
  { immediate: true },
)

watch(query, () => {
  activeIndex.value = 0
  nextTick(() => {
    if (listRef.value) listRef.value.scrollTop = 0
    updateHighlight(true)
  })
})

watch(activeIndex, () => {
  nextTick(() => updateHighlight(true))
})

watch(
  () => groupedResult.value.flat.length,
  (len) => {
    if (len === 0) {
      activeIndex.value = 0
      highlightVisible.value = false
      return
    }
    if (activeIndex.value >= len) {
      activeIndex.value = len - 1
    }
    nextTick(() => updateHighlight(false))
  },
)

onBeforeUnmount(() => {
  window.removeEventListener('keydown', handleGlobalKeydown, true)
  if (rafId) {
    cancelAnimationFrame(rafId)
    rafId = 0
  }
})
</script>

<template>
  <Teleport to="body">
    <Transition name="cmdp-fade">
      <div
        v-if="open"
        class="cmdp-backdrop"
        role="dialog"
        aria-modal="true"
        aria-label="全局命令面板"
        @mousedown.self="handleClose"
      >
        <div class="cmdp-shell">
          <div class="cmdp-glow" aria-hidden="true"></div>
          <div class="cmdp-border" aria-hidden="true"></div>
          <div class="cmdp-surface">
            <!-- 顶部搜索栏 -->
            <div class="cmdp-header">
              <span class="cmdp-search-icon" aria-hidden="true">
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                  <circle cx="11" cy="11" r="7.2" />
                  <path d="M20 20l-3.8-3.8" />
                </svg>
              </span>
              <input
                ref="inputRef"
                v-model="query"
                class="cmdp-input"
                type="text"
                autocomplete="off"
                spellcheck="false"
                placeholder="搜索命令、页面、服务器、站点或容器…"
                aria-label="搜索命令"
              />
              <button
                v-if="query"
                type="button"
                class="cmdp-clear"
                title="清空输入"
                aria-label="清空输入"
                @click="clearQuery"
              >
                <Icon name="close" :size="13" />
              </button>
              <button
                type="button"
                class="cmdp-esc-btn"
                title="关闭命令面板"
                @click="handleClose"
              >
                ESC
              </button>
            </div>

            <!-- 分组结果列表 -->
            <div ref="listRef" class="cmdp-list" role="listbox" aria-label="命令列表">
              <!-- 弹性磁吸高亮滑块 -->
              <div
                class="cmdp-highlight"
                :class="{ visible: highlightVisible, animated: highlightAnimated }"
                :data-tone="activeItem?.tone || 'default'"
                :style="highlightStyle"
                aria-hidden="true"
              ></div>

              <template v-if="groupedResult.groups.length">
                <section
                  v-for="group in groupedResult.groups"
                  :key="group.name"
                  class="cmdp-group"
                >
                  <div class="cmdp-group-label">
                    <span>{{ group.name }}</span>
                    <span class="cmdp-group-count">{{ group.items.length }}</span>
                  </div>
                  <button
                    v-for="entry in group.items"
                    :key="entry.item.id"
                    :ref="(el) => setItemEl(entry.item.id, el)"
                    type="button"
                    role="option"
                    :aria-selected="activeIndex === entry.flatIndex"
                    class="cmdp-item"
                    :class="[
                      entry.item.tone && entry.item.tone !== 'default' ? `tone-${entry.item.tone}` : '',
                      { active: activeIndex === entry.flatIndex },
                    ]"
                    @pointermove="handlePointerMove(entry.flatIndex, $event)"
                    @click="executeItem(entry.item)"
                  >
                    <span class="cmdp-item-icon">
                      <Icon :name="entry.item.icon || 'arrow'" :size="16" />
                    </span>
                    <span class="cmdp-item-body">
                      <span class="cmdp-item-title-row">
                        <span class="cmdp-item-title">{{ entry.item.title }}</span>
                      </span>
                      <span v-if="entry.item.subtitle" class="cmdp-item-subtitle">{{ entry.item.subtitle }}</span>
                    </span>
                    <span class="cmdp-item-meta">
                      <span
                        v-if="entry.item.badge"
                        class="cmdp-badge"
                        :class="entry.item.tone && entry.item.tone !== 'default' ? `tone-${entry.item.tone}` : ''"
                      >
                        {{ entry.item.badge }}
                      </span>
                      <kbd v-if="entry.item.shortcut" class="cmdp-shortcut">{{ entry.item.shortcut }}</kbd>
                      <span class="cmdp-enter-hint" aria-hidden="true">↵</span>
                    </span>
                  </button>
                </section>
              </template>

              <div v-else class="cmdp-empty">
                <span class="cmdp-empty-icon">
                  <Icon name="sparkles" :size="18" />
                </span>
                <div class="cmdp-empty-title">未找到匹配的命令</div>
                <div class="cmdp-empty-desc">尝试输入其他关键词、服务器名或分组名称</div>
              </div>
            </div>

            <!-- 底部极简快捷键提示 -->
            <div class="cmdp-footer">
              <div class="cmdp-hints">
                <span class="cmdp-hint"><kbd class="cmdp-kbd">↑↓</kbd>选择</span>
                <span class="cmdp-hint"><kbd class="cmdp-kbd">↵</kbd>执行</span>
                <span class="cmdp-hint"><kbd class="cmdp-kbd">ESC</kbd>关闭</span>
              </div>
              <span class="cmdp-count">共 {{ groupedResult.flat.length }} 项</span>
            </div>
          </div>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>
