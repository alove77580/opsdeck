<script setup lang="ts">
// 作者：Lethe；创建日期：2026-11-06。
import { computed, nextTick, onMounted, onUnmounted, reactive, ref, watch } from 'vue'
import Icon from './Icon.vue'
import { api } from './api'
import type { Discovery, Server } from './types'
import { buildArchitecture, layoutArchitecture, relatedResources, resourceIcons, resourceLabels, NODE_HEIGHT, NODE_WIDTH, type ArchitectureDatabase, type ArchitectureNode, type ResourceKind } from './architecture'

const props = defineProps<{ servers: Server[]; currentId: string; discovery: Discovery | null; admin: boolean; discovering: boolean; stale: boolean }>()
const emit = defineEmits<{ refresh: []; navigate: [page: string]; database: [] }>()
const snapshots = ref<Record<string, Discovery | null>>({})
const databases = ref<ArchitectureDatabase[]>([])
const failures = ref<string[]>([])
const loading = ref(false)
const scope = ref(props.currentId || 'all')
const search = ref('')
const kind = ref<ResourceKind | 'all'>('all')
const attentionOnly = ref(false)
const neighborhoodOnly = ref(false)
const selectedId = ref('')
const selectedEdgeId = ref('')
const canvas = ref<HTMLElement | null>(null)
const viewport = reactive({ x: 24, y: 24, scale: 1 })
const positions = ref<Record<string, { x: number; y: number }>>({})
let generation = 0
let controller: AbortController | undefined
let observer: ResizeObserver | undefined
let gesture: { pointerId: number; x: number; y: number; originalX: number; originalY: number; nodeId?: string; moved: boolean } | undefined
let suppressClick = false

async function loadSnapshots() {
  const token = ++generation
  controller?.abort()
  controller = new AbortController()
  const signal = controller.signal
  loading.value = true
  failures.value = []
  // 每轮重建快照，失败时明确缺失，避免沿用已删除资源或旧账号数据。
  const next: Record<string, Discovery | null> = {}, errors: string[] = []
  const queue = [...props.servers]
  const worker = async () => {
    while (queue.length && token === generation) {
      const server = queue.shift()!
      try { next[server.id] = await api<Discovery | null>(`/api/servers/${encodeURIComponent(server.id)}/discovery`, { signal }) }
      catch (error) { errors.push(`${server.name}：${(error as Error).message}`) }
    }
  }
  const loadDatabases = async () => {
    if (!props.admin) return []
    try { return await api<ArchitectureDatabase[]>('/api/databases', { signal }) }
    catch (error) { errors.push(`数据库配置：${(error as Error).message}`); return [] }
  }
  const [connections] = await Promise.all([loadDatabases(), ...Array.from({ length: Math.min(4, queue.length) }, worker)])
  if (token !== generation) return
  snapshots.value = next
  databases.value = connections
  failures.value = errors
  loading.value = false
}
watch(() => [props.servers.map(server => server.id).join('|'), props.admin], () => { void loadSnapshots() }, { immediate: true })
watch(() => props.currentId, value => { scope.value = value || 'all'; selectedId.value = ''; selectedEdgeId.value = ''; positions.value = {} })
const effectiveSnapshots = computed(() => ({ ...snapshots.value, ...(props.currentId && props.discovery ? { [props.currentId]: props.discovery } : {}) }))
const graph = computed(() => buildArchitecture(props.servers, effectiveSnapshots.value, props.admin ? databases.value : []))
const selected = computed(() => graph.value.nodes.find(node => node.id === selectedId.value))
const selectedEdge = computed(() => graph.value.edges.find(edge => edge.id === selectedEdgeId.value))
const neighbors = computed(() => selected.value ? relatedResources(graph.value, selected.value.id) : new Set<string>())
const scopeNodes = computed(() => graph.value.nodes.filter(node => scope.value === 'all' || node.serverId === scope.value))
const visibleGraph = computed(() => {
  const query = search.value.trim().toLowerCase()
  const nodes = scopeNodes.value.filter(node => (kind.value === 'all' || node.kind === kind.value)
    && (!attentionOnly.value || node.state === 'attention')
    && (!neighborhoodOnly.value || !selected.value || neighbors.value.has(node.id))
    && (!query || `${node.label} ${node.subtitle} ${node.details.map(detail => detail.value).join(' ')}`.toLowerCase().includes(query)))
  const ids = new Set(nodes.map(node => node.id))
  return layoutArchitecture({ nodes, edges: graph.value.edges.filter(edge => ids.has(edge.source) && ids.has(edge.target)) })
})
const nodes = computed(() => visibleGraph.value.nodes.map(node => ({ ...node, ...(positions.value[node.id] || {}) })))
const nodeMap = computed(() => new Map(nodes.value.map(node => [node.id, node])))
const connectedEdges = computed(() => graph.value.edges.filter(edge => edge.source === selectedId.value || edge.target === selectedId.value))
const attentionCount = computed(() => scopeNodes.value.filter(node => node.state === 'attention').length)
const noSnapshots = computed(() => props.servers.filter(server => (scope.value === 'all' || scope.value === server.id) && !effectiveSnapshots.value[server.id]))
const warnings = computed(() => props.servers.filter(server => scope.value === 'all' || scope.value === server.id).flatMap(server => (effectiveSnapshots.value[server.id]?.warnings || []).map(warning => `${server.name}：${warning}`)))
const scopeTime = computed(() => scope.value === 'all' ? '多服务器快照 · 采集时间见节点详情' : formatTime(effectiveSnapshots.value[scope.value]?.at))
function formatTime(value?: string) { if (!value) return '尚未采集'; const date = new Date(value); return Number.isNaN(date.getTime()) ? '采集时间未知' : date.toLocaleString('zh-CN', { hour12: false }) }
function titleOf(id: string) { return graph.value.nodes.find(node => node.id === id)?.label || '未知资源' }
function point(node: ArchitectureNode, right: boolean) { return { x: node.x + (right ? NODE_WIDTH : 0), y: node.y + NODE_HEIGHT / 2 } }
function edgePath(source: string, target: string) {
  const a = nodeMap.value.get(source), b = nodeMap.value.get(target)
  if (!a || !b) return ''
  const forward = a.x <= b.x, start = point(a, forward), end = point(b, !forward), distance = Math.max(60, Math.abs(end.x - start.x) * .45)
  return `M${start.x},${start.y} C${start.x + (forward ? distance : -distance)},${start.y} ${end.x + (forward ? -distance : distance)},${end.y} ${end.x},${end.y}`
}
function edgeActive(source: string, target: string) { return selectedId.value === source || selectedId.value === target }
function selectNode(id: string) {
  if (suppressClick) { suppressClick = false; return }
  selectedId.value = id; selectedEdgeId.value = ''
}
function selectEdge(id: string) { selectedEdgeId.value = id; selectedId.value = ''; neighborhoodOnly.value = false }
function clearSelection() { selectedId.value = ''; selectedEdgeId.value = ''; neighborhoodOnly.value = false }
function clearFilters() { search.value = ''; kind.value = 'all'; attentionOnly.value = false; neighborhoodOnly.value = false }
function fit(readable = false) {
  if (!canvas.value || !nodes.value.length) return
  const left = Math.min(...nodes.value.map(node => node.x)), top = Math.min(...nodes.value.map(node => node.y))
  const right = Math.max(...nodes.value.map(node => node.x + NODE_WIDTH)), bottom = Math.max(...nodes.value.map(node => node.y + NODE_HEIGHT))
  const width = canvas.value.clientWidth, height = canvas.value.clientHeight
  viewport.scale = Math.max(readable && width < 600 ? .65 : .12, Math.min(1.2, (width - 64) / (right - left), (height - 110) / (bottom - top)))
  viewport.x = (readable && (right - left) * viewport.scale > width - 64 ? 24 : (width - (right - left) * viewport.scale) / 2) - left * viewport.scale
  viewport.y = (height - (bottom - top) * viewport.scale) / 2 - top * viewport.scale + 12
}
function zoom(factor: number, x = (canvas.value?.clientWidth || 800) / 2, y = (canvas.value?.clientHeight || 600) / 2) {
  const scale = Math.min(2, Math.max(.12, viewport.scale * factor)), ratio = scale / viewport.scale
  viewport.x = x - (x - viewport.x) * ratio; viewport.y = y - (y - viewport.y) * ratio; viewport.scale = scale
}
function wheel(event: WheelEvent) { const rect = canvas.value!.getBoundingClientRect(); zoom(Math.exp(-Math.max(-150, Math.min(150, event.deltaY)) * .003), event.clientX - rect.left, event.clientY - rect.top) }
function startGesture(event: PointerEvent, node?: ArchitectureNode) {
  if (event.button !== 0 || gesture) return
  suppressClick = false
  gesture = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, originalX: node?.x ?? viewport.x, originalY: node?.y ?? viewport.y, nodeId: node?.id, moved: false }
  ;(event.currentTarget as Element).setPointerCapture(event.pointerId)
}
function moveGesture(event: PointerEvent) {
  if (!gesture || gesture.pointerId !== event.pointerId) return
  const dx = event.clientX - gesture.x, dy = event.clientY - gesture.y
  if (Math.abs(dx) + Math.abs(dy) > 4) gesture.moved = true
  if (!gesture.moved) return
  if (gesture.nodeId) positions.value[gesture.nodeId] = { x: gesture.originalX + dx / viewport.scale, y: gesture.originalY + dy / viewport.scale }
  else { viewport.x = gesture.originalX + dx; viewport.y = gesture.originalY + dy }
}
function endGesture(event: PointerEvent) { if (gesture?.pointerId === event.pointerId) { suppressClick = gesture.moved; gesture = undefined } }
function resetLayout() { positions.value = {}; void nextTick(() => fit(true)) }
function handleKey(event: KeyboardEvent) {
  if (event.target !== canvas.value) return
  if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', '+', '=', '-', '0', 'Escape'].includes(event.key)) event.preventDefault()
  if (event.key === 'ArrowLeft') viewport.x += 40
  if (event.key === 'ArrowRight') viewport.x -= 40
  if (event.key === 'ArrowUp') viewport.y += 40
  if (event.key === 'ArrowDown') viewport.y -= 40
  if (event.key === '+' || event.key === '=') zoom(1.2)
  if (event.key === '-') zoom(1 / 1.2)
  if (event.key === '0') fit()
  if (event.key === 'Escape') clearSelection()
}
function exportGraph() {
  const data = { exportedAt: new Date().toISOString(), scope: scope.value, note: '资源发现快照，不代表实时健康状态；连线依据见 evidence。', nodes: nodes.value, edges: visibleGraph.value.edges }
  const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }))
  const link = document.createElement('a'); link.href = url; link.download = '架构沙盘.json'; link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000)
}
watch(() => nodes.value.map(node => node.id).join('|'), async () => { await nextTick(); fit(true) })
watch(scope, () => { clearSelection(); positions.value = {} })
watch(() => props.servers.map(server => server.id), ids => { if (scope.value !== 'all' && !ids.includes(scope.value)) scope.value = 'all' })
watch(() => graph.value.nodes.map(node => node.id), ids => { if (selectedId.value && !ids.includes(selectedId.value)) clearSelection() })
watch(() => graph.value.edges.map(edge => edge.id), ids => { if (selectedEdgeId.value && !ids.includes(selectedEdgeId.value)) clearSelection() })
onMounted(() => { observer = new ResizeObserver(() => fit(true)); if (canvas.value) observer.observe(canvas.value); fit(true) })
onUnmounted(() => { generation++; controller?.abort(); observer?.disconnect(); gesture = undefined })
</script>

<template>
  <section class="architecture" aria-label="架构沙盘">
    <header class="architecture-heading">
      <div><h2><Icon name="topology" :size="20" />架构沙盘</h2><p>从服务器到服务与数据，沿着连线查看资源关系。</p></div>
      <div class="architecture-actions"><button class="secondary" :disabled="loading" @click="loadSnapshots"><Icon name="refresh" :size="15" />{{ loading ? '读取中…' : '重读快照' }}</button><button class="secondary" :disabled="!nodes.length" @click="exportGraph">导出关系</button></div>
    </header>
    <div class="architecture-toolbar">
      <select v-model="scope" aria-label="沙盘服务器范围"><option value="all">全部服务器</option><option v-for="server in servers" :key="server.id" :value="server.id">{{ server.name }}</option></select>
      <input v-model="search" type="search" aria-label="搜索沙盘资源" placeholder="搜索名称、域名、地址、路径…" />
      <select v-model="kind" aria-label="资源类型"><option value="all">全部类型</option><option v-for="(label, value) in resourceLabels" :key="value" :value="value">{{ label }}</option></select>
      <label class="ui-switch-label"><input v-model="attentionOnly" type="checkbox" role="switch" class="ui-switch ui-switch-sm" /><span>只看需关注 <span>{{ attentionCount }}</span></span></label>
      <button class="text-button" @click="clearFilters">清除筛选</button>
    </div>
    <div class="architecture-snapshot"><span><i :class="{ pending: loading || stale }"></i>{{ loading ? '正在读取已保存的资源…' : scopeTime }}</span><span>{{ nodes.length }} 个资源 · {{ visibleGraph.edges.length }} 条关系 · 非实时监控</span></div>
    <div v-if="stale && (scope === currentId || scope === 'all')" class="architecture-warning" role="status">当前服务器显示上次发现结果，资源状态可能已变化。</div>
    <details v-if="failures.length || warnings.length || noSnapshots.length" class="architecture-warning"><summary>发现数据提示（{{ failures.length + warnings.length + noSnapshots.length }} 项）</summary><p v-for="message in failures" :key="message">{{ message }}</p><p v-for="message in warnings" :key="message">{{ message }}</p><p v-for="server in noSnapshots" :key="server.id">{{ server.name }} 尚无快照，请在顶栏选择该服务器并重新发现资源。</p></details>
    <div class="architecture-workspace">
      <div ref="canvas" class="architecture-canvas" tabindex="0" aria-label="资源关系画布，拖动空白平移，滚轮缩放；方向键平移，加减键缩放，0 适应画布" @wheel.prevent="wheel" @keydown="handleKey" @pointermove="moveGesture" @pointerup="endGesture" @pointercancel="endGesture" @lostpointercapture="endGesture">
        <div class="architecture-lanes" aria-hidden="true"><span>基础设施</span><span>容器与服务</span><span>网站入口</span><span>数据与共享</span></div>
        <svg class="architecture-svg" width="100%" height="100%" @pointerdown.self="startGesture($event)">
          <defs><marker id="architecture-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M 0 0 L 10 5 L 0 10 z" fill="currentColor" /></marker></defs>
          <g :transform="`translate(${viewport.x},${viewport.y}) scale(${viewport.scale})`">
            <g v-for="edge in visibleGraph.edges" :key="edge.id" class="architecture-edge" :class="{ emphasized: edgeActive(edge.source, edge.target) || selectedEdgeId === edge.id, faded: selected && !edgeActive(edge.source, edge.target) }" role="button" tabindex="0" :aria-label="`${titleOf(edge.source)} → ${titleOf(edge.target)}：${edge.label}`" @click.stop="selectEdge(edge.id)" @keydown.enter.prevent="selectEdge(edge.id)" @keydown.space.prevent="selectEdge(edge.id)">
              <title>{{ edge.label }}：{{ edge.evidence }}</title><path :d="edgePath(edge.source, edge.target)" class="architecture-edge-hit" /><path :d="edgePath(edge.source, edge.target)" class="architecture-edge-line" marker-end="url(#architecture-arrow)" />
            </g>
            <g v-for="node in nodes" :key="node.id" :transform="`translate(${node.x},${node.y})`" class="architecture-node" :class="[node.kind, { selected: selectedId === node.id, faded: selected && !neighbors.has(node.id) }]" role="button" tabindex="0" :aria-label="`${resourceLabels[node.kind]}：${node.label}，${node.status}`" :aria-pressed="selectedId === node.id" @pointerdown.stop="startGesture($event, node)" @click.stop="selectNode(node.id)" @keydown.enter.prevent="selectNode(node.id)" @keydown.space.prevent="selectNode(node.id)">
              <title>{{ node.label }} · {{ node.subtitle }}</title><rect class="architecture-node-bg" :width="NODE_WIDTH" :height="NODE_HEIGHT" rx="7" /><rect class="architecture-node-accent" width="3" height="30" x="0" y="18" rx="1.5" />
              <foreignObject x="14" y="12" width="194" height="66"><div xmlns="http://www.w3.org/1999/xhtml" class="architecture-node-content"><div class="architecture-node-name"><Icon :name="resourceIcons[node.kind]" :size="16" /><strong>{{ node.label }}</strong></div><p>{{ node.subtitle }}</p><span class="architecture-node-status" :class="node.state"><i></i>{{ node.status }}</span></div></foreignObject>
            </g>
          </g>
        </svg>
        <div v-if="!nodes.length" class="architecture-empty"><Icon name="topology" :size="32" /><strong>{{ loading ? '正在整理资源关系' : '没有匹配的资源' }}</strong><p>{{ servers.length ? '调整服务器范围或清除筛选后重试。' : '添加服务器后即可构建架构沙盘。' }}</p><button class="secondary" @click="clearFilters">清除筛选</button></div>
        <div class="architecture-canvas-tools"><button type="button" title="缩小" aria-label="缩小沙盘" @click="zoom(1 / 1.2)">−</button><output>{{ Math.round(viewport.scale * 100) }}%</output><button type="button" title="放大" aria-label="放大沙盘" @click="zoom(1.2)">+</button><span></span><button type="button" @click="fit()">适应画布</button><button type="button" @click="resetLayout">自动布局</button></div>
        <div class="architecture-canvas-hint">拖动节点整理 · 空白处平移 · 滚轮缩放</div>
      </div>
      <aside class="architecture-inspector" aria-label="资源与关系详情" aria-live="polite">
        <template v-if="selected">
          <div class="architecture-inspector-title"><span>{{ resourceLabels[selected.kind] }}</span><button aria-label="关闭资源详情" @click="clearSelection"><Icon name="close" :size="16" /></button></div>
          <h3>{{ selected.label }}</h3><p class="architecture-inspector-subtitle">{{ selected.subtitle }}</p>
          <span class="architecture-detail-state" :class="selected.state">{{ selected.status }}</span>
          <dl><template v-for="detail in selected.details" :key="detail.label"><dt>{{ detail.label }}</dt><dd>{{ detail.label === '采集时间' ? formatTime(detail.value) : detail.value || '—' }}</dd></template><dt v-if="selected.kind !== 'server' && selected.serverId">采集时间</dt><dd v-if="selected.kind !== 'server' && selected.serverId">{{ selected.kind === 'database' ? '连接配置，未探测' : formatTime(effectiveSnapshots[selected.serverId]?.at) }}</dd></dl>
          <div class="architecture-relation-title"><h4>直接关联 · {{ connectedEdges.length }}</h4><label><input v-model="neighborhoodOnly" type="checkbox" />聚焦</label></div>
          <p v-if="!connectedEdges.length" class="muted">没有已知关联；未发现不等于不存在。</p>
          <button v-for="edge in connectedEdges" :key="edge.id" class="architecture-relation" @click="selectEdge(edge.id)"><span>{{ edge.label }}<Icon name="arrow" :size="14" /></span><strong>{{ titleOf(edge.source === selected.id ? edge.target : edge.source) }}</strong></button>
          <button v-if="selected.kind === 'database' && admin" class="secondary wide" @click="emit('database')">打开数据库工作台</button>
          <button v-if="selected.serverId === currentId && ['container', 'site', 'server'].includes(selected.kind)" class="secondary wide" @click="emit('navigate', selected.kind === 'container' ? 'containers' : selected.kind === 'site' ? 'sites' : 'servers')">打开{{ resourceLabels[selected.kind] }}管理</button>
        </template>
        <template v-else-if="selectedEdge">
          <div class="architecture-inspector-title"><span>关系依据</span><button aria-label="关闭关系详情" @click="clearSelection"><Icon name="close" :size="16" /></button></div><h3>{{ selectedEdge.label }}</h3>
          <button class="architecture-endpoint" @click="selectNode(selectedEdge.source)">{{ titleOf(selectedEdge.source) }}</button><p class="architecture-direction">↓</p><button class="architecture-endpoint" @click="selectNode(selectedEdge.target)">{{ titleOf(selectedEdge.target) }}</button>
          <h4>这条线说明什么</h4><p>{{ selectedEdge.evidence }}</p><p class="muted">连线只表达上述已知关系，不表示实时流量或完整业务调用链。</p>
        </template>
        <template v-else>
          <div class="architecture-inspector-title"><span>沙盘导览</span><Icon name="topology" :size="17" /></div><h3>点选资源，顺着关系探索</h3><p>点击节点查看配置和直接关联；点击连线查看来源依据。共享目录可以帮助定位网站内容变更的影响范围。</p>
          <div class="architecture-resource-counts"><button v-for="(label, value) in resourceLabels" :key="value" @click="kind = kind === value ? 'all' : value" :aria-pressed="kind === value"><span><Icon :name="resourceIcons[value]" :size="16" />{{ label }}</span><strong>{{ scopeNodes.filter(node => node.kind === value).length }}</strong></button></div>
          <h4>数据说明</h4><p>沙盘读取已保存的资源快照。点击“重读快照”更新已保存的数据；需要重新采集时，请使用当前服务器的“重新发现”。</p>
          <p v-if="!admin" class="muted">数据库连接仅管理员可见。</p><p v-else class="muted">独立数据库连接显示在“全部服务器”范围。地址匹配与 SSH 跳板关系都有单独说明。</p>
          <button class="secondary wide" :disabled="!currentId || discovering" @click="emit('refresh')"><Icon name="refresh" :size="15" />{{ discovering ? '正在发现…' : '重新发现当前服务器' }}</button>
        </template>
      </aside>
    </div>
  </section>
</template>

<style scoped>
.architecture{min-width:0}.architecture-heading{display:flex;align-items:center;justify-content:space-between;gap:16px;margin-bottom:16px}.architecture-heading h2{display:flex;align-items:center;gap:9px;margin-bottom:5px}.architecture-heading p{color:var(--text-3);margin:0}.architecture-actions,.architecture-toolbar{display:flex;align-items:center;gap:8px;flex-wrap:wrap}.architecture-toolbar{padding:12px;background:var(--surface);border:1px solid var(--border);border-radius:6px 6px 0 0}.architecture-toolbar>input{flex:1;min-width:160px}.architecture-toolbar>select{max-width:220px}.architecture-toolbar label,.architecture-relation-title label{display:flex;align-items:center;gap:5px;font-size:12px;white-space:nowrap}.architecture-toolbar label span{background:var(--warn-bg);color:var(--warn);padding:0 5px;border-radius:3px}.architecture input[type=checkbox]{width:14px;height:14px;margin:0}.architecture-snapshot{display:flex;justify-content:space-between;gap:12px;padding:8px 12px;font-size:11px;color:var(--text-3);border:1px solid var(--border);border-top:0;background:var(--surface)}.architecture-snapshot span:first-child{display:flex;align-items:center;gap:7px}.architecture-snapshot i{width:6px;height:6px;background:var(--text-4);border-radius:50%;flex-shrink:0}.architecture-snapshot i.pending{background:var(--warn)}.architecture-warning{font-size:12px;background:var(--warn-bg);color:var(--warn);padding:10px 12px;border:1px solid var(--warn-border)}.architecture-warning summary{cursor:pointer}.architecture-warning p{margin:8px 0 0;overflow-wrap:anywhere}.architecture-workspace{display:grid;grid-template-columns:minmax(0,1fr) 290px;border:1px solid var(--border);border-top:0;border-radius:0 0 6px 6px;overflow:hidden;min-height:580px;height:calc(100dvh - 230px);max-height:1000px}.architecture-canvas{position:relative;min-width:0;overflow:hidden;touch-action:none;background-color:var(--surface-2);background-image:radial-gradient(var(--border-strong) .8px,transparent .8px);background-size:20px 20px;outline-offset:-3px}.architecture-svg{position:absolute;inset:0;user-select:none;touch-action:none;cursor:grab}.architecture-svg:active{cursor:grabbing}.architecture-lanes{position:absolute;inset:0 0 auto;display:flex;justify-content:space-around;background:linear-gradient(var(--surface-2) 65%,transparent);padding:18px 4px 24px;font-size:11px;color:var(--text-3);pointer-events:none;z-index:1;letter-spacing:1px}.architecture-edge{color:var(--text-4);cursor:pointer;outline:none}.architecture-edge-line{fill:none;stroke:currentColor;stroke-width:1.5}.architecture-edge-hit{fill:none;stroke:transparent;stroke-width:16}.architecture-edge.emphasized,.architecture-edge:hover,.architecture-edge:focus{color:var(--accent)}.architecture-edge.emphasized .architecture-edge-line,.architecture-edge:focus .architecture-edge-line{stroke-width:2.5}.architecture-node{--node-color:#61758c;cursor:grab;outline:none}.architecture-node.container{--node-color:#2e6d9e}.architecture-node.site{--node-color:#327d66}.architecture-node.database{--node-color:#7c619e}.architecture-node.directory{--node-color:#a67b31}.architecture-node-bg{fill:var(--surface);stroke:var(--border-strong);stroke-width:1}.architecture-node:hover .architecture-node-bg,.architecture-node:focus .architecture-node-bg{stroke:var(--accent);stroke-width:2}.architecture-node.selected .architecture-node-bg{fill:var(--accent-soft);stroke:var(--accent);stroke-width:2.5}.architecture-node-accent{fill:var(--node-color)}.architecture-node-content{font:12px/1.4 system-ui,"Microsoft YaHei",sans-serif;color:var(--text-1);pointer-events:none}.architecture-node-name{display:flex;align-items:center;gap:7px}.architecture-node-name svg{color:var(--node-color);flex-shrink:0}.architecture-node-name strong{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-size:13px}.architecture-node-content p{margin:5px 0 5px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:10px;color:var(--text-3)}.architecture-node-status{display:flex;align-items:center;gap:5px;font-size:10px;color:var(--text-3)}.architecture-node-status i{width:5px;height:5px;border-radius:50%;background:currentColor}.normal{color:var(--ok)}.attention{color:var(--warn)}.unknown{color:var(--text-3)}.faded{opacity:.25}.architecture-canvas-tools{position:absolute;bottom:18px;left:16px;display:flex;align-items:center;gap:2px;background:var(--surface);border:1px solid var(--border);border-radius:6px;padding:4px;box-shadow:var(--shadow-pop)}.architecture-canvas-tools button{height:28px;padding:0 9px;font-size:12px}.architecture-canvas-tools button:hover{background:var(--surface-2)}.architecture-canvas-tools output{width:44px;text-align:center;font-size:11px;font-variant-numeric:tabular-nums}.architecture-canvas-tools>span{height:16px;border-left:1px solid var(--border);margin:0 3px}.architecture-canvas-hint{position:absolute;bottom:62px;left:18px;font-size:10px;color:var(--text-3);pointer-events:none}.architecture-inspector{padding:18px;border-left:1px solid var(--border);background:var(--surface);overflow:auto;overflow-wrap:anywhere}.architecture-inspector-title{display:flex;justify-content:space-between;align-items:center;color:var(--text-3);font-size:11px;margin-bottom:18px}.architecture-inspector-title button{padding:3px}.architecture-inspector h3{font-size:15px;line-height:1.5;margin-bottom:8px}.architecture-inspector h4{font-size:12px;margin:22px 0 10px}.architecture-inspector p{font-size:12px;color:var(--text-3);line-height:1.8}.architecture-inspector-subtitle{margin-bottom:10px}.architecture-detail-state{font-size:11px;border:1px solid currentColor;border-radius:4px;padding:2px 6px}.architecture-inspector dl{margin:20px 0}.architecture-inspector dt{font-size:10px;color:var(--text-3);margin-top:13px}.architecture-inspector dd{font-size:12px;margin:4px 0 0;white-space:pre-wrap}.architecture-relation-title{display:flex;align-items:center;justify-content:space-between}.architecture-relation-title h4{margin:10px 0}.architecture-relation{display:block;width:100%;text-align:left;border:1px solid var(--border);border-radius:4px;padding:9px 10px;margin-bottom:7px}.architecture-relation:hover,.architecture-endpoint:hover{background:var(--accent-soft)}.architecture-relation span{display:flex;justify-content:space-between;font-size:10px;color:var(--text-3);margin-bottom:3px}.architecture-relation strong{font-size:12px;font-weight:500;overflow-wrap:anywhere}.architecture-inspector>.wide{margin-top:12px}.architecture-endpoint{display:block;width:100%;padding:12px;text-align:left;border:1px solid var(--border);border-radius:5px;overflow-wrap:anywhere}.architecture-direction{text-align:center;margin:8px!important}.architecture-resource-counts{margin-top:20px}.architecture-resource-counts button{display:flex;justify-content:space-between;width:100%;padding:10px 0;border-bottom:1px solid var(--border);font-size:12px}.architecture-resource-counts span{display:flex;align-items:center;gap:9px}.architecture-resource-counts button[aria-pressed=true]{color:var(--accent)}.architecture-empty{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:12px;pointer-events:none;color:var(--text-3)}.architecture-empty p{margin:0;font-size:12px;max-width:260px;text-align:center}.architecture-empty button{pointer-events:auto}
@media(min-width:1600px){.architecture-workspace{grid-template-columns:minmax(0,1fr) 320px}}
@media(max-width:1000px){.architecture-workspace{grid-template-columns:minmax(0,1fr) 250px}.architecture-toolbar>select{max-width:175px}.architecture-heading{align-items:flex-start}.architecture-actions{flex-shrink:0}.architecture-canvas-tools{left:8px}.architecture-canvas-tools button{padding:0 6px}}
@media(max-width:760px){.architecture-heading{flex-direction:column;gap:10px}.architecture-workspace{height:auto;max-height:none;grid-template-columns:1fr}.architecture-canvas{height:460px}.architecture-inspector{max-height:420px;border-left:0;border-top:1px solid var(--border)}.architecture-snapshot{flex-direction:column;gap:4px}.architecture-toolbar>select{flex:1;max-width:none}.architecture-toolbar>input{order:-1;flex-basis:100%}.architecture-canvas-hint{font-size:9px}}
@media(max-width:480px){.architecture-toolbar>select{flex:1 1 calc(50% - 8px);min-width:0}.architecture-lanes{display:none}}
</style>
