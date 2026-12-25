// 作者：Lethe；创建日期：2026-12-12。
import { invoke, tick } from './engine'

let running = false
let startupFloatHandled = false

// 客户端每次启动时若悬浮窗开关已开启，自动拉起一次悬浮窗；失败时不置位以便下轮重试。
async function ensureFloatingOnStartup() {
  if (startupFloatHandled) return
  const state = await invoke('ready')
  if (state?.floatingEnabled !== true) {
    startupFloatHandled = true
    return
  }
  await invoke('open-window', { window: 'floating' })
  startupFloatHandled = true
}

async function poll() {
  if (running) return
  running = true
  try {
    await ensureFloatingOnStartup()
  } catch {
    // 启动初期宿主可能尚未就绪，等待下次轮询重试。
  }
  try {
    await tick()
  } catch {
    /* 网络恢复后按配置周期重试。 */
  } finally {
    running = false
  }
}

void poll()
setInterval(poll, 30000)
