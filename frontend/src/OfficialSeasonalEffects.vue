<script setup lang="ts">
// 作者：Lethe；创建日期：2026-12-26。
// 官网多节日轻量动态氛围特效层（零依赖 Canvas 2D），用于春节、元旦、端午、中秋、国庆与万圣节；
// 圣诞节保留独立的 OfficialSeasonalSnow.vue 高拟真飘雪精灵。
import { nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { isPerformanceMode, onPerformanceModeChange } from './performanceMode'
import type { FxPreset } from './holidayRegistry'

const props = defineProps<{
  active: boolean
  dark: boolean
  preset?: FxPreset | 'off' | string
}>()

const canvasRef = ref<HTMLCanvasElement | null>(null)

interface Particle {
  x: number
  y: number
  size: number
  vx: number
  vy: number
  swayAmp: number
  swayFreq: number
  phase: number
  rot: number
  rotSpeed: number
  alpha: number
  color: string
  kind: 'circle' | 'star' | 'petal' | 'leaf'
}

const FRAME_INTERVAL = 1000 / 30

let rafId: number | null = null
let lastTs = 0
let elapsed = 0
let width = 0
let height = 0
let particles: Particle[] = []
let glowSprites = new Map<string, HTMLCanvasElement>()
let stopPerfWatch: (() => void) | undefined

function getGlowSprite(color: string): HTMLCanvasElement {
  const cached = glowSprites.get(color)
  if (cached) return cached
  const size = 64
  const half = size / 2
  const c = document.createElement('canvas')
  c.width = size
  c.height = size
  const gctx = c.getContext('2d')!
  const grad = gctx.createRadialGradient(half, half, 0, half, half, half)
  grad.addColorStop(0, hexWithAlpha(color, 0.95))
  grad.addColorStop(0.45, hexWithAlpha(color, 0.38))
  grad.addColorStop(1, hexWithAlpha(color, 0))
  gctx.fillStyle = grad
  gctx.beginPath()
  gctx.arc(half, half, half, 0, Math.PI * 2)
  gctx.fill()
  glowSprites.set(color, c)
  return c
}

function currentPreset(): Exclude<FxPreset, 'snow'> {
  switch (props.preset) {
    case 'lantern':
    case 'fireworks':
    case 'bamboo':
    case 'osmanthus':
    case 'gold_bokeh':
    case 'spooky':
      return props.preset
    default:
      return 'lantern'
  }
}

function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia('(prefers-reduced-motion: reduce)').matches
    : false
}

function shouldRun(): boolean {
  return props.active && props.preset !== 'off' && props.preset !== 'snow' && !document.hidden && !isPerformanceMode() && !prefersReducedMotion()
}

function hexWithAlpha(hex: string, alpha: number): string {
  const clean = hex.replace('#', '')
  if (clean.length !== 6) return `rgba(255, 224, 160, ${alpha})`
  const r = parseInt(clean.slice(0, 2), 16)
  const g = parseInt(clean.slice(2, 4), 16)
  const b = parseInt(clean.slice(4, 6), 16)
  return `rgba(${r}, ${g}, ${b}, ${alpha})`
}

function paletteFor(preset: Exclude<FxPreset, 'snow'>, dark: boolean): string[] {
  if (preset === 'lantern') return dark ? ['#f5c46b', '#f28b5b', '#e25343'] : ['#f6c86b', '#f39f63', '#f5b87a']
  if (preset === 'fireworks') return dark ? ['#fff0b8', '#f0c46c', '#8ab4f8'] : ['#7ca2e8', '#eac15f', '#9cb7ed']
  if (preset === 'bamboo') return dark ? ['#7cd4a6', '#52b788', '#e8d08e'] : ['#5ca882', '#7ac09a', '#d7be7a']
  if (preset === 'osmanthus') return dark ? ['#f6d884', '#e5b954', '#b8ccf5'] : ['#ebc15e', '#f0d07a', '#9eb0dc']
  if (preset === 'gold_bokeh') return dark ? ['#f6cb6a', '#e8a24a', '#de5b52'] : ['#f6d27a', '#f2b166', '#e88b76']
  return dark ? ['#f5a044', '#b794f4', '#fbcf7a'] : ['#eb9d54', '#9e7fd4', '#f4c77c']
}

function seedParticles(): void {
  const preset = currentPreset()
  const colors = paletteFor(preset, props.dark)
  const area = Math.max(1, width * height)
  const baseCount = preset === 'fireworks' || preset === 'gold_bokeh' ? 40 : 34
  const count = Math.max(16, Math.min(72, Math.round((area / (1280 * 800)) * baseCount)))
  particles = []
  for (let i = 0; i < count; i++) {
    const color = colors[i % colors.length]
    const rising = preset === 'lantern' || preset === 'gold_bokeh' || (preset === 'spooky' && i % 2 === 0)
    const speedBase =
      preset === 'bamboo' ? 18 + Math.random() * 22
        : preset === 'osmanthus' ? 16 + Math.random() * 18
          : preset === 'lantern' ? 12 + Math.random() * 18
            : 8 + Math.random() * 14
    const kind: Particle['kind'] =
      preset === 'fireworks' ? (i % 3 === 0 ? 'star' : 'circle')
        : preset === 'bamboo' ? (i % 2 === 0 ? 'leaf' : 'circle')
          : preset === 'osmanthus' ? (i % 2 === 0 ? 'petal' : 'circle')
            : 'circle'
    const size =
      preset === 'gold_bokeh' ? 6 + Math.random() * 15
        : kind === 'leaf' ? 5 + Math.random() * 6
          : kind === 'petal' ? 3.5 + Math.random() * 4
            : kind === 'star' ? 3.5 + Math.random() * 4.5
              : 1.8 + Math.random() * 3.8
    particles.push({
      x: Math.random() * width,
      y: Math.random() * height,
      size,
      vx: preset === 'bamboo' ? 12 + Math.random() * 15 : (Math.random() - 0.5) * 9,
      vy: rising ? -speedBase : speedBase,
      swayAmp: 8 + Math.random() * 16,
      swayFreq: 0.4 + Math.random() * 0.85,
      phase: Math.random() * Math.PI * 2,
      rot: Math.random() * Math.PI * 2,
      rotSpeed: (Math.random() - 0.5) * 1.1,
      alpha: preset === 'gold_bokeh' ? 0.1 + Math.random() * 0.16 : 0.28 + Math.random() * 0.42,
      color,
      kind,
    })
  }
}

function resizeCanvas(): void {
  const canvas = canvasRef.value
  if (!canvas) return
  width = window.innerWidth
  height = window.innerHeight
  // 柔和氛围粒子使用 1x 像素密度，高分屏显存与填充量直降 75%。
  canvas.width = Math.max(1, Math.round(width))
  canvas.height = Math.max(1, Math.round(height))
  canvas.style.width = `${width}px`
  canvas.style.height = `${height}px`
}

function drawParticle(ctx: CanvasRenderingContext2D, p: Particle, preset: Exclude<FxPreset, 'snow'>): void {
  const twinkle = preset === 'fireworks' || preset === 'spooky'
    ? 0.55 + 0.45 * Math.sin(elapsed * 2.1 + p.phase)
    : 1
  const lightScale = props.dark ? 1 : (preset === 'gold_bokeh' || preset === 'lantern' ? 0.46 : 0.56)
  ctx.globalAlpha = Math.max(0.04, Math.min(0.82, p.alpha * twinkle * lightScale))

  if (p.kind === 'circle') {
    if (preset === 'gold_bokeh' || preset === 'lantern' || preset === 'spooky') {
      const radius = p.size * 1.55
      const sprite = getGlowSprite(p.color)
      ctx.drawImage(sprite, p.x - radius, p.y - radius, radius * 2, radius * 2)
    } else {
      ctx.fillStyle = p.color
      ctx.beginPath()
      ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2)
      ctx.fill()
    }
    return
  }

  const cos = Math.cos(p.rot)
  const sin = Math.sin(p.rot)
  ctx.setTransform(cos, sin, -sin, cos, p.x, p.y)
  ctx.fillStyle = p.color

  if (p.kind === 'star') {
    const r = p.size
    ctx.beginPath()
    ctx.moveTo(0, -r)
    ctx.lineTo(r * 0.26, -r * 0.26)
    ctx.lineTo(r, 0)
    ctx.lineTo(r * 0.26, r * 0.26)
    ctx.lineTo(0, r)
    ctx.lineTo(-r * 0.26, r * 0.26)
    ctx.lineTo(-r, 0)
    ctx.lineTo(-r * 0.26, -r * 0.26)
    ctx.closePath()
    ctx.fill()
  } else if (p.kind === 'leaf') {
    const r = p.size
    ctx.beginPath()
    ctx.moveTo(-r, 0)
    ctx.quadraticCurveTo(0, -r * 0.65, r, 0)
    ctx.quadraticCurveTo(0, r * 0.65, -r, 0)
    ctx.fill()
  } else {
    ctx.beginPath()
    ctx.ellipse(0, 0, p.size, p.size * 0.55, 0, 0, Math.PI * 2)
    ctx.fill()
  }
  ctx.setTransform(1, 0, 0, 1, 0, 0)
}

function tick(ts: number): void {
  if (!shouldRun()) {
    stopLoop()
    return
  }
  const canvas = canvasRef.value
  const ctx = canvas?.getContext('2d')
  if (!canvas || !ctx) {
    stopLoop()
    return
  }
  if (lastTs && ts - lastTs < FRAME_INTERVAL) {
    rafId = requestAnimationFrame(tick)
    return
  }
  const dt = lastTs ? Math.min(0.08, (ts - lastTs) / 1000) : 0.033
  lastTs = ts
  elapsed += dt
  const preset = currentPreset()

  ctx.setTransform(1, 0, 0, 1, 0, 0)
  ctx.clearRect(0, 0, width, height)
  for (const p of particles) {
    const sway = Math.sin(elapsed * p.swayFreq + p.phase) * p.swayAmp * dt
    p.x += p.vx * dt + sway
    p.y += p.vy * dt
    p.rot += p.rotSpeed * dt

    if (p.vy > 0 && p.y > height + 24) {
      p.y = -20
      p.x = Math.random() * width
    } else if (p.vy < 0 && p.y < -24) {
      p.y = height + 20
      p.x = Math.random() * width
    }
    if (p.x > width + 24) p.x = -20
    else if (p.x < -24) p.x = width + 20

    drawParticle(ctx, p, preset)
  }
  ctx.globalAlpha = 1
  rafId = requestAnimationFrame(tick)
}

function stopLoop(): void {
  if (rafId !== null) {
    cancelAnimationFrame(rafId)
    rafId = null
  }
  lastTs = 0
}

function startLoop(): void {
  stopLoop()
  if (!shouldRun()) return
  void nextTick(() => {
    if (!shouldRun()) return
    resizeCanvas()
    seedParticles()
    rafId = requestAnimationFrame(tick)
  })
}

function handleVisibility(): void {
  if (document.hidden) stopLoop()
  else startLoop()
}

function handleResize(): void {
  if (!canvasRef.value) return
  resizeCanvas()
  seedParticles()
}

watch(() => [props.active, props.preset, props.dark], () => {
  if (shouldRun()) startLoop()
  else stopLoop()
})

onMounted(() => {
  document.addEventListener('visibilitychange', handleVisibility)
  window.addEventListener('resize', handleResize, { passive: true })
  stopPerfWatch = onPerformanceModeChange(() => {
    if (shouldRun()) startLoop()
    else stopLoop()
  })
  if (shouldRun()) startLoop()
})

onUnmounted(() => {
  stopLoop()
  stopPerfWatch?.()
  document.removeEventListener('visibilitychange', handleVisibility)
  window.removeEventListener('resize', handleResize)
})
</script>

<template>
  <canvas
    v-if="active && preset !== 'off' && preset !== 'snow'"
    ref="canvasRef"
    class="yd-seasonal-effects"
    aria-hidden="true"
  ></canvas>
</template>

<style scoped>
.yd-seasonal-effects {
  position: fixed;
  inset: 0;
  z-index: 0;
  pointer-events: none;
  user-select: none;
}
</style>
