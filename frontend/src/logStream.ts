// 作者：Lethe；创建日期：2026-11-05。
import { limitLogText } from './logBuffer'
type LogStreamOptions = {
  url: () => string
  append: (text: string) => void
  connected: (value: boolean) => void
  active: () => boolean
  ended: () => void
}

// 关闭原连接再限次重连；暂停、离页和账号切换必须同时取消重连计时器。
export function createLogStream(options: LogStreamOptions) {
  let source: EventSource | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let flushTimer: ReturnType<typeof setTimeout> | undefined
  let pending = ''
  let generation = 0
  let retries = 0
  function clear() {
    clearTimeout(flushTimer)
    flushTimer = undefined
    pending = ''
  }
  function flush() {
    const text = pending
    clear()
    if (text && options.active()) options.append(text)
  }
  function append(text: string) {
    // 接收与渲染解耦；高吞吐日志每秒最多触发十次页面更新，待刷队列也有上限。
    pending = limitLogText(pending + text)
    if (pending && flushTimer === undefined) flushTimer = setTimeout(flush, 100)
  }
  function stop() {
    generation++
    clearTimeout(timer)
    timer = undefined
    clear()
    source?.close()
    source = undefined
    options.connected(false)
  }
  function connect(token: number) {
    if (token !== generation || !options.active()) return
    const current = new EventSource(options.url())
    source = current
    const opened = Date.now()
    const valid = () => token === generation && source === current && options.active()
    const reconnect = () => {
      if (!valid()) return
      current.close()
      flush()
      source = undefined
      options.connected(false)
      // 不在 onopen 清零次数，避免连接一打开就结束时无限重连。
      if (retries >= 8) {
        append('\n【日志连接】自动重连已达上限，请手动重新连接。\n')
        options.ended()
        return
      }
      const delay = Math.min(1000 * 2 ** retries++, 15000)
      append(`\n【日志连接】已断开，${delay / 1000} 秒后重新定位容器并重连（${retries}/8）；重连会读取最近 150 行，可能包含重复内容。\n`)
      timer = setTimeout(() => { timer = undefined; connect(token) }, delay)
    }
    current.onopen = () => { if (valid()) options.connected(true) }
    current.onmessage = event => {
      if (!valid()) return
      try {
        const data = JSON.parse(event.data)
        if (typeof data.text === 'string') {
          append(data.text)
          if (Date.now() - opened >= 30000) retries = 0
        }
      } catch { /* 非日志数据不影响后续接收。 */ }
    }
    current.onerror = reconnect
    current.addEventListener('end', reconnect)
  }
  return {
    start() { stop(); retries = 0; connect(generation) },
    stop,
    clear,
  }
}
