<script setup lang="ts">
// 作者：Lethe；创建日期：2026-12-11。
// 2026-12-23：统一为 WinShun 风格界面（本地文件/粘贴对比、模板管理、配置项表格 & 脱敏文本双栏视图、认可规则、脱敏报告导出）。
import { computed, onMounted, ref } from 'vue'
import Icon from '../../shared/Icon.vue'
import PluginWindowChrome from '../../shared/PluginWindowChrome.vue'
import '../../shared/winshun.css'
import { invoke } from './engine'

const leftLabel = ref('基准环境（测试）')
const rightLabel = ref('目标环境（生产）')
const leftText = ref('')
const rightText = ref('')
const projectName = ref('')
const searchKey = ref('')
const filterStatus = ref<'all' | 'diff' | 'pending' | 'accepted' | 'missing' | 'changed'>('pending')
const viewMode = ref<'table' | 'text'>('table')
const redact = ref(true)
const acceptedKeys = ref<string[]>([])
const projects = ref<any[]>([])
const diffResult = ref<any>(null)
const feedback = ref('')
const feedbackTone = ref<'ok' | 'error' | 'info'>('info')
const busy = ref(false)

function setFeedback(text: string, tone: 'ok' | 'error' | 'info' = 'info') {
  feedback.value = text
  feedbackTone.value = tone
}

const filteredRows = computed(() => {
  const rows: any[] = diffResult.value?.rows || []
  const q = searchKey.value.trim().toLowerCase()
  return rows.filter(r => {
    if (q && !String(r.key || '').toLowerCase().includes(q)) return false
    if (filterStatus.value === 'all') return true
    if (filterStatus.value === 'pending') return r.status !== 'same' && !r.accepted
    if (filterStatus.value === 'accepted') return Boolean(r.accepted)
    if (filterStatus.value === 'diff') return r.status !== 'same'
    if (filterStatus.value === 'missing') return r.status === 'missing-left' || r.status === 'missing-right'
    return r.status === 'changed' || r.status === 'type-changed'
  })
})

const leftSanitizedText = computed(() =>
  filteredRows.value.map(r => `${r.key} = ${r.leftValue || '(缺失)'}`).join('\n')
)
const rightSanitizedText = computed(() =>
  filteredRows.value.map(r => `${r.key} = ${r.rightValue || '(缺失)'}`).join('\n')
)

async function runCompare() {
  busy.value = true
  feedback.value = ''
  try {
    diffResult.value = await invoke('compare', {
      leftText: leftText.value,
      rightText: rightText.value,
      acceptedKeys: acceptedKeys.value,
      redact: redact.value
    })
  } catch (e) {
    setFeedback((e as Error).message, 'error')
  } finally {
    busy.value = false
  }
}

function loadDemo() {
  leftLabel.value = '测试环境（application-test.yml）'
  rightLabel.value = '生产环境（application-prod.yml）'
  leftText.value = `server:\n  port: 8080\nspring:\n  datasource:\n    url: jdbc:mysql://10.0.0.12:3306/orders\n    password: test_secret_123\n  redis:\n    host: 10.0.0.12\n    timeout: 3000\nfeature:\n  canary: true\n`
  rightText.value = `server:\n  port: 8080\nspring:\n  datasource:\n    url: jdbc:mysql://10.0.1.99:3306/orders\n    password: prod_secret_999\n  redis:\n    host: 10.0.1.99\n    timeout: 1500\n    cluster: true\n`
  acceptedKeys.value = []
  void runCompare()
}

function pickLocalFile(side: 'left' | 'right', event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  if (!file) return
  const reader = new FileReader()
  reader.onload = () => {
    const text = String(reader.result || '')
    if (side === 'left') {
      leftLabel.value = file.name
      leftText.value = text
    } else {
      rightLabel.value = file.name
      rightText.value = text
    }
    if (leftText.value.trim() && rightText.value.trim()) void runCompare()
  }
  reader.readAsText(file)
  input.value = ''
}

function toggleRedact() {
  redact.value = !redact.value
  if (diffResult.value) void runCompare()
}

function toggleAccept(key: string) {
  if (acceptedKeys.value.includes(key)) acceptedKeys.value = acceptedKeys.value.filter(k => k !== key)
  else acceptedKeys.value = [...acceptedKeys.value, key]
  void runCompare()
}

function clearAccepted() {
  acceptedKeys.value = []
  if (diffResult.value) void runCompare()
}

async function saveProject() {
  if (!projectName.value.trim()) {
    setFeedback('请先输入项目模板名称', 'error')
    return
  }
  try {
    const res = await invoke('save-project', {
      name: projectName.value.trim(),
      leftLabel: leftLabel.value,
      rightLabel: rightLabel.value,
      leftText: leftText.value,
      rightText: rightText.value,
      acceptedKeys: acceptedKeys.value
    })
    projects.value = res.projects || []
    setFeedback(`已保存模板「${projectName.value.trim()}」`, 'ok')
  } catch (error) {
    setFeedback((error as Error).message, 'error')
  }
}

async function deleteProject(name: string) {
  try {
    const res = await invoke('delete-project', { name })
    projects.value = res.projects || []
    if (projectName.value === name) projectName.value = ''
    setFeedback(`已删除模板「${name}」`, 'ok')
  } catch (error) {
    setFeedback((error as Error).message, 'error')
  }
}

function loadProject(p: any) {
  projectName.value = p.name
  leftLabel.value = p.leftLabel || '基准环境'
  rightLabel.value = p.rightLabel || '目标环境'
  leftText.value = p.leftText || ''
  rightText.value = p.rightText || ''
  acceptedKeys.value = p.acceptedKeys || []
  void runCompare()
}

async function exportReport() {
  try {
    const res = await invoke('export', {
      leftText: leftText.value,
      rightText: rightText.value,
      leftLabel: leftLabel.value,
      rightLabel: rightLabel.value,
      acceptedKeys: acceptedKeys.value
    })
    if (res?.markdown) {
      await navigator.clipboard.writeText(res.markdown)
      setFeedback('脱敏 Markdown 对比报告已复制到剪贴板', 'ok')
    }
  } catch (error) {
    setFeedback((error as Error).message, 'error')
  }
}

function statusText(s: string) {
  return ({ 'missing-right': '右侧缺失', 'missing-left': '左侧缺失', 'type-changed': '类型变化', changed: '值变化', same: '一致' } as Record<string, string>)[s] || s
}

function statusTone(s: string) {
  if (s === 'same') return 'ok'
  if (s.startsWith('missing')) return 'danger'
  return 'warn'
}

onMounted(async () => {
  try {
    const res = await invoke('ready')
    projects.value = res.projects || []
  } catch { /* 忽略 */ }
})
</script>

<template>
  <div class="ws-shell">
    <PluginWindowChrome
      plugin-id="cn.opsdeck.config-diff"
      window-id="main"
      title="环境配置对比"
      subtitle="YAML / Properties / JSON / ENV 配置对比 · 自动脱敏"
      icon="file"
    />

    <div class="ws-toolbar">
      <div class="ws-toolbar-left">
        <span class="ws-toolbar-label">项目模板</span>
        <input v-model="projectName" class="ws-input" style="width:190px" placeholder="输入模板名称…" />
        <button type="button" class="ws-btn" @click="saveProject()">
          <Icon name="plus" :size="13" />
          <span>保存模板</span>
        </button>
      </div>
      <div class="ws-toolbar-right">
        <button type="button" class="ws-btn" @click="loadDemo()">载入示例</button>
        <button type="button" class="ws-btn" :disabled="!diffResult" @click="exportReport()">
          <Icon name="download" :size="13" />
          <span>复制脱敏报告</span>
        </button>
        <button type="button" class="ws-btn primary" :disabled="busy" @click="runCompare()">
          <Icon name="check" :size="13" />
          <span>{{ busy ? '对比中…' : '开始对比' }}</span>
        </button>
      </div>
    </div>

    <main class="ws-body">
      <div v-if="feedback" class="ws-notice" :class="feedbackTone" role="status">{{ feedback }}</div>

      <section v-if="projects.length || acceptedKeys.length" class="ws-strip">
        <template v-if="projects.length">
          <span class="ws-toolbar-label">已存模板</span>
          <span v-for="p in projects" :key="p.name" class="ws-chip-group">
            <button type="button" @click="loadProject(p)">{{ p.name }}</button>
            <button type="button" class="ws-chip-del" title="删除模板" @click="deleteProject(p.name)">×</button>
          </span>
        </template>
        <div v-if="acceptedKeys.length" class="diff-accepted-bar">
          <span class="ws-tag accent">已认可 {{ acceptedKeys.length }} 条</span>
          <button type="button" class="ws-btn xs" @click="clearAccepted()">清空认可</button>
        </div>
      </section>

      <div class="ws-grid-2 diff-inputs">
        <section class="ws-card pad-sm diff-pane">
          <div class="diff-pane-head">
            <span class="ws-tag">基准</span>
            <input v-model="leftLabel" class="ws-input diff-label-input" aria-label="左侧基准环境名称" />
            <label class="ws-btn sm diff-file-btn">
              <Icon name="upload" :size="12" />
              <span>导入文件</span>
              <input type="file" hidden accept=".yml,.yaml,.properties,.json,.env,.conf,.txt" @change="e => pickLocalFile('left', e)" />
            </label>
          </div>
          <textarea
            v-model="leftText"
            class="ws-textarea diff-area"
            spellcheck="false"
            placeholder="粘贴左侧基准配置，或点击右上角导入本地文件（支持 YAML / JSON / Properties / ENV）…"
          ></textarea>
        </section>

        <section class="ws-card pad-sm diff-pane">
          <div class="diff-pane-head">
            <span class="ws-tag accent">目标</span>
            <input v-model="rightLabel" class="ws-input diff-label-input" aria-label="右侧目标环境名称" />
            <label class="ws-btn sm diff-file-btn">
              <Icon name="upload" :size="12" />
              <span>导入文件</span>
              <input type="file" hidden accept=".yml,.yaml,.properties,.json,.env,.conf,.txt" @change="e => pickLocalFile('right', e)" />
            </label>
          </div>
          <textarea
            v-model="rightText"
            class="ws-textarea diff-area"
            spellcheck="false"
            placeholder="粘贴右侧目标配置，或点击右上角导入本地文件…"
          ></textarea>
        </section>
      </div>

      <section v-if="diffResult" class="ws-card pad diff-result-card">
        <div class="diff-result-head">
          <div class="diff-stats">
            <span class="ws-tag">共 <b>{{ diffResult.summary.total }}</b> 项</span>
            <span class="ws-tag danger">缺失 <b>{{ diffResult.summary.missingLeft + diffResult.summary.missingRight }}</b></span>
            <span class="ws-tag warn">变更 <b>{{ diffResult.summary.changed + diffResult.summary.typeChanged }}</b></span>
            <span class="ws-tag ok">一致 <b>{{ diffResult.summary.same }}</b></span>
          </div>
          <div class="diff-controls">
            <input v-model.trim="searchKey" class="ws-input" style="width:170px" placeholder="搜索配置路径…" />
            <div class="ws-seg sm" role="tablist" aria-label="结果视图">
              <button type="button" role="tab" :class="{ active: viewMode === 'table' }" :aria-selected="viewMode === 'table'" @click="viewMode = 'table'">配置项</button>
              <button type="button" role="tab" :class="{ active: viewMode === 'text' }" :aria-selected="viewMode === 'text'" @click="viewMode = 'text'">脱敏文本</button>
            </div>
            <button type="button" role="switch" class="ws-switch" :class="{ checked: redact }" :aria-checked="redact" @click="toggleRedact()">
              <span class="ws-switch-track"><span class="ws-switch-knob"></span></span>
              <span>自动脱敏</span>
            </button>
            <select v-model="filterStatus" class="ws-select" style="width:128px" aria-label="差异筛选">
              <option value="pending">待处理差异</option>
              <option value="diff">所有差异</option>
              <option value="accepted">已认可</option>
              <option value="missing">仅看缺失</option>
              <option value="changed">仅看变更</option>
              <option value="all">全部配置项</option>
            </select>
          </div>
        </div>

        <div v-if="viewMode === 'table'" class="ws-table-wrap diff-table-wrap">
          <table class="ws-table">
            <thead>
              <tr>
                <th>配置路径</th>
                <th style="width:94px">状态</th>
                <th>{{ leftLabel }}</th>
                <th>{{ rightLabel }}</th>
                <th style="width:96px;text-align:right">处理</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="row in filteredRows" :key="row.key" :class="{ dimmed: row.accepted }">
                <td class="ws-mono">{{ row.key }}</td>
                <td><span class="ws-tag" :class="statusTone(row.status)">{{ statusText(row.status) }}</span></td>
                <td class="ws-mono">{{ row.leftValue || '—' }}</td>
                <td class="ws-mono">{{ row.rightValue || '—' }}</td>
                <td style="text-align:right">
                  <button v-if="row.status !== 'same'" type="button" class="ws-btn xs" @click="toggleAccept(row.key)">
                    {{ row.accepted ? '取消认可' : '认可差异' }}
                  </button>
                </td>
              </tr>
              <tr v-if="!filteredRows.length">
                <td colspan="5" style="text-align:center;color:var(--ws-muted);padding:26px 12px">当前筛选条件下暂无匹配配置项</td>
              </tr>
            </tbody>
          </table>
        </div>

        <div v-else class="ws-grid-2">
          <div class="diff-pre-col">
            <span class="ws-muted">{{ leftLabel }}（脱敏视图）</span>
            <pre class="ws-pre diff-pre">{{ leftSanitizedText || '暂无匹配项' }}</pre>
          </div>
          <div class="diff-pre-col">
            <span class="ws-muted">{{ rightLabel }}（脱敏视图）</span>
            <pre class="ws-pre diff-pre">{{ rightSanitizedText || '暂无匹配项' }}</pre>
          </div>
        </div>
      </section>

      <section v-else class="ws-card ws-empty diff-empty">
        <span class="ws-empty-icon"><Icon name="file" :size="20" /></span>
        <strong>准备就绪，开始环境配置差异核查</strong>
        <small>在上方导入或粘贴测试与生产环境配置，支持敏感密码自动脱敏、模板复用与 Markdown 报告导出；也可直接点击右上角「载入示例」体验。</small>
      </section>
    </main>
  </div>
</template>

<style scoped>
.diff-accepted-bar {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  margin-left: auto;
}

.diff-pane {
  display: flex;
  flex-direction: column;
  gap: 9px;
}

.diff-pane-head {
  display: flex;
  align-items: center;
  gap: 8px;
}

.diff-label-input {
  flex: 1;
  min-width: 0;
  font-weight: 500;
}

.diff-file-btn {
  cursor: pointer;
}

.diff-area {
  min-height: 236px;
  flex: 1;
  font-size: 12px;
}

.diff-result-card {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.diff-result-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px 14px;
  flex-wrap: wrap;
}

.diff-stats {
  display: flex;
  align-items: center;
  gap: 7px;
  flex-wrap: wrap;
}

.diff-stats b {
  font-variant-numeric: tabular-nums;
}

.diff-controls {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.diff-table-wrap {
  max-height: 360px;
}

.diff-pre-col {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.diff-pre {
  max-height: 320px;
}

.diff-empty {
  flex: 1;
  min-height: 150px;
}
</style>
