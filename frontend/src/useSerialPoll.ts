// 作者：Lethe；创建日期：2026-11-30。
import { onMounted, onScopeDispose } from 'vue'
import { isBackgroundInactive, onBackgroundActivityChange } from './backgroundActivity'

// 所有轮询共用串行调度：请求完成后再计时，切回页面立即刷新，退出作用域取消在途读取。
export function useSerialPoll(run: (signal: AbortSignal) => Promise<void>, delay: () => number) {
  let timer: ReturnType<typeof setTimeout> | undefined
  let controller: AbortController | undefined
  let stopped = false
  let running = false
  let again = false
  let offActivity: (() => void) | undefined
  async function refresh() {
    clearTimeout(timer)
    if (stopped || isBackgroundInactive()) return
    if (running) { again = true; return }
    running = true; const request = new AbortController(); controller = request
    const timeout = setTimeout(() => request.abort(), 30000)
    try { await run(request.signal) } catch { /* 各业务保留上次成功数据，下一轮自动重试。 */ }
    finally {
      clearTimeout(timeout); controller = undefined; running = false
      const immediate = again; again = false
      if (!stopped && !isBackgroundInactive()) timer = setTimeout(() => { void refresh() }, immediate ? 0 : delay())
    }
  }
  function activity() {
    if (isBackgroundInactive()) { clearTimeout(timer); again = false; controller?.abort() }
    else void refresh()
  }
  onMounted(() => { offActivity = onBackgroundActivityChange(activity); activity() })
  onScopeDispose(() => { stopped = true; clearTimeout(timer); controller?.abort(); offActivity?.() })
  return refresh
}
