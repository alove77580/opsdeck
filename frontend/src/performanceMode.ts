// 作者：Lethe；创建日期：2026-11-12。
// 性能模式：按设备保存，关闭全站动画与 3D 特效，3D 视图只渲染静帧。
// 桌面端会通过 opsdeck:performance-mode 事件统一下发，此时网页端开关只读，避免两处设置互相覆盖。
import { readonly, ref } from 'vue'

const KEY = 'opsdeck.performanceMode'
const MANAGED_KEY = 'opsdeck.performanceMode.managed'
const EVENT = 'opsdeck:performance-mode'

function read(key: string) {
  try { return localStorage.getItem(key) } catch { return null }
}
function write(key: string, value: string | null) {
  try { if (value === null) localStorage.removeItem(key); else localStorage.setItem(key, value) } catch { /* 隐私模式等场景无法持久化时，仅本次页面生效。 */ }
}

const enabled = ref(read(KEY) === '1')
const managed = ref(read(MANAGED_KEY) === 'desktop')
const listeners = new Set<(value: boolean) => void>()

function apply(value: boolean) {
  const changed = enabled.value !== value
  enabled.value = value
  if (typeof document !== 'undefined') document.documentElement.classList.toggle('perf-mode', value)
  if (changed) listeners.forEach(listener => listener(value))
}

/** 当前是否处于性能模式（含桌面端下发）。 */
export const performanceMode = readonly(enabled)
/** 是否由桌面端统一控制；为真时网页端开关只读。 */
export const performanceManaged = readonly(managed)
export function isPerformanceMode() { return enabled.value }

/** 网页端用户切换；桌面端控制时忽略，避免与桌面设置冲突。 */
export function setPerformanceMode(value: boolean) {
  if (managed.value) return
  write(KEY, value ? '1' : '0')
  apply(value)
}

/** 订阅变化，返回取消订阅函数；3D 视图据此在静帧与动画之间切换。 */
export function onPerformanceModeChange(listener: (value: boolean) => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

if (typeof window !== 'undefined') {
  apply(enabled.value)
  // 其他标签页切换后同步，保证同一设备上表现一致。
  window.addEventListener('storage', event => {
    if (event.key === KEY) apply(event.newValue === '1')
    if (event.key === MANAGED_KEY) managed.value = event.newValue === 'desktop'
  })
  // 桌面端注入：{ enabled: boolean, managed: boolean }。
  window.addEventListener(EVENT, event => {
    const detail = (event as CustomEvent<{ enabled?: unknown; managed?: unknown }>).detail
    if (!detail || typeof detail.enabled !== 'boolean') return
    managed.value = detail.managed === true
    write(MANAGED_KEY, managed.value ? 'desktop' : null)
    write(KEY, detail.enabled ? '1' : '0')
    apply(detail.enabled)
  })
}
