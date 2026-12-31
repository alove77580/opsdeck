import type { ObjectDirective } from 'vue'
import { isReduced } from './motion'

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
