// 作者：Lethe；创建日期：2026-10-12。
import { confirmProductionRequest } from './productionSafety'

export const WORKSPACE_STORAGE_KEY = 'opsdeck_active_workspace'
let workspaceFallback = ''
export function getActiveWorkspaceId(): string {
  try { return localStorage.getItem(WORKSPACE_STORAGE_KEY) || '' } catch { return workspaceFallback }
}
export function setActiveWorkspaceId(id: string): void {
  const next = id.trim(), previous = getActiveWorkspaceId()
  workspaceFallback = next
  try {
    if (next) localStorage.setItem(WORKSPACE_STORAGE_KEY, next)
    else localStorage.removeItem(WORKSPACE_STORAGE_KEY)
  } catch { /* 存储不可用时保留本次会话的工作区。 */ }
  if (previous !== next) resetApiSession()
}
function workspaceHeaders(headers: Headers): Headers {
  const id = getActiveWorkspaceId()
  if (id) headers.set('X-OpsDeck-Workspace', id)
  else headers.delete('X-OpsDeck-Workspace')
  return headers
}

let sessionGeneration = 0
let forbiddenReported = false
// 账号切换后丢弃旧请求结果，避免旧账号的数据重新写回页面。
export function resetApiSession() { sessionGeneration++; forbiddenReported = false }
function requireCurrentSession(generation: number) {
  if (generation !== sessionGeneration) throw new Error('登录状态已改变，请重新操作')
}
function workspaceDenied(message: string = '') {
  return /(工作区|工作空间|workspace)/i.test(message) && /(无权|权限|不可访问|无访问|不存在|forbidden|denied|not.*(?:access|member)|not found)/i.test(message)
}
function reportUnauthorized(status: number, url: string, message = '') {
  if (status === 401 && url.split('?')[0] !== '/api/login') window.dispatchEvent(new Event('autoship-session-expired'))
  if (status !== 403) return
  // 工作区失权只回退一次，避免反复触发权限刷新。
  if (workspaceDenied(message)) {
    if (getActiveWorkspaceId()) {
      const id = getActiveWorkspaceId()
      setActiveWorkspaceId('')
      window.dispatchEvent(new CustomEvent('opsdeck-workspace-invalid', { detail: { id } }))
    }
    return
  }
  // 并发失权请求只通知一次，后续由会话轮询核对权限版本。
  if (!forbiddenReported) { forbiddenReported = true; window.dispatchEvent(new Event('autoship-forbidden')) }
}

// 生成幂等键：完成、审批、冲回、人工纠正、改期等请求重复提交只生效一次。
export function idempotencyKey() {
  const bytes = new Uint8Array(16)
  crypto.getRandomValues(bytes)
  return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')
}
// 携带幂等键提交；调用方在同一次用户确认内复用同一个键重试。
export const postOnce = <T>(url: string, body: unknown, key: string) => api<T>(url, { method: 'POST', body: JSON.stringify(body), headers: { 'Idempotency-Key': key } })
export const putJSON = <T>(url: string, body: unknown) => api<T>(url, { method: 'PUT', body: JSON.stringify(body) })
export const patchJSON = <T>(url: string, body: unknown) => api<T>(url, { method: 'PATCH', body: JSON.stringify(body) })

export type ApiOptions = RequestInit & { timeoutMs?: number }

// 超时覆盖请求及响应读取，外部取消沿用原信号，结束后清理定时器与监听。
async function timedRequest<T>(signal: AbortSignal | null | undefined, timeoutMs: number | undefined, action: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController()
  const duration = timeoutMs ?? 30_000
  if (!Number.isFinite(duration) || duration <= 0) throw new Error('请求超时必须为正数毫秒')
  let timedOut = false
  const abort = () => controller.abort(signal?.reason)
  if (signal?.aborted) abort()
  else signal?.addEventListener('abort', abort, { once: true })
  const timer = setTimeout(() => { timedOut = true; controller.abort() }, duration)
  try {
    const result = await action(controller.signal)
    if (controller.signal.aborted) throw new DOMException('操作已取消', 'AbortError')
    return result
  } catch (error) {
    if (timedOut) throw new Error('请求超时，请检查网络后刷新核对操作结果，避免重复提交')
    throw error
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', abort)
  }
}

export async function api<T>(url: string, init: ApiOptions = {}): Promise<T> {
  const generation = sessionGeneration
  const { timeoutMs, ...options } = init
  return timedRequest(options.signal, timeoutMs, async signal => {
    await confirmProductionRequest(url, { ...options, signal })
    requireCurrentSession(generation)
    const headers = workspaceHeaders(new Headers(init.headers))
    headers.set('X-AutoShip-Request', '1')
    if (init.body && !(init.body instanceof FormData)) headers.set('Content-Type', 'application/json')
    const response = await fetch(url, { ...options, headers, signal, credentials: 'same-origin' })
    const result = await response.json().catch(() => ({ error: '服务响应无效，请检查后端连接' }))
    signal.throwIfAborted()
    requireCurrentSession(generation)
    const rejectedWorkspace = response.status === 403 && !!headers.get('X-OpsDeck-Workspace') && workspaceDenied(result.error)
    reportUnauthorized(response.status, url, result.error)
    // 首屏尚未挂载切换器时，只读请求允许去掉失效工作区后重试一次。
    if (rejectedWorkspace && (options.method || 'GET').toUpperCase() === 'GET' && sessionGeneration === generation + 1 && !getActiveWorkspaceId()) return api<T>(url, init)
    if (!response.ok) throw Object.assign(new Error(result.error || '操作失败'), { status: response.status })
    return result as T
  })
}
export const post = <T>(url: string, body: unknown = {}) => api<T>(url, { method: 'POST', body: JSON.stringify(body) })

// 缓存归调用方作用域所有；账号切换时即使调用方忘记重置，也不会使用旧账号的条件请求。
export function conditionalReader<T>() {
  let url = '', etag = '', value: T | undefined, owner = -1
  return async (next: string, signal?: AbortSignal, options: { timeoutMs?: number } = {}): Promise<T> => {
    return timedRequest(signal, options.timeoutMs, async signal => {
      const generation = sessionGeneration
      const reusable = owner === generation && url === next && value !== undefined
      const headers = workspaceHeaders(new Headers({ 'X-AutoShip-Request': '1' }))
      if (reusable && etag) headers.set('If-None-Match', etag)
      const response = await fetch(next, { credentials: 'same-origin', headers, signal, cache: 'no-store' })
      signal.throwIfAborted()
      requireCurrentSession(generation)
      if (response.status === 304 && reusable) return value!
      const result = await response.json().catch(() => ({ error: '服务响应无效，请检查后端连接' }))
      signal.throwIfAborted()
      requireCurrentSession(generation); reportUnauthorized(response.status, next, result.error)
      if (!response.ok) throw new Error(result.error || '操作失败')
      url = next; owner = generation; etag = response.headers.get('ETag') || ''; value = result as T
      return value
    })
  }
}

// 上传单独使用进度事件，服务端校验成功后才返回可发布安装包。
export function uploadArtifact<T>(file: File, progress: (value: number) => void, options: { timeoutMs?: number; signal?: AbortSignal } = {}): Promise<T> {
  const generation = sessionGeneration
  return new Promise((resolve, reject) => {
    const timeout = options.timeoutMs ?? 600_000
    if (!Number.isFinite(timeout) || timeout <= 0) { reject(new Error('上传超时必须为正数毫秒')); return }
    if (options.signal?.aborted) { reject(new Error('上传已取消')); return }
    const request = new XMLHttpRequest()
    const abort = () => request.abort()
    request.onloadend = () => options.signal?.removeEventListener('abort', abort)
    request.open('POST', '/api/artifacts')
    request.timeout = timeout
    request.ontimeout = () => reject(new Error('上传超时，请检查网络并刷新核对上传结果'))
    request.onabort = () => reject(new Error('上传已取消'))
    request.setRequestHeader('X-AutoShip-Request', '1')
    const workspaceId = getActiveWorkspaceId()
    if (workspaceId) request.setRequestHeader('X-OpsDeck-Workspace', workspaceId)
    request.upload.onprogress = event => { if (event.lengthComputable) progress(Math.round(event.loaded / event.total * 100)) }
    request.onerror = () => reject(new Error('上传连接中断，请重新上传'))
    request.onload = () => {
      try {
        requireCurrentSession(generation)
        let result: { error?: string }
        try {
          result = JSON.parse(request.responseText)
        } catch {
          result = { error: request.status >= 500 ? `上传失败（HTTP ${request.status}）` : '上传响应无效，请检查后端连接' }
        }
        reportUnauthorized(request.status, '/api/artifacts', result.error)
        if (request.status >= 200 && request.status < 300) resolve(result as T)
        else reject(new Error(result.error || '上传失败'))
      } catch (e) { reject(e instanceof Error ? e : new Error('上传响应无效，请检查后端连接')) }
    }
    const data = new FormData()
    data.append('file', file)
    options.signal?.addEventListener('abort', abort, { once: true })
    try { request.send(data) } catch (error) { options.signal?.removeEventListener('abort', abort); reject(error) }
  })
}
