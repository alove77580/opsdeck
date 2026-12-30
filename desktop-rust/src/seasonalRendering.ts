// 作者：Lethe；创建日期：2026-12-30。
// 氛围特效限制为每秒三十次绘制，并限制全屏画布像素，避免随高刷屏和高分屏放大开销。
const FRAME_INTERVAL = 1000 / 30
const MAX_CANVAS_PIXELS = 1_500_000

export function seasonalRenderScale(width: number, height: number, pixelRatio: number): number {
  return Math.min(pixelRatio || 1, 1.25, Math.sqrt(MAX_CANVAS_PIXELS / Math.max(1, width * height)))
}

export function createSeasonalFrameClock() {
  let nextFrameAt = 0
  let lastFrameAt: number | null = null
  return {
    step(timestamp: number): number | null {
      if (timestamp + 0.01 < nextFrameAt) return null
      const dt = lastFrameAt === null ? 0.016 : Math.min(0.05, (timestamp - lastFrameAt) / 1000)
      nextFrameAt = lastFrameAt === null
        ? timestamp + FRAME_INTERVAL
        : nextFrameAt + (Math.floor((timestamp - nextFrameAt + 0.01) / FRAME_INTERVAL) + 1) * FRAME_INTERVAL
      lastFrameAt = timestamp
      return dt
    },
    reset() {
      nextFrameAt = 0
      lastFrameAt = null
    },
  }
}
