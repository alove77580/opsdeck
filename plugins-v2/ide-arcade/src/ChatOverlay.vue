<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import {
  MAX_CHAT_CHARS,
  MAX_CUSTOM_PHRASE_CHARS,
  MAX_CUSTOM_PHRASES,
  PLAYING_ROUND_QUOTA,
  type ChatKind,
  type ChatMessage
} from './chatEngine'
import {
  TAUNT_CATEGORIES,
  TAUNT_PRESETS,
  type TauntCategoryKey
} from './chatPresets'

const props = withDefaults(defineProps<{
  embedded?: boolean
  gameKey?: string
  channelLabel: string
  hintText?: string
  messages: ChatMessage[]
  danmakuItems: Array<{ id: string; fromName: string; text: string; kind: ChatKind; self?: boolean; ai?: boolean }>
  drawerOpen: boolean
  tauntOpen: boolean
  danmakuEnabled: boolean
  logStyle: boolean
  isPlayingRound: boolean
  quotaUsed: number
  tauntRemainMs: number
  textRemainMs: number
  customPhrases: string[]
}>(), {
  embedded: false,
  hintText: ''
})

const emit = defineEmits<{
  (e: 'send-text', text: string): void
  (e: 'send-taunt', payload: { text: string; quickId?: string; category: TauntCategoryKey | 'custom' }): void
  (e: 'add-custom', text: string): void
  (e: 'remove-custom', index: number): void
  (e: 'update:drawerOpen', value: boolean): void
  (e: 'update:tauntOpen', value: boolean): void
  (e: 'toggle-danmaku'): void
  (e: 'toggle-log-style'): void
  (e: 'open-lounge'): void
}>()

function defaultTabForGame(gameKey?: string): TauntCategoryKey {
  if (gameKey === 'doudizhu') return 'ddz'
  if (gameKey === 'xiangqi') return 'xq'
  return 'urge'
}

const activeCat = ref<TauntCategoryKey | 'custom'>(defaultTabForGame(props.gameKey))
const draftText = ref('')
const customDraft = ref('')
const chatInputRef = ref<HTMLInputElement | null>(null)
const customInputRef = ref<HTMLInputElement | null>(null)
const listRef = ref<HTMLDivElement | null>(null)

watch(
  () => props.gameKey,
  (nextGameKey, prevGameKey) => {
    if (nextGameKey !== prevGameKey) {
      activeCat.value = defaultTabForGame(nextGameKey)
    }
  }
)

const filteredPresets = computed(() => {
  if (activeCat.value === 'custom') return []
  return TAUNT_PRESETS.filter((item) => item.category === activeCat.value)
})

const tauntRemainSec = computed(() => Math.ceil(props.tauntRemainMs / 1000))
const textRemainSec = computed(() => Math.ceil(props.textRemainMs / 1000))
const quotaExhausted = computed(() => props.isPlayingRound && props.quotaUsed >= PLAYING_ROUND_QUOTA)
const canSendCustomMore = computed(() => props.customPhrases.length < MAX_CUSTOM_PHRASES)

function formatTime(ts: number): string {
  const d = new Date(ts)
  const hh = String(d.getHours()).padStart(2, '0')
  const mm = String(d.getMinutes()).padStart(2, '0')
  return `${hh}:${mm}`
}

function onChatKeydown(e: KeyboardEvent): void {
  // Esc 留给顶层 window 立即触发一键伪装，其余按键阻断冒泡以免误触坦克/贪吃蛇/泡泡堂等游戏控制。
  if (e.code === 'Escape' || e.key === 'Escape') {
    return
  }
  e.stopPropagation()
}

function submitText(): void {
  const val = draftText.value.trim()
  if (!val || props.textRemainMs > 0 || quotaExhausted.value) return
  emit('send-text', val)
  draftText.value = ''
}

function sendPreset(text: string, quickId: string, category: TauntCategoryKey): void {
  if (props.tauntRemainMs > 0 || quotaExhausted.value) return
  emit('send-taunt', { text, quickId, category })
  if (!props.embedded && props.tauntOpen) {
    emit('update:tauntOpen', false)
  }
}

function sendCustom(text: string): void {
  if (props.tauntRemainMs > 0 || quotaExhausted.value) return
  emit('send-taunt', { text, category: 'custom' })
  if (!props.embedded && props.tauntOpen) {
    emit('update:tauntOpen', false)
  }
}

function submitCustomPhrase(): void {
  const val = customDraft.value.trim()
  if (!val || !canSendCustomMore.value) return
  emit('add-custom', val)
  customDraft.value = ''
}

function blurInputs(): void {
  chatInputRef.value?.blur()
  customInputRef.value?.blur()
}

function scrollToBottom(): void {
  const el = listRef.value
  if (!el) return
  el.scrollTop = el.scrollHeight
}

watch(
  () => props.messages.length,
  () => {
    const el = listRef.value
    const nearBottom = !el || el.scrollHeight - el.scrollTop - el.clientHeight < 120
    if (nearBottom || props.embedded) {
      void nextTick(() => scrollToBottom())
    }
  }
)

watch(
  () => props.drawerOpen,
  (open) => {
    if (open) {
      void nextTick(() => scrollToBottom())
    }
  }
)

defineExpose({ blurInputs })
</script>

<template>
  <!-- 嵌入式：开发研讨室（6 人闲聊大厅） -->
  <div v-if="embedded" class="chat-embedded chat-overlay-root" @keydown="onChatKeydown">
    <div class="chat-head">
      <div class="chat-head-left">
        <span class="chat-head-title">{{ channelLabel }}</span>
        <span v-if="isPlayingRound" class="chat-quota-pill">本局 {{ quotaUsed }}/{{ PLAYING_ROUND_QUOTA }}</span>
      </div>
      <div class="chat-head-actions">
        <button
          type="button"
          class="chat-mini-btn"
          :class="{ active: logStyle }"
          title="同步以日志格式显示在底部终端面板"
          @click="emit('toggle-log-style')"
        >
          {{ logStyle ? '日志风✓' : '日志风' }}
        </button>
        <button
          type="button"
          class="chat-mini-btn"
          :class="{ active: danmakuEnabled }"
          title="开关顶部弹幕气泡"
          @click="emit('toggle-danmaku')"
        >
          {{ danmakuEnabled ? '弹幕开' : '弹幕关' }}
        </button>
      </div>
    </div>

    <div ref="listRef" class="chat-msg-list embedded-list">
      <div v-if="!messages.length" class="chat-empty">
        欢迎来到{{ channelLabel }}，点下方快捷语录或发句话暖暖场吧。
      </div>
      <div
        v-for="m in messages"
        :key="m.msgId"
        class="chat-msg-row"
        :class="{ 'is-self': m.self, 'is-ai': m.ai, 'is-taunt': m.kind === 'taunt' }"
      >
        <template v-if="logStyle">
          <span class="chat-log-line">
            <em class="chat-log-lvl">[{{ m.kind === 'taunt' ? 'WARN' : 'INFO' }}]</em>
            <em class="chat-log-src">{{ m.fromName }}:</em>
            {{ m.text }}
          </span>
        </template>
        <template v-else>
          <div class="chat-msg-meta">
            <span class="chat-msg-author">{{ m.self ? '我' : m.fromName }}</span>
            <span v-if="m.ai" class="chat-tag-ai">AI</span>
            <span v-if="m.kind === 'taunt'" class="chat-tag-taunt">挑衅</span>
            <span class="chat-msg-time">{{ formatTime(m.ts) }}</span>
          </div>
          <div class="chat-msg-bubble">{{ m.text }}</div>
        </template>
      </div>
    </div>

    <div class="chat-taunt-panel embedded-taunts">
      <div class="chat-cat-tabs">
        <button
          v-for="cat in TAUNT_CATEGORIES"
          :key="cat.key"
          type="button"
          class="chat-cat-tab"
          :class="{ active: activeCat === cat.key }"
          @click="activeCat = cat.key"
        >
          {{ cat.label }}
        </button>
        <button
          type="button"
          class="chat-cat-tab"
          :class="{ active: activeCat === 'custom' }"
          @click="activeCat = 'custom'"
        >
          自定义({{ customPhrases.length }})
        </button>
        <span v-if="tauntRemainSec > 0" class="chat-cd-badge">冷却 {{ tauntRemainSec }}s</span>
      </div>

      <div v-if="activeCat !== 'custom'" class="chat-preset-grid">
        <button
          v-for="preset in filteredPresets"
          :key="preset.quickId"
          type="button"
          class="chat-preset-chip"
          :disabled="tauntRemainMs > 0 || quotaExhausted"
          @click="sendPreset(preset.text, preset.quickId, preset.category)"
        >
          {{ preset.text }}
        </button>
      </div>

      <div v-else class="chat-custom-area">
        <div class="chat-preset-grid">
          <div v-for="(phrase, idx) in customPhrases" :key="`${idx}-${phrase}`" class="chat-custom-item">
            <button
              type="button"
              class="chat-preset-chip"
              :disabled="tauntRemainMs > 0 || quotaExhausted"
              @click="sendCustom(phrase)"
            >
              {{ phrase }}
            </button>
            <button
              type="button"
              class="chat-custom-del"
              title="删除自定义语录"
              @click="emit('remove-custom', idx)"
            >
              ×
            </button>
          </div>
          <div v-if="!customPhrases.length" class="chat-custom-empty">暂无自定义语录，最多添加 {{ MAX_CUSTOM_PHRASES }} 条。</div>
        </div>
        <form v-if="canSendCustomMore" class="chat-custom-form" @submit.prevent="submitCustomPhrase">
          <input
            ref="customInputRef"
            v-model="customDraft"
            type="text"
            class="chat-input"
            :maxlength="MAX_CUSTOM_PHRASE_CHARS"
            placeholder="新增常用挑衅（回车保存）…"
            autocomplete="off"
            @keydown="onChatKeydown"
          />
          <button type="submit" class="ide-btn chat-send-btn" :disabled="!customDraft.trim()">保存</button>
        </form>
      </div>
    </div>

    <form class="chat-input-bar" @submit.prevent="submitText">
      <input
        ref="chatInputRef"
        v-model="draftText"
        type="text"
        class="chat-input"
        :maxlength="MAX_CHAT_CHARS"
        :placeholder="quotaExhausted ? '本局消息已达上限' : '聊两句（Enter 发送，限 80 字）…'"
        :disabled="quotaExhausted"
        autocomplete="off"
        @keydown="onChatKeydown"
      />
      <button
        type="submit"
        class="ide-btn ide-btn-primary chat-send-btn"
        :disabled="!draftText.trim() || textRemainMs > 0 || quotaExhausted"
      >
        {{ textRemainSec > 0 ? `${textRemainSec}s` : '发送' }}
      </button>
    </form>
  </div>

  <!-- 悬浮覆盖层：全部游戏与房间大厅通用 -->
  <div v-else class="chat-overlay-root">
    <!-- 顶部弹幕气泡（点击穿透，不挡棋盘/牌桌） -->
    <div v-if="danmakuEnabled && danmakuItems.length" class="chat-danmaku-layer" aria-hidden="true">
      <div
        v-for="item in danmakuItems"
        :key="item.id"
        class="chat-danmaku-pill"
        :class="{ 'is-taunt': item.kind === 'taunt', 'is-self': item.self, 'is-ai': item.ai }"
      >
        <strong class="danmaku-name">{{ item.self ? '我' : item.fromName }}:</strong>
        <span>{{ item.text }}</span>
      </div>
    </div>

    <!-- 快捷挑衅弹出面板 -->
    <div v-if="tauntOpen" class="chat-popover chat-taunt-popover" @click.stop @keydown="onChatKeydown">
      <div class="chat-head">
        <div class="chat-head-left">
          <span class="chat-head-title">快捷挑衅</span>
          <span v-if="tauntRemainSec > 0" class="chat-cd-badge">{{ tauntRemainSec }}s</span>
          <span v-else-if="isPlayingRound" class="chat-quota-pill">{{ quotaUsed }}/{{ PLAYING_ROUND_QUOTA }}</span>
        </div>
        <button type="button" class="chat-close-btn" aria-label="关闭快捷挑衅" @click="emit('update:tauntOpen', false)">×</button>
      </div>

      <div class="chat-cat-tabs">
        <button
          v-for="cat in TAUNT_CATEGORIES"
          :key="cat.key"
          type="button"
          class="chat-cat-tab"
          :class="{ active: activeCat === cat.key }"
          @click="activeCat = cat.key"
        >
          {{ cat.label }}
        </button>
        <button
          type="button"
          class="chat-cat-tab"
          :class="{ active: activeCat === 'custom' }"
          @click="activeCat = 'custom'"
        >
          自定义
        </button>
      </div>

      <div v-if="activeCat !== 'custom'" class="chat-preset-grid compact-grid">
        <button
          v-for="preset in filteredPresets"
          :key="preset.quickId"
          type="button"
          class="chat-preset-chip"
          :disabled="tauntRemainMs > 0 || quotaExhausted"
          @click="sendPreset(preset.text, preset.quickId, preset.category)"
        >
          {{ preset.text }}
        </button>
      </div>

      <div v-else class="chat-custom-area">
        <div class="chat-preset-grid compact-grid">
          <div v-for="(phrase, idx) in customPhrases" :key="`${idx}-${phrase}`" class="chat-custom-item">
            <button
              type="button"
              class="chat-preset-chip"
              :disabled="tauntRemainMs > 0 || quotaExhausted"
              @click="sendCustom(phrase)"
            >
              {{ phrase }}
            </button>
            <button type="button" class="chat-custom-del" title="删除" @click="emit('remove-custom', idx)">×</button>
          </div>
          <div v-if="!customPhrases.length" class="chat-custom-empty">暂无自定义语录。</div>
        </div>
        <form v-if="canSendCustomMore" class="chat-custom-form" @submit.prevent="submitCustomPhrase">
          <input
            ref="customInputRef"
            v-model="customDraft"
            type="text"
            class="chat-input"
            :maxlength="MAX_CUSTOM_PHRASE_CHARS"
            placeholder="添加语录…"
            autocomplete="off"
            @keydown="onChatKeydown"
          />
          <button type="submit" class="ide-btn chat-send-btn" :disabled="!customDraft.trim()">存</button>
        </form>
      </div>
    </div>

    <!-- 可折叠聊天抽屉 -->
    <div v-if="drawerOpen" class="chat-popover chat-drawer" @click.stop @keydown="onChatKeydown">
      <div class="chat-head">
        <div class="chat-head-left">
          <span class="chat-head-title">{{ channelLabel }}</span>
          <span v-if="isPlayingRound" class="chat-quota-pill">{{ quotaUsed }}/{{ PLAYING_ROUND_QUOTA }}</span>
        </div>
        <div class="chat-head-actions">
          <button
            type="button"
            class="chat-mini-btn"
            :class="{ active: logStyle }"
            title="日志风伪装显示（同时写入底部终端）"
            @click="emit('toggle-log-style')"
          >
            {{ logStyle ? '日志✓' : '日志' }}
          </button>
          <button
            type="button"
            class="chat-mini-btn"
            :class="{ active: danmakuEnabled }"
            title="开关顶部飘屏弹幕"
            @click="emit('toggle-danmaku')"
          >
            {{ danmakuEnabled ? '弹幕' : '无弹' }}
          </button>
          <button type="button" class="chat-close-btn" aria-label="收起聊天" @click="emit('update:drawerOpen', false)">×</button>
        </div>
      </div>

      <div v-if="hintText" class="chat-solo-hint">
        <span>{{ hintText }}</span>
        <button type="button" class="chat-link-btn" @click="emit('open-lounge')">开研讨室</button>
      </div>

      <div ref="listRef" class="chat-msg-list drawer-list">
        <div v-if="!messages.length" class="chat-empty">
          暂无消息，点 ⚡ 发条挑衅试试？
        </div>
        <div
          v-for="m in messages"
          :key="m.msgId"
          class="chat-msg-row"
          :class="{ 'is-self': m.self, 'is-ai': m.ai, 'is-taunt': m.kind === 'taunt' }"
        >
          <template v-if="logStyle">
            <span class="chat-log-line">
              <em class="chat-log-lvl">[{{ m.kind === 'taunt' ? 'WARN' : 'INFO' }}]</em>
              <em class="chat-log-src">{{ m.fromName }}:</em>
              {{ m.text }}
            </span>
          </template>
          <template v-else>
            <div class="chat-msg-meta">
              <span class="chat-msg-author">{{ m.self ? '我' : m.fromName }}</span>
              <span v-if="m.ai" class="chat-tag-ai">AI</span>
              <span v-if="m.kind === 'taunt'" class="chat-tag-taunt">挑衅</span>
              <span class="chat-msg-time">{{ formatTime(m.ts) }}</span>
            </div>
            <div class="chat-msg-bubble">{{ m.text }}</div>
          </template>
        </div>
      </div>

      <form class="chat-input-bar" @submit.prevent="submitText">
        <input
          ref="chatInputRef"
          v-model="draftText"
          type="text"
          class="chat-input"
          :maxlength="MAX_CHAT_CHARS"
          :placeholder="quotaExhausted ? '本局消息已达上限' : '回车发送（限 80 字）…'"
          :disabled="quotaExhausted"
          autocomplete="off"
          @keydown="onChatKeydown"
        />
        <button
          type="submit"
          class="ide-btn ide-btn-primary chat-send-btn"
          :disabled="!draftText.trim() || textRemainMs > 0 || quotaExhausted"
        >
          {{ textRemainSec > 0 ? `${textRemainSec}s` : '发送' }}
        </button>
      </form>
    </div>
  </div>
</template>

<style scoped>
.chat-overlay-root {
  pointer-events: none;
}

.chat-embedded {
  pointer-events: auto;
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-height: 0;
  flex: 1;
  background: var(--bg-sidebar);
  border: 1px solid var(--border);
  border-radius: 6px;
  padding: 10px;
}

.chat-danmaku-layer {
  position: absolute;
  top: 10px;
  left: 50%;
  transform: translateX(-50%);
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  max-width: min(82%, 520px);
  z-index: 40;
  pointer-events: none;
}

.chat-danmaku-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 5px 12px;
  border-radius: 999px;
  background: rgba(15, 23, 42, 0.8);
  border: 1px solid rgba(255, 255, 255, 0.16);
  color: #f8fafc;
  font-size: 12px;
  line-height: 1.3;
  box-shadow: 0 6px 18px rgba(0, 0, 0, 0.28);
  backdrop-filter: blur(8px);
  animation: chat-pill-in 0.22s ease-out;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.chat-danmaku-pill.is-taunt {
  background: rgba(180, 83, 9, 0.86);
  border-color: rgba(251, 191, 36, 0.48);
}

.chat-danmaku-pill.is-self {
  background: rgba(2, 132, 199, 0.82);
  border-color: rgba(125, 211, 252, 0.42);
}

.chat-danmaku-pill.is-ai {
  background: rgba(71, 85, 105, 0.86);
  border-color: rgba(148, 163, 184, 0.4);
}

.danmaku-name {
  font-weight: 700;
  opacity: 0.92;
  flex-shrink: 0;
}

@keyframes chat-pill-in {
  from {
    opacity: 0;
    transform: translateY(-6px) scale(0.96);
  }
  to {
    opacity: 1;
    transform: translateY(0) scale(1);
  }
}

.chat-popover {
  pointer-events: auto;
  position: absolute;
  top: 8px;
  right: 12px;
  z-index: 45;
  display: flex;
  flex-direction: column;
  gap: 8px;
  background: var(--bg-sidebar);
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 10px;
  box-shadow: 0 12px 32px rgba(0, 0, 0, 0.34);
  color: var(--text-main);
}

.chat-drawer {
  width: 316px;
  max-height: calc(100% - 20px);
}

.chat-taunt-popover {
  width: 344px;
  max-width: calc(100% - 24px);
  max-height: calc(100% - 20px);
}

.chat-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding-bottom: 6px;
  border-bottom: 1px solid var(--border-subtle);
}

.chat-head-left {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.chat-head-title {
  font-size: 12px;
  font-weight: 700;
  color: var(--text-main);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.chat-head-actions {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}

.chat-quota-pill,
.chat-cd-badge {
  font-size: 10px;
  padding: 1px 6px;
  border-radius: 999px;
  border: 1px solid var(--border);
  color: var(--text-muted);
  white-space: nowrap;
}

.chat-cd-badge {
  color: #f59e0b;
  border-color: rgba(245, 158, 11, 0.45);
}

.chat-mini-btn {
  padding: 2px 6px;
  border: 1px solid var(--border);
  border-radius: 4px;
  background: transparent;
  color: var(--text-muted);
  font-size: 10px;
  cursor: pointer;
}

.chat-mini-btn.active {
  border-color: var(--status-blue);
  color: var(--text-main);
  background: rgba(0, 122, 204, 0.16);
}

.chat-close-btn {
  width: 20px;
  height: 20px;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--text-muted);
  font-size: 15px;
  line-height: 1;
  cursor: pointer;
}

.chat-close-btn:hover {
  background: rgba(148, 163, 184, 0.18);
  color: var(--text-main);
}

.chat-solo-hint {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding: 5px 8px;
  border-radius: 4px;
  background: rgba(0, 122, 204, 0.1);
  border: 1px solid rgba(0, 122, 204, 0.24);
  font-size: 11px;
  color: var(--text-muted);
}

.chat-link-btn {
  border: 0;
  background: transparent;
  color: var(--tok-blue);
  font-size: 11px;
  font-weight: 600;
  cursor: pointer;
  white-space: nowrap;
}

.chat-msg-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
  overflow-y: auto;
  padding: 4px 2px;
  user-select: text;
}

.drawer-list {
  height: 240px;
}

.embedded-list {
  flex: 1;
  min-height: 150px;
  max-height: 300px;
}

.chat-empty {
  font-size: 11px;
  color: var(--text-muted);
  text-align: center;
  padding: 20px 8px;
}

.chat-msg-row {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 2px;
}

.chat-msg-row.is-self {
  align-items: flex-end;
}

.chat-msg-meta {
  display: flex;
  align-items: center;
  gap: 4px;
  font-size: 10px;
  color: var(--text-muted);
}

.chat-msg-author {
  font-weight: 600;
}

.chat-tag-ai,
.chat-tag-taunt {
  padding: 0 4px;
  border-radius: 3px;
  font-size: 9px;
  background: rgba(148, 163, 184, 0.2);
}

.chat-tag-taunt {
  color: #f59e0b;
  background: rgba(245, 158, 11, 0.16);
}

.chat-msg-bubble {
  max-width: 90%;
  padding: 5px 9px;
  border-radius: 6px;
  background: var(--bg-editor);
  border: 1px solid var(--border-subtle);
  font-size: 12px;
  line-height: 1.4;
  word-break: break-word;
}

.chat-msg-row.is-self .chat-msg-bubble {
  background: rgba(0, 122, 204, 0.18);
  border-color: rgba(0, 122, 204, 0.35);
}

.chat-msg-row.is-taunt .chat-msg-bubble {
  border-color: rgba(245, 158, 11, 0.45);
}

.chat-log-line {
  font-size: 11px;
  line-height: 1.45;
  color: var(--text-main);
  word-break: break-word;
}

.chat-log-lvl {
  font-style: normal;
  color: var(--tok-type);
  margin-right: 4px;
}

.chat-msg-row.is-taunt .chat-log-lvl {
  color: var(--tok-warn);
}

.chat-log-src {
  font-style: normal;
  color: var(--tok-blue);
  margin-right: 4px;
}

.chat-taunt-panel {
  display: flex;
  flex-direction: column;
  gap: 6px;
  border-top: 1px solid var(--border-subtle);
  padding-top: 6px;
}

.chat-cat-tabs {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px;
}

.chat-cat-tab {
  padding: 2px 7px;
  border: 1px solid var(--border);
  border-radius: 999px;
  background: transparent;
  color: var(--text-muted);
  font-size: 11px;
  line-height: 1.4;
  white-space: nowrap;
  cursor: pointer;
}

.chat-cat-tab.active {
  border-color: var(--status-blue);
  color: var(--text-main);
  background: rgba(0, 122, 204, 0.16);
}

.chat-preset-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 5px;
}

.compact-grid {
  grid-template-columns: repeat(2, minmax(0, 1fr));
}

.chat-preset-chip {
  padding: 5px 8px;
  border: 1px solid var(--border);
  border-radius: 5px;
  background: var(--bg-editor);
  color: var(--text-main);
  font-size: 11px;
  text-align: left;
  cursor: pointer;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  transition: border-color 0.12s ease, background 0.12s ease;
}

.chat-preset-chip:hover:not(:disabled) {
  border-color: var(--status-blue);
  background: rgba(0, 122, 204, 0.14);
}

.chat-preset-chip:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.chat-custom-area {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.chat-custom-item {
  display: flex;
  align-items: stretch;
  gap: 2px;
  min-width: 0;
}

.chat-custom-item .chat-preset-chip {
  flex: 1;
  min-width: 0;
}

.chat-custom-del {
  width: 22px;
  flex-shrink: 0;
  border: 1px solid var(--border);
  border-radius: 5px;
  background: transparent;
  color: var(--text-muted);
  cursor: pointer;
}

.chat-custom-del:hover {
  color: #f87171;
  border-color: rgba(248, 113, 113, 0.45);
}

.chat-custom-empty {
  grid-column: 1 / -1;
  font-size: 11px;
  color: var(--text-muted);
  padding: 6px 2px;
}

.chat-custom-form,
.chat-input-bar {
  display: flex;
  align-items: center;
  gap: 6px;
}

.chat-input {
  flex: 1;
  min-width: 0;
  height: 28px;
  padding: 0 8px;
  border: 1px solid var(--border);
  border-radius: 4px;
  background: var(--bg-editor);
  color: var(--text-main);
  font-size: 12px;
  font-family: inherit;
  outline: none;
}

.chat-input:focus {
  border-color: var(--status-blue);
}

.chat-send-btn {
  height: 28px;
  padding: 0 10px;
  font-size: 11px;
  flex-shrink: 0;
}
</style>
