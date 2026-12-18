// 作者：Lethe；创建日期：2026-11-17。
import { reactive } from 'vue'
import { activeFlight } from './releaseFlight'
import type { MyNotification } from './types'

export const presentation = reactive({ account: '', detailTaskId: '', companion: true, companionTaskIds: [] as string[], assistantVisible: true, chatOpen: false, recordIds: [] as string[], desktopForeground: true })
export function taskPresenter(id: string): 'inline' | 'companion' | 'popup' {
  if (presentation.detailTaskId === id || activeFlight.value?.tasks?.some(task => task.id === id)) return 'inline'
  return presentation.companion && presentation.assistantVisible && !presentation.chatOpen && presentation.companionTaskIds.includes(id) ? 'companion' : 'popup'
}
export const notificationKey = (item: MyNotification) => item.source === 'task' && item.taskId ? `task:${item.taskId}:${item.status}` : item.source === 'ai' && item.recordId ? `ai:${item.recordId}:${item.status}` : item.key

// 同源标签页串行领取事件；桌面端交给主进程，覆盖页面、桌宠与系统通知。
export async function claimNotice(key: string, silent = false): Promise<boolean> {
  if (!presentation.account || document.hidden || !presentation.desktopForeground) return false
  if (window.opsdeckAssistant) return window.opsdeckAssistant.command('claim', { key, silent }).catch(() => false)
  const account = presentation.account
  const take = () => {
    if (presentation.account !== account) return false
    const storageKey = `opsdeck-notices:${account}`
    try {
      const entries = JSON.parse(localStorage.getItem(storageKey) || '{}') as Record<string, number>
      if (entries[key]) return false
      const now = Date.now()
      const retained = Object.entries(entries).filter(([, at]) => now - at < 7 * 86400000).slice(-999)
      localStorage.setItem(storageKey, JSON.stringify({ ...Object.fromEntries(retained), [key]: now }))
    } catch { if (fallback.has(`${account}:${key}`)) return false; fallback.add(`${account}:${key}`) }
    return true
  }
  return navigator.locks ? navigator.locks.request(`opsdeck-notices:${account}`, take) : take()
}
const fallback = new Set<string>()
export function noticeSound() { window.dispatchEvent(new Event('opsdeck:notice-sound')) }
