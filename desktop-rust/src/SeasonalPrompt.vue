<script setup lang="ts">
// 作者：Lethe；创建日期：2026-12-24。
// 节日装扮顶部轻提示条（参考 WinShun SeasonalPrompt.qml）：
// 仅在 12 月 1–25 日未接受/未关闭（或活动期刚更新新版）时展示一次。
import Icon from './Icon.vue'

defineProps<{
  visible: boolean
  greeting: string
  subtitle: string
}>()

const emit = defineEmits<{
  'apply-full': [event: MouseEvent]
  'apply-decor': [event: MouseEvent]
  dismiss: []
}>()
</script>

<template>
  <Transition name="sp-slide">
    <aside
      v-if="visible"
      class="seasonal-prompt"
      role="status"
      aria-live="polite"
      aria-label="圣诞节日装扮提示"
    >
      <div class="sp-badge" aria-hidden="true">
        <img src="/seasonal/santa-hat.svg" alt="">
      </div>
      <div class="sp-copy">
        <strong>{{ greeting }}</strong>
        <small>{{ subtitle }}</small>
      </div>
      <div class="sp-actions">
        <button type="button" class="sp-btn-primary" @click="emit('apply-full', $event)">
          换上全套暖冬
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
  max-width: min(860px, calc(100vw - 32px));
  padding: 10px 12px 10px 14px;
  border-radius: 14px;
  border: 1px solid rgb(200 138 34 / .32);
  background: linear-gradient(155deg, rgb(255 251 243 / .95), rgb(248 236 218 / .92));
  color: #2a1c16;
  box-shadow: 0 14px 36px rgb(68 34 14 / .16), inset 0 1px 0 rgb(255 255 255 / .86);
  backdrop-filter: blur(14px) saturate(140%);
  -webkit-backdrop-filter: blur(14px) saturate(140%);
}
:global(:root[data-rust-theme=dark] .seasonal-prompt) {
  border-color: rgb(242 175 92 / .34);
  background: linear-gradient(155deg, rgb(42 30 25 / .96), rgb(29 21 18 / .94));
  color: #fbf1e6;
  box-shadow: 0 18px 46px rgb(0 0 0 / .48), inset 0 1px 0 rgb(255 222 176 / .12);
}
.sp-badge {
  width: 34px;
  height: 34px;
  border-radius: 10px;
  flex-shrink: 0;
  display: grid;
  place-items: center;
  background: rgb(182 43 38 / .10);
  border: 1px solid rgb(182 43 38 / .18);
}
:global(:root[data-rust-theme=dark] .sp-badge) {
  background: rgb(242 175 92 / .14);
  border-color: rgb(242 175 92 / .26);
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
  transition: background-color 140ms ease, border-color 140ms ease, transform 120ms ease;
}
.sp-btn-primary {
  border: 1px solid transparent;
  background: #265e42;
  color: #ffffff;
}
.sp-btn-primary:hover {
  background: #1d4a33;
}
:global(:root[data-rust-theme=dark] .sp-btn-primary) {
  background: #f2af5c;
  color: #22160f;
}
:global(:root[data-rust-theme=dark] .sp-btn-primary:hover) {
  background: #f5c46b;
}
.sp-btn-secondary {
  border: 1px solid rgb(138 96 62 / .26);
  background: rgb(255 253 249 / .78);
  color: #3a261c;
}
.sp-btn-secondary:hover {
  background: rgb(246 232 212 / .9);
}
:global(:root[data-rust-theme=dark] .sp-btn-secondary) {
  border-color: rgb(235 184 108 / .24);
  background: rgb(255 226 196 / .08);
  color: #f5e6d6;
}
:global(:root[data-rust-theme=dark] .sp-btn-secondary:hover) {
  background: rgb(255 226 196 / .14);
}
.sp-btn-ghost {
  border: 0;
  background: transparent;
  color: #694f41;
  padding: 0 7px;
}
.sp-btn-ghost:hover {
  background: rgb(138 96 62 / .10);
  color: #2a1c16;
}
:global(:root[data-rust-theme=dark] .sp-btn-ghost) {
  color: #cbb5a3;
}
:global(:root[data-rust-theme=dark] .sp-btn-ghost:hover) {
  background: rgb(255 226 196 / .08);
  color: #fbf1e6;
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
}
.sp-close:hover {
  opacity: 1;
  background: rgb(138 96 62 / .12);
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
@media (max-width: 760px) {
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
