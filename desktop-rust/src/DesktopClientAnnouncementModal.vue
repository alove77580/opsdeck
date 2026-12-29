<script setup lang="ts">
// 客户端强制确认公告弹窗：无关闭按钮、禁止 Esc 与遮罩点击关闭，仅提供「已知晓」单按钮且确认后永久不再弹出。
import { computed, nextTick, onMounted, onUnmounted, ref } from 'vue'
import Icon from './Icon.vue'

export interface ClientAnnouncementItem {
  id: string
  title: string
  content: string
  category?: string
  createdAt?: string
}

const props = defineProps<{
  item: ClientAnnouncementItem
  busy?: boolean
  error?: string
}>()

const emit = defineEmits<{
  ack: []
}>()

const ackButtonRef = ref<HTMLButtonElement | null>(null)

const categoryMeta = computed(() => {
  switch ((props.item.category || '').toLowerCase()) {
    case 'important':
      return { label: '重要', cls: 'cat-important', icon: 'shield' }
    case 'maintenance':
      return { label: '维护', cls: 'cat-maintenance', icon: 'sliders' }
    case 'update':
      return { label: '更新', cls: 'cat-update', icon: 'sparkles' }
    case 'activity':
      return { label: '活动', cls: 'cat-activity', icon: 'bell' }
    default:
      return { label: '通知', cls: 'cat-info', icon: 'bell' }
  }
})

const formattedDate = computed(() => {
  const raw = props.item.createdAt
  if (!raw) return ''
  const date = new Date(raw)
  if (Number.isNaN(date.getTime())) return ''
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
})

function onKeydownCapture(event: KeyboardEvent) {
  if (event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    return
  }
  if (event.key === 'Tab') {
    event.preventDefault()
    ackButtonRef.value?.focus()
  }
}

onMounted(async () => {
  window.addEventListener('keydown', onKeydownCapture, true)
  await nextTick()
  ackButtonRef.value?.focus()
})

onUnmounted(() => {
  window.removeEventListener('keydown', onKeydownCapture, true)
})
</script>

<template>
  <div
    class="desktop-overlay client-announcement-overlay"
    role="alertdialog"
    aria-modal="true"
    aria-labelledby="client-announcement-title"
    aria-describedby="client-announcement-content"
  >
    <section class="client-announcement-modal">
      <header class="client-announcement-header">
        <span class="client-announcement-emblem" :class="categoryMeta.cls" aria-hidden="true">
          <Icon :name="categoryMeta.icon" :size="22" />
        </span>
        <div class="client-announcement-heading">
          <div class="client-announcement-meta">
            <span class="client-announcement-badge" :class="categoryMeta.cls">
              <i class="badge-dot" aria-hidden="true"></i>
              {{ categoryMeta.label }}
            </span>
            <time v-if="formattedDate" class="client-announcement-date">{{ formattedDate }}</time>
          </div>
          <h2 id="client-announcement-title">{{ item.title }}</h2>
        </div>
      </header>

      <div id="client-announcement-content" class="client-announcement-scroll">
        <p class="client-announcement-body">{{ item.content }}</p>
      </div>

      <footer class="client-announcement-footer">
        <p v-if="error" class="desktop-error client-announcement-error" role="alert">{{ error }}</p>
        <button
          ref="ackButtonRef"
          type="button"
          class="desktop-primary client-announcement-ack"
          :disabled="busy"
          @click="emit('ack')"
        >
          {{ busy ? '正在确认…' : '已知晓' }}
        </button>
      </footer>
    </section>
  </div>
</template>

<style scoped>
.client-announcement-overlay {
  z-index: 480;
  padding: 24px;
}

.client-announcement-modal {
  width: min(560px, calc(100vw - 40px));
  max-height: min(640px, calc(100vh - 64px));
  display: flex;
  flex-direction: column;
  border-radius: 18px;
  background: var(--surface-elevated, #22242c);
  border: 1px solid var(--glass-line, rgb(255 255 255 / 0.14));
  box-shadow: 0 28px 80px rgb(0 0 0 / 0.52);
  color: var(--glass-ink, #f1f5f9);
  overflow: hidden;
  backdrop-filter: blur(26px) saturate(140%);
}

:root[data-rust-theme='light'] .client-announcement-modal {
  background: rgb(252 253 255 / 0.96);
  border-color: rgb(15 23 42 / 0.12);
  box-shadow: 0 24px 64px rgb(15 23 42 / 0.2);
  color: #0f172a;
}

.client-announcement-header {
  display: flex;
  align-items: flex-start;
  gap: 14px;
  padding: 24px 26px 16px;
  flex-shrink: 0;
}

.client-announcement-emblem {
  width: 44px;
  height: 44px;
  border-radius: 12px;
  display: grid;
  place-items: center;
  flex-shrink: 0;
  border: 1px solid transparent;
}

.client-announcement-heading {
  min-width: 0;
  flex: 1;
}

.client-announcement-meta {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 6px;
  flex-wrap: wrap;
}

.client-announcement-badge {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 3px 10px;
  border-radius: 999px;
  font-size: 12px;
  font-weight: 600;
  line-height: 1.2;
  border: 1px solid transparent;
}

.badge-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: currentColor;
}

.cat-info {
  color: #60a5fa;
  background: rgb(59 130 246 / 0.14);
  border-color: rgb(96 165 250 / 0.26);
}
.cat-update {
  color: #34d399;
  background: rgb(16 185 129 / 0.14);
  border-color: rgb(52 211 153 / 0.24);
}
.cat-activity {
  color: #a78bfa;
  background: rgb(139 92 246 / 0.15);
  border-color: rgb(167 139 250 / 0.26);
}
.cat-maintenance {
  color: #fbbf24;
  background: rgb(245 158 11 / 0.14);
  border-color: rgb(251 191 36 / 0.26);
}
.cat-important {
  color: #f87171;
  background: rgb(239 68 68 / 0.14);
  border-color: rgb(248 113 113 / 0.28);
}

:root[data-rust-theme='light'] .cat-info { color: #2563eb; background: rgb(59 130 246 / 0.1); }
:root[data-rust-theme='light'] .cat-update { color: #059669; background: rgb(16 185 129 / 0.1); }
:root[data-rust-theme='light'] .cat-activity { color: #7c3aed; background: rgb(139 92 246 / 0.1); }
:root[data-rust-theme='light'] .cat-maintenance { color: #d97706; background: rgb(245 158 11 / 0.1); }
:root[data-rust-theme='light'] .cat-important { color: #dc2626; background: rgb(239 68 68 / 0.1); }

.client-announcement-date {
  font-size: 12.5px;
  color: var(--glass-muted, #94a3b8);
  font-variant-numeric: tabular-nums;
}

.client-announcement-heading h2 {
  margin: 0;
  font-size: 19px;
  font-weight: 700;
  line-height: 1.35;
  word-break: break-word;
}

.client-announcement-scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 4px 26px 22px;
  scrollbar-gutter: stable;
}

.client-announcement-body {
  margin: 0;
  font-size: 14px;
  line-height: 1.8;
  color: var(--glass-ink, #e2e8f0);
  white-space: pre-wrap;
  word-break: break-word;
}

:root[data-rust-theme='light'] .client-announcement-body {
  color: #334155;
}

.client-announcement-footer {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
  padding: 16px 26px 20px;
  border-top: 1px solid rgb(255 255 255 / 0.09);
  background: rgb(0 0 0 / 0.12);
  flex-shrink: 0;
}

:root[data-rust-theme='light'] .client-announcement-footer {
  border-top-color: rgb(15 23 42 / 0.08);
  background: rgb(15 23 42 / 0.025);
}

.client-announcement-error {
  margin: 0;
  width: 100%;
  text-align: center;
  font-size: 12.5px;
}

.client-announcement-ack {
  min-width: 160px;
  padding: 10px 28px;
  border-radius: 10px;
  font-weight: 600;
}
</style>
