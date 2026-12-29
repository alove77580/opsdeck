// 作者：Lethe；创建日期：2026-11-06。
// 独立模拟预览只绑定本机，不读取项目配置、不连接后端或真实服务器。
import { createServer } from 'vite'
import vue from '@vitejs/plugin-vue'
import { fileURLToPath } from 'node:url'

const servers = [
  { id: 'preview-a', name: '演示 · 应用服务器', host: 'app.example.test', port: 22, readOnly: true },
  { id: 'preview-b', name: '演示 · 测试服务器', host: 'staging.example.test', port: 22, readOnly: true },
  { id: 'preview-empty', name: '演示 · 未采集服务器', host: 'empty.example.test', port: 22, readOnly: true },
]
const containers = [
  { id: 'preview-nginx', name: 'gateway', image: 'nginx:stable', state: 'running', health: 'healthy', project: 'portal', service: 'gateway' },
  { id: 'preview-api', name: 'portal-api', image: 'example/api:demo', state: 'running', health: 'unhealthy', project: 'portal', service: 'api' },
  { id: 'preview-worker', name: 'queue-worker', image: 'example/worker:demo', state: 'exited', health: '', project: 'jobs', service: 'worker' },
]
const sites = [
  { id: 'portal', name: 'portal', note: '企业门户', domains: ['portal.example.test'], path: '/sites/portal', realPath: '/sites/portal', containerId: 'preview-nginx', valid: true },
  { id: 'mirror', name: 'mirror', note: '门户镜像', domains: ['mirror.example.test'], path: '/sites/mirror', realPath: '/sites/portal', containerId: 'preview-nginx', valid: true, link: true },
  { id: 'legacy', name: 'legacy', note: '旧站点', domains: ['legacy.example.test'], path: '/sites/legacy', realPath: '/sites/legacy', valid: false, problem: '目标目录不存在' },
]
const snapshots = {
  'preview-a': { at: '2026-11-06T08:00:00Z', containers, sites, warnings: [] },
  'preview-b': { at: '2026-11-05T09:00:00Z', containers: [{ ...containers[0], id: 'staging-nginx', name: 'staging-gateway' }], sites: [], warnings: ['演示：未发现唯一静态目录，部分网站未展示'] },
  'preview-empty': null,
}
const databases = [
  { id: 'preview-db', name: '门户数据库', driver: 'mysql', host: 'app.example.test', port: 3306, database: 'portal', sshEnabled: false },
  { id: 'preview-ssh-db', name: '报表数据库', driver: 'postgresql', host: '127.0.0.1', port: 5432, database: 'reports', sshEnabled: true, sshHost: 'app.example.test', sshPort: 22 },
  { id: 'preview-external-db', name: '独立分析库', driver: 'postgresql', host: 'analytics.example.test', port: 5432, database: 'analytics', sshEnabled: false },
]
const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>架构沙盘 · 本地模拟验证</title></head><body><div id="app"></div><script type="module" src="/preview-entry.js"></script></body></html>`
const entry = `import { createApp, h, ref } from 'vue';
import ArchitectureSandbox from '/src/ArchitectureSandbox.vue';
import '/src/style.css';
const servers = ${JSON.stringify(servers)};
createApp({ setup() {
  const admin = ref(true), currentId = ref('preview-a'), message = ref('所有资源均为模拟数据，不连接真实服务。');
  return () => h('main', { style: { padding: '20px', maxWidth: '1600px', margin: 'auto' } }, [
    h('div', { style: 'display:flex;gap:12px;flex-wrap:wrap;margin-bottom:18px' }, [
      h('strong', '本地模拟验证'), h('button', { class: 'secondary', onClick: () => admin.value = !admin.value }, admin.value ? '切换只读账号' : '切换管理员'),
      h('button', { class: 'secondary', onClick: () => currentId.value = currentId.value === 'preview-a' ? 'preview-b' : 'preview-a' }, '切换当前服务器'), h('span', { role: 'status' }, message.value)
    ]),
    h(ArchitectureSandbox, { servers, currentId: currentId.value, discovery: null, admin: admin.value, discovering: false, stale: false,
      onNavigate: page => message.value = '已触发页面导航：' + page, onDatabase: () => message.value = '已触发数据库工作台导航', onRefresh: () => message.value = '已触发重新发现事件（模拟模式不执行远程操作）' })
  ]);
}}).mount('#app');`
const server = await createServer({
  configFile: false, root: fileURLToPath(new URL('../', import.meta.url)), plugins: [vue(), {
    name: 'architecture-local-preview',
    resolveId(id) { if (id === '/preview-entry.js') return '\0architecture-preview' },
    load(id) { if (id === '\0architecture-preview') return entry },
    configureServer(dev) {
      dev.middlewares.use((request, response, next) => {
        const path = (request.url || '').split('?')[0]
        if (path.startsWith('/api/')) {
          response.setHeader('Content-Type', 'application/json; charset=utf-8')
          if (request.method !== 'GET') { response.statusCode = 405; response.end(JSON.stringify({ error: '模拟预览禁止远程操作' })); return }
          if (path === '/api/databases') { response.end(JSON.stringify(databases)); return }
          const match = path.match(/^\/api\/servers\/([^/]+)\/discovery$/)
          if (match) { response.end(JSON.stringify(snapshots[match[1]] || null)); return }
          response.statusCode = 404; response.end(JSON.stringify({ error: '未知模拟接口' })); return
        }
        if (path === '/') { response.setHeader('Content-Type', 'text/html; charset=utf-8'); void dev.transformIndexHtml('/', html).then(result => response.end(result)); return }
        next()
      })
    },
  }], server: { host: '127.0.0.1', port: 4179, strictPort: true },
})
await server.listen()
server.printUrls()
