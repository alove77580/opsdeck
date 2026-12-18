<script setup lang="ts">
// 作者：Lethe；创建日期：2026-10-16。
import { computed, nextTick, onUnmounted, ref, watch } from 'vue'
import { colorizeLogs } from './logColors'
import { limitLogText } from './logBuffer'
const props = defineProps<{ text: string; colored: boolean; connected: boolean }>()
const screen = ref<HTMLElement | null>(null)
const follow = ref(true)
const normalizedText = computed(() => props.text.replace(/\r\n?/g, '\n'))
const visibleText = computed(() => limitLogText(normalizedText.value, 64000, 1000))
const lines = computed(() => {
  // ANSI 标记密集时退化为同一行内的普通文本，限制样式节点总数。
  const result = colorizeLogs(visibleText.value, props.colored)
  let remaining = 4000
  for (let i = 0; i < result.length; i++) {
    const line = result[i]!
    const allowance = Math.min(64, remaining - (result.length - i - 1))
    if (line.parts.length > allowance) line.parts = [{ text: line.parts.map(part => part.text).join(''), style: {} }]
    remaining -= line.parts.length
  }
  return result
})
let frame: number | undefined
function trackScroll() {
  const element = screen.value
  if (element) follow.value = element.scrollHeight - element.clientHeight - element.scrollTop < 40
}
watch(visibleText, async () => {
  await nextTick()
  if (!screen.value || !follow.value || frame !== undefined) return
  frame = requestAnimationFrame(() => {
    frame = undefined
    if (screen.value && follow.value) screen.value.scrollTop = screen.value.scrollHeight
  })
}, { immediate: true })
onUnmounted(() => { if (frame !== undefined) cancelAnimationFrame(frame) })
</script>
<template>
  <p v-if="visibleText !== normalizedText" class="muted log-limit-hint">仅显示最近 1000 行，最多 6.4 万字符；完整日志请从服务器查看。</p>
  <pre ref="screen" class="log-screen color-log" tabindex="0" aria-label="容器日志" @scroll.passive="trackScroll"><template v-if="text"><span v-for="(line, i) in lines" :key="i" :class="['log-line', line.level && 'log-level-' + line.level]"><span v-for="(part, j) in line.parts" :key="j" :style="part.style">{{ part.text }}</span>{{ line.newline ? '\n' : '' }}</span></template><template v-else>{{ connected ? '等待日志输出；如果控制台无输出，可切换应用日志文件。' : '点击重新连接读取日志。' }}</template></pre>
</template>
<style scoped>
/* 2026-11-04 按重设计方案统一样式：底色与正文色跟随外壳令牌。
   日志级别色只在深色日志区使用，全局状态令牌是浅底用色，放在深底上对比度不足，故保留专用浅色值。 */
.color-log{color:var(--shell-text);contain:content;overflow-anchor:none}
.log-level-error{color:#ff9a9a}
.log-level-warn{color:#efd089}
.log-level-info{color:#9ac4f0}
.log-level-debug{color:var(--text-4)}
.log-level-trace{color:var(--text-4)}
</style>
