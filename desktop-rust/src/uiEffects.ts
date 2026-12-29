// 作者：Lethe；创建日期：2026-12-13。
// 全局交互与微动效工具：主题光波转场、卡片追光委托、液态水银滑块定位、边缘极光事件派发。
import { nextTick, onBeforeUnmount, onMounted, ref, type CSSProperties, type Ref } from 'vue'
import { isPerformanceMode } from './performanceMode'

/** 窗口边缘极光呼吸光带色调类型 */
export type EdgeAuraTone = 'aurora' | 'success' | 'warning' | 'error'

/** 触发全屏边缘极光提示的自定义事件名称 */
export const EDGE_AURA_EVENT = 'yunduo:edge-aura'

/** 边缘极光事件载荷 */
export interface EdgeAuraEventDetail {
  tone: EdgeAuraTone
}

/** 浏览器 View Transition 实例最小类型声明（兼容不同 TS DOM 库版本） */
interface ViewTransitionLike {
  ready: Promise<void>
  finished: Promise<void>
  skipTransition?: () => void
}

type DocumentWithViewTransition = Document & {
  startViewTransition?: (callback: () => void | Promise<void>) => ViewTransitionLike
}

let activeThemeTransition: ViewTransitionLike | null = null
let activeThemeTransitionId = 0

/** 检测用户是否开启系统级减少动态效果偏好 */
function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

/**
 * 派发边缘极光呼吸光带事件。
 * 性能模式或非浏览器环境下自动静默跳过。
 */
export function triggerEdgeAura(tone: EdgeAuraTone = 'aurora'): void {
  if (typeof window === 'undefined' || isPerformanceMode() || prefersReducedMotion()) return
  window.dispatchEvent(
    new CustomEvent<EdgeAuraEventDetail>(EDGE_AURA_EVENT, {
      detail: { tone },
    }),
  )
}

/**
 * 主题切换圆形光波扩散转场。
 * 基于浏览器原生 View Transitions API，从点击坐标向视口最远角平滑扩散；
 * 在不支持该 API、开启性能模式、连续快速点击或偏好减少动效时无缝降级为直接切换，确保状态必然生效。
 */
export function themeWaveTransition(
  event: MouseEvent | PointerEvent | null | undefined,
  applyTheme: () => void,
): void {
  if (typeof document === 'undefined' || typeof window === 'undefined') {
    applyTheme()
    return
  }

  const doc = document as DocumentWithViewTransition
  if (typeof doc.startViewTransition !== 'function' || isPerformanceMode() || prefersReducedMotion()) {
    applyTheme()
    return
  }

  const root = document.documentElement
  // 连续快速点击时直接跳过旧转场并立即应用新主题，避免 WebView2 丢弃回调或动画卡死。
  if (activeThemeTransition) {
    try { activeThemeTransition.skipTransition?.() } catch { /* 忽略已结束的转场 */ }
    activeThemeTransition = null
    activeThemeTransitionId++
    root.classList.remove('theme-wave-active')
    applyTheme()
    return
  }

  const vw = window.innerWidth
  const vh = window.innerHeight
  const hasPoint =
    event != null &&
    Number.isFinite(event.clientX) &&
    Number.isFinite(event.clientY) &&
    (event.clientX !== 0 || event.clientY !== 0)

  const x = hasPoint ? event.clientX : vw / 2
  const y = hasPoint ? event.clientY : vh / 2
  const endRadius = Math.hypot(Math.max(x, vw - x), Math.max(y, vh - y))

  root.style.setProperty('--theme-wave-x', `${x}px`)
  root.style.setProperty('--theme-wave-y', `${y}px`)
  root.style.setProperty('--theme-wave-r', `${endRadius}px`)
  root.classList.add('theme-wave-active')

  const transitionId = ++activeThemeTransitionId
  let applied = false
  const safeApply = () => {
    if (applied || transitionId !== activeThemeTransitionId) return
    applied = true
    applyTheme()
  }

  let transition: ViewTransitionLike
  try {
    transition = doc.startViewTransition(() => {
      safeApply()
    })
  } catch {
    root.classList.remove('theme-wave-active')
    safeApply()
    return
  }
  activeThemeTransition = transition

  transition.ready
    .then(() => {
      if (transitionId !== activeThemeTransitionId) return
      root.animate(
        {
          clipPath: [
            `circle(0px at ${x}px ${y}px)`,
            `circle(${endRadius}px at ${x}px ${y}px)`,
          ],
        },
        {
          duration: 520,
          easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
          pseudoElement: '::view-transition-new(root)',
        },
      )
    })
    .catch(() => {
      // 转场被中断或浏览器不支持 pseudoElement 动画时兜底确保主题已应用
      safeApply()
    })

  transition.finished
    .catch(() => {
      safeApply()
    })
    .finally(() => {
      if (transitionId === activeThemeTransitionId) {
        activeThemeTransition = null
        root.classList.remove('theme-wave-active')
      }
      safeApply()
    })
}

/**
 * 卡片高光已改由纯 CSS :hover 轻量描边实现，避免全局 pointermove 每帧触发大面积遮罩光栅化与 GPU 管道流量暴涨。
 * 保留导出签名以兼容既有调用方。
 */
export function installSpotlightCards(): () => void {
  return () => {}
}

/**
 * 液态水银弹性 Tab 滑块定位 Hook。
 * 自动监听容器尺寸变化，计算当前激活按钮相对于父容器的 left/top/width/height。
 */
export function useMercuryIndicator(
  containerRef: Ref<HTMLElement | null>,
  activeSelector = '[aria-pressed="true"], .active',
): {
  style: Ref<CSSProperties>
  sync: () => void
} {
  const style = ref<CSSProperties>({
    opacity: 0,
    width: '0px',
    height: '0px',
    transform: 'translate3d(0px, 0px, 0px)',
  })

  let observer: ResizeObserver | null = null
  let initialized = false

  const measure = () => {
    const container = containerRef.value
    if (!container) {
      style.value = {
        ...style.value,
        opacity: 0,
      }
      return
    }

    const activeEl = container.querySelector<HTMLElement>(activeSelector)
    if (!activeEl) {
      style.value = {
        ...style.value,
        opacity: 0,
      }
      return
    }

    const containerRect = container.getBoundingClientRect()
    const activeRect = activeEl.getBoundingClientRect()
    const left = activeRect.left - containerRect.left + container.scrollLeft
    const top = activeRect.top - containerRect.top + container.scrollTop
    const width = activeRect.width
    const height = activeRect.height

    if (width <= 0 || height <= 0) {
      style.value = {
        ...style.value,
        opacity: 0,
      }
      return
    }

    const nextStyle: CSSProperties = {
      transform: `translate3d(${left.toFixed(1)}px, ${top.toFixed(1)}px, 0px)`,
      width: `${width.toFixed(1)}px`,
      height: `${height.toFixed(1)}px`,
      opacity: 1,
    }

    // 首次就位跳过位移过渡，避免滑块从左上角 (0, 0) 飞入
    if (!initialized) {
      nextStyle.transition = 'none'
      style.value = nextStyle
      initialized = true
      if (typeof window !== 'undefined') {
        window.requestAnimationFrame(() => {
          style.value = {
            transform: nextStyle.transform,
            width: nextStyle.width,
            height: nextStyle.height,
            opacity: 1,
          }
        })
      }
      return
    }

    style.value = nextStyle
  }

  const sync = () => {
    void nextTick(() => {
      measure()
    })
  }

  const bindObserver = () => {
    if (typeof ResizeObserver === 'undefined') return
    if (observer) observer.disconnect()
    const container = containerRef.value
    if (!container) return
    observer = new ResizeObserver(() => {
      measure()
    })
    observer.observe(container)
  }

  onMounted(() => {
    bindObserver()
    sync()
    if (typeof window !== 'undefined') {
      window.addEventListener('resize', measure, { passive: true })
    }
  })

  onBeforeUnmount(() => {
    if (observer) {
      observer.disconnect()
      observer = null
    }
    if (typeof window !== 'undefined') {
      window.removeEventListener('resize', measure)
    }
  })

  return { style, sync }
}
