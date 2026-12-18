// 作者：Lethe；创建日期：2026-12-12。
import { tick } from './engine'
let running = false
async function poll() { if (running) return; running = true; try { await tick() } catch { /* 网络恢复后按配置周期重试。 */ } finally { running = false } }
void poll()
setInterval(poll, 30000)
