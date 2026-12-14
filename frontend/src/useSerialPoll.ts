// 作者：Lethe；创建日期：2026-11-30。
import { onMounted, onScopeDispose } from 'vue'

// 所有轮询共用串行调度：请求完成后再计时，切回页面立即刷新，退出作用域取消在途读取。
export function useSerialPoll(run: (signal: AbortSignal) => Promise<void>, delay: () => number) {
  let timer: ReturnType<typeof setTimeout> | undefined
  let controller: AbortController | undefined
  let stopped = false
  let running = false
  let again = false
  async function refresh() {
    clearTimeout(timer)
    if (stopped) return
    if (running) { again = true; return }
    running = true; const request = new AbortController(); controller = request
    const timeout = setTimeout(() => request.abort(), 30000)
    try { await run(request.signal) } catch { /* 各业务保留上次成功数据，下一轮自动重试。 */ }
    finally {
      clearTimeout(timeout); controller = undefined; running = false
      if (!stopped) { const wait = again ? 0 : delay(); again = false; timer = setTimeout(() => { void refresh() }, wait) }
    }
  }
  function visible() { if (!document.hidden) void refresh() }
  onMounted(() => { document.addEventListener('visibilitychange', visible); void refresh() })
  onScopeDispose(() => { stopped = true; clearTimeout(timer); controller?.abort(); document.removeEventListener('visibilitychange', visible) })
  return refresh
}
