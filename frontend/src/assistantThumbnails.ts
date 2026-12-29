// 作者：Lethe；创建日期：2026-10-29。
import { ref } from 'vue'

// 列表缩略图按可见顺序逐个绘制，避免同时创建大量图形上下文。
export const thumbnailQueue = ref<string[]>([])
export function enqueueThumbnail(id: string) {
  if (!thumbnailQueue.value.includes(id)) thumbnailQueue.value.push(id)
}
export function releaseThumbnail(id: string) {
  thumbnailQueue.value = thumbnailQueue.value.filter(value => value !== id)
}
