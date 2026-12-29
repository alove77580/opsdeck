// 作者：Lethe；创建日期：2026-10-29。
export type AIImage = { id: string; name: string; contentType: string; size: number; width: number; height: number }
export type ImagePreview = { id: string; name: string; url?: string; state?: 'loading' | 'ready' | 'failed'; error?: string }
export type DraftImage = ImagePreview & { image?: AIImage }
export const maxChatImages = 4
export function chatImageURL(image: ImagePreview) { return image.url || `/api/ai/images/${encodeURIComponent(image.id)}` }

// 统一转为浏览器可解码的 PNG/JPEG，压缩后再上传，避免截图体积和尺寸撑大模型请求。
export async function prepareChatImage(file: File): Promise<File> {
  if (file.size > 20 * 1024 * 1024) throw new Error('原始图片超过 20 MiB，请缩小后再粘贴')
  const source = URL.createObjectURL(file)
  try {
    const image = new Image()
    image.src = source
    await image.decode().catch(() => { throw new Error('无法读取这张图片，请换成 PNG 或 JPEG 后重试') })
    if (!image.naturalWidth || !image.naturalHeight) throw new Error('图片尺寸无效')
    const ratio = Math.min(1, 2048 / Math.max(image.naturalWidth, image.naturalHeight))
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(image.naturalWidth * ratio)); canvas.height = Math.max(1, Math.round(image.naturalHeight * ratio))
    const context = canvas.getContext('2d')
    if (!context) throw new Error('浏览器无法处理图片')
    context.drawImage(image, 0, 0, canvas.width, canvas.height)
    const encode = (type: string, quality?: number) => new Promise<Blob>((resolve, reject) => canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('图片压缩失败')), type, quality))
    let blob = await encode('image/png')
    if (blob.size > 3 * 1024 * 1024) {
      context.globalCompositeOperation = 'destination-over'; context.fillStyle = '#ffffff'; context.fillRect(0, 0, canvas.width, canvas.height)
      for (const quality of [.9, .8, .7]) { blob = await encode('image/jpeg', quality); if (blob.size <= 3 * 1024 * 1024) break }
    }
    if (blob.size > 3 * 1024 * 1024) throw new Error('图片压缩后仍超过 3 MiB，请裁剪后再粘贴')
    const name = (file.name || '聊天截图').replace(/\.[^.]+$/, '') + (blob.type === 'image/png' ? '.png' : '.jpg')
    return new File([blob], name, { type: blob.type })
  } finally { URL.revokeObjectURL(source) }
}
