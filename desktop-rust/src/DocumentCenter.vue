<script setup lang="ts">
// 作者：Lethe；创建日期：2026-11-30。
import { computed, nextTick, onScopeDispose, ref, watch } from 'vue'
import Icon from './Icon.vue'
import Pagination from './Pagination.vue'
import { api } from './api'
import { usePagination } from './usePagination'
import { documentRoute, renderDocument, type DocumentContent, type DocumentEntry } from './documents'

const props = defineProps<{ path: string[] }>()
const emit = defineEmits<{ route: [hash: string] }>()
const route = computed(() => {
  try { return { mode: props.path[1] === 'read' ? 'read' : 'directory', path: decodeURIComponent(props.path.slice(2).join('/')) } }
  catch { return { mode: 'directory', path: '' } }
})
const folder = computed(() => route.value.mode === 'read' ? route.value.path.split('/').slice(0, -1).join('/') : route.value.path)
const breadcrumbs = computed(() => folder.value.split('/').filter(Boolean).map((name, i, parts) => ({ name, path: parts.slice(0, i + 1).join('/') })))
const entries = ref<DocumentEntry[]>([]), document = ref<DocumentContent | null>(null)
const query = ref(''), loading = ref(false), error = ref(''), source = ref(false), retry = ref(0)
const article = ref<HTMLElement | null>(null)
const rendered = computed(() => document.value ? renderDocument(document.value.content, document.value.path) : { html: '', headings: [] })
const filtered = computed(() => entries.value.filter(entry => entry.name.toLowerCase().includes(query.value.trim().toLowerCase())))
const pagination = usePagination(filtered, () => folder.value + query.value)
let controller: AbortController | undefined, generation = 0, anchor = ''
watch(() => [route.value.mode, route.value.path, retry.value], async (_, __, onCleanup) => {
  const token = ++generation
  controller?.abort(); const request = new AbortController(); controller = request
  const timeout = setTimeout(() => request.abort(), 30000)
  onCleanup(() => { clearTimeout(timeout); request.abort() })
  loading.value = true; error.value = ''; entries.value = []; document.value = null; source.value = false; query.value = ''
  try {
    const reading = route.value.mode === 'read'
    const result = reading
      ? await api<DocumentContent>('/api/documents/content?path=' + encodeURIComponent(route.value.path), { signal: request.signal })
      : await api<{ items: DocumentEntry[] }>('/api/documents?path=' + encodeURIComponent(folder.value), { signal: request.signal })
    if (token !== generation || request.signal.aborted) return
    if (reading) document.value = result as DocumentContent
    else entries.value = (result as { items: DocumentEntry[] }).items
  } catch (e) { if (token === generation) error.value = request.signal.aborted ? '读取文档超时，请重试' : (e as Error).message }
  finally { clearTimeout(timeout); if (token === generation) { loading.value = false; await nextTick(); if (anchor) { jump(anchor); anchor = '' } } }
}, { immediate: true })
onScopeDispose(() => { generation++; controller?.abort() })
function open(entry: DocumentEntry) { emit('route', documentRoute(entry.directory ? 'directory' : 'read', entry.path)) }
function jump(id: string) { const node = Array.from(article.value?.querySelectorAll('[id]') || []).find(node => node.id === id); node?.scrollIntoView({ block: 'start' }) }
function follow(event: MouseEvent) {
  const link = (event.target as HTMLElement).closest<HTMLAnchorElement>('a[data-document]')
  if (!link) return
  event.preventDefault()
  if (link.dataset.document === document.value?.path && link.dataset.anchor) { jump(link.dataset.anchor); return }
  anchor = link.dataset.anchor || ''; emit('route', documentRoute('read', link.dataset.document || ''))
}
const modified = (value: string) => new Date(value).toLocaleString('zh-CN', { hour12: false })
const size = (value: number) => value < 1024 ? `${value} B` : `${(value / 1024).toFixed(1)} KB`
</script>

<template>
  <section class="document-center" aria-label="文档中心">
    <div class="section-heading"><div><h2>文档中心</h2><p>浏览共享目录中的 Markdown 文档</p></div><button class="secondary" type="button" :disabled="loading" @click="retry++"><Icon name="refresh" :size="16" />刷新</button></div>
    <nav class="document-breadcrumb" aria-label="文档目录"><button class="text-button" type="button" @click="emit('route', 'documents')"><Icon name="folder" :size="15" />全部文档</button><template v-for="part in breadcrumbs" :key="part.path"><span>/</span><button class="text-button" type="button" @click="emit('route', documentRoute('directory', part.path))">{{ part.name }}</button></template></nav>
    <div v-if="loading" class="panel document-empty" role="status">正在读取文档…</div>
    <div v-else-if="error" class="panel document-empty" role="alert"><Icon name="book" :size="28" /><h3>暂时无法读取</h3><p>{{ error }}</p><button class="secondary" type="button" @click="retry++">重试</button></div>
    <template v-else-if="route.mode !== 'read'">
      <div class="document-list-toolbar"><span class="muted">{{ entries.filter(entry => !entry.directory).length }} 篇文档 · {{ entries.filter(entry => entry.directory).length }} 个目录</span><input v-model="query" class="search" placeholder="搜索当前目录名称" aria-label="搜索当前目录名称" /></div>
      <div class="panel table-wrap"><table><thead><tr><th>名称</th><th>更新时间</th><th>大小</th></tr></thead><tbody><tr v-for="entry in pagination.items" :key="entry.path"><td><button class="document-name text-button" type="button" @click="open(entry)"><Icon :name="entry.directory ? 'folder' : 'book'" :size="18" /><span>{{ entry.name }}</span></button></td><td>{{ modified(entry.modified) }}</td><td>{{ entry.directory ? '—' : size(entry.size) }}</td></tr><tr v-if="!filtered.length"><td colspan="3" class="table-empty">{{ query ? '没有匹配的文档或目录' : '此目录暂无 Markdown 文档' }}</td></tr></tbody></table></div>
      <Pagination v-model:page="pagination.page" v-model:page-size="pagination.pageSize" :total="pagination.total" label="文档" />
    </template>
    <template v-else-if="document">
      <div class="document-title"><div><h3>{{ document.name }}</h3><p class="muted">更新于 {{ modified(document.modified) }} · {{ size(document.size) }}</p></div><div class="pj-view-toggle" role="group" aria-label="文档展示方式"><button type="button" :aria-pressed="!source" @click="source = false">阅读</button><button type="button" :aria-pressed="source" @click="source = true">源码</button></div></div>
      <div class="document-reading" :class="{ 'has-outline': !source && rendered.headings.length }"><div class="panel document-paper"><pre v-if="source" class="document-source">{{ document.content }}</pre><p v-else-if="!document.content" class="muted">文档内容为空</p><article v-else ref="article" class="document-markdown" @click="follow" v-html="rendered.html"></article></div><aside v-if="!source && rendered.headings.length" class="document-outline" aria-label="文档大纲"><strong>本页目录</strong><button v-for="heading in rendered.headings" :key="heading.id" type="button" :style="{ paddingLeft: `${(heading.depth - 1) * 10}px` }" @click="jump(heading.id)">{{ heading.title }}</button></aside></div>
    </template>
  </section>
</template>

<style scoped>
.document-breadcrumb,.document-list-toolbar,.document-title{display:flex;align-items:center;justify-content:space-between;gap:12px;margin:16px 0;flex-wrap:wrap}.document-breadcrumb{justify-content:flex-start;font-size:12px;color:var(--muted)}.document-breadcrumb button,.document-name{display:inline-flex;align-items:center;gap:8px}.document-name{max-width:100%;text-align:left;white-space:normal;overflow-wrap:anywhere}.document-empty{min-height:240px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:12px;text-align:center;padding:32px}.document-empty p{max-width:620px;line-height:1.8}.document-title h3{font-size:21px;overflow-wrap:anywhere}.document-title p{font-size:12px;margin-top:6px}.document-reading{display:grid;min-width:0;gap:24px;align-items:start}.document-reading.has-outline{grid-template-columns:minmax(0,1fr) 190px}.document-paper{padding:32px;min-width:0}.document-outline{position:sticky;top:20px;display:flex;flex-direction:column;gap:9px;font-size:12px;max-height:65vh;overflow:auto}.document-outline strong{margin-bottom:8px;color:var(--muted)}.document-outline button{border:0;background:none;text-align:left;color:var(--text-2);font-size:12px;line-height:1.5;overflow-wrap:anywhere}.document-outline button:hover{color:var(--accent)}.document-source{white-space:pre-wrap;overflow-wrap:anywhere;font:13px/1.8 var(--font-mono);margin:0}.document-markdown{font-size:14px;line-height:1.9;overflow-wrap:anywhere}.document-markdown :deep(h1),.document-markdown :deep(h2),.document-markdown :deep(h3),.document-markdown :deep(h4){line-height:1.4;scroll-margin-top:24px;margin:28px 0 14px}.document-markdown :deep(h1){font-size:28px}.document-markdown :deep(h2){font-size:22px;border-bottom:1px solid var(--border);padding-bottom:10px}.document-markdown :deep(h3){font-size:18px}.document-markdown :deep(p){margin:12px 0}.document-markdown :deep(ul),.document-markdown :deep(ol){padding-left:24px;list-style:revert;margin:12px 0}.document-markdown :deep(blockquote){border-left:3px solid var(--border-strong);padding-left:16px;margin:16px 0;color:var(--text-2)}.document-markdown :deep(pre){overflow:auto;white-space:pre;padding:18px;background:var(--shell);color:var(--shell-text);border-radius:var(--radius)}.document-markdown :deep(code){font:13px/1.7 var(--font-mono);background:var(--surface-2);padding:2px 4px;border-radius:var(--radius)}.document-markdown :deep(pre code){background:none;color:inherit;padding:0}.document-markdown :deep(img){display:block;max-width:100%;height:auto;margin:16px 0}.document-markdown :deep(table){display:block;overflow:auto;width:100%;margin:16px 0}.document-markdown :deep(th),.document-markdown :deep(td){border:1px solid var(--border);padding:8px 12px;height:auto;position:static;white-space:normal}.document-markdown :deep(input){width:14px;height:14px;pointer-events:none}.document-markdown :deep(a){color:var(--accent);text-decoration:underline}@media(max-width:1050px){.document-reading.has-outline{grid-template-columns:minmax(0,1fr)}.document-outline{display:none}}@media(max-width:640px){.document-paper{padding:20px}.document-title h3{font-size:18px}.document-list-toolbar .search{width:100%}}
</style>
