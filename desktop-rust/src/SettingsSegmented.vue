<script setup lang="ts" generic="T extends string | number">
import { ref, watch } from 'vue'
import { useMercuryIndicator } from './uiEffects'
// 作者：Lethe；创建日期：2026-12-22。
// 分段左右切换控件（参考 WinShun Segmented.qml）。
export interface SegmentedOption<V extends string | number = string> {
  value: V
  label: string
  title?: string
}

const props = defineProps<{
  modelValue: T
  options: Array<SegmentedOption<T>>
  disabled?: boolean
  size?: 'sm' | 'md'
  wrap?: boolean
  ariaLabel?: string
}>()

const emit = defineEmits<{
  'update:modelValue': [value: T]
  change: [value: T]
}>()
const track = ref<HTMLElement | null>(null)
const { style: sliderStyle, sync: syncSlider } = useMercuryIndicator(track, '[aria-checked="true"]')
watch(() => props.modelValue, syncSlider)
watch(() => props.options, syncSlider, { deep: true })

function select(value: T) {
  if (props.disabled || value === props.modelValue) return
  emit('update:modelValue', value)
  emit('change', value)
}
</script>

<template>
  <div
    ref="track"
    class="ws-seg mercury-tabs"
    :class="[`size-${size || 'md'}`, { wrap, disabled }]"
    role="radiogroup"
    :aria-label="ariaLabel"
  >
    <span class="mercury-pill" :style="sliderStyle" aria-hidden="true" />
    <button
      v-for="opt in options"
      :key="String(opt.value)"
      type="button"
      role="radio"
      class="ws-seg-btn"
      :class="{ active: modelValue === opt.value }"
      :aria-checked="modelValue === opt.value"
      :title="opt.title || opt.label"
      :disabled="disabled"
      @click.stop="select(opt.value)"
    >
      {{ opt.label }}
    </button>
  </div>
</template>

<style scoped>
.ws-seg {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 3px;
  border-radius: 9px;
  border: 1px solid var(--ws-seg-border, rgba(15, 23, 42, 0.1));
  background: var(--ws-seg-track, rgba(15, 23, 42, 0.055));
  flex-shrink: 0;
  max-width: 100%;
}
.ws-seg.wrap {
  flex-wrap: wrap;
}
.ws-seg.size-sm {
  padding: 2px;
  border-radius: 8px;
}
.ws-seg.disabled {
  opacity: 0.5;
  pointer-events: none;
}
.ws-seg-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 26px;
  padding: 0 11px;
  border: 1px solid transparent;
  border-radius: 6px;
  background: transparent;
  color: var(--glass-muted);
  font-size: 12px;
  font-weight: 500;
  line-height: 1;
  white-space: nowrap;
  cursor: pointer;
  transition: background-color 140ms ease, color 140ms ease, border-color 140ms ease, box-shadow 140ms ease;
}
.ws-seg.size-sm .ws-seg-btn {
  height: 22px;
  padding: 0 8px;
  font-size: 11px;
  border-radius: 6px;
}
.ws-seg-btn:hover:not(.active) {
  color: var(--glass-ink);
  background: var(--ws-seg-hover, rgba(15, 23, 42, 0.045));
}
.ws-seg-btn.active {
  background: var(--ws-seg-active-bg, #ffffff);
  color: var(--glass-ink);
  border-color: var(--ws-seg-active-border, rgba(15, 23, 42, 0.09));
  font-weight: 600;
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.08);
}
.ws-seg-btn:focus-visible {
  outline: none;
  box-shadow: 0 0 0 2px var(--glass-accent-ring);
}

:global(:root[data-rust-theme=dark] .ws-seg) {
  --ws-seg-border: rgba(255, 255, 255, 0.09);
  --ws-seg-track: rgba(255, 255, 255, 0.045);
  --ws-seg-hover: rgba(255, 255, 255, 0.06);
  --ws-seg-active-bg: rgba(255, 255, 255, 0.14);
  --ws-seg-active-border: rgba(255, 255, 255, 0.12);
}

:global(:root[data-rust-skin]:not([data-rust-skin=default]) .ws-seg) {
  --ws-seg-border: var(--border, rgba(15, 23, 42, 0.1));
  --ws-seg-track: var(--surface-2, rgba(15, 23, 42, 0.045));
  --ws-seg-hover: var(--surface-3, rgba(15, 23, 42, 0.06));
  --ws-seg-active-bg: var(--surface, #ffffff);
  --ws-seg-active-border: var(--border-strong, rgba(15, 23, 42, 0.14));
}
</style>
