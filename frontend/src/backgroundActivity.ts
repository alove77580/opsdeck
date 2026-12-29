// 作者：Lethe；创建日期：2026-12-17。
// 页面可见性与宿主挂起事件共同决定展示层是否需要刷新，不影响服务端任务或宿主通知。
export const BACKGROUND_ACTIVITY_EVENT = 'opsdeck:background-activity'

export function isBackgroundInactive() {
  return document.hidden || document.documentElement.dataset.rustSuspended === 'true'
}

export function onBackgroundActivityChange(listener: () => void) {
  let inactive = isBackgroundInactive()
  const changed = () => {
    const next = isBackgroundInactive()
    if (next === inactive) return
    inactive = next
    listener()
  }
  document.addEventListener('visibilitychange', changed)
  window.addEventListener(BACKGROUND_ACTIVITY_EVENT, changed)
  return () => {
    document.removeEventListener('visibilitychange', changed)
    window.removeEventListener(BACKGROUND_ACTIVITY_EVENT, changed)
  }
}
