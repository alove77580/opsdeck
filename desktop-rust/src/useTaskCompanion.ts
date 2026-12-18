// 作者：Lethe；创建日期：2026-10-29。
import { onScopeDispose, ref, watch, type Ref } from 'vue'
import { claimNotice, taskPresenter, noticeSound, presentation } from './notificationPresentation'
import { changedCompanionTask, companionCue, type CompanionCue } from './taskCompanion'
import type { Task, User } from './types'

export function useTaskCompanion(user: Ref<User | null>, serverId: Ref<string>, tasks: Ref<Task[]>, loaded: Ref<boolean>) {
  const enabled = ref(true)
  const cue = ref<CompanionCue | null>(null)
  let epoch = 0
  let previous: Map<string, string> | null = null
  let timer: ReturnType<typeof setTimeout> | undefined
  const dismiss = () => { clearTimeout(timer); cue.value = null }
  const storageKey = () => `autoship-companion:${user.value?.id || ''}`
  watch([() => user.value?.id, serverId], () => {
    epoch++; dismiss(); previous = null
    try { enabled.value = localStorage.getItem(storageKey()) !== '0' } catch { enabled.value = true }
  }, { immediate: true, flush: 'sync' })
  watch(enabled, value => {
    dismiss()
    try { if (user.value) localStorage.setItem(storageKey(), value ? '1' : '0') } catch { /* 存储不可用时仅本次会话生效。 */ }
  })
  watch([tasks, serverId, () => user.value?.id, loaded], async () => {
    const token = ++epoch
    if (!loaded.value || !user.value) { previous = null; dismiss(); return }
    const mine = tasks.value.filter(task => task.serverId === serverId.value &&
      (task.actorId ? task.actorId === user.value?.id : task.actor === user.value?.username))
    const previousBefore = previous
    const next = changedCompanionTask(mine.filter(task => taskPresenter(task.id) === 'companion'), previous)
    previous = new Map(mine.map(task => [task.id, task.status]))
    // 多任务同时变化时保留最高优先级的一项，详情仍可在发布记录中查看。
    for (const task of mine) if (previousBefore?.get(task.id) !== task.status && taskPresenter(task.id) === 'inline') void claimNotice('task:' + task.id + ':' + task.status, true)
    if (next && enabled.value && taskPresenter(next.id) === 'companion' && await claimNotice('task:' + next.id + ':' + next.status)) {
      if (token !== epoch) return
      dismiss(); cue.value = companionCue(next)
      const changed = previousBefore ? mine.filter(task => previousBefore.get(task.id) !== task.status && !['running', 'queued'].includes(task.status) && taskPresenter(task.id) === 'companion') : []
      if (cue.value && changed.length > 1) {
        cue.value = { ...cue.value, title: '小柚 · ' + changed.length + ' 项任务有新结果', message: changed.filter(task => ['failed', 'partial', 'expired', 'interrupted', 'rolled_back'].includes(task.status)).length + ' 项需要关注。' + cue.value.message }
        await Promise.all(changed.map(task => claimNotice('task:' + task.id + ':' + task.status)))
      }
      if (token !== epoch) return
      if (!['queued', 'running'].includes(next.status)) noticeSound()
      timer = setTimeout(dismiss, ['running', 'queued'].includes(next.status) ? 10000 : 18000)
    } else if (cue.value) {
      // 同一任务只更新当前提示里的阶段文案，不重置计时，也不重新弹出已关闭提示。
      const current = mine.find(task => task.id === cue.value?.taskId)
      cue.value = current && taskPresenter(current.id) === 'companion' ? companionCue(current) : null
    }
  }, { immediate: true })
  watch(() => [presentation.detailTaskId, presentation.assistantVisible, presentation.chatOpen, presentation.desktopForeground], () => { if (cue.value && (taskPresenter(cue.value.taskId) !== 'companion' || !presentation.desktopForeground)) dismiss() })
  const visibility = () => { if (document.hidden) dismiss() }
  document.addEventListener('visibilitychange', visibility)
  onScopeDispose(() => { dismiss(); epoch++; document.removeEventListener('visibilitychange', visibility) })
  return { enabled, cue, dismiss }
}
