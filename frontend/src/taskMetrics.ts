// 作者：Lethe；创建日期：2026-10-21。
import { onMounted, onUnmounted, ref, watch } from 'vue'
import type { Task } from './types'

export function useTaskClock(active: () => boolean) {
  const now = ref(Date.now())
  let timer: ReturnType<typeof setInterval> | undefined
  function sync() {
    clearInterval(timer); timer = undefined
    if (!document.hidden && active()) {
      now.value = Date.now()
      timer = setInterval(() => { now.value = Date.now() }, 1000)
    }
  }
  let unwatch: (() => void) | undefined
  onMounted(() => { unwatch = watch(active, sync, { immediate: true }); document.addEventListener('visibilitychange', sync) })
  onUnmounted(() => { unwatch?.(); clearInterval(timer); document.removeEventListener('visibilitychange', sync) })
  return now
}

export function duration(seconds: number) {
  if (!Number.isFinite(seconds)) return '—'
  const value = Math.max(0, Math.floor(seconds))
  const hours = Math.floor(value / 3600)
  const minutes = Math.floor(value % 3600 / 60)
  return `${hours ? hours + ' 小时 ' : ''}${hours || minutes ? minutes + ' 分 ' : ''}${value % 60} 秒`
}

export function taskDuration(task: Task, now: number) {
 if (task.status === 'scheduled') return '尚未开始'
  // 历史中断任务可能没有结束时间，停止在最后已知记录，不能一直虚增耗时。
  const end = task.finished || (!['running', 'queued'].includes(task.status) ? task.events.at(-1)?.at || task.created : undefined)
  return duration(((end ? Date.parse(end) : now) - Date.parse(task.scheduledFor || task.created)) / 1000)
}

export { bytes } from './format'

export function taskStarted(task: Task) {
  return task.started || task.events.find(e => /^(已轮到本任务|已获得执行名额)/.test(e.message))?.at
}
export function taskWaitingDuration(task: Task, now: number) {
 if (task.status === 'scheduled') return '等待计划时间'
  const end = taskStarted(task) || task.finished || (!['running', 'queued'].includes(task.status) ? task.events.at(-1)?.at || task.created : undefined)
  return duration(((end ? Date.parse(end) : now) - Date.parse(task.scheduledFor || task.created)) / 1000)
}
export function taskExecutionDuration(task: Task, now: number) {
  const start = taskStarted(task)
  if (!start) return ['scheduled', 'queued', 'cancelled', 'expired'].includes(task.status) ? '尚未开始' : '未记录'
  const end = task.finished || (!['running', 'queued'].includes(task.status) ? task.events.at(-1)?.at || start : undefined)
  return duration(((end ? Date.parse(end) : now) - Date.parse(start)) / 1000)
}
