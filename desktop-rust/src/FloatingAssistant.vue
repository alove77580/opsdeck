<script setup lang="ts">
import { desktopConfirm } from './desktopDialogs'

// 作者：Lethe；创建日期：2026-10-28。2026-11-04 按重设计方案统一样式（小柚形象、浮动与贴边行为不变）。
import { computed, nextTick, onMounted, onUnmounted, reactive, ref, watch } from 'vue'
import { presentation } from './notificationPresentation'
import { api, post } from './api'
import Icon from './Icon.vue'
import AssistantGirl from './AssistantGirl.vue'
import Live2DAvatar from './Live2DAvatar.vue'
import { defaultAssistantSettings, type AssistantDisplaySettings, assistantPortraits } from './assistantAppearance'
import AssistantMarkdown from './AssistantMarkdown.vue'
import AssistantAgentControls from './AssistantAgentControls.vue'
import AssistantAgentTrace from './AssistantAgentTrace.vue'
import { emptyAgentPermissions } from './assistantAgent'
import ChatImageList from './ChatImageList.vue'
import ChatImagePreview from './ChatImagePreview.vue'
import { prepareChatImage, maxChatImages, type AIImage, type DraftImage, type ImagePreview } from './assistantImages'
import { aiPending, aiTime, aiTokenRate, type AIConfiguration } from './ai'
import type { AssistantConversation, AssistantConversationDetail, AssistantRecord } from './assistantChat'
import type { User } from './types'
import type { CompanionCue } from './taskCompanion'

const props = defineProps<{ user: User; showAssistant: boolean; standalone?: boolean; appearance?: string; settings?: AssistantDisplaySettings; companion?: CompanionCue | null }>()
const emit = defineEmits<{ changed: []; 'open-change': [value: boolean]; 'dismiss-companion': []; 'inspect-task': [id: string]; 'analyze-task': [id: string]; 'remember-record': [id: string]; 'open-memory': [id: string]; 'use-sql': [target: string, sql: string]; 'use-command': [target: string, command: string] }>()
const agentPermissions = ref(emptyAgentPermissions())
const opened = ref(false)
const deleting = ref(false)
const liveAppearance = computed(() => props.appearance && props.appearance !== 'default' ? props.appearance : '')
const fullscreen = ref(false)
const historyOpen = ref(false)
const historySearch = ref('')
const conversations = ref<AssistantConversation[]>([])
const conversation = ref<AssistantConversation | null>(null)
const records = ref<AssistantRecord[]>([])
const config = ref<AIConfiguration>({ providers: [], defaultProviderId: '', defaultModelId: '' })
const modelKey = ref('')
const draft = ref('')
const draftImages = ref<DraftImage[]>([])
const previewImage = ref<ImagePreview | null>(null)
const attachedPrompt = ref('')
const terminalContext = ref<{ target: string; conversationId: string } | null>(null)
const terminalConversations = new Map<string, string>()
const sqlContext = ref<{ target: string; conversationId: string } | null>(null)
const error = ref('')
const loading = ref(false)
const submitting = ref(false)
const launcher = ref<HTMLButtonElement | null>(null)
const panel = ref<HTMLElement | null>(null)
const messages = ref<HTMLElement | null>(null)
const input = ref<HTMLTextAreaElement | null>(null)
const viewport = reactive({ width: window.innerWidth, height: window.innerHeight })
const position = reactive({ x: Math.max(4, window.innerWidth - 86), y: Math.max(90, window.innerHeight * .62), dock: 'right' as 'left' | 'right' | '' })
const peeking = ref(false)
const dragging = ref(false)
const greeting = ref(true)
let disposed = false
let timer: ReturnType<typeof setTimeout> | undefined
let idleTimer: ReturnType<typeof setTimeout> | undefined
let greetingTimer: ReturnType<typeof setTimeout> | undefined
let generation = 0
let drag: { id: number; x: number; y: number; left: number; top: number; moved: boolean } | undefined
let suppressClick = false
let pendingRequest: { conversationId: string; prompt: string; imageSignature: string; permissionSignature: string; requestId: string } | undefined
const waiting = computed(() => records.value.some(aiPending))
const choices = computed(() => config.value.providers.flatMap(provider => provider.models.filter(model => model.enabled).map(model => ({ key: JSON.stringify([provider.id, model.id]), providerId: provider.id, model: model.id, label: `${provider.name} · ${model.id}` }))))
const selectedModel = computed(() => choices.value.find(item => item.key === modelKey.value))
const canSend = computed(() => agentPermissions.value.ready && !loading.value && !submitting.value && !deleting.value && !waiting.value && !!selectedModel.value && draftImages.value.every(item => item.state === 'ready') && !!(draft.value.trim() || attachedPrompt.value.trim() || draftImages.value.length))
const history = computed(() => conversations.value.filter(item => item.title.toLowerCase().includes(historySearch.value.trim().toLowerCase())))
const settings = computed(() => props.settings || defaultAssistantSettings)
const avatarWidth = computed(() => Math.min(82 * settings.value.assistantSize / 100, viewport.width - 16))
const avatarHeight = computed(() => avatarWidth.value * 118 / 82)
const projectedX = computed(() => position.x + (peeking.value && position.dock ? position.dock === 'right' ? avatarWidth.value - 29 : 29 - avatarWidth.value : 0))
const launcherStyle = computed(() => ({ transform: `translate3d(${projectedX.value}px,${position.y}px,0)`, width: `${avatarWidth.value}px`, height: `${avatarHeight.value}px`, '--assistant-opacity': settings.value.assistantOpacity / 100 }))
const storageKey = computed(() => `autoship-assistant-position:${props.user.id}`)
const companionStyle = computed(() => ({ left: `${Math.max(12, Math.min(viewport.width - Math.min(290, viewport.width - 24) - 12, position.x - 210))}px`, top: `${position.y < 185 ? Math.min(viewport.height - 175, position.y + avatarHeight.value + 10) : position.y - 170}px` }))


function discardImage(image: AIImage) { void api('/api/ai/images/' + encodeURIComponent(image.id), { method: 'DELETE' }).catch(() => { /* 网络异常时由服务端清理过期未发送图片。 */ }) }
function removeImage(id: string) {
  if (submitting.value) return
  const item = draftImages.value.find(image => image.id === id)
  if (!item) return
  draftImages.value = draftImages.value.filter(image => image.id !== id)
  if (item.url) URL.revokeObjectURL(item.url)
  if (item.image) discardImage(item.image)
  if (previewImage.value?.id === id) previewImage.value = null
}
function clearImages(discard = true) {
  for (const item of draftImages.value) { if (item.url) URL.revokeObjectURL(item.url); if (discard && item.image) discardImage(item.image) }
  draftImages.value = []; previewImage.value = null
}
async function addImage(file: File, item: DraftImage) {
  try {
    const prepared = await prepareChatImage(file)
    if (disposed || !draftImages.value.some(image => image.id === item.id)) return
    const url = URL.createObjectURL(prepared)
    if (item.url) URL.revokeObjectURL(item.url)
    item.url = url
    const form = new FormData(); form.append('image', prepared)
    const saved = await api<AIImage>('/api/ai/images', { method: 'POST', body: form })
    if (disposed || !draftImages.value.some(image => image.id === item.id)) { discardImage(saved); return }
    item.image = saved; item.state = 'ready'
  } catch (cause) {
    if (!disposed && draftImages.value.some(image => image.id === item.id)) { item.state = 'failed'; item.error = (cause as Error).message; error.value = item.error }
  }
}
function pasteImages(event: ClipboardEvent) {
  const clipboard = event.clipboardData
  if (!clipboard || loading.value || submitting.value || waiting.value || deleting.value) return
  let files = [...clipboard.items].filter(item => item.kind === 'file' && item.type.startsWith('image/')).map(item => item.getAsFile()).filter((file): file is File => !!file)
  if (!files.length) files = [...clipboard.files].filter(file => file.type.startsWith('image/'))
  if (!files.length) return
  event.preventDefault()
  if (draftImages.value.length + files.length > maxChatImages) { error.value = '每条消息最多附加 4 张图片，请先移除不需要的图片'; return }
  error.value = ''
  const text = clipboard.getData('text/plain')
  if (text && input.value) {
    const start = input.value.selectionStart, end = input.value.selectionEnd
    draft.value = (draft.value.slice(0, start) + text + draft.value.slice(end)).slice(0, 24000)
    void nextTick(() => input.value?.setSelectionRange(start + text.length, start + text.length))
  }
  for (const file of files) {
    const id = typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : 'image-' + Date.now() + '-' + Math.random().toString(36).slice(2)
    draftImages.value.push({ id, name: file.name || '粘贴图片', url: URL.createObjectURL(file), state: 'loading' })
    const item = draftImages.value.find(image => image.id === id)!
    void addImage(file, item)
  }
}

function clampPosition() {
  viewport.width = window.innerWidth; viewport.height = window.innerHeight
  position.x = position.dock === 'right' ? Math.max(4, viewport.width - avatarWidth.value - 4) : position.dock === 'left' ? 4 : Math.max(4, Math.min(viewport.width - avatarWidth.value - 4, position.x))
  position.y = Math.max(8, Math.min(Math.max(8, viewport.height - avatarHeight.value - 8), position.y))
}
function storePosition() {
  try { localStorage.setItem(storageKey.value, JSON.stringify({ x: position.x / Math.max(1, viewport.width - avatarWidth.value - 4), y: position.y / Math.max(1, viewport.height - avatarHeight.value - 8), dock: position.dock })) } catch { /* 禁用存储时仍可在本次会话拖动助手。 */ }
}
function restorePosition() {
  try {
    const value = JSON.parse(localStorage.getItem(storageKey.value) || 'null')
    if (value && Number.isFinite(value.x) && Number.isFinite(value.y) && ['', 'left', 'right'].includes(value.dock)) {
      position.dock = value.dock; position.x = value.x * Math.max(1, viewport.width - avatarWidth.value - 4); position.y = value.y * Math.max(1, viewport.height - avatarHeight.value - 8)
    }
  } catch { /* 位置记录异常时使用默认右侧位置。 */ }
  clampPosition()
}
function scheduleHide() { clearTimeout(idleTimer); if (props.showAssistant && settings.value.assistantHideSeconds > 0 && !opened.value && !dragging.value && position.dock && !launcher.value?.matches(':focus-visible, :hover')) idleTimer = setTimeout(() => { peeking.value = true; greeting.value = false }, settings.value.assistantHideSeconds * 1000) }
function reveal() { clearTimeout(idleTimer); peeking.value = false }
function pointerDown(event: PointerEvent) {
  if (event.button !== 0) return
  suppressClick = false
  const left = projectedX.value
  reveal()
  position.x = Math.max(4, Math.min(viewport.width - avatarWidth.value - 4, left))
  drag = { id: event.pointerId, x: event.clientX, y: event.clientY, left: position.x, top: position.y, moved: false }
  launcher.value?.setPointerCapture(event.pointerId)
}
function pointerMove(event: PointerEvent) {
  if (!drag || drag.id !== event.pointerId) return
  const dx = event.clientX - drag.x, dy = event.clientY - drag.y
  if (Math.abs(dx) + Math.abs(dy) < 6 && !drag.moved) return
  drag.moved = true; dragging.value = true; greeting.value = false; position.dock = ''
  position.x = Math.max(4, Math.min(Math.max(4, viewport.width - avatarWidth.value - 4), drag.left + dx))
  position.y = Math.max(8, Math.min(Math.max(8, viewport.height - avatarHeight.value - 8), drag.top + dy))
}
function pointerUp(event: PointerEvent) {
  if (!drag || drag.id !== event.pointerId) return
  suppressClick = drag.moved
  if (drag.moved) {
    if (position.x < 64) { position.x = 4; position.dock = 'left' }
    else if (position.x > viewport.width - avatarWidth.value - 68) { position.x = Math.max(4, viewport.width - avatarWidth.value - 4); position.dock = 'right' }
    storePosition()
  }
  drag = undefined; dragging.value = false
  if (launcher.value?.hasPointerCapture(event.pointerId)) launcher.value.releasePointerCapture(event.pointerId)
  scheduleHide()
}
function launcherClick() { if (suppressClick) { suppressClick = false; return }; void openChat() }
function stopPolling() { generation++; clearTimeout(timer) }
async function scrollBottom(force = false) {
  const element = messages.value
  const follow = force || !element || element.scrollHeight - element.scrollTop - element.clientHeight < 130
  await nextTick()
  if (follow && messages.value) messages.value.scrollTop = messages.value.scrollHeight
}
async function loadHistory(token: number) {
  const value = await api<AssistantConversation[]>('/api/ai/conversations')
  if (token === generation && !disposed) conversations.value = value
}
async function loadConfig(token: number) {
  const value = await api<AIConfiguration>('/api/ai/config')
  if (token !== generation || disposed) return
  config.value = value
  modelKey.value = JSON.stringify([value.defaultProviderId, value.defaultModelId])
  if (!choices.value.some(item => item.key === modelKey.value)) modelKey.value = choices.value[0]?.key || ''
}
function assign(detail: AssistantConversationDetail) { agentPermissions.value = emptyAgentPermissions(); clearImages(); conversation.value = detail.conversation; records.value = detail.records; attachedPrompt.value = detail.records.length ? '' : detail.preview || ''; draft.value = ''; pendingRequest = undefined }
async function poll(token: number) {
  if (disposed || !opened.value || token !== generation || !conversation.value || !waiting.value) return
  try {
    const detail = await api<AssistantConversationDetail>(`/api/ai/conversations/${encodeURIComponent(conversation.value.id)}`)
    if (token !== generation || !opened.value) return
    const wasWaiting = waiting.value
    records.value = detail.records; conversation.value = detail.conversation
    void scrollBottom()
    if (wasWaiting && !waiting.value) { emit('changed'); void loadHistory(token) }
  } catch (cause) { if (token === generation) error.value = (cause as Error).message }
  if (token === generation && opened.value && waiting.value) timer = setTimeout(() => { void poll(token) }, 3000)
}
async function showPanel() {
  opened.value = true; reveal(); greeting.value = false
  await nextTick(); panel.value?.focus()
}
async function openChat() {
  await showPanel()
  stopPolling(); const token = generation
  loading.value = true; error.value = ''; submitting.value = false
  try {
    await Promise.all([loadHistory(token), loadConfig(token)])
    if (token !== generation) return
    if (conversation.value) {
      const detail = await api<AssistantConversationDetail>(`/api/ai/conversations/${encodeURIComponent(conversation.value.id)}`)
      if (token !== generation) return
      records.value = detail.records; conversation.value = detail.conversation
    }
    if (waiting.value) timer = setTimeout(() => { void poll(token) }, 3000)
    void scrollBottom(true)
  } catch (cause) { if (token === generation) error.value = (cause as Error).message }
  finally { if (token === generation) loading.value = false }
}
async function openSource(source: { taskId?: string; recordId?: string }) {
  terminalContext.value = null
  sqlContext.value = null
  await showPanel(); stopPolling(); const token = generation
  loading.value = true; submitting.value = false; error.value = ''
  try {
    const [detail] = await Promise.all([post<AssistantConversationDetail>('/api/ai/conversations', source), loadConfig(token), loadHistory(token)])
    if (token !== generation) return
    assign(detail); historyOpen.value = false
    if (waiting.value) timer = setTimeout(() => { void poll(token) }, 3000)
    void scrollBottom(true)
  } catch (cause) { if (token === generation) error.value = (cause as Error).message }
  finally { if (token === generation) loading.value = false }
}
function openTask(taskId: string) { return openSource({ taskId }) }
function openRecord(recordId: string) { return openSource({ recordId }) }
async function selectConversation(item: AssistantConversation) {
  if (submitting.value || deleting.value) return
  terminalContext.value = null
  sqlContext.value = null
  stopPolling(); const token = generation
  loading.value = true; error.value = ''
  try {
    const detail = await api<AssistantConversationDetail>(`/api/ai/conversations/${encodeURIComponent(item.id)}`)
    if (token !== generation) return
    assign(detail); historyOpen.value = false
    if (waiting.value) timer = setTimeout(() => { void poll(token) }, 3000)
    void scrollBottom(true)
  } catch (cause) { if (token === generation) error.value = (cause as Error).message }
  finally { if (token === generation) loading.value = false }
}
function newChat() {
  agentPermissions.value = emptyAgentPermissions()
  if (submitting.value || deleting.value) return
  terminalContext.value = null
  sqlContext.value = null
  clearImages(); stopPolling(); conversation.value = null; records.value = []; attachedPrompt.value = ''; draft.value = ''; error.value = ''; loading.value = false; historyOpen.value = false; pendingRequest = undefined
  void nextTick(() => input.value?.focus())
}
async function openSQL(target: string, context: string) {
  if (submitting.value || deleting.value || waiting.value || loading.value) { await showPanel(); error.value = '当前会话正在处理，请完成后再发起 SQL 问题。'; return }
  if ((draft.value.trim() || attachedPrompt.value.trim() || draftImages.value.length) && !(await desktopConfirm('当前助手有未发送内容，开始 SQL 对话会清除这些内容，确定继续？'))) { await showPanel(); return }
  await openChat()
  if (loading.value || submitting.value || deleting.value || waiting.value) return
  newChat()
  sqlContext.value = { target, conversationId: '' }
  attachedPrompt.value = context
  await nextTick(); input.value?.focus()
}
async function openTerminal(target: string, context: string) {
  if (submitting.value || deleting.value || waiting.value || loading.value) { await showPanel(); error.value = '当前会话正在处理，请完成后再发起终端问题。'; return }
  if ((draft.value.trim() || attachedPrompt.value.trim() || draftImages.value.length) && !(await desktopConfirm('当前助手有未发送内容，附加终端上下文会替换这些内容，确定继续？'))) { await showPanel(); return }
  await openChat()
  if (error.value || loading.value || submitting.value || deleting.value || waiting.value) return
  const id = terminalConversations.get(target)
  if (id && conversations.value.some(item => item.id === id)) {
    await selectConversation(conversations.value.find(item => item.id === id)!)
    if (error.value) return
  } else newChat()
  terminalContext.value = { target, conversationId: conversation.value?.id || '' }
  sqlContext.value = null
  attachedPrompt.value = context
  await nextTick(); input.value?.focus()
}
function shellCommands(answer: string) {
  // 只提取明确的单行 shell 命令，不将多行脚本拼接成可执行内容。
  return [...answer.matchAll(/```(?:bash|sh|shell|zsh)[ \t]*\r?\n([\s\S]*?)```/gi)]
    .map(match => (match[1] || '').trim())
    .filter(command => command && command.length <= 4000 && !/[\x00-\x1f\x7f-\x9f\u2028\u2029]/.test(command))
    .filter((command, index, commands) => commands.indexOf(command) === index)
}
function sqlBlocks(answer: string) { return [...answer.matchAll(/```sql[ \t]*\r?\n([\s\S]*?)```/gi)].map(match => match[1]?.trim() || '').filter(Boolean) }
function maximizePanel() { if (props.standalone) void window.opsdeckAssistant?.command('maximize'); else fullscreen.value = !fullscreen.value }
function closePanel() { if (props.standalone) { void window.opsdeckAssistant?.command('hide'); return };  opened.value = false; fullscreen.value = false; stopPolling(); submitting.value = false; scheduleHide(); if (props.showAssistant) void nextTick(() => launcher.value?.focus()) }
async function toggleHistory() {
  historyOpen.value = !historyOpen.value
  if (historyOpen.value) { try { await loadHistory(generation) } catch (cause) { error.value = (cause as Error).message } }
}
async function syncHistory() {
  if (!opened.value) return
  const currentID = conversation.value?.id
  try {
    await loadHistory(generation)
    if (currentID && !conversations.value.some(item => item.id === currentID)) newChat()
    else if (currentID) await selectConversation(conversation.value!)
  } catch (cause) { error.value = (cause as Error).message }
}
async function removeConversation(item?: AssistantConversation) {
  if (deleting.value || submitting.value || loading.value) return
  if (!(await desktopConfirm(item ? `删除会话「${item.title}」及全部问答？此操作无法恢复。` : '清空当前账号所有会话及全部问答？此操作无法恢复。'))) return
  deleting.value = true; error.value = ''
  try {
    await api(`/api/ai/conversations${item ? '/' + encodeURIComponent(item.id) : ''}`, { method: 'DELETE' })
    if (!item || conversation.value?.id === item.id) { deleting.value = false; newChat(); deleting.value = true }
    await loadHistory(generation); emit('changed')
  } catch (cause) { error.value = (cause as Error).message }
  finally { deleting.value = false }
}
async function stopAgent(id: string) {
  try { await post(`/api/ai/records/${encodeURIComponent(id)}/stop`, {}); records.value = records.value.map(item => item.id === id ? { ...item, agentStopped: true } : item) }
  catch (cause) { error.value = (cause as Error).message }
}
async function send() {
  if (!canSend.value || !selectedModel.value) return
  submitting.value = true; error.value = ''; const token = generation
  const prompt = attachedPrompt.value.trim() + (attachedPrompt.value.trim() && draft.value.trim() ? '\n\n用户补充：\n' : '') + draft.value.trim()
  const imageIds = draftImages.value.map(item => item.image!.id)
  const imageSignature = imageIds.join(',')
  const permissionSignature = JSON.stringify(agentPermissions.value)
  try {
    if (new TextEncoder().encode(prompt).length > 48 * 1024) throw new Error('本次问题超过 48 KiB，请精简故障日志或问题后重试')
    if (!conversation.value) {
      const detail = await post<AssistantConversationDetail>('/api/ai/conversations', {})
      if (token !== generation) return
      conversation.value = detail.conversation; records.value = detail.records
      if (sqlContext.value) sqlContext.value.conversationId = detail.conversation.id
      if (terminalContext.value) {
        terminalContext.value.conversationId = detail.conversation.id
        terminalConversations.set(terminalContext.value.target, detail.conversation.id)
      }
    }
    const id = conversation.value.id
    if (!pendingRequest || pendingRequest.conversationId !== id || pendingRequest.prompt !== prompt || pendingRequest.imageSignature !== imageSignature || pendingRequest.permissionSignature !== permissionSignature) pendingRequest = { conversationId: id, prompt, imageSignature, permissionSignature, requestId: typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : `ask-${Date.now()}-${Math.random().toString(36).slice(2)}` }
    const requestId = pendingRequest.requestId
    const result = await post<AssistantRecord>(`/api/ai/conversations/${encodeURIComponent(id)}/messages`, { prompt, imageIds, providerId: selectedModel.value.providerId, model: selectedModel.value.model, requestId, releaseGrant: agentPermissions.value.releaseGrant, allowCodeWrite: agentPermissions.value.allowCodeWrite })
    if (token !== generation) return
    records.value = [...records.value.filter(item => item.id !== result.id), result]
    // 另一标签页已有请求时后端返回原轮次；此时保留尚未发送的新草稿。
    if (result.requestId === requestId) { agentPermissions.value = emptyAgentPermissions(); clearImages(false); attachedPrompt.value = ''; draft.value = ''; pendingRequest = undefined }
    else error.value = '这段会话已有一轮正在等待回答，已打开原任务。你的新问题已保留，回答完成后可继续发送。'
    emit('changed'); void loadHistory(token); void scrollBottom(true)
    if (aiPending(result)) timer = setTimeout(() => { void poll(token) }, 3000)
  } catch (cause) {
    if (token === generation) {
      error.value = (cause as Error).message
      // 网络不确定时只读取当前状态，不自动重发付费请求；重试仍使用同一个请求编号。
      if (conversation.value) {
        try {
          const detail = await api<AssistantConversationDetail>(`/api/ai/conversations/${encodeURIComponent(conversation.value.id)}`)
          if (token === generation) {
            records.value = detail.records
            if (waiting.value) timer = setTimeout(() => { void poll(token) }, 3000)
          }
        } catch { /* 保留原始错误和草稿，用户可以重新打开历史会话核对。 */ }
      }
    }
  }
  finally { if (token === generation) submitting.value = false }
}
function inputKey(event: KeyboardEvent) { if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); void send() } }
function answerIncomplete(record: AssistantRecord) {
  return record.answer.endsWith('（回答已达到本次输出长度上限，可能尚未完整。）') || record.answer.endsWith('（本次回答未完整结束，请结合输出额度和平台状态核对。）')
}
async function continueAnswer() {
  // 仅由用户主动续问，沿用会话上下文和原有幂等保护，不自动追加付费请求或覆盖草稿。
  if (draft.value.trim() || attachedPrompt.value.trim() || draftImages.value.length || !selectedModel.value || loading.value || submitting.value || waiting.value || deleting.value) return
  draft.value = '请接着上一条未完成的回答继续，从中断处往下写，不要重复已经回答的内容。请优先给出剩余的排查步骤和修复建议，保持简洁完整。'
  await send()
}
function panelKey(event: KeyboardEvent) {
  if (event.key === 'Escape') { event.stopPropagation(); closePanel() }
  if (event.key !== 'Tab' || !fullscreen.value || !panel.value) return
  const nodes = [...panel.value.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex="0"]')].filter(item => item.offsetParent !== null)
  const first = nodes[0], last = nodes.at(-1)
  if (!first) { event.preventDefault(); panel.value.focus() }
  else if (event.shiftKey && (document.activeElement === first || document.activeElement === panel.value)) { event.preventDefault(); last?.focus() }
  else if (!event.shiftKey && (document.activeElement === last || document.activeElement === panel.value)) { event.preventDefault(); first.focus() }
}
watch(() => props.showAssistant, value => { if (value) scheduleHide(); else reveal() })
watch(settings, () => { reveal(); clampPosition(); scheduleHide() }, { deep: true })
watch(() => props.companion?.key, value => { if (value) { reveal(); greeting.value = false; scheduleHide() } })
watch(opened, value => emit('open-change', value), { flush: 'sync' })
watch([opened, records, draft, draftImages, attachedPrompt, submitting], () => { if (!props.standalone) presentation.recordIds = opened.value ? records.value.map(record => record.id) : []; if (props.standalone) void window.opsdeckAssistant?.command('chat-status', { recordIds: opened.value ? records.value.map(record => record.id) : [], unsaved: !!draft.value.trim() || !!attachedPrompt.value.trim() || !!draftImages.value.length, busy: submitting.value }) }, { deep: true })
onMounted(() => { restorePosition(); scheduleHide(); window.addEventListener('resize', clampPosition); greetingTimer = setTimeout(() => { greeting.value = false }, 6500) })
onUnmounted(() => { disposed = true; clearImages(); stopPolling(); clearTimeout(idleTimer); clearTimeout(greetingTimer); window.removeEventListener('resize', clampPosition) })
const hasUnsaved = computed(() => !!draft.value.trim() || !!attachedPrompt.value.trim() || !!draftImages.value.length || submitting.value)
defineExpose({ hasUnsaved: () => hasUnsaved.value, openTask, openRecord, openChat, openSQL, openTerminal, closePanel, syncHistory })
</script>

<template>
  <Teleport to="body">
    <span hidden :data-desktop-unsaved="hasUnsaved ? 'true' : undefined" :data-desktop-upload-active="submitting ? 'true' : undefined" aria-hidden="true"></span>
    <aside v-if="showAssistant && companion && !opened && !dragging" class="assistant-task-cue" :class="companion.tone" :style="companionStyle" aria-label="小柚任务提示"><div class="assistant-cue-heading"><strong role="status">{{ companion.title }}</strong><button type="button" aria-label="关闭本次任务提示" @click="emit('dismiss-companion')"><Icon name="close" :size="14"/></button></div><p>{{ companion.message }}</p><div class="assistant-cue-actions"><button type="button" @click="emit('inspect-task', companion.taskId)">查看详情</button><button v-if="companion.analyze" type="button" :disabled="loading || submitting || deleting || waiting || !!draft.trim() || !!draftImages.length || !!attachedPrompt" @click="emit('analyze-task', companion.taskId)">让小柚帮忙分析</button></div></aside>
    <div v-if="showAssistant" v-show="!opened" class="assistant-launcher-wrap" :class="{ dragging, peeking, 'dock-left': position.dock === 'left' }" :style="launcherStyle" @pointerenter="reveal" @pointerleave="scheduleHide">
      <span v-if="greeting && !peeking" class="assistant-greeting">你好呀，我是小柚 ♡</span>
      <button ref="launcher" type="button" class="assistant-launcher" :class="companion ? 'companion-' + companion.tone : ''" title="小柚 AI 助手 · 点击聊天，拖动可移动" aria-label="打开小柚 AI 助手，可拖动移动位置" @pointerdown="pointerDown" @pointermove="pointerMove" @pointerup="pointerUp" @pointercancel="pointerUp" @click="launcherClick" @focus="reveal" @blur="scheduleHide"><Live2DAvatar v-if="liveAppearance && !opened" :model="liveAppearance" :paused="peeking || opened" :waiting="waiting || companion?.tone === 'working'" :waving="greeting || companion?.tone === 'success'" /><AssistantGirl v-else :waiting="waiting || companion?.tone === 'working'" :waving="greeting || companion?.tone === 'success'" /></button>
      <span class="assistant-handle" aria-hidden="true">···</span>
    </div>
    <section v-if="opened" ref="panel" class="assistant-chat" :class="{ fullscreen }" :role="fullscreen ? 'dialog' : 'complementary'" :aria-modal="fullscreen ? true : undefined" aria-labelledby="assistant-chat-title" tabindex="-1" @keydown="panelKey">
      <header class="assistant-chat-heading"><span class="assistant-avatar"><img v-if="liveAppearance && assistantPortraits[liveAppearance]" class="assistant-portrait" :src="assistantPortraits[liveAppearance]" :alt="`${liveAppearance} 助手头像`" /><AssistantGirl v-else small /></span><div class="assistant-heading-copy"><h2 id="assistant-chat-title">小柚 <span>智能体</span></h2><p v-if="waiting">正在处理任务…</p></div><div class="assistant-heading-actions"><button type="button" class="assistant-icon-button" :class="{ selected: historyOpen }" title="历史会话" aria-label="历史会话" :aria-expanded="historyOpen" @click="toggleHistory"><Icon name="history" :size="18" /></button><button type="button" class="assistant-icon-button" title="新会话" aria-label="新会话" :disabled="submitting" @click="newChat"><Icon name="plus" :size="19" /></button><button type="button" class="assistant-icon-button" :title="fullscreen ? '还原窗口' : '全屏显示'" :aria-label="fullscreen ? '还原窗口' : '全屏显示'" @click="maximizePanel"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path v-if="!fullscreen" d="M8 3H3v5m13-5h5v5M3 16v5h5m8 0h5v-5" /><path v-else d="M3 8h5V3m8 0v5h5M8 21v-5H3m18 0h-5v5" /></svg></button><button type="button" class="assistant-icon-button" title="关闭" aria-label="关闭 AI 助手" @click="closePanel"><Icon name="close" :size="19" /></button></div></header>
        <aside v-if="companion" class="assistant-task-inline" aria-label="小柚任务状态"><strong>{{ companion.title }}</strong><p>{{ companion.message }}</p><div class="assistant-cue-actions"><button type="button" @click="emit('inspect-task', companion.taskId)">查看详情</button><button v-if="companion.analyze" type="button" :disabled="loading || submitting || deleting || waiting || !!draft.trim() || !!draftImages.length || !!attachedPrompt" title="有未发送草稿或正在回答时，请先处理当前对话" @click="emit('analyze-task', companion.taskId)">整理故障上下文</button><button type="button" @click="emit('dismiss-companion')">关闭提示</button></div></aside>
      <div class="assistant-workspace">
        <aside v-if="historyOpen" class="assistant-history"><div class="assistant-history-heading"><strong>历史会话</strong><button type="button" class="assistant-icon-button assistant-delete" title="清空所有会话" aria-label="清空所有会话" :disabled="deleting || submitting || loading || !conversations.length" @click="removeConversation()"><Icon name="trash" :size="15" /></button><button type="button" class="assistant-icon-button" aria-label="关闭历史会话" @click="historyOpen = false"><Icon name="close" :size="16" /></button></div><input v-model="historySearch" placeholder="搜索会话" aria-label="搜索历史会话" /><div class="assistant-history-items"><div v-for="item in history" :key="item.id" class="assistant-history-row" :class="{ selected: conversation?.id === item.id }"><button type="button" class="assistant-history-select" :disabled="submitting || deleting || loading" @click="selectConversation(item)"><strong>{{ item.title }}</strong><small>{{ aiTime(item.updated) }}{{ item.taskId ? ' · 故障排查' : '' }}</small></button><button type="button" class="assistant-icon-button assistant-delete" :disabled="submitting || deleting || loading" :title="`删除会话：${item.title}`" :aria-label="`删除会话：${item.title}`" @click="removeConversation(item)"><Icon name="trash" :size="15" /></button></div><p v-if="!history.length" class="assistant-muted">暂无历史会话。</p></div></aside>
        <div class="assistant-conversation"><div v-if="conversation" class="assistant-conversation-title"><span>{{ conversation.title }}</span><small>{{ records.length }} 轮对话</small></div><div ref="messages" class="assistant-messages" aria-live="polite"><div v-if="loading" class="assistant-loading"><span class="spinner"></span>正在整理会话…</div><div v-else-if="!records.length" class="assistant-welcome"><span class="assistant-welcome-art"><Live2DAvatar v-if="liveAppearance" :model="liveAppearance" /><AssistantGirl v-else waving /></span><h3>{{ attachedPrompt ? '这次的问题，我们一起看。' : `你好，${user.name || user.username}` }}</h3><p>{{ attachedPrompt ? (terminalContext ? '描述操作需求，或根据终端输出继续排查。命令可填回原终端，由你确认执行。' : sqlContext ? '描述你想查询或修改的数据，我会帮你整理 SQL。' : '已整理本次故障日志。确认内容后发送，我会结合上下文陪你排查。') : '可以让我查询服务器、排查发布问题，或授权我发布已上传的安装包。' }}</p><div v-if="!attachedPrompt" class="assistant-suggestions"><button type="button" @click="draft = '帮我整理发布失败时的排查顺序'; input?.focus()">发布失败，从哪里查起？</button><button type="button" @click="draft = '如何判断容器运行正常但应用业务异常？'; input?.focus()">容器运行 ≠ 业务健康？</button></div></div><template v-else><article v-for="record in records" :key="record.id" class="assistant-round"><div class="assistant-message-user"><span>{{ record.actorName || record.actor || user.name || user.username }}</span><div><ChatImageList v-if="record.images?.length" :images="record.images" @preview="previewImage = $event" /><span>{{ record.prompt }}</span></div></div><div class="assistant-message-ai"><span class="assistant-message-avatar"><img v-if="liveAppearance && assistantPortraits[liveAppearance]" class="assistant-portrait" :src="assistantPortraits[liveAppearance]" :alt="`${liveAppearance} 助手头像`" /><span v-else-if="liveAppearance" class="assistant-portrait-loading" role="img" aria-label="所选助手头像正在加载"><Icon name="sparkles" :size="18" /></span><AssistantGirl v-else small /></span><div class="assistant-answer"><div class="assistant-answer-heading"><strong>小柚</strong><small>{{ record.providerName }} · {{ record.model }}</small></div><p v-if="record.contextNote" class="assistant-context-note"><Icon name="history" :size="13" />{{ record.contextNote }}</p><div v-if="aiPending(record)" class="assistant-thinking" role="status"><i></i><i></i><i></i><span>正在处理，关闭窗口后仍会继续</span></div><AssistantAgentTrace :record="record" :pending="aiPending(record)" @stop="stopAgent" @inspect="emit('inspect-task', $event)" /><AssistantMarkdown v-if="record.answer" :text="record.answer" /><div v-if="sqlContext && conversation?.id === sqlContext.conversationId && record.status === 'succeeded'" class="assistant-sql-actions"><button v-for="(sql, index) in sqlBlocks(record.answer)" :key="index" type="button" class="secondary" @click="emit('use-sql', sqlContext.target, sql)">填入 SQL 编辑器{{ sqlBlocks(record.answer).length > 1 ? ` (${index + 1})` : '' }}</button></div><div v-if="terminalContext && conversation?.id === terminalContext.conversationId && record.status === 'succeeded'" class="assistant-sql-actions"><button v-for="(command, index) in shellCommands(record.answer)" :key="index" type="button" class="secondary" :title="command" @click="emit('use-command', terminalContext.target, command)">填入原终端{{ shellCommands(record.answer).length > 1 ? ' (' + (index + 1) + ')' : '' }} · 不执行</button></div><p v-if="record.error" class="assistant-error">{{ record.error }}</p><button v-if="record.id === records.at(-1)?.id && answerIncomplete(record)" type="button" class="secondary assistant-continue" :disabled="loading || submitting || waiting || deleting || !!draft.trim() || !!attachedPrompt.trim() || !!draftImages.length || !selectedModel" title="继续当前会话，会再次调用所选模型并可能产生费用；已有草稿时请先处理草稿" @click="continueAnswer"><Icon name="arrow-up" :size="14" />继续回答<span>再次调用模型</span></button><div v-if="!aiPending(record)" class="assistant-memory-actions"><button v-if="record.status === 'succeeded'" type="button" @click="closePanel(); emit('remember-record', record.id)">整理为记忆</button><template v-if="record.memoryIds?.length"><span>本次参考：</span><button v-for="(id, index) in record.memoryIds" :key="id" type="button" @click="closePanel(); emit('open-memory', id)">记忆 {{ index + 1 }} ↗</button></template><button v-if="record.captureMemory" type="button" @click="closePanel(); emit('open-memory', '')">查看候选星图</button><small v-if="record.memoryNote">{{ record.memoryNote }}</small></div><small v-if="!aiPending(record)" class="assistant-usage" title="平均输出速度：输出 Token ÷ 模型请求耗时，不含工具执行时间">{{ aiTokenRate(record) }}</small></div></div></article></template></div><p v-if="error" class="assistant-error assistant-request-error" role="alert">{{ error }}</p><div class="assistant-composer"><AssistantAgentControls v-model="agentPermissions" :disabled="loading || submitting || waiting" /><details v-if="attachedPrompt" class="assistant-attached"><summary><span class="assistant-attached-icon"><Icon name="shield" :size="20" /></span><span class="assistant-attached-copy"><strong>{{ terminalContext ? 'SSH 上下文已附加' : sqlContext ? 'SQL 上下文已附加' : '故障日志已附加' }}<span v-if="!sqlContext && !terminalContext">已脱敏</span></strong><small>发送时会一并提供给 AI，点击可检查内容</small></span><span class="assistant-attached-action"><span class="attached-expand-label">查看 / 编辑</span><span class="attached-collapse-label">收起日志</span><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg></span></summary><textarea v-model="attachedPrompt" rows="8" :disabled="submitting || waiting" aria-label="发送给 AI 的上下文"></textarea></details><div class="assistant-input-wrap"><ChatImageList :images="draftImages" removable :disabled="submitting" @remove="removeImage" @preview="previewImage = $event" /><textarea ref="input" v-model="draft" :disabled="loading || submitting || waiting" rows="2" maxlength="24000" :placeholder="waiting ? '等待这轮回答后，就能继续聊啦…' : attachedPrompt ? (terminalContext ? '例如：查看 8080 端口，或解释这段报错…' : sqlContext ? '描述需求，或补充表名和字段…' : '可补充你已经尝试过的操作…') : '问问小柚，支持粘贴图片…'" aria-label="发送给 AI 的问题" @paste="pasteImages" @keydown="inputKey"></textarea><button type="button" class="assistant-send" :disabled="!canSend" title="发送问题" aria-label="发送问题" @click="send"><span v-if="submitting" class="spinner"></span><Icon v-else name="arrow-up" :size="18" /></button></div><p class="assistant-composer-note">Enter 发送 · Shift + Enter 换行<span>支持粘贴图片 · 发送给所选模型</span></p></div></div>
      </div>
    </section>
    <ChatImagePreview :image="previewImage" @close="previewImage = null" />
  </Teleport>
</template>

<style scoped>
/* 2026-11-04 按重设计方案统一样式：对话面板、按钮、输入框、气泡改用设计令牌；去掉写死颜色、渐变感阴影和按压缩放。
   小柚形象本身、浮动拖动与贴边隐藏行为保持不变。旧的单行规则已整理到下方新样式块。 */
.assistant-sql-actions{display:flex;gap:8px;flex-wrap:wrap;margin:8px 0}
.assistant-sql-actions button{font-size:12px;min-height:var(--control-h-sm);padding:3px 10px}
.assistant-portrait{display:block;width:100%;height:100%;object-fit:contain}
.assistant-portrait-loading{display:flex;align-items:center;justify-content:center;width:100%;height:100%;color:var(--text-3)}

/* ---------- 浮动形象（拖动、贴边隐藏行为不变，只统一颜色） ---------- */
.assistant-launcher-wrap{position:fixed;top:0;left:0;width:82px;height:118px;z-index:90;transition:transform var(--d-stage) var(--ease-out);will-change:transform}
.assistant-launcher-wrap.dragging{transition:none}
/* 形象自身的投影用于在浅色页面上分离轮廓，属于形象展示的一部分，保留 */
.assistant-launcher{width:82px;height:110px;padding:0;border:0;background:transparent;touch-action:none;cursor:grab;user-select:none;-webkit-user-select:none;-webkit-tap-highlight-color:transparent;filter:drop-shadow(0 4px 8px rgb(0 0 0 / .12))}
.dragging .assistant-launcher{cursor:grabbing}
.assistant-launcher:focus-visible{outline:2px solid var(--accent);outline-offset:2px;border-radius:var(--radius-lg)}
.assistant-launcher-wrap .assistant-launcher{width:100%;height:calc(100% - 8px);opacity:var(--assistant-opacity,1)}
.assistant-greeting{position:absolute;right:64px;top:12px;padding:4px 8px;border-radius:var(--radius-lg);color:var(--text-1);background:var(--surface);border:1px solid var(--border);font-size:12px;white-space:nowrap;box-shadow:var(--shadow-pop);pointer-events:none}
.dock-left .assistant-greeting{right:auto;left:64px}
.assistant-handle{position:absolute;bottom:2px;left:31px;letter-spacing:2px;color:var(--text-4);font-size:16px;line-height:10px;pointer-events:none}
.assistant-launcher-wrap .assistant-handle{left:calc(50% - 10px)}
/* 形象右上角的任务状态圆点 */
.companion-warning:after,.companion-success:after,.companion-working:after{content:'';position:absolute;right:8px;top:4px;width:10px;height:10px;border-radius:50%;border:2px solid var(--surface);background:var(--info)}
.companion-warning:after{background:var(--warn)}
.companion-success:after{background:var(--ok)}

/* ---------- 形象旁的任务提示浮层 ---------- */
/* 注意：.warning 与全局提示条同名，这里逐项覆盖，避免继承全局的内边距和外边距 */
.assistant-task-cue{position:fixed;z-index:90;width:min(288px,calc(100vw - 24px));margin:0;padding:12px;border:1px solid var(--border);border-left:3px solid var(--info);border-radius:var(--radius-lg);background:var(--surface);color:var(--text-1);box-shadow:var(--shadow-pop);font-size:12px;line-height:1.5;overflow-wrap:anywhere}
.assistant-task-cue.warning{background:var(--surface);color:var(--text-1);border-color:var(--border);border-left-color:var(--warn)}
.assistant-task-cue.success{border-left-color:var(--ok)}
.assistant-cue-heading{display:flex;justify-content:space-between;align-items:center;gap:8px}
.assistant-cue-heading strong{font-size:13px;font-weight:600}
.assistant-cue-heading>button{width:24px;height:24px;padding:0;background:transparent;color:var(--text-3);border-radius:var(--radius)}
.assistant-cue-heading>button:hover{background:var(--surface-2);color:var(--text-1)}
.assistant-task-cue p,.assistant-task-inline p{font-size:12px;line-height:1.6;color:var(--text-2);margin:4px 0 8px}
.assistant-cue-actions{display:flex;gap:8px;flex-wrap:wrap}
.assistant-cue-actions button{min-height:var(--control-h-sm);padding:0 10px;background:var(--surface);color:var(--text-1);font-size:12px;border:1px solid var(--border-strong);border-radius:var(--radius)}
.assistant-cue-actions button:hover:not(:disabled){background:var(--surface-2)}
.assistant-task-inline{flex-shrink:0;padding:8px 16px;background:var(--surface-2);color:var(--text-1);border-bottom:1px solid var(--border);font-size:12px;max-height:168px;overflow:auto}

/* ---------- 对话面板 ---------- */
/* 顶栏 48px，面板从其下方 12px 处展开 */
.assistant-chat{position:fixed;isolation:isolate;z-index:160;right:16px;top:60px;bottom:16px;width:min(512px,calc(100vw - 32px));display:flex;flex-direction:column;background:var(--surface);color:var(--text-1);border:1px solid var(--border);border-radius:var(--radius-lg);box-shadow:var(--shadow-pop);overflow:hidden;outline:none}
.assistant-chat.fullscreen{inset:16px;width:auto;box-shadow:var(--shadow-modal)}
.assistant-chat-heading{display:flex;align-items:center;gap:12px;padding:8px 8px 8px 16px;border-bottom:1px solid var(--border);background:var(--surface);flex-shrink:0}
.assistant-avatar{display:block;width:40px;height:48px;flex:0 0 40px;overflow:hidden;contain:paint;isolation:isolate;pointer-events:none}
.assistant-heading-copy{flex:1;min-width:0}
.assistant-heading-copy h2{display:flex;align-items:center;gap:8px;font-size:16px;font-weight:600;margin:0;color:var(--text-1)}
.assistant-heading-copy h2 span{font-size:12px;font-weight:400;color:var(--text-3);background:var(--surface-2);padding:0 4px;border-radius:var(--radius);line-height:20px}
.assistant-heading-copy p{font-size:12px;color:var(--text-3);margin:2px 0 0;line-height:1.5}
.assistant-heading-actions{display:flex;gap:4px}
.assistant-icon-button{width:28px;height:28px;display:inline-flex;align-items:center;justify-content:center;padding:0;background:transparent;border:0;border-radius:var(--radius);color:var(--text-3)}
.assistant-icon-button:hover:not(:disabled){background:var(--surface-2);color:var(--text-1)}
.assistant-icon-button.selected{background:var(--surface-3);color:var(--text-1)}
.assistant-delete:hover:not(:disabled){color:var(--err);background:var(--err-bg)}
/* 工作区作为历史抽屉的定位容器，抽屉从标题栏下方展开 */
.assistant-workspace{position:relative;display:flex;min-height:0;flex:1}

/* 历史会话 */
.assistant-history{width:224px;flex-shrink:0;display:flex;flex-direction:column;gap:8px;border-right:1px solid var(--border);padding:12px;background:var(--surface-2);min-height:0}
.assistant-chat:not(.fullscreen) .assistant-history{position:absolute;left:0;top:0;bottom:0;z-index:2;width:calc(100% - 44px);box-shadow:var(--shadow-pop)}
.assistant-history-heading{display:flex;justify-content:space-between;align-items:center;gap:4px;font-size:13px;padding-left:4px}
.assistant-history-heading>strong{flex:1;font-weight:600}
.assistant-history>input{font-size:12px;min-width:0}
.assistant-history-items{overflow-y:auto;min-height:0;flex:1}
.assistant-history-row{display:flex;align-items:center;gap:4px;margin-bottom:2px;border-radius:var(--radius);padding:0 4px 0 0}
.assistant-history-row:hover{background:var(--surface-3)}
.assistant-history-row.selected{background:var(--accent-soft)}
.assistant-history-select{display:flex;flex-direction:column;align-items:stretch;gap:2px;flex:1;min-width:0;padding:8px;text-align:left;background:transparent;color:var(--text-1)}
.assistant-history-row>.assistant-delete{flex-shrink:0}
.assistant-history-items strong{font-size:13px;font-weight:500;overflow-wrap:anywhere;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.assistant-history-items small{font-size:12px;color:var(--text-3)}
.assistant-muted{font-size:12px;color:var(--text-3);padding:8px;line-height:1.6}

/* 会话主体 */
.assistant-conversation{min-width:0;flex:1;display:flex;flex-direction:column;min-height:0}
.assistant-conversation-title{display:flex;justify-content:space-between;align-items:center;gap:16px;border-bottom:1px solid var(--border);padding:8px 16px;font-size:12px;color:var(--text-2);flex-shrink:0}
.assistant-conversation-title>span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.assistant-conversation-title small{white-space:nowrap;font-size:12px;color:var(--text-3)}
.assistant-messages{overflow-y:auto;min-height:0;flex:1;overscroll-behavior:contain;padding:16px 16px 8px;scrollbar-width:thin;scrollbar-color:var(--border-strong) transparent}
.assistant-loading{display:flex;align-items:center;justify-content:center;gap:8px;padding:32px;font-size:12px;color:var(--text-3)}

/* 欢迎页 */
.assistant-welcome{padding:16px 4px 24px;display:flex;align-items:center;flex-direction:column;text-align:center}
.assistant-welcome-art{display:block;width:112px;height:132px;margin-bottom:12px}
.assistant-welcome h3{font-size:16px;font-weight:600;color:var(--text-1);margin:0 0 8px;line-height:1.5}
.assistant-welcome p{font-size:12px;color:var(--text-3);max-width:320px;line-height:1.6;margin:0}
.assistant-suggestions{display:flex;gap:8px;flex-wrap:wrap;justify-content:center;margin-top:16px}
.assistant-suggestions button{min-height:var(--control-h-sm);padding:0 12px;background:var(--surface);color:var(--text-2);border:1px solid var(--border-strong);border-radius:var(--radius);font-size:12px}
.assistant-suggestions button:hover{background:var(--surface-2);color:var(--text-1)}

/* 对话气泡 */
.assistant-round{margin:0 auto 24px;max-width:1000px}
.assistant-message-user{display:flex;align-items:flex-end;flex-direction:column;gap:4px;margin-bottom:16px}
.assistant-message-user>span{font-size:12px;color:var(--text-3)}
.assistant-message-user>div{max-width:90%;white-space:pre-wrap;overflow-wrap:anywhere;font-size:13px;line-height:1.6;padding:8px 12px;border-radius:var(--radius-lg);background:var(--accent-soft);color:var(--text-1);max-height:320px;overflow:auto}
.assistant-message-user>:deep(div .chat-image-list){justify-content:flex-end;white-space:normal}
.assistant-message-ai{display:flex;align-items:flex-start;gap:8px}
.assistant-message-avatar{display:block;width:32px;height:40px;flex-shrink:0}
.assistant-answer{min-width:0;flex:1;padding:0 0 4px}
.assistant-answer-heading{display:flex;align-items:center;gap:8px;margin:8px 0}
.assistant-answer-heading strong{font-size:13px;font-weight:600;color:var(--text-1)}
.assistant-answer-heading small{font-size:12px;color:var(--text-3);overflow-wrap:anywhere}
.assistant-context-note{font-size:12px;color:var(--warn);background:var(--warn-bg);border:1px solid var(--warn-border);padding:8px 12px;border-radius:var(--radius);margin:0 0 12px;line-height:1.6;display:flex;gap:8px;align-items:flex-start}
.assistant-context-note svg{flex-shrink:0;margin-top:3px}
.assistant-usage{display:block;font-size:12px;line-height:1.6;color:var(--text-3);margin-top:12px;font-variant-numeric:tabular-nums;overflow-wrap:anywhere}
.assistant-continue{display:flex;align-items:center;gap:8px;margin:12px 0;font-size:12px}
.assistant-continue span{font-size:12px;color:var(--text-3)}
.assistant-memory-actions{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-top:12px}
.assistant-memory-actions button{min-height:24px;padding:0 8px;font-size:12px;border:1px solid var(--border);background:var(--surface);color:var(--accent);border-radius:var(--radius)}
.assistant-memory-actions button:hover{background:var(--surface-2)}
.assistant-memory-actions>span{font-size:12px;color:var(--text-3)}
.assistant-memory-actions small{flex-basis:100%;font-size:12px;color:var(--text-3);line-height:1.6}
/* 回答等待指示：三个圆点交替变暗，属于加载反馈 */
.assistant-thinking{display:flex;align-items:center;gap:4px;padding:8px 0;color:var(--text-3);font-size:12px;flex-wrap:wrap}
.assistant-thinking i{width:6px;height:6px;background:var(--text-4);border-radius:50%;animation:assistant-dot 1.2s ease-in-out infinite}
.assistant-thinking i:nth-child(2){animation-delay:.15s}
.assistant-thinking i:nth-child(3){animation-delay:.3s}
.assistant-thinking>span{margin-left:8px}
@keyframes assistant-dot{0%,100%{opacity:.35}50%{opacity:1}}
.assistant-error{font-size:12px;color:var(--err);background:var(--err-bg);padding:8px 12px;border-radius:var(--radius);line-height:1.6;overflow-wrap:anywhere}
.assistant-request-error{margin:8px 16px 0;max-height:100px;overflow:auto}

/* ---------- 输入区 ---------- */
.assistant-composer{max-height:55%;overflow-y:auto;min-height:100px;padding:12px 16px;background:var(--surface);border-top:1px solid var(--border);flex-shrink:0}
/* 已附加的上下文：用警示色提示“会一并发送给模型”，可展开核对 */
.assistant-attached{margin-bottom:12px;border:1px solid var(--warn-border);border-left:3px solid var(--warn);border-radius:var(--radius-lg);background:var(--warn-bg);overflow:hidden}
.assistant-attached summary{display:flex;align-items:center;gap:8px;padding:8px 12px;color:var(--text-1);cursor:pointer;list-style:none}
.assistant-attached summary::-webkit-details-marker{display:none}
.assistant-attached summary:focus-visible{outline:2px solid var(--accent);outline-offset:-2px;border-radius:var(--radius)}
.assistant-attached-icon{display:flex;align-items:center;justify-content:center;width:32px;height:32px;border:1px solid var(--warn-border);border-radius:var(--radius);background:var(--surface);color:var(--warn);flex-shrink:0}
.assistant-attached-copy{flex:1;min-width:0}
.assistant-attached-copy strong{display:flex;align-items:center;gap:8px;flex-wrap:wrap;font-size:13px;line-height:1.5;font-weight:600;color:var(--text-1)}
.assistant-attached-copy strong>span{font-size:12px;font-weight:400;border:1px solid var(--border);border-radius:var(--radius);padding:0 4px;color:var(--text-2);background:var(--surface)}
.assistant-attached-copy small{display:block;font-size:12px;line-height:1.5;color:var(--text-3);margin-top:2px}
.assistant-attached-action{display:flex;align-items:center;gap:4px;flex-shrink:0;min-height:var(--control-h-sm);padding:0 8px;border:1px solid var(--warn-border);border-radius:var(--radius);background:var(--surface);color:var(--warn);font-size:12px;font-weight:500}
.attached-collapse-label{display:none}
.assistant-attached[open] .attached-expand-label{display:none}
.assistant-attached[open] .attached-collapse-label{display:inline}
.assistant-attached[open] .assistant-attached-action svg{transform:rotate(180deg)}
.assistant-attached[open] summary{border-bottom:1px solid var(--warn-border)}
.assistant-attached textarea{display:block;width:calc(100% - 24px);resize:vertical;background:var(--surface);color:var(--text-1);font:12px/1.6 var(--font-mono);margin:12px;max-height:248px;min-height:128px}
.assistant-input-wrap{display:flex;flex-wrap:wrap;align-items:flex-end;gap:8px;border:1px solid var(--border-strong);border-radius:var(--radius);padding:8px 8px 8px 12px;background:var(--surface);transition:border-color var(--d-snap) var(--ease-out)}
.assistant-input-wrap:focus-within{border-color:var(--accent)}
.assistant-input-wrap>:deep(.chat-image-list){flex-basis:100%;width:100%;margin:0 0 4px}
.assistant-input-wrap textarea{width:100%;min-width:0;flex:1;padding:0;border:0;resize:vertical;min-height:40px;max-height:152px;font-size:13px;line-height:1.6;color:var(--text-1);background:transparent;box-shadow:none}
.assistant-input-wrap textarea::placeholder{color:var(--text-4)}
.assistant-send{width:32px;height:32px;padding:0;display:flex;align-items:center;justify-content:center;border-radius:var(--radius);background:var(--accent);color:var(--accent-text);flex-shrink:0}
.assistant-send:hover:not(:disabled){background:var(--accent-hover)}
.assistant-composer-note{display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap;color:var(--text-4);font-size:12px;line-height:1.5;margin:8px 0 0}

/* ---------- 全屏 ---------- */
.fullscreen .assistant-messages{padding:24px max(24px,calc((100% - 1000px)/2)) 16px}
.fullscreen .assistant-composer{padding:16px max(24px,calc((100% - 1000px)/2))}
.fullscreen .assistant-welcome{padding-top:48px}
.fullscreen .assistant-welcome-art{width:136px;height:160px}
.fullscreen .assistant-message-user>div{max-width:82%}

/* ---------- 窄屏 ---------- */
@media(max-width:700px){
  .assistant-chat{top:80px;right:8px;bottom:8px;width:calc(100vw - 16px)}
  .assistant-chat.fullscreen{inset:8px}
  .assistant-chat-heading{gap:8px;padding:8px 8px 8px 12px}
  .assistant-avatar{width:36px;height:40px}
  .assistant-history,.fullscreen .assistant-history{position:absolute;left:0;top:0;bottom:0;z-index:2;width:calc(100% - 36px);box-shadow:var(--shadow-pop)}
  .assistant-messages,.fullscreen .assistant-messages{padding:16px 12px 8px}
  .assistant-composer,.fullscreen .assistant-composer{padding:12px}
  .assistant-conversation-title{padding:8px 12px}
  .assistant-answer-heading{flex-wrap:wrap;gap:4px}
  .assistant-message-avatar{width:24px;height:32px}
  .assistant-welcome{padding-top:8px}
}
@media(max-width:420px){
  .assistant-attached summary{flex-wrap:wrap}
  .assistant-attached-copy{flex-basis:calc(100% - 40px)}
  .assistant-attached-action{margin-left:40px}
}
@media(prefers-reduced-motion:reduce){
  .assistant-launcher-wrap{transition:none}
  .assistant-thinking i{animation:none}
}
.assistant-message-avatar,.assistant-welcome-art{overflow:hidden;contain:paint;isolation:isolate;pointer-events:none}
.assistant-avatar>:deep(*),.assistant-message-avatar>:deep(*),.assistant-welcome-art>:deep(*){max-width:100%;max-height:100%}
.assistant-heading-actions{flex-shrink:0}
@media(max-height:600px){.assistant-chat{top:8px;bottom:8px}.assistant-welcome-art{height:72px}.assistant-composer{padding:8px 12px}.assistant-task-inline{max-height:90px}}
</style>
