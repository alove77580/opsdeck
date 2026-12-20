<script setup lang="ts">
// 作者：Lethe；创建日期：2026-11-17。
import { defineAsyncComponent, nextTick, onUnmounted, ref, watch } from 'vue'
const FloatingAssistant = defineAsyncComponent(() => import('./FloatingAssistant.vue'))
import type { User } from './types'
import type { AssistantDisplaySettings } from './assistantAppearance'
import type { CompanionCue } from './taskCompanion'
const props = defineProps<{ user: User; showAssistant: boolean; inlineMode?: boolean; appearance?: string; settings?: AssistantDisplaySettings; companion?: CompanionCue | null; companionEnabled?: boolean; serverId?: string }>()
const emit = defineEmits(['changed', 'open-change', 'inspect-task', 'analyze-task', 'remember-record', 'open-memory', 'use-sql', 'use-command', 'dismiss-companion'])
const inlineRef = ref<InstanceType<typeof FloatingAssistant> | null>(null)
const bridge = window.opsdeckAssistant!
const unsubscribe = bridge.onEvent(event => {
  if (event.type === 'event' && event.name === 'inline-invoke') { void invoke(String(event.args?.[0]), ...(Array.isArray(event.args?.[1]) ? event.args[1] : [])); return }
  if (event.type === 'event' && event.name && ['changed', 'open-change', 'inspect-task', 'analyze-task', 'remember-record', 'open-memory', 'use-sql', 'use-command'].includes(event.name)) emit(event.name as 'changed', ...(event.args || []))
})
watch(() => [props.user.id, props.inlineMode, props.appearance, props.settings, props.companion, props.companionEnabled, props.serverId], () => {
  void bridge.command('sync', JSON.parse(JSON.stringify({ userId: props.user.id, inlineMode: props.inlineMode, appearance: props.appearance, settings: props.settings, cue: props.companion, companionEnabled: props.companionEnabled, serverId: props.serverId }))).catch(error => console.error('桌面助手同步失败', error))
}, { immediate: true, deep: true })
async function invoke(method: string, ...args: unknown[]) {
  if (!props.inlineMode) return bridge.command('invoke', { method, args })
  await nextTick()
  const target = inlineRef.value as unknown as Record<string, (...values: unknown[]) => unknown> | null
  if (['openChat', 'openTask', 'openRecord', 'openSQL', 'openTerminal', 'closePanel', 'syncHistory'].includes(method)) return target?.[method]?.(...args)
}
defineExpose({ hasUnsaved: () => !!inlineRef.value?.hasUnsaved(), openChat: () => invoke('openChat'), openTask: (id: string) => invoke('openTask', id), openRecord: (id: string) => invoke('openRecord', id), openSQL: (target: string, context: string) => invoke('openSQL', target, context), openTerminal: (target: string, context: string) => invoke('openTerminal', target, context), closePanel: () => invoke('closePanel'), syncHistory: () => invoke('syncHistory') })
onUnmounted(unsubscribe)
</script>
<template><span class="desktop-assistant-proxy" hidden aria-hidden="true"></span><FloatingAssistant v-if="inlineMode" ref="inlineRef" :user="user" :show-assistant="showAssistant" :appearance="appearance" :settings="settings" :companion="companion" @changed="emit('changed')" @open-change="emit('open-change', $event)" @dismiss-companion="emit('dismiss-companion')" @inspect-task="emit('inspect-task', $event)" @analyze-task="emit('analyze-task', $event)" @remember-record="emit('remember-record', $event)" @open-memory="emit('open-memory', $event)" @use-sql="(target, sql) => emit('use-sql', target, sql)" @use-command="(target, command) => emit('use-command', target, command)" /></template>
