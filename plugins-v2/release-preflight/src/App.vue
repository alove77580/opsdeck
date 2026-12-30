<script setup lang="ts">
// 作者：Lethe；创建日期：2026-12-30。
// 发布前体检器界面：复用共享 WinShun 样式与宿主浅深色/节日令牌，支持多格式自动识别、规则忽略、模板管理与脱敏审查单导出。
import { computed, onMounted, ref } from 'vue'
import Icon from '../../shared/Icon.vue'
import PluginWindowChrome from '../../shared/PluginWindowChrome.vue'
import '../../shared/winshun.css'
import {
  DEMO_SAMPLES,
  buildMarkdownReport,
  loadTemplates,
  runPreflight,
  saveTemplates,
  type DetectedKind,
  type PreflightFinding,
  type PreflightKind,
  type PreflightResult,
  type PreflightTemplate,
  type Severity,
} from './engine'

const kind = ref<PreflightKind>('auto')
const filename = ref('')
const content = ref('')
const templateName = ref('')
const templates = ref<PreflightTemplate[]>([])
const ignoredIds = ref<string[]>([])
const filterLevel = ref<'active' | 'all' | Severity | 'ignored'>('active')
const searchText = ref('')
const expandedId = ref('')
const result = ref<PreflightResult | null>(null)
const feedback = ref('')
const feedbackTone = ref<'ok' | 'error' | 'info'>('info')

function setFeedback(msg: string, tone: 'ok' | 'error' | 'info' = 'info') {
  feedback.value = msg
  feedbackTone.value = tone
}

const filteredFindings = computed(() => {
  const list = result.value?.findings || []
  const q = searchText.value.trim().toLowerCase()
  return list.filter(item => {
    if (q) {
      const hay = `${item.ruleId} ${item.title} ${item.detail} ${item.evidence}`.toLowerCase()
      if (!hay.includes(q)) return false
    }
    if (filterLevel.value === 'all') return true
    if (filterLevel.value === 'active') return !item.ignored
    if (filterLevel.value === 'ignored') return item.ignored
    return !item.ignored && item.severity === filterLevel.value
  })
})

const scoreTone = computed(() => {
  if (!result.value) return ''
  if (result.value.summary.verdict === 'block') return 'danger'
  if (result.value.summary.verdict === 'caution') return 'warn'
  return 'ok'
})

function runScan() {
  feedback.value = ''
  if (!content.value.trim()) {
    result.value = null
    setFeedback('请先粘贴发布内容或导入本地文件', 'info')
    return
  }
  try {
    const res = runPreflight({
      content: content.value,
      kind: kind.value,
      filename: filename.value,
      ignoredIds: ignoredIds.value,
    })
    result.value = res
    if (res.findings.length && !expandedId.value) {
      expandedId.value = res.findings[0].id
    }
  } catch (err) {
    setFeedback((err as Error).message, 'error')
  }
}

function loadDemo(target: DetectedKind) {
  kind.value = target
  filename.value = target === 'sql' ? 'release.sql' : target === 'compose' ? 'docker-compose.yml' : target === 'dockerfile' ? 'Dockerfile' : '.env.production'
  content.value = DEMO_SAMPLES[target].content
  ignoredIds.value = []
  expandedId.value = ''
  filterLevel.value = 'active'
  runScan()
}

function pickLocalFile(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  if (!file) return
  if (file.size > 2 * 1024 * 1024) {
    setFeedback('单文件不能超过 2 MB', 'error')
    input.value = ''
    return
  }
  const reader = new FileReader()
  reader.onload = () => {
    filename.value = file.name
    kind.value = 'auto'
    content.value = String(reader.result || '')
    ignoredIds.value = []
    expandedId.value = ''
    runScan()
    setFeedback(`已导入「${file.name}」并完成体检`, 'ok')
  }
  reader.readAsText(file)
  input.value = ''
}

function clearAll() {
  content.value = ''
  filename.value = ''
  result.value = null
  ignoredIds.value = []
  expandedId.value = ''
  feedback.value = ''
}

function toggleIgnore(finding: PreflightFinding) {
  if (ignoredIds.value.includes(finding.id)) {
    ignoredIds.value = ignoredIds.value.filter(id => id !== finding.id)
  } else {
    ignoredIds.value = [...ignoredIds.value, finding.id]
  }
  runScan()
}

function toggleIgnoreRule(ruleId: string) {
  const token = `rule:${ruleId}`
  if (ignoredIds.value.includes(token)) {
    ignoredIds.value = ignoredIds.value.filter(id => id !== token)
    setFeedback(`已恢复规则 ${ruleId} 告警`, 'info')
  } else {
    ignoredIds.value = [...ignoredIds.value, token]
    setFeedback(`已在本次体检中忽略规则 ${ruleId}`, 'info')
  }
  runScan()
}

function clearIgnored() {
  ignoredIds.value = []
  if (result.value) runScan()
}

async function copyText(text: string, okMsg: string) {
  try {
    await navigator.clipboard.writeText(text)
    setFeedback(okMsg, 'ok')
  } catch {
    const area = document.createElement('textarea')
    area.value = text
    area.style.position = 'fixed'
    area.style.opacity = '0'
    document.body.appendChild(area)
    area.select()
    const ok = document.execCommand('copy')
    document.body.removeChild(area)
    setFeedback(ok ? okMsg : '复制失败，请手动选择导出内容', ok ? 'ok' : 'error')
  }
}

async function exportCopy() {
  if (!result.value) return
  const report = buildMarkdownReport(result.value, filename.value || templateName.value || '发布变更')
  await copyText(report, '脱敏 Markdown 审查单已复制到剪贴板')
}

function exportDownload() {
  if (!result.value) return
  const report = buildMarkdownReport(result.value, filename.value || templateName.value || '发布变更')
  const blob = new Blob([report], { type: 'text/markdown;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = `preflight-report-${new Date().toISOString().slice(0, 10)}.md`
  a.click()
  URL.revokeObjectURL(url)
  setFeedback('已导出脱敏 Markdown 审查单', 'ok')
}

async function handleSaveTemplate() {
  const name = templateName.value.trim()
  if (!name) {
    setFeedback('请先输入模板名称', 'error')
    return
  }
  if (!content.value.trim()) {
    setFeedback('当前内容为空，无法保存模板', 'error')
    return
  }
  const entry: PreflightTemplate = {
    name: name.slice(0, 60),
    kind: kind.value,
    content: content.value,
    ignoredIds: [...ignoredIds.value],
    updatedAt: new Date().toLocaleString('zh-CN', { hour12: false }),
  }
  const next = [entry, ...templates.value.filter(t => t.name !== entry.name)]
  templates.value = next
  await saveTemplates(next)
  setFeedback(`已保存模板「${entry.name}」`, 'ok')
}

function loadTemplate(tpl: PreflightTemplate) {
  templateName.value = tpl.name
  kind.value = tpl.kind
  content.value = tpl.content
  ignoredIds.value = [...(tpl.ignoredIds || [])]
  expandedId.value = ''
  runScan()
  setFeedback(`已载入模板「${tpl.name}」`, 'info')
}

async function deleteTemplate(name: string) {
  const next = templates.value.filter(t => t.name !== name)
  templates.value = next
  await saveTemplates(next)
  if (templateName.value === name) templateName.value = ''
  setFeedback(`已删除模板「${name}」`, 'ok')
}

function sevText(s: Severity) {
  return s === 'critical' ? '高危' : s === 'warn' ? '警告' : '提示'
}

function sevTone(s: Severity) {
  return s === 'critical' ? 'danger' : s === 'warn' ? 'warn' : 'accent'
}

onMounted(async () => {
  templates.value = await loadTemplates()
})
</script>

<template>
  <div class="ws-shell">
    <PluginWindowChrome
      plugin-id="cn.opsdeck.release-preflight"
      window-id="main"
      title="发布前体检器"
      subtitle="SQL · Docker Compose · Dockerfile · ENV 离线安全核查"
      icon="shield"
    />

    <div class="ws-toolbar">
      <div class="ws-toolbar-left">
        <span class="ws-toolbar-label">模板</span>
        <input v-model="templateName" class="ws-input" style="width:170px" placeholder="保存为模板名…" />
        <button type="button" class="ws-btn" @click="handleSaveTemplate()">
          <Icon name="plus" :size="13" />
          <span>保存</span>
        </button>
        <span class="ws-toolbar-label" style="margin-left:4px">示例</span>
        <button
          v-for="(meta, key) in DEMO_SAMPLES"
          :key="key"
          type="button"
          class="ws-btn sm"
          @click="loadDemo(key as DetectedKind)"
        >
          {{ meta.label }}
        </button>
      </div>
      <div class="ws-toolbar-right">
        <label class="ws-btn" style="cursor:pointer">
          <Icon name="upload" :size="13" />
          <span>导入文件</span>
          <input type="file" hidden accept=".sql,.yml,.yaml,.env,.properties,.ini,.conf,.txt,.dockerfile,Dockerfile" @change="pickLocalFile" />
        </label>
        <button type="button" class="ws-btn" :disabled="!result" @click="exportCopy()">
          <Icon name="file" :size="13" />
          <span>复制报告</span>
        </button>
        <button type="button" class="ws-btn" :disabled="!result" @click="exportDownload()">
          <Icon name="download" :size="13" />
          <span>导出 MD</span>
        </button>
        <button type="button" class="ws-btn primary" @click="runScan()">
          <Icon name="shield" :size="13" />
          <span>开始体检</span>
        </button>
      </div>
    </div>

    <main class="ws-body">
      <div v-if="feedback" class="ws-notice" :class="feedbackTone" role="status">{{ feedback }}</div>

      <section v-if="templates.length || ignoredIds.length" class="ws-strip">
        <template v-if="templates.length">
          <span class="ws-toolbar-label">已存模板</span>
          <span v-for="tpl in templates" :key="tpl.name" class="ws-chip-group">
            <button type="button" @click="loadTemplate(tpl)">{{ tpl.name }}</button>
            <button type="button" class="ws-chip-del" title="删除模板" @click="deleteTemplate(tpl.name)">×</button>
          </span>
        </template>
        <div v-if="ignoredIds.length" class="pf-ignored-bar">
          <span class="ws-tag accent">已忽略 {{ ignoredIds.length }} 条规则/项</span>
          <button type="button" class="ws-btn xs" @click="clearIgnored()">全部恢复</button>
        </div>
      </section>

      <div class="pf-layout">
        <section class="ws-card pad-sm pf-editor">
          <div class="pf-pane-head">
            <select v-model="kind" class="ws-select" style="width:154px" aria-label="识别类型">
              <option value="auto">自动识别类型</option>
              <option value="sql">SQL 变更脚本</option>
              <option value="compose">Docker Compose</option>
              <option value="dockerfile">Dockerfile</option>
              <option value="env">ENV / 配置清单</option>
            </select>
            <input v-model="filename" class="ws-input pf-filename" placeholder="文件名（可选，如 release.sql）" aria-label="文件名" />
            <button type="button" class="ws-btn sm" @click="clearAll()">清空</button>
          </div>
          <textarea
            v-model="content"
            class="ws-textarea pf-textarea"
            spellcheck="false"
            placeholder="在此粘贴 SQL、docker-compose.yml、Dockerfile 或 .env / .properties 内容，全部检测仅在本机离线完成，导出报告自动脱敏…"
          ></textarea>
          <div class="pf-editor-foot">
            <span class="ws-muted">离线检测 · 零上传 · 模板仅存本机，请勿保存生产明文凭据</span>
            <span v-if="result" class="ws-tag">{{ result.kindLabel }} · {{ result.lineCount }} 行</span>
          </div>
        </section>

        <section class="ws-card pad pf-report">
          <template v-if="result">
            <div class="pf-score-card" :class="scoreTone">
              <div class="pf-score-ring">
                <strong>{{ result.summary.score }}</strong>
                <small>/100</small>
              </div>
              <div class="pf-score-meta">
                <div class="pf-verdict-line">
                  <span class="ws-tag" :class="scoreTone">{{ result.summary.verdictLabel }}</span>
                  <strong>{{ result.kindLabel }}</strong>
                </div>
                <div class="pf-stat-row">
                  <span class="ws-tag danger">高危 <b>{{ result.summary.critical }}</b></span>
                  <span class="ws-tag warn">警告 <b>{{ result.summary.warn }}</b></span>
                  <span class="ws-tag accent">提示 <b>{{ result.summary.info }}</b></span>
                  <span v-if="result.summary.ignored" class="ws-tag">已忽略 <b>{{ result.summary.ignored }}</b></span>
                </div>
              </div>
            </div>

            <div class="pf-filter-bar">
              <div class="ws-seg sm" role="tablist" aria-label="风险筛选">
                <button type="button" role="tab" :class="{ active: filterLevel === 'active' }" @click="filterLevel = 'active'">待处理</button>
                <button type="button" role="tab" :class="{ active: filterLevel === 'critical' }" @click="filterLevel = 'critical'">高危</button>
                <button type="button" role="tab" :class="{ active: filterLevel === 'warn' }" @click="filterLevel = 'warn'">警告</button>
                <button type="button" role="tab" :class="{ active: filterLevel === 'info' }" @click="filterLevel = 'info'">提示</button>
                <button type="button" role="tab" :class="{ active: filterLevel === 'ignored' }" @click="filterLevel = 'ignored'">已忽略</button>
                <button type="button" role="tab" :class="{ active: filterLevel === 'all' }" @click="filterLevel = 'all'">全部</button>
              </div>
              <input v-model.trim="searchText" class="ws-input pf-search" placeholder="筛选规则 / 关键词…" />
            </div>

            <div class="pf-findings">
              <article
                v-for="item in filteredFindings"
                :key="item.id"
                class="pf-finding"
                :class="[sevTone(item.severity), { ignored: item.ignored }]"
              >
                <button type="button" class="pf-finding-head" @click="expandedId = expandedId === item.id ? '' : item.id">
                  <span class="ws-tag" :class="sevTone(item.severity)">{{ sevText(item.severity) }}</span>
                  <span class="ws-tag ws-mono">{{ item.ruleId }}</span>
                  <span class="pf-finding-title">{{ item.title }}</span>
                  <span class="ws-muted ws-mono">L{{ item.line }}</span>
                  <Icon :name="expandedId === item.id ? 'chevron-down' : 'chevron-right'" :size="14" />
                </button>
                <div v-if="expandedId === item.id" class="pf-finding-body">
                  <p class="pf-detail">{{ item.detail }}</p>
                  <pre class="ws-pre pf-evidence">{{ item.evidence }}</pre>
                  <p class="pf-advice"><strong>修复建议：</strong>{{ item.advice }}</p>
                  <div class="pf-finding-actions">
                    <button type="button" class="ws-btn xs" @click="toggleIgnore(item)">
                      {{ item.ignored ? '恢复此项' : '认可忽略此项' }}
                    </button>
                    <button type="button" class="ws-btn xs" @click="toggleIgnoreRule(item.ruleId)">
                      {{ ignoredIds.includes(`rule:${item.ruleId}`) ? `恢复规则 ${item.ruleId}` : `忽略全部 ${item.ruleId}` }}
                    </button>
                  </div>
                </div>
              </article>

              <div v-if="!filteredFindings.length" class="ws-empty pf-empty-inner">
                <span class="ws-empty-icon"><Icon name="check" :size="18" /></span>
                <strong>{{ result.findings.length ? '当前筛选下无待处理项' : '未发现风险项，可按流程放行' }}</strong>
                <small>{{ result.findings.length ? '可切换「全部」或「已忽略」查看其余记录。' : '建议上线前仍结合目标环境备份与健康检查核对。' }}</small>
              </div>
            </div>
          </template>

          <div v-else class="ws-empty pf-empty">
            <span class="ws-empty-icon"><Icon name="shield" :size="22" /></span>
            <strong>把关每一次上线，先做一次离线体检</strong>
            <small>支持自动识别 SQL 变更、docker-compose.yml、Dockerfile 及 .env 配置。点击上方任意「示例」即可立刻体验完整规则与脱敏报告。</small>
          </div>
        </section>
      </div>
    </main>
  </div>
</template>

<style scoped>
.pf-ignored-bar {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  margin-left: auto;
}

.pf-layout {
  display: grid;
  grid-template-columns: minmax(340px, 0.95fr) minmax(420px, 1.15fr);
  gap: 12px;
  flex: 1;
  min-height: 0;
}

.pf-editor,
.pf-report {
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-height: 460px;
}

.pf-pane-head {
  display: flex;
  align-items: center;
  gap: 8px;
}

.pf-filename {
  flex: 1;
  min-width: 0;
}

.pf-textarea {
  flex: 1;
  min-height: 360px;
  font-size: 12px;
}

.pf-editor-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}

.pf-score-card {
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 12px 14px;
  border-radius: 10px;
  border: 1px solid var(--ws-border);
  background: var(--ws-card-sub);
}

.pf-score-card.danger {
  border-color: var(--ws-danger-border);
  background: var(--ws-danger-soft);
}

.pf-score-card.warn {
  border-color: var(--ws-warn-border);
  background: var(--ws-warn-soft);
}

.pf-score-card.ok {
  border-color: var(--ws-ok-border);
  background: var(--ws-ok-soft);
}

.pf-score-ring {
  display: flex;
  align-items: baseline;
  gap: 2px;
  padding: 6px 12px;
  border-radius: 10px;
  background: var(--ws-card);
  border: 1px solid var(--ws-border);
  flex-shrink: 0;
}

.pf-score-ring strong {
  font-size: 26px;
  line-height: 1;
  font-variant-numeric: tabular-nums;
}

.pf-score-ring small {
  color: var(--ws-muted);
  font-size: 11px;
}

.pf-score-meta {
  display: flex;
  flex-direction: column;
  gap: 7px;
  min-width: 0;
}

.pf-verdict-line,
.pf-stat-row {
  display: flex;
  align-items: center;
  gap: 7px;
  flex-wrap: wrap;
}

.pf-stat-row b {
  font-variant-numeric: tabular-nums;
}

.pf-filter-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}

.pf-search {
  width: 170px;
}

.pf-findings {
  display: flex;
  flex-direction: column;
  gap: 8px;
  overflow: auto;
  flex: 1;
  min-height: 0;
  padding-right: 2px;
}

.pf-finding {
  border-radius: 10px;
  border: 1px solid var(--ws-border);
  background: var(--ws-card-sub);
  overflow: hidden;
}

.pf-finding.danger {
  border-left: 3px solid var(--ws-danger);
}

.pf-finding.warn {
  border-left: 3px solid var(--ws-warn);
}

.pf-finding.accent {
  border-left: 3px solid var(--ws-accent);
}

.pf-finding.ignored {
  opacity: 0.62;
}

.pf-finding-head {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 9px 11px;
  text-align: left;
  background: transparent;
  color: var(--ws-ink);
  justify-content: flex-start;
}

.pf-finding-head:hover {
  background: var(--ws-soft);
}

.pf-finding-title {
  flex: 1;
  min-width: 0;
  font-weight: 550;
  font-size: 12.5px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.pf-finding-body {
  padding: 0 12px 11px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  border-top: 1px solid var(--ws-border);
}

.pf-detail,
.pf-advice {
  margin: 8px 0 0;
  font-size: 12px;
  line-height: 1.55;
  color: var(--ws-ink);
}

.pf-advice {
  margin-top: 0;
  color: var(--ws-muted);
}

.pf-advice strong {
  color: var(--ws-ink);
}

.pf-evidence {
  padding: 8px 10px;
  font-size: 11.5px;
}

.pf-finding-actions {
  display: flex;
  align-items: center;
  gap: 7px;
  flex-wrap: wrap;
}

.pf-empty,
.pf-empty-inner {
  flex: 1;
  min-height: 220px;
}

@media (max-width: 960px) {
  .pf-layout {
    grid-template-columns: 1fr;
  }
}
</style>
