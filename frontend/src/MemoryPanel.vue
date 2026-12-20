<script setup lang="ts">
// 作者：Lethe；创建日期：2026-10-29。2026-11-04 按重设计方案统一外围面板、列表与按钮样式（记忆宇宙视图不变）。
import { computed, defineAsyncComponent, onMounted, onUnmounted, reactive, ref, watch } from 'vue'
import { api, post } from './api'
import { aiTime, type AIRecord } from './ai'
import Icon from './Icon.vue'
import { memoryCategories, memoryColors, type AIMemory, type MemoryResult, type MemoryRequest, type MemorySettings } from './memory'
const MemoryUniverse = defineAsyncComponent(() => import('./MemoryUniverse.vue'))
const props = defineProps<{ request?: MemoryRequest }>()
const emit = defineEmits<{ source: [id: string]; consumed: [] }>()
const memories = ref<AIMemory[]>([])
const settings = ref<MemorySettings>({ capture: false, recall: true })
const loading = ref(true)
const busy = ref(false)
const error = ref('')
const feedback = ref('')
const search = ref('')
const category = ref('')
const filter = ref('')
const selectedId = ref('')
const editor = ref(false)
const editingId = ref('')
const relationId = ref('')
const baseline = ref('')
const universe = ref<InstanceType<typeof MemoryUniverse> | null>(null)
const draft = reactive({ content: '', category: '个人偏好', project: '', status: 'candidate', enabled: false, sourceRecordId: '', sourceQuote: '', relatedIds: [] as string[], version: 0 })
const dirty = computed(() => editor.value && JSON.stringify(draft) !== baseline.value)
const selected = computed(() => memories.value.find(m => m.id === selectedId.value))
const candidates = computed(() => memories.value.filter(m => m.status === 'candidate').length)
const confirmed = computed(() => memories.value.filter(m => m.status === 'confirmed').length)
const filtered = computed(() => memories.value.filter(m => (!category.value || m.category === category.value) && (!filter.value || (filter.value === 'disabled' ? !m.enabled && m.status === 'confirmed' : m.status === filter.value)) && `${m.content} ${m.project} ${m.category}`.toLowerCase().includes(search.value.trim().toLowerCase())))
const visible = computed(() => {
  const items = filtered.value.slice(0, 240)
  const focused = filtered.value.find(memory => memory.id === selectedId.value)
  if (focused && !items.some(memory => memory.id === focused.id)) items[items.length - 1] = focused
  return items
})
watch([search, category, filter], () => { if (!editor.value && !filtered.value.some(memory => memory.id === selectedId.value)) selectedId.value = '' })
const related = computed(() => memories.value.filter(m => selected.value?.relatedIds.includes(m.id)))
const targets = computed(() => memories.value.filter(m => m.id !== selectedId.value && !selected.value?.relatedIds.includes(m.id)))
let disposed = false
let generation = 0
let controller: AbortController | undefined
let timer: ReturnType<typeof setTimeout> | undefined

async function load() {
  const token = ++generation
  controller?.abort(); controller = new AbortController()
  try {
    const value = await api<MemoryResult>('/api/ai/memories', { signal: controller.signal })
    if (disposed || token !== generation) return
    memories.value = value.memories; settings.value = value.settings
  } catch (cause) { if (!disposed && token === generation) error.value = (cause as Error).message }
  finally { if (!disposed && token === generation) loading.value = false }
}
async function perform(action: () => Promise<void>) {
  if (busy.value) return
  generation++; controller?.abort()
  loading.value = false
  busy.value = true; error.value = ''; feedback.value = ''
  try { await action() } catch (cause) { if (!disposed) error.value = (cause as Error).message }
  finally { if (!disposed) busy.value = false }
}
function allowLeave() { return !dirty.value || confirm('当前记忆有未保存修改，放弃这些修改？') }
function choose(id: string) {
  if (busy.value || !allowLeave()) return
  editor.value = false; selectedId.value = id; relationId.value = ''
}
function begin(memory?: AIMemory) {
  if (busy.value || !allowLeave()) return
  editingId.value = memory?.id || ''
  Object.assign(draft, { content: memory?.content || '', category: memory?.category || '个人偏好', project: memory?.project || '', status: memory?.status || 'candidate', enabled: memory?.enabled || false, sourceRecordId: memory?.sourceRecordId || '', sourceQuote: memory?.sourceQuote || '', relatedIds: [...(memory?.relatedIds || [])], version: memory?.version || 0 })
  baseline.value = JSON.stringify(draft); editor.value = true
}
async function save() {
  if (!draft.content.trim()) { error.value = '请先填写一句话记忆。'; return }
  await perform(async () => {
    const saved = await api<AIMemory>(editingId.value ? `/api/ai/memories/${encodeURIComponent(editingId.value)}` : '/api/ai/memories', { method: editingId.value ? 'PUT' : 'POST', body: JSON.stringify({ ...draft, enabled: draft.status === 'confirmed' && draft.enabled }) })
    if (disposed) return
    editor.value = false; selectedId.value = saved.id; await load(); feedback.value = '记忆已保存。候选只有确认并启用后才参与召回。'
  })
}
async function update(memory: AIMemory, changes: Partial<AIMemory>) {
  await perform(async () => {
    // 后端拒绝未知字段，只提交编辑接口允许的字段，避免把 id、useCount 等只读字段带上导致“请求参数无效”。
    const next = { ...memory, ...changes }
    const body = { content: next.content, category: next.category, project: next.project, status: next.status, enabled: next.enabled, sourceRecordId: next.sourceRecordId || '', sourceQuote: next.sourceQuote || '', relatedIds: next.relatedIds || [], version: next.version }
    await api(`/api/ai/memories/${encodeURIComponent(memory.id)}`, { method: 'PUT', body: JSON.stringify(body) })
    if (disposed) return
    await load(); feedback.value = '已更新记忆。后续提问将使用新的状态。'
  })
}
async function remove(memory: AIMemory) {
  if (!confirm('删除这条记忆及其关联？删除后不再召回；来源聊天及历史回答仍保留。')) return
  await perform(async () => { await api(`/api/ai/memories/${encodeURIComponent(memory.id)}`, { method: 'DELETE' }); if (!disposed) { if (selectedId.value === memory.id) selectedId.value = ''; editor.value = false; await load(); feedback.value = '记忆已删除。' } })
}
async function link(source: string, target: string) {
  const memory = memories.value.find(m => m.id === source), other = memories.value.find(m => m.id === target)
  if (!memory || !other || busy.value || memory.relatedIds.includes(target)) return
  if (!confirm(`关联「${memory.content}」与「${other.content}」？`)) return
  await update(memory, { relatedIds: [...memory.relatedIds, target] }); relationId.value = ''
}
async function changeSettings(key: keyof MemorySettings, value: boolean) {
  await perform(async () => { const saved = await post<MemorySettings>('/api/ai/memory-settings', { [key]: value }); if (!disposed) { settings.value = saved; feedback.value = key === 'capture' ? value ? '候选提取已开启，仅作用于之后的普通聊天。' : '候选提取已关闭。' : value ? '已确认记忆召回已开启。' : '召回已关闭，已有记忆继续保留。' } })
}
async function handleRequest(request?: MemoryRequest) {
  if (!request) return
  if (!allowLeave()) return
  await load()
  if (disposed) return
  if (request.focusId) {
    selectedId.value = request.focusId; editor.value = false; search.value = ''; category.value = ''; filter.value = ''
    if (!memories.value.some(m => m.id === request.focusId)) feedback.value = '这条参考记忆已被删除或不可用，历史回答不会因此改写。'
  }
  if (request.sourceId) {
    await perform(async () => {
      const record = await api<AIRecord>(`/api/ai/records/${encodeURIComponent(request.sourceId!)}`)
      if (disposed) return
      // 来源仅预填摘录，事实由用户自己整理，不能把整段模型回答自动确认为事实。
      editingId.value = ''; Object.assign(draft, { content: '', category: '其他', project: '', status: 'candidate', enabled: false, sourceRecordId: record.id, sourceQuote: [...record.prompt].slice(0, 800).join(''), relatedIds: [], version: 0 })
      baseline.value = JSON.stringify(draft); editor.value = true; feedback.value = '已附加来源提问，请整理一句话事实后保存。'
    })
  }
  if (!disposed) emit('consumed')
}
function exportMemories() {
  const url = URL.createObjectURL(new Blob([JSON.stringify({ exported: new Date().toISOString(), memories: memories.value }, null, 2)], { type: 'application/json' }))
  const anchor = document.createElement('a'); anchor.href = url; anchor.download = 'opsdeck-memories.json'; anchor.click(); setTimeout(() => URL.revokeObjectURL(url), 1000)
}
function schedule() { timer = setTimeout(async () => { if (!disposed && !busy.value && !dirty.value && document.visibilityState !== 'hidden') await load(); if (!disposed) schedule() }, 12000) }
watch(() => props.request, value => { void handleRequest(value) }, { immediate: true })
onMounted(() => { if (!props.request) void load(); schedule() })
onUnmounted(() => { disposed = true; generation++; controller?.abort(); clearTimeout(timer) })
</script>

<template>
  <div class="memory-panel">
    <header class="memory-heading"><div><h3>记忆管理</h3><p>每条记忆可追溯来源，可修改或删除。</p></div><div class="memory-toolbar"><button type="button" class="secondary" :disabled="loading || busy" @click="load"><Icon name="refresh" :size="15"/>刷新</button><button type="button" class="secondary" :disabled="!memories.length || busy" @click="exportMemories">导出</button><button type="button" class="primary" :disabled="busy" @click="begin()"><Icon name="plus" :size="15"/>添加记忆</button></div></header>
    <div class="memory-settings panel"><div><strong>记忆召回设置</strong><p>只使用你已确认且启用的记忆；不同账号独立保存。模型自动提取的内容始终待确认。</p></div><label class="ui-switch-label"><input type="checkbox" role="switch" class="ui-switch ui-switch-sm" :checked="settings.capture" :disabled="loading || busy" @change="changeSettings('capture', ($event.target as HTMLInputElement).checked)"/><span>自动提取候选</span></label><label class="ui-switch-label"><input type="checkbox" role="switch" class="ui-switch ui-switch-sm" :checked="settings.recall" :disabled="loading || busy" @change="changeSettings('recall', ($event.target as HTMLInputElement).checked)"/><span>启用记忆召回</span></label></div>
    <p class="memory-cost-note">提取与回答共用一次模型请求，会增加少量输入与输出 Token；不额外调用提取模型。故障任务聊天不自动提取。召回采用中文关键词与主题检索，项目记忆仅在提问或最近两轮提问明确出现项目名时使用。</p>
    <p v-if="error" class="inline-error" role="alert">{{ error }}</p><p v-if="feedback" class="memory-feedback" role="status">{{ feedback }}</p>
    <div class="memory-filters"><div class="memory-counts"><span><strong>{{ memories.length }}</strong> 颗记忆星球</span><button type="button" :class="{ active: filter === 'candidate' }" @click="filter = filter === 'candidate' ? '' : 'candidate'">{{ candidates }} 待确认</button><span>{{ confirmed }} 已确认</span></div><input v-model="search" type="search" placeholder="搜索记忆或项目" aria-label="搜索记忆"/><select v-model="category" aria-label="筛选星系"><option value="">全部星系</option><option v-for="name in memoryCategories" :key="name">{{ name }}</option></select><select v-model="filter" aria-label="筛选记忆状态"><option value="">全部状态</option><option value="candidate">待确认</option><option value="confirmed">已确认</option><option value="disabled">已停用</option></select></div>
    <div class="memory-layout"><div class="memory-scene-column"><div v-if="loading" class="panel empty memory-scene-loading">正在读取你的星图…</div><MemoryUniverse v-else ref="universe" :memories="visible" :selected="selectedId" @select="choose" @link="link"/><div class="memory-scene-caption"><span>实心：已确认 · 线框：待确认 · 暗色：已停用 · 金线：手动关联</span><button type="button" class="text-button" @click="universe?.resetView()">重置视角</button></div><p v-if="filtered.length > visible.length" class="muted memory-limit">星图显示筛选结果中的前 {{ visible.length }} / {{ filtered.length }} 条，右侧列表保留全部结果，可通过搜索缩小范围。</p></div>
      <aside class="memory-sidebar panel" aria-label="记忆管理">
        <template v-if="editor"><header class="memory-side-heading"><h4>{{ editingId ? '编辑记忆' : '添加记忆' }}</h4><button type="button" class="text-button" :disabled="busy" @click="allowLeave() && (editor = false)">取消</button></header><form class="memory-form" @submit.prevent="save"><label>一句话事实<textarea v-model="draft.content" maxlength="500" rows="5" required placeholder="例如：云舵修改完成后只做编译验证。" :disabled="busy"/></label><label>主题星系<select v-model="draft.category" :disabled="busy"><option v-for="name in memoryCategories" :key="name">{{ name }}</option></select></label><label>适用项目<input v-model="draft.project" maxlength="80" placeholder="留空表示个人通用；例如 云舵" :disabled="busy"/></label><label>记忆状态<select v-model="draft.status" :disabled="busy"><option value="candidate">候选 · 等待确认</option><option value="confirmed">已确认</option></select></label><label class="ui-switch-row"><span><strong>允许在后续提问中召回</strong><small>仅对已确认记忆生效</small></span><input v-model="draft.enabled" type="checkbox" role="switch" class="ui-switch ui-switch-sm" :disabled="busy || draft.status !== 'confirmed'"/></label><div v-if="draft.sourceQuote" class="memory-source"><strong>来源提问摘录</strong><p>{{ draft.sourceQuote }}</p><small>此处仅保留原始证据，不随事实编辑而改写。</small></div><p class="memory-hint">请核对适用范围、时效和可能冲突的旧记忆。请勿保存密码、密钥或临时日志。</p><button type="submit" class="primary" :disabled="busy">{{ busy ? '保存中…' : '保存记忆' }}</button></form></template>
        <template v-else-if="selected"><header class="memory-side-heading"><span class="memory-category" :style="{ color: memoryColors[selected.category] }">{{ selected.category }}</span><button type="button" class="text-button" @click="selectedId = ''">全部记忆</button></header><span :class="['badge', selected.status === 'candidate' ? 'interrupted' : selected.enabled ? 'green' : 'neutral']">{{ selected.status === 'candidate' ? '等待确认' : selected.enabled ? '已确认 · 可召回' : '已确认 · 已停用' }}</span><h4 class="memory-fact">{{ selected.content }}</h4><dl class="memory-meta"><dt>适用范围</dt><dd>{{ selected.project || '个人通用' }}</dd><dt>最近修改</dt><dd>{{ aiTime(selected.updated) }}</dd><dt>成功问答参考</dt><dd>{{ selected.useCount }} 次</dd><dt>最近参考</dt><dd>{{ aiTime(selected.lastUsedAt) }}</dd></dl><div class="memory-detail-actions"><button v-if="selected.status === 'candidate'" type="button" class="primary" :disabled="busy" @click="update(selected, { status: 'confirmed', enabled: true })">确认并启用</button><button v-else type="button" class="secondary" :disabled="busy" @click="update(selected, { enabled: !selected.enabled })">{{ selected.enabled ? '暂停召回' : '启用召回' }}</button><button type="button" class="secondary" :disabled="busy" @click="begin(selected)">编辑</button><button type="button" class="text-button memory-delete" :disabled="busy" @click="remove(selected)">{{ selected.status === 'candidate' ? '丢弃候选' : '删除' }}</button></div><section class="memory-source"><strong>{{ selected.sourceRecordId ? '来源证据' : '来源：手动创建' }}</strong><p v-if="selected.sourceQuote">{{ selected.sourceQuote }}</p><button v-if="selected.sourceRecordId" type="button" class="text-button" @click="emit('source', selected.sourceRecordId!)">打开来源问答 ↗</button><small v-if="selected.sourceRecordId">原问答若已删除，此摘录仍作为记忆来源保留。</small></section><section class="memory-links"><h5>关联记忆 · {{ related.length }}</h5><div v-for="item in related" :key="item.id" class="memory-link-row"><button type="button" @click="choose(item.id)">{{ item.content }}</button><button type="button" class="text-button" :disabled="busy" aria-label="取消此关联" @click="update(selected, { relatedIds: selected.relatedIds.filter(id => id !== item.id) })">取消</button></div><div class="memory-add-link"><select v-model="relationId" aria-label="选择关联记忆" :disabled="busy"><option value="">选择另一条记忆</option><option v-for="item in targets" :key="item.id" :value="item.id">{{ item.content }}</option></select><button type="button" class="secondary" :disabled="!relationId || busy" @click="link(selected.id, relationId)">关联</button></div></section></template>
        <template v-else><header class="memory-side-heading"><h4>记忆索引</h4><span>{{ filtered.length }} 条</span></header><p class="memory-hint">选择一条记忆查看详情。候选需确认后才能参与回答。</p><div class="memory-index"><button v-for="memory in filtered" :key="memory.id" type="button" class="memory-index-item" @click="choose(memory.id)"><i :style="{ background: memoryColors[memory.category] }"></i><span><strong>{{ memory.content }}</strong><small>{{ memory.project || memory.category }} · {{ memory.status === 'candidate' ? '待确认' : memory.enabled ? '已启用' : '已停用' }}</small></span></button><p v-if="!filtered.length" class="memory-index-empty">{{ memories.length ? '没有匹配的记忆。' : '还没有记忆，点击“添加记忆”创建。' }}</p></div></template>
      </aside>
    </div>
  </div>
</template>

<style scoped>
/* 2026-11-04 按重设计方案统一外围样式：标题、设置面板、筛选、侧栏列表与按钮改用设计令牌；记忆宇宙场景本身不改。 */
.memory-heading{display:flex;align-items:center;justify-content:space-between;gap:16px;margin:0 0 12px}
.memory-heading h3{font-size:16px;font-weight:600;margin:0 0 2px}
.memory-heading p{font-size:12px;color:var(--text-3);line-height:1.6;margin:0}
.memory-toolbar{display:flex;gap:8px;flex-shrink:0}
.memory-settings{padding:12px 16px;display:flex;align-items:center;gap:24px}
.memory-settings>div{flex:1}
.memory-settings strong{font-size:13px;font-weight:600}
.memory-settings p{margin:4px 0 0;line-height:1.6;font-size:12px;color:var(--text-3)}
.memory-settings label,.memory-checkbox{display:flex;align-items:center;gap:8px;font-size:12px;white-space:nowrap}
.memory-settings input,.memory-checkbox input{width:14px;height:14px;accent-color:var(--accent);padding:0}
.memory-cost-note{font-size:12px;color:var(--text-3);line-height:1.6;margin:8px 0 16px}
.memory-feedback{background:var(--ok-bg);color:var(--ok);font-size:12px;padding:8px 12px;border-radius:var(--radius);line-height:1.6}
.memory-filters{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin:16px 0 12px}
.memory-counts{display:flex;gap:16px;align-items:center;margin-right:auto;font-size:12px;color:var(--text-3)}
.memory-counts strong{color:var(--text-1);font-size:16px;font-weight:600;margin-right:4px;font-variant-numeric:tabular-nums}
.memory-counts button{min-height:24px;padding:0 8px;font-size:12px;background:var(--warn-bg);color:var(--warn);border:1px solid var(--warn-border);border-radius:var(--radius)}
.memory-counts button.active{background:var(--warn);border-color:var(--warn);color:var(--warn-text)}
.memory-filters input{width:208px;font-size:12px}
.memory-filters select{font-size:12px}
.memory-layout{display:grid;grid-template-columns:minmax(0,1fr) 320px;gap:16px;align-items:start}
.memory-scene-column{min-width:0}
.memory-scene-loading{height:570px}
.memory-scene-caption{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;padding:8px 0;font-size:12px;color:var(--text-3);line-height:1.6}

/* 右侧记忆管理栏 */
.memory-sidebar{padding:16px;min-width:0;max-height:650px;overflow:auto;overscroll-behavior:contain}
.memory-side-heading{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:12px}
.memory-side-heading h4{margin:0;font-size:14px;font-weight:600}
.memory-side-heading>span{font-size:12px;color:var(--text-3)}
.memory-category{font-weight:600}
.memory-hint{font-size:12px;color:var(--text-3);line-height:1.6;margin:8px 0 12px}
.memory-form{display:grid;gap:12px}
.memory-form>label:not(.memory-checkbox){display:grid;gap:4px;font-size:12px;color:var(--text-2)}
.memory-form textarea{resize:vertical;min-height:100px;line-height:1.6}
.memory-form input,.memory-form select,.memory-form textarea{width:100%;font-size:13px}
.memory-form .memory-checkbox{white-space:normal;line-height:1.6}
.memory-form .memory-checkbox input{width:14px;flex-shrink:0}
.memory-fact{font-size:14px;font-weight:500;line-height:1.6;overflow-wrap:anywhere;margin:12px 0}
.memory-meta{display:grid;grid-template-columns:88px minmax(0,1fr);gap:8px;font-size:12px;line-height:1.5}
.memory-meta dt{color:var(--text-3);margin:0}
.memory-meta dd{margin:0;overflow-wrap:anywhere}
.memory-detail-actions{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin:16px 0}
.memory-delete{color:var(--err)}
.memory-source{margin:16px 0;padding:12px;border-radius:var(--radius);border:1px solid var(--border);background:var(--surface-2);overflow-wrap:anywhere}
.memory-source strong{font-size:12px;font-weight:600}
.memory-source p{font-size:12px;line-height:1.6;white-space:pre-wrap;max-height:160px;overflow:auto;margin:8px 0}
.memory-source small{display:block;font-size:12px;line-height:1.5;color:var(--text-3);margin-top:8px}
.memory-links h5{font-size:13px;font-weight:600;margin:16px 0 8px}
.memory-link-row{display:flex;align-items:center;gap:8px;border-bottom:1px solid var(--border);padding:8px 0}
.memory-link-row>button:first-child{flex:1;min-width:0;justify-content:flex-start;text-align:left;background:transparent;color:var(--text-2);font-size:12px;line-height:1.6;overflow-wrap:anywhere}
.memory-link-row>button:first-child:hover{color:var(--accent)}
.memory-link-row>button:last-child{flex-shrink:0}
.memory-add-link{display:flex;gap:8px;margin-top:12px}
.memory-add-link select{min-width:0;width:100%;font-size:12px}
.memory-add-link button{flex-shrink:0}
/* 记忆索引列表：行式列表，左侧圆点为主题分类色 */
.memory-index{display:grid;gap:4px}
.memory-index-item{display:flex;align-items:flex-start;justify-content:flex-start;gap:8px;text-align:left;padding:8px;background:var(--surface);border:1px solid var(--border);border-radius:var(--radius);color:var(--text-1)}
.memory-index-item:hover{background:var(--surface-2);border-color:var(--border-strong)}
.memory-index-item i{width:6px;height:6px;flex-shrink:0;border-radius:50%;margin-top:7px}
.memory-index-item span{min-width:0}
.memory-index-item strong{font-size:13px;font-weight:500;line-height:1.5;display:block;overflow-wrap:anywhere}
.memory-index-item small{font-size:12px;color:var(--text-3);display:block;margin-top:2px;line-height:1.5}
.memory-index-empty{font-size:12px;line-height:1.6;color:var(--text-3);padding:16px 0;text-align:center}
.memory-limit{font-size:12px;line-height:1.6}

@media(max-width:1200px){
  .memory-layout{grid-template-columns:minmax(0,1fr) 288px}
  .memory-settings{flex-wrap:wrap}
  .memory-settings>div{flex-basis:100%}
  .memory-heading{align-items:flex-start;flex-wrap:wrap}
  .memory-counts{width:100%}
}
@media(max-width:950px){
  .memory-layout{grid-template-columns:1fr}
  .memory-sidebar{max-height:600px}
  .memory-toolbar{flex-wrap:wrap}
  .memory-filters input{flex:1;width:100%;min-width:152px}
}
@media(max-width:500px){
  .memory-toolbar{width:100%}
  .memory-toolbar button{flex:1}
  .memory-counts{gap:8px;flex-wrap:wrap}
  .memory-settings{gap:16px}
  .memory-sidebar{padding:16px}
}
</style>
