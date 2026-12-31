<script setup lang="ts">
import { nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { isPerformanceMode, onPerformanceModeChange } from './performanceMode'
import { isBackgroundInactive, onBackgroundActivityChange } from './backgroundActivity'
import { backgroundEdgeStops, backgroundPalettes, backgroundPaletteStyle } from './backgroundPalettes'
import { createSeasonalFrameClock, seasonalRenderScale } from './seasonalRendering'
import type { FxPreset } from './holidayRegistry'

const props = defineProps<{
  active: boolean
  dark: boolean
  preset?: FxPreset | 'off' | string
  backgroundPalette?: string
}>()

const canvasRef = ref<HTMLCanvasElement | null>(null)
type Motif = 'lantern' | 'spark' | 'leaf' | 'zongzi' | 'blossom' | 'ribbon' | 'star' | 'pumpkin' | 'bat' | 'crystal' | 'holly'
interface Particle {
  lane: number
  depth: number
  drift: number
  cluster: boolean
  y: number
  size: number
  speed: number
  phase: number
  rotation: number
  kind: Motif
  accent: boolean
}
interface AnimationStyle {
  motifs: readonly Motif[]
  count: number
  size: number
  speed: number
}

const animations: Record<FxPreset, AnimationStyle> = {
  lantern: { motifs: ['lantern', 'lantern', 'spark'], count: 16, size: 52, speed: -17 },
  fireworks: { motifs: ['star', 'spark', 'spark'], count: 18, size: 24, speed: 11 },
  bamboo: { motifs: ['leaf', 'zongzi', 'leaf', 'spark'], count: 19, size: 48, speed: 23 },
  osmanthus: { motifs: ['blossom', 'blossom', 'spark'], count: 24, size: 34, speed: 17 },
  gold_bokeh: { motifs: ['ribbon', 'star', 'ribbon', 'spark'], count: 20, size: 44, speed: 19 },
  spooky: { motifs: ['pumpkin', 'bat', 'spark'], count: 16, size: 46, speed: -13 },
  snow: { motifs: ['crystal', 'spark', 'crystal', 'holly'], count: 34, size: 33, speed: 25 },
}

let width = 0
let height = 0
let dpr = 1
let elapsed = 0
const frameClock = createSeasonalFrameClock()
let frame: number | null = null
let particles: Particle[] = []
const sprites = new Map<string, HTMLCanvasElement>()
let reducedMotion: MediaQueryList | undefined
let stopPerformance: (() => void) | undefined
let stopActivity: (() => void) | undefined
let backdropLevels: number[] = []
let paletteDark = false

function currentPreset(): FxPreset {
  return Object.prototype.hasOwnProperty.call(animations, props.preset || '') ? props.preset as FxPreset : 'snow'
}

function shouldRun(): boolean {
  return props.active && props.preset !== 'off' && !reducedMotion?.matches && !isPerformanceMode() && !isBackgroundInactive()
}

function circle(ctx: CanvasRenderingContext2D, x: number, y: number, radius: number): void {
  ctx.beginPath()
  ctx.arc(x, y, radius, 0, Math.PI * 2)
  ctx.fill()
}

function star(ctx: CanvasRenderingContext2D, points: number, radius: number, inner: number): void {
  ctx.beginPath()
  for (let i = 0; i < points * 2; i++) {
    const angle = i * Math.PI / points - Math.PI / 2
    const length = i % 2 === 0 ? radius : inner
    ctx.lineTo(Math.cos(angle) * length, Math.sin(angle) * length)
  }
  ctx.closePath()
  ctx.fill()
  ctx.stroke()
}

function leaf(ctx: CanvasRenderingContext2D, x: number, y: number, angle: number, size: number, color: string): void {
  ctx.save()
  ctx.translate(x, y)
  ctx.rotate(angle)
  ctx.scale(size, size)
  const fill = ctx.createLinearGradient(-28, -10, 28, 10)
  fill.addColorStop(0, '#B3DABD')
  fill.addColorStop(0.45, color)
  fill.addColorStop(1, '#377C67')
  ctx.fillStyle = fill
  ctx.beginPath()
  ctx.moveTo(-28, 0)
  ctx.bezierCurveTo(-12, -17, 12, -17, 29, 0)
  ctx.bezierCurveTo(8, 12, -13, 12, -28, 0)
  ctx.fill()
  ctx.stroke()
  ctx.strokeStyle = '#DFF2D5'
  ctx.lineWidth = 1.2
  ctx.beginPath()
  ctx.moveTo(-23, 0)
  ctx.quadraticCurveTo(0, -3, 24, 0)
  ctx.stroke()
  ctx.restore()
}

// The motifs fill most of their sprite, so the configured size is their visible size.
function sprite(kind: Motif, onDark: boolean): HTMLCanvasElement {
  const key = `${kind}-${onDark}`
  const cached = sprites.get(key)
  if (cached) return cached
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 160
  const ctx = canvas.getContext('2d')!
  ctx.translate(80, 80)
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'
  ctx.lineWidth = 1.6
  ctx.strokeStyle = onDark ? 'rgba(255, 240, 195, .8)' : 'rgba(69, 83, 93, .45)'
  ctx.shadowColor = onDark ? 'rgba(255, 210, 140, .2)' : 'rgba(40, 68, 80, .22)'
  ctx.shadowBlur = onDark ? 8 : 3
  ctx.shadowOffsetY = 1

  if (kind === 'lantern') {
    const silk = ctx.createLinearGradient(-38, -32, 40, 35)
    silk.addColorStop(0, '#A9383D')
    silk.addColorStop(0.35, '#F18A67')
    silk.addColorStop(0.6, '#D95548')
    silk.addColorStop(1, '#A52940')
    ctx.fillStyle = silk
    ctx.beginPath()
    ctx.ellipse(0, 0, 44, 39, 0, 0, Math.PI * 2)
    ctx.fill()
    ctx.strokeStyle = '#F4C477'
    ctx.stroke()
    ctx.lineWidth = 1.7
    for (const inset of [-26, -12, 12, 26]) {
      ctx.beginPath()
      ctx.moveTo(inset * 0.4, -37)
      ctx.bezierCurveTo(inset * 1.5, -19, inset * 1.5, 19, inset * 0.4, 37)
      ctx.stroke()
    }
    ctx.fillStyle = '#D9AC5C'
    ctx.fillRect(-15, -42, 30, 6)
    ctx.fillRect(-15, 36, 30, 6)
    ctx.beginPath()
    ctx.moveTo(0, -43)
    ctx.lineTo(0, -57)
    ctx.moveTo(0, 42)
    ctx.lineTo(0, 63)
    ctx.stroke()
    ctx.fillStyle = '#E8B766'
    for (const x of [-4, 0, 4]) ctx.fillRect(x - 0.8, 53, 1.6, 15)
    ctx.fillStyle = 'rgba(255, 228, 163, .5)'
    ctx.beginPath()
    ctx.ellipse(-14, -7, 7, 19, -0.2, 0, Math.PI * 2)
    ctx.fill()
  } else if (kind === 'leaf') {
    ctx.strokeStyle = onDark ? '#C8E4B8' : '#477E66'
    leaf(ctx, -13, -16, -0.65, 1.05, '#6DB590')
    leaf(ctx, 15, 0, 0.5, 1, '#8CC5A4')
    leaf(ctx, -15, 23, -0.4, 0.8, '#569B7C')
    ctx.beginPath()
    ctx.moveTo(-39, 44)
    ctx.quadraticCurveTo(-5, 18, 26, -30)
    ctx.stroke()
  } else if (kind === 'zongzi') {
    const wrap = ctx.createLinearGradient(-35, -30, 35, 30)
    wrap.addColorStop(0, '#B9D69E')
    wrap.addColorStop(0.45, '#68A779')
    wrap.addColorStop(1, '#347861')
    ctx.fillStyle = wrap
    ctx.beginPath()
    ctx.moveTo(-1, -44)
    ctx.quadraticCurveTo(6, -47, 11, -36)
    ctx.lineTo(43, 29)
    ctx.quadraticCurveTo(47, 41, 32, 42)
    ctx.lineTo(-38, 36)
    ctx.quadraticCurveTo(-48, 34, -40, 20)
    ctx.closePath()
    ctx.fill()
    ctx.stroke()
    ctx.strokeStyle = '#DDE6BA'
    ctx.lineWidth = 3
    ctx.beginPath()
    ctx.moveTo(-27, -2)
    ctx.lineTo(38, 20)
    ctx.moveTo(20, -13)
    ctx.lineTo(-30, 35)
    ctx.stroke()
    ctx.lineWidth = 1.2
    ctx.strokeStyle = 'rgba(236, 249, 209, .6)'
    ctx.beginPath()
    ctx.moveTo(-1, -34)
    ctx.lineTo(10, 33)
    ctx.stroke()
  } else if (kind === 'blossom') {
    for (let i = 0; i < 4; i++) {
      ctx.save()
      ctx.rotate(i * Math.PI / 2 + 0.15)
      const petal = ctx.createLinearGradient(0, -45, 0, 0)
      petal.addColorStop(0, '#F8E3AC')
      petal.addColorStop(0.55, '#E4B757')
      petal.addColorStop(1, '#B9832D')
      ctx.fillStyle = petal
      ctx.strokeStyle = onDark ? '#FFE5A6' : '#B88A42'
      ctx.beginPath()
      ctx.moveTo(0, 1)
      ctx.bezierCurveTo(-33, -15, -25, -48, -5, -42)
      ctx.bezierCurveTo(18, -49, 29, -16, 0, 1)
      ctx.fill()
      ctx.stroke()
      ctx.restore()
    }
    ctx.fillStyle = '#FFF1BF'
    circle(ctx, 0, 0, 6)
    ctx.fillStyle = '#C18A34'
    circle(ctx, -1, 1, 2.5)
  } else if (kind === 'ribbon') {
    const satin = ctx.createLinearGradient(-55, -24, 55, 24)
    satin.addColorStop(0, '#B32D48')
    satin.addColorStop(0.35, '#E66D65')
    satin.addColorStop(0.65, '#C43D4D')
    satin.addColorStop(1, '#F1B0A0')
    ctx.fillStyle = satin
    ctx.beginPath()
    ctx.moveTo(-58, -22)
    ctx.bezierCurveTo(-10, 22, 14, -36, 58, -4)
    ctx.lineTo(52, 19)
    ctx.bezierCurveTo(10, -10, -16, 48, -64, 3)
    ctx.lineTo(-45, 0)
    ctx.closePath()
    ctx.fill()
    ctx.strokeStyle = '#EBC47B'
    ctx.beginPath()
    ctx.moveTo(-55, -17)
    ctx.bezierCurveTo(-10, 26, 14, -30, 56, 1)
    ctx.stroke()
  } else if (kind === 'pumpkin') {
    for (const x of [-25, 25, -12, 12, 0]) {
      const shell = ctx.createLinearGradient(x - 18, -30, x + 18, 30)
      shell.addColorStop(0, '#C66F32')
      shell.addColorStop(0.5, '#F4B45E')
      shell.addColorStop(1, '#CF7539')
      ctx.fillStyle = shell
      ctx.strokeStyle = '#AC653A'
      ctx.beginPath()
      ctx.ellipse(x, 6, 22, 35, x * -0.004, 0, Math.PI * 2)
      ctx.fill()
      ctx.stroke()
    }
    ctx.fillStyle = '#65866B'
    ctx.beginPath()
    ctx.moveTo(-7, -25)
    ctx.quadraticCurveTo(-14, -47, 7, -46)
    ctx.lineTo(3, -27)
    ctx.fill()
    ctx.fillStyle = onDark ? '#FFE3A0' : '#724F4C'
    for (const x of [-17, 17]) {
      ctx.beginPath()
      ctx.moveTo(x, -7)
      ctx.lineTo(x - 9, 6)
      ctx.lineTo(x + 8, 4)
      ctx.fill()
    }
    ctx.beginPath()
    ctx.moveTo(-23, 18)
    ctx.quadraticCurveTo(0, 38, 23, 18)
    ctx.lineTo(10, 22)
    ctx.lineTo(4, 16)
    ctx.lineTo(-4, 23)
    ctx.closePath()
    ctx.fill()
  } else if (kind === 'bat') {
    ctx.fillStyle = onDark ? '#B9A8D4' : '#79618F'
    ctx.strokeStyle = onDark ? '#D8C9E7' : '#5F5278'
    ctx.beginPath()
    ctx.moveTo(0, -4)
    ctx.bezierCurveTo(-15, -31, -31, -39, -57, -29)
    ctx.quadraticCurveTo(-44, -13, -44, 9)
    ctx.quadraticCurveTo(-30, -2, -24, 17)
    ctx.quadraticCurveTo(-10, 7, 0, 27)
    ctx.quadraticCurveTo(10, 7, 24, 17)
    ctx.quadraticCurveTo(30, -2, 44, 9)
    ctx.quadraticCurveTo(44, -13, 57, -29)
    ctx.bezierCurveTo(31, -39, 15, -31, 0, -4)
    ctx.fill()
    ctx.stroke()
    ctx.fillStyle = onDark ? '#C7B6E1' : '#746086'
    circle(ctx, 0, 2, 12)
  } else if (kind === 'crystal') {
    ctx.shadowColor = onDark ? '#CFEFFF' : 'rgba(55, 104, 138, .4)'
    ctx.shadowBlur = 4
    ctx.strokeStyle = onDark ? '#DDF3FC' : '#659AB6'
    ctx.lineWidth = 3
    for (let i = 0; i < 6; i++) {
      ctx.save()
      ctx.rotate(i * Math.PI / 3)
      ctx.beginPath()
      ctx.moveTo(0, 0)
      ctx.lineTo(0, -50)
      for (const y of [-22, -36]) {
        ctx.moveTo(-10, y - 10)
        ctx.lineTo(0, y)
        ctx.lineTo(10, y - 10)
      }
      ctx.stroke()
      ctx.restore()
    }
    ctx.fillStyle = '#F4FBFF'
    star(ctx, 6, 11, 7)
  } else if (kind === 'holly') {
    ctx.strokeStyle = '#477E66'
    leaf(ctx, -16, -13, 0.6, 1, '#5B9C78')
    leaf(ctx, 17, -8, -0.6, 1, '#82B99A')
    ctx.fillStyle = '#C65B62'
    ctx.strokeStyle = '#F2B0A7'
    for (const [x, y] of [[-10, 12], [10, 12], [0, 26]]) {
      circle(ctx, x, y, 10)
      ctx.fillStyle = '#F3B7A8'
      circle(ctx, x - 3, y - 3, 2.7)
      ctx.fillStyle = '#C65B62'
    }
  } else {
    ctx.fillStyle = onDark ? '#FBE3A8' : '#B28742'
    ctx.strokeStyle = onDark ? '#FFF2CB' : '#946E38'
    star(ctx, kind === 'star' ? 5 : 4, kind === 'star' ? 48 : 29, kind === 'star' ? 22 : 6)
    ctx.fillStyle = '#FFF1CF'
    circle(ctx, -5, -8, kind === 'star' ? 3 : 2)
  }
  sprites.set(key, canvas)
  return canvas
}

function refreshBackdrop(): void {
  const palette = backgroundPalettes.find(item => item.id === props.backgroundPalette)
  backdropLevels = []
  if (palette) {
    paletteDark = palette.mode === 'dark'
    const style = backgroundPaletteStyle(palette)
    const variables = ['--liquid-environment-aqua', '--liquid-environment-lilac', '--liquid-palette-mid', '--liquid-environment-warm', '--liquid-environment-base'] as const
    backdropLevels = variables.map(variable => {
      const [r, g, b] = String(style[variable]).split(' ').map(Number)
      return r * 0.2126 + g * 0.7152 + b * 0.0722
    })
  }
}

// Use the same four inward gradients as the glass backdrop to choose local contrast.
function onDarkBackdrop(x: number, y: number): boolean {
  if (!backdropLevels.length) return props.dark
  let brightness = paletteDark
    ? backdropLevels[0] * 0.7 + backdropLevels[1] * 0.3
    : backdropLevels[4] * 0.68 + backdropLevels[1] * 0.32
  const inset = Math.min(width, height) * 0.46
  const distances = [x, height - y, width - x, y]
  for (const distance of distances) {
    const depth = Math.max(0, Math.min(1, distance / inset))
    const index = backgroundEdgeStops.findIndex(stop => stop.position >= depth)
    const right = backgroundEdgeStops[Math.max(1, index)]
    const left = backgroundEdgeStops[Math.max(1, index) - 1]
    const progress = Math.max(0, (depth - left.position) / (right.position - left.position))
    const mode = paletteDark ? 'dark' : 'light'
    const alpha = left[mode] * (1 - progress) + right[mode] * progress
    const color = backdropLevels[left.color] * left[mode] * (1 - progress) + backdropLevels[right.color] * right[mode] * progress
    brightness = brightness * (1 - alpha) + color
  }
  return brightness < 0.52
}

function seedParticles(): void {
  const config = animations[currentPreset()]
  const lowPower = navigator.hardwareConcurrency > 0 && navigator.hardwareConcurrency <= 4
  const density = Math.sqrt(width * height / (1280 * 800))
  const count = Math.round(config.count * Math.min(lowPower ? 1 : 1.8, Math.max(0.9, density * 1.35)))
  particles = Array.from({ length: count }, (_, index) => {
    const kind = config.motifs[(index + Math.floor(index / config.motifs.length)) % config.motifs.length]
    const accent = kind === 'spark'
    return {
      // Stagger horizontal bands independently from height to avoid vertical columns.
      lane: ((index * 0.61803398875) % 1) * 0.94 + 0.03,
      depth: index % 3 / 2,
      drift: (index % 2 === 0 ? 1 : -1) * (7 + Math.random() * 12),
      cluster: !accent && index % 3 === 0,
      y: height * (index + Math.random() * 0.7) / count,
      size: config.size * (0.75 + index % 3 * 0.28) * (accent ? 0.5 : 1),
      speed: config.speed * (0.65 + index % 3 * 0.3),
      phase: Math.random() * Math.PI * 2,
      rotation: (Math.random() - 0.5) * 0.5,
      kind,
      accent,
    }
  })
  for (const kind of new Set<Motif>([...config.motifs, 'spark'])) {
    sprite(kind, true)
    sprite(kind, false)
  }
}

function resize(): void {
  const canvas = canvasRef.value
  if (!canvas) return
  const previousHeight = height
  width = window.innerWidth
  height = window.innerHeight
  dpr = seasonalRenderScale(width, height, window.devicePixelRatio)
  canvas.width = Math.round(width * dpr)
  canvas.height = Math.round(height * dpr)
  canvas.style.width = `${width}px`
  canvas.style.height = `${height}px`
  if (!particles.length) {
    seedParticles()
  } else if (previousHeight) {
    for (const particle of particles) particle.y *= height / previousHeight
  }
}

function drawFireworks(ctx: CanvasRenderingContext2D): void {
  const colors = ['#D6A548', '#719FCB', '#C491AD']
  for (let burst = 0; burst < 4; burst++) {
    const age = (elapsed + 1.4 + burst * 2.7) % 11
    if (age > 4) continue
    const x = width * [0.18, 0.73, 0.43, 0.85][burst]
    const y = height * [0.23, 0.72, 0.14, 0.38][burst]
    const radius = Math.min(125, width * 0.13, height * 0.19)
    const onDark = onDarkBackdrop(x, y)
    ctx.save()
    ctx.translate(x, y)
    ctx.lineCap = 'round'
    ctx.shadowColor = onDark ? 'rgba(255, 219, 148, .6)' : 'rgba(46, 75, 110, .3)'
    ctx.shadowBlur = onDark ? 5 : 1.5
    if (age < 0.65) {
      const rise = age / 0.65
      ctx.globalAlpha *= 0.65 * Math.sin(rise * Math.PI)
      ctx.strokeStyle = onDark ? '#F5D69B' : '#BC924F'
      ctx.lineWidth = 2
      ctx.beginPath()
      ctx.moveTo(0, radius * (1.3 - rise))
      ctx.lineTo(0, radius * (1.3 - rise) + 18)
      ctx.stroke()
    } else {
      const progress = (age - 0.65) / 3.35
      const expansion = 1 - Math.pow(1 - progress, 3)
      ctx.globalAlpha *= Math.pow(1 - progress, 0.9) * 0.8
      for (let ray = 0; ray < 40; ray++) {
        const angle = ray * Math.PI * 2 / 40
        const reach = radius * expansion * (ray % 3 === 0 ? 0.72 : 1)
        const gravity = progress * progress * 27
        const tipX = Math.cos(angle) * reach
        const tipY = Math.sin(angle) * reach + gravity
        ctx.strokeStyle = onDark ? ['#F9DFA0', '#AED6F4', '#E3B6D4'][ray % 3] : colors[ray % 3]
        ctx.lineWidth = ray % 3 === 0 ? 1.3 : 2
        ctx.beginPath()
        ctx.moveTo(tipX * 0.72, tipY * 0.72)
        ctx.quadraticCurveTo(tipX * 0.9, tipY - 3, tipX, tipY)
        ctx.stroke()
        ctx.fillStyle = onDark ? '#FFF0C3' : '#A9864E'
        circle(ctx, tipX, tipY, 1.8)
        // A delayed inner bloom gives each firework a second, smaller crown.
        const innerExpansion = Math.max(0, 1 - Math.pow(1 - Math.max(0, progress - 0.12), 3))
        const innerReach = radius * innerExpansion * 0.58
        const innerAngle = angle + Math.PI / 40
        const innerX = Math.cos(innerAngle) * innerReach
        const innerY = Math.sin(innerAngle) * innerReach + gravity * 0.55
        ctx.beginPath()
        ctx.moveTo(innerX * 0.8, innerY * 0.8)
        ctx.lineTo(innerX, innerY)
        ctx.stroke()
      }
    }
    ctx.restore()
  }
}

function drawMoon(ctx: CanvasRenderingContext2D): void {
  const x = width * 0.88
  const y = Math.min(height * 0.19, 190)
  const radius = Math.min(37, width * 0.045)
  const onDark = onDarkBackdrop(x, y)
  ctx.save()
  ctx.globalAlpha *= 0.75 + Math.sin(elapsed * 0.4) * 0.08
  ctx.shadowColor = onDark ? 'rgba(248, 222, 161, .5)' : 'rgba(141, 112, 59, .25)'
  ctx.shadowBlur = 20
  const moon = ctx.createRadialGradient(x - radius * 0.3, y - radius * 0.35, 0, x, y, radius)
  moon.addColorStop(0, '#FFF4CE')
  moon.addColorStop(0.7, '#F4DF9C')
  moon.addColorStop(1, '#C9B073')
  ctx.fillStyle = moon
  circle(ctx, x, y, radius)
  ctx.shadowBlur = 0
  ctx.fillStyle = 'rgba(180, 151, 89, .13)'
  circle(ctx, x + radius * 0.3, y - radius * 0.25, radius * 0.24)
  circle(ctx, x - radius * 0.15, y + radius * 0.4, radius * 0.17)
  circle(ctx, x - radius * 0.45, y - radius * 0.1, radius * 0.12)
  ctx.restore()
}

// A small procession passes along alternating upper and lower arcs.
// Its pause between passages keeps the stronger foreground movement intermittent.
function drawSeasonalProcession(ctx: CanvasRenderingContext2D): void {
  const preset = currentPreset()
  if (preset === 'fireworks') return
  const lowPower = navigator.hardwareConcurrency > 0 && navigator.hardwareConcurrency <= 4
  const cycle = Math.floor(elapsed / 15)
  const age = elapsed % 15
  const reverse = cycle % 2 === 1
  const config = animations[preset]
  const motifs = config.motifs.filter(kind => kind !== 'spark')
  const count = lowPower ? 4 : 7
  for (let index = 0; index < count; index++) {
    const progress = (age - index * 0.48) / 8.5
    if (progress <= 0 || progress >= 1) continue
    const travel = progress * progress * (3 - 2 * progress)
    const x = width * (reverse ? 1.16 - travel * 1.32 : -0.16 + travel * 1.32)
    const arc = Math.sin(progress * Math.PI)
    const band = reverse ? 0.83 - arc * 0.15 : 0.15 + arc * 0.13
    const y = height * band + Math.sin(progress * Math.PI * 3 + index) * 24
    const onDark = onDarkBackdrop(x, y)
    const kind = motifs[index % motifs.length]
    const size = config.size * (index === 0 ? 1.15 : 0.7 + index % 3 * 0.18)
    const fade = Math.min(1, progress * 7, (1 - progress) * 7)
    ctx.save()
    ctx.globalAlpha *= fade * (onDark ? 0.87 : 0.78)
    ctx.translate(x, y)
    ctx.rotate(Math.sin(progress * Math.PI * 2 + index) * 0.24)
    if (kind === 'bat') ctx.scale(1, 0.8 + Math.sin(elapsed * 4 + index) * 0.2)
    ctx.drawImage(sprite(kind, onDark), -size / 2, -size / 2, size, size)
    // Sparkles trail the procession with staggered spacing and brightness.
    for (let glint = 0; glint < 3; glint++) {
      const sparkSize = 9 + glint * 3
      const offsetX = (reverse ? 1 : -1) * (size * 0.45 + glint * 18)
      const offsetY = Math.sin(elapsed * 1.8 + index + glint) * 16
      ctx.drawImage(sprite('spark', onDark), offsetX, offsetY, sparkSize, sparkSize)
    }
    ctx.restore()
  }
}

// Theme-specific secondary motion adds activity between the larger motifs.
function drawAtmosphere(ctx: CanvasRenderingContext2D): void {
  const preset = currentPreset()
  const lowPower = navigator.hardwareConcurrency > 0 && navigator.hardwareConcurrency <= 4
  const count = lowPower ? 12 : 22
  for (let index = 0; index < count; index++) {
    const phase = index * 2.399963
    const duration = 7 + index % 5 * 1.5
    const progress = (elapsed / duration + index * 0.381966) % 1
    const rising = preset === 'lantern' || preset === 'bamboo' || preset === 'spooky'
    const lane = (index * 0.618034) % 1
    const x = width * lane + Math.sin(progress * Math.PI * 2 + phase) * 32
    const y = height * (rising ? 1 - progress : progress)
    const onDark = onDarkBackdrop(x, y)
    const envelope = Math.min(1, progress * 8, (1 - progress) * 8)
    const flicker = 0.55 + Math.sin(elapsed * 1.7 + phase) * 0.3
    const center = Math.sin(lane * Math.PI) * Math.sin(progress * Math.PI)
    ctx.save()
    ctx.translate(x, y)
    ctx.globalAlpha *= envelope * (1 - center * 0.45)
    ctx.lineCap = 'round'
    if (preset === 'bamboo' || preset === 'lantern') {
      // Fireflies trace short, curved paths. Lantern embers rise in a warmer hue.
      const green = preset === 'bamboo'
      ctx.fillStyle = onDark ? (green ? '#D9EDAC' : '#FFE1A0') : (green ? '#6C9761' : '#BC843D')
      ctx.strokeStyle = onDark ? (green ? 'rgba(187, 225, 145, .35)' : 'rgba(248, 201, 112, .4)')
        : (green ? 'rgba(100, 143, 85, .3)' : 'rgba(173, 124, 62, .3)')
      ctx.globalAlpha *= flicker
      ctx.beginPath()
      ctx.moveTo(-9, 16)
      ctx.quadraticCurveTo(-14 + Math.sin(elapsed + phase) * 9, 9, 0, 0)
      ctx.stroke()
      circle(ctx, 0, 0, 1.8 + flicker)
      ctx.globalAlpha *= 0.22
      circle(ctx, 0, 0, 6)
    } else if (preset === 'gold_bokeh') {
      // Small confetti twists around its long axis with alternating satin faces.
      ctx.rotate(phase + elapsed * 0.7)
      ctx.scale(0.25 + Math.abs(Math.sin(elapsed * 1.6 + phase)) * 0.75, 1)
      ctx.fillStyle = index % 2 ? (onDark ? '#F1C878' : '#B88A3D') : '#CC6473'
      ctx.beginPath()
      ctx.moveTo(-3, -8)
      ctx.bezierCurveTo(5, -4, -5, 3, 3, 8)
      ctx.lineTo(7, 7)
      ctx.bezierCurveTo(-1, 2, 9, -5, 1, -9)
      ctx.closePath()
      ctx.fill()
    } else if (preset === 'osmanthus') {
      // Loose petals tumble independently from the full flowers.
      ctx.rotate(phase + elapsed * 0.55)
      ctx.scale(0.35 + Math.abs(Math.sin(elapsed + phase)) * 0.65, 1)
      ctx.fillStyle = onDark ? '#F3D08A' : '#C69547'
      ctx.beginPath()
      ctx.ellipse(0, 0, 3, 6, 0.5, 0, Math.PI * 2)
      ctx.fill()
    } else if (preset === 'spooky') {
      // Small wisps curl upward with a translucent tail and two pinprick eyes.
      ctx.globalAlpha *= 0.4 + flicker * 0.35
      ctx.fillStyle = onDark ? '#D4C6EA' : '#9985B3'
      ctx.beginPath()
      ctx.moveTo(-6, 0)
      ctx.bezierCurveTo(-7, -12, 8, -13, 7, -1)
      ctx.quadraticCurveTo(4, 7, 9 + Math.sin(elapsed * 2 + phase) * 4, 14)
      ctx.quadraticCurveTo(-4, 10, -6, 0)
      ctx.fill()
      ctx.fillStyle = onDark ? '#79658E' : '#F4EFFA'
      circle(ctx, -2, -3, 0.9)
      circle(ctx, 3, -3, 0.9)
    } else {
      // Snow diamonds and New Year stars blink at different rhythms.
      const pulse = Math.pow(Math.max(0, Math.sin(elapsed * 1.3 + phase)), 5)
      ctx.globalAlpha *= 0.3 + pulse * 0.65
      ctx.strokeStyle = preset === 'snow'
        ? (onDark ? '#D7F1FA' : '#76A3B8') : (onDark ? '#FFE0A1' : '#B08A45')
      ctx.lineWidth = 1
      const arm = 2 + pulse * 4
      ctx.rotate(phase + elapsed * 0.15)
      ctx.beginPath()
      ctx.moveTo(-arm, 0)
      ctx.lineTo(arm, 0)
      ctx.moveTo(0, -arm)
      ctx.lineTo(0, arm)
      ctx.stroke()
      if (preset === 'snow') {
        ctx.fillStyle = onDark ? '#EFFAFF' : '#82ABBF'
        circle(ctx, 10 * Math.sin(elapsed * 0.7 + phase), 14, 1.4)
      }
    }
    ctx.restore()
  }
}

function draw(ts: number): void {
  frame = null
  if (!shouldRun()) {
    stop()
    return
  }
  const dt = frameClock.step(ts)
  if (dt === null) {
    frame = requestAnimationFrame(draw)
    return
  }
  const ctx = canvasRef.value?.getContext('2d')
  if (!ctx) return
  elapsed += dt
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  ctx.clearRect(0, 0, width, height)
  ctx.globalAlpha = Math.min(1, elapsed / 0.7)
  if (currentPreset() === 'fireworks') drawFireworks(ctx)
  if (currentPreset() === 'osmanthus') drawMoon(ctx)
  drawAtmosphere(ctx)
  drawSeasonalProcession(ctx)
  const entrance = Math.min(1, elapsed / 0.7)
  for (const particle of particles) {
    const breeze = Math.sin(elapsed * 0.45 + particle.phase * 0.3)
    particle.y += particle.speed * dt * (1 + breeze * 0.22)
    particle.lane += particle.drift * dt * (1 + breeze * 0.65) / Math.max(1, width)
    if (particle.y > height + 80) particle.y = -75
    if (particle.y < -80) particle.y = height + 75
    if (particle.lane > 1.08) particle.lane = -0.08
    if (particle.lane < -0.08) particle.lane = 1.08
    const sway = Math.sin(elapsed * 0.65 + particle.phase)
    const x = width * particle.lane + sway * (particle.kind === 'bat' ? 42 : 20)
    const edgeFade = Math.max(0, Math.min(1, (particle.y + 60) / 85, (height + 60 - particle.y) / 85))
    const interior = Math.sin(Math.max(0, Math.min(1, x / width)) * Math.PI)
      * Math.sin(Math.max(0, Math.min(1, particle.y / height)) * Math.PI)
    const onDark = onDarkBackdrop(x, particle.y)
    ctx.save()
    const opacity = onDark ? 0.84 : 0.76
    ctx.globalAlpha = entrance * edgeFade * (particle.accent ? 0.68 : opacity)
      * (1 - interior * 0.36) * (0.78 + particle.depth * 0.22)
      * (particle.accent ? 0.65 + Math.sin(elapsed * 1.8 + particle.phase) * 0.3 : 1)
    ctx.translate(x, particle.y)
    // Small companions follow the same breeze with a delay, forming loose clusters.
    if (particle.cluster) {
      const companion = particle.kind === 'blossom' || particle.kind === 'leaf' || particle.kind === 'crystal'
        ? particle.kind : 'spark'
      for (let satellite = 0; satellite < 3; satellite++) {
        const distance = particle.size * (0.65 + satellite * 0.38)
        const angle = particle.phase + satellite * 1.8 + elapsed * 0.12
        const size = particle.size * (0.32 - satellite * 0.055)
        const offsetX = Math.cos(angle) * distance - particle.drift * satellite * 0.5
        const offsetY = Math.sin(angle) * distance - Math.sign(particle.speed) * satellite * 9
        ctx.drawImage(sprite(companion, onDark), offsetX - size / 2, offsetY - size / 2, size, size)
      }
    }
    if (particle.accent) {
      ctx.strokeStyle = onDark ? 'rgba(255, 227, 172, .48)' : 'rgba(153, 118, 65, .36)'
      ctx.lineWidth = 1.2
      ctx.beginPath()
      ctx.moveTo(-particle.drift * 0.2, -particle.speed * 0.22)
      ctx.quadraticCurveTo(-particle.drift * 0.8 + sway * 8, -particle.speed * 0.65,
        -particle.drift * 1.3 + sway * 12, -particle.speed * 1.1)
      ctx.stroke()
    }
    let rotation = particle.rotation + sway * 0.14
    if (particle.kind === 'lantern' || particle.kind === 'pumpkin') rotation = sway * 0.1
    ctx.rotate(rotation)
    if (particle.kind === 'leaf' || particle.kind === 'blossom' || particle.kind === 'ribbon') {
      ctx.scale(0.8 + Math.sin(elapsed * 0.6 + particle.phase) * 0.2, 1)
    }
    if (particle.kind === 'bat') ctx.scale(1, 0.75 + Math.sin(elapsed * 2 + particle.phase) * 0.25)
    if (particle.kind === 'lantern' || particle.kind === 'pumpkin') {
      ctx.shadowColor = onDark ? 'rgba(255, 180, 78, .55)' : 'rgba(222, 143, 58, .3)'
      ctx.shadowBlur = (10 + particle.depth * 8) * (0.85 + sway * 0.15)
    }
    ctx.drawImage(sprite(particle.kind, onDark), -particle.size / 2, -particle.size / 2, particle.size, particle.size)
    ctx.restore()
  }
  ctx.globalAlpha = 1
  frame = requestAnimationFrame(draw)
}

function stop(): void {
  if (frame !== null) cancelAnimationFrame(frame)
  frame = null
  frameClock.reset()
  const canvas = canvasRef.value
  const ctx = canvas?.getContext('2d')
  if (canvas && ctx) {
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.clearRect(0, 0, canvas.width, canvas.height)
  }
}

function sync(): void {
  if (!shouldRun()) {
    stop()
    return
  }
  void nextTick(() => {
    const canvas = canvasRef.value
    if (!canvas || !shouldRun()) return
    if (!particles.length || canvas.width !== Math.round(width * dpr) || width !== innerWidth || height !== innerHeight) resize()
    if (frame === null) frame = requestAnimationFrame(draw)
  })
}

watch(() => props.preset, () => {
  particles = []
  elapsed = 0
  sync()
})
watch(() => [props.dark, props.backgroundPalette], () => {
  refreshBackdrop()
  sync()
})
watch(() => props.active, sync)

onMounted(() => {
  reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)')
  reducedMotion.addEventListener('change', sync)
  window.addEventListener('resize', resize, { passive: true })
  stopActivity = onBackgroundActivityChange(sync)
  stopPerformance = onPerformanceModeChange(sync)
  refreshBackdrop()
  sync()
})

onUnmounted(() => {
  stop()
  reducedMotion?.removeEventListener('change', sync)
  window.removeEventListener('resize', resize)
  stopActivity?.()
  stopPerformance?.()
  sprites.clear()
})
</script>

<template>
  <canvas
    v-if="active && preset !== 'off'"
    ref="canvasRef"
    class="seasonal-effects-canvas"
    :data-preset="currentPreset()"
    :data-background-palette="backgroundPalette || 'default'"
    aria-hidden="true"
  ></canvas>
</template>

<style scoped>
.seasonal-effects-canvas {
  position: fixed;
  inset: 0;
  z-index: 65;
  pointer-events: none;
  user-select: none;
}
</style>
