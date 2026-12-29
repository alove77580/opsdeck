// 作者：Lethe；创建日期：2026-10-16。
import { ref, shallowRef } from 'vue'
import type { Server, Task } from './types'

export type ProductionOperation = { serverId: string; title: string; target: string; alwaysConfirm: boolean; proposedServer?: Server }
type SafetyContext = { server: (id: string) => Server | undefined; task: (id: string) => Task | undefined; releaseTarget?: (serverId: string, kind: string, target: string) => string | undefined }
type ProductionPrompt = ProductionOperation & { server: Server }

export const productionPrompt = shallowRef<ProductionPrompt>()
// 只存放当前页面会话内的服务器编号，不持久化为全员共享的服务器配置。
export const reducedProductionServer = ref('')
let context: SafetyContext | undefined
let finish: ((accepted: boolean) => void) | undefined

export function configureProductionSafety(value: SafetyContext) { context = value }
export function answerProductionPrompt(accepted: boolean) {
  const resolve = finish
  finish = undefined
  productionPrompt.value = undefined
  resolve?.(accepted)
}
export function resetProductionSafety() {
  reducedProductionServer.value = ''
  answerProductionPrompt(false)
}

// 按请求的真实服务器归属判断，不依赖当前页面；历史恢复可能属于另一台服务器。
export function productionOperation(url: string, init: RequestInit = {}): ProductionOperation | undefined {
  const method = (init.method || 'GET').toUpperCase()
  if (method === 'GET' || method === 'HEAD') return
  const path = url.split('?')[0]!
  let body: Record<string, unknown> = {}
  if (typeof init.body === 'string') { try { body = JSON.parse(init.body) } catch { return } }
  if (path === '/api/releases') return { serverId: String(body.serverId || ''), title: '发布应用', target: context?.releaseTarget?.(String(body.serverId || ''), String(body.kind || ''), String(body.target || '')) || String(body.target || ''), alwaysConfirm: false }
  if (path === '/api/servers') {
    const serverId = String(body.id || '')
    const existing = context?.server(serverId)
    if (!existing?.production && body.production !== true) return
    // 新服务器也显示拟保存的名称与主机，变更环境标记不能被减少确认开关跳过。
    return { serverId, title: '保存生产环境服务器配置', target: String(body.name || existing?.name || ''), alwaysConfirm: true, proposedServer: { ...existing, id: serverId, name: String(body.name || existing?.name || ''), host: String(body.host || existing?.host || ''), port: Number(body.port || existing?.port || 22), production: true } as Server }
  }
  const schedule = path.match(/^\/api\/tasks\/([^/]+)\/schedule$/)
  if (schedule && body.cancel !== true) {
    const target = context?.task(decodeURIComponent(schedule[1]!))
    if (!target) throw new Error('无法确认定时任务所属服务器，请刷新发布记录后重试')
    return { serverId: target.serverId, title: '修改定时发布', target: target.targetName + ' · ' + new Date(String(body.scheduledFor)).toLocaleString(), alwaysConfirm: true }
  }
  const task = path.match(/^\/api\/tasks\/([^/]+)\/rollback$/)
  if (task) {
    const target = context?.task(decodeURIComponent(task[1]!))
    if (!target) throw new Error('无法确认恢复任务所属服务器，请刷新发布记录后重试')
    return { serverId: target.serverId, title: '恢复旧版', target: target.targetName, alwaysConfirm: true }
  }
  const match = path.match(/^\/api\/servers\/([^/]+)\/(.+)$/)
  if (!match) return
  const serverId = decodeURIComponent(match[1]!)
  const action = match[2]!
  let title = ''
  let target = ''
  let alwaysConfirm = false
  if (action === 'jar-batch-release') { title = '批量发布 JAR'; target = Array.isArray(body.items) ? body.items.map((item: { target?: string }) => item.target || '').join('、') : '' }
  else if (action === 'containers') { title = '新增 JAR 容器'; target = `${String(body.name || '')} · 镜像 ${String(body.baseImage || '')}`; alwaysConfirm = true }
  else if (action === 'container-control') { const labels: Record<string, string> = { start: '启动容器', restart: '重启容器', stop: '停止容器' }; title = labels[String(body.action || '')] || ''; target = String(body.container || ''); alwaysConfirm = true }
  else if (action === 'container-build-repair') { title = '修复容器构建资料'; target = String(body.container || '') + ' · 备份并恢复配方，不重启容器'; alwaysConfirm = true }
  else if (action === 'docker-cleanup') { title = '清理 Docker 资源'; target = `永久删除 ${Array.isArray(body.items) ? body.items.length : 0} 项选中资源，请核对清理预览；数据卷中的文件无法恢复`; alwaysConfirm = true }
  else if (action === 'environment/install') {
    const labels: Record<string, string> = { docker_start: '启动 Docker', docker_group: '将当前账号加入 docker 组', docker: '安装 Docker 与 Compose', compose: '补装 Compose v2', nginx: '安装宿主机 Nginx', openresty: '安装宿主机 OpenResty' }
    const list = Array.isArray(body.actions) ? body.actions.map((item: unknown) => labels[String(item)] || String(item)) : []
    title = '安装或修复服务器运行环境'
    target = `${list.join('、')} · 镜像源 ${String(body.mirror || 'auto')}；不会覆盖已有站点配置或执行全项目重启`
    alwaysConfirm = true
  }
  else if (action === 'compose-release') { title = '批量构建并发布'; target = Array.isArray(body.services) ? body.services.join('、') : String(body.project || '') }
  else if (/^scripts\/[^/]+\/content$/.test(action)) { title = '保存远程脚本'; target = '覆盖已有脚本前将备份并校验语法' }
  else if (/^scripts\/[^/]+\/run$/.test(action)) { title = '执行远程脚本'; target = '脚本可能修改或停止生产服务，请核对脚本与参数' }
  else if (action === 'terminal/check') { title = '连接生产环境 SSH'; target = '连接后输入的命令会直接在生产服务器执行，不再逐条弹窗确认' }
  else if (action === 'directory-mounts') { title = '保存持久目录映射'; target = String(body.container || '') }
  else if (action === 'backup-policy') { title = '修改备份清理策略'; target = '自动清理启用后会按策略执行，不会逐次询问'; alwaysConfirm = true }
  else if (action === 'backups/cleanup' || (method === 'DELETE' && /^backups\/[^/]+$/.test(action))) { title = action === 'backups/cleanup' ? '清理历史备份' : '删除备份'; target = '删除后无法使用这些备份恢复'; alwaysConfirm = true }
  else if (action === 'files') {
    const labels: Record<string, string> = { copy: '复制文件', move: '移动文件', rename: '重命名文件', delete: '删除文件', chmod: '修改文件权限', mkdir: '创建目录', create: '新建文件', upload: '上传文件', 'upload-start': '上传文件', write: '保存文件' }
    const operation = String(body.action || '')
    title = labels[operation] || ''
    target = [body.source, body.destination].filter(Boolean).join(' → ')
    if (body.mode) target += ' · 权限 ' + String(body.mode)
    alwaysConfirm = ['delete', 'chmod', 'write'].includes(operation)
  }
  if (title) return { serverId, title, target, alwaysConfirm }
}

function identity(server: Server) {
  return JSON.stringify([server.id, server.host, server.port, server.username, server.fingerprint, server.production, server.readOnly])
}

export async function confirmProductionRequest(url: string, init: RequestInit = {}) {
  const operation = productionOperation(url, init)
  if (!operation) return
  const server = context?.server(operation.serverId) || operation.proposedServer
  if (!server) throw new Error('无法确认目标服务器，请刷新服务器配置后重试')
  if (!server.production && !operation.proposedServer?.production) return
  if (reducedProductionServer.value === server.id && !operation.alwaysConfirm) return
  if (finish) throw new Error('请先处理当前生产环境确认窗口')
  if (init.signal?.aborted) throw new DOMException('操作已取消', 'AbortError')
  const wasConfigured = !!context?.server(operation.serverId)
  const snapshot = identity(server)
  productionPrompt.value = { ...operation, server: operation.proposedServer || server }
  let abort: (() => void) | undefined
  const accepted = await new Promise<boolean>(resolve => {
    finish = resolve
    abort = () => { if (finish === resolve) answerProductionPrompt(false) }
    init.signal?.addEventListener('abort', abort, { once: true })
  })
  if (abort) init.signal?.removeEventListener('abort', abort)
  if (!accepted) throw new Error('已取消生产环境操作')
  // 等待确认期间配置变化时不继续发送旧请求，避免确认的是一台主机而执行到另一台。
  const latest = context?.server(operation.serverId)
  if ((wasConfigured && !latest) || (latest && identity(latest) !== snapshot)) throw new Error('服务器配置已变化，请重新核对后操作')
  if (init.signal?.aborted) throw new DOMException('操作已取消', 'AbortError')
}
