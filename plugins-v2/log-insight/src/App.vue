<script setup lang="ts">
// 作者：Lethe；创建日期：2026-12-12。
// 2026-12-23：统一为 WinShun 风格界面（免登录直连宿主会话、实时轮询、Trace 追踪、异常聚类、详情侧栏与本地文件导入）。
import { onMounted, onUnmounted, ref } from 'vue'
import Icon from '../../shared/Icon.vue'
import PluginWindowChrome from '../../shared/PluginWindowChrome.vue'
import '../../shared/winshun.css'
import { invoke } from './engine'

const host = (window as any).opsdeckPlugin

const servers = ref<any[]>([])
const selectedServerId = ref('')
const containers = ref<any[]>([])
const selectedContainer = ref('')
const queryText = ref('')
const levelFilter = ref('')
const traceFilter = ref('')
const activeGroup = ref('')
const localPaste = ref('')
const showPaste = ref(false)
const autoFollow = ref(false)
const selectedRow = ref<any>(null)
const busy = ref(false)
const statusText = ref('')
const statusTone = ref<'info' | 'ok' | 'error'>('info')
const result = ref<any>({ rows: [], total: 0, errors: 0, groups: [], retained: 0, dropped: 0 })
let followTimer: ReturnType<typeof setInterval> | undefined

function setStatus(text: string, tone: 'info' | 'ok' | 'error' = 'info') {
  statusText.value = text
  statusTone.value = tone
}

async function sessionFetch(path: string) {
  const res = await host.session.get(path)
  return new Response(res.body, { status: res.status })
}

async function loadServers() {
  try {
    const res = await sessionFetch('/api/servers')
    if (!res.ok) {
      setStatus('请先在云舵主窗口登录后即可直连服务器日志（当前也可导入本地日志文件或粘贴排障）', 'info')
      return
    }
    const data = await res.json()
    servers.value = Array.isArray(data) ? data : data.servers || []
    if (servers.value.length && !selectedServerId.value) {
      selectedServerId.value = String(servers.value[0].id)
      await loadContainers()
    }
  } catch {
    setStatus('等待主窗口连接服务…', 'info')
  }
}

async function loadContainers() {
  containers.value = []
  selectedContainer.value = ''
  if (!selectedServerId.value) return
  try {
    const res = await sessionFetch(`/api/servers/${encodeURIComponent(selectedServerId.value)}/discovery`)
    if (!res.ok) {
      setStatus(`读取容器列表失败（HTTP ${res.status}）`, 'error')
      return
    }
    const data = await res.json()
    const list = Array.isArray(data?.containers) ? data.containers : Array.isArray(data?.resources?.containers) ? data.resources.containers : []
    containers.value = list
    if (list.length) {
      const running = list.find((c: any) => c?.state === 'running') || list[0]
      selectedContainer.value = running.name || running.id || ''
      setStatus(`已加载 ${list.length} 个容器，点击「拉取并聚合」即可读取日志`, 'ok')
    } else {
      setStatus('该服务器暂无已发现的容器快照，请先在云舵主窗口打开该服务器触发资源发现，再点击「刷新容器」', 'info')
    }
  } catch (e) {
    setStatus((e as Error).message || '读取容器列表失败', 'error')
  }
}

async function pullContainerLogs() {
  if (!selectedServerId.value || !selectedContainer.value || busy.value) return
  busy.value = true
  setStatus(`正在拉取 ${selectedContainer.value} 最近日志…`, 'info')
  try {
    const url = `/api/servers/${encodeURIComponent(selectedServerId.value)}/logs?container=${encodeURIComponent(selectedContainer.value)}&once=1&tail=300`
    const res = await sessionFetch(url)
    if (!res.ok) {
      let detail = `HTTP ${res.status}`
      try {
        const errObj = await res.json()
        if (errObj?.error) detail = errObj.error
      } catch { /* 非 JSON 响应忽略 */ }
      throw new Error(`拉取日志失败（${detail}）`)
    }
    const text = await res.text()
    result.value = await invoke('ingest', {
      sourceId: `${selectedServerId.value}:${selectedContainer.value}`,
      service: selectedContainer.value,
      text
    })
    setStatus(`已聚合 ${selectedContainer.value} 日志，当前共保留 ${result.value.retained} 条`, 'ok')
  } catch (e) {
    setStatus((e as Error).message, 'error')
  } finally {
    busy.value = false
  }
}

function toggleAutoFollow() {
  autoFollow.value = !autoFollow.value
  clearInterval(followTimer)
  if (autoFollow.value) {
    void pullContainerLogs()
    followTimer = setInterval(() => {
      if (selectedContainer.value) void pullContainerLogs()
    }, 5000)
  }
}

function pickLocalLogFile(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  if (!file) return
  const reader = new FileReader()
  reader.onload = async () => {
    const text = String(reader.result || '')
    result.value = await invoke('ingest', {
      sourceId: `file:${file.name}`,
      service: file.name,
      text
    })
    setStatus(`已导入本地日志「${file.name}」，当前共 ${result.value.retained} 条`, 'ok')
  }
  reader.readAsText(file)
  input.value = ''
}

async function ingestLocal() {
  if (!localPaste.value.trim()) return
  result.value = await invoke('ingest', {
    sourceId: 'local-paste',
    service: '本地粘贴',
    text: localPaste.value
  })
  localPaste.value = ''
  showPaste.value = false
  setStatus(`已导入本地日志，当前共 ${result.value.retained} 条`, 'ok')
}

async function runQuery() {
  result.value = await invoke('query', {
    query: queryText.value,
    level: levelFilter.value,
    trace: traceFilter.value,
    group: activeGroup.value,
    tail: true
  })
}

function resetFilters() {
  queryText.value = ''
  levelFilter.value = ''
  traceFilter.value = ''
  activeGroup.value = ''
  void runQuery()
}

function followTrace(trace: string) {
  traceFilter.value = trace
  selectedRow.value = null
  void runQuery()
}

async function clearLogs() {
  activeGroup.value = ''
  selectedRow.value = null
  result.value = await invoke('clear')
  setStatus('已清空日志缓冲', 'info')
}

async function exportLogs() {
  const res = await invoke('export', {
    query: queryText.value,
    level: levelFilter.value,
    trace: traceFilter.value,
    group: activeGroup.value
  })
  if (res?.text) {
    await navigator.clipboard?.writeText(res.text).catch(() => {})
    setStatus('脱敏日志结果已复制到剪贴板', 'ok')
  }
}

function levelClass(lvl: string) {
  const v = String(lvl || '').toUpperCase()
  if (v === 'FATAL' || v === 'ERROR') return 'danger'
  if (v === 'WARN') return 'warn'
  if (v === 'INFO') return 'accent'
  return ''
}

onMounted(async () => {
  await loadServers()
  await runQuery()
})
onUnmounted(() => clearInterval(followTimer))
</script>

<template>
  <div class="ws-shell">
    <PluginWindowChrome
      plugin-id="cn.opsdeck.log-insight"
      window-id="main"
      title="日志聚合排障"
      subtitle="免登录直连宿主会话 · 堆栈合并 · Trace ID 追查 · 异常指纹聚类"
      icon="history"
    />

    <div class="ws-toolbar">
      <div class="ws-toolbar-left">
        <select v-model="selectedServerId" class="ws-select" style="min-width:140px" aria-label="选择服务器" @change="loadContainers()">
          <option value="">选择服务器…</option>
          <option v-for="s in servers" :key="s.id" :value="String(s.id)">{{ s.name }}</option>
        </select>
        <select v-model="selectedContainer" class="ws-select" style="min-width:170px;max-width:250px" aria-label="选择容器">
          <option value="">{{ containers.length ? '选择容器…' : '暂无可选容器' }}</option>
          <option v-for="c in containers" :key="c.name || c.id" :value="c.name || c.id">
            {{ c.name || c.id }}{{ c.state ? `（${c.state === 'running' ? '运行中' : c.state === 'exited' ? '已停止' : c.state}）` : '' }}
          </option>
        </select>
        <button type="button" class="ws-btn" :disabled="!selectedServerId" title="重新加载当前服务器容器列表" @click="loadContainers()">
          <Icon name="refresh" :size="13" />
          <span>刷新容器</span>
        </button>
        <button type="button" class="ws-btn primary" :disabled="busy || !selectedContainer" @click="pullContainerLogs()">
          <span>{{ busy ? '拉取中…' : '拉取并聚合' }}</span>
        </button>
        <button type="button" class="ws-btn" :class="{ active: autoFollow }" :disabled="!selectedContainer" @click="toggleAutoFollow()">
          <span v-if="autoFollow" class="ws-dot ok"></span>
          <span>{{ autoFollow ? '停止跟随' : '实时跟随' }}</span>
        </button>
      </div>
      <div class="ws-toolbar-right">
        <label class="ws-btn log-file-btn">
          <Icon name="upload" :size="13" />
          <span>导入文件</span>
          <input type="file" hidden accept=".log,.txt,.json" @change="pickLocalLogFile" />
        </label>
        <button type="button" class="ws-btn" :class="{ active: showPaste }" @click="showPaste = !showPaste">粘贴日志</button>
        <button type="button" class="ws-btn" @click="exportLogs()">
          <Icon name="download" :size="13" />
          <span>复制脱敏结果</span>
        </button>
        <button type="button" class="ws-btn danger" @click="clearLogs()">清空</button>
      </div>
    </div>

    <main class="ws-body fixed">
      <div v-if="statusText" class="ws-notice" :class="statusTone" role="status">{{ statusText }}</div>

      <section class="ws-strip log-filter-bar">
        <input v-model="queryText" class="ws-input" style="flex:1;min-width:160px" placeholder="关键词检索（回车筛选）…" @keyup.enter="runQuery()" />
        <input v-model="traceFilter" class="ws-input" style="width:210px" placeholder="Trace ID 追踪…" @keyup.enter="runQuery()" />
        <select v-model="levelFilter" class="ws-select" style="width:120px" aria-label="日志级别" @change="runQuery()">
          <option value="">全部级别</option>
          <option value="FATAL">FATAL</option>
          <option value="ERROR">ERROR</option>
          <option value="WARN">WARN</option>
          <option value="INFO">INFO</option>
          <option value="DEBUG">DEBUG</option>
        </select>
        <button type="button" class="ws-btn" @click="runQuery()">筛选</button>
        <button type="button" class="ws-btn" @click="resetFilters()">重置</button>
      </section>

      <section v-if="showPaste" class="ws-card pad-sm log-paste-card">
        <textarea v-model="localPaste" class="ws-textarea" style="min-height:96px;width:100%" placeholder="粘贴本地日志内容，将自动脱敏、合并异常堆栈并提取 Trace ID…"></textarea>
        <div class="log-paste-actions">
          <button type="button" class="ws-btn" @click="showPaste = false">取消</button>
          <button type="button" class="ws-btn primary" @click="ingestLocal()">导入解析</button>
        </div>
      </section>

      <div class="log-layout" :class="{ 'has-detail': Boolean(selectedRow) }">
        <!-- 左侧异常指纹聚类 -->
        <aside class="ws-card pad-sm log-side">
          <div class="log-card-head">
            <strong>异常指纹聚类</strong>
            <span class="ws-tag danger">{{ result.errors || 0 }} 错误</span>
          </div>
          <button v-if="activeGroup" type="button" class="ws-btn sm" style="align-self:flex-start" @click="activeGroup = ''; runQuery()">
            显示全部异常
          </button>
          <div class="log-group-list">
            <button
              v-for="g in result.groups || []"
              :key="g.id"
              type="button"
              class="ws-list-item log-group-btn"
              :class="{ active: activeGroup === g.id }"
              @click="activeGroup = g.id; runQuery()"
            >
              <span class="log-group-count">{{ g.count }}</span>
              <span class="log-group-title">{{ g.title }}</span>
            </button>
            <div v-if="!(result.groups || []).length" class="ws-empty log-side-empty">
              <small>暂无异常聚合记录</small>
            </div>
          </div>
        </aside>

        <!-- 中间日志流 -->
        <section class="ws-card pad-sm log-main">
          <div class="log-card-head">
            <span class="ws-muted">共匹配 <b style="color:var(--ws-ink)">{{ result.total }}</b> 条（已保留 {{ result.retained }} 条）· 点击任意日志查看详情</span>
            <span v-if="traceFilter" class="ws-tag accent">Trace: {{ traceFilter }}</span>
          </div>
          <div class="log-stream-list">
            <button
              v-for="row in result.rows || []"
              :key="row.id"
              type="button"
              class="log-row"
              :class="[levelClass(row.level), { active: selectedRow?.id === row.id }]"
              @click="selectedRow = row"
            >
              <div class="log-row-meta">
                <span class="ws-tag">{{ row.service }}</span>
                <span class="ws-tag" :class="levelClass(row.level)">{{ row.level }}</span>
                <span v-if="row.trace" class="ws-tag accent">trace: {{ row.trace }}</span>
              </div>
              <pre class="log-row-text">{{ row.text }}</pre>
            </button>
            <div v-if="!(result.rows || []).length" class="ws-empty log-stream-empty">
              <span class="ws-empty-icon"><Icon name="terminal" :size="20" /></span>
              <strong>暂无日志内容</strong>
              <small>在顶栏选择服务器与容器点击「拉取并聚合」，或点击「导入文件 / 粘贴日志」开始排障。</small>
            </div>
          </div>
        </section>

        <!-- 右侧日志详情 -->
        <aside v-if="selectedRow" class="ws-card pad-sm log-detail">
          <div class="log-card-head">
            <strong>日志详情</strong>
            <button type="button" class="ws-btn xs" @click="selectedRow = null">关闭</button>
          </div>
          <dl class="log-kv">
            <div><dt>服务</dt><dd>{{ selectedRow.service }}</dd></div>
            <div><dt>级别</dt><dd><span class="ws-tag" :class="levelClass(selectedRow.level)">{{ selectedRow.level }}</span></dd></div>
            <div v-if="selectedRow.trace"><dt>Trace ID</dt><dd class="ws-mono">{{ selectedRow.trace }}</dd></div>
          </dl>
          <button v-if="selectedRow.trace" type="button" class="ws-btn primary" @click="followTrace(selectedRow.trace)">
            <Icon name="link" :size="13" />
            <span>按此 Trace ID 追查全链路</span>
          </button>
          <pre class="ws-pre log-detail-pre">{{ selectedRow.text }}</pre>
        </aside>
      </div>
    </main>
  </div>
</template>

<style scoped>
.log-file-btn {
  cursor: pointer;
}

.log-filter-bar {
  flex-wrap: wrap;
}

.log-paste-card {
  display: flex;
  flex-direction: column;
  gap: 8px;
  flex-shrink: 0;
}

.log-paste-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}

.log-layout {
  display: grid;
  grid-template-columns: 248px minmax(0, 1fr);
  gap: 12px;
  flex: 1;
  min-height: 0;
}

.log-layout.has-detail {
  grid-template-columns: 232px minmax(0, 1fr) 320px;
}

@media (max-width: 980px) {
  .log-layout,
  .log-layout.has-detail {
    grid-template-columns: 1fr;
    overflow: auto;
  }
}

.log-side,
.log-main,
.log-detail {
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-height: 0;
  overflow: hidden;
}

.log-card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-shrink: 0;
}

.log-card-head strong {
  font-size: 13px;
  font-weight: 600;
}

.log-group-list {
  flex: 1;
  min-height: 0;
  overflow: auto;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.log-group-btn {
  flex-direction: row !important;
  align-items: flex-start !important;
  gap: 8px !important;
}

.log-group-count {
  min-width: 24px;
  height: 20px;
  padding: 0 6px;
  border-radius: 6px;
  display: inline-grid;
  place-items: center;
  background: var(--ws-danger-soft);
  color: var(--ws-danger);
  font-size: 11px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  flex-shrink: 0;
}

.log-group-title {
  font-size: 12px;
  line-height: 1.45;
  color: var(--ws-ink);
  overflow-wrap: anywhere;
}

.log-side-empty {
  padding: 20px 8px;
}

.log-stream-list {
  flex: 1;
  min-height: 0;
  overflow: auto;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.log-row {
  width: 100%;
  display: flex;
  flex-direction: column;
  align-items: stretch;
  justify-content: flex-start;
  text-align: left;
  gap: 6px;
  padding: 9px 11px;
  border-radius: 9px;
  border: 1px solid var(--ws-border);
  border-left: 3px solid var(--ws-border-strong);
  background: var(--ws-card-sub);
  color: var(--ws-ink);
  cursor: pointer;
  transition: background-color 140ms ease, border-color 140ms ease;
}

.log-row:hover {
  background: var(--ws-soft-hover);
}

.log-row.active {
  background: var(--ws-accent-soft);
  border-color: color-mix(in srgb, var(--ws-accent) 42%, transparent);
  border-left-color: var(--ws-accent);
}

.log-row.danger {
  border-left-color: var(--ws-danger);
}

.log-row.warn {
  border-left-color: var(--ws-warn);
}

.log-row.accent {
  border-left-color: var(--ws-accent);
}

.log-row-meta {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.log-row-text {
  margin: 0;
  font-family: var(--ws-font-mono);
  font-size: 11.5px;
  line-height: 1.5;
  white-space: pre-wrap;
  word-break: break-word;
  color: var(--ws-ink);
}

.log-stream-empty {
  flex: 1;
  min-height: 200px;
}

.log-kv {
  margin: 0;
  display: flex;
  flex-direction: column;
  gap: 7px;
  padding: 10px 12px;
  border-radius: 9px;
  border: 1px solid var(--ws-border);
  background: var(--ws-card-sub);
}

.log-kv div {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}

.log-kv dt {
  margin: 0;
  font-size: 11.5px;
  color: var(--ws-muted);
  flex-shrink: 0;
}

.log-kv dd {
  margin: 0;
  font-size: 12px;
  color: var(--ws-ink);
  text-align: right;
  overflow-wrap: anywhere;
}

.log-detail-pre {
  flex: 1;
  min-height: 0;
}
</style>
