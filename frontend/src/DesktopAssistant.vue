<script setup lang="ts">
// 作者：Lethe；创建日期：2026-11-17。
import { computed, nextTick, onMounted, onUnmounted, ref } from 'vue'
import { api } from './api'
import FloatingAssistant from './FloatingAssistant.vue'
import AssistantGirl from './AssistantGirl.vue'
import Live2DAvatar from './Live2DAvatar.vue'
import { defaultAssistantSettings } from './assistantAppearance'
import { resetApiSession } from './api'
import type { User } from './types'
import type { AssistantState } from './desktop-assistant'
const bridge = window.opsdeckAssistant!
const pet = bridge.role === 'pet'
const config = ref<AssistantState | null>(null), user = ref<User | null>(null), error = ref(''), dismissed = ref('')
const assistant = ref<InstanceType<typeof FloatingAssistant> | null>(null)
const cue = computed(() => config.value?.foreground && !config.value?.chatVisible && config.value?.cue?.key !== dismissed.value ? config.value?.cue : null)
const settings = computed(() => config.value?.settings || defaultAssistantSettings)
const appearance = computed(() => config.value?.appearance || 'default')
let feedbackTimer: ReturnType<typeof setTimeout> | undefined
function reportError(message: string) {
  if (disposed) return
  clearTimeout(feedbackTimer)
  error.value = message
  feedbackTimer = setTimeout(() => { error.value = '' }, 5000)
}
const gestureActions = new Set(['pointer', 'drag', 'drag-start', 'drag-end', 'compact'])
const supportsCompact = computed(() => typeof config.value?.compact === 'boolean')
async function command(action: string, value?: unknown) {
  if (disposed) return
  try { return await bridge.command(action, value) }
  catch {
    // 旧客户端可能不识别新版手势；边界消息不占用桌宠展示区域。
    if (!gestureActions.has(action)) reportError(action === 'open' ? '聊天暂时无法打开，请稍后重试' : '小柚暂时无法完成操作，请稍后重试')
  }
}
const emitEvent = (name: string, ...args: unknown[]) => command('event', { name, args })
let queue = Promise.resolve(), disposed = false, dragging = false, moved = false, startX = 0, startY = 0
let idleTimer: ReturnType<typeof setTimeout> | undefined
const peeking = computed(() => config.value?.compact === true)
function armIdle() {
  if (idleTimer || dragging || settings.value.assistantHideSeconds <= 0) return
  idleTimer = setTimeout(() => {
    idleTimer = undefined
    if (supportsCompact.value && !dragging && settings.value.assistantHideSeconds > 0 && !cue.value && config.value?.dock && !document.querySelector('.desktop-pet-character:hover,.desktop-pet-cue:hover,:focus-visible')) void command('compact', true)
  }, settings.value.assistantHideSeconds * 1000)
}
function reveal() { clearTimeout(idleTimer); idleTimer = undefined; if (dragging) return; if (supportsCompact.value) void command('compact', false).then(() => command('pointer', true)); else void command('pointer', true); armIdle() }
function leave() { if (dragging || peeking.value) return; void command('pointer', false); armIdle() }

function down(event: PointerEvent) {
  if (event.button !== 0) return
  dragging = true; moved = false; startX = event.screenX; startY = event.screenY
  ;(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId)
  void command('drag-start')
}
function move(event: PointerEvent) {
  if (!dragging) return
  if (Math.hypot(event.screenX - startX, event.screenY - startY) > 5) moved = true
  if (moved) void command('drag')
}
function up() { if (!dragging) return; dragging = false; void command('drag-end'); if (!moved) void command('open') }
async function state(value: AssistantState) {
  const first = !config.value
  config.value = value
  if (pet && first) leave()
  window.dispatchEvent(new CustomEvent('opsdeck:performance-mode', { detail: { enabled: value.performanceMode, managed: true } }))
  if (user.value?.id === value.userId) return
  const account = await api<User>('/api/me')
  if (account.id !== value.userId) throw Error('登录状态已改变，请在主窗口重新登录')
  if (disposed) return
  user.value = account
  await nextTick()
}
const unsubscribe = bridge.onEvent(event => {
  queue = queue.then(async () => {
    if (disposed) return
    if (event.type === 'state') await state(event.value)
    if (event.type === 'invoke' && assistant.value) {
      const target = assistant.value
      const args = event.args || []
      switch (event.method) {
        case 'openChat': await target.openChat(); break
        case 'closePanel': target.closePanel(); break
        case 'syncHistory': await target.syncHistory(); break
        case 'openTask': if (typeof args[0] === 'string') await target.openTask(args[0]); break
        case 'openRecord': if (typeof args[0] === 'string') await target.openRecord(args[0]); break
        case 'openSQL': if (typeof args[0] === 'string' && typeof args[1] === 'string') await target.openSQL(args[0], args[1]); break
        case 'openTerminal': if (typeof args[0] === 'string' && typeof args[1] === 'string') await target.openTerminal(args[0], args[1]); break
      }
    }
  }).catch(() => { reportError('助手连接暂时中断，请重新打开客户端') })
})
function pointerMove(event: PointerEvent) { if (pet && !(event.target as Element)?.closest('.desktop-pet-character,.desktop-pet-cue,.desktop-pet-handle')) leave() }
function expired() { resetApiSession(); user.value = null; void command('event', { name: 'changed', args: [] }); reportError('登录已失效，请在主窗口重新登录') }
onMounted(() => { document.documentElement.classList.add(pet ? 'desktop-pet-page' : 'desktop-chat-page'); window.addEventListener('autoship-session-expired', expired); if (pet) window.addEventListener('pointermove', pointerMove); void command('ready') })
onUnmounted(() => { disposed = true; unsubscribe(); clearTimeout(idleTimer); clearTimeout(feedbackTimer); window.removeEventListener('autoship-session-expired', expired); window.removeEventListener('pointermove', pointerMove) })
</script>
<template>
  <template v-if="pet && user && config">
    <button v-if="peeking" class="desktop-pet-handle" :class="{ left: config.dock === 'left' }" aria-label="展开小柚桌宠" title="展开小柚桌宠" @pointerenter="reveal" @focus="reveal" @click="reveal" @contextmenu.prevent="command('menu')">‹</button>
    <aside v-if="cue && !peeking" class="desktop-pet-cue" @pointerenter="reveal" @pointerleave="leave"><button class="pet-dismiss" aria-label="关闭本次提示" @click="dismissed = cue.key">×</button><strong>{{ cue.title }}</strong><p>{{ cue.message }}</p><div><button @click="emitEvent('inspect-task', cue.taskId); dismissed = cue.key">查看详情</button><button v-if="cue.analyze" @click="emitEvent('analyze-task', cue.taskId); dismissed = cue.key">让小柚分析</button></div></aside>
    <button v-if="!peeking" class="desktop-pet-character" :class="{ peeking, left: config.dock === 'left' }" :style="{ width: `${Math.min(185, 140 * settings.assistantSize / 100)}px`, opacity: settings.assistantOpacity / 100 }" aria-label="小柚桌宠，点击聊天，拖动移动，右键隐藏" @pointerenter="reveal" @pointerleave="leave" @pointerdown="down" @pointermove="move" @pointerup="up" @pointercancel="up" @contextmenu.prevent="command('menu')"><Live2DAvatar v-if="appearance !== 'default'" :model="appearance" :waiting="cue?.tone === 'working'" :waving="cue?.tone === 'success'"/><AssistantGirl v-else :waiting="cue?.tone === 'working'" :waving="cue?.tone === 'success'"/></button>
  </template>
  <FloatingAssistant v-else-if="user && config" ref="assistant" :user="user" :show-assistant="false" :appearance="appearance" :settings="settings" standalone @changed="emitEvent('changed')" @inspect-task="id => emitEvent('inspect-task', id)" @remember-record="id => emitEvent('remember-record', id)" @open-memory="id => emitEvent('open-memory', id)" @use-sql="(target, sql) => emitEvent('use-sql', target, sql)" @use-command="(target, text) => emitEvent('use-command', target, text)"/>
  <p v-if="error && (!pet || !peeking)" class="desktop-assistant-error" :class="{ 'pet-error': pet }" role="alert">{{ error }}</p>
</template>
<style>
html.desktop-pet-page,html.desktop-pet-page body,html.desktop-pet-page #app{background:transparent!important;overflow:hidden;width:100%;height:100%;min-width:0}
.desktop-pet-character{position:fixed;right:22px;bottom:8px;height:200px;padding:0;background:transparent;border:0;cursor:grab;touch-action:none;user-select:none;transform-origin:bottom center}
.desktop-pet-handle{position:fixed;top:0;right:0;width:20px;height:56px;padding:0;border:1px solid var(--border);border-radius:12px 0 0 12px;background:var(--surface);color:var(--text-2);font-size:20px;box-shadow:none}.desktop-pet-handle.left{left:0;right:auto;border-radius:0 12px 12px 0;transform:rotate(180deg)}.desktop-pet-character:active{cursor:grabbing}.desktop-pet-character>svg{width:100%;height:100%}
.desktop-pet-cue{position:fixed;top:12px;left:10px;right:10px;padding:14px 22px 12px 14px;border:1px solid var(--border);border-radius:12px;background:var(--surface);color:var(--text-1);box-shadow:0 6px 18px #0002;font-size:12px}.desktop-pet-cue p{margin:8px 0;line-height:1.5}.desktop-pet-cue>div{display:flex;gap:8px}.desktop-pet-cue button{font-size:12px;padding:4px 8px}.desktop-pet-cue .pet-dismiss{position:absolute;right:4px;top:3px;background:transparent;color:var(--text-2);padding:2px 6px}
.desktop-chat-page .assistant-chat{position:fixed!important;inset:0!important;width:100%!important;height:100%!important;max-width:none!important;max-height:none!important;border-radius:0!important;border:0!important;transform:none!important}
.desktop-chat-page body{overflow:hidden}.desktop-assistant-error{position:fixed;bottom:0;left:0;right:0;background:var(--surface);color:var(--danger);padding:12px;font-size:12px;z-index:1000;overflow-wrap:anywhere}.desktop-assistant-error.pet-error{top:12px;bottom:auto;left:10px;right:10px;max-height:100px;overflow:auto;border:1px solid var(--border);border-radius:8px;line-height:1.5}
</style>
