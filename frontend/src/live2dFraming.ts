// 作者：Lethe；创建日期：2026-10-29。
export type ModelBounds = { x: number; y: number; width: number; height: number }
export interface DrawableModel {
  internalModel: {
    localTransform: { a: number; b: number; c: number; d: number; tx: number; ty: number }
    getDrawableIDs(): string[]
    getDrawableVertices(id: string): ArrayLike<number>
  }
}

// 模型画布尺寸不等于人物尺寸，先把实际网格顶点转换到外部模型的局部坐标。
export function drawableBounds(model: DrawableModel): ModelBounds | undefined {
  const internal = model.internalModel
  const matrix = internal.localTransform
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity
  for (const id of internal.getDrawableIDs()) {
    const vertices = internal.getDrawableVertices(id)
    for (let i = 0; i + 1 < vertices.length; i += 2) {
      const vx = vertices[i]!, vy = vertices[i + 1]!
      const x = matrix.a * vx + matrix.c * vy + matrix.tx
      const y = matrix.b * vx + matrix.d * vy + matrix.ty
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue
      left = Math.min(left, x); right = Math.max(right, x)
      top = Math.min(top, y); bottom = Math.max(bottom, y)
    }
  }
  if (!Number.isFinite(left) || right <= left || bottom <= top) return
  return { x: left, y: top, width: right - left, height: bottom - top }
}

// 网格也可能包含透明贴图边缘；只在初始化时扫描像素，后续缩放复用人物边界。
export function visibleBounds(canvas: HTMLCanvasElement, modelX: number, modelY: number, scale: number): ModelBounds | undefined {
  if (scale <= 0 || !canvas.width || !canvas.height) return
  const probe = document.createElement('canvas')
  probe.width = canvas.width; probe.height = canvas.height
  const context = probe.getContext('2d', { willReadFrequently: true })
  if (!context) return
  context.drawImage(canvas, 0, 0)
  const { data } = context.getImageData(0, 0, probe.width, probe.height)
  let left = probe.width, top = probe.height, right = -1, bottom = -1
  for (let y = 0; y < probe.height; y++) {
    for (let x = 0; x < probe.width; x++) {
      if (data[(y * probe.width + x) * 4 + 3]! < 16) continue
      left = Math.min(left, x); right = Math.max(right, x)
      top = Math.min(top, y); bottom = Math.max(bottom, y)
    }
  }
  if (right <= left || bottom <= top) return
  const rect = canvas.getBoundingClientRect()
  if (!rect.width || !rect.height) return
  const pixelX = rect.width / probe.width, pixelY = rect.height / probe.height
  return { x: (left * pixelX - modelX) / scale, y: (top * pixelY - modelY) / scale, width: (right - left + 1) * pixelX / scale, height: (bottom - top + 1) * pixelY / scale }
}
