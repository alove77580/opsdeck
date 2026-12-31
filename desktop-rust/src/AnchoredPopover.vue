<script setup lang="ts">
const props = defineProps<{ anchor?: HTMLElement | null }>()
const layers = new WeakMap<HTMLElement, string>()
function prepare(element: Element) {
  if (!(element instanceof HTMLElement)) return
  if (!layers.has(element)) layers.set(element, element.style.willChange)
  element.style.willChange = 'transform, opacity, filter'
}
function release(element: Element) {
  if (!(element instanceof HTMLElement) || !layers.has(element)) return
  element.style.willChange = layers.get(element)!
  layers.delete(element)
}
function locateOrigin(element: Element) {
  if (!(element instanceof HTMLElement)) return
  const anchor = props.anchor || element.previousElementSibling
  if (!(anchor instanceof HTMLElement)) return
  const source = anchor.getBoundingClientRect()
  const panel = element.getBoundingClientRect()
  const style = getComputedStyle(element)
  const matrix = new DOMMatrixReadOnly(style.transform === 'none' ? undefined : style.transform)
  const [originX, originY] = style.transformOrigin.split(' ').map(Number.parseFloat)
  // Undo our scale mathematically so measuring never toggles layout styles.
  const left = panel.left - originX * (1 - matrix.a) - matrix.e
  const top = panel.top - originY * (1 - matrix.d) - matrix.f
  element.style.transformOrigin = `${source.left + source.width / 2 - left}px ${source.top + source.height / 2 - top}px`
}
</script>
<template>
  <Transition name="anchored-pop"
    @before-enter="prepare" @enter="locateOrigin" @after-enter="release" @enter-cancelled="release"
    @before-leave="prepare" @after-leave="release" @leave-cancelled="release"><slot /></Transition>
</template>
<style>
.anchored-pop-enter-active {
  transition: transform 480ms cubic-bezier(.2,.85,.22,1.08), opacity 240ms ease, filter 320ms ease;
}
.anchored-pop-leave-active {
  pointer-events: none;
  transition: transform 300ms cubic-bezier(.4,0,.6,1), opacity 240ms ease, filter 280ms ease;
}
.anchored-pop-enter-from, .anchored-pop-leave-to {
  opacity: 0;
  transform: scale(.22,.12);
  filter: blur(3px);
}
@media (prefers-reduced-motion: reduce) {
  .anchored-pop-enter-active, .anchored-pop-leave-active { transition: none !important; }
}
html.perf-mode .anchored-pop-enter-active,
html.perf-mode .anchored-pop-leave-active { transition: none !important; }
</style>
