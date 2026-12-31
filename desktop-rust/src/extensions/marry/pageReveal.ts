// 作者：Lethe；创建日期：2026-12-31。
// 按需懒加载的页面切换轻浮现扩展（启用 page-reveal-v1 时挂载，停用时立即清理）。
import type { ObjectDirective } from 'vue'
import { isReduced } from '../../motion'

const animations = new WeakMap<HTMLElement, Animation>()

function reveal(element: HTMLElement) {
  animations.get(element)?.cancel()
  if (isReduced()) return
  const animation = element.animate([
    { opacity: .35, transform: 'translateY(10px)' },
    { opacity: 1, transform: 'translateY(0)' },
  ], { duration: 420, easing: 'cubic-bezier(.2,.75,.25,1)' })
  animations.set(element, animation)
  const release = () => {
    if (animations.get(element) === animation) animations.delete(element)
  }
  animation.onfinish = release
  animation.oncancel = release
}

// Animate the existing page so route changes preserve editors and terminal state.
export const vPageReveal: ObjectDirective<HTMLElement, string> = {
  mounted: reveal,
  updated(element, binding) {
    if (binding.value !== binding.oldValue) reveal(element)
  },
  beforeUnmount(element) { animations.get(element)?.cancel() },
}

// 非侵入式监听：不修改 App.vue，仅在启用 page-reveal-v1 扩展时监听路由变更触发轻过渡。
export function installPageRevealObserver(): () => void {
  if (typeof window === 'undefined') return () => {}
  const trigger = () => {
    const pane = document.querySelector<HTMLElement>('.rust-business .primary-pane')
    if (pane && pane.offsetParent !== null) reveal(pane)
  }
  window.addEventListener('hashchange', trigger)
  window.addEventListener('popstate', trigger)
  return () => {
    window.removeEventListener('hashchange', trigger)
    window.removeEventListener('popstate', trigger)
    const pane = document.querySelector<HTMLElement>('.rust-business .primary-pane')
    if (pane) animations.get(pane)?.cancel()
  }
}
