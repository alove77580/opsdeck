<script setup lang="ts">
// 作者：Lethe；创建日期：2026-11-25。
import { computed, ref, watch } from 'vue'
import { post } from './api'
import ReleaseSchedulePicker from './ReleaseSchedulePicker.vue'
import type { Task } from './types'
const props = defineProps<{ task: Task; canManage: boolean }>()
const emit = defineEmits<{ changed: [] }>()
const editing = ref(false), at = ref(''), busy = ref(false), error = ref('')
const productionConfirmed = ref(false)
const isRemote = computed(() => !!props.task.releasePlan?.remoteScheduled)
const canSyncRemote = computed(() => {
  if (!isRemote.value || !['scheduled', 'running'].includes(props.task.status) || !props.task.scheduledFor) return false
  return Date.parse(props.task.scheduledFor) <= Date.now()
})
watch([at, editing], () => { productionConfirmed.value = false })
watch(() => props.task.scheduledFor, value => { at.value = value || ''; editing.value = false }, { immediate: true })
async function save(cancel: boolean) {
  if (busy.value) return
  busy.value = true; error.value = ''
  try {
    const database = props.task.kind === 'database'
    await post(`/api/${database ? 'database-releases' : 'tasks'}/${props.task.id}/schedule`, { cancel, scheduledFor: cancel ? undefined : at.value, ...(database ? { productionConfirmed: productionConfirmed.value } : {}) })
    editing.value = false; emit('changed')
  } catch (e) { error.value = (e as Error).message }
  finally { busy.value = false }
}
async function syncRemote() {
  if (busy.value) return
  busy.value = true; error.value = ''
  try {
    await post(`/api/tasks/${props.task.id}/sync-remote`, {})
    emit('changed')
  } catch (e) { error.value = (e as Error).message }
  finally { busy.value = false }
}
</script>
<template>
  <section v-if="task.scheduledFor" class="task-schedule">
    <p class="schedule-summary">
      <strong>计划发布时间：</strong>{{ new Date(task.scheduledFor).toLocaleString('zh-CN', { hour12: false }) }}
      <span v-if="task.status === 'scheduled'"> · 等待计划时间</span>
      <span v-if="isRemote" class="badge neutral remote-badge">远端离线定时（{{ task.releasePlan?.remoteScheduler || '自动' }}）</span>
    </p>
    <p v-if="isRemote && task.releasePlan?.remoteSyncedAt" class="muted schedule-sync-meta">最近同步时间：{{ new Date(task.releasePlan.remoteSyncedAt).toLocaleString('zh-CN', { hour12: false }) }}</p>
    <p v-if="isRemote && task.releasePlan?.remoteSyncError" class="warning schedule-sync-meta" role="alert">远端同步异常：{{ task.releasePlan.remoteSyncError }}</p>
    <div v-if="canSyncRemote" class="schedule-actions schedule-sync-actions">
      <button type="button" class="secondary" :disabled="busy" @click="syncRemote">同步远端结果</button>
    </div>
    <template v-if="canManage && ['scheduled', 'queued'].includes(task.status)">
      <ReleaseSchedulePicker v-if="editing" v-model="at" only-scheduled :disabled="busy" :local-mode="isRemote" />
      <label v-if="editing && task.kind === 'database' && task.database?.production" class="checkbox"><input v-model="productionConfirmed" type="checkbox" :disabled="busy" /><span>我已核对生产数据库及新的执行时间</span></label>
      <div class="schedule-actions"><button v-if="!editing" type="button" class="secondary" :disabled="busy" @click="editing = true">修改时间</button><button v-else type="button" class="primary" :disabled="busy || !at || (task.kind === 'database' && task.database?.production && !productionConfirmed)" @click="save(false)">保存时间</button><button type="button" class="secondary" :disabled="busy" @click="save(true)">取消定时发布</button></div>
    </template>
    <p v-if="error" class="warning" role="alert">{{ error }}</p>
  </section>
</template>
<style scoped>
.task-schedule { padding: 12px 0; }
.schedule-summary { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; }
.remote-badge { font-size: 11px; }
.schedule-sync-meta { margin: 6px 0 0; font-size: 12px; }
.schedule-sync-actions { margin: 8px 0; }
.schedule-actions { display: flex; gap: 8px; flex-wrap: wrap; }
</style>
