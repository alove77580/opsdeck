// 作者：Lethe；创建日期：2026-12-04。
import { ref } from 'vue'

export function useColumnResize(initial: number[]) {
  const widths = ref([...initial])
  let drag: { index: number; x: number; width: number } | null = null
  function start(event: PointerEvent, index: number) {
    if (event.button !== 0) return
    event.preventDefault(); event.stopPropagation()
    drag = { index, x: event.clientX, width: widths.value[index] || 100 }
    ;(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId)
  }
  function move(event: PointerEvent) {
    if (drag) widths.value[drag.index] = Math.max(64, Math.min(1200, drag.width + event.clientX - drag.x))
  }
  function stop() { drag = null }
  return { widths, start, move, stop }
}
