<script setup lang="ts">
// 作者：Lethe；创建日期：2026-10-28。
import { computed } from 'vue'
const props = defineProps<{ text: string }>()
const escape = (value: string) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')
const inline = (value: string) => escape(value).replace(/`([^`]+)`/g, '<code>$1</code>').replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
// 模型内容始终先转义，只生成受控的排版标签，不允许原始 HTML、脚本或任意链接属性。
const html = computed(() => {
  const lines = props.text.replace(/\r\n/g, '\n').split('\n')
  const out: string[] = []
  const cells = (line: string) => line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(item => item.trim())
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!
    if (line.trim().startsWith('```')) {
      const code: string[] = []
      while (++i < lines.length && !lines[i]!.trim().startsWith('```')) code.push(lines[i]!)
      out.push('<pre><code>' + escape(code.join('\n')) + '</code></pre>')
    } else if (line.includes('|') && i + 1 < lines.length && /^\s*\|?\s*:?-{3,}/.test(lines[i + 1]!)) {
      const header = cells(line)
      i++
      const rows: string[] = []
      while (i + 1 < lines.length && lines[i + 1]!.includes('|') && lines[i + 1]!.trim()) rows.push('<tr>' + cells(lines[++i]!).map(cell => '<td>' + inline(cell) + '</td>').join('') + '</tr>')
      out.push('<div class="assistant-table"><table><thead><tr>' + header.map(cell => '<th>' + inline(cell) + '</th>').join('') + '</tr></thead><tbody>' + rows.join('') + '</tbody></table></div>')
    } else if (/^#{1,4}\s/.test(line)) out.push('<h4>' + inline(line.replace(/^#{1,4}\s+/, '')) + '</h4>')
    else if (/^\s*[-*]\s/.test(line)) out.push('<p class="assistant-bullet">' + inline(line.replace(/^\s*[-*]\s+/, '')) + '</p>')
    else if (line.trim()) out.push('<p>' + inline(line) + '</p>')
  }
  return out.join('')
})
</script>
<template><div class="assistant-markdown" v-html="html"></div></template>
<style scoped>
/* 2026-11-04 按重设计方案统一样式：颜色改用设计令牌，代码块与终端外壳同色。 */
.assistant-markdown{font-size:13px;line-height:1.7;overflow-wrap:anywhere}
.assistant-markdown :deep(p){margin:0 0 8px}
.assistant-markdown :deep(p:last-child){margin-bottom:0}
.assistant-markdown :deep(h4){font-size:14px;font-weight:600;margin:16px 0 8px;color:var(--text-1)}
.assistant-markdown :deep(h4:first-child){margin-top:0}
.assistant-markdown :deep(code){padding:0 4px;background:var(--surface-3);color:var(--text-1);border-radius:var(--radius);font:12px/1.6 var(--font-mono)}
.assistant-markdown :deep(pre){padding:12px;background:var(--shell);color:var(--shell-text);border-radius:var(--radius-lg);overflow-x:auto;white-space:pre;font:12px/1.6 var(--font-mono)}
.assistant-markdown :deep(pre code){background:none;color:inherit;padding:0}
.assistant-markdown :deep(.assistant-table){overflow-x:auto;margin:12px 0}
.assistant-markdown :deep(table){width:100%;border-collapse:collapse;font-size:12px}
.assistant-markdown :deep(th),.assistant-markdown :deep(td){padding:8px;height:auto;border:1px solid var(--border);text-align:left;position:static}
.assistant-markdown :deep(th){background:var(--surface-2);color:var(--text-2);font-weight:500}
.assistant-markdown :deep(.assistant-bullet){padding-left:12px;position:relative}
.assistant-markdown :deep(.assistant-bullet:before){content:'•';position:absolute;left:0;color:var(--text-3)}
</style>
