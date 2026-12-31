// 作者：Lethe；创建日期：2026-12-13。
// 全局交互与微动效工具：主题光波转场、卡片追光委托、液态水银滑块定位、边缘极光事件派发。
import { nextTick, onBeforeUnmount, onMounted, ref, watch, type CSSProperties, type Ref } from 'vue'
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

type LiquidBounds = { left: number; top: number; width: number; height: number }
const LIQUID_FUSION_DURATION = 1120
let liquidFilterId = 0
const fusionAnimations = new Map<HTMLElement, () => void>()
const fusionPoses = new Map<HTMLElement, LiquidBounds>()

/** 在独立背景层以模糊和 Alpha 阈值连接水滴，形成真正连续的液态轮廓。 */
function fuseMercury(
  pill: HTMLElement, start: LiquidBounds, target: LiquidBounds,
  pull?: { x: number; y: number }, onFinish?: () => void,
): void {
  const group = pill.parentElement
  if (!group) return
  fusionAnimations.get(group)?.()
  // Bound the filter to the complete motion envelope instead of multiplying
  // the animated path's bounding box into an oversized offscreen texture.
  const filterPaddingX = Math.max(start.width, target.width) * .4 +
    Math.abs(target.left - start.left) * .2 + Math.abs(pull?.x ?? 0) * 2 + 16
  const filterPaddingY = Math.max(start.height, target.height) * .65 +
    Math.abs(target.top - start.top) * .2 + Math.abs(pull?.y ?? 0) * 2 + 16
  const filterLeft = Math.min(start.left, target.left) - filterPaddingX
  const filterTop = Math.min(start.top, target.top) - filterPaddingY
  const filterWidth = Math.max(start.left + start.width, target.left + target.width) - filterLeft + filterPaddingX
  const filterHeight = Math.max(start.top + start.height, target.top + target.height) - filterTop + filterPaddingY
  const filterId = `liquid-fusion-${++liquidFilterId}`
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  svg.classList.add('liquid-fusion-layer')
  svg.setAttribute('aria-hidden', 'true')
  svg.setAttribute('width', String(group.scrollWidth))
  svg.setAttribute('height', String(group.scrollHeight))
  svg.innerHTML = `
    <defs>
      <linearGradient id="${filterId}-fill" x1="0" y1="0" x2=".25" y2="1">
        <stop offset="0" class="liquid-fusion-light" />
        <stop offset=".22" class="liquid-fusion-tint" />
        <stop offset=".42" class="liquid-fusion-reflection" />
        <stop offset=".64" class="liquid-fusion-tint" />
        <stop offset="1" class="liquid-fusion-shade" />
      </linearGradient>
      <filter id="${filterId}" filterUnits="userSpaceOnUse" x="${filterLeft}" y="${filterTop}" width="${filterWidth}" height="${filterHeight}" color-interpolation-filters="sRGB">
        <feGaussianBlur in="SourceGraphic" stdDeviation="2.6" result="soft" />
        <feColorMatrix in="soft" type="matrix" values="1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 22 -9" result="joined" />
        <feMorphology in="joined" operator="erode" radius=".8" result="inside" />
        <feComposite in="joined" in2="inside" operator="out" result="rim" />
        <feFlood flood-color="white" flood-opacity=".7" result="light" />
        <feComposite in="light" in2="rim" operator="in" result="highlight" />
        <feSpecularLighting in="soft" surfaceScale="4" specularConstant=".72" specularExponent="32" lighting-color="#f7fdff" result="reflection">
          <fePointLight x="0" y="-80" z="120" />
        </feSpecularLighting>
        <feComposite in="reflection" in2="joined" operator="in" result="surfaceLight" />
        <feOffset in="inside" dx="-1" dy="-1.3" result="upperInside" />
        <feComposite in="joined" in2="upperInside" operator="out" result="lowerRim" />
        <feFlood flood-color="#bceaf1" flood-opacity=".46" result="causticColor" />
        <feComposite in="causticColor" in2="lowerRim" operator="in" result="caustic" />
        <feMerge><feMergeNode in="joined" /><feMergeNode in="caustic" /><feMergeNode in="highlight" /><feMergeNode in="surfaceLight" /></feMerge>
      </filter>
    </defs>
    <g fill="url(#${filterId}-fill)" filter="url(#${filterId})">
      <path /><ellipse /><ellipse /><ellipse />
    </g>`
  const [body, tail, neck, seed] = Array.from(svg.querySelector('g')!.children)
  const light = svg.querySelector('fePointLight')!
  const fill = svg.querySelector('linearGradient')!
  group.append(svg)
  let frame = 0
  const began = performance.now()
  const dx = target.left + target.width / 2 - start.left - start.width / 2
  const dy = target.top + target.height / 2 - start.top - start.height / 2
  const directionX = pull?.x ?? dx
  const directionY = pull?.y ?? dy
  const distance = Math.hypot(directionX, directionY)
  const ux = distance ? directionX / distance : 1
  const uy = distance ? directionY / distance : 0
  const ellipse = (node: Element, x: number, y: number, rx: number, ry: number) => {
    node.setAttribute('cx', String(x))
    node.setAttribute('cy', String(y))
    node.setAttribute('rx', String(Math.max(0, rx)))
    node.setAttribute('ry', String(Math.max(0, ry)))
  }
  let disposed = false
  const dispose = () => {
    if (disposed) return
    disposed = true
    cancelAnimationFrame(frame)
    svg.remove()
    fusionAnimations.delete(group)
    fusionPoses.delete(group)
    onFinish?.()
  }
  const draw = (now: number) => {
    if (!group.isConnected || prefersReducedMotion() || isPerformanceMode()) {
      pill.getAnimations().filter(animation => animation.id === 'liquid-wobble').forEach(animation => animation.cancel())
      dispose()
      return
    }
    const t = Math.min(1, (now - began) / LIQUID_FUSION_DURATION)
    // 欠阻尼响应产生惯性超调，尾滴以更慢的响应追上主体。
    const spring = (time: number, damping: number, frequency: number) =>
      1 - Math.exp(-damping * time) * (Math.cos(frequency * time) + damping / frequency * Math.sin(frequency * time))
    const travel = spring(t, 8.5, 10.5) / spring(1, 8.5, 10.5)
    const tailTravel = spring(t, 6.5, 7) / spring(1, 6.5, 7)
    const envelope = Math.sin(Math.PI * t) ** 1.2
    const velocity = (8.5 ** 2 + 10.5 ** 2) / 10.5 * Math.exp(-8.5 * t) * Math.sin(10.5 * t)
    const sizeProgress = Math.min(1, Math.max(0, travel))
    const width = start.width + (target.width - start.width) * sizeProgress
    const height = start.height + (target.height - start.height) * sizeProgress
    const radius = Math.min(width, height) * .5
    const cx = start.left + start.width / 2 + dx * travel + (pull?.x ?? 0) * envelope
    const cy = start.top + start.height / 2 + dy * travel + (pull?.y ?? 0) * envelope
    const horizontal = Math.abs(ux) >= Math.abs(uy)
    const strain = Math.max(-.12, Math.min(.4, velocity * Math.max(distance, radius) / Math.max(width, height) * .11))
    // 落位后继续交替压扁、鼓起，振幅逐次衰减到静止。
    const impact = Math.max(0, t - .24)
    const jelly = -.34 * Math.sin(impact * 22) * Math.exp(-impact * 4.5) * Math.min(1, impact / .06) * (1 - t)
    const stretch = 1 + strain + jelly
    // 长宽反向变化，维持主体面积，避免膨胀时失去液滴的重量感。
    const w = width * (horizontal ? stretch : 1 / stretch)
    const h = height * (horizontal ? 1 / stretch : stretch)
    const left = cx - w / 2
    fusionPoses.set(group, { left, top: cy - h / 2, width: w, height: h })
    const right = cx + w / 2
    const top = cy - h / 2
    const bottom = cy + h / 2
    const r = Math.min(w, h) / 2
    const wave = Math.sin(t * Math.PI * 4.5) * radius * .12 * envelope
    const counterWave = Math.sin(t * Math.PI * 3.5 + .8) * radius * .1 * envelope
    const corner = (phase: number) => r * (1 - .16 * envelope * (.5 + .5 * Math.sin(t * 10 + phase)))
    const tl = corner(0)
    const tr = corner(1.1)
    const br = corner(2.6)
    const bl = corner(4.2)
    const k = .447715
    // 分别控制四段曲率，融合期间轮廓可局部凹陷或鼓起。
    body.setAttribute('d', `M ${left + tl} ${top}
      C ${left + w * .4} ${top + wave}, ${left + w * .6} ${top - wave}, ${right - tr} ${top}
      C ${right - tr * k} ${top}, ${right} ${top + tr * k}, ${right} ${top + tr}
      C ${right + counterWave} ${top + h * .4}, ${right - counterWave} ${top + h * .6}, ${right} ${bottom - br}
      C ${right} ${bottom - br * k}, ${right - br * k} ${bottom}, ${right - br} ${bottom}
      C ${left + w * .6} ${bottom + counterWave}, ${left + w * .4} ${bottom - counterWave}, ${left + bl} ${bottom}
      C ${left + bl * k} ${bottom}, ${left} ${bottom - bl * k}, ${left} ${bottom - bl}
      C ${left - wave} ${top + h * .6}, ${left + wave} ${top + h * .4}, ${left} ${top + tl}
      C ${left} ${top + tl * k}, ${left + tl * k} ${top}, ${left + tl} ${top} Z`)
    const lag = Math.max(-radius * .1, Math.min(radius * 1.35, (travel - tailTravel) * distance * .7))
    const reach = (horizontal ? w : h) / 2 + lag * envelope
    const wobble = Math.sin(t * Math.PI * 3.2) * radius * .16 * envelope
    const tailSize = radius * .7 * envelope
    ellipse(tail, cx - ux * reach - uy * wobble, cy - uy * reach + ux * wobble,
      tailSize * (horizontal ? .76 : 1), tailSize * (horizontal ? 1 : .76))
    // 牵引加速时细颈变窄，余滴追上时重新变厚、融合。
    const pinch = 1 - .82 * Math.exp(-(((t - .32) / .105) ** 2))
    const neckSize = radius * envelope * .36 * pinch
    ellipse(neck, cx - ux * reach * .77 + uy * wobble, cy - uy * reach * .77 - ux * wobble,
      neckSize, neckSize * 1.12)
    const seedSize = radius * .4 * Math.sin(Math.PI * Math.min(1, t / .72))
    ellipse(seed, target.left + target.width / 2, target.top + target.height / 2, seedSize, seedSize * .9)
    light.setAttribute('x', String(cx - w * .48 - wave * 2))
    light.setAttribute('y', String(cy - h * 1.7))
    light.setAttribute('z', String(Math.max(60, radius * 4)))
    fill.setAttribute('gradientTransform', `rotate(${Math.sin(t * Math.PI * 2) * 9 * envelope} .5 .5)`)
    svg.style.opacity = String(.62 * (pull ? 1 : Math.min(1, (1 - t) / .12)))
    if (t < 1) frame = requestAnimationFrame(draw)
    else dispose()
  }
  fusionAnimations.set(group, dispose)
  draw(began)
}

/** 从当前可见位置接续运动，前端牵引、尾端拉长，落位后收圆。 */
function wobbleMercury(
  pill: HTMLElement | null,
  target: LiquidBounds,
): void {
  if (!pill || prefersReducedMotion() || isPerformanceMode()) return
  const current = getComputedStyle(pill)
  const matrix = new DOMMatrixReadOnly(current.transform === 'none' ? undefined : current.transform)
  const pose = pill.parentElement ? fusionPoses.get(pill.parentElement) : undefined
  const start = pose ?? {
    left: matrix.m41, top: matrix.m42,
    width: parseFloat(current.width), height: parseFloat(current.height),
  }
  pill.getAnimations().filter(animation => animation.id === 'liquid-wobble').forEach(animation => animation.cancel())
  fuseMercury(pill, start, target)
  const animation = pill.animate([
    { opacity: 0, offset: 0 },
    { opacity: 0, offset: .88 },
    { opacity: 1, offset: 1 },
  ], { duration: LIQUID_FUSION_DURATION, easing: 'linear' })
  animation.id = 'liquid-wobble'
}

/** 为普通选项卡安装同一块可连续滑动的玻璃，并统一按钮松手回弹。 */
export function installLiquidControls(): () => void {
  const groups = '[role="tablist"], .console-tabs, .container-tabs, .notif-page-tabs, .db-tabs, .container-view-switch'
  const selected = '[aria-selected="true"], [aria-pressed="true"], [aria-checked="true"], .active, .selected'
  const bindings = new Map<HTMLElement, { pill: HTMLElement; sync: () => void; resize: ResizeObserver }>()
  let frame = 0

  const refresh = () => {
    frame = 0
    for (const [group, binding] of bindings) {
      if (!group.isConnected) {
        binding.resize.disconnect()
        binding.pill.remove()
        bindings.delete(group)
      }
    }
    document.querySelectorAll<HTMLElement>(groups).forEach(group => {
      if (!group.closest('.rust-desktop') || (group.classList.contains('mercury-tabs') && !bindings.has(group))) return
      if (!bindings.has(group)) {
        const pill = document.createElement('span')
        pill.className = 'mercury-pill'
        pill.setAttribute('aria-hidden', 'true')
        group.classList.add('mercury-tabs')
        group.prepend(pill)
        let last = ''
        const sync = () => {
          const active = Array.from(group.querySelectorAll<HTMLElement>('button, [role="tab"]')).find(child => child.matches(selected) && child.closest(groups) === group)
          if (!active) { pill.style.opacity = '0'; last = ''; return }
          const outer = group.getBoundingClientRect()
          const rect = active.getBoundingClientRect()
          if (!rect.width || !rect.height) { pill.style.opacity = '0'; last = ''; return }
          const left = rect.left - outer.left - group.clientLeft + group.scrollLeft
          const top = rect.top - outer.top - group.clientTop + group.scrollTop
          const signature = `${left},${top},${rect.width},${rect.height}`
          if (signature === last) return
          pill.style.transition = last ? '' : 'none'
          if (last) wobbleMercury(pill, { left, top, width: rect.width, height: rect.height })
          Object.assign(pill.style, { transform: `translate3d(${left}px, ${top}px, 0)`, width: `${rect.width}px`, height: `${rect.height}px`, opacity: '1' })
          if (!last) { void pill.offsetWidth; pill.style.transition = '' }
          last = signature
        }
        const resize = new ResizeObserver(sync)
        resize.observe(group)
        Array.from(group.children).filter(child => child !== pill).forEach(child => resize.observe(child))
        bindings.set(group, { pill, sync, resize })
      }
      bindings.get(group)?.sync()
    })
  }
  const schedule = () => { if (!frame) frame = requestAnimationFrame(refresh) }
  const observer = new MutationObserver(records => {
    if (records.some(record =>
      (record.target instanceof Element && record.target.closest(groups)) ||
      Array.from(record.addedNodes).some(node => node instanceof Element && (node.matches(groups) || node.querySelector(groups)))
    )) schedule()
  })
  observer.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['class', 'aria-selected', 'aria-pressed', 'aria-checked'] })
  const rebound = (event: MouseEvent) => {
    const button = event.target instanceof Element ? event.target.closest<HTMLElement>('.rust-desktop button, .desktop-confirm-panel button') : null
    if (!button || button.matches(':disabled, [role="switch"]') || button.closest('.mercury-tabs') || prefersReducedMotion() || isPerformanceMode()) return
    if (button.matches('[data-liquid-surface="none"]') && !button.classList.contains('liquid-fusing-button')) return
    const rect = button.getBoundingClientRect()
    const x = event.detail ? Math.max(-1, Math.min(1, (event.clientX - rect.left - rect.width / 2) / (rect.width / 2))) : 0
    const y = event.detail ? Math.max(-1, Math.min(1, (event.clientY - rect.top - rect.height / 2) / (rect.height / 2))) : 0
    const previousPose = fusionPoses.get(button)
    fusionAnimations.get(button)?.()
    const anchor = document.createElement('span')
    anchor.className = 'liquid-button-anchor'
    anchor.setAttribute('aria-hidden', 'true')
    button.append(anchor)
    const previousSurface = button.getAttribute('data-liquid-surface')
    button.setAttribute('data-liquid-surface', 'none')
    button.classList.add('liquid-fusing-button')
    const bounds = { left: 0, top: 0, width: button.clientWidth, height: button.clientHeight }
    fuseMercury(anchor, previousPose ?? bounds, bounds, { x: (x || .6) * 6, y: y * 4 }, () => {
      anchor.remove()
      button.classList.remove('liquid-fusing-button')
      if (previousSurface === null) button.removeAttribute('data-liquid-surface')
      else button.setAttribute('data-liquid-surface', previousSurface)
    })
  }
  document.addEventListener('click', rebound, true)
  window.addEventListener('resize', schedule, { passive: true })
  refresh()
  return () => {
    observer.disconnect()
    cancelAnimationFrame(frame)
    document.removeEventListener('click', rebound, true)
    window.removeEventListener('resize', schedule)
    Array.from(fusionAnimations.values()).forEach(dispose => dispose())
    bindings.forEach(({ pill, resize }, group) => { resize.disconnect(); pill.remove(); group.classList.remove('mercury-tabs') })
    bindings.clear()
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
  let lastPosition = ''
  let initialFrame = 0
  let disposed = false

  const measure = () => {
    if (disposed) return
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
    const left = activeRect.left - containerRect.left - container.clientLeft + container.scrollLeft
    const top = activeRect.top - containerRect.top - container.clientTop + container.scrollTop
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
      lastPosition = `${left},${top},${width},${height}`
      if (typeof window !== 'undefined') {
        initialFrame = window.requestAnimationFrame(() => {
          initialFrame = 0
          if (disposed || containerRef.value !== container) return
          style.value = { ...style.value, transition: undefined }
        })
      }
      return
    }

    const position = `${left},${top},${width},${height}`
    if (position !== lastPosition) {
      wobbleMercury(container.querySelector<HTMLElement>('.mercury-pill'), { left, top, width, height })
      lastPosition = position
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

  // 登录和启动加载完成后导航才挂载，随模板 ref 绑定观察器并首次定位。
  watch(containerRef, (_container, previous) => {
    cancelAnimationFrame(initialFrame)
    initialFrame = 0
    observer?.disconnect()
    observer = null
    initialized = false
    lastPosition = ''
    if (previous) fusionAnimations.get(previous)?.()
    style.value = { ...style.value, opacity: 0 }
    bindObserver()
    sync()
  }, { flush: 'post' })

  onMounted(() => {
    bindObserver()
    sync()
    if (typeof window !== 'undefined') {
      window.addEventListener('resize', measure, { passive: true })
    }
  })

  onBeforeUnmount(() => {
    disposed = true
    cancelAnimationFrame(initialFrame)
    if (containerRef.value) fusionAnimations.get(containerRef.value)?.()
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
