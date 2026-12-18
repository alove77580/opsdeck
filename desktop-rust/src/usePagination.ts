// 作者：Lethe；创建日期：2026-10-28。
import { computed, ref, watch, type Ref, type WatchSource } from 'vue'

export const DEFAULT_PAGE_SIZES = [10, 20, 50, 100] as const
// 卡片网格按 3/2/1 列自适应，每页条数取列数的公倍数，避免整页末行留出大片空白。
export const GRID_PAGE_SIZES = [12, 24, 48, 96] as const

export function usePagination<T>(source: Readonly<Ref<readonly T[]>>, reset?: WatchSource<unknown>, sizes: readonly number[] = DEFAULT_PAGE_SIZES) {
  const requestedPage = ref(1)
  const size = ref(sizes[0])
  const total = computed(() => source.value.length)
  const pageCount = computed(() => Math.max(1, Math.ceil(total.value / size.value)))
  const page = computed(() => Math.min(requestedPage.value, pageCount.value))
  const items = computed(() => source.value.slice((page.value - 1) * size.value, page.value * size.value))
  // 搜索和环境切换才重置页码，轮询替换数组不重置；刷新过程的临时空数组不丢失原页码。
  if (reset) watch(reset, () => { requestedPage.value = 1 }, { flush: 'sync' })
  watch(total, count => {
    if (count > 0) requestedPage.value = Math.min(requestedPage.value, pageCount.value)
  }, { flush: 'sync' })
  // 通过访问器保留泛型条目类型，也让模板中的双向绑定直接写入对应的响应式状态。
  return {
    get items() { return items.value },
    get total() { return total.value },
    get page() { return page.value },
    set page(value: number) { requestedPage.value = Math.max(1, Math.min(pageCount.value, Math.trunc(Number(value)) || 1)) },
    get pageSize() { return size.value },
    set pageSize(value: number) {
      if (!sizes.includes(Number(value))) return
      size.value = Number(value)
      requestedPage.value = 1
    },
  }
}
