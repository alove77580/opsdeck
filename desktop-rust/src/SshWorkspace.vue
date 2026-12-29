<script setup lang="ts">
import { desktopConfirm } from './desktopDialogs'

// 作者：Lethe；创建日期：2026-10-30。2026-11-04 按重设计方案统一样式。
import { nextTick, ref, watch } from 'vue'
import SshTerminal from './SshTerminal.vue'
import type { Server } from './types'
const props = defineProps<{ server?: Server; servers: Server[]; active: boolean; canWrite: boolean; accountId?: string }>()
const emit = defineEmits<{ 'ask-ai': [target: string, context: string] }>()
const terminals = new Map<number, InstanceType<typeof SshTerminal>>()
async function useAssistantCommand(target: string, command: string) {
  const id = Number(target)
  if (!props.canWrite || !sessions.value.some(session => session.id === id)) return false
  selected.value = id
  await nextTick()
  return terminals.get(id)?.insertCommand(command) || false
}
defineExpose({ useAssistantCommand })
const sessions = ref<{ id: number; server: Server; signature: string }[]>([])
const selected = ref(0)
let sequence = 0
// 配置或权限改变时释放旧连接；普通页面、服务器切换保留各自会话。
const signature = (server: Server) => JSON.stringify(server)
function add() {
  if (!props.server || props.server.readOnly || !props.canWrite) return
  const id = ++sequence
  sessions.value.push({ id, server: { ...props.server }, signature: signature(props.server) })
  selected.value = id
}
async function close(id: number) {
  if (!(await desktopConfirm('关闭此终端及其文件面板？未保存的文件编辑将丢失，SSH 连接会断开。'))) return
  sessions.value = sessions.value.filter(session => session.id !== id)
  if (selected.value === id) selected.value = sessions.value.at(-1)?.id || 0
}
watch([() => props.server?.id, () => props.active, () => props.servers, () => props.canWrite], () => {
  if (!props.canWrite) { sessions.value = []; selected.value = 0; return }
  sessions.value = sessions.value.filter(session => props.servers.some(server => server.id === session.server.id && !server.readOnly && signature(server) === session.signature))
  if (!sessions.value.some(session => session.id === selected.value)) selected.value = sessions.value.at(-1)?.id || 0
  if (!props.active || !props.server) return
  const existing = sessions.value.find(session => session.server.id === props.server?.id)
  if (!sessions.value.some(session => session.id === selected.value && session.server.id === props.server?.id)) {
    if (existing) selected.value = existing.id
    else add()
  }
}, { immediate: true, deep: true })
</script>
<template>
  <section class="ssh-workspace">
    <div class="session-tabs" role="tablist" aria-label="SSH 会话">
      <div v-for="session in sessions" :key="session.id" class="session-tab">
        <button role="tab" :aria-selected="selected === session.id" @click="selected = session.id">{{ session.server.name }} · 终端 {{ session.id }}</button>
        <button :aria-label="'关闭终端 ' + session.id" @click="close(session.id)">×</button>
      </div>
      <button class="secondary" :disabled="!server || server.readOnly || !canWrite" @click="add">＋ 新建终端</button>
    </div>
    <SshTerminal v-for="session in sessions" v-show="selected === session.id" :key="session.id" :ref="value => { if (value) terminals.set(session.id, value as InstanceType<typeof SshTerminal>); else terminals.delete(session.id) }" :account-id="accountId" :server="session.server" :can-write="canWrite" :active="active && selected === session.id" @ask-ai="context => emit('ask-ai', String(session.id), context)" />
  </section>
</template>
<style scoped>
/* 2026-11-04 按重设计方案统一样式：会话标签用紧凑高度，选中用强调色浅底。 */
.session-tabs{display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-bottom:12px}
.session-tabs>.secondary{min-height:var(--control-h-sm);padding:3px 10px;font-size:12px}
.session-tab{display:flex;border:1px solid var(--border-strong);border-radius:var(--radius);overflow:hidden;background:var(--surface)}
.session-tab button{background:var(--surface);color:var(--text-2);min-height:26px;padding:3px 10px;border-radius:0;font-size:12px}
.session-tab button:hover{background:var(--surface-2);color:var(--text-1)}
.session-tab button+button{padding:3px 8px;color:var(--text-3);border-left:1px solid var(--border)}
.session-tab button[aria-selected=true]{background:var(--accent-soft);color:var(--accent);font-weight:500}
</style>
