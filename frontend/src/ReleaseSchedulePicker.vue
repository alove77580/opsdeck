<script setup lang="ts">
// 作者：Lethe；创建日期：2026-11-25。
import { computed } from 'vue'
const props = defineProps<{ modelValue: string; disabled?: boolean; onlyScheduled?: boolean; localMode?: boolean; hasDatabase?: boolean }>()
const emit = defineEmits<{ 'update:modelValue': [value: string] }>()
const localTime = computed(() => {
  if (!props.modelValue) return ''
  const date = new Date(props.modelValue)
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16)
})
function choose(event: Event) {
  const input = event.target as HTMLInputElement
  const value = input.value
  if (!value || !Number.isFinite(new Date(value).getTime())) { input.value = localTime.value; return }
  emit('update:modelValue', new Date(value).toISOString())
}
function enable(event: Event) {
  emit('update:modelValue', (event.target as HTMLInputElement).checked ? new Date(Date.now() + 10 * 60000).toISOString() : '')
}
</script>
<template>
  <div class="release-schedule">
    <label v-if="!onlyScheduled" class="ui-switch-label schedule-toggle"><input type="checkbox" role="switch" class="ui-switch ui-switch-sm" :checked="!!modelValue" :disabled="disabled" @change="enable" /><span>定时发布</span></label>
    <template v-if="modelValue || onlyScheduled"><label>计划时间（本机时区：{{ Intl.DateTimeFormat().resolvedOptions().timeZone }}）<input type="datetime-local" :value="localTime" :disabled="disabled" required @change="choose" /></label><p v-if="localMode && !hasDatabase">将提前上传到目标服务器，退出桌面端或关机不影响准点执行。开始前可在发布记录中修改或取消。</p><p v-else-if="localMode && hasDatabase">含数据库变更的定时任务需保持引擎在线，退出桌面端或关机将无法准点执行。</p><p v-else>由服务端保存和执行，关闭客户端不影响。开始前可在发布记录中修改或取消；服务停机后 24 小时内补执行，超过则自动失效。</p></template>
  </div>
</template>
<style scoped>
.release-schedule { margin: 16px 0; padding: 12px; border: 1px solid var(--border); border-radius: 8px; }
.release-schedule label { display: flex; flex-direction: column; gap: 8px; }
.release-schedule .schedule-toggle { flex-direction: row; align-items: center; }
.schedule-toggle input { width: auto; }
.release-schedule p { margin: 8px 0 0; color: var(--text-2); font-size: 12px; }
</style>
