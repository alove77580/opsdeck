<!-- 作者：Lethe；创建日期：2026-12-13。 -->
<!-- 机械滚动数字（Odometer Roll）组件：数字位在 0-9 垂直轨道丝滑翻牌，非数字静态渲染，性能模式直接静态输出。 -->
<script setup lang="ts">
import { computed } from 'vue'
import { performanceMode } from './performanceMode'

const props = withDefaults(
  defineProps<{
    value: number | string
    prefix?: string
    suffix?: string
  }>(),
  {
    prefix: '',
    suffix: '',
  },
)

interface RollingToken {
  key: string
  isDigit: boolean
  char: string
  digit: number
}

const DIGITS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9] as const

const rawText = computed(() => String(props.value ?? ''))
const fullText = computed(() => `${props.prefix}${rawText.value}${props.suffix}`)

/** 逐字符拆分，数字位按从右向左索引绑定稳定 key，避免位数变化时跳闪 */
const tokens = computed<RollingToken[]>(() => {
  const chars = Array.from(rawText.value)
  const total = chars.length
  return chars.map((char, index) => {
    const rightIndex = total - 1 - index
    const code = char.charCodeAt(0)
    const isDigit = code >= 48 && code <= 57
    return {
      key: isDigit ? `d-${rightIndex}` : `s-${rightIndex}-${char}`,
      isDigit,
      char,
      digit: isDigit ? code - 48 : 0,
    }
  })
})
</script>

<template>
  <span class="rolling-number" :aria-label="fullText">
    <template v-if="performanceMode">
      <span class="rolling-static">{{ fullText }}</span>
    </template>
    <template v-else>
      <span v-if="prefix" class="rolling-affix" aria-hidden="true">{{ prefix }}</span>
      <span class="rolling-body" aria-hidden="true">
        <template v-for="token in tokens" :key="token.key">
          <span v-if="token.isDigit" class="rolling-digit-window">
            <span
              class="rolling-digit-track"
              :style="{ transform: `translate3d(0, -${token.digit * 10}%, 0)` }"
            >
              <span v-for="d in DIGITS" :key="d" class="rolling-digit-cell">{{ d }}</span>
            </span>
          </span>
          <span v-else class="rolling-char">{{ token.char }}</span>
        </template>
      </span>
      <span v-if="suffix" class="rolling-affix" aria-hidden="true">{{ suffix }}</span>
    </template>
  </span>
</template>

<style scoped>
.rolling-number {
  display: inline-flex;
  align-items: baseline;
  font-variant-numeric: tabular-nums;
  font-feature-settings: "tnum" 1;
  line-height: 1.15;
}

.rolling-static {
  display: inline;
}

.rolling-body {
  display: inline-flex;
  align-items: baseline;
}

.rolling-affix,
.rolling-char {
  display: inline-block;
  line-height: 1.15;
  white-space: pre;
}

.rolling-digit-window {
  display: inline-block;
  height: 1.15em;
  overflow: hidden;
  vertical-align: bottom;
}

.rolling-digit-track {
  display: flex;
  flex-direction: column;
  will-change: transform;
  transition: transform .56s cubic-bezier(.22, 1, .36, 1);
}

.rolling-digit-cell {
  display: flex;
  align-items: center;
  justify-content: center;
  height: 1.15em;
  line-height: 1.15;
}

@media (prefers-reduced-motion: reduce) {
  .rolling-digit-track {
    transition: none;
  }
}
</style>
