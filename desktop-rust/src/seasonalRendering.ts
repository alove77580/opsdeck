// 作者：Lethe；创建日期：2026-12-30。
// 默认氛围特效限制为每秒三十次绘制，并限制全屏画布像素，避免随高刷屏和高分屏放大开销。
// 同时提供帧发布/订阅通道及扩展专用的 20fps / 750k 预算工厂，不影响内置默认效果。
const FRAME_INTERVAL = 1000 / 30
const MAX_CANVAS_PIXELS = 1_500_000
const MARRY_FRAME_INTERVAL = 1000 / 20
const MARRY_MAX_CANVAS_PIXELS = 750_000

const frames = new WeakMap<HTMLCanvasElement, { version: number; active: boolean }>()
const listeners = new Set<(canvas: HTMLCanvasElement) => void>()

export function publishSeasonalFrame(canvas: HTMLCanvasElement, active = true): void {
  frames.set(canvas, { version: (frames.get(canvas)?.version || 0) + 1, active })
  listeners.forEach(listener => listener(canvas))
}

export function seasonalFrame(canvas: HTMLCanvasElement) {
  return frames.get(canvas)
}

export function onSeasonalFrame(listener: (canvas: HTMLCanvasElement) => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export function seasonalRenderScale(
  width: number,
  height: number,
  pixelRatio: number,
  maxPixels = MAX_CANVAS_PIXELS,
): number {
  return Math.min(pixelRatio || 1, 1.25, Math.sqrt(maxPixels / Math.max(1, width * height)))
}

export function marrySeasonalRenderScale(width: number, height: number, pixelRatio: number): number {
  return seasonalRenderScale(width, height, pixelRatio, MARRY_MAX_CANVAS_PIXELS)
}

export function createSeasonalFrameClock(frameInterval = FRAME_INTERVAL, maxDt = 0.05) {
  let nextFrameAt = 0
  let lastFrameAt: number | null = null
  return {
    step(timestamp: number): number | null {
      if (timestamp + 0.01 < nextFrameAt) return null
      const dt = lastFrameAt === null ? 0.016 : Math.min(maxDt, (timestamp - lastFrameAt) / 1000)
      nextFrameAt = lastFrameAt === null
        ? timestamp + frameInterval
        : nextFrameAt + (Math.floor((timestamp - nextFrameAt + 0.01) / frameInterval) + 1) * frameInterval
      lastFrameAt = timestamp
      return dt
    },
    reset() {
      nextFrameAt = 0
      lastFrameAt = null
    },
  }
}

export function createMarrySeasonalFrameClock() {
  return createSeasonalFrameClock(MARRY_FRAME_INTERVAL, 0.1)
}
