<script setup lang="ts">
// 作者：Lethe；创建日期：2026-11-09。
// 操作日志：按权限查询审计，分页与筛选；快照已在后端脱敏。
import './project.css'
import { onMounted, reactive, ref, watch } from 'vue'
import Pagination from './Pagination.vue'
import { api } from './api'
import { time, type Page } from './projects'
import { actionLabel } from './auditActions'

type AuditEvent = { id: string; actorName: string; action: string; resourceKind: string; resourceId: string; projectId: string; before: string; after: string; reason: string; requestId: string; occurredAt: string }
const items = ref<AuditEvent[]>([])
const total = ref(0)
const page = ref(1)
const pageSize = ref(20)
const filters = reactive({ action: '', actor: '' })
const error = ref('')
const expanded = ref('')
async function load() {
  error.value = ''
  try {
    const params = new URLSearchParams({ page: String(page.value), pageSize: String(pageSize.value), action: filters.action, actor: filters.actor })
    const result = await api<Page<AuditEvent>>('/api/audit-events?' + params)
    items.value = result.items; total.value = result.total
  } catch (e) { error.value = (e as Error).message }
}
watch(() => ({ ...filters }), () => { page.value = 1; void load() })
watch([page, pageSize], load)
onMounted(load)
const resourceLabels: Record<string, string> = { user: '账号', role: '角色', menu: '菜单', project: '项目', work: '工作项', work_type: '工作项类型', deadline_request: '改期申请', work_acceptance: '验收', work_acceptances: '验收', deadline_requests: '改期申请', notification: '通知', delivery: '通知投递' }
</script>

<template>
  <div class="section-heading"><div><h2>操作日志</h2><p>仅显示授权范围内的审计记录；不包含密码、密钥等敏感内容。</p></div></div>
  <div class="pj-toolbar"><input v-model.trim="filters.action" placeholder="动作编码前缀，如 work. 或 role." aria-label="动作" /><input v-model.trim="filters.actor" placeholder="操作人" aria-label="操作人" /></div>
  <p v-if="error" class="pj-error" role="alert">{{ error }}</p>
  <div class="panel table-wrap"><table><thead><tr><th>时间</th><th>操作人</th><th>动作</th><th>目标</th><th>原因</th><th>详情</th></tr></thead><tbody>
    <template v-for="e in items" :key="e.id"><tr><td>{{ time(e.occurredAt) }}</td><td>{{ e.actorName }}</td><td>{{ actionLabel(e.action) }}<small><code>{{ e.action }}</code></small></td><td>{{ resourceLabels[e.resourceKind] || e.resourceKind }}<small>{{ e.resourceId }}</small></td><td>{{ e.reason }}</td><td><button v-if="e.before || e.after" class="text-button" @click="expanded = expanded === e.id ? '' : e.id">{{ expanded === e.id ? '收起' : '查看' }}</button></td></tr>
      <tr v-if="expanded === e.id"><td colspan="6"><pre class="pj-text">变更前：{{ e.before || '—' }}
变更后：{{ e.after || '—' }}
请求：{{ e.requestId }}</pre></td></tr></template>
  </tbody></table></div>
  <Pagination v-if="total > pageSize" v-model:page="page" v-model:page-size="pageSize" :total="total" label="日志" />
</template>
