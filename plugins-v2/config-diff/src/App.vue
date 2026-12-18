<script setup lang="ts">
// 作者：Lethe；创建日期：2026-12-11。
// 原生液态玻璃界面：环境配置对比（本地文件/粘贴对比、模板管理、配置项表格 & 脱敏文本双栏视图、认可规则、脱敏报告导出）
import { computed, onMounted, ref } from 'vue'
import PluginWindowChrome from '../../shared/PluginWindowChrome.vue'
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
const busy = ref(false)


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
    feedback.value = (e as Error).message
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
  if (!projectName.value.trim()) { feedback.value = '请先输入项目模板名称'; return }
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
  feedback.value = `已保存模板「${projectName.value.trim()}」`
  } catch (error) { feedback.value = (error as Error).message }
}

async function deleteProject(name: string) {
  try {
  const res = await invoke('delete-project', { name })
  projects.value = res.projects || []
  if (projectName.value === name) projectName.value = ''
  feedback.value = `已删除模板「${name}」`
  } catch (error) { feedback.value = (error as Error).message }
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
    feedback.value = '脱敏 Markdown 对比报告已复制到剪贴板'
  }
  } catch (error) { feedback.value = (error as Error).message }
}

function statusText(s: string) {
  return ({ 'missing-right': '右侧缺失', 'missing-left': '左侧缺失', 'type-changed': '类型变化', changed: '值变化', same: '一致' } as Record<string, string>)[s] || s
}

onMounted(async () => {
  try {
    const res = await invoke('ready')
    projects.value = res.projects || []
  } catch { /* 忽略 */ }
})
</script>

<template>
  <div class="np-shell">
    <PluginWindowChrome
      plugin-id="cn.opsdeck.config-diff"
      window-id="main"
      title="环境配置对比"
      subtitle="YAML / Properties / JSON / ENV 配置对比 · 自动脱敏"
      icon="file"
    />

    <div class="np-subbar">
      <div class="np-subbar-left">
        <span class="np-chip-title">项目模板</span>
        <input v-model="projectName" class="np-input-sm" style="width:180px" placeholder="输入模板名称…" />
        <button class="desktop-secondary np-btn" @click="saveProject()">保存模板</button>
      </div>
      <div class="np-subbar-right">
        <button class="desktop-secondary np-btn" @click="loadDemo()">载入示例</button>
        <button class="desktop-secondary np-btn" :disabled="!diffResult" @click="exportReport()">复制脱敏报告</button>
        <button class="desktop-primary np-btn" :disabled="busy" @click="runCompare()">开始对比</button>
      </div>
    </div>

    <main class="np-body">
      <div v-if="projects.length || acceptedKeys.length" class="np-chip-bar" style="margin-bottom:12px">
        <template v-if="projects.length">
          <span class="np-chip-title">已存模板：</span>
          <template v-for="p in projects" :key="p.name">
            <button class="desktop-secondary np-chip-btn" @click="loadProject(p)">{{ p.name }}</button>
            <button class="desktop-danger np-chip-btn" style="padding:0 6px !important" title="删除模板" @click="deleteProject(p.name)">×</button>
          </template>
        </template>
        <span v-if="acceptedKeys.length" style="margin-left:auto;font-size:12px;color:var(--glass-muted)">
          已认可 {{ acceptedKeys.length }} 条
          <button class="desktop-secondary np-chip-btn" style="margin-left:4px" @click="clearAccepted()">清空认可</button>
        </span>
      </div>

      <p v-if="feedback" class="settings-feedback" style="margin-bottom:10px">{{ feedback }}</p>

      <div class="np-split">
        <section class="np-glass-card" style="padding:12px">
          <div style="display:flex;align-items:center;gap:8px;margin-bottom:8px">
            <input v-model="leftLabel" class="np-pane-title" style="flex:1;margin:0" />
            <label class="desktop-secondary np-chip-btn" style="display:inline-flex;align-items:center;cursor:pointer">
              导入文件
              <input type="file" hidden accept=".yml,.yaml,.properties,.json,.env,.conf,.txt" @change="e => pickLocalFile('left', e)" />
            </label>
          </div>
          <textarea v-model="leftText" class="np-code-area" placeholder="粘贴左侧基准配置或点击右上角导入本地文件（支持 YAML / JSON / Properties / ENV）…"></textarea>
        </section>
        <section class="np-glass-card" style="padding:12px">
          <div style="display:flex;align-items:center;gap:8px;margin-bottom:8px">
            <input v-model="rightLabel" class="np-pane-title" style="flex:1;margin:0" />
            <label class="desktop-secondary np-chip-btn" style="display:inline-flex;align-items:center;cursor:pointer">
              导入文件
              <input type="file" hidden accept=".yml,.yaml,.properties,.json,.env,.conf,.txt" @change="e => pickLocalFile('right', e)" />
            </label>
          </div>
          <textarea v-model="rightText" class="np-code-area" placeholder="粘贴右侧目标配置或点击右上角导入本地文件…"></textarea>
        </section>
      </div>

      <section v-if="diffResult" class="np-glass-card" style="margin-top:14px;padding:14px">
        <div class="np-diff-bar">
          <div class="np-diff-stats">
            <span>共 <b>{{ diffResult.summary.total }}</b> 项</span>
            <span class="tone-err">缺失 <b>{{ diffResult.summary.missingLeft + diffResult.summary.missingRight }}</b></span>
            <span class="tone-warn">变更 <b>{{ diffResult.summary.changed + diffResult.summary.typeChanged }}</b></span>
            <span class="tone-ok">一致 <b>{{ diffResult.summary.same }}</b></span>
          </div>
          <div class="np-toolbar" style="gap:8px">
            <input v-model.trim="searchKey" class="np-input-sm" placeholder="搜索配置路径…" />
            <div class="plugin-seg-tabs">
              <button :aria-selected="viewMode === 'table'" @click="viewMode = 'table'">配置项</button>
              <button :aria-selected="viewMode === 'text'" @click="viewMode = 'text'">脱敏文本</button>
            </div>
            <label class="np-check-inline"><input v-model="redact" type="checkbox" @change="runCompare()" /> 自动脱敏</label>
            <select v-model="filterStatus" class="np-select-sm">
              <option value="pending">待处理差异</option>
              <option value="diff">所有差异</option>
              <option value="accepted">已认可</option>
              <option value="missing">仅看缺失</option>
              <option value="changed">仅看变更</option>
              <option value="all">全部配置项</option>
            </select>
          </div>
        </div>

        <div v-if="viewMode === 'table'" class="np-table-wrap">
          <table class="np-table">
            <thead>
              <tr><th>配置路径</th><th>状态</th><th>{{ leftLabel }}</th><th>{{ rightLabel }}</th><th>处理</th></tr>
            </thead>
            <tbody>
              <tr v-for="row in filteredRows" :key="row.key" :class="{ accepted: row.accepted }">
                <td class="mono">{{ row.key }}</td>
                <td><span class="np-pill" :data-tone="row.status === 'same' ? 'normal' : row.status.startsWith('missing') ? 'danger' : 'warning'">{{ statusText(row.status) }}</span></td>
                <td class="mono">{{ row.leftValue || '—' }}</td>
                <td class="mono">{{ row.rightValue || '—' }}</td>
                <td>
                  <button v-if="row.status !== 'same'" class="desktop-secondary np-chip-btn" @click="toggleAccept(row.key)">
                    {{ row.accepted ? '取消认可' : '认可差异' }}
                  </button>
                </td>
              </tr>
            </tbody>
          </table>
        </div>

        <div v-else class="np-grid-2">
          <div>
            <strong style="font-size:12px;color:var(--glass-muted);display:block;margin-bottom:6px">{{ leftLabel }}（脱敏视图）</strong>
            <pre class="np-pre-box">{{ leftSanitizedText || '暂无匹配项' }}</pre>
          </div>
          <div>
            <strong style="font-size:12px;color:var(--glass-muted);display:block;margin-bottom:6px">{{ rightLabel }}（脱敏视图）</strong>
            <pre class="np-pre-box">{{ rightSanitizedText || '暂无匹配项' }}</pre>
          </div>
        </div>
      </section>
    </main>
  </div>
</template>
