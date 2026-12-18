// 作者：Lethe；创建日期：2026-10-13。
// 全站动效令牌。JS 侧数值必须与 style.css 的 --ease-* / --d-* 保持一致，
// 否则同一次交互中 CSS 过渡与 GSAP 补间会呈现两种手感。
import { gsap } from 'gsap'
import { isPerformanceMode } from './performanceMode'

// 2026-11-03：运维工具不使用过冲与弹性缓动，spring 等名称保留给已有调用，统一映射为普通缓出。
export const EASE = {
  spring: 'power2.out',
  strong: 'power2.out',
  pop: 'power2.out',
  jelly: 'power2.out',
  out: 'power2.out',
} as const

export const DUR = {
  press: 0.08,
  snap: 0.12,
  spring: 0.15,
  stage: 0.2,
} as const

// 仅声明本项目用到的能力，避免依赖 gsap 命名空间类型的导出方式。
export interface SpringContext {
  conditions?: Record<string, boolean>
  add<T extends (...args: unknown[]) => unknown>(func: T): ReturnType<T>
}

export interface Motion {
  reduced: boolean
  // 减少动态效果时不取消动画，而是把时长压到 0，直接呈现最终状态。
  time: (value: number) => number
  // 位移与缩放等“空间类”参数在减少动态效果时取消，淡入淡出保留。
  shift: (value: number) => number
  scale: (value: number) => number
}

// 2026-11-12：性能模式等同于减少动态效果，所有调用方无需单独判断。
export function isReduced() {
  return isPerformanceMode() || (typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches)
}

/**
 * 按系统“减少动态效果”分支运行动效，并在媒体条件变化或组件卸载时自动清理。
 * 返回的 MatchMedia 需在 onUnmounted 中调用 revert()。
 */
export function springMedia(
  scope: Element | null | undefined,
  run: (motion: Motion, context: SpringContext) => void | (() => void),
) {
  const media = gsap.matchMedia()
  media.add(
    { normal: '(prefers-reduced-motion: no-preference)', reduced: '(prefers-reduced-motion: reduce)' },
    context => {
      // 性能模式可随时切换，因此每次取值时实时判断，而不是只在媒体条件变化时计算。
      const system = !!context.conditions?.reduced
      const live = () => system || isPerformanceMode()
      const motion: Motion = {
        get reduced() { return live() },
        time: value => (live() ? 0 : value),
        shift: value => (live() ? 0 : value),
        scale: value => (live() ? 1 : value),
      }
      return run(motion, context as SpringContext)
    },
    scope || undefined,
  )
  return media
}
