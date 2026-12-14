// 作者：Lethe；创建日期：2026-11-06。
import type { Discovery, Server } from './types'

export type ResourceKind = 'server' | 'container' | 'site' | 'database' | 'directory'
export type ResourceState = 'normal' | 'attention' | 'unknown'
// 只接收展示所需的数据库元数据，不导出认证资料。
export type ArchitectureDatabase = { id: string; name: string; driver: string; host: string; port: number; database: string; sshEnabled: boolean; sshHost: string; sshPort: number }
export type ArchitectureNode = {
  id: string; kind: ResourceKind; label: string; subtitle: string; serverId: string; state: ResourceState; status: string
  details: { label: string; value: string }[]; x: number; y: number
}
export type ArchitectureEdge = { id: string; source: string; target: string; label: string; evidence: string }
export type ArchitectureGraph = { nodes: ArchitectureNode[]; edges: ArchitectureEdge[] }
export const resourceLabels: Record<ResourceKind, string> = { server: '服务器', container: '容器 / 服务', site: '网站', database: '数据库', directory: '共享目录' }
export const resourceIcons: Record<ResourceKind, string> = { server: 'server', container: 'box', site: 'globe', database: 'database', directory: 'folder' }
export const NODE_WIDTH = 222
export const NODE_HEIGHT = 90
const key = (...parts: string[]) => JSON.stringify(parts)
const hostKey = (host: string) => host.trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '')
const loopback = (host: string) => ['localhost', '::1', '0.0.0.0', '::'].includes(hostKey(host)) || /^127\./.test(hostKey(host))

export function buildArchitecture(servers: Server[], snapshots: Record<string, Discovery | null>, databases: ArchitectureDatabase[]): ArchitectureGraph {
  const nodes: ArchitectureNode[] = [], edges: ArchitectureEdge[] = []
  const addEdge = (source: string, target: string, label: string, evidence: string) => edges.push({ id: key(source, target, label), source, target, label, evidence })
  for (const server of servers) {
    const serverNode = key('server', server.id), snapshot = snapshots[server.id]
    nodes.push({ id: serverNode, kind: 'server', label: server.name, subtitle: `${server.host}:${server.port}`, serverId: server.id, state: 'unknown', status: snapshot ? '已有发现快照' : '尚无发现快照', x: 0, y: 0,
      details: [{ label: '环境', value: server.production ? '生产环境' : '普通环境' }, { label: '操作模式', value: server.readOnly ? '只读' : '允许发布' }, { label: '采集时间', value: snapshot?.at || '尚未采集' }, { label: '状态说明', value: '服务器在线状态未探测；资源状态来自发现快照。' }] })
    if (!snapshot) continue
    const containers = new Map<string, string>()
    for (const container of snapshot.containers || []) {
      const id = key('container', server.id, container.id)
      containers.set(container.id, id)
      const attention = ['exited', 'dead', 'restarting', 'paused', 'removing'].includes(container.state) || container.health === 'unhealthy'
      const state: ResourceState = attention ? 'attention' : container.state === 'running' && container.health !== 'starting' ? 'normal' : 'unknown'
      const statuses: Record<string, string> = { running: '运行中', exited: '已停止', dead: '异常退出', restarting: '重启中', paused: '已暂停', created: '已创建', removing: '移除中' }
      const health: Record<string, string> = { healthy: '健康检查通过', unhealthy: '健康检查失败', starting: '健康检查启动中' }
      nodes.push({ id, kind: 'container', label: container.name, subtitle: container.service ? `${container.project} / ${container.service}` : container.image, serverId: server.id, state,
        status: container.health === 'unhealthy' ? '健康检查失败' : statuses[container.state] || '状态未知', x: 0, y: 0,
        details: [{ label: '容器编号', value: container.id }, { label: '镜像', value: container.image }, { label: 'Compose 项目', value: container.project || '未关联' }, { label: '服务', value: container.service || '未关联' }, { label: 'JAR 路径', value: container.jarPath || '未绑定' }, { label: '健康检查', value: health[container.health] || '未配置，业务健康未验证' }] })
      addEdge(serverNode, id, '承载容器', '来源：该服务器的 Docker 资源发现快照。')
    }
    const paths = new Map<string, string[]>()
    for (const [index, site] of (snapshot.sites || []).entries()) {
      // 网站标识可能在不同容器中重复，索引用于兼容旧快照中的重复项。
      const id = key('site', server.id, site.containerId || '', site.id, String(index))
      nodes.push({ id, kind: 'site', label: site.note || site.name, subtitle: (site.domains || []).join(' · ') || site.path, serverId: server.id, state: site.valid ? 'normal' : 'attention', status: site.valid ? '目录有效' : '目录异常', x: 0, y: 0,
        details: [{ label: '网站标识', value: site.name }, { label: '域名', value: (site.domains || []).join('、') || '未发现' }, { label: '逻辑目录', value: site.path }, { label: '真实目录', value: site.realPath }, { label: '目录类型', value: site.link ? '软链接' : '普通目录' }, { label: '检查说明', value: site.problem || '目录校验通过；网站 HTTP 可用性未探测。' }, { label: '来源容器', value: site.containerId || '旧快照未记录，可重新发现资源补齐' }] })
      const source = site.containerId && containers.get(site.containerId)
      addEdge(source || serverNode, id, source ? '提供网站配置' : '发现网站', source ? `来源：容器 ${site.containerId} 的网站配置。仅表示配置归属，不推断反向代理或应用调用。` : '来源：该服务器的网站发现快照；未记录来源容器，不按目录挂载猜测。')
      if (site.valid && site.realPath) paths.set(site.realPath, [...(paths.get(site.realPath) || []), id])
    }
    for (const [path, sites] of paths) {
      if (sites.length < 2) continue
      const id = key('directory', server.id, path)
      nodes.push({ id, kind: 'directory', label: path.split('/').filter(Boolean).pop() || path, subtitle: path, serverId: server.id, state: 'unknown', status: `${sites.length} 个网站共用`, x: 0, y: 0, details: [{ label: '共享路径', value: path }, { label: '影响说明', value: '这些网站的真实内容目录完全相同，修改此目录会影响所有关联网站。' }] })
      for (const site of sites) addEdge(site, id, '共用内容目录', `来源：发现快照中的 realPath 完全相同：${path}`)
    }
  }
  for (const database of databases) {
    // 隧道跳板仅代表访问路径；地址相同也不等于证明数据库进程部署在该主机。
    const address = database.sshEnabled ? database.sshHost : database.host
    const matches = address && !loopback(address) ? servers.filter(server => hostKey(server.host) === hostKey(address) && (!database.sshEnabled || server.port === database.sshPort)) : []
    const server = matches.length === 1 ? matches[0] : undefined
    const id = key('database', database.id)
    nodes.push({ id, kind: 'database', label: database.name, subtitle: `${database.driver} · ${database.host}:${database.port}`, serverId: server?.id || '', state: 'unknown', status: '连接配置 · 未探测', x: 0, y: 0,
      details: [{ label: '数据库', value: database.database || '未指定默认库' }, { label: '连接方式', value: database.sshEnabled ? `SSH 隧道 ${database.sshHost}:${database.sshPort}` : '直接连接' }, { label: '关联说明', value: server ? (database.sshEnabled ? '跳板地址和端口与服务器配置一致；数据库不一定部署在跳板上。' : '连接地址与唯一服务器地址一致；未验证数据库进程归属。') : '未匹配唯一服务器，作为独立连接展示；不根据名称或回环地址猜测。' }] })
    if (server) addEdge(key('server', server.id), id, database.sshEnabled ? 'SSH 访问路径' : '连接地址匹配', database.sshEnabled ? `连接配置的 SSH 地址与端口为 ${address}:${database.sshPort}，与该服务器一致；非部署依赖。` : `数据库连接地址 ${address} 与该服务器配置完全匹配；未验证部署归属或运行状态。`)
  }
  return { nodes, edges }
}

export function relatedResources(graph: ArchitectureGraph, id: string): Set<string> {
  const result = new Set([id])
  for (const edge of graph.edges) {
    if (edge.source === id) result.add(edge.target)
    if (edge.target === id) result.add(edge.source)
  }
  return result
}

export function layoutArchitecture(graph: ArchitectureGraph): ArchitectureGraph {
  const columns: Record<ResourceKind, number> = { server: 0, container: 1, site: 2, database: 3, directory: 3 }
  const groups = [...new Set(graph.nodes.map(node => node.serverId))]
  let offset = 72
  const nodes: ArchitectureNode[] = []
  for (const group of groups) {
    const counts = [0, 0, 0, 0]
    for (const node of graph.nodes.filter(item => item.serverId === group)) {
      const column = columns[node.kind]
      nodes.push({ ...node, x: 36 + column * 304, y: offset + counts[column]++ * 118 })
    }
    offset += Math.max(...counts, 1) * 118 + 70
  }
  return { nodes, edges: graph.edges }
}
