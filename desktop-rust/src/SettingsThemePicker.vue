<script setup lang="ts">
// 作者：Lethe；创建日期：2026-12-22。
// 可视化主题缩略预览卡片（参考 WinShun 外观设置主题卡片）。
defineProps<{
  modelValue: string
  christmas?: boolean
}>()

const emit = defineEmits<{
  'update:modelValue': [value: string]
}>()

const themes = [
  { value: 'system', label: '跟随系统' },
  { value: 'light', label: '浅色' },
  { value: 'dark', label: '深色' }
]
</script>

<template>
  <div class="ws-theme-grid" :class="{ 'is-christmas': christmas }" role="radiogroup" aria-label="外观主题">
    <button
      v-for="item in themes"
      :key="item.value"
      type="button"
      role="radio"
      class="ws-theme-option"
      :class="{ active: modelValue === item.value }"
      :aria-checked="modelValue === item.value"
      @click.stop="emit('update:modelValue', item.value)"
    >
      <div class="ws-theme-preview" :class="`mode-${item.value}`" aria-hidden="true">
        <div class="ws-tp-half ws-tp-light">
          <div class="ws-tp-bar"></div>
          <div class="ws-tp-row"><i></i><span></span></div>
          <div class="ws-tp-row short"><i></i><span></span></div>
          <div class="ws-tp-row mid"><i></i><span></span></div>
        </div>
        <div v-if="item.value === 'system'" class="ws-tp-half ws-tp-dark">
          <div class="ws-tp-bar"></div>
          <div class="ws-tp-row"><i></i><span></span></div>
          <div class="ws-tp-row short"><i></i><span></span></div>
          <div class="ws-tp-row mid"><i></i><span></span></div>
        </div>
        <span v-if="modelValue === item.value" class="ws-theme-check">
          <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12l5 5L20 7" /></svg>
        </span>
      </div>
      <div class="ws-theme-label">
        <span class="ws-theme-radio"></span>
        <span>{{ item.label }}</span>
      </div>
    </button>
  </div>
</template>

<style scoped>
.ws-theme-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 14px;
  width: 100%;
}
.ws-theme-option {
  display: flex;
  flex-direction: column;
  gap: 9px;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--glass-ink);
  cursor: pointer;
  text-align: left;
}
.ws-theme-preview {
  position: relative;
  width: 100%;
  aspect-ratio: 16 / 10;
  border-radius: 10px;
  overflow: hidden;
  border: 1.5px solid var(--ws-tp-border, rgba(15, 23, 42, 0.14));
  transition: border-color 140ms ease, transform 140ms ease, box-shadow 140ms ease;
}
.ws-theme-option:hover .ws-theme-preview {
  border-color: var(--ws-tp-border-hover, rgba(15, 23, 42, 0.28));
  transform: translateY(-1px);
}
.ws-theme-option.active .ws-theme-preview {
  border-color: var(--glass-accent);
  box-shadow: 0 0 0 2px var(--glass-accent-ring);
}
.ws-tp-half {
  position: absolute;
  inset: 0;
  padding: 12px 12px 10px;
  display: flex;
  flex-direction: column;
  gap: 7px;
}
.ws-tp-light {
  background: var(--skin-tp-light-bg, #f5f7fb);
}
.ws-tp-dark {
  background: var(--skin-tp-dark-bg, #1d1f26);
  clip-path: inset(0 0 0 50%);
}
.mode-dark .ws-tp-light {
  background: var(--skin-tp-dark-bg, #1d1f26);
}
.ws-tp-bar {
  height: 16px;
  border-radius: 5px;
  border: 1px solid var(--skin-tp-bar-light-border, rgba(15, 23, 42, 0.12));
  background: var(--skin-tp-bar-light, #ffffff);
}
.ws-tp-dark .ws-tp-bar,
.mode-dark .ws-tp-bar {
  border-color: var(--skin-tp-bar-dark-border, rgba(255, 255, 255, 0.12));
  background: var(--skin-tp-bar-dark, rgba(255, 255, 255, 0.08));
}
.ws-tp-row {
  display: flex;
  align-items: center;
  gap: 6px;
}
.ws-tp-row i {
  width: 8px;
  height: 8px;
  border-radius: 2px;
  background: var(--skin-tp-dot-light, rgba(15, 23, 42, 0.16));
  flex-shrink: 0;
}
.ws-tp-row span {
  height: 5px;
  width: 68%;
  border-radius: 99px;
  background: var(--skin-tp-line-light, rgba(15, 23, 42, 0.12));
}
.ws-tp-row.short span { width: 46%; }
.ws-tp-row.mid span { width: 58%; }
.ws-tp-dark .ws-tp-row i,
.mode-dark .ws-tp-row i {
  background: var(--skin-tp-dot-dark, rgba(255, 255, 255, 0.24));
}
.ws-tp-dark .ws-tp-row span,
.mode-dark .ws-tp-row span {
  background: var(--skin-tp-line-dark, rgba(255, 255, 255, 0.16));
}
.ws-theme-check {
  position: absolute;
  right: 7px;
  bottom: 7px;
  width: 19px;
  height: 19px;
  border-radius: 50%;
  background: var(--glass-accent);
  color: var(--accent-text, #ffffff);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  box-shadow: 0 2px 6px rgba(0, 0, 0, 0.25);
}
.ws-theme-label {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  font-size: 12.5px;
  color: var(--glass-muted);
  font-weight: 500;
}
.ws-theme-option.active .ws-theme-label {
  color: var(--glass-ink);
  font-weight: 600;
}
.ws-theme-radio {
  position: relative;
  width: 14px;
  height: 14px;
  border-radius: 50%;
  border: 1.5px solid var(--ws-radio-border, rgba(15, 23, 42, 0.32));
  flex-shrink: 0;
  transition: border-color 140ms ease, background-color 140ms ease;
}
.ws-theme-option.active .ws-theme-radio {
  border-color: var(--glass-accent);
  background: var(--glass-accent);
  box-shadow: inset 0 0 0 3px var(--ws-radio-inner, #ffffff);
}

:global(:root[data-rust-theme=dark] .ws-theme-option) {
  --ws-tp-border: rgba(255, 255, 255, 0.13);
  --ws-tp-border-hover: rgba(255, 255, 255, 0.26);
  --ws-radio-border: rgba(255, 255, 255, 0.38);
  --ws-radio-inner: #1d1f26;
}
.ws-theme-grid.is-christmas .ws-tp-light,
:global(:root[data-rust-skin=christmas]) .ws-theme-grid .ws-tp-light {
  background: linear-gradient(180deg, #fff8ea 0%, #f1dec4 100%);
}
.ws-theme-grid.is-christmas .ws-tp-dark,
.ws-theme-grid.is-christmas .mode-dark .ws-tp-light,
:global(:root[data-rust-skin=christmas]) .ws-theme-grid .ws-tp-dark,
:global(:root[data-rust-skin=christmas]) .ws-theme-grid .mode-dark .ws-tp-light {
  background: linear-gradient(180deg, #241915 0%, #160f0d 100%);
}
.ws-theme-grid.is-christmas .ws-tp-bar,
:global(:root[data-rust-skin=christmas]) .ws-theme-grid .ws-tp-bar {
  background: #fffdf9;
  border-color: rgba(168, 122, 82, 0.22);
}
.ws-theme-grid.is-christmas .ws-tp-dark .ws-tp-bar,
.ws-theme-grid.is-christmas .mode-dark .ws-tp-bar,
:global(:root[data-rust-skin=christmas]) .ws-theme-grid .ws-tp-dark .ws-tp-bar,
:global(:root[data-rust-skin=christmas]) .ws-theme-grid .mode-dark .ws-tp-bar {
  background: rgba(242, 175, 92, 0.14);
  border-color: rgba(235, 184, 108, 0.22);
}
.ws-theme-grid.is-christmas .ws-tp-row i,
:global(:root[data-rust-skin=christmas]) .ws-theme-grid .ws-tp-row i {
  background: rgba(38, 94, 66, 0.42);
}
.ws-theme-grid.is-christmas .ws-tp-dark .ws-tp-row i,
.ws-theme-grid.is-christmas .mode-dark .ws-tp-row i,
:global(:root[data-rust-skin=christmas]) .ws-theme-grid .ws-tp-dark .ws-tp-row i,
:global(:root[data-rust-skin=christmas]) .ws-theme-grid .mode-dark .ws-tp-row i {
  background: rgba(242, 175, 92, 0.46);
}
.ws-theme-grid.is-christmas .ws-tp-row span,
:global(:root[data-rust-skin=christmas]) .ws-theme-grid .ws-tp-row span {
  background: rgba(138, 96, 62, 0.18);
}
.ws-theme-grid.is-christmas .ws-tp-dark .ws-tp-row span,
.ws-theme-grid.is-christmas .mode-dark .ws-tp-row span,
:global(:root[data-rust-skin=christmas]) .ws-theme-grid .ws-tp-dark .ws-tp-row span,
:global(:root[data-rust-skin=christmas]) .ws-theme-grid .mode-dark .ws-tp-row span {
  background: rgba(255, 226, 196, 0.18);
}
:global(:root[data-rust-skin=christmas][data-rust-theme=dark] .ws-theme-option.active .ws-theme-check) {
  color: #22160f;
}
:global(:root[data-rust-skin=christmas][data-rust-theme=dark] .ws-theme-option.active .ws-theme-radio) {
  box-shadow: inset 0 0 0 3px #1b1412;
}
</style>
