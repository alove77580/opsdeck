<script setup lang="ts">
// 作者：Lethe；创建日期：2026-12-24。
// 可选动态飘雪层（零第三方依赖 Canvas 2D，三层景深、柔和微风漂移）。
// 在窗口隐藏、性能模式或系统偏好减少动效时自动暂停，保持零后台开销。
import { onMounted, onUnmounted, ref, watch } from 'vue'
import { isPerformanceMode, onPerformanceModeChange } from './performanceMode'

const props = defineProps<{
  active: boolean
  dark: boolean
}>()

const canvasRef = ref<HTMLCanvasElement | null>(null)

interface Flake {
  x: number
  y: number
  r: number
  speedY: number
  driftAmp: number
  driftFreq: number
  phase: number
  alpha: number
  layer: number
}

let rafId: number | null = null
let lastTs = 0
let width = 0
let height = 0
let dpr = 1
let flakes: Flake[] = []
let stopPerfWatch: (() => void) | undefined

function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia('(prefers-reduced-motion: reduce)').matches
    : false
}

function shouldRun(): boolean {
  return props.active && !document.hidden && !isPerformanceMode() && !prefersReducedMotion()
}

function createFlake(randomY = true): Flake {
  const layer = Math.random() < 0.55 ? 0 : Math.random() < 0.78 ? 1 : 2
  const r = layer === 0 ? 1.1 + Math.random() * 1.1 : layer === 1 ? 1.8 + Math.random() * 1.4 : 2.8 + Math.random() * 1.6
  return {
    x: Math.random() * width,
    y: randomY ? Math.random() * height : -10 - Math.random() * 40,
    r,
    speedY: layer === 0 ? 14 + Math.random() * 10 : layer === 1 ? 24 + Math.random() * 16 : 36 + Math.random() * 18,
    driftAmp: layer === 0 ? 10 : layer === 1 ? 18 : 26,
    driftFreq: 0.35 + Math.random() * 0.45,
    phase: Math.random() * Math.PI * 2,
    alpha: layer === 0 ? 0.35 + Math.random() * 0.25 : layer === 1 ? 0.5 + Math.random() * 0.28 : 0.65 + Math.random() * 0.22,
    layer,
  }
}

function resize() {
  const canvas = canvasRef.value
  if (!canvas) return
  dpr = Math.min(2, window.devicePixelRatio || 1)
  width = window.innerWidth
  height = window.innerHeight
  canvas.width = Math.round(width * dpr)
  canvas.height = Math.round(height * dpr)
  canvas.style.width = `${width}px`
  canvas.style.height = `${height}px`
  const targetCount = Math.max(20, Math.min(46, Math.round((width * height) / 36000)))
  if (flakes.length === 0) {
    flakes = Array.from({ length: targetCount }, () => createFlake(true))
  } else if (flakes.length < targetCount) {
    while (flakes.length < targetCount) flakes.push(createFlake(true))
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
  lastTs = 0
  if (!props.active || isPerformanceMode() || prefersReducedMotion()) {
    clearCanvas()
  }
}

function tick(ts: number) {
  if (!shouldRun()) {
    stop()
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

  const dt = lastTs ? Math.min(0.05, (ts - lastTs) / 1000) : 0.016
  lastTs = ts
  const t = ts * 0.001

  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  ctx.clearRect(0, 0, width, height)

  for (const f of flakes) {
    f.y += f.speedY * dt
    const vx = Math.sin(t * f.driftFreq + f.phase) * f.driftAmp
    f.x += vx * dt

    if (f.y > height + 14) {
      f.y = -12
      f.x = Math.random() * width
    }
    if (f.x < -16) f.x = width + 14
    else if (f.x > width + 16) f.x = -14

    if (props.dark) {
      const grad = ctx.createRadialGradient(f.x, f.y, 0, f.x, f.y, f.r * 1.45)
      grad.addColorStop(0, `rgba(255, 245, 228, ${f.alpha.toFixed(3)})`)
      grad.addColorStop(1, 'rgba(255, 245, 228, 0)')
      ctx.fillStyle = grad
      ctx.beginPath()
      ctx.arc(f.x, f.y, f.r * 1.45, 0, Math.PI * 2)
      ctx.fill()
    } else {
      // 浅色暖奶油底上使用带微弱冰灰柔边的白雪，既清透又看得见
      ctx.fillStyle = `rgba(255, 255, 255, ${Math.min(0.95, f.alpha + 0.16).toFixed(3)})`
      ctx.beginPath()
      ctx.arc(f.x, f.y, f.r * 1.05, 0, Math.PI * 2)
      ctx.fill()
      ctx.strokeStyle = `rgba(148, 172, 166, ${(f.alpha * 0.28).toFixed(3)})`
      ctx.lineWidth = 0.65
      ctx.stroke()
    }
  }

  rafId = requestAnimationFrame(tick)
}

function syncLoop() {
  if (shouldRun()) {
    resize()
    if (rafId === null) {
      lastTs = 0
      rafId = requestAnimationFrame(tick)
    }
  } else {
    stop()
  }
}

watch(() => props.active, syncLoop)

onMounted(() => {
  window.addEventListener('resize', resize, { passive: true })
  document.addEventListener('visibilitychange', syncLoop)
  stopPerfWatch = onPerformanceModeChange(syncLoop)
  syncLoop()
})

onUnmounted(() => {
  stop()
  window.removeEventListener('resize', resize)
  document.removeEventListener('visibilitychange', syncLoop)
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
  transition: opacity 320ms ease;
}
.seasonal-snow-canvas.is-active {
  opacity: 1;
}
</style>
