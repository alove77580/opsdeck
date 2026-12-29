<script setup lang="ts">
import { time as formatTime } from './format'
// 作者：Lethe；创建日期：2026-12-04。
import { computed, ref, watch } from 'vue'
import Icon from './Icon.vue'
import RollingNumber from './RollingNumber.vue'
import { conditionalReader } from './api'
import { useSerialPoll } from './useSerialPoll'
import { duration, taskExecutionDuration, useTaskClock } from './taskMetrics'
import type { Discovery, Server, Task } from './types'

type Day = { date: string; total: number; succeeded: number; failed: number }
type Overview = { total: number; succeeded: number; failed: number; completed: number; averageSeconds: number | null; running: number; queued: number; scheduled?: number; attentionCount: number; attention: Task[]; recent: Task[]; days: Day[] }
const props = defineProps<{ account: string; server?: Server; serverCount: number; tasks: Task[]; discovery: Discovery | null; stale: boolean; discovering: boolean; admin: boolean; canViewTasks: boolean }>()
const emit = defineEmits<{ navigate: [page: string]; task: [id: string]; 'add-server': [] }>()
const days = ref(7)
const selectedDate = ref('')
const data = ref<Overview | null>(null)
const loading = ref(false)
const error = ref('')
const updated = ref('')
const now = useTaskClock(() => props.tasks.some(t => ['running', 'queued'].includes(t.status)))
const period = computed(() => days.value === 1 ? '今日' : `近 ${days.value} 天`)
const scope = computed(() => JSON.stringify([props.account, props.server?.id, props.canViewTasks, days.value, selectedDate.value]))
const read = conditionalReader<Overview>()
const statuses: Record<string, string> = { scheduled: '定时待发布', running: '执行中', restoring: '恢复中', queued: '排队中', interrupted: '待核对', succeeded: '成功', partial: '部分成功', expired: '已失效', failed: '失败', cancelled: '已取消', rolled_back: '已自动恢复', restored: '已恢复旧版' }
const kinds: Record<string, string> = { site: '前端发布', jar: 'JAR 发布', rollback: '恢复旧版', script: '脚本执行', compose: '批量发布', container: '容器操作', cleanup: '资源清理', env_install: '环境配置' }
const time = (value: string) => formatTime(value, '—', { timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
const rate = computed(() => data.value?.completed ? `${(data.value.succeeded / data.value.completed * 100).toFixed(1)}%` : '—')
const maximum = computed(() => Math.max(1, ...(data.value?.days.map(day => day.total) || [])))
const runningContainers = computed(() => props.discovery?.containers.filter(container => container.state.toLowerCase() === 'running').length || 0)
const abnormalContainers = computed(() => props.discovery?.containers.filter(container => (container.health || '').toLowerCase() === 'unhealthy').length || 0)
const invalidSites = computed(() => props.discovery?.sites.filter(site => !site.valid).length || 0)
const envTags = computed(() => {
  const env = props.discovery?.environment
  if (!env) return [] as { label: string; cls: string }[]
  const tags: { label: string; cls: string }[] = []
  for (const panel of env.panels || []) tags.push({ label: panel, cls: panel === '原生 Linux' ? 'neutral' : 'green' })
  if (env.webServers?.length) tags.push({ label: env.webServers.includes('openresty') ? '原生 OpenResty' : '原生 Nginx', cls: 'purple' })
  const dockerStatus = env.dockerStatus || (env.dockerAvailable ? 'ready' : 'missing')
  if (dockerStatus === 'missing') tags.push({ label: '无 Docker', cls: 'neutral' })
  else if (dockerStatus === 'stopped') tags.push({ label: 'Docker 未启动', cls: 'warn' })
  else if (dockerStatus === 'no_permission') tags.push({ label: 'Docker 无权限', cls: 'warn' })
  else if (!env.composeAvailable) tags.push({ label: '缺 Compose', cls: 'warn' })
  if (env.region === 'cn') tags.push({ label: '国内网络', cls: 'green' })
  else if (env.region === 'global') tags.push({ label: '国际网络', cls: 'purple' })
  return tags
})
const databaseFailed = (task: Task) => task.database && ['failed', 'partial'].includes(task.database.status)
const statusText = (task: Task) => task.database?.needsReview ? '数据库待核对' : task.status === 'partial' ? '部分成功' : databaseFailed(task) ? task.database?.status === 'partial' ? '数据库部分生效' : '数据库失败' : statuses[task.status] || task.status
const attentionHint = (task: Task) => task.status === 'interrupted' ? '执行状态待核对，请查看任务记录' : task.database?.error || task.events?.at(-1)?.message || '查看日志定位失败原因'

async function load(signal: AbortSignal) {
  if (!props.account || !props.server || !props.canViewTasks) return
  const key = scope.value
  loading.value = true
  try {
    const params = new URLSearchParams({ overview: '1', summary: '1', serverId: props.server.id, days: String(days.value) })
    if (selectedDate.value) params.set('date', selectedDate.value)
    const result = await read(`/api/tasks?${params}`, signal)
    if (key !== scope.value || signal.aborted) return
    data.value = result; updated.value = new Date().toISOString(); error.value = ''
  } catch (cause) {
    if (key === scope.value && !signal.aborted) error.value = (cause as Error).message
  } finally { if (key === scope.value) loading.value = false }
}
const refresh = useSerialPoll(load, () => document.hidden ? 30000 : 10000)
watch(scope, () => { data.value = null; updated.value = ''; error.value = ''; loading.value = false; void refresh() })
watch(() => props.tasks, () => { void refresh() })
function setRange(value: number) { selectedDate.value = ''; days.value = value }
function pickDate(date: string) { selectedDate.value = selectedDate.value === date ? '' : date }
</script>

<template>
  <div class="release-dashboard">
    <header class="dashboard-heading"><div><div class="dashboard-eyebrow"><span class="environment-dot" :class="{ production: server?.production }" />{{ server?.name || '尚未选择服务器' }}<span v-if="server?.production" class="badge production-badge">生产环境</span></div><h1>发布概览</h1><p>{{ updated ? '统计更新于 ' + time(updated) : loading ? '正在读取发布统计…' : '发布状态与资源概况' }}<span> · 北京时间</span></p></div><div class="dashboard-controls"><div class="dashboard-range" aria-label="统计时间范围"><button v-for="range in [1, 7, 30]" :key="range" :aria-pressed="days === range" @click="setRange(range)">{{ range === 1 ? '今日' : '近 ' + range + ' 天' }}</button></div><button class="secondary" :disabled="loading || !server || !canViewTasks" aria-label="刷新发布统计" @click="refresh"><Icon name="refresh" :size="15" />刷新</button></div></header>
    <section v-if="!serverCount" class="dashboard-empty"><Icon name="server" :size="24" /><h3>还没有服务器</h3><p>添加服务器后，在这里查看发布状态与资源概况。</p><button v-if="admin" class="primary" @click="emit('add-server')">添加服务器</button><span v-else class="muted">请联系管理员添加服务器。</span></section>
    <p v-else-if="!server" class="dashboard-message">请选择一台服务器查看概览。</p>
    <p v-if="error" class="dashboard-message error" role="alert">发布统计更新失败：{{ error }}{{ data ? '。当前展示上次成功结果。' : '' }}<button class="text-button" @click="refresh">重试</button></p>
    <p v-if="!canViewTasks" class="dashboard-message">当前账号没有发布记录查看权限。</p>
    <div v-if="canViewTasks" class="dashboard-metrics" data-tour="statistics" :aria-busy="loading">
      <article class="metric-card"><div><span>{{ period }}发布次数</span><Icon name="upload" :size="17" /></div><strong><RollingNumber :value="data ? data.total.toLocaleString() : '—'" /></strong><small>前端、JAR、批量发布与恢复</small></article>
      <article class="metric-card"><div><span>发布成功率</span><Icon name="check" :size="17" /></div><strong class="metric-success"><RollingNumber :value="rate" /></strong><small>{{ data?.completed ? data.succeeded + ' 成功 / ' + data.completed + ' 已结束' : '成功与失败任务的完成比例' }}</small></article>
      <article class="metric-card"><div><span>平均执行耗时</span><Icon name="history" :size="17" /></div><strong class="metric-duration"><RollingNumber :value="data?.averageSeconds != null ? duration(data.averageSeconds) : '—'" /></strong><small>有实际开始时间时不含排队耗时</small></article>
      <article class="metric-card" :class="{ 'metric-alert': data?.attentionCount }"><div><span>失败 / 待核对任务</span><Icon name="shield" :size="17" /></div><strong><RollingNumber :value="data ? data.attentionCount : '—'" /></strong><small>{{ selectedDate || period }}发布与恢复，含数据库异常</small></article>
    </div>
    <div class="dashboard-columns">
      <section v-if="canViewTasks" class="dashboard-panel dashboard-trend"><div class="dashboard-panel-heading"><div><h2>发布趋势</h2><p>{{ period }}每日实际开始的发布任务（北京时间）</p></div><div class="chart-legend"><span><i class="legend-success" />成功</span><span><i class="legend-failed" />失败</span><span><i class="legend-other" />其他状态</span></div></div><div v-if="data?.total" class="trend-plot"><div class="chart-axis"><span>{{ maximum }}</span><span>{{ Math.round(maximum / 2) }}</span><span>0</span></div><div class="chart-bars"><button v-for="(day, index) in data.days" :key="day.date" :class="{ selected: selectedDate === day.date }" :aria-pressed="selectedDate === day.date" :aria-label="day.date + '，发布 ' + day.total + ' 次，成功 ' + day.succeeded + '，失败 ' + day.failed" :title="day.date + ' · 共 ' + day.total + ' 次，成功 ' + day.succeeded + '，失败 ' + day.failed + '；点击筛选记录'" @click="pickDate(day.date)"><span class="bar-stack" :style="{ height: day.total / maximum * 100 + '%' }"><i class="bar-other" :style="{ flexGrow: Math.max(0, day.total - day.succeeded - day.failed) }" /><i class="bar-failed" :style="{ flexGrow: day.failed }" /><i class="bar-success" :style="{ flexGrow: day.succeeded }" /></span><span v-if="days <= 7 || index % 5 === 0 || index === data.days.length - 1" class="bar-date">{{ day.date.slice(5).replace('-', '/') }}</span></button></div></div><div v-else class="chart-empty"><Icon name="history" :size="28" /><strong>{{ loading ? '正在读取发布趋势' : '此时间范围暂无发布' }}</strong><span>完成发布后，趋势会自动显示在这里</span></div><footer class="trend-footer"><span>点击日期柱查看当天记录</span><span>成功率不计排队、执行中、取消及中断任务</span></footer></section>
      <section v-if="canViewTasks" class="dashboard-panel dashboard-attention" data-tour="attention"><div class="dashboard-panel-heading"><div><h2>需要处理 <span v-if="data?.attentionCount" class="attention-count">{{ data.attentionCount }}</span></h2><p>{{ selectedDate || period }}的失败与待核对任务</p></div><button class="text-button" @click="emit('navigate', 'history')">全部记录<Icon name="arrow" :size="14" /></button></div><div class="execution-summary"><span><i class="execution-dot" :class="{ 'live-pulse': (data?.running || 0) > 0 }" />执行中 <strong><RollingNumber :value="data?.running ?? '—'" /></strong></span><span>排队中 <strong>{{ data?.queued ?? '—' }}</strong></span><small>计划等待 {{ data?.scheduled ?? '—' }}</small></div><div v-if="data?.attention.length" class="attention-list"><button v-for="task in data.attention" :key="task.id" @click="emit('task', task.id)"><span class="attention-marker" :class="{ interrupted: task.status === 'interrupted' }"><Icon :name="task.status === 'interrupted' ? 'shield' : 'close'" :size="15" /></span><span class="attention-content"><strong>{{ task.targetName }}</strong><small :title="attentionHint(task)">{{ attentionHint(task) }}</small></span><span class="attention-meta"><span :class="['attention-status', { interrupted: task.status === 'interrupted' }]">{{ statusText(task) }}</span><small>{{ time(task.started || task.created) }}</small></span></button></div><div v-else class="attention-empty"><span class="attention-clear"><Icon name="check" :size="22" /></span><strong>{{ loading ? '正在核对任务状态' : '此时间范围暂无异常任务' }}</strong><span>失败与待核对记录会集中显示在这里</span></div></section>
      <section v-if="canViewTasks" class="dashboard-panel dashboard-recent"><div class="dashboard-panel-heading"><div><h2>最近发布与恢复</h2><p>{{ selectedDate || period }} · 按开始时间排序</p></div><button v-if="selectedDate" class="text-button" @click="selectedDate = ''">清除日期筛选<Icon name="close" :size="13" /></button><button v-else class="text-button" @click="emit('navigate', 'history')">全部发布记录<Icon name="arrow" :size="14" /></button></div><div class="dashboard-table-wrap"><table><thead><tr><th>发布目标 / 类型</th><th>状态</th><th>操作人</th><th>开始时间</th><th>耗时</th></tr></thead><tbody><tr v-for="task in data?.recent || []" :key="task.id" tabindex="0" @click="emit('task', task.id)" @keydown.enter="emit('task', task.id)"><td><strong>{{ task.siteNote || task.targetName }}</strong><small>{{ kinds[task.kind] || task.kind }}</small></td><td><span :class="['badge', databaseFailed(task) ? 'failed' : task.status]">{{ statusText(task) }}</span></td><td>{{ task.actorName || task.actor }}</td><td class="mono">{{ time(task.started || task.created) }}</td><td class="mono">{{ taskExecutionDuration(task, now) }}</td></tr><tr v-if="!data?.recent.length"><td colspan="5" class="table-empty">{{ loading ? '正在读取任务…' : '还没有发布记录，完成首次发布后会显示在这里。' }}</td></tr></tbody></table></div></section>
      <section class="dashboard-panel dashboard-resources"><div class="dashboard-panel-heading"><div><h2>当前服务器资源</h2><p>{{ server?.name || '请选择服务器' }}<template v-if="discovery?.environment?.os"> · {{ discovery.environment.os }}</template></p><div v-if="envTags.length" class="resource-env-badges"><span v-for="tag in envTags" :key="tag.label" :class="['badge', tag.cls]">{{ tag.label }}</span></div></div><Icon name="server" :size="19" /></div><div class="resource-links"><button @click="emit('navigate', 'sites')"><span class="resource-icon"><Icon name="globe" :size="18" /></span><span><strong>网站</strong><small>{{ discovery ? invalidSites ? invalidSites + ' 个目录异常' : '已发现的网站目录' : '尚未发现资源' }}</small></span><b>{{ discovery?.sites.length ?? '—' }}</b><Icon name="arrow" :size="14" /></button><button @click="emit('navigate', 'containers')"><span class="resource-icon"><Icon name="box" :size="18" /></span><span><strong>容器</strong><small>{{ discovery ? runningContainers + ' 运行 / ' + (discovery.containers.length - runningContainers) + ' 未运行' : '尚未发现资源' }}</small></span><b>{{ discovery?.containers.length ?? '—' }}</b><Icon name="arrow" :size="14" /></button></div><div v-if="discovery" class="resource-distribution" aria-label="容器运行比例"><span :style="{ width: (discovery.containers.length ? runningContainers / discovery.containers.length * 100 : 0) + '%' }" /></div><div v-if="abnormalContainers || invalidSites" class="resource-warning">{{ [abnormalContainers ? abnormalContainers + ' 个容器健康检查异常' : '', invalidSites ? invalidSites + ' 个网站目录异常' : ''].filter(Boolean).join(' · ') }}</div><footer class="resource-footer"><span :class="{ 'resource-stale': stale }">{{ discovering ? '正在更新资源…' : stale ? '资源更新失败，当前为上次结果' : discovery ? '发现于 ' + time(discovery.at) : '选择服务器后自动发现资源' }}</span><small>资源状态来自最近一次发现</small></footer></section>
    </div>
  </div>
</template>

<style scoped>
.release-dashboard{max-width:1680px;margin:0 auto;--dashboard-radius:10px}
.dashboard-heading{display:flex;align-items:center;justify-content:space-between;gap:20px;padding:6px 0 22px;flex-wrap:wrap}
.dashboard-eyebrow{display:flex;align-items:center;gap:7px;color:var(--text-2);font-size:12px;margin-bottom:6px}.environment-dot{width:6px;height:6px;border-radius:50%;background:var(--accent)}.environment-dot.production{background:var(--prod)}
.dashboard-heading h1{font-size:24px;letter-spacing:-.5px;line-height:1.3}.dashboard-heading p{font-size:11px;color:var(--text-3);margin:6px 0 0}
.dashboard-controls{display:flex;align-items:center;gap:10px}.dashboard-controls>.secondary{font-size:12px;min-height:32px}
.dashboard-range{display:flex;padding:3px;background:var(--surface-2);border:1px solid var(--border);border-radius:7px}.dashboard-range button{padding:4px 12px;color:var(--text-3);font-size:12px;min-height:26px;border-radius:4px}.dashboard-range button[aria-pressed=true]{background:var(--surface);color:var(--text-1);box-shadow:0 1px 3px #0001}
.dashboard-metrics{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:14px;margin-bottom:18px}
.dashboard-metrics article{border:1px solid var(--border);border-radius:var(--dashboard-radius);background:var(--surface);padding:17px 20px 15px;position:relative;overflow:hidden}
.dashboard-metrics article>div{display:flex;justify-content:space-between;gap:8px;font-size:12px;color:var(--text-2)}.dashboard-metrics article svg{color:var(--text-3)}
.dashboard-metrics article>strong{display:block;margin:8px 0 7px;font-size:32px;font-weight:650;letter-spacing:-1px;font-variant-numeric:tabular-nums;line-height:1.25}.dashboard-metrics article>small{display:block;color:var(--text-3);font-size:11px}
.dashboard-metrics .metric-success{color:var(--ok)}.dashboard-metrics .metric-duration{font-size:25px;line-height:40px;letter-spacing:-.6px}.dashboard-metrics .metric-alert{border-color:color-mix(in srgb,var(--err) 32%,var(--border))}.metric-alert>strong{color:var(--err)}
.dashboard-columns{display:grid;grid-template-columns:minmax(0,1.8fr) minmax(300px,1fr);gap:18px;align-items:start}
.dashboard-panel{background:var(--surface);border:1px solid var(--border);border-radius:var(--dashboard-radius);min-width:0;overflow:hidden}
.dashboard-panel-heading{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:18px 20px 12px}.dashboard-panel-heading h2{font-size:14px;margin:0;font-weight:600}.dashboard-panel-heading p{font-size:11px;color:var(--text-3);margin:3px 0 0}.dashboard-panel-heading button{font-size:12px;flex-shrink:0}
.dashboard-trend,.dashboard-attention{min-height:304px}.chart-legend{display:flex;gap:12px;flex-wrap:wrap}.chart-legend span{display:flex;align-items:center;gap:5px;font-size:11px;color:var(--text-3)}.chart-legend i{width:7px;height:7px;border-radius:2px}
.legend-success,.bar-success{background:var(--ok)}.legend-failed,.bar-failed{background:var(--err)}.legend-other,.bar-other{background:var(--border-strong)}
.trend-plot{display:flex;height:182px;padding:8px 24px 0 20px;gap:12px}.chart-axis{display:flex;flex-direction:column;justify-content:space-between;color:var(--text-3);font-size:10px;width:22px;padding-bottom:23px;text-align:right;font-variant-numeric:tabular-nums}
.chart-bars{display:flex;flex:1;min-width:0;height:158px;gap:clamp(3px,1.2vw,20px);align-items:stretch;border-bottom:1px solid var(--border);background:repeating-linear-gradient(to top,transparent 0,transparent calc(50% - 1px),var(--border) calc(50% - 1px),var(--border) 50%)}
.chart-bars button{position:relative;flex:1;min-width:0;height:100%;border-radius:4px 4px 0 0;padding:0;display:flex;align-items:center;justify-content:flex-end;flex-direction:column;background:transparent}.chart-bars button:hover{background:var(--accent-soft)}.chart-bars button.selected{background:var(--accent-soft);outline:1px solid var(--accent);outline-offset:3px}.bar-stack{width:66%;max-width:38px;min-width:3px;display:flex;flex-direction:column;justify-content:flex-end;border-radius:3px 3px 0 0;overflow:hidden;pointer-events:none}.bar-stack i{display:block;min-height:0;flex-basis:0}.bar-date{position:absolute;bottom:-23px;font-size:10px;white-space:nowrap;color:var(--text-3);font-variant-numeric:tabular-nums}
.trend-footer{display:flex;justify-content:space-between;gap:10px;flex-wrap:wrap;margin:30px 20px 14px;font-size:10px;color:var(--text-3)}
.chart-empty,.attention-empty{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:8px;color:var(--text-3);min-height:182px;font-size:12px}.chart-empty>svg{opacity:.5}.chart-empty strong,.attention-empty strong{font-size:13px;color:var(--text-2);font-weight:500}.chart-empty>span,.attention-empty>span:last-child{font-size:11px}
.attention-count{font-size:11px;color:var(--err);background:var(--err-bg);padding:1px 6px;border-radius:4px;margin-left:4px}
.execution-summary{display:flex;align-items:center;gap:16px;padding:9px 20px;border-top:1px solid var(--border);border-bottom:1px solid var(--border);background:var(--surface-2);font-size:11px;color:var(--text-3);flex-wrap:wrap}.execution-summary>span{display:flex;align-items:center;gap:5px}.execution-summary strong{color:var(--text-1);font-size:13px;font-variant-numeric:tabular-nums}.execution-summary small{font-size:10px;margin-left:auto}.execution-dot{width:5px;height:5px;background:var(--accent);border-radius:50%}
.attention-list>button{display:flex;align-items:center;gap:10px;padding:13px 20px;width:100%;text-align:left;border-bottom:1px solid var(--border);border-radius:0;background:transparent}.attention-list>button:last-child{border-bottom:0}.attention-list>button:hover{background:var(--surface-2)}.attention-marker{display:grid;place-items:center;flex:0 0 28px;height:28px;border-radius:7px;color:var(--err);background:var(--err-bg)}.attention-marker.interrupted{color:var(--warn);background:var(--warn-bg)}.attention-content{min-width:0;flex:1}.attention-content strong{display:block;font-size:12px;font-weight:550;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.attention-content small{display:block;color:var(--text-3);font-size:10px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;margin-top:3px}.attention-meta{text-align:right;flex-shrink:0}.attention-meta small{display:block;color:var(--text-3);font-size:10px;margin-top:3px}.attention-status{font-size:10px;color:var(--err)}.attention-status.interrupted{color:var(--warn)}
.attention-clear{display:grid;place-items:center;width:40px;height:40px;background:var(--ok-bg);color:var(--ok);border-radius:50%;margin-bottom:2px}
.dashboard-table-wrap{overflow:auto}.dashboard-recent table{width:100%;border-collapse:collapse;font-size:12px;white-space:nowrap}.dashboard-recent th{font-size:11px;color:var(--text-3);font-weight:500;text-align:left;background:var(--surface-2)}.dashboard-recent th,.dashboard-recent td{padding:11px 20px;border-top:1px solid var(--border)}.dashboard-recent td strong{font-size:12px;font-weight:550;display:block;max-width:260px;overflow:hidden;text-overflow:ellipsis}.dashboard-recent td small{display:block;font-size:10px;color:var(--text-3);margin-top:2px}.dashboard-recent tbody tr{cursor:pointer}.dashboard-recent tbody tr:hover td{background:var(--surface-2)}.dashboard-recent tbody tr:focus-visible{outline:2px solid var(--accent);outline-offset:-2px}.dashboard-recent td.mono{font-family:inherit;font-variant-numeric:tabular-nums;font-size:11px}
.dashboard-resources>.dashboard-panel-heading>svg{color:var(--text-3)}.resource-env-badges{display:flex;gap:6px;flex-wrap:wrap;margin-top:6px}.resource-links{padding:0 20px}.resource-links>button{display:flex;gap:12px;align-items:center;width:100%;text-align:left;padding:16px 0;border-top:1px solid var(--border);border-radius:0}.resource-links>button:hover{color:var(--accent)}.resource-links strong{display:block;font-size:12px;font-weight:550}.resource-links small{display:block;font-size:11px;color:var(--text-3);margin-top:3px}.resource-links b{font-size:24px;font-weight:600;margin-left:auto;font-variant-numeric:tabular-nums}.resource-links>button>svg{color:var(--text-3)}.resource-icon{display:grid;place-items:center;width:36px;height:36px;color:var(--accent);background:var(--accent-soft);border-radius:8px}
.resource-distribution{margin:0 20px 12px;height:5px;border-radius:3px;overflow:hidden;background:var(--surface-3)}.resource-distribution>span{display:block;height:100%;background:var(--ok);border-radius:3px}.resource-warning{color:var(--warn);font-size:11px;padding:0 20px 12px}.resource-footer{padding:14px 20px;border-top:1px solid var(--border);color:var(--text-3);font-size:11px}.resource-footer small{display:block;font-size:10px;margin-top:4px}.resource-stale{color:var(--warn)}
.dashboard-message{display:flex;align-items:center;gap:10px;flex-wrap:wrap;padding:10px 14px;background:var(--surface-2);border:1px solid var(--border);border-radius:6px;font-size:12px}.dashboard-message.error{color:var(--err);background:var(--err-bg)}.dashboard-empty{text-align:center;padding:25px;border:1px solid var(--border);border-radius:8px;background:var(--surface);margin-bottom:18px}.dashboard-empty svg{color:var(--text-3)}.dashboard-empty h3{margin:8px 0 4px}.dashboard-empty p{font-size:12px;color:var(--text-3)}
@media(min-width:1500px){.dashboard-metrics article{padding:22px 24px}.dashboard-metrics article>strong{font-size:38px}.dashboard-metrics .metric-duration{font-size:29px;line-height:47px}.dashboard-trend,.dashboard-attention{min-height:330px}.trend-plot{height:204px}.chart-bars{height:180px}.chart-empty{min-height:204px}}
@media(max-width:1100px){.dashboard-columns{grid-template-columns:minmax(0,1.4fr) minmax(280px,1fr)}.chart-legend{gap:7px}.dashboard-metrics article{padding:14px}.dashboard-metrics article>strong{font-size:28px}.dashboard-metrics .metric-duration{font-size:20px;line-height:35px}.execution-summary{gap:10px}.execution-summary small{margin-left:0}.dashboard-panel-heading{padding:15px}.dashboard-recent th,.dashboard-recent td{padding:10px 14px}}
@media(max-width:850px){.dashboard-columns{grid-template-columns:1fr}.dashboard-metrics{grid-template-columns:repeat(2,minmax(0,1fr))}.dashboard-attention{min-height:0}.dashboard-heading{padding-bottom:16px}.dashboard-controls{width:100%;justify-content:space-between}.dashboard-panel-heading{flex-wrap:wrap}.trend-footer{font-size:10px}.dashboard-recent{order:3}.dashboard-resources{order:4}}
@media(prefers-reduced-motion:reduce){.release-dashboard *{transition:none!important;animation:none!important}}
</style>
