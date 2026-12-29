<script setup lang="ts">
import { bytes, time } from './format'
// 作者：Lethe；创建日期：2026-10-15。
import Pagination from './Pagination.vue'
import { usePagination } from './usePagination'
import { computed, reactive, ref, watch } from 'vue'
import { api, post } from './api'
import Icon from './Icon.vue'
import type { BackupEntry, BackupPolicy } from './types'

const props = defineProps<{ serverId: string; readOnly: boolean; admin: boolean; taskActive: boolean }>()
const emit = defineEmits<{ changed: []; busy: [value: boolean]; inspect: [id: string] }>()
const entries = ref<BackupEntry[]>([])
const policy = ref<BackupPolicy | null>(null)
const form = reactive({ enabled: false, intervalHours: 24, keepCount: 5 })
const loading = ref(false)
const working = ref(false)
const error = ref('')
const message = ref('')
const search = ref('')
let generation = 0
const filtered = computed(() => entries.value.filter(e => `${e.targetName} ${e.path}`.toLowerCase().includes(search.value.toLowerCase())))
const writable = computed(() => props.admin && !props.readOnly && !props.taskActive && !loading.value && !working.value && !!policy.value)
const total = computed(() => entries.value.reduce((n, e) => n + e.size, 0))
const dirty = computed(() => !!policy.value && (form.enabled !== policy.value.enabled || form.intervalHours !== policy.value.intervalHours || form.keepCount !== policy.value.keepCount))
function assignPolicy(value: BackupPolicy) { policy.value = value; Object.assign(form, { enabled: value.enabled, intervalHours: value.intervalHours, keepCount: value.keepCount }) }
async function load() {
  const id = props.serverId
  const request = ++generation
  entries.value = []; policy.value = null; error.value = ''; loading.value = !!id
  if (!id) return
  try {
    const [settings, backups] = await Promise.allSettled([
      api<BackupPolicy>(`/api/servers/${encodeURIComponent(id)}/backup-policy`),
      api<{ entries: BackupEntry[] }>(`/api/servers/${encodeURIComponent(id)}/backups`),
    ])
    if (request !== generation) return
    const errors: string[] = []
    if (settings.status === 'fulfilled') assignPolicy(settings.value)
    else errors.push((settings.reason as Error).message)
    if (backups.status === 'fulfilled') entries.value = backups.value.entries
    else errors.push((backups.reason as Error).message)
    error.value = [...new Set(errors)].join('；')
  } catch (e) { if (request === generation) error.value = (e as Error).message }
  finally { if (request === generation) loading.value = false }
}
watch(() => props.serverId, () => { message.value = ''; search.value = ''; void load() }, { immediate: true })
async function perform(action: () => Promise<void>) {
  if (working.value) return
  working.value = true; emit('busy', true); error.value = ''; message.value = ''
  try { await action() } catch (e) { error.value = (e as Error).message }
  finally { working.value = false; emit('busy', false) }
}
async function save() {
  await perform(async () => {
    assignPolicy(await post<BackupPolicy>(`/api/servers/${encodeURIComponent(props.serverId)}/backup-policy`, { ...form }))
    message.value = '清理策略已保存，从现在开始计算清理间隔。'
  })
}
async function remove(entry: BackupEntry) {
  if (!confirm(`删除「${entry.targetName}」在 ${time(entry.created)} 的备份？\n${entry.path}\n删除后无法使用此备份恢复，发布记录仍保留。`)) return
  await perform(async () => {
    try { await api(`/api/servers/${encodeURIComponent(props.serverId)}/backups/${encodeURIComponent(entry.taskId)}`, { method: 'DELETE' }) }
    finally { emit('changed'); await load() }
    message.value = '备份已删除，发布记录已保留。'
  })
}
async function cleanup() {
  if (!policy.value || !confirm(`立即清理当前服务器的历史备份？每个发布目标保留最新 ${policy.value.keepCount} 份，异常目录将跳过。此操作无法撤销。`)) return
  await perform(async () => {
    let result: { deleted: number }
    try { result = await post<{ deleted: number }>(`/api/servers/${encodeURIComponent(props.serverId)}/backups/cleanup`) }
    finally { emit('changed'); await load() }
    message.value = `清理完成，已删除 ${result.deleted} 份备份。`
  })
}
const pagination = usePagination(filtered, () => JSON.stringify([props.serverId, search.value]))
</script>

<template>
  <div class="section-heading"><div><h2>备份管理</h2></div><button class="secondary" :disabled="!serverId || loading || working" @click="load"><Icon name="refresh" />{{ loading ? '读取中…' : '刷新备份' }}</button></div>
  <p v-if="error" class="backup-error" role="alert">{{ error }}</p>
  <p v-if="message" class="backup-message" role="status">{{ message }}</p>
  <div v-if="!serverId" class="panel empty">请先选择服务器。</div>
  <template v-else>
    <details v-if="policy" class="panel backup-policy" :open="dirty">
      <summary class="policy-summary"><div><h3>自动清理策略</h3><small class="muted">{{ policy.enabled ? `已开启 · 每 ${policy.intervalHours} 小时检查 · 保留 ${policy.keepCount} 份` : '未开启 · 每个目标分别保留最新备份' }}</small></div><label class="ui-switch-label" @click.stop><input v-model="form.enabled" type="checkbox" role="switch" class="ui-switch ui-switch-sm" :disabled="!admin || working || (readOnly && !form.enabled)" /><span>{{ form.enabled ? '已开启' : '未开启' }}</span></label></summary>
      <form class="backup-policy-body" @submit.prevent="save">
        <div class="backup-fields">
          <label>清理间隔（小时）<input v-model.number="form.intervalHours" type="number" min="1" max="8760" step="1" required :disabled="!admin || working" /></label>
          <label>每个目标保留份数<input v-model.number="form.keepCount" type="number" min="1" max="1000" step="1" required :disabled="!admin || working" /></label>
        </div>
        <p v-if="readOnly" class="muted">服务器为只读模式，自动清理暂停，禁止删除备份。</p>
        <p v-else-if="taskActive" class="muted">服务器存在执行中或待核对的任务，暂不能清理备份。</p>
        <p class="muted">最近尝试：{{ time(policy.lastAttempt) }} · 最近成功：{{ time(policy.lastSuccess) }}<template v-if="policy.enabled && policy.nextRunAt"> · 下次计划：{{ time(policy.nextRunAt) }}</template></p>
        <p v-if="policy.lastError" class="backup-error">最近清理未完成：{{ policy.lastError }}</p>
        <div v-if="admin" class="backup-actions"><button class="primary" :disabled="working || !dirty">保存策略</button><button type="button" class="secondary" :disabled="!writable || dirty" @click="cleanup">按已保存策略立即清理</button><span v-if="dirty" class="muted">请先保存策略。</span></div>
      </form>
    </details>
    <div class="section-heading backup-summary"><p>{{ entries.length }} 份备份 · 合计 {{ bytes(total) }}<span v-if="entries.some(e => e.problem)">（部分目录无法读取）</span></p><input v-model="search" class="search" placeholder="搜索目标或备份路径" aria-label="搜索备份" /></div>
    <div class="panel table-wrap"><table><thead><tr><th>发布目标 / 类型</th><th>备份路径</th><th>大小 / 状态</th><th>创建时间</th><th>操作</th></tr></thead><tbody>
      <tr v-for="entry in pagination.items" :key="entry.taskId"><td><strong>{{ entry.targetName }}</strong><small>{{ entry.kind === 'site' ? '网站备份' : entry.kind === 'jar' ? 'JAR 备份' : '恢复审计目录' }}</small></td><td><code>{{ entry.path }}</code><small v-if="entry.problem" class="backup-error">{{ entry.problem }}</small><small v-if="entry.protected">受保护：{{ entry.protected }}</small></td><td>{{ bytes(entry.size) }}<small>{{ entry.problem ? '待检查' : entry.exists ? '目录存在' : '文件已缺失' }}</small></td><td>{{ time(entry.created) }}</td><td><div class="backup-actions"><button class="text-button" :disabled="working" @click="emit('inspect', entry.taskId)">发布详情</button><button v-if="admin" class="text-button backup-danger" :disabled="!writable || !!entry.problem || !!entry.protected" @click="remove(entry)">{{ entry.exists ? '删除' : '清除备份记录' }}</button></div></td></tr>
      <tr v-if="!filtered.length"><td colspan="5" class="table-empty">{{ loading ? '正在读取备份目录…' : '没有匹配的备份。仅展示云舵登记的发布备份。' }}</td></tr>
    </tbody></table></div>
    <Pagination v-model:page="pagination.page" v-model:page-size="pagination.pageSize" :total="pagination.total" label="备份" />
    <p class="muted">清理只处理已登记的任务备份目录，保留发布历史；服务器上其他文件不参与清理。容器仍引用的配置或挂载目录会额外保留。备份大小不包含 Docker 镜像和容器，清理不会删除这些资源。</p>
  </template>
</template>

<style scoped>
/* 2026-11-04 按重设计方案统一样式：颜色改用状态令牌，间距取 4 的倍数。 */
.backup-policy { padding: 12px 16px; margin-bottom: 16px; }
.policy-summary { display: flex; align-items: center; justify-content: space-between; gap: 14px; cursor: pointer; list-style: none; }
.policy-summary::-webkit-details-marker { display: none; }
.policy-summary h3 { margin: 0 0 2px; font-size: 14px; }
.backup-policy-body { padding-top: 12px; margin-top: 12px; border-top: 1px solid var(--border); }
.backup-policy .section-heading h3 { margin: 0; font-size: 14px; }
.backup-fields { display: grid; grid-template-columns: 1fr 1fr 1fr; gap: 16px; margin: 16px 0; }
.backup-fields label { display: flex; flex-direction: column; gap: 4px; font-size: 12px; color: var(--text-2); }
.backup-fields .backup-toggle { flex-direction: row; align-items: center; gap: 8px; font-size: 13px; color: var(--text-1); }
.backup-toggle input { width: 14px; height: 14px; }
.backup-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 12px; }
.backup-policy .muted, .backup-summary { margin: 12px 0; }
.backup-error, .backup-danger { color: var(--err); font-size: 12px; }
.backup-message { color: var(--ok); font-size: 12px; }
code { overflow-wrap: anywhere; }
@media (max-width: 800px) { .backup-fields { grid-template-columns: 1fr; gap: 16px; } }
</style>
