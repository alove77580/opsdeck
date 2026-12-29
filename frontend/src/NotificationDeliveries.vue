<script setup lang="ts">
// 作者：Lethe；创建日期：2026-11-09。
// 项目通知的渠道个人授权与外部发送记录（含脱敏错误与人工重试）。
import './project.css'
import { onMounted, ref, watch } from 'vue'
import Pagination from './Pagination.vue'
import { api, post, putJSON } from './api'
import { time, type Page } from './projects'
import type { NotificationChannel } from './types'

const emit = defineEmits<{ notify: [message: string, error?: boolean] }>()
type Grant = { channelId: string; projectId: string }
type Delivery = { id: string; recipientName: string; channelName: string; title: string; status: string; attempts: number; nextAttemptAt: string; lastError: string; sentAt?: string; createdAt: string }
const channels = ref<NotificationChannel[]>([])
const grants = ref<Grant[]>([])
const projects = ref<{ id: string; code: string; name: string }[]>([])
const deliveries = ref<Delivery[]>([])
const total = ref(0)
const page = ref(1)
const pageSize = ref(20)
const status = ref('')
const statusLabels: Record<string, string> = { pending: '待发', sending: '发送中', succeeded: '成功', failed: '最终失败', void: '已作废' }
async function load() {
  try {
    const [c, g] = await Promise.all([api<NotificationChannel[]>('/api/notifications'), api<Grant[]>('/api/notification-channel-grants')])
    channels.value = c; grants.value = g
  } catch (e) { emit('notify', (e as Error).message, true) }
  api<{ items: { id: string; code: string; name: string }[] }>('/api/projects?pageSize=100').then(r => { projects.value = r.items }).catch(() => undefined)
  await loadDeliveries()
}
async function loadDeliveries() {
  try { const r = await api<Page<Delivery>>(`/api/notification-deliveries?page=${page.value}&pageSize=${pageSize.value}&status=${encodeURIComponent(status.value)}`); deliveries.value = r.items; total.value = r.total }
  catch (e) { emit('notify', (e as Error).message, true) }
}
watch([page, pageSize, status], loadDeliveries)
onMounted(load)
const newGrant = ref<Grant>({ channelId: '', projectId: '' })
async function saveGrants(next: Grant[]) {
  try { grants.value = await putJSON<Grant[]>('/api/notification-channel-grants', { grants: next }); emit('notify', '渠道授权已保存') }
  catch (e) { emit('notify', (e as Error).message, true) }
}
async function retry(d: Delivery) {
  try { await post(`/api/notification-deliveries/${encodeURIComponent(d.id)}/retry`); emit('notify', '已重新排队发送'); await loadDeliveries() }
  catch (e) { emit('notify', (e as Error).message, true) }
}
const channelName = (id: string) => channels.value.find(c => c.id === id)?.name || id
const projectName = (id: string) => id ? projects.value.find(p => p.id === id)?.name || id : '全部项目'
</script>

<template>
  <section class="panel" style="padding:16px;margin-top:16px">
    <h3>项目通知：允许个人绑定的渠道</h3>
    <p class="muted">共享群机器人只发送最小摘要和需要登录的详情提示，不发送工作项描述、附件或凭据。撤销授权后未发送的记录在发送前作废。</p>
    <div class="table-wrap"><table><thead><tr><th>渠道</th><th>适用项目</th><th>操作</th></tr></thead><tbody><tr v-for="(g, i) in grants" :key="g.channelId + g.projectId"><td>{{ channelName(g.channelId) }}</td><td>{{ projectName(g.projectId) }}</td><td><button class="text-button" @click="saveGrants(grants.filter((_, j) => j !== i))">撤销</button></td></tr><tr v-if="!grants.length"><td colspan="3" class="table-empty">暂无已授权的个人订阅渠道。</td></tr></tbody></table></div>
    <div class="pj-inline"><select v-model="newGrant.channelId"><option value="">选择渠道</option><option v-for="c in channels" :key="c.id" :value="c.id">{{ c.name }}</option></select><select v-model="newGrant.projectId"><option value="">全部项目</option><option v-for="p in projects" :key="p.id" :value="p.id">{{ p.code }} · {{ p.name }}</option></select><button class="secondary" :disabled="!newGrant.channelId" @click="saveGrants([...grants, { ...newGrant }])">授权</button></div>
  </section>
  <section class="panel" style="padding:16px;margin-top:16px">
    <div class="section-heading"><div><h3>项目通知发送记录</h3><p>失败后按 1、5、15、60 分钟重试，四次重试仍失败记为最终失败；外部发送为至少一次语义。</p></div><select v-model="status"><option value="">全部状态</option><option v-for="(label, key) in statusLabels" :key="key" :value="key">{{ label }}</option></select></div>
    <div class="table-wrap"><table><thead><tr><th>时间</th><th>收件人 / 渠道</th><th>标题</th><th>状态</th><th>尝试</th><th>错误</th><th>操作</th></tr></thead><tbody><tr v-for="d in deliveries" :key="d.id"><td>{{ time(d.createdAt) }}</td><td>{{ d.recipientName }}<small>{{ d.channelName }}</small></td><td>{{ d.title }}</td><td><span :class="['badge', d.status === 'succeeded' ? 'green' : d.status === 'failed' ? 'failed' : 'neutral']">{{ statusLabels[d.status] }}</span><small v-if="d.status === 'pending'">下次 {{ time(d.nextAttemptAt) }}</small></td><td>{{ d.attempts }}</td><td>{{ d.lastError }}</td><td><button v-if="d.status === 'failed'" class="text-button" @click="retry(d)">人工重试</button></td></tr><tr v-if="!deliveries.length"><td colspan="7" class="table-empty">暂无发送记录。</td></tr></tbody></table></div>
    <Pagination v-if="total > pageSize" v-model:page="page" v-model:page-size="pageSize" :total="total" label="记录" />
  </section>
</template>
