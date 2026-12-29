<script setup lang="ts">
// 作者：Lethe；创建日期：2026-10-13。2026-11-04 按重设计方案统一样式。
import { computed, onUnmounted, reactive, ref, watch } from 'vue'
import { gsap } from 'gsap'
import Icon from './Icon.vue'
import TaskSchedule from './TaskSchedule.vue'
import SpringModal from './SpringModal.vue'
import type { Task } from './types'
import { containerTaskResult, taskProgress, taskStatusHint } from './taskProgress'
import { bytes, duration, taskDuration, taskStarted, taskWaitingDuration, taskExecutionDuration, useTaskClock } from './taskMetrics'
import { springMedia } from './motion'

const props = defineProps<{ task: Task; open: boolean; canWrite: boolean; busy: boolean; admin?: boolean; canSchedule?: boolean; canResolveDatabase?: boolean }>()
const emit = defineEmits<{ scheduleChanged: []; close: []; closed: []; inspect: [task: Task]; rollback: [task: Task]; resolveRemote: [task: Task]; resolveDatabase: [task: Task]; ask: [task: Task]; restoreDatabase: [task: Task]; dropDatabaseBackups: [task: Task] }>()
const panel = ref<HTMLElement | null>(null)
const taskNow = useTaskClock(() => props.open && ['running', 'queued'].includes(props.task.status))
const transfer = computed(() => props.task.transfer)
const transferPercent = computed(() => transfer.value?.total ? Math.min(100, transfer.value.sent / transfer.value.total * 100) : 0)
const transferring = computed(() => props.task.status === 'running' && transfer.value && !transfer.value.complete)
const transferSpeed = computed(() => transferring.value && taskNow.value - Date.parse(transfer.value!.updated) < 6500 ? transfer.value!.bytesPerSecond : 0)
const transferRemaining = computed(() => transferSpeed.value > 0 && transfer.value ? duration((transfer.value.total - transfer.value.sent) / transferSpeed.value) : '等待传输数据…')
const reached = ref(0)
const progress = computed(() => {
  const result = taskProgress(props.task)
  // 后端只保留最近的有限条日志，构建日志增多时不能让已确认的阶段倒退。
  const completed = Math.max(reached.value, result.completed)
  return { ...result, completed, percent: completed / result.labels.length * 100 }
})
const shown = reactive({ percent: 0 })
let media: ReturnType<typeof gsap.matchMedia> | undefined
function time(value: string) { return new Date(value).toLocaleString('zh-CN', { hour12: false }) }

// 进出场、Esc 关闭与焦点落点已由 SpringModal 承担，这里只保留阶段推进的动效。
watch(panel, element => {
  if (!element) return
  media?.revert()
  media = springMedia(element, (motion, context) => {
    // 媒体条件改变时清理旧动画和监听器，减少动态效果时直接呈现最终状态。
    // 2026-11-04 按重设计方案：去掉阶段圆点缩放、勾号描边与完成卡片进场，只保留进度条 0.2s 补间。
    const stop = watch([() => progress.value.completed, () => props.task.status], () => {
      context.add(() => {
        const current = progress.value
        reached.value = current.completed
        const fill = element.querySelector('.task-progress-fill')
        // 进度条不能过冲，否则会被读成“数值回退”，这里固定使用 inOut。
        gsap.to(shown, { percent: current.percent, duration: motion.time(0.2), ease: 'power2.inOut', overwrite: true })
        if (fill) gsap.to(fill, { scaleX: current.percent / 100, duration: motion.time(0.2), ease: 'power2.inOut', overwrite: true })
      })
    }, { immediate: true, flush: 'post' })
    return () => { stop() }
  })
}, { immediate: true, flush: 'post' })
onUnmounted(() => { media?.revert() })
const events = computed(() => props.task.events)
const containerResult = computed(() => containerTaskResult(props.task))

// 数据库变更区块：状态文字与可执行操作均以后端记录为准，按钮只在步骤结束后出现。
const database = computed(() => props.task.database)
const reviewRequired = computed(() => database.value?.needsReview || (props.task.kind === 'database' && props.task.status === 'interrupted'))
const databaseStatus = computed(() => reviewRequired.value ? '数据库待人工核对' : database.value?.dropping ? '正在删除备份表' : ({ pending: '等待执行', skipped: '未执行', backing_up: '正在备份表', running: '正在执行', succeeded: '变更成功', failed: '变更失败', partial: '可能部分生效' } as Record<string, string>)[database.value?.status || ''] || database.value?.status || '')
const databaseBadge = computed(() => reviewRequired.value ? 'failed' : ({ succeeded: 'succeeded', failed: 'failed', partial: 'failed', running: 'running', backing_up: 'running' } as Record<string, string>)[database.value?.status || ''] || 'neutral')
const databaseSettled = computed(() => !!database.value && !database.value.needsReview && !database.value.dropping && !['scheduled', 'queued', 'running'].includes(props.task.status) && !['pending', 'backing_up', 'running'].includes(database.value.status) && database.value.restoreStatus !== 'running')
const databaseBackupsAvailable = computed(() => !!database.value?.backups?.length && !database.value.backupsDroppedAt)
const canRestoreDatabase = computed(() => props.canWrite && databaseSettled.value && !['cancelled', 'expired'].includes(props.task.status) && database.value?.status !== 'skipped' && (databaseBackupsAvailable.value || !!database.value?.hasRollback))
const canDropDatabaseBackups = computed(() => !!props.admin && databaseSettled.value && databaseBackupsAvailable.value)
</script>

<template>
  <SpringModal :open="open" @close="emit('close')" @closed="emit('closed')">
    <section ref="panel" class="modal large task-detail" role="dialog" aria-modal="true" aria-labelledby="task-dialog-title" tabindex="-1">
      <div class="modal-heading"><div><h2 id="task-dialog-title">{{ task.siteNote || task.targetName }} <span :class="['badge', task.status]" :title="taskStatusHint(task)">{{ progress.title }}</span></h2><p v-if="task.siteNote" class="task-site-identity">网站标识：<code>{{ task.targetName }}</code></p></div><button class="icon-button" aria-label="关闭" @click="emit('close')"><Icon name="close" /></button></div>
      <TaskSchedule :task="task" :can-manage="!!canSchedule" @changed="emit('scheduleChanged')" /><div class="task-progress-heading"><strong>{{ progress.title }}</strong><span>阶段进度 {{ Math.round(shown.percent) }}%</span></div>
      <div class="task-progress-track" role="progressbar" aria-label="发布阶段进度" :aria-valuenow="Math.round(progress.percent)" aria-valuemin="0" aria-valuemax="100" :aria-valuetext="`${progress.completed} / ${progress.labels.length} 阶段完成，${progress.title}`"><div class="task-progress-fill" :class="{ stopped: !progress.running && !progress.successful && !['scheduled', 'queued'].includes(task.status) }" /></div>
      <ol class="task-stages"><li v-for="(label, i) in progress.labels" :key="i" :data-step="i" :class="{ done: i < progress.completed, active: progress.running && i === progress.completed }"><span class="task-step-mark"><svg v-if="i < progress.completed" viewBox="0 0 24 24" aria-hidden="true"><path d="m6 12 4 4 8-8" pathLength="1" /></svg><span v-else>{{ i + 1 }}</span></span><span>{{ label }}</span><small>{{ task.status === 'cancelled' ? '未执行' : i < progress.completed ? '已完成' : progress.running && i === progress.completed ? '执行中' : i === progress.completed && !['scheduled', 'queued'].includes(task.status) ? '未完成' : '待执行' }}</small></li></ol>
      <p class="muted task-progress-note">上方按实际任务阶段更新。关闭弹窗不影响任务执行。</p>
      <p v-if="task.status === 'queued' && ['site', 'jar'].includes(task.kind)" :class="task.queueBlocked ? 'warning' : 'muted'" role="status">{{ task.queueBlocked ? '任务等待中：存在需要核对的冲突操作，处理后自动继续。' : task.kind === 'jar' ? '正在等待服务器并发名额或其他独占操作结束，可关闭弹窗；同一服务不接受重复提交。' : `正在服务器发布队列中等待${task.queuePosition ? '，当前排第 ' + task.queuePosition + ' 位' : ''}，获得执行名额后自动发布。` }}</p>
      <section v-if="transfer" class="task-transfer" aria-label="安装包传输详情">
        <div class="transfer-heading"><strong>{{ transferring ? '正在传输安装包' : transfer.complete ? (task.status === 'running' && progress.completed < 2 ? '文件传输完成，正在校验' : '文件传输已完成') : '文件传输已停止' }}</strong><span>{{ transferPercent.toFixed(1) }}%</span></div>
        <progress :value="transfer.sent" :max="transfer.total || 1" aria-label="安装包传输百分比" />
        <div class="transfer-stats"><span>已传 <strong>{{ bytes(transfer.sent) }}</strong> / {{ bytes(transfer.total) }}</span><span v-if="transferring">速度 <strong>{{ bytes(transferSpeed) }}/s</strong></span><span v-if="transferring">预计剩余 <strong>{{ transferRemaining }}</strong></span><span v-else>传输用时 <strong>{{ duration((Date.parse(transfer.updated) - Date.parse(transfer.started)) / 1000) }}</strong></span></div>
        <p>OpsDeck → 目标服务器 · {{ transferring ? (transferSpeed > 0 ? '速度与剩余时间随网络情况变化。' : '等待远端写入确认，暂时无法估算剩余时间。') : '传输完成后仍需进行校验、备份与发布。' }}</p>
      </section>
      <div v-if="progress.successful && !reviewRequired" class="task-completion" role="status"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 12 4 4 8-8" pathLength="1" /></svg><div><strong>{{ task.kind === 'database' ? '数据库变更已完成' : task.kind === 'cleanup' ? '选中资源已清理' : task.kind === 'container' ? containerResult.title : task.kind === 'script' ? '脚本进程已正常退出' : task.kind === 'compose' ? '所选服务已更新' : task.kind === 'rollback' ? '旧版本已恢复' : '新版本已发布' }}</strong><p>{{ task.kind === 'database' ? 'SQL 执行结果和备份情况见下方记录。' : task.kind === 'cleanup' ? '逐项删除及跳过结果见执行日志；删除的数据无法恢复。' : task.kind === 'container' ? containerResult.description : task.kind === 'script' ? '退出码为零；业务健康状态需要另行确认。' : task.kind === 'compose' ? '旧镜像与配置的保存位置见执行日志。' : task.kind === 'rollback' ? '恢复结果已确认，可继续查看执行记录。' : task.backupDeletedAt ? '此任务备份已清理，发布记录保留。' : '旧版本备份已保留，可继续查看执行记录。' }}</p></div></div>
      <p v-else-if="reviewRequired" class="warning" role="status">请先核对数据库实际状态及备份表。结案不会重复执行原操作。</p>
      <p v-else-if="task.status === 'cancelled'" class="muted" role="status">{{ taskStatusHint(task) }}</p>
      <p v-else-if="!progress.running && !['scheduled', 'queued'].includes(task.status)" class="warning" role="status">{{ progress.title }}。请查看下方记录，必要时核对远端状态。</p>
      <section v-if="database" class="task-database" aria-label="数据库变更">
        <div class="transfer-heading"><strong>数据库变更 · {{ database.connectionName }} · {{ database.database ? database.database + " / " : "" }}{{ database.schema }}<span v-if="database.production" class="badge production-badge">生产库</span></strong><span :class="['badge', databaseBadge]">{{ databaseStatus }}</span></div>
        <dl><dt>执行时机</dt><dd>{{ task.kind === 'database' ? '按计划时间独立执行' : database.phase === 'before' ? '应用切换前' : '健康检查通过后' }}</dd><dt>语句</dt><dd>已执行 {{ database.executed }} / {{ database.statements }} 条{{ database.hasRollback ? '，附回滚脚本' : '' }}</dd><dt>备份表</dt><dd><template v-if="database.backups?.length"><span v-for="b in database.backups" :key="b.backup" class="cell-line"><code>{{ b.backup }}</code> ← {{ b.table }}（{{ b.rows.toLocaleString('zh-CN') }} 行）</span><span v-if="database.backupsDroppedAt" class="muted">已于 {{ time(database.backupsDroppedAt) }} 删除，不能再恢复数据</span></template><span v-else>{{ database.noBackup ? '提交者选择不备份' : '尚未创建' }}</span></dd><template v-if="database.restoreStatus"><dt>恢复</dt><dd>{{ { running: '正在恢复…', succeeded: '已恢复', failed: '恢复失败' }[database.restoreStatus] || database.restoreStatus }}<span v-if="database.restoredAt">（{{ time(database.restoredAt) }}）</span></dd></template></dl>
        <p v-if="database.error" class="inline-error">{{ database.error }}</p>
        <div v-if="reviewRequired" class="task-database-actions">
          <button v-if="canResolveDatabase" class="secondary" type="button" :disabled="busy || ['scheduled', 'queued', 'running'].includes(task.status)" @click="emit('resolveDatabase', task)">人工核对后结案</button>
          <span v-else>请由有权限的任务发起人或超级管理员核对后结案</span>
        </div>
        <div v-else-if="canRestoreDatabase || canDropDatabaseBackups" class="task-database-actions"><button v-if="canRestoreDatabase" type="button" class="secondary" :disabled="busy" @click="emit('restoreDatabase', task)">恢复数据库</button><button v-if="canDropDatabaseBackups" type="button" class="text-button user-delete" :disabled="busy" @click="emit('dropDatabaseBackups', task)">删除备份表</button></div>
      </section>
      <dl class="task-meta"><dt>{{ ['running', 'queued'].includes(task.status) ? '已持续' : '总耗时' }}</dt><dd>{{ taskDuration(task, taskNow) }}</dd><template v-if="['site', 'jar'].includes(task.kind)"><dt>等待耗时</dt><dd>{{ taskWaitingDuration(task, taskNow) }}</dd><dt>执行耗时</dt><dd>{{ taskExecutionDuration(task, taskNow) }}</dd><dt>执行开始</dt><dd>{{ taskStarted(task) ? time(taskStarted(task)!) : '尚未开始或未记录' }}</dd></template><dt>提交时间</dt><dd>{{ time(task.created) }}</dd><dt v-if="task.finished">结束时间</dt><dd v-if="task.finished">{{ time(task.finished) }}</dd><dt>{{ task.kind === 'database' ? '数据库连接' : '服务器' }}</dt><dd>{{ task.kind === 'database' ? database?.connectionName : task.serverName }}</dd><dt>操作人</dt><dd>{{ task.actorName || task.actor }}</dd><dt>{{ task.kind === 'database' ? '备份方式' : '备份位置' }}</dt><dd><code>{{ task.kind === 'database' ? '同库内备份表，详见数据库变更记录' : task.backupDeletedAt ? '已清理：' + task.backupPath : task.backupPath || (['script', 'compose', 'container', 'cleanup'].includes(task.kind) ? '详见执行日志' : '尚未创建') }}</code></dd><dt>结果验证</dt><dd>{{ task.kind === 'database' ? 'SQL 执行结果与备份记录' : task.kind === 'cleanup' ? '资源身份、引用与删除结果复核' : task.kind === 'container' ? containerResult.health : task.kind === 'script' ? '脚本退出码' : '文件 / 容器状态检查' }}</dd></dl>
      <div class="task-events"><div v-for="(event, i) in events" :key="i"><time>{{ time(event.at) }}</time><p>{{ event.message }}</p></div></div>
      <div class="modal-footer"><button v-if="task.kind !== 'database' && ['failed', 'partial', 'expired', 'interrupted', 'rolled_back'].includes(task.status)" class="secondary" @click="emit('ask', task)">分析原因</button><button v-if="canWrite && ['script', 'compose', 'container', 'cleanup'].includes(task.kind) && task.status === 'interrupted'" class="secondary" :disabled="busy" @click="emit('resolveRemote', task)">已人工核对远端，结束记录</button><button v-if="task.backupPath && !task.backupDeletedAt" class="secondary" :disabled="busy" @click="emit('inspect', task)">只读核对远端</button><button v-if="canWrite && task.kind !== 'rollback' && ['succeeded', 'partial', 'interrupted'].includes(task.status) && task.backupPath && !task.backupDeletedAt" class="primary" :disabled="busy" @click="emit('rollback', task)">恢复发布前版本</button></div>
    </section>
  </SpringModal>
</template>

<style scoped>
/* 传输详情 */
.task-transfer{padding:12px 16px;background:var(--surface-2);border:1px solid var(--border);border-radius:var(--radius);margin-bottom:16px}
.transfer-heading{display:flex;align-items:center;justify-content:space-between;gap:12px;font-size:13px}
.transfer-heading strong{font-weight:500}
/* 仅传输数字使用正文色，数据库状态徽标保留自身的语义配色。 */
.task-transfer .transfer-heading>span{color:var(--text-1);font-variant-numeric:tabular-nums;font-size:14px;font-weight:600}
.task-transfer progress{width:100%;height:4px;border:0;border-radius:var(--radius);overflow:hidden;display:block;margin:8px 0 12px;accent-color:var(--accent)}
.task-transfer progress::-webkit-progress-bar{background:var(--surface-3);border-radius:var(--radius)}
.task-transfer progress::-webkit-progress-value{background:var(--accent);border-radius:var(--radius)}
.transfer-stats{display:flex;gap:12px 24px;flex-wrap:wrap;font-size:12px;color:var(--muted);font-variant-numeric:tabular-nums}
.transfer-stats strong{color:var(--ink);font-weight:500}
.task-transfer p{font-size:12px;color:var(--muted);margin:8px 0 0}

/* 数据库变更 */
.task-database{padding:12px 16px;background:var(--surface-2);border:1px solid var(--border);border-radius:var(--radius);margin-bottom:16px}
.task-database .transfer-heading strong{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.task-database dl{display:grid;grid-template-columns:72px minmax(0,1fr);gap:6px 12px;margin:10px 0 0;font-size:12px}
.task-database dt{color:var(--muted)}
.task-database .cell-line{display:block}
.task-database p{margin:8px 0 0}
.task-database-actions{display:flex;align-items:center;gap:12px;margin-top:10px}

.task-site-identity{margin:4px 0 0;font-size:12px;color:var(--muted);overflow-wrap:anywhere}

/* 阶段进度 */
.task-progress-heading{display:flex;justify-content:space-between;gap:12px;margin:0 0 8px;font-size:12px}
.task-progress-heading strong{font-weight:500}
.task-progress-heading span{color:var(--muted);font-variant-numeric:tabular-nums}
.task-progress-track{height:4px;border-radius:var(--radius);overflow:hidden;background:var(--surface-3)}
.task-progress-fill{height:100%;background:var(--ok);transform:scaleX(0);transform-origin:left center}
.task-progress-fill.stopped{background:var(--warn)}
.task-stages{list-style:none;display:flex;margin:16px 0 8px;padding:0;gap:8px}
.task-stages li{flex:1;display:flex;align-items:center;flex-direction:column;gap:4px;text-align:center;color:var(--text-3);font-size:12px}
.task-stages small{font-size:12px;color:var(--text-4)}
.task-step-mark{width:24px;height:24px;border:1px solid var(--border-strong);border-radius:50%;display:flex;align-items:center;justify-content:center;background:var(--surface);font-size:12px;font-variant-numeric:tabular-nums}
.task-step-mark svg{width:16px;height:16px}
.task-step-mark path,.task-completion path{fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}
.done{color:var(--ok)!important}
.done .task-step-mark{border-color:var(--ok);background:var(--ok-bg)}
.active{color:var(--accent)!important}
.active .task-step-mark{border-color:var(--accent);position:relative}
/* 运行中阶段的旋转细环：表示“仍在进行”，属于允许保留的状态动效 */
.active .task-step-mark:after{content:'';position:absolute;inset:-4px;border:1px solid transparent;border-top-color:var(--accent);border-radius:50%;animation:task-ring 1.2s linear infinite}
.task-progress-note{font-size:12px;margin-bottom:16px}
.task-completion{display:flex;align-items:center;gap:12px;background:var(--ok-bg);border-radius:var(--radius);padding:12px 16px;margin-bottom:16px;color:var(--ok)}
.task-completion>svg{width:20px;height:20px;flex-shrink:0}
.task-completion strong{font-size:13px;font-weight:600}
.task-completion p{font-size:12px;color:var(--text-2);margin:2px 0 0}
.task-detail:focus{outline:none}
@keyframes task-ring{to{transform:rotate(360deg)}}
@media(prefers-reduced-motion:reduce){.active .task-step-mark:after{animation:none}}
@media(max-width:600px){.task-stages{gap:4px}.task-step-mark{width:24px;height:24px}}
</style>
