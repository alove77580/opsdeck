// 作者：Lethe；创建日期：2026-12-31。
// 持续装饰动画由同一时钟推进，避免高刷屏每帧重画透明窗口；短时交互动画不接管。
import { isBackgroundInactive, onBackgroundActivityChange } from '../../backgroundActivity'
import { isPerformanceMode, onPerformanceModeChange } from '../../performanceMode'
import { onSeasonalFrame, seasonalFrame } from '../../seasonalRendering'

export function installDecorativeAnimationClock(): () => void {
  const root = document.querySelector('.rust-desktop')
  if (!root) return () => {}
  const owned = new Map<Animation, { time: number; at: number }>()
  const reduced = matchMedia('(prefers-reduced-motion: reduce)')
  let timer = 0
  let frame = 0
  let dirty = true
  let scannedAt = 0
  let disposed = false

  const inactive = () => isBackgroundInactive() || isPerformanceMode() || reduced.matches
  const targetOf = (animation: Animation) => (animation.effect as KeyframeEffect | null)?.target
  const eligible = (animation: Animation) => {
    const target = targetOf(animation)
    return target instanceof Element && root.contains(target)
      && !target.closest('.seasonal-ornament:not(.is-animated)')
  }
  function cancelScheduled() {
    clearTimeout(timer)
    cancelAnimationFrame(frame)
    timer = frame = 0
  }
  function scan(now: number) {
    const current = new Set(document.getAnimations())
    for (const animation of owned.keys()) {
      if (!current.has(animation)) owned.delete(animation)
    }
    for (const animation of current) {
      if (!/^(ornament-|bar-star-|sidebar-)/.test((animation as CSSAnimation).animationName || '')
        || owned.has(animation) || !eligible(animation) || animation.playState !== 'running') continue
      const time = typeof animation.currentTime === 'number' ? animation.currentTime : 0
      animation.pause()
      animation.currentTime = time
      owned.set(animation, { time, at: now })
    }
    dirty = false
    scannedAt = now
  }
  function draw(now: number) {
    if (disposed || inactive()) return
    if (dirty || now - scannedAt >= 500) scan(now)
    for (const [animation, state] of owned) {
      if (eligible(animation)) {
        state.time += Math.min(100, now - state.at) * animation.playbackRate
        animation.currentTime = state.time
      }
      state.at = now
    }
  }
  function schedule(delay = 50) {
    cancelScheduled()
    if (disposed || inactive()) return
    timer = window.setTimeout(() => {
      timer = 0
      frame = requestAnimationFrame(now => {
        frame = 0
        draw(now)
        if (owned.size) schedule()
      })
    }, delay)
  }
  const changed = () => { dirty = true; schedule(0) }
  const activity = () => {
    const now = performance.now()
    owned.forEach(state => { state.at = now })
    changed()
  }
  const stopSource = onSeasonalFrame(canvas => {
    if (!root.contains(canvas) || inactive()) return
    if (seasonalFrame(canvas)?.active) {
      cancelScheduled()
      draw(performance.now())
      // 有粒子源帧时直接共用该帧；源停止后才启用独立时钟。
      if (owned.size) schedule(75)
    } else schedule()
  })
  const stopActivity = onBackgroundActivityChange(activity)
  const stopPerformance = onPerformanceModeChange(activity)
  const observer = new MutationObserver(changed)
  observer.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] })
  document.addEventListener('animationstart', changed, true)
  reduced.addEventListener('change', activity)
  changed()
  return () => {
    disposed = true
    cancelScheduled()
    observer.disconnect()
    document.removeEventListener('animationstart', changed, true)
    reduced.removeEventListener('change', activity)
    stopSource()
    stopActivity()
    stopPerformance()
    owned.forEach((_state, animation) => {
      if (targetOf(animation) instanceof Element && animation.playState === 'paused') animation.play()
    })
    owned.clear()
  }
}
