<script setup lang="ts">
import { desktopConfirm } from './desktopDialogs'

// 作者：Lethe；创建日期：2026-10-28。
import { computed, onUnmounted, ref, watch } from 'vue'
import { api, post } from './api'
import SpringModal from './SpringModal.vue'
import Icon from './Icon.vue'
import ChatImageList from './ChatImageList.vue'
import ChatImagePreview from './ChatImagePreview.vue'
import type { ImagePreview } from './assistantImages'
import { aiPending, aiStatus, aiTime, aiTokens, type AIConfiguration, type AIRecord } from './ai'

const props = defineProps<{ open: boolean; taskId?: string; recordId?: string }>()
const emit = defineEmits<{ close: []; changed: [] }>()
const loading = ref(false)
const submitting = ref(false)
const error = ref('')
const previewImage = ref<ImagePreview | null>(null)
watch(() => props.open, value => { if (!value) previewImage.value = null })
const prompt = ref('')
const supplement = ref('')
const record = ref<AIRecord | null>(null)
const config = ref<AIConfiguration | null>(null)
const modelKey = ref('')
const repeat = ref(false)
let generation = 0
let timer: ReturnType<typeof setTimeout> | undefined
const choices = computed(() => (config.value?.providers || []).flatMap(provider => provider.models.filter(model => model.enabled).map(model => ({ key: JSON.stringify([provider.id, model.id]), providerId: provider.id, model: model.id, label: `${provider.name} · ${model.id}` }))))
const chosen = computed(() => choices.value.find(item => item.key === modelKey.value))
const asking = computed(() => aiPending(record.value))
const canSubmit = computed(() => !loading.value && !submitting.value && !asking.value && !!chosen.value && !!prompt.value.trim() && !!props.taskId)

function stop() { generation++; clearTimeout(timer) }
async function poll(token: number) {
  const id = record.value?.id
  if (!props.open || token !== generation || !id || !asking.value) return
  try {
    const value = await api<AIRecord>(`/api/ai/records/${encodeURIComponent(id)}`)
    if (token !== generation || !props.open) return
    record.value = value
    if (!aiPending(value)) emit('changed')
  } catch (e) { if (token === generation) error.value = (e as Error).message }
  if (props.open && token === generation && asking.value) timer = setTimeout(() => { void poll(token) }, 3000)
}
async function load(token: number) {
  loading.value = true; submitting.value = false; error.value = ''; record.value = null; prompt.value = ''; supplement.value = ''; repeat.value = false
  try {
    if (props.recordId) {
      const value = await api<AIRecord>(`/api/ai/records/${encodeURIComponent(props.recordId)}`)
      if (token !== generation) return
      record.value = value
    } else if (props.taskId) {
      const [preview, settings] = await Promise.all([
        post<{ prompt: string; existing?: AIRecord }>('/api/ai/questions/preview', { taskId: props.taskId }),
        api<AIConfiguration>('/api/ai/config'),
      ])
      if (token !== generation) return
      prompt.value = preview.prompt
      record.value = preview.existing || null
      config.value = settings
      modelKey.value = JSON.stringify([settings.defaultProviderId, settings.defaultModelId])
      if (!choices.value.some(item => item.key === modelKey.value)) modelKey.value = choices.value[0]?.key || ''
    }
    if (token === generation && asking.value) timer = setTimeout(() => { void poll(token) }, 3000)
  } catch (e) { if (token === generation) error.value = (e as Error).message }
  finally { if (token === generation) loading.value = false }
}
async function submit() {
  if (!canSubmit.value || !chosen.value) return
  const token = generation
  submitting.value = true; error.value = ''
  try {
    const content = prompt.value.trim() + (supplement.value.trim() ? '\n\n用户补充：\n' + supplement.value.trim() : '')
    if (new TextEncoder().encode(content).length > 48 * 1024) throw new Error('发送内容超过 48 KiB，请精简错误日志或补充问题')
    const result = await post<AIRecord>('/api/ai/questions', { taskId: props.taskId, prompt: content, providerId: chosen.value.providerId, model: chosen.value.model, force: repeat.value })
    if (token !== generation) return
    record.value = result; repeat.value = false; emit('changed')
    if (aiPending(result)) timer = setTimeout(() => { void poll(token) }, 3000)
  } catch (e) { if (token === generation) error.value = (e as Error).message }
  finally { if (token === generation) submitting.value = false }
}
async function askAgain() {
  if (asking.value || submitting.value) return
  if (!(await desktopConfirm('重新询问会再次请求模型，可能产生费用，确认继续编辑问题？'))) return
  repeat.value = true
}
watch(() => JSON.stringify([props.open, props.taskId, props.recordId]), () => {
  stop()
  if (props.open) void load(generation)
}, { immediate: true })
onUnmounted(stop)
</script>

<template>
  <SpringModal :open="open" :priority="true" @close="emit('close')">
    <section class="modal large ai-ask" role="dialog" aria-modal="true" aria-labelledby="ai-ask-title">
      <div class="modal-heading"><div><h2 id="ai-ask-title">AI 故障分析 <span v-if="record" :class="['badge', record.status]">{{ aiStatus[record.status] }}</span></h2></div><button type="button" class="icon-button" aria-label="关闭 AI 问答" @click="emit('close')"><Icon name="close" /></button></div>
      <p v-if="loading" class="muted" role="status">正在读取问题与回答…</p>
      <p v-if="error" class="inline-error" role="alert">{{ error }}</p>
      <template v-if="!loading && record && !repeat">
        <div class="ai-record-meta"><span>{{ record.providerName }} · {{ record.model }}</span><span>{{ aiTime(record.created) }}</span></div>
        <section class="ai-exchange"><h3>提问</h3><ChatImageList v-if="record.images?.length" :images="record.images" @preview="previewImage = $event" /><pre>{{ record.prompt }}</pre></section>
        <section class="ai-exchange ai-answer"><h3>AI 回答</h3><p v-if="asking" class="ai-wait" role="status"><span class="spinner"></span>正在后台等待回答，关闭弹窗后可从“我的通知”查看结果，请勿重复提交。</p><pre v-else-if="record.answer">{{ record.answer }}</pre><p v-else-if="record.error" class="inline-error">{{ record.error }}</p><p v-else class="muted">本次询问未返回回答。</p></section>
        <dl class="ai-usage"><dt>输入 Token</dt><dd>{{ aiTokens(record.inputTokens) }}</dd><dt>输出 Token</dt><dd>{{ aiTokens(record.outputTokens) }}</dd><dt>合计 Token</dt><dd>{{ aiTokens(record.totalTokens) }}</dd><dt v-if="record.elapsedMs != null">耗时</dt><dd v-if="record.elapsedMs != null">{{ (record.elapsedMs / 1000).toFixed(2) }} 秒</dd></dl>
        <div class="modal-footer"><button v-if="taskId && !asking" type="button" class="secondary" @click="askAgain">重新询问</button><button type="button" class="primary" @click="emit('close')">{{ asking ? '关闭，后台等待' : '关闭' }}</button></div>
      </template>
      <template v-else-if="!loading && taskId">
        <p class="muted">请核对将发送的脱敏错误与相关日志，可补充问题后提交。AI 提供排查建议，操作仍由你确认执行。</p>
        <label class="ai-field">使用模型<select v-model="modelKey" :disabled="submitting"><option value="">请选择模型</option><option v-for="item in choices" :key="item.key" :value="item.key">{{ item.label }}</option></select></label>
        <p v-if="!choices.length" class="warning">尚未配置启用的模型，请联系管理员在“AI 大模型配置”中设置。</p>
        <label class="ai-field">发送内容<textarea v-model="prompt" rows="10" maxlength="12000" :disabled="submitting" spellcheck="false" /></label>
        <label class="ai-field">补充问题（可选）<textarea v-model="supplement" rows="3" maxlength="2000" :disabled="submitting" placeholder="例如：这是 school 服务，手动脚本发布能够成功。" /></label>
        <div class="modal-footer"><button type="button" class="secondary" :disabled="submitting" @click="emit('close')">取消</button><button type="button" class="primary" :disabled="!canSubmit" @click="submit">{{ submitting ? '正在提交…' : '提交询问' }}</button></div>
      </template>
    </section>
  </SpringModal>
  <ChatImagePreview :image="previewImage" @close="previewImage = null" />
</template>

<style scoped>
/* 2026-11-04 按重设计方案统一样式：去掉英文小标签，间距按 4 的倍数，圆角与字体改用设计令牌。 */
.ai-ask{width:820px}
.ai-field{display:flex;flex-direction:column;gap:4px;margin:12px 0;font-size:12px;color:var(--text-2)}
.ai-field textarea{width:100%;font:12px/1.6 var(--font-mono)}
.ai-record-meta{display:flex;justify-content:space-between;flex-wrap:wrap;gap:8px;color:var(--text-3);font-size:12px;margin:0 0 12px}
.ai-exchange{margin:12px 0;border:1px solid var(--border);border-radius:var(--radius-lg);padding:12px 16px}
.ai-exchange h3{font-size:13px;margin-bottom:8px}
.ai-exchange pre{margin:0;max-height:360px;overflow:auto;font:12px/1.6 var(--font-mono);white-space:pre-wrap;overflow-wrap:anywhere}
.ai-answer{background:var(--surface-2)}
.ai-wait{display:flex;gap:8px;align-items:flex-start;font-size:12px;line-height:1.6;margin:0;color:var(--text-3)}
.ai-wait .spinner{flex-shrink:0;margin-top:3px}
.ai-usage{display:grid;grid-template-columns:88px 1fr 88px 1fr;gap:8px;font-size:12px;margin:16px 0}
.ai-usage dt{color:var(--text-3);margin:0}
.ai-usage dd{margin:0;overflow-wrap:anywhere}
@media(max-width:600px){
  .ai-usage{grid-template-columns:80px 1fr}
  .ai-exchange{padding:12px}
}
</style>
