// 作者：Lethe；创建日期：2026-11-30。
import { reactive, watch, onScopeDispose } from 'vue'
import { conditionalReader } from './api'
import type { Task } from './types'

export function useTaskHistory(context: () => { account: string; active: boolean; server: string; query: string }, notify: (message: string, error?: boolean) => void) {
  const state = reactive({ items: [] as Task[], total: 0, page: 1, pageSize: 10, loading: false })
  const read = conditionalReader<{ items: Task[]; total: number; page: number; pageSize: number }>()
  let controller: AbortController | undefined
  let generation = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  let disposed = false
  async function refresh() {
    const token = ++generation; controller?.abort()
    const scope = context()
    if (disposed || !scope.account || !scope.active) { state.loading = false; return }
    const request = new AbortController(); controller = request; state.loading = true
    const timeout = setTimeout(() => request.abort(), 30000)
    try {
      const params = new URLSearchParams({ summary: '1', page: String(state.page), pageSize: String(state.pageSize), serverId: scope.server, q: scope.query })
      const result = await read(`/api/tasks?${params}`, request.signal)
      if (token !== generation || disposed) return
      state.items = result.items; state.total = result.total
      if (state.page !== result.page) state.page = result.page
    } catch (error) {
      if (token === generation && !disposed && !request.signal.aborted) notify((error as Error).message, true)
    } finally { clearTimeout(timeout); if (token === generation) state.loading = false }
  }
  watch(() => context().account, () => { state.items = []; state.total = 0; state.page = 1 }, { flush: 'sync' })
  watch(() => [context().account, context().server, context().query], () => { state.page = 1 })
  watch(() => [context().account, context().active, context().server, context().query, state.page, state.pageSize], () => {
    generation++; controller?.abort(); clearTimeout(timer)
    // 搜索输入合并为一次请求，翻页和环境变化共用取消机制。
    timer = setTimeout(() => { void refresh() }, 180)
  }, { immediate: true })
  onScopeDispose(() => { disposed = true; generation++; controller?.abort(); clearTimeout(timer) })
  return { state, refresh }
}
