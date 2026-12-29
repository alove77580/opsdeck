<script setup lang="ts">
// 作者：Lethe；创建日期：2026-12-13。
// 公共应用内炫彩流光提醒宿主组件：统一渲染所有轻量提示与富通知卡片，
// 支持多条堆叠、炫彩旋转流光边框、倒计时进度条、悬停暂停与手动关闭。
import Icon from './Icon.vue'
import { dismissNotice, pauseNotice, resumeNotice, useNoticeItems, type NoticeAction, type NoticeItem } from './noticeCenter'
import './aura-notice.css'

const props = withDefaults(defineProps<{
  offsetTop?: string
}>(), {
  offsetTop: '62px',
})

const items = useNoticeItems()

async function handleBodyClick(item: NoticeItem) {
  if (!item.onClick) return
  try {
    await item.onClick()
  } finally {
    dismissNotice(item.id)
  }
}

async function handleAction(item: NoticeItem, action: NoticeAction) {
  try {
    await action.run()
  } finally {
    if (action.dismissAfter !== false) dismissNotice(item.id)
  }
}
</script>

<template>
  <Teleport to="body">
    <div
      class="aura-notice-viewport"
      :style="{ '--aura-offset-top': props.offsetTop }"
      aria-live="polite"
      aria-label="应用内提醒通知"
    >
      <TransitionGroup name="aura-notice-stack" tag="div" class="aura-notice-list">
        <article
          v-for="item in items"
          :key="item.id"
          class="aura-notice"
          :class="[`tone-${item.tone}`, `kind-${item.kind}`, { clickable: !!item.onClick, paused: item.paused }]"
          :role="item.tone === 'error' ? 'alert' : 'status'"
          @mouseenter="pauseNotice(item.id)"
          @mouseleave="resumeNotice(item.id)"
          @focusin="pauseNotice(item.id)"
          @focusout="resumeNotice(item.id)"
        >
          <span class="aura-notice-border" aria-hidden="true"></span>
          <span class="aura-notice-glow" aria-hidden="true"></span>
          <div class="aura-notice-surface">
            <div class="aura-notice-main">
              <span class="aura-notice-icon" aria-hidden="true">
                <Icon :name="item.icon" :size="item.kind === 'inbox' ? 16 : 15" />
              </span>
              <component
                :is="item.onClick ? 'button' : 'div'"
                :type="item.onClick ? 'button' : undefined"
                class="aura-notice-copy"
                @click="item.onClick ? handleBodyClick(item) : undefined"
              >
                <small v-if="item.eyebrow" class="aura-notice-eyebrow">{{ item.eyebrow }}</small>
                <strong class="aura-notice-title">{{ item.title }}</strong>
                <p v-if="item.body" class="aura-notice-body">{{ item.body }}</p>
                <em v-if="item.hint" class="aura-notice-hint">{{ item.hint }}</em>
              </component>
              <button
                type="button"
                class="aura-notice-close"
                :title="item.kind === 'inbox' ? '关闭提醒（保持未读）' : '关闭提醒'"
                :aria-label="item.kind === 'inbox' ? '关闭提醒（保持未读）' : '关闭提醒'"
                @click.stop="dismissNotice(item.id)"
              >
                <Icon name="close" :size="14" />
              </button>
            </div>
            <div v-if="item.actions?.length" class="aura-notice-actions">
              <button
                v-for="action in item.actions"
                :key="action.label"
                type="button"
                class="aura-notice-action"
                :class="action.kind === 'primary' ? 'is-primary' : 'is-ghost'"
                @click.stop="handleAction(item, action)"
              >
                {{ action.label }}
              </button>
            </div>
            <div v-if="item.duration > 0" class="aura-notice-track" aria-hidden="true">
              <span
                :key="item.progressKey"
                class="aura-notice-progress"
                :style="{
                  animationDuration: `${item.duration}ms`,
                  animationPlayState: item.paused ? 'paused' : 'running',
                }"
              ></span>
            </div>
          </div>
        </article>
      </TransitionGroup>
    </div>
  </Teleport>
</template>
