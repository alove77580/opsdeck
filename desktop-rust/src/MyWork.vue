<script setup lang="ts">
// 作者：Lethe；创建日期：2026-11-09。
// 我的工作：今日到期、即将到期、逾期、进行中、待验收、待我审批。
import { computed, onMounted, ref, watch } from 'vue'
import { api } from './api'
import WorkProjectTag from './WorkProjectTag.vue'
import { priorityLabels, shortTime, workStatusLabels, type WorkItem } from './projects'

const props = defineProps<{ projectId: string; refreshKey: number }>()
const emit = defineEmits<{ open: [id: string]; approvals: [] }>()
type Buckets = Record<'today' | 'soon' | 'overdue' | 'inProgress' | 'pendingAcceptance', WorkItem[]>
const data = ref<{ buckets: Buckets; approvalsPending: number } | null>(null)
const error = ref('')
const loading = ref(false)
const selected = ref<keyof Buckets>('overdue')
const labels: Record<keyof Buckets, string> = { today: '今日到期', soon: '即将到期（3 天内）', overdue: '已逾期', inProgress: '进行中', pendingAcceptance: '待验收' }
let generation = 0
async function load() {
  const current = ++generation
  loading.value = true
  error.value = ''
  try {
    const result = await api<typeof data.value>(`/api/work-dashboard?scope=me&projectId=${encodeURIComponent(props.projectId)}`)
    if (current === generation) data.value = result
  } catch (e) { if (current === generation) error.value = (e as Error).message }
  finally { if (current === generation) loading.value = false }
}
watch(() => [props.projectId, props.refreshKey], load)
onMounted(load)
const list = computed(() => data.value?.buckets[selected.value] || [])
</script>

<template>
  <div class="section-heading"><div><h2>我的工作</h2><p>本人负责或协作的未完成工作项。</p></div><button class="secondary" :disabled="loading" @click="load">刷新</button></div>
  <p v-if="error" class="pj-error" role="alert">{{ error }}</p>
  <template v-if="data">
    <div class="pj-buckets">
      <button v-for="(label, key) in labels" :key="key" type="button" class="pj-bucket" :class="{ alert: key === 'overdue' && data.buckets[key].length }" :aria-pressed="selected === key" @click="selected = key"><span>{{ label }}</span><strong>{{ data.buckets[key].length }}</strong></button>
      <button type="button" class="pj-bucket" :class="{ alert: data.approvalsPending }" @click="emit('approvals')"><span>待我审批</span><strong>{{ data.approvalsPending }}</strong></button>
    </div>
    <div v-if="!list.length" class="panel empty"><h3>{{ labels[selected] }}：暂无工作项</h3></div>
    <div v-else class="panel table-wrap"><table><thead><tr><th class="work-project-column">项目名称</th><th>编号 / 标题</th><th>所属项目</th><th>优先级</th><th>截止时间</th><th>状态</th></tr></thead><tbody>
      <tr v-for="x in list" :key="x.id" class="clickable-row" tabindex="0" @click="emit('open', x.id)" @keydown.enter="emit('open', x.id)"><td><WorkProjectTag :name="x.workProjectName" /></td><td><strong>{{ x.key }}</strong><small>{{ x.title }}</small></td><td>{{ x.projectName }}</td><td><span :class="['badge', x.priority]">{{ priorityLabels[x.priority] }}</span></td><td>{{ shortTime(x.deadlineAt) }}</td><td><span :class="['badge', x.status]">{{ workStatusLabels[x.status] }}</span> <span v-if="x.overdue" class="badge overdue">逾期</span></td></tr>
    </tbody></table></div>
  </template>
  <div v-else-if="loading" class="panel empty">正在加载…</div>
</template>
