<script setup lang="ts">
// 作者：Lethe；创建日期：2026-12-22。
// 紧凑型开关控件（参考 WinShun ToggleSwitch.qml）：右侧等宽“开 / 关”文字 + 40×20 胶囊轨道。
const props = defineProps<{
  modelValue: boolean
  disabled?: boolean
  ariaLabel?: string
}>()

const emit = defineEmits<{
  'update:modelValue': [value: boolean]
  change: [value: boolean]
}>()

function onToggle() {
  if (props.disabled) return
  const next = !props.modelValue
  emit('update:modelValue', next)
  emit('change', next)
}
</script>

<template>
  <button
    type="button"
    role="switch"
    class="ws-toggle"
    :class="{ checked: modelValue, disabled }"
    :aria-checked="modelValue"
    :aria-label="ariaLabel"
    :disabled="disabled"
    @click.stop="onToggle"
  >
    <span class="ws-toggle-word" aria-hidden="true">{{ modelValue ? '开' : '关' }}</span>
    <span class="ws-toggle-track" aria-hidden="true">
      <span class="ws-toggle-knob"></span>
    </span>
  </button>
</template>

<style scoped>
.ws-toggle {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--glass-ink);
  cursor: pointer;
  flex-shrink: 0;
  height: 30px;
  border-radius: 99px;
}
.ws-toggle:focus-visible {
  outline: none;
}
.ws-toggle:focus-visible .ws-toggle-track {
  box-shadow: 0 0 0 2px var(--glass-accent-ring);
}
.ws-toggle.disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
.ws-toggle-word {
  width: 1.2em;
  text-align: right;
  font-size: 12.5px;
  color: var(--glass-muted);
  transition: color 140ms ease;
  user-select: none;
}
.ws-toggle.checked .ws-toggle-word {
  color: var(--glass-ink);
  font-weight: 500;
}
.ws-toggle-track {
  position: relative;
  width: 40px;
  height: 20px;
  border-radius: 99px;
  background: var(--ws-toggle-off-bg, rgba(15, 23, 42, 0.14));
  border: 1px solid var(--ws-toggle-off-border, rgba(15, 23, 42, 0.22));
  transition: background-color 160ms ease, border-color 160ms ease, box-shadow 160ms ease;
}
.ws-toggle:hover:not(.disabled) .ws-toggle-track {
  border-color: var(--ws-toggle-hover-border, rgba(15, 23, 42, 0.34));
}
.ws-toggle.checked .ws-toggle-track {
  background: var(--glass-accent);
  border-color: var(--glass-accent);
}
.ws-toggle-knob {
  position: absolute;
  top: 2px;
  left: 2px;
  width: 14px;
  height: 14px;
  border-radius: 50%;
  background: #ffffff;
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.22);
  transition: transform 180ms cubic-bezier(0.22, 1, 0.36, 1), width 120ms ease;
}
.ws-toggle.checked .ws-toggle-knob {
  transform: translateX(20px);
}
.ws-toggle:active:not(.disabled) .ws-toggle-knob {
  width: 17px;
}
.ws-toggle.checked:active:not(.disabled) .ws-toggle-knob {
  transform: translateX(17px);
}

:global(:root[data-rust-theme=dark] .ws-toggle-track) {
  --ws-toggle-off-bg: rgba(255, 255, 255, 0.1);
  --ws-toggle-off-border: rgba(255, 255, 255, 0.24);
  --ws-toggle-hover-border: rgba(255, 255, 255, 0.38);
}
</style>
