<script setup lang="ts">
// 作者：Lethe；创建日期：2026-12-26。
// 官网多节日轻提示条：
// - auto_apply（默认）：节期内全站已自动换肤，提示访客可一键切回默认、切换其他节日或关闭提示；
// - prompt_only：仅提示访客是否换上当前节日主题。
import { computed } from 'vue'
import Icon from './Icon.vue'
import { getHolidayById } from './holidayRegistry'

const props = defineProps<{
  visible: boolean
  mode: 'auto_apply' | 'prompt_only'
  holidayId: string
  greeting: string
  endsAt: string
  dock?: 'top' | 'bottom'
}>()

const emit = defineEmits<{
  'apply-holiday': []
  'turn-off': []
  'open-picker': []
  dismiss: []
}>()

const holiday = computed(() => getHolidayById(props.holidayId || 'christmas'))
const badgeSrc = computed(() => holiday.value?.assets.badge || '/seasonal/santa-hat.svg')
const endText = computed(() => {
  if (!props.endsAt) return '节日结束后自动恢复默认外观'
  if (/^\d{4}-\d{2}-\d{2}/.test(props.endsAt)) {
    return `${props.endsAt.slice(0, 10)} 后自动恢复默认外观`
  }
  return '节日结束后自动恢复默认外观'
})
const accentStyle = computed(() => {
  const h = holiday.value
  if (!h) return {}
  return {
    '--osp-accent': h.preview.lightAccent,
    '--osp-accent-dark': h.preview.darkAccent,
  } as Record<string, string>
})
</script>

<template>
  <Transition name="osp-slide">
    <aside
      v-if="visible"
      class="yd-seasonal-prompt"
      :class="{ 'is-bottom': props.dock === 'bottom' }"
      :style="accentStyle"
      role="status"
      aria-live="polite"
      :aria-label="`${holiday?.name || '节日'}主题提示`"
    >
      <span class="osp-badge" aria-hidden="true">
        <img :src="badgeSrc" alt="" draggable="false">
      </span>

      <div class="osp-copy">
        <template v-if="mode === 'auto_apply'">
          <strong>已切换为「{{ holiday?.name || '节日' }} · {{ holiday?.themeLabel || '限时主题' }}」</strong>
          <small>{{ endText }}，你可随时切回默认或换选其他节日。</small>
        </template>
        <template v-else>
          <strong>{{ greeting || `临近${holiday?.name || '节日'}，要换上节日主题吗？` }}</strong>
          <small>{{ endText }}，默认皮肤随时可恢复。</small>
        </template>
      </div>

      <div class="osp-actions">
        <template v-if="mode === 'auto_apply'">
          <button type="button" class="osp-btn-secondary" @click="emit('open-picker')">切换主题</button>
          <button type="button" class="osp-btn-ghost" @click="emit('turn-off')">切回默认</button>
          <button type="button" class="osp-btn-primary" @click="emit('dismiss')">知道了</button>
        </template>
        <template v-else>
          <button type="button" class="osp-btn-primary" @click="emit('apply-holiday')">
            换上{{ holiday?.shortName || '节日' }}主题
          </button>
          <button type="button" class="osp-btn-ghost" @click="emit('dismiss')">暂不</button>
        </template>
      </div>

      <button type="button" class="osp-close" aria-label="关闭提示条" title="关闭提示条" @click="emit('dismiss')">
        <Icon name="close" :size="13" />
      </button>
    </aside>
  </Transition>
</template>

<style scoped>
.yd-seasonal-prompt {
  position: fixed;
  top: 76px;
  left: 50%;
  transform: translateX(-50%);
  z-index: 56;
  display: flex;
  align-items: center;
  gap: 11px;
  width: max-content;
  max-width: min(860px, calc(100vw - 24px));
  padding: 9px 10px 9px 12px;
  border-radius: 14px;
  border: 1px solid color-mix(in srgb, var(--osp-accent, #265e42) 28%, transparent);
  background: rgba(255, 253, 249, 0.94);
  color: #241b17;
  box-shadow: 0 14px 34px rgba(24, 18, 14, 0.16), inset 0 1px 0 rgba(255, 255, 255, 0.88);
  backdrop-filter: blur(14px) saturate(140%);
  -webkit-backdrop-filter: blur(14px) saturate(140%);
}
:global(.yd-shell[data-theme="dark"] .yd-seasonal-prompt) {
  border-color: color-mix(in srgb, var(--osp-accent-dark, #f2af5c) 34%, transparent);
  background: rgba(28, 23, 26, 0.94);
  color: #f6f1eb;
  box-shadow: 0 18px 44px rgba(0, 0, 0, 0.45), inset 0 1px 0 rgba(255, 255, 255, 0.08);
}
.osp-badge {
  width: 32px;
  height: 32px;
  border-radius: 9px;
  flex-shrink: 0;
  display: grid;
  place-items: center;
  background: color-mix(in srgb, var(--osp-accent, #265e42) 12%, transparent);
  border: 1px solid color-mix(in srgb, var(--osp-accent, #265e42) 24%, transparent);
}
:global(.yd-shell[data-theme="dark"] .osp-badge) {
  background: color-mix(in srgb, var(--osp-accent-dark, #f2af5c) 14%, transparent);
  border-color: color-mix(in srgb, var(--osp-accent-dark, #f2af5c) 26%, transparent);
}
.osp-badge img {
  width: 24px;
  height: 22px;
  display: block;
}
.osp-copy {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
}
.osp-copy strong {
  font-size: 13px;
  font-weight: 600;
  line-height: 1.3;
}
.osp-copy small {
  font-size: 11.5px;
  opacity: 0.78;
  line-height: 1.35;
}
.osp-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}
.osp-btn-primary,
.osp-btn-secondary,
.osp-btn-ghost {
  height: 28px;
  padding: 0 11px;
  border-radius: 8px;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  white-space: nowrap;
  transition: opacity 0.16s ease, background-color 0.16s ease, transform 0.16s ease;
}
.osp-btn-primary {
  border: 0;
  background: var(--osp-accent, #265e42);
  color: #ffffff;
}
:global(.yd-shell[data-theme="dark"] .osp-btn-primary) {
  background: var(--osp-accent-dark, #f2af5c);
  color: #1c1512;
}
.osp-btn-secondary {
  border: 1px solid color-mix(in srgb, var(--osp-accent, #265e42) 32%, transparent);
  background: color-mix(in srgb, var(--osp-accent, #265e42) 10%, transparent);
  color: inherit;
}
:global(.yd-shell[data-theme="dark"] .osp-btn-secondary) {
  border-color: color-mix(in srgb, var(--osp-accent-dark, #f2af5c) 34%, transparent);
  background: color-mix(in srgb, var(--osp-accent-dark, #f2af5c) 12%, transparent);
}
.osp-btn-ghost {
  border: 1px solid rgba(15, 23, 42, 0.12);
  background: transparent;
  color: inherit;
  opacity: 0.85;
}
:global(.yd-shell[data-theme="dark"] .osp-btn-ghost) {
  border-color: rgba(255, 255, 255, 0.16);
}
.osp-btn-primary:hover,
.osp-btn-secondary:hover,
.osp-btn-ghost:hover {
  opacity: 0.92;
  transform: translateY(-0.5px);
}
.osp-close {
  width: 26px;
  height: 26px;
  border-radius: 7px;
  border: 0;
  background: transparent;
  color: inherit;
  opacity: 0.6;
  cursor: pointer;
  display: grid;
  place-items: center;
  flex-shrink: 0;
}
.osp-close:hover {
  opacity: 1;
  background: rgba(127, 127, 127, 0.14);
}
.yd-seasonal-prompt.is-bottom {
  top: auto;
  bottom: 20px;
}
.osp-slide-enter-active,
.osp-slide-leave-active {
  transition: opacity 0.22s ease, transform 0.22s ease;
}
.osp-slide-enter-from,
.osp-slide-leave-to {
  opacity: 0;
  transform: translate(-50%, -10px);
}
.yd-seasonal-prompt.is-bottom.osp-slide-enter-from,
.yd-seasonal-prompt.is-bottom.osp-slide-leave-to {
  transform: translate(-50%, 10px);
}
@media (max-width: 760px) {
  .yd-seasonal-prompt {
    top: auto;
    bottom: 14px;
    flex-wrap: wrap;
    padding: 9px 10px;
    gap: 8px;
  }
  .yd-seasonal-prompt.is-bottom {
    top: auto;
    bottom: 14px;
  }
  .yd-seasonal-prompt.osp-slide-enter-from,
  .yd-seasonal-prompt.osp-slide-leave-to {
    transform: translate(-50%, 10px);
  }
  .osp-copy {
    flex: 1;
  }
  .osp-actions {
    width: 100%;
    justify-content: flex-end;
  }
  .osp-close {
    position: absolute;
    top: 6px;
    right: 6px;
  }
}
</style>
