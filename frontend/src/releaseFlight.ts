// 作者：Lethe；创建日期：2026-11-16。
import { shallowRef } from 'vue'
import type { Task } from './types'
import { isPerformanceMode } from './performanceMode'
import { productionPrompt } from './productionSafety'
export type Flight = { token: number; kind: string; title: string; task?: Task; tasks?: Task[]; pending: boolean; error: string; x: number; y: number }
export const activeFlight = shallowRef<Flight | null>(null)
let sequence = 0
export async function flightRequest<T extends Task | Task[]>(kind: string, title: string, request: () => Promise<T>): Promise<T> {
  const button = document.activeElement instanceof HTMLElement && document.activeElement.matches('button,input[type="submit"]') ? document.activeElement : null
  const rect = button?.getBoundingClientRect()
  const token = ++sequence
  let buttonAnimation: Animation | undefined
  activeFlight.value = { token, kind, title, pending: true, error: '', x: rect ? rect.x + rect.width / 2 - innerWidth / 2 : 0, y: rect ? rect.y + rect.height / 2 - (innerHeight - 242) : 0 }
  try {
    const pending = request()
    // 请求会同步触发生产确认，确认期间保留原按钮，避免取消后按钮消失。
    try {
      if (!productionPrompt.value && !isPerformanceMode() && !matchMedia('(prefers-reduced-motion: reduce)').matches) buttonAnimation = button?.animate([{ opacity: 1, transform: 'scale(1)' }, { opacity: 0, transform: 'scale(.94)' }], { duration: 180, fill: 'forwards', easing: 'cubic-bezier(.23,1,.32,1)' })
    } catch { /* 视觉效果不可用时仍正常提交发布请求。 */ }
    const result = await pending
    if (activeFlight.value?.token === token) { const tasks: Task[] = Array.isArray(result) ? result : [result as Task]; activeFlight.value = tasks.every(task => task.status === 'scheduled') ? null : { ...activeFlight.value, pending: false, task: tasks[0], tasks } }
    return result
  } catch (error) {
    if (activeFlight.value?.token === token) {
      // 用户取消确认时尚未提交任务，不显示结果待核对的错误动画。
      // 提交失败交给原操作位置反馈，避免火箭错误层与系统提示同时出现。
      activeFlight.value = null
    }
    throw error
  } finally { buttonAnimation?.cancel() }
}
export function syncFlight(tasks: Task[]) {
  const flight = activeFlight.value
  if (!flight?.tasks?.length) return
  const merged = flight.tasks.map(task => tasks.find(value => value.id === task.id) || task)
  const task = merged.find(item => !['succeeded', 'restored', 'cancelled'].includes(item.status)) || merged.at(-1)
  activeFlight.value = { ...flight, tasks: merged, task }
}
let demoTimers: Array<ReturnType<typeof setTimeout>> = []
function clearDemoTimers() {
  for (const timer of demoTimers) clearTimeout(timer)
  demoTimers = []
}
export function dismissFlight() { clearDemoTimers(); activeFlight.value = null }

// 纯本地特效试飞演示：不发起任何后端或服务器请求，完整预览 2.5D 火箭、粒子引擎、灵动发射岛与任务栏进度条。
export function launchDemoFlight() {
  clearDemoTimers()
  const token = ++sequence
  const now = new Date().toISOString()
  const makeTask = (status: Task['status'], messages: string[]): Task => ({
    id: `demo-flight-${token}`,
    kind: 'jar',
    serverId: 'demo',
    serverName: '演示环境',
    target: 'yunduo-demo-service',
    targetName: 'yunduo-demo-service',
    artifactId: '',
    backupPath: '',
    status,
    actor: 'demo',
    created: now,
    started: now,
    events: messages.map(message => ({ at: now, message })),
  })
  activeFlight.value = {
    token,
    kind: 'jar',
    title: '特效试飞演示 · yunduo-demo-service（不触发真实发布）',
    pending: true,
    error: '',
    x: 0,
    y: 120,
  }
  const stages: Array<[number, Task['status'], string[]]> = [
    [350, 'running', ['备份位置：/demo/backup']],
    [1600, 'running', ['备份位置：/demo/backup', '开始备份旧版本']],
    [3400, 'running', ['备份位置：/demo/backup', '开始备份旧版本', '旧 JAR、镜像和容器配置已备份，开始构建独立版本镜像']],
    [5200, 'running', ['备份位置：/demo/backup', '开始备份旧版本', '旧 JAR、镜像和容器配置已备份，开始构建独立版本镜像', '检查容器连续运行及已有 Docker 健康状态']],
    [7000, 'succeeded', ['备份位置：/demo/backup', '开始备份旧版本', '旧 JAR、镜像和容器配置已备份，开始构建独立版本镜像', '检查容器连续运行及已有 Docker 健康状态']],
  ]
  for (const [delay, status, messages] of stages) {
    demoTimers.push(setTimeout(() => {
      if (activeFlight.value?.token !== token) return
      const task = makeTask(status, messages)
      activeFlight.value = { ...activeFlight.value, pending: false, task, tasks: [task] }
    }, delay))
  }
}
