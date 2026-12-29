<script setup lang="ts">
// 作者：Lethe；创建日期：2026-11-20。
import { computed, onUnmounted, ref, watch } from 'vue'
import { api, post } from './api'
import type { Task } from './types'
import SpringModal from './SpringModal.vue'
import Icon from './Icon.vue'

type CleanupItem = { kind: string; id: string; name: string; size: number | null; protected: string; fingerprint: string }
const props = defineProps<{ serverId: string; serverName: string; active: boolean; readOnly: boolean; canClean: boolean; taskActive: boolean }>()
const emit = defineEmits<{ task: [id: string] }>()
const categories = [{ kind: 'dangling', title: '悬空镜像', note: '没有标签且未被任何容器引用' }, { kind: 'image', title: '闲置镜像', note: '包含标签，但未被任何容器使用' }, { kind: 'container', title: '停止容器', note: '删除容器可写层；挂载的数据卷保留' }, { kind: 'network', title: '闲置网络', note: '没有容器端点的自建本地网络' }, { kind: 'cache', title: '构建缓存', note: '当前构建器中至少 24 小时未使用的可回收缓存' }, { kind: 'volume', title: '闲置数据卷', note: '卷内可能仍有数据库、上传文件等业务数据' }]
const items = ref<CleanupItem[]>([])
const warnings = ref<string[]>([])
const selected = ref<string[]>([])
const loading = ref(false)
const submitting = ref(false)
const loaded = ref(false)
const error = ref('')
const confirmOpen = ref(false)
const volumesConfirmed = ref(false)
const filter = ref('dangling')
let generation = 0
const key = (item: CleanupItem) => `${item.kind}:${item.id}`
const visible = computed(() => items.value.filter(item => item.kind === filter.value))
const chosen = computed(() => items.value.filter(item => selected.value.includes(key(item)) && !item.protected))
const hasVolumes = computed(() => chosen.value.some(item => item.kind === 'volume'))
const blocked = computed(() => loading.value || submitting.value || props.taskActive || props.readOnly || !props.canClean)
const totalSize = computed(() => chosen.value.reduce((sum, item) => sum + (item.size || 0), 0))
const size = (value: number | null) => value === null ? '—' : value >= 1024 ** 3 ? `${(value / 1024 ** 3).toFixed(2)} GB` : `${(value / 1024 ** 2).toFixed(1)} MB`
async function refresh() {
  const token = ++generation
  items.value = []; selected.value = []; warnings.value = []; loaded.value = false; error.value = ''; loading.value = true; confirmOpen.value = false
  try {
    const result = await api<{ items: CleanupItem[]; warnings: string[] }>(`/api/servers/${encodeURIComponent(props.serverId)}/docker-cleanup`)
    if (token !== generation) return
    items.value = result.items; warnings.value = result.warnings; loaded.value = true
  } catch (e) { if (token === generation) error.value = (e as Error).message }
  finally { if (token === generation) loading.value = false }
}
function toggle(item: CleanupItem) {
  const id = key(item)
  selected.value = selected.value.includes(id) ? selected.value.filter(value => value !== id) : [...selected.value, id]
}
function selectCategory() {
  const eligible = visible.value.filter(item => !item.protected).map(key)
  const all = eligible.every(id => selected.value.includes(id))
  selected.value = all ? selected.value.filter(id => !eligible.includes(id)) : [...new Set([...selected.value, ...eligible])]
}
async function submit() {
  if (blocked.value || !chosen.value.length || chosen.value.length > 200 || (hasVolumes.value && !volumesConfirmed.value)) return
  submitting.value = true; error.value = ''
  try {
    const task = await post<Task>(`/api/servers/${encodeURIComponent(props.serverId)}/docker-cleanup`, { confirmed: true, volumesConfirmed: volumesConfirmed.value, items: chosen.value.map(({ kind, id, fingerprint }) => ({ kind, id, fingerprint })) })
    confirmOpen.value = false; selected.value = []; loaded.value = false; items.value = []; emit('task', task.id)
  } catch (e) { error.value = (e as Error).message }
  finally { submitting.value = false }
}
watch(() => [props.serverId, props.active, props.taskActive] as const, ([id, active, taskActive]) => {
  if (id && active && !taskActive) void refresh()
  else { generation++; loading.value = false; confirmOpen.value = false; selected.value = []; loaded.value = false; items.value = [] }
}, { immediate: true })
onUnmounted(() => { generation++ })
</script>

<template>
  <div class="section-heading"><div><h2>Docker 资源清理</h2><p>先预览，再选择具体资源。发布备份引用、运行容器及系统内置网络受保护。</p></div><button class="secondary" :disabled="loading || !serverId || taskActive" @click="refresh"><Icon name="refresh" :size="16" />{{ loading ? '正在扫描…' : '重新预览' }}</button></div>
  <p v-if="readOnly || !canClean" class="warning">{{ readOnly ? '服务器处于只读模式，仅可预览。' : '当前账号仅可预览；执行清理需要管理员授予 Docker 资源清理权限。' }}</p>
  <p v-if="taskActive" class="warning">服务器有运行或待核对任务，完成后才能清理。</p>
  <p v-if="error" class="warning" role="alert">{{ error }}</p><p v-for="warning in warnings" :key="warning" class="warning">{{ warning }}</p>
  <div class="cleanup-categories" aria-label="资源分类"><button v-for="category in categories" :key="category.kind" class="secondary" :aria-pressed="filter === category.kind" @click="filter = category.kind"><span>{{ category.title }}</span><strong>{{ items.filter(item => item.kind === category.kind).length }}</strong></button></div>
  <section class="panel cleanup-panel"><div class="section-heading"><div><h3>{{ categories.find(category => category.kind === filter)?.title }}</h3><p>{{ categories.find(category => category.kind === filter)?.note }}</p></div><button class="text-button" :disabled="blocked || !visible.some(item => !item.protected)" @click="selectCategory">选择 / 取消本类</button></div>
    <p v-if="filter === 'volume'" class="warning">“闲置”只表示没有容器引用。删除数据卷会永久删除卷内文件，请逐一核对用途。</p>
    <div class="table-wrap"><table><thead><tr><th>选择</th><th>名称 / 编号</th><th>逻辑大小</th><th>状态</th></tr></thead><tbody><tr v-for="item in visible" :key="key(item)"><td><input type="checkbox" :aria-label="`选择 ${item.name}`" :checked="selected.includes(key(item))" :disabled="blocked || !!item.protected" @change="toggle(item)" /></td><td><strong>{{ item.name }}</strong><small><code>{{ item.id }}</code></small></td><td>{{ size(item.size) }}</td><td><span :class="['badge', item.protected ? 'neutral' : 'green']">{{ item.protected || '可选择清理' }}</span></td></tr><tr v-if="!visible.length"><td colspan="4" class="table-empty">{{ loading ? '正在读取资源和备份引用…' : loaded ? '没有符合条件的资源。' : '请选择服务器并重新预览。' }}</td></tr></tbody></table></div>
  </section>
  <div class="cleanup-footer"><div><strong>已选择 {{ chosen.length }} 项</strong><p class="muted">已知逻辑大小 {{ size(totalSize) }}；共享镜像层、缓存及未知大小资源会影响实际释放空间。</p></div><button class="danger" :disabled="blocked || !chosen.length || chosen.length > 200" @click="volumesConfirmed = false; confirmOpen = true">核对并清理{{ chosen.length ? ` ${chosen.length} 项` : '' }}</button></div>
  <p v-if="chosen.length > 200" class="warning">每次最多清理 200 项，请减少选择后提交。</p>
  <SpringModal :open="confirmOpen" :locked="submitting" @close="confirmOpen = false"><form class="modal" @submit.prevent="submit"><div class="modal-heading"><h2>确认清理 {{ serverName }}</h2><button type="button" class="icon-button" aria-label="关闭" :disabled="submitting" @click="confirmOpen = false"><Icon name="close" /></button></div><p>将永久删除下列 {{ chosen.length }} 项资源，执行前会再次核对引用；状态变化的资源会跳过并记录。</p><ul class="cleanup-confirm-list"><li v-for="item in chosen" :key="key(item)">{{ categories.find(category => category.kind === item.kind)?.title }} · {{ item.name }}<small><code>{{ item.id }}</code></small></li></ul><label v-if="hasVolumes" class="checkbox warning"><input v-model="volumesConfirmed" type="checkbox" />我已核对选中的数据卷，理解卷内文件将永久删除且无法恢复。</label><p v-if="error" class="warning" role="alert">{{ error }}</p><div class="modal-footer"><button type="button" class="secondary" :disabled="submitting" @click="confirmOpen = false">取消</button><button class="danger" :disabled="blocked || (hasVolumes && !volumesConfirmed)">{{ submitting ? '正在提交…' : '确认删除选中资源' }}</button></div></form></SpringModal>
</template>

<style scoped>
.cleanup-categories { display: flex; gap: 10px; flex-wrap: wrap; margin: 18px 0; }
.cleanup-categories button { display: flex; gap: 16px; align-items: center; }
.cleanup-categories button[aria-pressed="true"] { border-color: var(--accent); background: var(--accent-soft); color: var(--accent); }
.danger { min-height: 36px; padding: 8px 16px; border: 1px solid var(--err); border-radius: var(--radius); background: var(--err); color: var(--err-text); font-weight: 600; }
.danger:hover:not(:disabled) { filter: brightness(.94); }
.cleanup-panel { padding: 20px; }
.cleanup-panel .section-heading { margin-bottom: 16px; }
.cleanup-panel td:nth-child(2) { max-width: 520px; overflow-wrap: anywhere; }
.cleanup-footer { display: flex; justify-content: space-between; align-items: center; gap: 16px; margin-top: 20px; }
.cleanup-confirm-list { max-height: 280px; overflow: auto; padding-left: 24px; }
.cleanup-confirm-list li { margin: 12px 0; overflow-wrap: anywhere; }
.cleanup-confirm-list small { display: block; }
@media (max-width: 640px) { .cleanup-footer { align-items: stretch; flex-direction: column; } .cleanup-panel { padding: 12px; } }
</style>
