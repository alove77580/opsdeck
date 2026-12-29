<script setup lang="ts">
// 作者：Lethe；创建日期：2026-11-09。
// Markdown 附件按原权限读取；渲染结果仅允许文档排版标签，不执行脚本、表单和外部嵌入。
import { computed, ref, watch } from 'vue'
import { marked } from 'marked'
import DOMPurify from 'dompurify'
import SpringModal from './SpringModal.vue'
import Icon from './Icon.vue'
import { openExternalUrl } from './desktopClient'
import { api } from './api'

const props = defineProps<{ attachment: { id: string; originalName: string } | null; open: boolean }>()
const emit = defineEmits<{ close: [] }>()
const content = ref('')
const loading = ref(false)
const error = ref('')
const source = ref(false)
const retry = ref(0)
const html = computed(() => DOMPurify.sanitize(marked.parse(content.value.replace(/^\uFEFF/, ''), { async: false, gfm: true }), {
  ALLOWED_TAGS: ['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'br', 'hr', 'strong', 'em', 'del', 'blockquote', 'ul', 'ol', 'li', 'pre', 'code', 'a', 'table', 'thead', 'tbody', 'tr', 'th', 'td'],
  ALLOWED_ATTR: ['href', 'title', 'align', 'start'],
  ALLOW_DATA_ATTR: false,
  ALLOW_ARIA_ATTR: false,
}))
watch([() => props.attachment?.id, () => props.open, retry], async (_, __, onCleanup) => {
  content.value = ''; error.value = ''; source.value = false
  if (!props.open || !props.attachment) { loading.value = false; return }
  const controller = new AbortController()
  onCleanup(() => controller.abort())
  loading.value = true
  try {
    const result = await api<{ content: string }>(`/api/work-attachments/${encodeURIComponent(props.attachment.id)}/preview`, { signal: controller.signal })
    if (!controller.signal.aborted) content.value = result.content
  } catch (e) { if (!controller.signal.aborted) error.value = (e as Error).message }
  finally { if (!controller.signal.aborted) loading.value = false }
}, { immediate: true })
function followLink(event: MouseEvent) {
  const link = (event.target as HTMLElement).closest('a')
  if (!link) return
  event.preventDefault()
  const href = link.getAttribute('href') || ''
  if (/^https?:\/\//i.test(href)) void openExternalUrl(href)
  else if (/^mailto:/i.test(href)) window.open(href, '_blank', 'noopener,noreferrer')
}
</script>

<template>
  <SpringModal :open="open" priority @close="emit('close')">
    <section class="modal large markdown-preview" aria-label="Markdown 附件预览">
      <div class="modal-heading"><h2>{{ attachment?.originalName }}</h2><button type="button" class="icon-button" aria-label="关闭文档预览" @click="emit('close')"><Icon name="close" /></button></div>
      <div class="preview-toolbar"><div class="pj-view-toggle" role="group" aria-label="文档展示方式"><button type="button" :aria-pressed="!source" @click="source = false">阅读</button><button type="button" :aria-pressed="source" @click="source = true">源码</button></div><a v-if="attachment" class="secondary" :href="`/api/work-attachments/${encodeURIComponent(attachment.id)}`" download>下载原文</a></div>
      <p v-if="loading" role="status" class="muted">正在读取文档…</p>
      <p v-else-if="error" role="alert" class="pj-error">{{ error }} <button type="button" class="text-button" @click="retry++">重试</button></p>
      <p v-else-if="!content" class="muted">文档内容为空</p>
      <pre v-else-if="source" class="markdown-source">{{ content }}</pre>
      <article v-else class="markdown-document" @click="followLink" v-html="html"></article>
    </section>
  </SpringModal>
</template>

<style scoped>
.markdown-preview{width:min(960px,calc(100vw - 32px));max-height:calc(100dvh - 48px);overflow:auto}
.markdown-preview .modal-heading h2{min-width:0;overflow-wrap:anywhere}
.preview-toolbar{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:20px}
.markdown-source{white-space:pre-wrap;overflow-wrap:anywhere;font:13px/1.7 var(--font-mono);margin:0}
.markdown-document{font-size:14px;line-height:1.8;overflow-wrap:anywhere}
.markdown-document :deep(h1),.markdown-document :deep(h2),.markdown-document :deep(h3){margin:24px 0 12px;line-height:1.4}
.markdown-document :deep(h1){font-size:24px}.markdown-document :deep(h2){font-size:20px}.markdown-document :deep(h3){font-size:17px}
.markdown-document :deep(ul),.markdown-document :deep(ol){padding-left:24px;list-style:revert;margin:12px 0}
.markdown-document :deep(p){margin:12px 0}
.markdown-document :deep(blockquote){border-left:3px solid var(--border-strong);padding-left:16px;margin:16px 0;color:var(--text-2)}
.markdown-document :deep(pre){overflow:auto;white-space:pre;padding:16px;background:var(--shell);color:var(--shell-text);border-radius:var(--radius)}
.markdown-document :deep(code){font:13px/1.7 var(--font-mono);background:var(--surface-2);padding:2px 4px;border-radius:var(--radius)}
.markdown-document :deep(pre code){background:none;color:inherit;padding:0}
.markdown-document :deep(table){display:block;overflow:auto;width:100%;margin:16px 0}
.markdown-document :deep(th),.markdown-document :deep(td){border:1px solid var(--border);padding:8px 12px;height:auto;position:static;white-space:normal}
.markdown-document :deep(input){pointer-events:none;width:14px;height:14px}
</style>
