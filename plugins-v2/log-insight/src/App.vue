<script setup lang="ts">
// 作者：Lethe；创建日期：2026-12-12。
// 独立插件液态玻璃界面：日志聚合排障（免登录直连宿主会话、实时轮询、Trace 追踪、异常聚类、详情侧栏与本地文件导入）
import { onMounted, onUnmounted, ref } from 'vue'
import PluginWindowChrome from '../../shared/PluginWindowChrome.vue'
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
const result = ref<any>({ rows: [], total: 0, errors: 0, groups: [], retained: 0, dropped: 0 })
let followTimer: ReturnType<typeof setInterval> | undefined


async function sessionFetch(path: string) { const res = await host.session.get(path); return new Response(res.body, { status: res.status }) }

async function loadServers() {
  try {
    const res = await sessionFetch('/api/servers')
    if (!res.ok) {
      statusText.value = '请先在云舵主窗口登录后即可直连服务器日志（当前也可导入本地日志文件或粘贴排障）'
      return
    }
    const data = await res.json()
    servers.value = Array.isArray(data) ? data : data.servers || []
    if (servers.value.length && !selectedServerId.value) {
      selectedServerId.value = String(servers.value[0].id)
      await loadContainers()
    }
  } catch {
    statusText.value = '等待主窗口连接服务…'
  }
}

async function loadContainers() {
  containers.value = []
  selectedContainer.value = ''
  if (!selectedServerId.value) return
  try {
    const res = await sessionFetch(`/api/servers/${encodeURIComponent(selectedServerId.value)}/discovery`)
    if (!res.ok) {
      statusText.value = `读取容器列表失败（HTTP ${res.status}）`
      return
    }
    const data = await res.json()
    const list = Array.isArray(data?.containers) ? data.containers : Array.isArray(data?.resources?.containers) ? data.resources.containers : []
    containers.value = list
    if (list.length) {
      const running = list.find((c: any) => c?.state === 'running') || list[0]
      selectedContainer.value = running.name || running.id || ''
      statusText.value = `已加载 ${list.length} 个容器，点击「拉取并聚合」即可读取日志`
    } else {
      statusText.value = '该服务器暂无已发现的容器快照，请先在云舵主窗口打开该服务器触发资源发现，再点击「刷新容器」'
    }
  } catch (e) {
    statusText.value = (e as Error).message || '读取容器列表失败'
  }
}

async function pullContainerLogs() {
  if (!selectedServerId.value || !selectedContainer.value || busy.value) return
  busy.value = true
  statusText.value = `正在拉取 ${selectedContainer.value} 最近日志…`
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
    statusText.value = `已聚合 ${selectedContainer.value} 日志，当前共保留 ${result.value.retained} 条`
  } catch (e) {
    statusText.value = (e as Error).message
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
    statusText.value = `已导入本地日志「${file.name}」，当前共 ${result.value.retained} 条`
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
  statusText.value = `已导入本地日志，当前共 ${result.value.retained} 条`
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
  statusText.value = '已清空日志缓冲'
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
    statusText.value = '脱敏日志结果已复制到剪贴板'
  }
}

onMounted(async () => {
  await loadServers()
  await runQuery()
})
onUnmounted(() => clearInterval(followTimer))
</script>

<template>
  <div class="np-shell">
    <PluginWindowChrome
      plugin-id="cn.opsdeck.log-insight"
      window-id="main"
      title="日志聚合排障"
      subtitle="免登录直连宿主会话 · 堆栈合并 · Trace ID 追查 · 异常指纹聚类"
      icon="history"
    />

    <div class="np-subbar">
      <div class="np-subbar-left">
        <select v-model="selectedServerId" class="np-select-sm" @change="loadContainers()">
          <option value="">选择服务器…</option>
          <option v-for="s in servers" :key="s.id" :value="String(s.id)">{{ s.name }}</option>
        </select>
        <select v-model="selectedContainer" class="np-select-sm">
          <option value="">{{ containers.length ? '选择容器…' : '暂无可选容器' }}</option>
          <option v-for="c in containers" :key="c.name || c.id" :value="c.name || c.id">
            {{ c.name || c.id }}{{ c.state ? `（${c.state === 'running' ? '运行中' : c.state === 'exited' ? '已停止' : c.state}）` : '' }}
          </option>
        </select>
        <button class="desktop-secondary np-btn" :disabled="!selectedServerId" title="重新加载当前服务器容器列表" @click="loadContainers()">刷新容器</button>
        <button class="desktop-primary np-btn" :disabled="busy || !selectedContainer" @click="pullContainerLogs()">拉取并聚合</button>
        <button class="desktop-secondary np-btn" :disabled="!selectedContainer" @click="toggleAutoFollow()">
          {{ autoFollow ? '停止跟随' : '实时跟随' }}
        </button>
      </div>
      <div class="np-subbar-right">
        <label class="desktop-secondary np-btn" style="display:inline-flex;align-items:center;cursor:pointer">
          导入文件
          <input type="file" hidden accept=".log,.txt,.json" @change="pickLocalLogFile" />
        </label>
        <button class="desktop-secondary np-btn" @click="showPaste = !showPaste">粘贴日志</button>
        <button class="desktop-secondary np-btn" @click="exportLogs()">复制脱敏结果</button>
        <button class="desktop-danger np-btn" @click="clearLogs()">清空</button>
      </div>
    </div>

    <main class="np-body" style="display:flex;flex-direction:column;gap:12px">
      <p v-if="statusText" class="settings-feedback" style="margin:0">{{ statusText }}</p>

      <div class="np-filter-bar" style="margin:0">
        <input v-model="queryText" class="np-input-sm" style="flex:1;min-width:160px" placeholder="关键词检索…" @keyup.enter="runQuery()" />
        <input v-model="traceFilter" class="np-input-sm" style="width:200px" placeholder="Trace ID 追踪…" @keyup.enter="runQuery()" />
        <select v-model="levelFilter" class="np-select-sm" @change="runQuery()">
          <option value="">全部级别</option>
          <option value="FATAL">FATAL</option>
          <option value="ERROR">ERROR</option>
          <option value="WARN">WARN</option>
          <option value="INFO">INFO</option>
          <option value="DEBUG">DEBUG</option>
        </select>
        <button class="desktop-secondary np-btn" @click="runQuery()">筛选</button>
        <button class="desktop-secondary np-btn" @click="resetFilters()">重置</button>
      </div>

      <section v-if="showPaste" class="np-glass-card" style="padding:12px">
        <textarea v-model="localPaste" class="np-code-area" style="min-height:100px" placeholder="粘贴本地日志内容，将自动脱敏、合并异常堆栈并提取 Trace ID…"></textarea>
        <div class="settings-button-row" style="margin-top:8px">
          <button class="desktop-primary np-btn" @click="ingestLocal()">导入解析</button>
          <button class="desktop-secondary np-btn" @click="showPaste = false">取消</button>
        </div>
      </section>

      <div class="np-log-layout" :style="selectedRow ? 'grid-template-columns:240px minmax(0,1fr) 340px' : ''">
        <aside class="np-glass-card np-error-groups" style="padding:12px">
          <div class="np-card-top">
            <strong>异常指纹聚类</strong>
            <span class="np-pill" data-tone="danger">{{ result.errors || 0 }} 错误</span>
          </div>
          <button v-if="activeGroup" class="desktop-secondary np-chip-btn" style="margin-bottom:8px" @click="activeGroup = ''; runQuery()">显示全部异常</button>
          <div class="np-group-list">
            <button
              v-for="g in result.groups || []"
              :key="g.id"
              class="np-group-item"
              :class="{ active: activeGroup === g.id }"
              @click="activeGroup = g.id; runQuery()"
            >
              <span class="np-group-count">{{ g.count }}</span>
              <span class="np-group-title">{{ g.title }}</span>
            </button>
            <p v-if="!(result.groups || []).length" class="settings-origin">暂无异常聚合记录</p>
          </div>
        </aside>

        <section class="np-glass-card np-log-stream" style="padding:12px;display:flex;flex-direction:column">
          <div class="np-card-top" style="margin-bottom:8px">
            <span>共匹配 <b>{{ result.total }}</b> 条（已保留 {{ result.retained }} 条）· 点击任意日志查看详情</span>
          </div>
          <div class="np-log-rows" style="max-height:none">
            <div
              v-for="row in result.rows || []"
              :key="row.id"
              class="np-log-row"
              :data-level="row.level"
              style="cursor:pointer"
              @click="selectedRow = row"
            >
              <span class="np-log-svc">{{ row.service }}</span>
              <span class="np-log-lvl">{{ row.level }}</span>
              <span v-if="row.trace" class="np-log-trace">trace: {{ row.trace }}</span>
              <pre>{{ row.text }}</pre>
            </div>
            <p v-if="!(result.rows || []).length" class="settings-origin" style="padding:24px;text-align:center">
              在顶栏选择服务器与容器点击「拉取」，或点击「导入文件 / 粘贴日志」开始排障。
            </p>
          </div>
        </section>

        <aside v-if="selectedRow" class="np-glass-card" style="padding:12px;display:flex;flex-direction:column;gap:10px;overflow:auto">
          <div style="display:flex;align-items:center;justify-content:space-between">
            <strong style="font-size:13px">日志详情</strong>
            <button class="desktop-secondary np-chip-btn" @click="selectedRow = null">关闭</button>
          </div>
          <div style="font-size:12px;color:var(--glass-muted);display:flex;flex-direction:column;gap:4px">
            <span>服务：<b>{{ selectedRow.service }}</b></span>
            <span>级别：<b>{{ selectedRow.level }}</b></span>
            <span v-if="selectedRow.trace">Trace ID：<code>{{ selectedRow.trace }}</code></span>
          </div>
          <button v-if="selectedRow.trace" class="desktop-primary np-btn" @click="followTrace(selectedRow.trace)">
            按此 Trace ID 追查全链路
          </button>
          <pre class="np-pre-box" style="max-height:none;flex:1">{{ selectedRow.text }}</pre>
        </aside>
      </div>
    </main>
  </div>
</template>
