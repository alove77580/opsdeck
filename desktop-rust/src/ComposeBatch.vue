<script setup lang="ts">
// 作者：Lethe；创建日期：2026-10-15。
import Pagination from './Pagination.vue'
import ReleaseSchedulePicker from './ReleaseSchedulePicker.vue'
import { usePagination } from './usePagination'
import { computed, ref, watch } from 'vue'
import { post } from './api'
import { flightRequest } from './releaseFlight'
import type { Container, Server, Task } from './types'
const props = defineProps<{ server: Server; containers: Container[]; canWrite: boolean; stale: boolean }>()
const emit = defineEmits<{ task: [id: string] }>()
const group = ref('')
const selected = ref<string[]>([])
const parallel = ref(2)
const confirmed = ref(false)
const scheduledFor = ref('')
const busy = ref(false)
const error = ref('')
const groups = computed(() => {
  const result = new Map<string, { file: string; project: string; services: Container[] }>()
  for (const c of props.containers) { if (!c.composeFile || !c.project || !c.service) continue; const key = JSON.stringify([c.composeFile, c.project]); if (!result.has(key)) result.set(key, { file: c.composeFile, project: c.project, services: [] }); result.get(key)!.services.push(c) }
  return [...result].map(([key, value]) => ({ key, ...value }))
})
const current = computed(() => groups.value.find(x => x.key === group.value))
watch(group, () => { selected.value = []; confirmed.value = false })
watch(selected, () => { confirmed.value = false }, { deep: true })
watch(() => props.containers, () => { selected.value = []; confirmed.value = false })
async function run() {
  if (!current.value || busy.value) return
  busy.value = true; error.value = ''
  try { const selectedGroup = current.value; const task = await flightRequest('compose', current.value.project || '容器发布', () => post<Task>('/api/servers/' + props.server.id + '/compose-release', { file: selectedGroup.file, project: selectedGroup.project, services: selected.value, parallel: parallel.value, scheduledFor: scheduledFor.value || undefined, confirmed: confirmed.value })); confirmed.value = false; emit('task', task.id) } catch(e) { error.value = (e as Error).message } finally { busy.value = false }
}
const pagination = usePagination(computed(() => current.value?.services || []), () => JSON.stringify([props.server.id, group.value]))
</script>
<template>
  <section class="panel batch-panel"><div class="section-heading"><div><h3>微服务批量发布</h3><p>限制并行构建数量，全部构建完成后仅更新选中的服务。</p></div></div>
    <p v-if="!groups.length">未发现 Compose 项目。使用“脚本管理”绑定培训 auto.sh 后，可一次传入多个服务名执行。</p>
    <template v-else><div class="batch-options"><label>Compose 项目<select v-model="group" :disabled="busy"><option value="">选择项目与配置文件</option><option v-for="item in groups" :key="item.key" :value="item.key">{{ item.project }} · {{ item.file }}</option></select></label><label>最大并行数<input v-model.number="parallel" type="number" min="1" max="8" :disabled="busy" /></label></div>
      <template v-if="current"><div class="batch-services"><label v-for="c in pagination.items" :key="c.id"><input v-model="selected" type="checkbox" :value="c.service" :disabled="busy || c.state !== 'running'" />{{ c.service }} <small>{{ c.state }}</small></label></div><Pagination v-model:page="pagination.page" v-model:page-size="pagination.pageSize" :total="pagination.total" label="微服务" />
        <p>发布前请将新 JAR 和构建资料放到该 Compose 项目使用的目录。此入口适用于配置了 build 的已有单实例服务；依赖服务不会重启。</p>
        <p class="warning">更新会重建所选容器，可能短暂中断服务。工具保护旧镜像并保存配置，更新失败会尝试恢复旧镜像；持久化数据不在恢复范围内。没有健康检查的服务只能确认容器运行。</p>
        <ReleaseSchedulePicker v-model="scheduledFor" :disabled="busy" /><label class="batch-confirm"><input v-model="confirmed" type="checkbox" :disabled="busy" />确认在 {{ server.name }} 更新：{{ selected.join('、') || '尚未选择服务' }}</label>
        <button class="primary" :disabled="busy || stale || !canWrite || server.readOnly || !selected.length || !confirmed" @click="run">{{ busy ? '正在创建任务…' : scheduledFor ? '创建定时发布' : '批量构建并发布' }}</button>
      </template><p v-if="stale" class="inline-error">资源快照尚未更新成功，请先重新发现资源。</p>
    </template><p v-if="error" class="warning" role="alert">{{ error }}</p>
  </section>
</template>
<style scoped>
/* 2026-11-04 按重设计方案统一样式：间距取 4 的倍数。 */
.batch-panel { padding: 16px; margin-bottom: 16px; }
.batch-panel .section-heading h3 { margin: 0; font-size: 14px; }
.batch-options { display: flex; align-items: end; gap: 16px; flex-wrap: wrap; }
.batch-options label { display: flex; flex-direction: column; gap: 4px; font-size: 12px; color: var(--text-2); }
.batch-options label:first-child { flex: 1; }
.batch-services { display: flex; flex-wrap: wrap; gap: 16px; margin: 16px 0; }
.batch-services label, .batch-confirm { display: flex; gap: 8px; align-items: center; }
.batch-services small { color: var(--text-3); font-size: 12px; }
.batch-services input, .batch-confirm input { width: auto; accent-color: var(--accent); }
.batch-confirm { margin: 16px 0; }
select { max-width: 100%; }
</style>
