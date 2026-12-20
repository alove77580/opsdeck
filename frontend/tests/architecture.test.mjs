// 作者：Lethe；创建日期：2026-11-06。
import test from 'node:test'
import assert from 'node:assert/strict'
import { buildArchitecture, layoutArchitecture, relatedResources } from '../src/architecture.ts'

const server = (id, host = `${id}.example.test`) => ({ id, host, name: id, port: 22, readOnly: true })
const container = (id, extra = {}) => ({ id, name: id, image: 'example/app', state: 'running', health: '', ...extra })
const site = (id, extra = {}) => ({ id, name: id, domains: [], path: `/sites/${id}`, realPath: `/sites/${id}`, valid: true, ...extra })
const snapshot = (containers = [], sites = []) => ({ containers, sites, at: '2026-11-06T00:00:00Z' })
const database = (id, host, extra = {}) => ({ id, name: id, host, port: 3306, driver: 'mysql', database: 'example', sshEnabled: false, ...extra })

test('跨服务器重复容器编号不会串连，网站只按来源容器归属连线', () => {
  const graph = buildArchitecture([server('a'), server('b')], { a: snapshot([container('same')], [site('web', { containerId: 'same' })]), b: snapshot([container('same')], [site('web')]) }, [])
  assert.equal(new Set(graph.nodes.map(node => node.id)).size, 6)
  const siteEdges = graph.edges.filter(edge => graph.nodes.find(node => node.id === edge.target)?.kind === 'site')
  assert.deepEqual(siteEdges.map(edge => edge.label), ['提供网站配置', '发现网站'])
  for (const edge of graph.edges) assert.equal(graph.nodes.find(node => node.id === edge.source).serverId, graph.nodes.find(node => node.id === edge.target).serverId)
})

test('同名网站保留独立节点，只有有效且同服务器的相同真实目录建立共享关系', () => {
  const graph = buildArchitecture([server('a'), server('b')], { a: snapshot([], [site('web', { realPath: '/shared' }), site('web', { realPath: '/shared' }), site('bad', { realPath: '/shared', valid: false })]), b: snapshot([], [site('web', { realPath: '/shared' })]) }, [])
  assert.equal(new Set(graph.nodes.map(node => node.id)).size, graph.nodes.length)
  assert.equal(graph.nodes.filter(node => node.kind === 'directory').length, 1)
  assert.equal(graph.edges.filter(edge => edge.label === '共用内容目录').length, 2)
})

test('数据库只匹配唯一地址，回环地址和重复服务器地址不猜测归属', () => {
  const graph = buildArchitecture([server('a'), server('b', 'same.test'), server('c', 'same.test')], {}, [database('direct', 'A.EXAMPLE.TEST.'), database('loop', 'localhost'), database('ambiguous', 'same.test'), database('ipv6', '::1')])
  assert.equal(graph.edges.length, 1)
  assert.equal(graph.edges[0].label, '连接地址匹配')
  assert.equal(graph.nodes.filter(node => node.kind === 'database' && !node.serverId).length, 3)
})

test('SSH 隧道按跳板地址和端口匹配，不将数据库目标地址认作部署关系', () => {
  const graph = buildArchitecture([server('a')], {}, [database('tunnel', '127.0.0.1', { sshEnabled: true, sshHost: 'a.example.test', sshPort: 22 }), database('wrong-port', 'a.example.test', { sshEnabled: true, sshHost: 'a.example.test', sshPort: 2222 })])
  assert.equal(graph.edges.length, 1)
  assert.equal(graph.edges[0].label, 'SSH 访问路径')
  assert.match(graph.edges[0].evidence, /非部署依赖/)
})

test('缺失快照和未探测数据库不显示正常，运行但不健康的容器需要关注', () => {
  const graph = buildArchitecture([server('a'), server('b')], { a: snapshot([container('broken', { health: 'unhealthy' }), container('booting', { health: 'starting' }), container('stopped', { state: 'exited' })]) }, [database('db', 'elsewhere.test')])
  assert.equal(graph.nodes.find(node => node.label === 'broken').state, 'attention')
  assert.equal(graph.nodes.find(node => node.label === 'booting').state, 'unknown')
  assert.equal(graph.nodes.find(node => node.label === 'stopped').state, 'attention')
  assert.equal(graph.nodes.find(node => node.label === 'b').status, '尚无发现快照')
  assert.equal(graph.nodes.find(node => node.kind === 'database').state, 'unknown')
})

test('布局坐标不重叠，关联聚焦只返回直接邻居且导出不带认证字段', () => {
  const graph = layoutArchitecture(buildArchitecture([server('a')], { a: snapshot([container('app')], [site('web', { containerId: 'app' })]) }, [database('db', 'a.example.test', { password: '测试占位', secret: '测试占位' })]))
  assert.equal(new Set(graph.nodes.map(node => `${node.x},${node.y}`)).size, graph.nodes.length)
  const host = graph.nodes.find(node => node.kind === 'server')
  const neighbors = relatedResources(graph, host.id)
  assert.equal(neighbors.has(graph.nodes.find(node => node.kind === 'site').id), false)
  assert.equal(neighbors.size, 3)
  assert.doesNotMatch(JSON.stringify(graph), /测试占位|password|secret/)
  assert.deepEqual(buildArchitecture([], {}, []), { nodes: [], edges: [] })
})
