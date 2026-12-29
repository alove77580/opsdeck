<script setup lang="ts">
// 作者：Lethe；创建日期：2026-10-26。
import Pagination from './Pagination.vue'
import { GRID_PAGE_SIZES, usePagination } from './usePagination'
import { computed, onUnmounted, ref, watch } from 'vue'
import { api } from './api'
import Icon from './Icon.vue'
import type { Container, Discovery } from './types'

const props = defineProps<{
  mode?: 'images'
  serverId: string
  active: boolean
  discovery: Discovery | null
  discovering: boolean
  busy: boolean
  canWrite: boolean
  canCreate?: boolean
  canRepair?: boolean
  readOnly: boolean
  stale: boolean
  taskActive: boolean
}>()
const emit = defineEmits<{
  discover: []
  create: []
  logs: [container: Container]
  release: [container: Container]
  control: [container: Container, action: 'start' | 'restart' | 'stop']
  repair: [container: Container]
}>()
type Usage = { id: string; memory: number; cpu: number; upload: number | null; download: number | null }
const query = ref('')
const deployableOnly = ref(false)
const view = ref<'cards' | 'list'>('cards')
const usage = ref<Record<string, Usage>>({})
const usageState = ref('正在读取用量…')
const matches = (value: string) => value.toLowerCase().includes(query.value.trim().toLowerCase())
// 可发布筛选同时要求部署资料完整和容器运行中，与发布按钮的容器条件保持一致。
const containers = computed(() => (props.discovery?.containers || []).filter(c =>
  (!deployableOnly.value || (c.deployable && c.state === 'running')) && matches(c.name + ' ' + c.image)))
const images = computed(() => (props.discovery?.images || []).filter(i => matches([i.Repository, i.Tag, i.ID].join(' '))))
const actions = [{ action: 'start', label: '启动' }, { action: 'restart', label: '重启' }, { action: 'stop', label: '停止' }] as const
const stateNames: Record<string, string> = { running: '运行中', exited: '已停止', created: '未启动', paused: '已暂停', restarting: '重启中', removing: '删除中', dead: '异常' }
function controlReason(c: Container, action: 'start' | 'restart' | 'stop') {
  if (props.readOnly) return '服务器处于只读模式'
  if (props.busy || props.taskActive) return '该服务器有任务正在执行或等待核对，请稍后操作'
  if (props.discovering || props.stale) return '请等待资源发现完成后操作'
  if (/-autoship-(?:old|failed|before-rollback|rollback-failed)-[a-f0-9]{32}(?:-(?:original|mount-failed))?$/.test(c.name)) return '恢复保留的旧容器不能直接操作'
  if (action === 'start' ? !['created', 'exited'].includes(c.state) : c.state !== 'running') return '当前容器状态不支持此操作'
  return ''
}
function memory(value: number) {
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let index = 0
  while (value >= 1024 && index < units.length - 1) { value /= 1024; index++ }
  return `${value.toFixed(2)} ${units[index]}`
}
const rate = (value: number | null) => value === null ? '—' : `${memory(value)}/s`
let timer: ReturnType<typeof setTimeout> | undefined
let request: AbortController | undefined
let generation = 0
let disposed = false
function stop() {
  generation++
  clearTimeout(timer)
  request?.abort()
}
async function refresh(token: number) {
  if (disposed || token !== generation || !props.active || !props.serverId) return
  if (document.visibilityState === 'hidden') {
    timer = setTimeout(() => { void refresh(token) }, 5000)
    return
  }
  request = new AbortController()
  try {
    const result = await api<Usage[]>(`/api/servers/${encodeURIComponent(props.serverId)}/container-stats`, { signal: request.signal })
    if (token !== generation) return
    usage.value = Object.fromEntries(result.map(row => [row.id, row]))
    usageState.value = '暂无该容器用量'
  } catch {
    if (token !== generation) return
    // 失败立即清空旧采样，避免将过期指标误认为当前状态。
    usage.value = {}
    usageState.value = '用量暂不可用'
  } finally {
    // 一次读取结束后再安排下一次，慢服务器不会堆叠请求。
    if (!disposed && token === generation) timer = setTimeout(() => { void refresh(token) }, 5000)
  }
}
watch([() => props.serverId, () => props.active], () => {
  stop()
  usage.value = {}
  usageState.value = '正在读取用量…'
  if (props.active && props.serverId) void refresh(generation)
}, { immediate: true })
onUnmounted(() => { disposed = true; stop() })
const containerPagination = usePagination(containers, () => JSON.stringify([props.serverId, query.value, deployableOnly.value]), GRID_PAGE_SIZES)
const imagePagination = usePagination(images, () => JSON.stringify([props.serverId, query.value]), GRID_PAGE_SIZES)
</script>

<template>
  <div class="section-heading">
    <div><h2>{{ mode === 'images' ? '本地镜像' : '容器' }}</h2></div>
    <div class="container-toolbar">
      <button v-if="mode !== 'images' && canCreate" type="button" class="primary create-container-btn" :disabled="readOnly || busy || discovering || taskActive" @click="emit('create')"><Icon name="plus" :size="15" />新增</button>
      <label v-if="mode !== 'images'" class="ui-switch-label"><input v-model="deployableOnly" type="checkbox" role="switch" class="ui-switch ui-switch-sm" /><span>仅查看可发布容器</span></label>
      <input v-model="query" class="search" placeholder="搜索容器或镜像" aria-label="搜索容器或镜像" />
      <div class="container-view-switch" role="group" aria-label="展示方式">
        <button type="button" :class="{ selected: view === 'cards' }" :aria-pressed="view === 'cards'" title="卡片视图" aria-label="卡片视图" @click="view = 'cards'"><Icon name="grid" :size="16" /></button>
        <button type="button" :class="{ selected: view === 'list' }" :aria-pressed="view === 'list'" title="列表视图" aria-label="列表视图" @click="view = 'list'"><Icon name="list" :size="16" /></button>
      </div>
    </div>
  </div>
  <div v-if="!discovery" class="panel empty tall"><Icon name="box" :size="24" /><h3>{{ discovering ? '正在发现资源' : mode === 'images' ? '尚未发现镜像' : '尚未发现容器' }}</h3><p>选择服务器后自动读取资源。</p><button class="primary" :disabled="!serverId || busy || discovering" @click="emit('discover')">发现资源</button></div>
  <template v-else>
    <template v-if="mode !== 'images'">
    <div :class="['container-grid', { 'container-list': view === 'list' }]">
      <article v-for="c in containerPagination.items" :key="c.id" class="panel container-card">
        <div class="card-top"><span class="resource-icon"><Icon name="box" /></span><span :class="['badge', c.state === 'running' ? 'green' : 'neutral']">{{ stateNames[c.state] || c.state }}</span></div>
        <div class="container-identity"><h3>{{ c.name }}</h3><p class="mono image-name">{{ c.image }}</p></div>
        <div class="container-usage" aria-label="容器资源用量">
          <template v-if="c.state === 'running' && usage[c.id]">
            <span>内存: {{ memory(usage[c.id]!.memory) }}</span><span>CPU: {{ usage[c.id]!.cpu.toFixed(2) }}%</span>
            <span title="上传速率（发送）；根据 Docker 累计流量采样估算"><Icon name="arrow-up" :size="15" class="upload-arrow" />{{ rate(usage[c.id]!.upload) }}</span>
            <span title="下载速率（接收）；根据 Docker 累计流量采样估算"><Icon name="arrow-down" :size="15" class="download-arrow" />{{ rate(usage[c.id]!.download) }}</span>
          </template>
          <span v-else>{{ c.state !== 'running' ? '容器未运行，暂无用量' : usageState }}</span>
        </div>
        <details class="container-details"><summary>部署详情与 JAR 路径</summary><dl><dt>部署识别</dt><dd>{{ c.deployable ? (c.deployMode === 'runtime' ? '当前容器配置 + JAR（支持恢复）' : 'Compose + JAR + Dockerfile') : c.reason }}<template v-if="!c.deployable && c.jarPath && c.reason.includes('构建配方')"><p>通过 SSH 查找原始配方，或从可核对的镜像历史恢复运行环境；修复不重启容器。</p><button v-if="canRepair" type="button" class="secondary" :disabled="readOnly || busy || discovering || stale || taskActive" @click="emit('repair', c)"><Icon name="refresh" :size="16" />一键修复构建资料</button></template></dd><dt>JAR</dt><dd>{{ c.jarPath || '—' }}</dd><dt>健康状态</dt><dd>{{ c.health || '未配置 Docker 健康检查' }}</dd></dl></details>
        <div class="card-footer"><button class="secondary" @click="emit('logs', c)"><Icon name="terminal" :size="16" />日志</button><div v-if="canWrite" class="container-controls" role="group" :aria-label="c.name + ' 容器操作'"><button v-for="item in actions" :key="item.action" type="button" class="container-control" :class="{ 'stop-control': item.action === 'stop' }" :disabled="!!controlReason(c, item.action)" :title="controlReason(c, item.action) || item.label + '容器 ' + c.name" @click="emit('control', c, item.action)">{{ item.label }}</button></div><button v-if="canWrite" class="primary" :disabled="!c.deployable || c.state !== 'running' || readOnly || busy || discovering || stale" @click="emit('release', c)">发布 JAR</button></div>
      </article>
    </div>
    <Pagination v-model:page="containerPagination.page" v-model:page-size="containerPagination.pageSize" :total="containerPagination.total" :sizes="GRID_PAGE_SIZES" label="容器" />
    <div v-if="!containers.length" class="panel empty">{{ deployableOnly ? '没有符合条件的可发布容器。' : '没有匹配的容器。' }}</div>
    </template>
    <section v-else class="panel image-panel">
      <div class="panel-title"><h3>本地镜像</h3><span class="badge neutral">{{ images.length }} 个</span></div>
      <div v-if="view === 'list'" class="table-wrap"><table><thead><tr><th>仓库</th><th>标签</th><th>镜像 ID</th><th>体积</th></tr></thead><tbody><tr v-for="image in imagePagination.items" :key="image.ID + image.Repository + image.Tag"><td>{{ image.Repository }}</td><td>{{ image.Tag }}</td><td><code>{{ image.ID }}</code></td><td>{{ image.Size }}</td></tr></tbody></table></div>
      <div v-else class="image-card-grid"><article v-for="image in imagePagination.items" :key="image.ID + image.Repository + image.Tag" class="image-card"><h4>{{ image.Repository }}</h4><span>{{ image.Tag }}</span><code>{{ image.ID }}</code><small>{{ image.Size }}</small></article></div>
      <Pagination v-model:page="imagePagination.page" v-model:page-size="imagePagination.pageSize" :total="imagePagination.total" :sizes="GRID_PAGE_SIZES" label="镜像" class="image-pagination" />
      <div v-if="!images.length" class="empty">没有匹配的镜像。</div>
    </section>
  </template>
</template>

<style scoped>
/* 2026-11-04 按重设计方案统一样式：视图切换与容器操作改为紧凑控件，颜色改用令牌。 */
.image-pagination { padding-left:16px; padding-right:16px }
.container-toolbar { display:flex; align-items:center; gap:12px; flex-wrap:wrap; justify-content:flex-end }
.create-container-btn { display:inline-flex; align-items:center; gap:5px; white-space:nowrap }
.container-toolbar .checkbox { white-space:nowrap; display:flex; align-items:center; gap:6px; font-size:12px; color:var(--text-2) }
.container-view-switch { display:flex; padding:2px; gap:2px; border:1px solid var(--border-strong); border-radius:var(--radius); background:var(--surface) }
.container-view-switch button { display:flex; align-items:center; justify-content:center; width:26px; height:26px; padding:0; border:0; border-radius:3px; background:transparent; color:var(--text-3); cursor:pointer }
.container-view-switch button:hover { color:var(--text-1) }
.container-view-switch button.selected { color:var(--text-1); background:var(--surface-3) }
.container-view-switch button:focus-visible { outline:2px solid var(--accent); outline-offset:2px }
.container-identity { min-width:0 }
.container-identity h3,.image-card h4 { overflow-wrap:anywhere }
.container-usage { display:flex; flex-wrap:wrap; gap:8px 16px; font-size:12px; color:var(--text-3); margin-top:12px; line-height:1.6; font-variant-numeric:tabular-nums }
.container-usage span { display:inline-flex; align-items:center; gap:4px; white-space:nowrap }
/* 上传/下载方向靠箭头区分，不另加装饰色 */
.upload-arrow,.download-arrow { color:var(--text-3) }
.card-footer { flex-wrap:wrap; gap:8px }
/* 卡片内高频「发布 JAR」改为柔和细描边主按钮，避免网格里堆叠刺眼实心色块；悬停转为实心主色 */
.card-footer .primary {
  min-height:var(--control-h-sm);padding:0 11px;height:28px;border-radius:8px;font-weight:550;box-shadow:none;
  background:var(--btn-soft-primary-bg);border-color:var(--btn-soft-primary-border);color:var(--btn-soft-primary-text)
}
.card-footer .primary:hover:not(:disabled) {
  background:var(--btn-primary-bg);border-color:var(--btn-primary-border);color:var(--btn-primary-text)
}
.container-controls { display:flex; align-items:center; gap:4px; margin-left:auto }
.container-control { min-height:var(--control-h-sm); padding:3px 6px; font-size:12px; border-radius:var(--radius); background:transparent; color:var(--accent); white-space:nowrap }
.stop-control { color:var(--err) }
@media(hover:hover) and (pointer:fine) { .container-control:hover:not(:disabled) { background:var(--surface-2) }.stop-control:hover:not(:disabled) { background:var(--err-bg) } }
.container-list { grid-template-columns:minmax(0,1fr); gap:8px }
.container-list .container-card { display:grid; grid-template-columns:116px minmax(150px,1fr) minmax(200px,1.1fr) auto; align-items:center; gap:8px 24px; padding:12px 16px }
.container-list .card-top { margin:0; gap:8px; flex-wrap:wrap }
.container-list h3 { margin:0 0 4px; font-size:13px }
.container-list .image-name { margin:0; font-size:12px }
.container-list .container-usage { margin:0 }
.container-list .card-footer { grid-column:4; grid-row:1; border:0; padding:0; gap:8px; margin:0 }
.container-list .container-details { grid-column:2 / -1; grid-row:2; margin:0 }
.container-list .container-details summary { padding:4px 0 0; border:0 }
.image-card-grid { display:grid; grid-template-columns:repeat(3,minmax(0,1fr)); gap:12px; padding:0 16px 16px }
.image-card { border:1px solid var(--border); border-radius:var(--radius-lg); padding:12px 16px; display:flex; flex-direction:column; gap:4px; min-width:0 }
.image-card h4 { margin:0; font-size:13px; font-weight:500 }
.image-card span,.image-card small,.image-card code { font-size:12px; color:var(--text-3); overflow-wrap:anywhere }
@media(max-width:1200px) {
  .container-toolbar { gap:8px }
  .container-toolbar .search { width:208px }
  .container-list .container-card { grid-template-columns:96px minmax(0,1fr) auto }
  .container-list .container-usage { grid-column:2; grid-row:2 }
  .container-list .card-footer { grid-column:3; grid-row:1 / 3 }
  .container-list .container-details { grid-row:3 }
  .image-card-grid { grid-template-columns:repeat(2,minmax(0,1fr)) }
}
@media(max-width:600px) {
  .container-toolbar { width:100%; justify-content:flex-start }
  .container-toolbar .checkbox { width:100% }
  .container-toolbar .search { flex:1; min-width:0; width:100px }
  .container-list .container-card { grid-template-columns:minmax(0,1fr); padding:12px }
  .container-list .card-top,.container-list .container-usage,.container-list .card-footer,.container-list .container-details { grid-column:1; grid-row:auto }
  .container-list .card-footer { justify-content:space-between; padding-top:12px; border-top:1px solid var(--border) }
  .image-card-grid { grid-template-columns:minmax(0,1fr) }
}
</style>
