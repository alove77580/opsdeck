<script setup lang="ts">
// 作者：Lethe；创建日期：2026-12-18。
import { onMounted, onUnmounted, ref } from 'vue'
const props = defineProps<{ maximized?: boolean }>()
const emit = defineEmits<{ action: [value: string] }>()
const restored = ref(false)
function sync(event: Event) { restored.value = Boolean((event as CustomEvent).detail?.maximized) }
onMounted(() => window.addEventListener('yunduo:window-state', sync))
onUnmounted(() => window.removeEventListener('yunduo:window-state', sync))
</script>

<template>
  <div class="desktop-window-controls" role="group" aria-label="窗口控制">
    <button type="button" class="title-icon window-control" title="最小化" aria-label="最小化" @click="emit('action', 'minimize')"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 8h10" /></svg></button>
    <button type="button" class="title-icon window-control" :title="restored || props.maximized ? '还原' : '最大化'" :aria-label="restored || props.maximized ? '还原' : '最大化'" @click="emit('action', 'maximize')"><svg viewBox="0 0 16 16" aria-hidden="true"><path v-if="restored || props.maximized" d="M5.5 5.5v-3h8v8h-3m-8-5h8v8h-8z" /><rect v-else x="3" y="3" width="10" height="10" rx=".5" /></svg></button>
    <button type="button" class="title-icon window-control title-close" title="关闭窗口" aria-label="关闭窗口" @click="emit('action', 'close')"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="m3.5 3.5 9 9m0-9-9 9" /></svg></button>
  </div>
</template>
