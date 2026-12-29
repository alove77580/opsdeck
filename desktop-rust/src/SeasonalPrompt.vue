<script setup lang="ts">
// 作者：Lethe；创建日期：2026-12-24（2026-12-26 扩展为多节日顶部轻提示条）。
// 节日前 3 天自动展示对应节日的换肤提醒，支持换上全套主题、仅节日装扮或本季暂不。
import { computed } from 'vue'
import Icon from './Icon.vue'
import { getHolidayById } from './holidayRegistry'

const props = defineProps<{
  visible: boolean
  greeting: string
  subtitle: string
  holidayId?: string
}>()

const emit = defineEmits<{
  'apply-full': [event: MouseEvent]
  'apply-decor': [event: MouseEvent]
  dismiss: []
}>()

const holiday = computed(() => getHolidayById(props.holidayId || 'christmas'))
const badgeSrc = computed(() => holiday.value?.assets.badge || '/seasonal/santa-hat.svg')
const primaryLabel = computed(() => `换上${holiday.value?.shortName || '节日'}主题`)
const accentStyle = computed(() => {
  const h = holiday.value
  if (!h) return {}
  return {
    '--sp-accent': h.preview.lightAccent,
    '--sp-accent-dark': h.preview.darkAccent,
  } as Record<string, string>
})
</script>

<template>
  <Transition name="sp-slide">
    <aside
      v-if="visible"
      class="seasonal-prompt"
      :style="accentStyle"
      role="status"
      aria-live="polite"
      :aria-label="`${holiday?.name || '节日'}主题提示`"
    >
      <div class="sp-badge" aria-hidden="true">
        <img :src="badgeSrc" alt="" draggable="false">
      </div>
      <div class="sp-copy">
        <strong>{{ greeting }}</strong>
        <small>{{ subtitle }}</small>
      </div>
      <div class="sp-actions">
        <button type="button" class="sp-btn-primary" @click="emit('apply-full', $event)">
          {{ primaryLabel }}
        </button>
        <button type="button" class="sp-btn-secondary" @click="emit('apply-decor', $event)">
          仅节日装扮
        </button>
        <button type="button" class="sp-btn-ghost" @click="emit('dismiss')">
          暂不
        </button>
      </div>
      <button type="button" class="sp-close" title="本季不再提示" aria-label="本季不再提示" @click="emit('dismiss')">
        <Icon name="close" :size="13" />
      </button>
    </aside>
  </Transition>
</template>

<style scoped>
.seasonal-prompt {
  position: fixed;
  top: calc(var(--desktop-height, 44px) + 12px);
  left: 50%;
  transform: translateX(-50%);
  z-index: 160;
  display: flex;
  align-items: center;
  gap: 12px;
  width: max-content;
  max-width: min(880px, calc(100vw - 32px));
  padding: 10px 12px 10px 14px;
  border-radius: 14px;
  border: 1px solid color-mix(in srgb, var(--sp-accent, #265e42) 28%, transparent);
  background: linear-gradient(155deg, rgb(255 253 249 / .96), rgb(246 242 236 / .94));
  color: #201a16;
  box-shadow: 0 14px 36px rgb(24 18 14 / .16), inset 0 1px 0 rgb(255 255 255 / .88);
  backdrop-filter: blur(14px) saturate(140%);
  -webkit-backdrop-filter: blur(14px) saturate(140%);
}
:global(:root[data-rust-theme=dark] .seasonal-prompt) {
  border-color: color-mix(in srgb, var(--sp-accent-dark, #f2af5c) 34%, transparent);
  background: linear-gradient(155deg, rgb(32 28 28 / .96), rgb(22 19 20 / .95));
  color: #f6f1eb;
  box-shadow: 0 18px 46px rgb(0 0 0 / .48), inset 0 1px 0 rgb(255 255 255 / .08);
}
.sp-badge {
  width: 34px;
  height: 34px;
  border-radius: 10px;
  flex-shrink: 0;
  display: grid;
  place-items: center;
  background: color-mix(in srgb, var(--sp-accent, #265e42) 10%, transparent);
  border: 1px solid color-mix(in srgb, var(--sp-accent, #265e42) 22%, transparent);
}
:global(:root[data-rust-theme=dark] .sp-badge) {
  background: color-mix(in srgb, var(--sp-accent-dark, #f2af5c) 14%, transparent);
  border-color: color-mix(in srgb, var(--sp-accent-dark, #f2af5c) 26%, transparent);
}
.sp-badge img {
  width: 26px;
  height: 23px;
  display: block;
}
.sp-copy {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.sp-copy strong {
  font-size: 13px;
  font-weight: 600;
  line-height: 1.3;
  white-space: nowrap;
}
.sp-copy small {
  font-size: 11.5px;
  opacity: 0.78;
  line-height: 1.35;
}
.sp-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}
.sp-btn-primary,
.sp-btn-secondary,
.sp-btn-ghost {
  height: 28px;
  padding: 0 11px;
  border-radius: 8px;
  font-size: 12px;
  font-weight: 500;
  white-space: nowrap;
  cursor: pointer;
  transition: background-color 140ms ease, border-color 140ms ease, opacity 120ms ease;
}
.sp-btn-primary {
  border: 1px solid transparent;
  background: var(--sp-accent, #265e42);
  color: #ffffff;
}
.sp-btn-primary:hover {
  opacity: 0.9;
}
:global(:root[data-rust-theme=dark] .sp-btn-primary) {
  background: var(--sp-accent-dark, #f2af5c);
  color: #1c1410;
}
.sp-btn-secondary {
  border: 1px solid rgb(120 110 100 / .26);
  background: rgb(255 255 255 / .72);
  color: #2c2420;
}
.sp-btn-secondary:hover {
  background: rgb(242 238 232 / .9);
}
:global(:root[data-rust-theme=dark] .sp-btn-secondary) {
  border-color: rgb(255 255 255 / .18);
  background: rgb(255 255 255 / .08);
  color: #f3ece4;
}
:global(:root[data-rust-theme=dark] .sp-btn-secondary:hover) {
  background: rgb(255 255 255 / .14);
}
.sp-btn-ghost {
  border: 0;
  background: transparent;
  color: #635850;
  padding: 0 7px;
}
.sp-btn-ghost:hover {
  background: rgb(120 110 100 / .1);
  color: #201a16;
}
:global(:root[data-rust-theme=dark] .sp-btn-ghost) {
  color: #c2b8b0;
}
:global(:root[data-rust-theme=dark] .sp-btn-ghost:hover) {
  background: rgb(255 255 255 / .08);
  color: #ffffff;
}
.sp-close {
  width: 24px;
  height: 24px;
  border-radius: 6px;
  border: 0;
  background: transparent;
  color: inherit;
  opacity: 0.6;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  cursor: pointer;
}
.sp-close:hover {
  opacity: 1;
  background: rgb(120 110 100 / .12);
}
.sp-slide-enter-active,
.sp-slide-leave-active {
  transition: opacity 220ms ease, transform 260ms cubic-bezier(0.2, 0.8, 0.2, 1);
}
.sp-slide-enter-from,
.sp-slide-leave-to {
  opacity: 0;
  transform: translate(-50%, -12px);
}
@media (max-width: 780px) {
  .seasonal-prompt {
    flex-wrap: wrap;
    padding-right: 34px;
  }
  .sp-close {
    position: absolute;
    top: 8px;
    right: 8px;
  }
}
</style>
