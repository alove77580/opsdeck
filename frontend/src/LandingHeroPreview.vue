<script setup lang="ts">
// 作者：Lethe；创建日期：2026-12-19。
// 官网首屏纯前端实时演示窗口：零媒体体积，模拟云舵安全发布、多库 SQL 与只读 SSH 终端核心流程，
// 完整适配明暗双主题、中英文切换与 prefers-reduced-motion。
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import Icon from './Icon.vue'
import { isEn } from './i18n'

type TabId = 'release' | 'database' | 'terminal'

interface Props {
  version?: string
}

const props = withDefaults(defineProps<Props>(), {
  version: '',
})

const activeTab = ref<TabId>('release')
const releaseStep = ref(2) // 0..3，默认停在直观的“独立容器重建”进行态
const prefersReducedMotion = ref(false)
const tabRefs = ref<(HTMLButtonElement | null)[]>([])
let stepTimer: number | null = null
let motionQuery: MediaQueryList | null = null

const displayVersion = computed(() => {
  const cleaned = props.version.trim().replace(/^v+/i, '')
  return `v${cleaned || '0.2.63'}`
})

const tabs = computed<{ id: TabId; label: string; icon: string }[]>(() => [
  { id: 'release', label: isEn.value ? 'Release' : '安全发布', icon: 'box' },
  { id: 'database', label: isEn.value ? 'Database' : '多库 SQL', icon: 'database' },
  { id: 'terminal', label: isEn.value ? 'Terminal' : 'SSH 终端', icon: 'terminal' },
])

const releaseSteps = computed(() =>
  isEn.value
    ? [
        { key: 'path', title: 'Verify real path', meta: '/opt/opsdeck/api' },
        { key: 'backup', title: 'Snapshot backup', meta: '142 ms' },
        { key: 'recreate', title: 'Isolated recreate', meta: 'no full restart' },
        { key: 'probe', title: 'Health probe', meta: 'HTTP 200 OK' },
      ]
    : [
        { key: 'path', title: '校验真实目录', meta: '/opt/opsdeck/api' },
        { key: 'backup', title: '自动备份快照', meta: '142 ms' },
        { key: 'recreate', title: '独立容器重建', meta: '不重启全项目' },
        { key: 'probe', title: '健康检查探针', meta: 'HTTP 200 OK' },
      ]
)

const releaseLogs = computed(() =>
  isEn.value
    ? [
        { time: '11:42:08', level: 'INFO', msg: 'target validated · host=prod-01 service=opsdeck-api' },
        { time: '11:42:09', level: 'SAFE', msg: 'backup created · rollback-20261219-1142.tar.gz' },
        { time: '11:42:11', level: 'INFO', msg: 'docker compose up -d --no-deps opsdeck-api' },
        { time: '11:42:12', level: 'OK', msg: 'GET /healthz → 200 OK (18 ms) · cutover complete' },
      ]
    : [
        { time: '11:42:08', level: 'INFO', msg: '路径校验通过 · prod-01 / opsdeck-api' },
        { time: '11:42:09', level: 'SAFE', msg: '已生成回滚快照 · rollback-20261219-1142.tar.gz' },
        { time: '11:42:11', level: 'INFO', msg: 'docker compose up -d --no-deps opsdeck-api' },
        { time: '11:42:12', level: 'OK', msg: 'GET /healthz → 200 OK (18 ms) · 无感切流完成' },
      ]
)

const dbRows = computed(() =>
  isEn.value
    ? [
        { id: '001', table: 'deployments', action: 'ADD INDEX idx_env_ts', status: 'Applied', cost: '24 ms' },
        { id: '002', table: 'audit_logs', action: 'ADD COLUMN trace_id', status: 'Backed up', cost: '19 ms' },
        { id: '003', table: 'plugin_catalog', action: 'UPDATE channel_meta', status: 'Verified', cost: '11 ms' },
      ]
    : [
        { id: '001', table: 'deployments', action: 'ADD INDEX idx_env_ts', status: '已执行', cost: '24 ms' },
        { id: '002', table: 'audit_logs', action: 'ADD COLUMN trace_id', status: '已备份', cost: '19 ms' },
        { id: '003', table: 'plugin_catalog', action: 'UPDATE channel_meta', status: '已校验', cost: '11 ms' },
      ]
)

const terminalLines = computed(() =>
  isEn.value
    ? [
        { kind: 'cmd', text: 'opsdeck status --service opsdeck-api' },
        { kind: 'out', text: '● opsdeck-api  healthy  uptime 14d 06h  mem 48.2 MB' },
        { kind: 'cmd', text: 'opsdeck backup list --limit 2' },
        { kind: 'ok', text: '✓ 2026-12-19 11:42  api-v0.2.62.tar.gz   (sha256 verified)' },
        { kind: 'dim', text: '  2026-12-18 19:15  api-v0.2.61.tar.gz   (sha256 verified)' },
        { kind: 'cmd', text: 'opsdeck guard check prod-01' },
        { kind: 'safe', text: '🛡 production guard active · isolated recreate enforced' },
      ]
    : [
        { kind: 'cmd', text: 'opsdeck status --service opsdeck-api' },
        { kind: 'out', text: '● opsdeck-api  healthy  已运行 14d 06h  内存 48.2 MB' },
        { kind: 'cmd', text: 'opsdeck backup list --limit 2' },
        { kind: 'ok', text: '✓ 2026-12-19 11:42  api-v0.2.62.tar.gz   (sha256 已校验)' },
        { kind: 'dim', text: '  2026-12-18 19:15  api-v0.2.61.tar.gz   (sha256 已校验)' },
        { kind: 'cmd', text: 'opsdeck guard check prod-01' },
        { kind: 'safe', text: '🛡 生产护盾已开启 · 强制单服务隔离重建' },
      ]
)

function selectTab(id: TabId) {
  activeTab.value = id
}

function setTabRef(el: unknown, idx: number) {
  tabRefs.value[idx] = el instanceof HTMLButtonElement ? el : null
}

function onTabKeydown(e: KeyboardEvent, idx: number) {
  const list = tabs.value
  let nextIdx = -1
  if (e.key === 'ArrowRight') nextIdx = (idx + 1) % list.length
  else if (e.key === 'ArrowLeft') nextIdx = (idx - 1 + list.length) % list.length
  if (nextIdx < 0) return
  e.preventDefault()
  selectTab(list[nextIdx].id)
  tabRefs.value[nextIdx]?.focus()
}

function stepState(idx: number): 'done' | 'active' | 'pending' {
  if (releaseStep.value >= releaseSteps.value.length - 1) return 'done'
  if (idx < releaseStep.value) return 'done'
  if (idx === releaseStep.value) return 'active'
  return 'pending'
}

function startTimer() {
  stopTimer()
  if (prefersReducedMotion.value || document.hidden) return
  stepTimer = window.setInterval(() => {
    if (activeTab.value !== 'release') return
    releaseStep.value = (releaseStep.value + 1) % releaseSteps.value.length
  }, 2200)
}

function stopTimer() {
  if (stepTimer !== null) {
    window.clearInterval(stepTimer)
    stepTimer = null
  }
}

function handleVisibility() {
  if (document.hidden) stopTimer()
  else startTimer()
}

function handleMotionChange(e: MediaQueryListEvent) {
  prefersReducedMotion.value = e.matches
  if (e.matches) {
    stopTimer()
    releaseStep.value = releaseSteps.value.length - 1
  } else {
    startTimer()
  }
}

onMounted(() => {
  motionQuery = window.matchMedia?.('(prefers-reduced-motion: reduce)') ?? null
  prefersReducedMotion.value = motionQuery?.matches ?? false
  if (prefersReducedMotion.value) {
    releaseStep.value = releaseSteps.value.length - 1
  }
  motionQuery?.addEventListener?.('change', handleMotionChange)
  document.addEventListener('visibilitychange', handleVisibility)
  startTimer()
})

onBeforeUnmount(() => {
  stopTimer()
  motionQuery?.removeEventListener?.('change', handleMotionChange)
  document.removeEventListener('visibilitychange', handleVisibility)
})
</script>

<template>
  <div id="showcase" class="yd-preview-card" :aria-label="isEn ? 'OpsDeck live workspace preview' : '云舵工作台实时预览'">
    <!-- 顶部窗口栏 -->
    <div class="yd-pv-bar">
      <div class="yd-pv-bar-left">
        <span class="yd-pv-dots" aria-hidden="true"><i></i><i></i><i></i></span>
        <span class="yd-pv-app">OpsDeck</span>
        <span class="yd-pv-ver">{{ displayVersion }}</span>
      </div>
      <div class="yd-pv-status">
        <i class="yd-pv-live-dot" aria-hidden="true"></i>
        <span>prod-01 · TLS</span>
      </div>
    </div>

    <!-- 模式切换 Tab -->
    <div class="yd-pv-tabs" role="tablist" :aria-label="isEn ? 'Preview mode' : '预览模块'">
      <button
        v-for="(tab, idx) in tabs"
        :id="`yd-pv-tab-${tab.id}`"
        :ref="el => setTabRef(el, idx)"
        :key="tab.id"
        type="button"
        role="tab"
        class="yd-pv-tab"
        :class="{ active: activeTab === tab.id }"
        :aria-selected="activeTab === tab.id"
        :aria-controls="`yd-pv-panel-${tab.id}`"
        :tabindex="activeTab === tab.id ? 0 : -1"
        @click="selectTab(tab.id)"
        @keydown="onTabKeydown($event, idx)"
      >
        <Icon :name="tab.icon" :size="13" />
        <span>{{ tab.label }}</span>
      </button>
    </div>

    <!-- 内容舞台 -->
    <div class="yd-pv-body">
      <!-- Tab 1: 安全发布流水线 -->
      <div
        v-show="activeTab === 'release'"
        id="yd-pv-panel-release"
        role="tabpanel"
        aria-labelledby="yd-pv-tab-release"
        tabindex="0"
        class="yd-pv-panel"
      >
        <div class="yd-pv-service-row">
          <div class="yd-pv-service-info">
            <span class="yd-pv-service-badge">Docker</span>
            <strong>opsdeck-api</strong>
            <span class="yd-pv-service-ver">{{ displayVersion }}</span>
          </div>
          <span class="yd-pv-pill-ok">
            <i aria-hidden="true"></i>
            {{ releaseStep >= releaseSteps.length - 1 ? (isEn ? 'Healthy' : '健康运行') : (isEn ? 'Deploying' : '原子切流中') }}
          </span>
        </div>

        <ol class="yd-pv-steps">
          <li
            v-for="(step, idx) in releaseSteps"
            :key="step.key"
            class="yd-pv-step"
            :class="stepState(idx)"
          >
            <span class="yd-pv-step-dot" aria-hidden="true">
              <span v-if="stepState(idx) === 'done'">✓</span>
              <span v-else>{{ idx + 1 }}</span>
            </span>
            <div class="yd-pv-step-copy">
              <strong>{{ step.title }}</strong>
              <small>{{ step.meta }}</small>
            </div>
          </li>
        </ol>

        <div class="yd-pv-logbox" role="log" :aria-label="isEn ? 'Release log sample' : '发布日志示例'">
          <div
            v-for="(line, idx) in releaseLogs"
            :key="idx"
            class="yd-pv-logline"
            :class="{ dimmed: idx > releaseStep }"
          >
            <span class="yd-pv-log-time">{{ line.time }}</span>
            <span class="yd-pv-log-lvl" :data-lvl="line.level">{{ line.level }}</span>
            <span class="yd-pv-log-msg">{{ line.msg }}</span>
          </div>
        </div>
      </div>

      <!-- Tab 2: 多库 SQL -->
      <div
        v-show="activeTab === 'database'"
        id="yd-pv-panel-database"
        role="tabpanel"
        aria-labelledby="yd-pv-tab-database"
        tabindex="0"
        class="yd-pv-panel"
      >
        <div class="yd-pv-service-row">
          <div class="yd-pv-engines">
            <span class="yd-pv-engine active">MySQL 8.0</span>
            <span class="yd-pv-engine">PostgreSQL</span>
            <span class="yd-pv-engine">DM8</span>
          </div>
          <span class="yd-pv-pill-safe">{{ isEn ? 'Rollback Ready' : '回滚就绪' }}</span>
        </div>

        <pre class="yd-pv-sql"><code><span class="kw">ALTER TABLE</span> deployments
  <span class="kw">ADD INDEX</span> <span class="id">idx_env_ts</span> (env_code, created_at);
<span class="cm">-- {{ isEn ? 'Pre-flight snapshot verified by OpsDeck' : '云舵已完成变更前快照校验' }}</span></code></pre>

        <div class="yd-pv-table-wrap">
          <table class="yd-pv-table">
            <thead>
              <tr>
                <th>#</th>
                <th>{{ isEn ? 'Table' : '数据表' }}</th>
                <th>{{ isEn ? 'Migration' : '变更内容' }}</th>
                <th>{{ isEn ? 'Status' : '状态' }}</th>
                <th class="num">{{ isEn ? 'Cost' : '耗时' }}</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="row in dbRows" :key="row.id">
                <td class="mono muted">{{ row.id }}</td>
                <td class="mono">{{ row.table }}</td>
                <td class="mono muted">{{ row.action }}</td>
                <td><span class="yd-pv-tag">{{ row.status }}</span></td>
                <td class="mono num muted">{{ row.cost }}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      <!-- Tab 3: SSH 终端 -->
      <div
        v-show="activeTab === 'terminal'"
        id="yd-pv-panel-terminal"
        role="tabpanel"
        aria-labelledby="yd-pv-tab-terminal"
        tabindex="0"
        class="yd-pv-panel"
      >
        <div class="yd-pv-service-row">
          <div class="yd-pv-service-info">
            <span class="yd-pv-service-badge tty">SSH</span>
            <strong>root@prod-01</strong>
            <span class="yd-pv-service-ver">~/opsdeck</span>
          </div>
          <span class="yd-pv-pill-safe">{{ isEn ? 'Read-only Check' : '只读安全模式' }}</span>
        </div>

        <div class="yd-pv-tty">
          <div v-for="(line, idx) in terminalLines" :key="idx" class="yd-pv-tty-line" :data-kind="line.kind">
            <template v-if="line.kind === 'cmd'">
              <span class="prompt">$</span>
              <span>{{ line.text }}</span>
            </template>
            <template v-else>{{ line.text }}</template>
          </div>
          <div class="yd-pv-tty-line" data-kind="cmd">
            <span class="prompt">$</span>
            <span class="yd-pv-cursor" aria-hidden="true"></span>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.yd-preview-card {
  --pv-ok-text: var(--accent-3);
  position: relative;
  border-radius: calc(var(--radius, 18px) + 2px);
  border: 1px solid color-mix(in srgb, var(--accent) 22%, var(--border));
  background: color-mix(in srgb, var(--bg-soft) 92%, transparent);
  backdrop-filter: blur(18px);
  -webkit-backdrop-filter: blur(18px);
  box-shadow:
    0 24px 64px -20px rgba(0, 0, 0, 0.52),
    0 0 0 1px rgba(255, 255, 255, 0.04) inset,
    0 0 56px -22px color-mix(in srgb, var(--accent) 34%, transparent);
  overflow: hidden;
  transition: transform 0.35s var(--ease), border-color 0.35s var(--ease), box-shadow 0.35s var(--ease);
}
.yd-preview-card:hover {
  transform: translateY(-2px);
  border-color: color-mix(in srgb, var(--accent) 38%, var(--border));
}
[data-theme="light"] .yd-preview-card {
  --pv-ok-text: #0f6f5c;
}

.yd-pv-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 11px 16px;
  border-bottom: 1px solid var(--border);
  background: color-mix(in srgb, var(--card) 92%, transparent);
}
.yd-pv-bar-left {
  display: flex;
  align-items: center;
  gap: 9px;
  min-width: 0;
}
.yd-pv-dots {
  display: inline-flex;
  gap: 6px;
}
.yd-pv-dots i {
  width: 9px;
  height: 9px;
  border-radius: 50%;
  display: block;
  background: var(--border-strong, var(--border));
}
.yd-pv-dots i:first-child { background: rgba(248, 113, 113, 0.72); }
.yd-pv-dots i:nth-child(2) { background: rgba(251, 191, 36, 0.72); }
.yd-pv-dots i:last-child { background: rgba(52, 211, 153, 0.72); }
.yd-pv-app {
  font-size: 12.5px;
  font-weight: 650;
  color: var(--text);
}
.yd-pv-ver {
  font-family: var(--mono);
  font-size: 11px;
  padding: 1px 6px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--accent) 14%, transparent);
  color: var(--accent);
}
.yd-pv-status {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-family: var(--mono);
  font-size: 11.5px;
  color: var(--muted);
  white-space: nowrap;
}
.yd-pv-live-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--accent-3);
  box-shadow: 0 0 8px var(--accent-3);
}

.yd-pv-tabs {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 8px 12px 0;
  border-bottom: 1px solid var(--border);
  background: color-mix(in srgb, var(--card) 55%, transparent);
}
.yd-pv-tab {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 8px 12px 10px;
  border: 0;
  border-radius: 8px 8px 0 0;
  background: transparent;
  color: var(--muted);
  font-size: 12.5px;
  font-weight: 550;
  cursor: pointer;
  white-space: nowrap;
  transition: color 0.18s var(--ease), background-color 0.18s var(--ease);
}
.yd-pv-tab:hover {
  color: var(--text);
  background: var(--card-hover);
}
.yd-pv-tab.active {
  color: var(--text);
  font-weight: 650;
}
.yd-pv-tab.active::after {
  content: '';
  position: absolute;
  left: 10px;
  right: 10px;
  bottom: -1px;
  height: 2px;
  border-radius: 999px;
  background: linear-gradient(90deg, var(--accent), var(--accent-2));
}

.yd-pv-body {
  padding: 16px;
  height: 312px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
}
.yd-pv-panel {
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.yd-pv-panel:focus-visible {
  outline: 2px solid color-mix(in srgb, var(--accent) 55%, transparent);
  outline-offset: 4px;
  border-radius: 10px;
}

.yd-pv-service-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}
.yd-pv-service-info {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 13px;
  color: var(--text);
}
.yd-pv-service-badge {
  font-family: var(--mono);
  font-size: 10.5px;
  font-weight: 700;
  padding: 2px 7px;
  border-radius: 6px;
  background: color-mix(in srgb, var(--accent) 18%, transparent);
  color: var(--accent);
}
.yd-pv-service-badge.tty {
  background: color-mix(in srgb, var(--accent-2) 18%, transparent);
  color: var(--accent-2);
}
.yd-pv-service-ver {
  font-family: var(--mono);
  font-size: 11.5px;
  color: var(--muted);
}

.yd-pv-pill-ok,
.yd-pv-pill-safe {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 11.5px;
  font-weight: 600;
  padding: 3px 9px;
  border-radius: 999px;
  border: 1px solid color-mix(in srgb, var(--accent-3) 34%, var(--border));
  background: color-mix(in srgb, var(--accent-3) 12%, transparent);
  color: var(--pv-ok-text);
  white-space: nowrap;
}
.yd-pv-pill-ok i {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--accent-3);
}
.yd-pv-pill-safe {
  border-color: color-mix(in srgb, var(--accent) 34%, var(--border));
  background: color-mix(in srgb, var(--accent) 12%, transparent);
  color: var(--accent);
}

/* 发布 4 步流水线 */
.yd-pv-steps {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 9px;
}
.yd-pv-step {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 12px;
  border-radius: 12px;
  border: 1px solid var(--border);
  background: var(--card);
  transition: border-color 0.25s var(--ease), background-color 0.25s var(--ease);
}
.yd-pv-step.done {
  border-color: color-mix(in srgb, var(--accent-3) 34%, var(--border));
}
.yd-pv-step.active {
  border-color: color-mix(in srgb, var(--accent) 48%, var(--border));
  background: color-mix(in srgb, var(--accent) 10%, var(--card));
}
.yd-pv-step-dot {
  width: 22px;
  height: 22px;
  border-radius: 999px;
  display: grid;
  place-items: center;
  font-family: var(--mono);
  font-size: 11px;
  font-weight: 700;
  flex-shrink: 0;
  border: 1px solid var(--border);
  color: var(--muted);
  background: var(--bg-soft);
}
.yd-pv-step.done .yd-pv-step-dot {
  border-color: transparent;
  background: color-mix(in srgb, var(--accent-3) 20%, transparent);
  color: var(--pv-ok-text);
}
.yd-pv-step.active .yd-pv-step-dot {
  border-color: transparent;
  background: var(--accent);
  color: var(--bg);
}
.yd-pv-step-copy {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.yd-pv-step-copy strong {
  font-size: 12.5px;
  color: var(--text);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.yd-pv-step-copy small {
  font-family: var(--mono);
  font-size: 11px;
  color: var(--muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

/* 日志窗口 */
.yd-pv-logbox {
  margin-top: auto;
  padding: 11px 12px;
  border-radius: 12px;
  border: 1px solid var(--border);
  background: color-mix(in srgb, var(--bg) 72%, transparent);
  display: flex;
  flex-direction: column;
  gap: 6px;
  font-family: var(--mono);
  font-size: 11.5px;
  line-height: 1.5;
  overflow-x: auto;
}
.yd-pv-logline {
  display: flex;
  align-items: baseline;
  gap: 8px;
  white-space: nowrap;
  transition: opacity 0.25s var(--ease);
}
.yd-pv-logline.dimmed .yd-pv-log-msg {
  color: var(--muted);
}
.yd-pv-log-time { color: var(--muted); }
.yd-pv-log-lvl {
  font-weight: 700;
  font-size: 10.5px;
  min-width: 34px;
  color: var(--accent);
}
.yd-pv-log-lvl[data-lvl="SAFE"] { color: var(--accent-2); }
.yd-pv-log-lvl[data-lvl="OK"] { color: var(--pv-ok-text); }
.yd-pv-log-msg { color: var(--text); }

/* 数据库 Tab */
.yd-pv-engines {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.yd-pv-engine {
  font-family: var(--mono);
  font-size: 11px;
  padding: 3px 8px;
  border-radius: 999px;
  border: 1px solid var(--border);
  background: var(--card);
  color: var(--muted);
}
.yd-pv-engine.active {
  color: var(--text);
  border-color: color-mix(in srgb, var(--accent) 42%, var(--border));
  background: color-mix(in srgb, var(--accent) 12%, var(--card));
}
.yd-pv-sql {
  margin: 0;
  padding: 12px 14px;
  border-radius: 12px;
  border: 1px solid var(--border);
  background: color-mix(in srgb, var(--bg) 72%, transparent);
  font-family: var(--mono);
  font-size: 12px;
  line-height: 1.65;
  color: var(--text);
  overflow-x: auto;
}
.yd-pv-sql code {
  color: inherit;
  font: inherit;
}
.yd-pv-sql .kw { color: var(--accent); font-weight: 600; }
.yd-pv-sql .id { color: var(--accent-2); }
.yd-pv-sql .cm { color: var(--muted); }

.yd-pv-table-wrap {
  border-radius: 12px;
  border: 1px solid var(--border);
  overflow-x: auto;
  background: var(--card);
}
.yd-pv-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 12px;
}
.yd-pv-table th,
.yd-pv-table td {
  padding: 8px 10px;
  text-align: left;
  border-bottom: 1px solid var(--border);
  white-space: nowrap;
}
.yd-pv-table tbody tr:last-child td { border-bottom: 0; }
.yd-pv-table th {
  font-size: 11px;
  font-weight: 600;
  color: var(--muted);
  background: color-mix(in srgb, var(--bg-soft) 70%, transparent);
}
.yd-pv-table .mono { font-family: var(--mono); font-size: 11.5px; }
.yd-pv-table .muted { color: var(--muted); }
.yd-pv-table .num { text-align: right; }
.yd-pv-tag {
  display: inline-flex;
  padding: 2px 7px;
  border-radius: 999px;
  font-size: 10.5px;
  font-weight: 600;
  background: color-mix(in srgb, var(--accent-3) 14%, transparent);
  color: var(--pv-ok-text);
}

/* SSH 终端 Tab */
.yd-pv-tty {
  flex: 1;
  padding: 13px 14px;
  border-radius: 12px;
  border: 1px solid var(--border);
  background: color-mix(in srgb, var(--bg) 78%, transparent);
  font-family: var(--mono);
  font-size: 11.8px;
  line-height: 1.72;
  display: flex;
  flex-direction: column;
  gap: 2px;
  overflow-x: auto;
}
.yd-pv-tty-line {
  white-space: nowrap;
  color: var(--text);
}
.yd-pv-tty-line[data-kind="cmd"] {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  font-weight: 600;
}
.yd-pv-tty-line .prompt { color: var(--pv-ok-text); }
.yd-pv-tty-line[data-kind="ok"] { color: var(--pv-ok-text); }
.yd-pv-tty-line[data-kind="dim"] { color: var(--muted); }
.yd-pv-tty-line[data-kind="safe"] { color: var(--accent); }
.yd-pv-cursor {
  display: inline-block;
  width: 7px;
  height: 13px;
  border-radius: 2px;
  background: var(--accent);
  animation: yd-pv-blink 1.1s steps(1) infinite;
}
@keyframes yd-pv-blink {
  50% { opacity: 0; }
}

@media (max-width: 560px) {
  .yd-pv-steps {
    grid-template-columns: 1fr;
  }
  .yd-pv-body {
    padding: 12px;
    height: 368px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .yd-pv-cursor {
    animation: none;
  }
  .yd-preview-card,
  .yd-pv-step,
  .yd-pv-logline {
    transition: none;
  }
  .yd-preview-card:hover {
    transform: none;
  }
}
</style>
