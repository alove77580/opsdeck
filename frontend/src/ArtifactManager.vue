<script setup lang="ts">
import { bytes, time } from './format'
// 作者：Lethe；创建日期：2026-10-15。
import Pagination from './Pagination.vue'
import { usePagination } from './usePagination'
import { computed, onMounted, reactive, ref } from 'vue'
import { api, post } from './api'
import type { Artifact, ArtifactPolicy } from './types'
import Icon from './Icon.vue'
import UploadBox from './UploadBox.vue'

const props = defineProps<{ artifacts: Artifact[]; admin: boolean; canWrite: boolean; busy: boolean }>()
const emit = defineEmits<{ changed: []; uploaded: [artifact: Artifact]; busy: [value: boolean] }>()
const policy = ref<ArtifactPolicy | null>(null)
const form = reactive({ enabled: false, keepCount: 5, groupBy: 'filename' as 'filename' | 'kind' })
const loading = ref(true)
const working = ref(false)
const search = ref('')
const kind = ref('')
const error = ref('')
const message = ref('')
const dirty = computed(() => !!policy.value && (form.enabled !== policy.value.enabled || form.keepCount !== policy.value.keepCount || form.groupBy !== policy.value.groupBy))
const locked = computed(() => props.busy || working.value)
const sorted = computed(() => [...props.artifacts].sort((a, b) => Date.parse(b.created) - Date.parse(a.created) || b.id.localeCompare(a.id)))
const filtered = computed(() => sorted.value.filter(a => (!kind.value || a.kind === kind.value) && `${a.name} ${a.id}`.toLowerCase().includes(search.value.toLowerCase())))
const total = computed(() => props.artifacts.reduce((sum, a) => sum + a.size, 0))
function latest(a: Artifact) { return sorted.value.find(other => other.kind === a.kind && other.name === a.name)?.id === a.id }
function assignPolicy(value: ArtifactPolicy) { policy.value = value; Object.assign(form, { enabled: value.enabled, keepCount: value.keepCount, groupBy: value.groupBy }) }
async function loadPolicy() {
  loading.value = true
  const preserveDraft = dirty.value
  try { const result = await api<ArtifactPolicy>('/api/artifact-policy'); if (preserveDraft) policy.value = result; else assignPolicy(result) }
  catch (e) { error.value = (e as Error).message }
  finally { loading.value = false }
}
onMounted(loadPolicy)
async function perform(action: () => Promise<void>) {
  if (locked.value) return
  working.value = true; emit('busy', true); error.value = ''; message.value = ''
  try { await action() } catch (e) { error.value = (e as Error).message }
  finally { working.value = false; emit('busy', false) }
}
async function save() {
  if (form.enabled && !confirm(`开启自动清理后，${form.groupBy === 'kind' ? '前端 ZIP 和后端 JAR 各自' : '每种类型的同名安装包'}仅保留最新 ${form.keepCount} 份，使用中的包额外保留。后台会删除超出份数的历史包，是否保存？`)) return
  await perform(async () => {
    assignPolicy(await post<ArtifactPolicy>('/api/artifact-policy', { ...form }))
    message.value = '保留策略已保存。自动清理在上传完成及后台每分钟检查时执行。'
  })
}
async function remove(artifact: Artifact) {
  if (!confirm(`删除「${artifact.name}」在 ${time(artifact.created)} 上传的这份安装包？\n只删除安装包文件，发布记录和远端备份仍保留。`)) return
  await perform(async () => {
    try { await api(`/api/artifacts/${encodeURIComponent(artifact.id)}`, { method: 'DELETE' }) }
    finally { emit('changed') }
    message.value = '安装包已删除，发布记录及远端备份保留。'
  })
}
async function cleanup() {
  if (!policy.value || !confirm(`${policy.value.groupBy === 'kind' ? '前端 ZIP 和后端 JAR 各自' : '按类型和文件名分别'}保留最新 ${policy.value.keepCount} 份，删除更早的安装包？使用中的包会跳过，删除无法撤销。`)) return
  await perform(async () => {
    let result: { deleted: number }
    try { result = await post<{ deleted: number }>('/api/artifacts/cleanup') }
    finally { emit('changed'); await loadPolicy() }
    message.value = `清理完成，已删除 ${result.deleted} 份安装包。`
  })
}
function uploaded(artifact: Artifact) { emit('uploaded', artifact); void loadPolicy() }
function refresh() { error.value = ''; emit('changed'); void loadPolicy() }
const pagination = usePagination(filtered, () => JSON.stringify([search.value, kind.value]))
</script>

<template>
  <div class="section-heading"><div><h2>安装包仓库</h2></div><button class="secondary" :disabled="locked || loading" @click="refresh"><Icon name="refresh" />刷新仓库</button></div>
  <p v-if="error" class="artifact-error" role="alert">{{ error }}</p><p v-if="message" class="artifact-message" role="status">{{ message }}</p>
  <UploadBox v-if="canWrite" :disabled="locked" @busy="value => emit('busy', value)" @uploaded="uploaded" />
  <details v-if="policy" class="panel artifact-policy" :open="dirty">
    <summary class="policy-summary"><div><h3>安装包保留策略</h3><small class="muted">{{ policy.enabled ? `自动清理已开启 · 每组保留 ${policy.keepCount} 份` : '自动清理未开启 · 默认不自动删除' }} · 上次删除 {{ policy.lastDeleted }} 份</small></div><label class="ui-switch-label" @click.stop><input v-model="form.enabled" type="checkbox" role="switch" class="ui-switch ui-switch-sm" :disabled="!admin || locked" /><span>{{ form.enabled ? '已开启' : '未开启' }}</span></label></summary>
    <form class="artifact-policy-body" @submit.prevent="save">
      <div class="artifact-fields"><label>保留范围<select v-model="form.groupBy" :disabled="!admin || locked"><option value="filename">按类型＋文件名分别保留</option><option value="kind">按类型统一保留（忽略文件名）</option></select></label><label>每组保留份数<input v-model.number="form.keepCount" type="number" min="1" max="1000" step="1" required :disabled="!admin || locked" /></label></div>
      <p v-if="form.groupBy === 'kind'" class="artifact-error">按类型保留会把不同项目、不同文件名的 JAR 一起计数，所有前端 ZIP 也一起计数，请确认范围。</p><p v-else class="muted">不同文件名（包括版本号不同的 JAR）各自保留；排队、执行中及待核对任务引用的包额外保留。</p>
      <p class="muted">最近检查：{{ time(policy.lastAttempt) }} · 最近成功：{{ time(policy.lastSuccess) }} · 上次删除：{{ policy.lastDeleted }} 份</p>
      <p v-if="policy.lastError" class="artifact-error">最近清理未完成：{{ policy.lastError }}</p>
      <div v-if="admin" class="artifact-actions"><button class="primary" :disabled="locked || !dirty">保存策略</button><button type="button" class="secondary" :disabled="locked || loading || dirty" @click="cleanup">按已保存策略立即清理</button><span v-if="dirty" class="muted">请先保存策略。</span></div>
    </form>
  </details>
  <div class="section-heading artifact-filter"><p>{{ artifacts.length }} 份安装包 · 合计 {{ bytes(total) }}</p><div class="artifact-actions"><select v-model="kind" aria-label="安装包类型"><option value="">全部类型</option><option value="site">前端 ZIP</option><option value="jar">后端 JAR</option></select><input v-model="search" class="search" placeholder="搜索文件名或包编号" aria-label="搜索安装包" /></div></div>
  <div class="panel table-wrap"><table><thead><tr><th>安装包</th><th>类型</th><th>大小</th><th>SHA-256</th><th>上传时间</th><th>操作</th></tr></thead><tbody>
    <tr v-for="a in pagination.items" :key="a.id"><td><strong>{{ a.name }} <span v-if="latest(a)" class="badge green">同名最新</span></strong><small>包编号：{{ a.id.slice(0, 8) }}</small><small v-if="a.root">内容目录：{{ a.root }}</small><small v-if="a.protectedReason">受保护：{{ a.protectedReason }}</small></td><td><span :class="['badge', a.kind === 'site' ? 'purple' : 'green']">{{ a.kind === 'site' ? '前端 ZIP' : '后端 JAR' }}</span></td><td>{{ bytes(a.size) }}<small>解压 {{ bytes(a.expanded) }}</small></td><td><code :title="a.sha256">{{ a.sha256.slice(0, 16) }}…</code></td><td>{{ time(a.created) }}</td><td><button v-if="admin" class="text-button artifact-error" :disabled="locked || !!a.protectedReason" :title="a.protectedReason" @click="remove(a)">删除</button><span v-else class="muted">仅管理员可删除</span></td></tr>
    <tr v-if="!filtered.length"><td colspan="6" class="table-empty">{{ artifacts.length ? '没有匹配的安装包。' : '还没有安装包。' }}</td></tr>
  </tbody></table></div>
    <Pagination v-model:page="pagination.page" v-model:page-size="pagination.pageSize" :total="pagination.total" label="安装包" />
  <p class="muted">删除仅清理云舵仓库中的上传文件，发布记录和服务器备份继续保留；已删除的包不能再次用于发布。</p>
</template>

<style scoped>
/* 2026-11-04 按重设计方案统一样式：颜色改用状态令牌，间距取 4 的倍数。 */
.artifact-policy { padding: 12px 16px; margin-bottom: 16px; }
.policy-summary { display: flex; align-items: center; justify-content: space-between; gap: 14px; cursor: pointer; list-style: none; }
.policy-summary::-webkit-details-marker { display: none; }
.policy-summary h3 { margin: 0 0 2px; font-size: 14px; }
.artifact-policy-body { padding-top: 12px; margin-top: 12px; border-top: 1px solid var(--border); }
.artifact-fields { display: grid; grid-template-columns: 1.5fr 1fr; gap: 16px; margin: 0 0 12px; }
.artifact-fields label { display: flex; flex-direction: column; gap: 4px; font-size: 12px; color: var(--text-2); }
.artifact-fields .artifact-toggle { flex-direction: row; align-items: center; gap: 8px; font-size: 13px; color: var(--text-1); }
.artifact-toggle input { width: 14px; height: 14px; }
.artifact-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.artifact-policy .muted, .artifact-filter { margin: 12px 0; }
.artifact-error { color: var(--err); font-size: 12px; }
.artifact-message { color: var(--ok); font-size: 12px; }
@media (max-width: 700px) { .artifact-fields { grid-template-columns: 1fr; gap: 12px; } .artifact-filter { align-items: flex-start; gap: 12px; flex-direction: column; } }
</style>
