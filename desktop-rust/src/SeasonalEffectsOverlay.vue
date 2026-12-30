<script setup lang="ts">
// 作者：Lethe；创建日期：2026-12-26。
// 统一多节日动态氛围特效层（零依赖 Canvas 2D）：
// - snow（圣诞）：轻盈飘雪与柔和光斑；
// - lantern（春节）：缓升暖金灯火微粒与微红花屑；
// - fireworks（元旦）：微距星尘闪烁与克制香槟光粒；
// - bamboo（端午）：斜风竹叶影与露光；
// - osmanthus（中秋）：轻盈飘落的淡金桂花瓣与月华微尘；
// - gold_bokeh（国庆）：慢速浮散的暖金光斑；
// - spooky（万圣）：暖橘与幽紫萤火微光。
// 未启用时不挂载 canvas 且零 RAF 开销；窗口隐藏、性能模式或系统减少动效时自动暂停。
import { nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { isPerformanceMode, onPerformanceModeChange } from './performanceMode'
import { isBackgroundInactive, onBackgroundActivityChange } from './backgroundActivity'
import { createSeasonalFrameClock, seasonalRenderScale } from './seasonalRendering'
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
  glow: HTMLCanvasElement | null
  kind: 'circle' | 'star' | 'petal' | 'leaf' | 'flake'
}

let rafId: number | null = null
const frameClock = createSeasonalFrameClock()
let elapsed = 0
let width = 0
let height = 0
let dpr = 1
let particles: Particle[] = []
let stopPerfWatch: (() => void) | undefined
let stopBackgroundWatch: (() => void) | undefined

function currentPreset(): FxPreset {
  switch (props.preset) {
    case 'lantern':
    case 'fireworks':
    case 'bamboo':
    case 'osmanthus':
    case 'gold_bokeh':
    case 'spooky':
    case 'snow':
      return props.preset
    default:
      return 'snow'
  }
}

function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia('(prefers-reduced-motion: reduce)').matches
    : false
}

function shouldRun(): boolean {
  return props.active && props.preset !== 'off' && !isBackgroundInactive() && !isPerformanceMode() && !prefersReducedMotion()
}

function hexWithAlpha(hex: string, alpha: number): string {
  const clean = hex.replace('#', '')
  if (clean.length !== 6) return `rgba(255, 224, 160, ${alpha})`
  const r = parseInt(clean.slice(0, 2), 16)
  const g = parseInt(clean.slice(2, 4), 16)
  const b = parseInt(clean.slice(4, 6), 16)
  return `rgba(${r}, ${g}, ${b}, ${alpha})`
}

function paletteFor(preset: FxPreset, dark: boolean): string[] {
  if (preset === 'lantern') return dark ? ['#f5c46b', '#f28b5b', '#e25343'] : ['#f6c86b', '#f39f63', '#f5b87a']
  if (preset === 'fireworks') return dark ? ['#fff0b8', '#f0c46c', '#8ab4f8'] : ['#7ca2e8', '#eac15f', '#9cb7ed']
  if (preset === 'bamboo') return dark ? ['#7cd4a6', '#52b788', '#e8d08e'] : ['#5ca882', '#7ac09a', '#d7be7a']
  if (preset === 'osmanthus') return dark ? ['#f6d884', '#e5b954', '#b8ccf5'] : ['#ebc15e', '#f0d07a', '#9eb0dc']
  if (preset === 'gold_bokeh') return dark ? ['#f6cb6a', '#e8a24a', '#de5b52'] : ['#f6d27a', '#f2b166', '#e88b76']
  if (preset === 'spooky') return dark ? ['#f5a044', '#b794f4', '#fbcf7a'] : ['#eb9d54', '#9e7fd4', '#f4c77c']
  return dark ? ['#fff8ea', '#f5ead6', '#ffffff'] : ['#ffffff', '#eaf2f6', '#dce6ed']
}

function createGlowSprite(color: string): HTMLCanvasElement {
  const sprite = document.createElement('canvas')
  sprite.width = sprite.height = 96
  const ctx = sprite.getContext('2d')
  if (!ctx) return sprite
  const grad = ctx.createRadialGradient(48, 48, 0, 48, 48, 48)
  grad.addColorStop(0, hexWithAlpha(color, 0.95))
  grad.addColorStop(0.45, hexWithAlpha(color, 0.38))
  grad.addColorStop(1, hexWithAlpha(color, 0))
  ctx.fillStyle = grad
  ctx.fillRect(0, 0, 96, 96)
  return sprite
}

function seedParticles(): void {
  const preset = currentPreset()
  const colors = paletteFor(preset, props.dark)
  // 同色柔光只生成一次，逐帧复用位图，避免每个粒子反复创建渐变。
  const glows = preset === 'gold_bokeh' || preset === 'lantern' || preset === 'spooky'
    ? colors.map(createGlowSprite) : []
  const area = Math.max(1, width * height)
  const baseCount = preset === 'snow' ? 68 : preset === 'fireworks' || preset === 'gold_bokeh' ? 44 : 40
  const count = Math.max(20, Math.min(88, Math.round((area / (1280 * 800)) * baseCount)))
  particles = []
  for (let i = 0; i < count; i++) {
    const color = colors[i % colors.length]
    const rising = preset === 'lantern' || preset === 'gold_bokeh' || (preset === 'spooky' && i % 2 === 0)
    const speedBase =
      preset === 'snow' ? 22 + Math.random() * 34
        : preset === 'bamboo' ? 20 + Math.random() * 24
          : preset === 'osmanthus' ? 18 + Math.random() * 20
            : preset === 'lantern' ? 14 + Math.random() * 20
              : 8 + Math.random() * 14
    const kind: Particle['kind'] =
      preset === 'snow' ? (i % 5 === 0 ? 'flake' : 'circle')
        : preset === 'fireworks' ? (i % 3 === 0 ? 'star' : 'circle')
          : preset === 'bamboo' ? (i % 2 === 0 ? 'leaf' : 'circle')
            : preset === 'osmanthus' ? (i % 2 === 0 ? 'petal' : 'circle')
              : 'circle'
    const size =
      preset === 'gold_bokeh' ? 6 + Math.random() * 16
        : kind === 'flake' ? 5 + Math.random() * 7
          : kind === 'leaf' ? 5 + Math.random() * 6
            : kind === 'petal' ? 3.5 + Math.random() * 4
              : kind === 'star' ? 3.5 + Math.random() * 4.5
                : 1.8 + Math.random() * 3.8
    particles.push({
      x: Math.random() * width,
      y: Math.random() * height,
      size,
      vx: preset === 'bamboo' ? 14 + Math.random() * 16 : (Math.random() - 0.5) * 10,
      vy: rising ? -speedBase : speedBase,
      swayAmp: 8 + Math.random() * 18,
      swayFreq: 0.4 + Math.random() * 0.9,
      phase: Math.random() * Math.PI * 2,
      rot: Math.random() * Math.PI * 2,
      rotSpeed: (Math.random() - 0.5) * 0.85,
      alpha: preset === 'gold_bokeh' ? (0.12 + Math.random() * 0.2) : (0.28 + Math.random() * 0.46),
      color,
      glow: glows[i % colors.length] ?? null,
      kind,
    })
  }
}

function resizeCanvas(): void {
  const c = canvasRef.value
  if (!c) return
  width = window.innerWidth
  height = window.innerHeight
  dpr = seasonalRenderScale(width, height, window.devicePixelRatio)
  c.width = Math.max(1, Math.floor(width * dpr))
  c.height = Math.max(1, Math.floor(height * dpr))
  c.style.width = `${width}px`
  c.style.height = `${height}px`
  seedParticles()
}

function drawFlake(ctx: CanvasRenderingContext2D, r: number): void {
  ctx.lineWidth = Math.max(0.9, r * 0.14)
  ctx.lineCap = 'round'
  for (let i = 0; i < 6; i++) {
    ctx.save()
    ctx.rotate((Math.PI / 3) * i)
    ctx.beginPath()
    ctx.moveTo(0, 0)
    ctx.lineTo(0, -r)
    ctx.moveTo(0, -r * 0.55)
    ctx.lineTo(-r * 0.26, -r * 0.78)
    ctx.moveTo(0, -r * 0.55)
    ctx.lineTo(r * 0.26, -r * 0.78)
    ctx.stroke()
    ctx.restore()
  }
}

function drawStar(ctx: CanvasRenderingContext2D, r: number): void {
  ctx.beginPath()
  ctx.moveTo(0, -r)
  ctx.quadraticCurveTo(0, 0, r, 0)
  ctx.quadraticCurveTo(0, 0, 0, r)
  ctx.quadraticCurveTo(0, 0, -r, 0)
  ctx.quadraticCurveTo(0, 0, 0, -r)
  ctx.fill()
}

function drawFrame(ts: number): void {
  if (!shouldRun()) {
    stopLoop()
    return
  }
  const dt = frameClock.step(ts)
  if (dt === null) {
    rafId = requestAnimationFrame(drawFrame)
    return
  }
  const c = canvasRef.value
  const ctx = c?.getContext('2d')
  if (!c || !ctx) return

  elapsed += dt

  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  ctx.clearRect(0, 0, width, height)

  const preset = currentPreset()
  const wind = Math.sin(elapsed * 0.22) * 10
  for (const p of particles) {
    p.x += (p.vx + wind * 0.25 + Math.sin(elapsed * p.swayFreq + p.phase) * p.swayAmp * 0.35) * dt
    p.y += p.vy * dt
    p.rot += p.rotSpeed * dt

    if (p.vy > 0 && p.y > height + 24) {
      p.y = -18
      p.x = Math.random() * width
    } else if (p.vy < 0 && p.y < -24) {
      p.y = height + 18
      p.x = Math.random() * width
    }
    if (p.x < -30) p.x = width + 24
    else if (p.x > width + 30) p.x = -24

    const twinkle = preset === 'fireworks' || preset === 'spooky' || preset === 'lantern'
      ? 0.65 + 0.35 * Math.sin(elapsed * 2.2 + p.phase)
      : 1
    ctx.save()
    ctx.translate(p.x, p.y)
    ctx.rotate(p.rot)
    const lightScale = props.dark ? 1 : (preset === 'gold_bokeh' || preset === 'lantern' || preset === 'spooky' ? 0.46 : preset === 'snow' ? 0.72 : 0.56)
    ctx.globalAlpha = Math.max(0.04, Math.min(0.92, p.alpha * twinkle * lightScale))
    ctx.fillStyle = p.color
    ctx.strokeStyle = p.color

    if (p.kind === 'flake') {
      if (!props.dark) ctx.shadowColor = 'rgba(70, 96, 110, 0.36)', ctx.shadowBlur = 4
      drawFlake(ctx, p.size)
    } else if (p.kind === 'star') {
      drawStar(ctx, p.size)
    } else if (p.kind === 'leaf') {
      ctx.beginPath()
      ctx.ellipse(0, 0, p.size * 1.15, p.size * 0.36, 0, 0, Math.PI * 2)
      ctx.fill()
    } else if (p.kind === 'petal') {
      ctx.beginPath()
      ctx.ellipse(0, 0, p.size * 0.85, p.size * 0.5, 0, 0, Math.PI * 2)
      ctx.fill()
    } else if (p.glow) {
      const radius = p.size * 1.55
      ctx.drawImage(p.glow, -radius, -radius, radius * 2, radius * 2)
    } else {
      ctx.beginPath()
      ctx.arc(0, 0, p.size, 0, Math.PI * 2)
      ctx.fill()
    }
    ctx.restore()
  }

  rafId = requestAnimationFrame(drawFrame)
}

function stopLoop(): void {
  if (rafId !== null) {
    cancelAnimationFrame(rafId)
    rafId = null
  }
  frameClock.reset()
}

function syncLoop(): void {
  if (!shouldRun()) {
    stopLoop()
    return
  }
  void nextTick(() => {
    if (!shouldRun() || !canvasRef.value) return
    resizeCanvas()
    if (rafId === null) rafId = requestAnimationFrame(drawFrame)
  })
}

watch(() => [props.active, props.dark, props.preset], syncLoop)

onMounted(() => {
  window.addEventListener('resize', resizeCanvas)
  stopBackgroundWatch = onBackgroundActivityChange(syncLoop)
  stopPerfWatch = onPerformanceModeChange(syncLoop)
  syncLoop()
})

onUnmounted(() => {
  stopLoop()
  window.removeEventListener('resize', resizeCanvas)
  stopBackgroundWatch?.()
  stopPerfWatch?.()
})
</script>

<template>
  <canvas
    v-if="active && preset !== 'off'"
    ref="canvasRef"
    class="seasonal-effects-canvas"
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
