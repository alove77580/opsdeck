<script setup lang="ts">
// 作者：Lethe；创建日期：2026-12-31。
// 按需懒加载的背景配色选择器：仅接收已安装扩展包提供的 palettes 数据，不内置写死色板。
import { backgroundGradient, type BackgroundPalette } from './backgroundPalettes'

defineProps<{
  modelValue: string
  palettes: readonly BackgroundPalette[]
  disabled?: boolean
}>()
const emit = defineEmits<{ 'update:modelValue': [id: string] }>()
</script>

<template>
  <div v-if="palettes.length" class="background-palette-grid" role="group" aria-label="背景渐变">
    <button
      v-for="palette in palettes"
      :key="palette.id"
      type="button"
      class="background-palette-option"
      :class="{ selected: modelValue === palette.id }"
      :aria-pressed="modelValue === palette.id"
      :disabled="disabled"
      :style="{ background: 'transparent', boxShadow: 'none', borderRadius: '18px' }"
      @click="emit('update:modelValue', palette.id)"
    >
      <span
        class="background-palette-preview"
        :style="{ background: backgroundGradient(palette), '--background-inset': '46%' }"
        aria-hidden="true"
      >
        <span v-if="modelValue === palette.id" class="background-palette-check">✓</span>
      </span>
      <span class="background-palette-name">{{ palette.name }}</span>
      <span class="background-palette-swatches" aria-hidden="true">
        <i v-for="(color, index) in palette.colors" :key="index" :style="{ background: color }"></i>
      </span>
    </button>
  </div>
  <button
    type="button"
    class="desktop-secondary"
    :disabled="disabled || !modelValue"
    @click="emit('update:modelValue', '')"
  >
    恢复默认背景
  </button>
</template>

<style scoped>
.background-palette-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 16px; margin-bottom: 16px; }
.background-palette-option { display: flex; flex-direction: column; align-items: stretch; gap: 10px; padding: 8px; min-width: 0; text-align: left; color: var(--text-1); cursor: pointer; }
.background-palette-preview { position: relative; display: block; height: 86px; border-radius: 14px; border: 1px solid rgb(100 135 149 / .25); box-shadow: inset 0 1px 1px rgb(255 255 255 / .45); }
.selected .background-palette-preview { outline: 2px solid var(--glass-accent, var(--accent)); outline-offset: 3px; }
.background-palette-check { position: absolute; right: 8px; bottom: 8px; display: grid; place-items: center; width: 24px; height: 24px; border-radius: 50%; background: #203c46; color: white; font-size: 14px; }
.background-palette-name { font-size: 13px; font-weight: 600; line-height: 1.5; letter-spacing: .02em; }
.background-palette-swatches { display: flex; gap: 5px; }
.background-palette-swatches i { width: 14px; height: 14px; border-radius: 50%; border: 1px solid rgb(70 100 110 / .2); }
@media (max-width: 700px) { .background-palette-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
</style>
