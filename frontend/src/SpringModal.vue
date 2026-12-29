<script setup lang="ts">
// 作者：Lethe；创建日期：2026-10-13。
// 统一全部弹窗的进出场、Esc 关闭、焦点落点与归还。
// 改前三种弹窗各有一套行为（无动画 / CSS 过渡 / 组件内 GSAP），手感和键盘可用性不一致。
import { onBeforeUnmount, onMounted } from 'vue'
import { gsap } from 'gsap'
import { EASE, isReduced } from './motion'

const props = defineProps<{ open: boolean; locked?: boolean; priority?: boolean }>()
const emit = defineEmits<{ close: []; closed: [] }>()
let restore: HTMLElement | null = null
const animations = new Map<Element, gsap.core.Timeline>()
const compositorAnimations = new Map<Element, Animation[]>()
const reducedQuery = window.matchMedia('(prefers-reduced-motion: reduce)')

function finishAnimations() {
  if (document.hidden || isReduced()) animations.forEach(timeline => timeline.progress(1))
  if (document.hidden || isReduced()) compositorAnimations.forEach(items => items.forEach(animation => animation.finish()))
}
onMounted(() => {
  document.addEventListener('visibilitychange', finishAnimations)
  reducedQuery.addEventListener('change', finishAnimations)
  window.addEventListener('opsdeck:performance-mode', finishAnimations)
})
onBeforeUnmount(() => {
  animations.forEach(timeline => timeline.kill())
  animations.clear()
  compositorAnimations.forEach(items => items.forEach(animation => animation.cancel()))
  compositorAnimations.clear()
  document.removeEventListener('visibilitychange', finishAnimations)
  reducedQuery.removeEventListener('change', finishAnimations)
  window.removeEventListener('opsdeck:performance-mode', finishAnimations)
})

function stop(element: Element) {
  animations.get(element)?.kill()
  animations.delete(element)
  // 中断时保存当前呈现值，让反向动画从此处继续，避免跳回初始位置。
  compositorAnimations.get(element)?.forEach(animation => {
    animation.commitStyles()
    animation.cancel()
  })
  compositorAnimations.delete(element)
}

// 桌面端只采样一次弹簧曲线，transform/opacity 由 Chromium 合成器播放。
function animateGlass(element: Element, panel: HTMLElement | null, entering: boolean, done: () => void) {
  const style = getComputedStyle(document.documentElement)
  const reduced = isReduced() || document.hidden
  const duration = reduced ? 0 : parseFloat(style.getPropertyValue('--glass-duration')) || 360
  const easing = reduced ? 'linear' : style.getPropertyValue('--glass-spring').trim()
  const items: Animation[] = []
  const backdrop = element as HTMLElement
  // 遮罩本身不动画化 opacity，避免形成新的背景采样边界导致子层玻璃闪烁。
  if (panel) items.push(panel.animate([
    { transform: panel.style.transform || (entering && !reduced ? 'translateY(12px) scale(.97)' : 'none'), opacity: panel.style.opacity || (entering ? '0' : '1') },
    { transform: entering || reduced ? 'none' : 'translateY(12px) scale(.97)', opacity: entering ? '1' : '0' },
  ], { duration, easing, fill: 'both' }))
  compositorAnimations.set(element, items)
  Promise.all(items.map(animation => animation.finished)).then(() => {
    if (compositorAnimations.get(element) !== items) return
    compositorAnimations.delete(element)
    items.forEach(animation => animation.cancel())
    backdrop.style.removeProperty('opacity')
    panel?.style.removeProperty('transform')
    panel?.style.removeProperty('opacity')
    done()
  }).catch(() => { /* Vue 取消过渡时由下一次动画接管，不重复执行完成回调。 */ })
}

function panelOf(backdrop: Element) {
  return backdrop.querySelector<HTMLElement>('.modal')
}

function enter(element: Element, done: () => void) {
  stop(element)
  const panel = panelOf(element)
  const motion = !isReduced()
  restore = document.activeElement instanceof HTMLElement ? document.activeElement : null
  // 集中补齐对话框语义与键盘落点，省去在五个弹窗模板里重复声明。
  if (panel) {
    if (!panel.hasAttribute('role')) panel.setAttribute('role', 'dialog')
    panel.setAttribute('aria-modal', 'true')
    if (!panel.hasAttribute('tabindex')) panel.tabIndex = -1
    // 模糊纹理的像素数随 DPI 平方增长；大弹窗只保留材质色与静态噪点。
    const bounds = panel.getBoundingClientRect()
    panel.dataset.glassSolid = String(bounds.width * bounds.height * window.devicePixelRatio ** 2 > 1_800_000)
  }
  if (document.documentElement.dataset.glass === 'true') {
    animateGlass(element, panel, true, done)
    panel?.focus({ preventScroll: true })
    return
  }
  const timeline = gsap.timeline({ onComplete: () => { animations.delete(element); done() } })
  animations.set(element, timeline)
  // 2026-11-03：去掉缩放回弹，只做 120ms 淡入与 4px 位移，弹窗出现应当“稳”而不是“弹”。
  timeline.fromTo(
    element,
    { opacity: 0 },
    { opacity: 1, duration: motion ? 0.12 : 0, ease: EASE.out, clearProps: 'opacity' },
  )
  if (panel) timeline.fromTo(
    panel,
    { opacity: 0, y: motion ? 4 : 0 },
    { opacity: 1, y: 0, duration: motion ? 0.12 : 0, ease: EASE.out, clearProps: 'opacity,transform' },
    0,
  )
  panel?.focus({ preventScroll: true })
}

function leave(element: Element, done: () => void) {
  stop(element)
  const panel = panelOf(element)
  const motion = !isReduced()
  if (document.documentElement.dataset.glass === 'true') {
    animateGlass(element, panel, false, done)
    return
  }
  // 退场不过冲：关闭时再弹一下会被读成“没关掉”。
  const timeline = gsap.timeline({ onComplete: () => { animations.delete(element); done() } })
  animations.set(element, timeline)
  timeline.to(element, { opacity: 0, duration: motion ? 0.1 : 0, ease: EASE.out })
  if (panel) timeline.to(panel, { opacity: 0, duration: motion ? 0.1 : 0, ease: EASE.out }, 0)
}

// 双层确认窗口中将 Tab 焦点留在当前对话框，避免误触背景页面。
function trapFocus(event: KeyboardEvent) {
  if (event.key !== 'Tab') return
  const panel = panelOf(event.currentTarget as Element)
  if (!panel) return
  const items = [...panel.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), a[href], [tabindex="0"]')].filter(item => item.offsetParent !== null)
  const first = items[0]
  const last = items[items.length - 1]
  if (!first) { event.preventDefault(); panel.focus(); return }
  if (event.shiftKey && (document.activeElement === first || document.activeElement === panel)) { event.preventDefault(); last?.focus() }
  else if (!event.shiftKey && (document.activeElement === last || document.activeElement === panel)) { event.preventDefault(); first.focus() }
}

function afterLeave() {
  restore?.focus({ preventScroll: true })
  restore = null
  emit('closed')
}

// 执行中锁定：避免点击遮罩或 Esc 打断正在提交的操作。
function dismiss() {
  if (!props.locked) emit('close')
}
</script>

<template>
  <Transition appear :css="false" @enter="enter" @leave="leave" @enter-cancelled="stop" @leave-cancelled="stop" @after-leave="afterLeave">
    <div v-if="open" class="modal-backdrop" :class="{ 'priority-modal': priority }" @click.self="dismiss" @keydown.esc.stop="dismiss" @keydown="trapFocus">
      <slot />
    </div>
  </Transition>
</template>
