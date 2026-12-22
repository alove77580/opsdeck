<script setup lang="ts">
// 作者：Lethe；创建日期：2026-12-22。
// 分组卡片容器（参考 WinShun SettingsSection.qml + CardSurface.qml）。
import Icon from './Icon.vue'

defineProps<{
  title?: string
  icon?: string
  note?: string
  inset?: boolean
}>()
</script>

<template>
  <section class="ws-section" :class="{ 'is-inset': inset }">
    <div v-if="title || $slots.action" class="ws-section-head">
      <div class="ws-section-title">
        <Icon v-if="icon" :name="icon" :size="15" class="ws-section-icon" />
        <h4 v-if="title">{{ title }}</h4>
      </div>
      <div v-if="$slots.action" class="ws-section-action">
        <slot name="action" />
      </div>
    </div>
    <p v-if="note" class="ws-section-note">{{ note }}</p>
    <div class="ws-card" :class="{ inset }">
      <slot />
    </div>
  </section>
</template>

<style scoped>
.ws-section {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.ws-section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  min-height: 24px;
  padding: 0 2px;
}
.ws-section-title {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
}
.ws-section-icon {
  color: var(--glass-accent);
  flex-shrink: 0;
}
.ws-section-head h4 {
  margin: 0;
  font-size: 13px;
  font-weight: 600;
  color: var(--glass-ink);
  letter-spacing: -0.01em;
}
.ws-section-action {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}
.ws-section-note {
  margin: -2px 0 0;
  padding: 0 2px;
  font-size: 11.5px;
  line-height: 1.5;
  color: var(--glass-muted);
}
.ws-card {
  border-radius: 12px;
  border: 1px solid var(--ws-card-border, rgba(15, 23, 42, 0.09));
  background: var(--ws-card-bg, rgba(255, 255, 255, 0.56));
  overflow: hidden;
  transition: border-color 140ms ease, background-color 140ms ease;
}
/* 嵌套卡片仅保留 1px 描边、底色透明，避免玻璃层叠加发灰 */
.ws-card.inset {
  background: transparent;
  border-color: var(--ws-card-border-inset, rgba(15, 23, 42, 0.1));
}
:global(:root[data-rust-theme=dark] .ws-card) {
  --ws-card-border: rgba(255, 255, 255, 0.09);
  --ws-card-bg: rgba(255, 255, 255, 0.045);
}
:global(:root[data-rust-theme=dark] .ws-card.inset) {
  background: transparent;
  --ws-card-border-inset: rgba(255, 255, 255, 0.1);
}
</style>
