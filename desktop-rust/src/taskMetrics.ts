// 作者：Lethe；创建日期：2026-10-21。
import { onUnmounted, ref, watch } from 'vue'
import type { Task } from './types'
import { isBackgroundInactive, onBackgroundActivityChange } from './backgroundActivity'

// 全局共享单个 1 秒时钟并在页面隐藏或无活跃任务订阅时暂停，避免多个视图各自创建独立 setInterval 持续触发响应式更新。
const sharedNow = ref(Date.now())
const subscribers = new Set<() => boolean>()
let sharedTimer: ReturnType<typeof setInterval> | undefined
let offActivity: (() => void) | undefined
function syncClock() {
  clearInterval(sharedTimer)
  sharedTimer = undefined
  if (isBackgroundInactive()) return
  let anyActive = false
  for (const check of subscribers) { if (check()) { anyActive = true; break } }
  if (!anyActive) return
  sharedNow.value = Date.now()
  sharedTimer = setInterval(() => { sharedNow.value = Date.now() }, 1000)
}
export function useTaskClock(active?: () => boolean) {
  const check = active || (() => true)
  if (subscribers.size === 0) offActivity = onBackgroundActivityChange(syncClock)
  subscribers.add(check)
  const unwatch = active ? watch(active, syncClock, { immediate: true }) : undefined
  if (!active) syncClock()
  onUnmounted(() => {
    unwatch?.()
    subscribers.delete(check)
    if (subscribers.size === 0) {
      clearInterval(sharedTimer)
      sharedTimer = undefined
      offActivity?.(); offActivity = undefined
    } else {
      syncClock()
    }
  })
  return sharedNow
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

export function bytes(value: number) {
  if (!Number.isFinite(value) || value <= 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  const index = Math.min(Math.floor(Math.log(value) / Math.log(1024)), units.length - 1)
  return `${(value / 1024 ** index).toFixed(index ? 1 : 0)} ${units[index]}`
}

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
