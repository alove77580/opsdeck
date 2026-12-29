// 作者：Lethe；创建日期：2026-12-13。
// 全局交互与微动效工具：主题光波转场、卡片追光委托、液态水银滑块定位、边缘极光事件派发。
import { nextTick, onBeforeUnmount, onMounted, ref, type CSSProperties, type Ref } from 'vue'
import { isPerformanceMode, onPerformanceModeChange } from './performanceMode'

/** 窗口边缘极光呼吸光带色调类型 */
export type EdgeAuraTone = 'aurora' | 'success' | 'warning' | 'error'

/** 触发全屏边缘极光提示的自定义事件名称 */
export const EDGE_AURA_EVENT = 'yunduo:edge-aura'

/** 边缘极光事件载荷 */
export interface EdgeAuraEventDetail {
  tone: EdgeAuraTone
}

/** 自动注入追光变量的卡片选择器集合 */
const SPOTLIGHT_SELECTOR =
  '.panel, .dashboard-panel, .metric-card, .site-card, .container-card, .pj-card, .plugin-card, .overview-card, .server-card'

/** 浏览器 View Transition 实例最小类型声明（兼容不同 TS DOM 库版本） */
interface ViewTransitionLike {
  ready: Promise<void>
  finished: Promise<void>
}

type DocumentWithViewTransition = Document & {
  startViewTransition?: (callback: () => void | Promise<void>) => ViewTransitionLike
}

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
 * 在不支持该 API、开启性能模式或偏好减少动效时无缝降级为直接切换。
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

  const root = document.documentElement
  root.style.setProperty('--theme-wave-x', `${x}px`)
  root.style.setProperty('--theme-wave-y', `${y}px`)
  root.style.setProperty('--theme-wave-r', `${endRadius}px`)
  root.classList.add('theme-wave-active')

  let transition: ViewTransitionLike
  try {
    transition = doc.startViewTransition(() => {
      applyTheme()
    })
  } catch {
    root.classList.remove('theme-wave-active')
    applyTheme()
    return
  }

  transition.ready
    .then(() => {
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
      // 转场被中断或浏览器不支持 pseudoElement 动画时静默兜底
    })

  transition.finished
    .catch(() => {})
    .finally(() => {
      root.classList.remove('theme-wave-active')
    })
}

/**
 * 安装全局卡片鼠标追光事件委托。
 * 使用 pointermove + requestAnimationFrame 节流，性能模式下空转零开销。
 * @returns 清理函数，用于卸载监听并清除残留状态
 */
export function installSpotlightCards(): () => void {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return () => {}
  }

  let activeCard: HTMLElement | null = null
  let rafId: number | null = null
  let pendingX = 0
  let pendingY = 0
  let pendingTarget: EventTarget | null = null

  const clearActive = () => {
    if (!activeCard) return
    activeCard.removeAttribute('data-spot-active')
    activeCard = null
  }

  const flush = () => {
    rafId = null
    if (isPerformanceMode()) {
      clearActive()
      return
    }
    const el = pendingTarget instanceof Element ? pendingTarget : null
    const card = el ? (el.closest(SPOTLIGHT_SELECTOR) as HTMLElement | null) : null

    if (card !== activeCard) {
      clearActive()
      activeCard = card
    }
    if (!activeCard) return

    const rect = activeCard.getBoundingClientRect()
    const relX = pendingX - rect.left
    const relY = pendingY - rect.top
    activeCard.style.setProperty('--spot-x', `${relX.toFixed(1)}px`)
    activeCard.style.setProperty('--spot-y', `${relY.toFixed(1)}px`)
    if (activeCard.getAttribute('data-spot-active') !== '1') {
      activeCard.setAttribute('data-spot-active', '1')
    }
  }

  const onPointerMove = (event: PointerEvent) => {
    // 性能模式或触屏拖动时直接空转返回，保持零开销
    if (isPerformanceMode() || event.pointerType === 'touch') return
    pendingX = event.clientX
    pendingY = event.clientY
    pendingTarget = event.target
    if (rafId === null) {
      rafId = window.requestAnimationFrame(flush)
    }
  }

  const onPointerExit = () => {
    if (rafId !== null) {
      window.cancelAnimationFrame(rafId)
      rafId = null
    }
    pendingTarget = null
    clearActive()
  }

  document.addEventListener('pointermove', onPointerMove, { passive: true })
  document.addEventListener('pointerleave', onPointerExit, { passive: true })
  window.addEventListener('blur', onPointerExit, { passive: true })
  const stopPerfWatch = onPerformanceModeChange(perf => {
    if (perf) onPointerExit()
  })

  return () => {
    document.removeEventListener('pointermove', onPointerMove)
    document.removeEventListener('pointerleave', onPointerExit)
    window.removeEventListener('blur', onPointerExit)
    stopPerfWatch()
    onPointerExit()
  }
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
