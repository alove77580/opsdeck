<script setup lang="ts">
// 作者：Lethe；创建日期：2026-11-09。
// 团队工作：有权查看的下级在各项目内的工作量、逾期和阻塞；范围为汇报下级与项目授权的交集。
import { computed, onMounted, ref, watch } from 'vue'
import Pagination from './Pagination.vue'
import { api } from './api'
import { usePagination } from './usePagination'

const props = defineProps<{ projectId: string; refreshKey: number }>()
type Stat = { userId: string; name: string; projectId: string; projectName: string; open: number; overdue: number; blocked: number; pending: number }
const members = ref<Stat[]>([])
const query = ref('')
const note = ref('')
const error = ref('')
const loading = ref(false)
let generation = 0
async function load() {
  const current = ++generation
  loading.value = true
  error.value = ''
  try {
    const result = await api<{ members: Stat[]; scopeNote: string }>(`/api/work-dashboard?scope=team&projectId=${encodeURIComponent(props.projectId)}`)
    if (current === generation) { members.value = result.members; note.value = result.scopeNote }
  } catch (e) { if (current === generation) error.value = (e as Error).message }
  finally { if (current === generation) loading.value = false }
}
const filteredMembers = computed(() => {
  const q = query.value.trim().toLowerCase()
  return q ? members.value.filter(m => `${m.name} ${m.projectName}`.toLowerCase().includes(q)) : members.value
})
const pagination = usePagination(filteredMembers, () => `${props.projectId}|${query.value}`)
watch(() => [props.projectId, props.refreshKey], load)
onMounted(load)
</script>

<template>
  <div class="section-heading"><div><h2>团队工作</h2><p>{{ note || '当前可见范围：汇报下级与项目授权的交集' }}</p></div><button class="secondary" :disabled="loading" @click="load">刷新</button></div>
  <div v-if="members.length" class="pj-toolbar">
    <input v-model.trim="query" class="search" placeholder="搜索成员或项目" aria-label="搜索团队成员或项目" />
    <button v-if="query" type="button" class="secondary" @click="query = ''">重置</button>
    <span class="muted">共 {{ filteredMembers.length }} / {{ members.length }} 条</span>
  </div>
  <p v-if="error" class="pj-error" role="alert">{{ error }}</p>
  <div v-else-if="!members.length" class="panel empty tall"><h3>{{ loading ? '正在加载…' : '暂无可查看的下级工作' }}</h3><p>需要在汇报关系或项目内上级中配置下级，且您对其工作项具备查看授权。</p></div>
  <template v-else>
    <div class="panel table-wrap"><table><thead><tr><th>成员</th><th>项目</th><th>未完成</th><th>逾期</th><th>阻塞</th><th>待验收</th></tr></thead><tbody>
      <tr v-for="m in pagination.items" :key="m.userId + m.projectId"><td>{{ m.name }}</td><td>{{ m.projectName }}</td><td>{{ m.open }}</td><td :class="{ 'inline-error': m.overdue }">{{ m.overdue }}</td><td :class="{ 'inline-error': m.blocked }">{{ m.blocked }}</td><td>{{ m.pending }}</td></tr>
      <tr v-if="!filteredMembers.length"><td colspan="6" class="muted" style="text-align:center;padding:24px">没有符合筛选条件的记录</td></tr>
    </tbody></table></div>
    <Pagination v-if="pagination.total > 0" v-model:page="pagination.page" v-model:page-size="pagination.pageSize" :total="pagination.total" label="团队工作" />
  </template>
</template>
