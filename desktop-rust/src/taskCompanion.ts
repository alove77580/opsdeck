// 作者：Lethe；创建日期：2026-10-29。
import type { Task } from './types'
import { taskProgress } from './taskProgress'

export type CompanionCue = { key: string; taskId: string; tone: 'working' | 'success' | 'warning'; title: string; message: string; analyze: boolean }
const active = new Set(['queued', 'running'])
const warnings = new Set(['failed', 'partial', 'expired', 'interrupted', 'rolled_back'])

export function companionCue(task: Task): CompanionCue | null {
  const key = `${task.id}:${task.status}`
  const base = { key, taskId: task.id, analyze: warnings.has(task.status) }
  if (task.status === 'queued') return { ...base, tone: 'working', title: '小柚 · 已进入发射队列', message: `「${task.targetName}」正在等待执行${task.queuePosition ? `，队列位置 ${task.queuePosition}` : ''}，可以先忙别的。` }
  if (task.status === 'running') {
    const progress = taskProgress(task)
    return { ...base, tone: 'working', title: '小柚 · 正在陪你执行', message: `「${task.targetName}」正在${progress.labels[progress.completed] || '等待结果确认'}，点开详情查看实际进度。` }
  }
  if (task.status === 'succeeded' || task.status === 'restored') return { ...base, tone: 'success', title: task.status === 'restored' ? '小柚 · 恢复完成' : '小柚 · 任务完成啦', message: `「${task.targetName}」${task.kind === 'rollback' || task.status === 'restored' ? '已完成恢复' : '已执行成功'}，结果和检查记录都已保存。` }
  if (warnings.has(task.status)) return { ...base, tone: 'warning', title: task.status === 'rolled_back' ? '小柚 · 发布未通过，已恢复旧版' : task.status === 'interrupted' ? '小柚 · 任务需要核对' : '小柚 · 一起看看哪里卡住了', message: `「${task.targetName}」需要关注。可以先看详情，或整理故障上下文后再发给我。` }
  return null
}

// 首次读取只接住进行中的任务；历史终态不庆祝，短任务在两次采样间完成仍提示。
export function changedCompanionTask(tasks: Task[], previous: Map<string, string> | null) {
  return tasks.filter(task => previous ? previous.get(task.id) !== task.status : active.has(task.status))
    .filter(task => companionCue(task))
    .sort((a, b) => Number(warnings.has(b.status)) - Number(warnings.has(a.status)) ||
      Number(!active.has(b.status)) - Number(!active.has(a.status)) ||
      Date.parse(b.finished || b.created) - Date.parse(a.finished || a.created))[0]
}
