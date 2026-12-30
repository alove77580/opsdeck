<script setup lang="ts">
// 作者：Lethe；创建日期：2026-12-24。
// 高拟真动态飘雪层（零第三方依赖 Canvas 2D + 离屏预渲染精灵图集）。
// 参考 wojciehm/snow-drift 与 fermeridamagni/astro-snowfall 物理与光学思路：
// - 预渲染 4 种六角枝晶冰花 + 2 种焦外虚化光斑 + 远处粉雪微粒（零每帧渐变分配，CPU 极轻）；
// - 三层自然景深视差 + 共享低频风场与间歇阵风 + 双频空气动力学摇曳 + 伪 3D 翻面透视与微弱烛光闪烁；
// - 浅色暖奶油底采用柔焦冰影白雪（无生硬描边圈），深色可可底采用暖象牙柔光雪花；
// - 窗口隐藏、性能模式或系统减少动效时自动暂停，保持零后台开销。
import { onMounted, onUnmounted, ref, watch } from 'vue'
import { isPerformanceMode, onPerformanceModeChange } from './performanceMode'
import { isBackgroundInactive, onBackgroundActivityChange } from './backgroundActivity'
import { createSeasonalFrameClock, seasonalRenderScale } from './seasonalRendering'

const props = defineProps<{
  active: boolean
  dark: boolean
}>()

const canvasRef = ref<HTMLCanvasElement | null>(null)

type FlakeKind = 'speck' | 'crystal0' | 'crystal1' | 'crystal2' | 'crystal3' | 'bokeh0' | 'bokeh1'

interface Flake {
  x: number
  y: number
  z: number
  size: number
  speedY: number
  windFactor: number
  swayAmp: number
  swayFreq1: number
  swayFreq2: number
  phase: number
  rot: number
  rotSpeed: number
  tilt: number
  tiltSpeed: number
  alpha: number
  twinklePhase: number
  twinkleStrength: number
  kind: FlakeKind
  layer: 0 | 1 | 2
}

interface SpriteAtlas {
  dark: boolean
  speck: HTMLCanvasElement
  crystals: HTMLCanvasElement[]
  bokehs: HTMLCanvasElement[]
}

let rafId: number | null = null
const frameClock = createSeasonalFrameClock()
let elapsed = 0
let width = 0
let height = 0
let dpr = 1
let flakes: Flake[] = []
let atlas: SpriteAtlas | null = null
let stopPerfWatch: (() => void) | undefined
let stopBackgroundWatch: (() => void) | undefined

function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia('(prefers-reduced-motion: reduce)').matches
    : false
}

function shouldRun(): boolean {
  return props.active && !isBackgroundInactive() && !isPerformanceMode() && !prefersReducedMotion()
}

function makeCanvas(size: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement('canvas')
  c.width = size
  c.height = size
  const ctx = c.getContext('2d')!
  return [c, ctx]
}

/** 离屏绘制 4 种六角对称枝晶雪花，避免每帧路径计算与渐变分配。 */
function renderCrystalSprite(style: number, dark: boolean): HTMLCanvasElement {
  const s = 96
  const mid = s / 2
  const R = 38
  const [c, ctx] = makeCanvas(s)

  ctx.translate(mid, mid)
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'

  // 柔和背光 / 浅底霜影
  if (dark) {
    const glow = ctx.createRadialGradient(0, 0, 1, 0, 0, R * 1.18)
    glow.addColorStop(0, 'rgba(255, 248, 232, 0.36)')
    glow.addColorStop(0.52, 'rgba(248, 236, 214, 0.12)')
    glow.addColorStop(1, 'rgba(255, 248, 232, 0)')
    ctx.fillStyle = glow
    ctx.beginPath()
    ctx.arc(0, 0, R * 1.18, 0, Math.PI * 2)
    ctx.fill()
    ctx.shadowColor = 'rgba(255, 244, 224, 0.45)'
    ctx.shadowBlur = 2.2
    ctx.strokeStyle = 'rgba(255, 251, 242, 0.92)'
    ctx.fillStyle = 'rgba(255, 251, 242, 0.88)'
  } else {
    // 浅色奶油底：略深一丝的冷青冰影 + 冰白晶骨，确保暖奶油背景与纯白卡片上均清晰柔和
    ctx.shadowColor = 'rgba(66, 98, 102, 0.58)'
    ctx.shadowBlur = 6.5
    ctx.shadowOffsetX = 0
    ctx.shadowOffsetY = 1.6
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.99)'
    ctx.fillStyle = 'rgba(244, 250, 252, 0.96)'
  }

  const drawBarbs = (dist: number, len: number, widthPx: number, angle = 0.98) => {
    ctx.lineWidth = widthPx
    for (const side of [-1, 1]) {
      ctx.beginPath()
      ctx.moveTo(0, -dist)
      ctx.lineTo(Math.sin(angle) * len * side, -dist - Math.cos(angle) * len)
      ctx.stroke()
    }
  }

  for (let i = 0; i < 6; i++) {
    ctx.save()
    ctx.rotate((i * Math.PI) / 3)

    if (style === 0) {
      // 经典树枝状星形枝晶（Stellar Dendrite）
      ctx.lineWidth = 2.6
      ctx.beginPath()
      ctx.moveTo(0, -3)
      ctx.lineTo(0, -R)
      ctx.stroke()
      drawBarbs(R * 0.36, 9.5, 1.8, 0.96)
      drawBarbs(R * 0.58, 12.2, 1.85, 0.98)
      drawBarbs(R * 0.78, 7.6, 1.5, 0.94)
      // 侧枝细微次级分叉
      ctx.lineWidth = 1.25
      for (const side of [-1, 1]) {
        const bx = Math.sin(0.98) * 6.4 * side
        const by = -R * 0.58 - Math.cos(0.98) * 6.4
        ctx.beginPath()
        ctx.moveTo(bx, by)
        ctx.lineTo(bx + 2.8 * side, by - 4.4)
        ctx.stroke()
      }
    } else if (style === 1) {
      // 蕨叶状饱满枝晶（Fernlike Dendrite）
      ctx.lineWidth = 2.8
      ctx.beginPath()
      ctx.moveTo(0, -2)
      ctx.lineTo(0, -R * 0.96)
      ctx.stroke()
      drawBarbs(R * 0.24, 6.2, 1.55, 1.05)
      drawBarbs(R * 0.39, 10.6, 1.8, 1.02)
      drawBarbs(R * 0.55, 13.0, 1.9, 1.00)
      drawBarbs(R * 0.71, 9.2, 1.65, 0.96)
      drawBarbs(R * 0.85, 4.8, 1.35, 0.92)
    } else if (style === 2) {
      // 六方霜片星晶（Sectored Hex Plate）
      ctx.lineWidth = 2.7
      ctx.beginPath()
      ctx.moveTo(0, -4)
      ctx.lineTo(0, -R * 0.92)
      ctx.stroke()
      drawBarbs(R * 0.48, 9.8, 1.9, 1.02)
      drawBarbs(R * 0.72, 6.6, 1.65, 0.96)
      // 菱形晶尖
      ctx.beginPath()
      ctx.moveTo(0, -R * 0.98)
      ctx.lineTo(3.4, -R * 0.82)
      ctx.lineTo(0, -R * 0.68)
      ctx.lineTo(-3.4, -R * 0.82)
      ctx.closePath()
      ctx.fill()
    } else {
      // 细长寒星冰晶（Slender Star Crystal）
      ctx.lineWidth = 2.2
      ctx.beginPath()
      ctx.moveTo(0, -2.5)
      ctx.lineTo(0, -R)
      ctx.stroke()
      drawBarbs(R * 0.45, 7.2, 1.55, 0.92)
      drawBarbs(R * 0.68, 10.4, 1.65, 0.96)
      drawBarbs(R * 0.86, 4.8, 1.35, 0.86)
    }

    ctx.restore()
  }

  // 中心六边形冰核
  ctx.beginPath()
  const coreR = style === 2 ? 9.5 : 5.2
  for (let i = 0; i < 6; i++) {
    const a = (i * Math.PI) / 3
    const px = Math.sin(a) * coreR
    const py = -Math.cos(a) * coreR
    if (i === 0) ctx.moveTo(px, py)
    else ctx.lineTo(px, py)
  }
  ctx.closePath()
  if (style === 2) {
    ctx.lineWidth = 2.1
    ctx.stroke()
    ctx.globalAlpha = 0.45
    ctx.fill()
    ctx.globalAlpha = 1
  } else {
    ctx.fill()
  }

  return c
}

/** 离屏绘制焦外虚化雪团（模拟相机浅景深散景圆盘）。 */
function renderBokehSprite(softVariant: number, dark: boolean): HTMLCanvasElement {
  const s = 80
  const mid = s / 2
  const r = 34
  const [c, ctx] = makeCanvas(s)
  const g = ctx.createRadialGradient(mid, mid, 0, mid, mid, r)
  if (dark) {
    if (softVariant === 0) {
      g.addColorStop(0, 'rgba(255, 250, 240, 0.72)')
      g.addColorStop(0.38, 'rgba(255, 244, 224, 0.36)')
      g.addColorStop(0.72, 'rgba(248, 232, 206, 0.12)')
      g.addColorStop(1, 'rgba(248, 232, 206, 0)')
    } else {
      // 柔和镜片散景环感
      g.addColorStop(0, 'rgba(255, 252, 246, 0.42)')
      g.addColorStop(0.54, 'rgba(255, 247, 232, 0.30)')
      g.addColorStop(0.76, 'rgba(255, 245, 228, 0.22)')
      g.addColorStop(1, 'rgba(255, 245, 228, 0)')
    }
  } else {
    // 浅底柔和实心雪团：中心偏亮白、主体带柔和冷青冰雾（避免空心圆环/肥皂泡观感）
    g.addColorStop(0, softVariant === 0 ? 'rgba(232, 240, 244, 0.72)' : 'rgba(222, 234, 238, 0.62)')
    g.addColorStop(0.52, 'rgba(202, 218, 224, 0.34)')
    g.addColorStop(1, 'rgba(190, 208, 214, 0)')
  }
  ctx.fillStyle = g
  ctx.beginPath()
  ctx.arc(mid, mid, r, 0, Math.PI * 2)
  ctx.fill()
  return c
}

/** 离屏绘制远景细小粉雪微粒。 */
function renderSpeckSprite(dark: boolean): HTMLCanvasElement {
  const s = 32
  const mid = s / 2
  const [c, ctx] = makeCanvas(s)
  const g = ctx.createRadialGradient(mid, mid, 0, mid, mid, 12)
  if (dark) {
    g.addColorStop(0, 'rgba(255, 251, 244, 0.95)')
    g.addColorStop(0.42, 'rgba(255, 246, 230, 0.48)')
    g.addColorStop(1, 'rgba(255, 246, 230, 0)')
  } else {
    g.addColorStop(0, 'rgba(218, 230, 236, 0.88)')
    g.addColorStop(0.48, 'rgba(194, 212, 218, 0.46)')
    g.addColorStop(1, 'rgba(182, 202, 210, 0)')
  }
  ctx.fillStyle = g
  ctx.beginPath()
  ctx.arc(mid, mid, 12, 0, Math.PI * 2)
  ctx.fill()
  return c
}

function ensureAtlas(): SpriteAtlas {
  if (atlas && atlas.dark === props.dark) return atlas
  atlas = {
    dark: props.dark,
    speck: renderSpeckSprite(props.dark),
    crystals: [0, 1, 2, 3].map(i => renderCrystalSprite(i, props.dark)),
    bokehs: [0, 1].map(i => renderBokehSprite(i, props.dark)),
  }
  return atlas
}

function pickCrystalKind(): FlakeKind {
  const idx = Math.floor(Math.random() * 4)
  return idx === 0 ? 'crystal0' : idx === 1 ? 'crystal1' : idx === 2 ? 'crystal2' : 'crystal3'
}

function createFlake(randomY = true): Flake {
  const roll = Math.random()
  const layer: 0 | 1 | 2 = roll < 0.48 ? 0 : roll < 0.85 ? 1 : 2

  if (layer === 0) {
    // 远景细雪：慢落、轻盈、随风飘移明显，偶尔夹带迷你冰晶
    const z = 0.18 + Math.random() * 0.26
    const isTinyCrystal = Math.random() < 0.22
    return {
      x: Math.random() * (width + 120) - 60,
      y: randomY ? Math.random() * height : -14 - Math.random() * 50,
      z,
      size: isTinyCrystal ? 7 + Math.random() * 3.5 : 4.5 + Math.random() * 4.5,
      speedY: 13 + z * 34 + Math.random() * 8,
      windFactor: 0.48 + z * 0.4,
      swayAmp: 7 + Math.random() * 9,
      swayFreq1: 0.45 + Math.random() * 0.45,
      swayFreq2: 1.05 + Math.random() * 0.7,
      phase: Math.random() * Math.PI * 2,
      rot: Math.random() * Math.PI * 2,
      rotSpeed: (Math.random() - 0.5) * 0.45,
      tilt: Math.random() * Math.PI * 2,
      tiltSpeed: 0.5 + Math.random() * 0.6,
      alpha: 0.30 + Math.random() * 0.28,
      twinklePhase: Math.random() * Math.PI * 2,
      twinkleStrength: isTinyCrystal ? 0.12 : 0,
      kind: isTinyCrystal ? pickCrystalKind() : 'speck',
      layer: 0,
    }
  }

  if (layer === 1) {
    // 中景焦平面：清晰六角枝晶雪花，带自然旋转与 3D 翻面透视
    const z = 0.45 + Math.random() * 0.34
    return {
      x: Math.random() * (width + 140) - 70,
      y: randomY ? Math.random() * height : -20 - Math.random() * 70,
      z,
      size: 10 + Math.random() * 11,
      speedY: 22 + z * 42 + Math.random() * 12,
      windFactor: 0.75 + z * 0.48,
      swayAmp: 14 + Math.random() * 14,
      swayFreq1: 0.5 + Math.random() * 0.55,
      swayFreq2: 1.15 + Math.random() * 0.85,
      phase: Math.random() * Math.PI * 2,
      rot: Math.random() * Math.PI * 2,
      rotSpeed: (Math.random() - 0.5) * 0.95,
      tilt: Math.random() * Math.PI * 2,
      tiltSpeed: 0.75 + Math.random() * 0.95,
      alpha: 0.58 + Math.random() * 0.32,
      twinklePhase: Math.random() * Math.PI * 2,
      twinkleStrength: Math.random() < 0.42 ? 0.18 : 0.06,
      kind: pickCrystalKind(),
      layer: 1,
    }
  }

  // 近景虚化散景：大而轻透，绝不遮挡正文与按钮
  const z = 0.8 + Math.random() * 0.2
  return {
    x: Math.random() * (width + 180) - 90,
    y: randomY ? Math.random() * height : -34 - Math.random() * 90,
    z,
    size: 16 + Math.random() * 16,
    speedY: 44 + z * 34 + Math.random() * 16,
    windFactor: 1.05 + z * 0.35,
    swayAmp: 18 + Math.random() * 18,
    swayFreq1: 0.38 + Math.random() * 0.35,
    swayFreq2: 0.95 + Math.random() * 0.65,
    phase: Math.random() * Math.PI * 2,
    rot: 0,
    rotSpeed: 0,
    tilt: Math.random() * Math.PI * 2,
    tiltSpeed: 0.35 + Math.random() * 0.4,
    alpha: 0.22 + Math.random() * 0.22,
    twinklePhase: Math.random() * Math.PI * 2,
    twinkleStrength: 0,
    kind: Math.random() < 0.58 ? 'bokeh0' : 'bokeh1',
    layer: 2,
  }
}

function getSprite(a: SpriteAtlas, kind: FlakeKind): HTMLCanvasElement {
  switch (kind) {
    case 'speck': return a.speck
    case 'crystal0': return a.crystals[0]
    case 'crystal1': return a.crystals[1]
    case 'crystal2': return a.crystals[2]
    case 'crystal3': return a.crystals[3]
    case 'bokeh0': return a.bokehs[0]
    case 'bokeh1': return a.bokehs[1]
  }
}

function resize() {
  const canvas = canvasRef.value
  if (!canvas) return
  width = window.innerWidth
  height = window.innerHeight
  dpr = seasonalRenderScale(width, height, window.devicePixelRatio)
  canvas.width = Math.max(1, Math.floor(width * dpr))
  canvas.height = Math.max(1, Math.floor(height * dpr))
  canvas.style.width = `${width}px`
  canvas.style.height = `${height}px`

  const targetCount = Math.max(68, Math.min(130, Math.round((width * height) / 9600)))
  if (flakes.length === 0) {
    flakes = Array.from({ length: targetCount }, () => createFlake(true))
    // 按深度排序，保证远雪在后、散景雪在前
    flakes.sort((a, b) => a.z - b.z)
  } else if (flakes.length < targetCount) {
    while (flakes.length < targetCount) flakes.push(createFlake(true))
    flakes.sort((a, b) => a.z - b.z)
  } else if (flakes.length > targetCount) {
    flakes.length = targetCount
  }
}

function clearCanvas() {
  const canvas = canvasRef.value
  if (!canvas) return
  const ctx = canvas.getContext('2d')
  if (!ctx) return
  ctx.setTransform(1, 0, 0, 1, 0, 0)
  ctx.clearRect(0, 0, canvas.width, canvas.height)
}

function stop() {
  if (rafId !== null) {
    cancelAnimationFrame(rafId)
    rafId = null
  }
  frameClock.reset()
  if (!props.active || isPerformanceMode() || prefersReducedMotion()) {
    clearCanvas()
  }
}

function tick(ts: number) {
  if (!shouldRun()) {
    stop()
    return
  }
  const dt = frameClock.step(ts)
  if (dt === null) {
    rafId = requestAnimationFrame(tick)
    return
  }
  const canvas = canvasRef.value
  if (!canvas) {
    stop()
    return
  }
  const ctx = canvas.getContext('2d')
  if (!ctx) {
    stop()
    return
  }

  elapsed += dt

  // 共享平滑低频风场 + 周期性柔和阵风
  const baseWind = Math.sin(elapsed * 0.11) * 14 + Math.sin(elapsed * 0.27 + 1.9) * 9
  const gustWave = Math.max(0, Math.sin(elapsed * 0.085 - 0.55))
  const gust = Math.pow(gustWave, 4) * 32
  const globalWind = baseWind + gust

  const a = ensureAtlas()
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  ctx.clearRect(0, 0, width, height)

  const padX = 96
  const topFade = 42
  const bottomFade = 68

  for (const f of flakes) {
    // 空气动力学双频摇曳
    const flutter =
      Math.sin(elapsed * f.swayFreq1 + f.phase) * f.swayAmp +
      Math.cos(elapsed * f.swayFreq2 + f.phase * 1.7) * (f.swayAmp * 0.42)

    // 伪 3D 翻面：平放时阻力更大略微缓降，侧翻时加速下坠
    f.tilt += f.tiltSpeed * dt
    const flatFactor = Math.abs(Math.cos(f.tilt))
    const vy = f.speedY * (0.86 + 0.24 * (1 - flatFactor))
    const vx = globalWind * f.windFactor + flutter

    f.x += vx * dt
    f.y += vy * dt
    f.rot += (f.rotSpeed + vx * 0.0045) * dt

    if (f.y > height + 36) {
      f.y = -24 - Math.random() * 44
      f.x = Math.random() * (width + padX * 2) - padX
    }
    if (f.x < -padX) f.x = width + padX - 8
    else if (f.x > width + padX) f.x = -padX + 8

    // 上下边缘柔和淡入淡出
    let edgeFade = 1
    if (f.y < topFade) edgeFade = Math.max(0, (f.y + 20) / (topFade + 20))
    else if (f.y > height - bottomFade) edgeFade = Math.max(0, (height + 24 - f.y) / (bottomFade + 24))

    // 轻微闪烁（冰晶面迎向光源时的瞬间高光）
    const twinkle = f.twinkleStrength
      ? Math.max(0, Math.sin(elapsed * 2.1 + f.twinklePhase)) * f.twinkleStrength
      : 0
    const alpha = Math.min(props.dark ? 0.96 : 0.98, (f.alpha + twinkle) * edgeFade)
    if (alpha <= 0.01) continue

    const sprite = getSprite(a, f.kind)
    const half = f.size / 2

    ctx.globalAlpha = alpha
    if (f.layer === 1 || (f.layer === 0 && f.kind !== 'speck')) {
      const scaleX = 0.42 + 0.58 * flatFactor
      ctx.save()
      ctx.translate(f.x, f.y)
      ctx.rotate(f.rot)
      ctx.scale(scaleX, 1)
      ctx.drawImage(sprite, -half, -half, f.size, f.size)
      ctx.restore()
    } else {
      ctx.drawImage(sprite, f.x - half, f.y - half, f.size, f.size)
    }
  }
  ctx.globalAlpha = 1

  rafId = requestAnimationFrame(tick)
}

function syncLoop() {
  if (shouldRun()) {
    ensureAtlas()
    resize()
    if (rafId === null) {
      frameClock.reset()
      rafId = requestAnimationFrame(tick)
    }
  } else {
    stop()
  }
}

watch(() => props.active, syncLoop)
watch(() => props.dark, () => {
  atlas = null
  if (shouldRun()) ensureAtlas()
})

onMounted(() => {
  window.addEventListener('resize', resize, { passive: true })
  stopBackgroundWatch = onBackgroundActivityChange(syncLoop)
  stopPerfWatch = onPerformanceModeChange(syncLoop)
  syncLoop()
})

onUnmounted(() => {
  stop()
  window.removeEventListener('resize', resize)
  stopBackgroundWatch?.()
  stopPerfWatch?.()
})
</script>

<template>
  <canvas
    ref="canvasRef"
    class="seasonal-snow-canvas"
    :class="{ 'is-active': active }"
    aria-hidden="true"
  ></canvas>
</template>

<style scoped>
.seasonal-snow-canvas {
  position: fixed;
  inset: 0;
  z-index: 88;
  pointer-events: none;
  opacity: 0;
  transition: opacity 360ms ease;
}
.seasonal-snow-canvas.is-active {
  opacity: 1;
}
</style>
