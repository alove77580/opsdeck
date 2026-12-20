<script setup lang="ts">
// 作者：Lethe；创建日期：2026-10-28。2026-11-04 按重设计方案统一样式。
import { computed, defineAsyncComponent, onMounted, onUnmounted, reactive, ref, watch } from 'vue'
import { api, post, conditionalReader } from './api'
import { useSerialPoll } from './useSerialPoll'
import Icon from './Icon.vue'
import AssistantGirl from './AssistantGirl.vue'
import Live2DAvatar from './Live2DAvatar.vue'
import AssistantThumbnail from './AssistantThumbnail.vue'
import { assistantAppearances, defaultAssistantSettings, type AssistantDisplaySettings } from './assistantAppearance'
import SpringModal from './SpringModal.vue'
import Pagination from './Pagination.vue'
import { usePagination } from './usePagination'
import type { MemoryRequest } from './memory'
const MemoryPanel = defineAsyncComponent(() => import('./MemoryPanel.vue'))
const MemoryCaptureSetting = defineAsyncComponent(() => import('./MemoryCaptureSetting.vue'))
import { aiPending, aiStatus, aiTime, aiTokens, type AIConfiguration, type AIProvider, type AIRecord } from './ai'

const props = withDefaults(defineProps<{ admin: boolean; assistantSaving?: boolean; assistantAppearance?: string; assistantSettings?: AssistantDisplaySettings; memoryRequest?: MemoryRequest }>(), { assistantSaving: false, assistantAppearance: 'default' })
const emit = defineEmits<{ openRecord: [id: string]; assistantAppearance: [value: string]; assistantSettings: [value: AssistantDisplaySettings]; recordsChanged: [] }>()
const tab = ref<'config' | 'history' | 'appearance' | 'memory'>('config')
const pendingMemoryRequest = ref<MemoryRequest>()
watch(() => props.memoryRequest, value => { if (value) { pendingMemoryRequest.value = value; tab.value = 'memory' } }, { immediate: true })
function tabKeydown(event: KeyboardEvent) {
  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
  const buttons = [...(event.currentTarget as HTMLElement).querySelectorAll<HTMLButtonElement>('[role="tab"]')]
  const index = buttons.findIndex(button => button === document.activeElement)
  if (index < 0) return
  event.preventDefault()
  const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : (index + (event.key === 'ArrowRight' ? 1 : -1) + buttons.length) % buttons.length
  buttons[next]?.click(); buttons[next]?.focus()
}
const previewAppearance = ref(props.assistantAppearance)
const previewMeta = computed(() => assistantAppearances.find(item => item.id === previewAppearance.value))
const previewFailed = ref(false)
const previewReady = ref(previewAppearance.value === 'default')
const appearanceSearch = ref('')
const appearanceGroup = ref('全部')
const displayDraft = reactive({ ...defaultAssistantSettings, ...props.assistantSettings })
const displayDirty = computed(() => JSON.stringify(displayDraft) !== JSON.stringify(props.assistantSettings || defaultAssistantSettings))
watch(() => props.assistantSettings, value => Object.assign(displayDraft, defaultAssistantSettings, value), { deep: true })
watch(previewAppearance, value => { previewReady.value = value === 'default'; previewFailed.value = false })
const visibleAppearances = computed(() => assistantAppearances.filter(item => (appearanceGroup.value === '全部' || (item.group || '经典') === appearanceGroup.value) && `${item.name} ${item.note}`.toLowerCase().includes(appearanceSearch.value.toLowerCase())))
const config = ref<AIConfiguration>({ providers: [], defaultProviderId: '', defaultModelId: '' })
const records = ref<AIRecord[]>([])
const loading = ref(false)
const busy = ref('')
const error = ref('')
const message = ref('')
const search = ref('')
const status = ref('')
const kind = ref('')
const open = ref(false)
const draft = reactive<AIProvider>({ id: '', name: '', baseUrl: '', apiKey: '', models: [] })
const draftDefault = ref('')
const defaultKey = ref('')
const manualModel = ref('')
const modelSearch = ref('')
const testResult = ref<AIRecord | null>(null)
const modalError = ref('')
const modelOptions = computed(() => config.value.providers.flatMap(provider => provider.models.filter(model => model.enabled).map(model => ({ key: JSON.stringify([provider.id, model.id]), label: `${provider.name} · ${model.id}` }))))
const draftModels = computed(() => draft.models.filter(model => model.id.toLowerCase().includes(modelSearch.value.toLowerCase())))
const filteredRecords = computed(() => records.value.filter(record => (!status.value || record.status === status.value) && (!kind.value || record.kind === kind.value) && `${record.actorName || record.actor} ${record.providerName} ${record.model} ${record.prompt}`.toLowerCase().includes(search.value.toLowerCase())))
const providerPagination = usePagination(computed(() => config.value.providers))
const historyPagination = usePagination(filteredRecords, () => JSON.stringify([search.value, status.value, kind.value]))
let disposed = false
const readRecords = conditionalReader<AIRecord[]>()
let generation = 0
const presets = [
  { id: 'compatible', name: 'OpenAI 兼容', url: '', hint: '填写服务商或中转网关提供的 OpenAI 兼容接口地址。' },
  { id: 'chatgpt', name: 'ChatGPT', url: 'https://api.openai.com/v1', hint: '使用 OpenAI API 地址与 API Key；此处不使用 ChatGPT 网页订阅登录。' },
  { id: 'google', name: 'Google', url: 'https://generativelanguage.googleapis.com/v1beta/openai', hint: '使用 Google 官方 OpenAI 兼容端点与 Gemini API Key。' },
  { id: 'anthropic', name: 'Anthropic', url: '', hint: '填写提供 Claude 模型的 OpenAI 兼容网关地址；当前不直接使用 Anthropic 原生接口。' },
  { id: 'bedrock', name: 'Amazon Bedrock', url: '', hint: '填写接入 Bedrock 的 OpenAI 兼容网关地址与网关密钥；当前不使用 AWS 原生鉴权。' },
  { id: 'deepseek', name: 'DeepSeek', url: 'https://api.deepseek.com/v1', hint: '使用 DeepSeek 官方接口地址与 API Key，也可修改为兼容网关地址。' },
]
const presetId = ref('compatible')
const selectedPreset = computed(() => presets.find(item => item.id === presetId.value)!)

function assign(value: AIConfiguration) {
  config.value = value
  defaultKey.value = value.defaultProviderId && value.defaultModelId ? JSON.stringify([value.defaultProviderId, value.defaultModelId]) : ''
}
async function loadRecords(signal?: AbortSignal) {
  const token = generation
  const value = await readRecords('/api/ai/records', signal)
  if (disposed || token !== generation) return
  records.value = value
  if (testResult.value) testResult.value = value.find(record => record.id === testResult.value?.id) || testResult.value
}
useSerialPoll(async signal => {
  if (!document.hidden && (records.value.some(aiPending) || aiPending(testResult.value) || tab.value === 'history')) await loadRecords(signal)
}, () => 4000)
async function refresh() {
  if (loading.value) return
  loading.value = true; error.value = ''
  try {
    const [settings] = await Promise.all([api<AIConfiguration>('/api/ai/config'), loadRecords()])
    if (!disposed) assign(settings)
  } catch (e) { if (!disposed) error.value = (e as Error).message }
  finally { if (!disposed) loading.value = false }
}
function edit(provider?: AIProvider) {
  presetId.value = presets.find(item => item.url && item.url === provider?.baseUrl)?.id || presets.find(item => item.name === provider?.name)?.id || 'compatible'

  Object.assign(draft, provider ? { ...provider, apiKey: '', models: provider.models.map(model => ({ ...model })) } : { id: typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : `provider-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`, name: '', baseUrl: '', apiKey: '', hasApiKey: false, models: [] })
  draftDefault.value = config.value.defaultProviderId === draft.id ? config.value.defaultModelId : ''
  manualModel.value = ''; modelSearch.value = ''; testResult.value = null; modalError.value = ''; open.value = true
  if (provider?.hasApiKey) void discoverModels()
}
function applyPreset() {
  const preset = selectedPreset.value
  draft.name = preset.name
  draft.baseUrl = preset.url
  draft.apiKey = ''
  draft.models = []; draftDefault.value = ''; testResult.value = null
}

function clearKey() { draft.apiKey = '' }
function addManual() {
  const id = manualModel.value.trim()
  if (!id) return
  if (!draft.models.some(model => model.id === id)) draft.models.push({ id, enabled: true })
  manualModel.value = ''; modelSearch.value = ''
}
async function discoverModels() {
  busy.value = 'models'; modalError.value = ''
  try {
    const result = await post<{ models: string[] }>('/api/ai/models', { providerId: config.value.providers.some(provider => provider.id === draft.id) ? draft.id : undefined, baseUrl: draft.baseUrl, apiKey: draft.apiKey || undefined })
    const existing = new Map(draft.models.map(model => [model.id, model]))
    draft.models = [...new Set([...result.models, ...draft.models.map(model => model.id)])].map(id => ({ id, enabled: existing.get(id)?.enabled || false }))
    message.value = `已获取 ${result.models.length} 个模型，请勾选启用并指定默认模型。`
  } catch (e) { modalError.value = (e as Error).message }
  finally { busy.value = '' }
}
async function test(model: string) {
  if (busy.value) return
  if (!confirm(`向模型「${model}」发送一句 hi 测试连通性？这会真实调用模型，可能产生少量费用。`)) return
  busy.value = 'test:' + model; modalError.value = ''
  try {
    testResult.value = await post<AIRecord>('/api/ai/test', { providerId: config.value.providers.some(provider => provider.id === draft.id) ? draft.id : undefined, baseUrl: draft.baseUrl, apiKey: draft.apiKey || undefined, model })
    await loadRecords()
  } catch (e) { modalError.value = (e as Error).message }
  finally { busy.value = '' }
}
async function removeRecord(record: AIRecord) {
  if (busy.value || aiPending(record) || !confirm('删除这条提问及回答？会同步从对应会话中移除，删除后无法恢复。')) return
  busy.value = 'record:' + record.id; error.value = ''
  try {
    await api(`/api/ai/records/${encodeURIComponent(record.id)}`, { method: 'DELETE' })
    if (testResult.value?.id === record.id) testResult.value = null
    await loadRecords(); emit('recordsChanged'); message.value = '提问记录已删除。'
  } catch (e) { error.value = (e as Error).message }
  finally { busy.value = '' }
}
function sanitizedProviders(providers: AIProvider[]) {
  return providers.map(provider => ({ ...provider, apiKey: provider.apiKey?.trim() || undefined, models: provider.models.map(model => ({ id: model.id, enabled: model.enabled })) }))
}
async function saveProvider() {
  if (!draft.name.trim() || !draft.baseUrl.trim()) { modalError.value = '请填写配置名称和接口地址'; return }
  if (!draft.models.some(model => model.enabled)) { modalError.value = '请至少勾选一个启用的模型'; return }
  if (draftDefault.value && !draft.models.some(model => model.id === draftDefault.value && model.enabled)) { modalError.value = '默认模型必须勾选启用'; return }
  const providers = [...config.value.providers.filter(provider => provider.id !== draft.id), { ...draft, models: draft.models.map(model => ({ ...model })) }]
  const defaultProviderId = draftDefault.value ? draft.id : config.value.defaultProviderId
  const defaultModelId = draftDefault.value || config.value.defaultModelId
  if (!defaultProviderId || !defaultModelId) { modalError.value = '请指定一个默认模型'; return }
  busy.value = 'save'; modalError.value = ''
  try {
    const value = await post<AIConfiguration>('/api/ai/config', { providers: sanitizedProviders(providers), defaultProviderId, defaultModelId })
    assign(value); open.value = false; clearKey(); message.value = 'AI 模型配置已保存。'
  } catch (e) { modalError.value = (e as Error).message }
  finally { busy.value = '' }
}
async function saveDefault() {
  if (!defaultKey.value) return
  busy.value = 'default'; error.value = ''
  try {
    const [defaultProviderId, defaultModelId] = JSON.parse(defaultKey.value) as [string, string]
    assign(await post<AIConfiguration>('/api/ai/config', { ...config.value, providers: sanitizedProviders(config.value.providers), defaultProviderId, defaultModelId }))
    message.value = '默认模型已更新。'
  } catch (e) { error.value = (e as Error).message }
  finally { busy.value = '' }
}
async function remove(provider: AIProvider) {
  if (config.value.defaultProviderId === provider.id) { error.value = '请先把默认模型切换到其他配置，再删除此配置。'; return }
  if (!confirm(`删除「${provider.name}」？历史提问记录仍会保留。`)) return
  busy.value = provider.id; error.value = ''
  try {
    assign(await post<AIConfiguration>('/api/ai/config', { ...config.value, providers: sanitizedProviders(config.value.providers.filter(item => item.id !== provider.id)) }))
    message.value = '模型配置已删除，历史记录保留。'
  } catch (e) { error.value = (e as Error).message }
  finally { busy.value = '' }
}
onMounted(() => { void refresh() })
onUnmounted(() => { disposed = true; generation++; clearKey() })
</script>

<template>
  <div class="ai-config-page">
    <div class="section-heading"><div><h2>AI 大模型配置</h2><p v-if="tab === 'config'" class="muted">支持 OpenAI 兼容、ChatGPT、Google、Anthropic、Amazon Bedrock 与 DeepSeek；配置仅保存在当前账号下。</p></div><div class="ai-head-actions"><button v-if="tab === 'config'" type="button" class="primary" :disabled="!!busy" @click="edit()"><Icon name="plus" :size="16" />新增模型配置</button><button v-if="tab === 'config' || tab === 'history'" type="button" class="secondary" :disabled="loading || !!busy" @click="refresh"><Icon name="refresh" :size="16" />刷新</button></div></div>
    <div class="ai-tabs" role="tablist" @keydown="tabKeydown" aria-label="AI 配置与记录"><button id="ai-config-tab" type="button" role="tab" aria-controls="ai-config-panel" :aria-selected="tab === 'config'" :class="{ selected: tab === 'config' }" @click="tab = 'config'">模型配置</button><button id="ai-history-tab" type="button" role="tab" aria-controls="ai-history-panel" :aria-selected="tab === 'history'" :class="{ selected: tab === 'history' }" @click="tab = 'history'; loadRecords().catch(e => error = e.message)">提问记录</button><button id="ai-appearance-tab" type="button" role="tab" aria-controls="ai-appearance-panel" :aria-selected="tab === 'appearance'" :class="{ selected: tab === 'appearance' }" @click="tab = 'appearance'">助手形象</button><button id="ai-memory-tab" type="button" role="tab" aria-controls="ai-memory-panel" :aria-selected="tab === 'memory'" :class="{ selected: tab === 'memory' }" @click="tab = 'memory'">记忆星图</button></div>
    <p v-if="error" class="inline-error" role="alert">{{ error }}</p><p v-if="message" class="ai-feedback" role="status">{{ message }}</p>
    <section v-if="tab === 'memory'" id="ai-memory-panel" role="tabpanel" aria-labelledby="ai-memory-tab"><MemoryPanel :request="pendingMemoryRequest" @consumed="pendingMemoryRequest = undefined" @source="id => emit('openRecord', id)" /><MemoryCaptureSetting v-if="admin" /></section>
    <section v-show="tab === 'config'" id="ai-config-panel" role="tabpanel" aria-labelledby="ai-config-tab">
      <div v-if="modelOptions.length" class="panel ai-default"><label>默认模型<select v-model="defaultKey" :disabled="!!busy"><option v-for="item in modelOptions" :key="item.key" :value="item.key">{{ item.label }}</option></select></label><button type="button" class="primary" :disabled="!!busy || !defaultKey" @click="saveDefault">保存默认模型</button></div>
      <div v-if="loading" class="panel empty">正在读取模型配置…</div><div v-else-if="!config.providers.length" class="panel empty">当前账号尚未配置模型，请添加自己的接口和 API Key，并设置默认模型。</div>
      <div v-else class="ai-provider-grid"><article v-for="provider in providerPagination.items" :key="provider.id" class="panel ai-provider"><div class="panel-title"><h3>{{ provider.name }}</h3><span v-if="provider.id === config.defaultProviderId" class="badge green">包含默认模型</span></div><code>{{ provider.baseUrl }}</code><p>{{ provider.models.filter(model => model.enabled).length }} 个启用模型 · {{ provider.hasApiKey ? '已配置密钥' : '未配置密钥' }}</p><div class="ai-model-tags"><span v-for="model in provider.models.filter(item => item.enabled)" :key="model.id" class="badge neutral">{{ model.id }}{{ provider.id === config.defaultProviderId && model.id === config.defaultModelId ? ' · 默认' : '' }}</span></div><div class="ai-provider-actions"><button type="button" class="secondary" :disabled="!!busy" @click="edit(provider)">编辑 / 测试</button><button type="button" class="text-button ai-danger" :disabled="!!busy" @click="remove(provider)">删除</button></div></article></div>
      <Pagination v-model:page="providerPagination.page" v-model:page-size="providerPagination.pageSize" :total="providerPagination.total" label="模型配置" />
    </section>
    <section v-show="tab === 'history'" id="ai-history-panel" role="tabpanel" aria-labelledby="ai-history-tab">
      <div class="ai-history-filters"><input v-model="search" class="search" placeholder="搜索问题、模型或操作人" aria-label="搜索 AI 提问记录" /><select v-model="kind" aria-label="提问类型"><option value="">全部类型</option><option value="question">故障询问</option><option value="chat">连续对话</option><option value="test">hi 连通性测试</option></select><select v-model="status" aria-label="提问状态"><option value="">全部状态</option><option v-for="(label, value) in aiStatus" :key="value" :value="value">{{ label }}</option></select></div>
      <p class="muted">{{ admin ? '管理员可查看全部账号记录。' : '仅展示你的提问和测试记录。' }}</p>
      <div class="panel table-wrap"><table><thead><tr><th>问题 / 时间</th><th>操作人 / 模型</th><th>状态</th><th>Token（输入 / 输出 / 合计）</th><th>操作</th></tr></thead><tbody><tr v-for="record in historyPagination.items" :key="record.id"><td><strong class="ai-prompt-preview" :title="record.prompt">{{ record.kind === 'test' ? 'hi 连通性测试' : record.prompt }}</strong><small>{{ aiTime(record.created) }}</small></td><td>{{ record.actorName || record.actor }}<small>{{ record.providerName }} · {{ record.model }}</small></td><td><span :class="['badge', record.status]">{{ aiStatus[record.status] }}</span></td><td>{{ aiTokens(record.inputTokens) }} / {{ aiTokens(record.outputTokens) }} / {{ aiTokens(record.totalTokens) }}</td><td><button type="button" class="text-button" @click="emit('openRecord', record.id)">查看问答</button><button type="button" class="text-button ai-danger ai-record-delete" :disabled="!!busy || aiPending(record)" :title="aiPending(record) ? '回答结束后可删除' : '删除提问记录'" @click="removeRecord(record)"><Icon name="trash" :size="14" />删除</button></td></tr><tr v-if="!filteredRecords.length"><td colspan="5" class="table-empty">暂无匹配的 AI 记录。</td></tr></tbody></table></div>
      <Pagination v-model:page="historyPagination.page" v-model:page-size="historyPagination.pageSize" :total="historyPagination.total" label="AI 提问记录" />
    </section>
    <section v-if="tab === 'appearance'" id="ai-appearance-panel" class="appearance-panel" role="tabpanel" aria-labelledby="ai-appearance-tab">
      <aside class="appearance-side" aria-label="形象预览与设置">
        <div class="appearance-stage panel">
          <div class="appearance-preview"><AssistantGirl v-if="previewAppearance === 'default'" waving /><Live2DAvatar v-else :model="previewAppearance" waving @ready="previewReady = true; previewFailed = false" @failed="previewFailed = true" /></div>
          <div class="appearance-stage-copy">
            <span class="appearance-stage-label">当前预览</span><h3>{{ previewMeta?.name }}</h3><p>{{ previewMeta?.note }}</p>
            <button type="button" class="primary" :disabled="assistantSaving || !previewReady || previewFailed || assistantAppearance === previewAppearance" @click="emit('assistantAppearance', previewAppearance)"><Icon name="check" :size="15" />{{ assistantSaving ? '保存中…' : assistantAppearance === previewAppearance ? '正在使用' : previewFailed ? '形象加载失败' : !previewReady ? '形象加载中…' : '使用这个形象' }}</button>
            <small v-if="previewFailed" role="status">加载失败，请重新选择。当前使用的形象不会改变。</small><small v-else>右侧选择形象，在这里预览并使用。</small>
          </div>
        </div>
        <details class="panel assistant-display-settings">
          <summary><span><Icon name="settings" :size="16" />展示设置</span><small>{{ displayDirty ? '有未保存修改' : '大小 · 隐藏 · 透明度' }}</small></summary>
          <form class="display-settings-form" @submit.prevent="emit('assistantSettings', { ...displayDraft })">
            <div class="display-settings-grid">
              <label>贴边隐藏 <strong>{{ displayDraft.assistantHideSeconds === 0 ? '始终显示' : displayDraft.assistantHideSeconds + ' 秒后' }}</strong><input v-model.number="displayDraft.assistantHideSeconds" type="range" min="0" max="120" step="1" /><small>0 为不隐藏；悬停、拖动或聊天时保持显示。</small></label>
              <label>形象大小 <strong>{{ displayDraft.assistantSize }}%</strong><input v-model.number="displayDraft.assistantSize" type="range" min="60" max="200" step="5" /></label>
              <label>形象透明度 <strong>{{ displayDraft.assistantOpacity }}%</strong><input v-model.number="displayDraft.assistantOpacity" type="range" min="30" max="100" step="5" /></label>
            </div>
            <div class="display-settings-actions"><button type="button" class="text-button" :disabled="assistantSaving" @click="Object.assign(displayDraft, defaultAssistantSettings)">恢复默认</button><button class="primary" :disabled="assistantSaving || !displayDirty">{{ assistantSaving ? '保存中…' : '保存设置' }}</button></div>
          </form>
        </details>
      </aside>
      <div class="appearance-catalog panel">
        <div class="appearance-toolbar"><input v-model="appearanceSearch" type="search" placeholder="搜索角色或风格" aria-label="搜索助手形象" /><select v-model="appearanceGroup" aria-label="形象分类"><option>全部</option><option>精选</option><option>幻想</option><option>经典</option><option>定制</option></select><span class="muted" aria-live="polite">{{ visibleAppearances.length }} 个形象</span></div>
        <div class="appearance-list-scroll" tabindex="0" role="region" aria-label="形象列表，可独立滚动">
          <div class="appearance-grid"><button v-for="item in visibleAppearances" :key="item.id" type="button" class="appearance-card" :class="{ selected: previewAppearance === item.id }" :aria-pressed="previewAppearance === item.id" @click="previewAppearance = item.id; previewFailed = false"><span class="appearance-card-art" :style="{ background: item.color }"><AssistantGirl v-if="item.id === 'default'" small /><AssistantThumbnail v-else :model="item.id" /></span><span><strong>{{ item.name }}<i v-if="assistantAppearance === item.id">使用中</i></strong><small>{{ item.note }}</small></span><Icon v-if="previewAppearance === item.id" name="check" :size="16" /></button></div>
          <p v-if="!visibleAppearances.length" class="table-empty">没有匹配的形象。</p>
          <details class="appearance-source"><summary>素材来源与说明</summary><p>{{ assistantAppearances.filter(item => item.url).length }} 款 Live2D 形象参考 <a href="https://github.com/stevenjoezhang/live2d-widget" target="_blank" rel="noopener noreferrer">live2d-widget ↗</a>，素材整理自 <a href="https://github.com/Eikanya/Live2d-model" target="_blank" rel="noopener noreferrer">Eikanya/Live2d-model ↗</a> 及 <a href="https://github.com/xiazeyu/live2d-widget-models" target="_blank" rel="noopener noreferrer">经典模型集合 ↗</a>，另有用户定制的轻动态图片形象。素材与运行时随应用提供，无需连接外部模型站；原作者及使用条款见 <a href="/live2d/README.md" target="_blank" rel="noopener noreferrer">来源说明 ↗</a>。</p></details>
        </div>
      </div>
    </section>
    <SpringModal :open="open" :locked="!!busy" @close="open = false" @closed="clearKey">
      <form class="modal large ai-provider-form" @submit.prevent="saveProvider">
        <div class="modal-heading"><div><h2>配置外部模型</h2></div><button type="button" class="icon-button" aria-label="关闭模型配置" :disabled="!!busy" @click="open = false"><Icon name="close" /></button></div>
        <div class="ai-form-grid"><label>LLM 提供商<select v-model="presetId" :disabled="!!busy" @change="applyPreset"><option v-for="preset in presets" :key="preset.id" :value="preset.id">{{ preset.name }}</option></select><small>{{ selectedPreset.hint }}</small></label><label>配置名称<input v-model.trim="draft.name" maxlength="80" required :disabled="!!busy" placeholder="例如：DeepSeek 主账号" /></label><label class="ai-wide">接口地址<input v-model.trim="draft.baseUrl" type="url" required :disabled="!!busy" placeholder="https://api.example.com/v1" /><small>填写接口根地址；Sub2API 等中转服务使用其提供的兼容地址。</small></label><label class="ai-wide">API Key<input v-model="draft.apiKey" type="password" autocomplete="new-password" :required="!draft.hasApiKey" :disabled="!!busy" :placeholder="draft.hasApiKey ? '留空保留已有密钥，填写则替换' : '输入 API Key'" /><small>密钥加密保存，不会回显；更改接口地址时需要重新填写密钥。</small></label></div>
        <div class="ai-discover"><button type="button" class="secondary" :disabled="!!busy || !draft.baseUrl || (!draft.hasApiKey && !draft.apiKey)" @click="discoverModels"><Icon name="refresh" :size="16" />{{ busy === 'models' ? '获取中…' : '刷新模型' }}</button><span class="muted">勾选要使用的模型；接口不支持模型列表时，可手动添加。</span></div>
        <div class="ai-manual"><input v-model.trim="manualModel" placeholder="手动输入模型 ID" :disabled="!!busy" aria-label="手动模型 ID" @keydown.enter.prevent="addManual" /><button type="button" class="secondary" :disabled="!!busy || !manualModel" @click="addManual">添加模型</button><input v-model="modelSearch" placeholder="搜索已获取的模型" aria-label="搜索模型" /></div>
        <div class="table-wrap ai-model-table"><table><thead><tr><th>启用</th><th>模型 ID / 默认</th><th>连通性</th></tr></thead><tbody><tr v-for="model in draftModels" :key="model.id"><td><input v-model="model.enabled" type="checkbox" role="switch" class="ui-switch ui-switch-sm" :disabled="!!busy" :aria-label="'启用 ' + model.id" /></td><td><code>{{ model.id }}</code><label class="ai-default-choice"><input v-model="draftDefault" type="radio" :value="model.id" :disabled="!!busy || !model.enabled" name="ai-default-model" />设为默认</label></td><td><button type="button" class="text-button" :disabled="!!busy || aiPending(testResult)" @click="test(model.id)">{{ busy === 'test:' + model.id ? '提交中…' : '发送 hi' }}</button></td></tr><tr v-if="!draftModels.length"><td colspan="3" class="table-empty">请获取模型列表或手动添加模型 ID。</td></tr></tbody></table></div>
        <section v-if="testResult" class="ai-test-result" role="status"><div><strong>hi 连通性测试 · {{ aiStatus[testResult.status] }}</strong><button type="button" class="text-button" @click="emit('openRecord', testResult.id)">完整记录</button></div><p v-if="aiPending(testResult)">正在后台等待回答，关闭配置窗口后仍可在“提问记录”和“我的通知”中查看。</p><pre v-else>{{ testResult.answer || testResult.error || '未返回内容' }}</pre><small>{{ testResult.model }} · Token {{ aiTokens(testResult.totalTokens) }}<template v-if="testResult.elapsedMs != null"> · {{ (testResult.elapsedMs / 1000).toFixed(2) }} 秒</template></small></section>
        <p v-if="modalError" class="inline-error" role="alert">{{ modalError }}</p><div class="modal-footer"><button type="button" class="secondary" :disabled="!!busy" @click="open = false">取消</button><button class="primary" :disabled="!!busy">{{ busy === 'save' ? '保存中…' : '保存配置' }}</button></div>
      </form>
    </SpringModal>
  </div>
</template>

<style scoped>
/* 2026-11-04 按重设计方案统一样式：去掉渐变、写死颜色和缩放动效，圆角、字号、间距统一到设计令牌。 */
.ai-record-delete{display:inline-flex;align-items:center;gap:4px;margin-left:12px}

/* 页签：与容器页标签一致，下划线标出当前项 */
/* 底线用内阴影绘制，选中下划线覆盖其上；不用负外边距，避免滚动容器出现竖向滚动条 */
.ai-tabs{display:flex;gap:20px;box-shadow:inset 0 -1px 0 var(--border);margin:0 0 16px;overflow-x:auto;overflow-y:hidden}
.ai-tabs button{flex-shrink:0;white-space:nowrap;background:none;border-radius:0;border-bottom:2px solid transparent;padding:6px 0 8px;color:var(--text-3);font-size:13px}
.ai-tabs button:hover{color:var(--text-1)}
.ai-tabs button.selected{border-color:var(--accent);color:var(--text-1);font-weight:500}
.ai-feedback{color:var(--ok);font-size:12px}


/* 模型配置 */
.ai-default{display:flex;align-items:flex-end;gap:16px;padding:12px 16px;margin-bottom:16px}
.ai-default label{display:flex;flex:1;flex-direction:column;gap:4px;font-size:12px;color:var(--text-2)}
.ai-provider-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px}
.ai-provider{min-width:0;padding:0 0 16px}
.ai-provider .panel-title{margin-bottom:12px}
.ai-provider>code,.ai-provider>p,.ai-provider>.ai-model-tags,.ai-provider>.ai-provider-actions{margin-left:16px;margin-right:16px}
.ai-provider>code{display:block}
.ai-provider p{font-size:12px;color:var(--text-3);margin-top:8px;margin-bottom:8px}
.ai-model-tags{display:flex;gap:4px;flex-wrap:wrap}
.ai-model-tags .badge{white-space:normal;overflow-wrap:anywhere}
.ai-provider-actions{display:flex;align-items:center;gap:16px;margin-top:16px}
.ai-danger{color:var(--err)}

/* 提问记录 */
.ai-history-filters{display:flex;gap:8px;flex-wrap:wrap;margin-bottom:12px}
.ai-prompt-preview{display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;max-width:360px;overflow-wrap:anywhere;font-size:12px}

/* 模型配置弹窗 */
.ai-head-actions{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.modal.large.ai-provider-form{width:min(880px,calc(100vw - 48px));min-width:0}
.ai-form-grid{display:grid;grid-template-columns:1fr 1fr;gap:0 16px}
.ai-form-grid label{display:flex;flex-direction:column;gap:4px;font-size:12px}
.ai-form-grid small{font-size:12px;color:var(--text-3)}
.ai-wide{grid-column:1/-1}
.ai-discover,.ai-manual{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin:12px 0}
.ai-manual input{min-width:160px;flex:1}
/* 模型表格：最后的“连通性”列固定在右侧，横向滚动时测试按钮始终可见 */
.ai-model-table{max-width:100%;max-height:280px;overflow:auto;border:1px solid var(--border);border-radius:var(--radius)}
.ai-model-table table{min-width:420px}
.ai-model-table td{font-size:12px}
.ai-model-table code{overflow-wrap:anywhere}
.ai-model-table th:last-child,.ai-model-table td:last-child{position:sticky;right:0;min-width:104px;white-space:nowrap;background:var(--surface);border-left:1px solid var(--border)}
.ai-model-table th:last-child{background:var(--surface-2);z-index:2}
.ai-model-table td:last-child button{white-space:nowrap}
.ai-default-choice{display:flex;align-items:center;gap:4px;margin:4px 0 0;font-size:12px;color:var(--text-3)}
.ai-default-choice input{margin:0}
.ai-test-result{border:1px solid var(--border);background:var(--surface-2);padding:12px;border-radius:var(--radius);margin:12px 0}
.ai-test-result>div{display:flex;justify-content:space-between;gap:12px;align-items:center}
.ai-test-result strong{font-size:13px;font-weight:500}
.ai-test-result p,.ai-test-result small{font-size:12px;color:var(--text-3)}
.ai-test-result pre{white-space:pre-wrap;overflow-wrap:anywhere;font:12px/1.6 var(--font-mono);max-height:180px;overflow:auto}

/* 助手形象：左侧预览和使用按钮保持可见，右侧形象列表独立滚动。 */
.appearance-panel{display:grid;grid-template-columns:minmax(248px,288px) minmax(0,1fr);gap:16px;height:clamp(440px,calc(100dvh - 300px),760px);align-items:stretch}
.appearance-side{display:flex;flex-direction:column;gap:12px;min-height:0;min-width:0;overflow-y:auto;scrollbar-width:thin}
.appearance-stage{display:flex;flex:1 0 auto;flex-direction:column;align-items:center;justify-content:center;gap:16px;padding:20px 16px;min-height:0}
.appearance-preview{width:160px;height:clamp(140px,23dvh,220px);flex-shrink:0}
.appearance-stage-copy{width:100%;text-align:center}
.appearance-stage-label{display:block;margin:0 0 4px;font-size:12px;color:var(--text-3)}
.appearance-stage-copy h3{font-size:16px;margin:0 0 4px;overflow-wrap:anywhere}
.appearance-stage-copy>p{font-size:12px;line-height:1.6;color:var(--text-3);margin:0 0 12px}
.appearance-stage-copy .primary{width:100%;white-space:normal}
.appearance-stage-copy>small{display:block;color:var(--text-3);font-size:12px;line-height:1.6;margin-top:8px}
.assistant-display-settings{flex-shrink:0;overflow:hidden}
.assistant-display-settings>summary{cursor:pointer;padding:12px 16px;display:flex;align-items:center;justify-content:space-between;gap:8px;list-style:none}
.assistant-display-settings>summary::-webkit-details-marker{display:none}
.assistant-display-settings>summary>span{display:flex;align-items:center;gap:8px;font-size:13px;font-weight:500}
.assistant-display-settings>summary>small{font-size:12px;color:var(--text-3);margin-left:auto}
.assistant-display-settings>summary::after{content:'+';font-size:14px;color:var(--text-3)}
.assistant-display-settings[open]>summary::after{content:'−'}
.assistant-display-settings[open]>summary{border-bottom:1px solid var(--border)}
.display-settings-form{padding:16px}
.display-settings-grid{display:grid;gap:16px}
.display-settings-grid label{display:flex;flex-wrap:wrap;align-items:center;gap:8px;font-size:12px;color:var(--text-2)}
.display-settings-grid strong{margin-left:auto;color:var(--text-1);font-weight:500;font-variant-numeric:tabular-nums}
.display-settings-grid input{width:100%;padding:0;box-shadow:none;accent-color:var(--accent)}
.display-settings-grid small{color:var(--text-3);font-size:12px;line-height:1.6}
.display-settings-actions{display:flex;justify-content:space-between;align-items:center;gap:12px;margin-top:16px}
.appearance-catalog{min-height:0;min-width:0;display:flex;flex-direction:column;overflow:hidden}
.appearance-toolbar{display:flex;align-items:center;gap:8px;padding:12px 16px;border-bottom:1px solid var(--border);flex-shrink:0}
.appearance-toolbar input{min-width:0;flex:1}
.appearance-toolbar select{width:88px}
.appearance-toolbar .muted{white-space:nowrap}
.appearance-list-scroll{min-height:0;flex:1;overflow-y:auto;overscroll-behavior:contain;padding:16px;scrollbar-width:thin;scroll-padding:16px}
.appearance-list-scroll:focus-visible{outline:2px solid var(--accent);outline-offset:-2px;border-radius:0 0 var(--radius-lg) var(--radius-lg)}
.appearance-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(188px,1fr));gap:8px;align-content:start}
.appearance-card{display:flex;align-items:center;justify-content:flex-start;gap:12px;min-width:0;min-height:96px;text-align:left;padding:8px 12px 8px 8px;background:var(--surface);border:1px solid var(--border);border-radius:var(--radius-lg);color:var(--text-1);transition:border-color var(--d-snap) var(--ease-out),background-color var(--d-snap) var(--ease-out)}
.appearance-card:hover{border-color:var(--border-strong)}
.appearance-card.selected{border-color:var(--accent);background:var(--accent-soft)}
/* 内联背景色来自形象配置，这里统一压成中性底，保持列表安静 */
.appearance-card-art{width:52px;height:76px;border-radius:var(--radius);background:var(--surface-2)!important;display:flex;align-items:center;justify-content:center;color:var(--text-3);flex-shrink:0;overflow:hidden}
.appearance-card-art :deep(svg){max-height:100%}
.appearance-card>span:nth-child(2){flex:1;min-width:0}
.appearance-card strong{font-size:13px;font-weight:500;display:block;overflow-wrap:anywhere;line-height:1.5}
.appearance-card small{display:block;font-size:12px;color:var(--text-3);margin-top:4px;line-height:1.5;overflow-wrap:anywhere}
.appearance-card i{display:inline-block;font-size:12px;font-style:normal;margin-left:8px;color:var(--accent);font-weight:400}
.appearance-card>svg{flex-shrink:0;color:var(--accent)}
.appearance-source{font-size:12px;color:var(--text-3);line-height:1.6;margin-top:16px}
.appearance-source summary{cursor:pointer;width:fit-content}
.appearance-source p{margin:8px 0 0}
.appearance-source a{color:var(--accent)}

@media(max-width:900px){
  .appearance-panel{display:block;height:auto}
  .appearance-side{position:sticky;top:8px;z-index:2;max-height:calc(100dvh - 16px);overflow:auto;gap:8px;margin-bottom:12px;background:var(--bg);border-radius:var(--radius-lg)}
  .appearance-stage{flex-direction:row;justify-content:flex-start;gap:16px;padding:16px;flex:none}
  .appearance-preview{width:80px;height:116px}
  .appearance-stage-copy{flex:1;min-width:0;text-align:left}
  .appearance-stage-copy>p{margin-bottom:8px}
  .appearance-stage-copy .primary{width:auto}
  .appearance-stage-copy>small{margin-top:4px}
  .display-settings-grid{grid-template-columns:repeat(3,minmax(0,1fr));gap:16px}
  .appearance-catalog{height:clamp(320px,60dvh,620px)}
}
@media(max-width:800px){
  .ai-provider-grid{grid-template-columns:1fr}
  .ai-default{flex-wrap:wrap}
  .ai-default label{flex-basis:100%}
}
@media(max-width:600px){
  .assistant-preference{align-items:flex-start;gap:12px;flex-direction:column}
  .ai-form-grid{grid-template-columns:1fr}
  .ai-wide{grid-column:1}
  .appearance-toolbar{flex-wrap:wrap;padding:12px}
  .appearance-toolbar input{flex-basis:100%}
  .appearance-toolbar select{flex:1}
  .appearance-list-scroll{padding:12px}
  .appearance-grid{grid-template-columns:repeat(auto-fill,minmax(168px,1fr))}
  .display-settings-grid{grid-template-columns:1fr}
  .appearance-card{min-height:88px}
  .appearance-card-art{width:44px;height:64px}
  .appearance-side{top:4px}
}
@media(max-width:420px){
  .appearance-grid{grid-template-columns:1fr}
  .appearance-preview{width:64px;height:100px}
  .appearance-stage{gap:12px;padding:12px}
}
</style>
