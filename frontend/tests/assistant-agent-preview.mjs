// 作者：Lethe；创建日期：2026-11-10。
// 使用独立模拟接口验证助手布局和授权交互，不读取业务配置或连接真实服务。
import { createServer } from 'vite'
import vue from '@vitejs/plugin-vue'
import { fileURLToPath } from 'node:url'

const conversation = { id: 'preview-conversation', actorId: 'preview-user', title: '发布与排查演示', created: new Date().toISOString(), updated: new Date().toISOString() }
let records = []
const server = await createServer({
  configFile: false,
  root: fileURLToPath(new URL('../', import.meta.url)),
  plugins: [vue(), {
    name: 'assistant-agent-preview',
    resolveId(id) { if (id === '/preview-entry.js') return '\0assistant-agent-preview' },
    load(id) {
      if (id !== '\0assistant-agent-preview') return
      return `import { createApp, h, ref } from 'vue';
import Assistant from '/src/FloatingAssistant.vue';
import AIConfig from '/src/AIConfig.vue';
import '/src/style.css';
createApp({ setup() {
 const assistant = ref(null), large = ref(false), configOpen = ref(false);
 return () => h('main', { style: 'padding:24px' }, [
  h('h1', '智能体 · 本地模拟预览'),
  h('p', '所有服务器、安装包、工具和发布结果均为模拟数据。'),
  h('button', { onClick: () => assistant.value?.openChat() }, '打开助手'),
  h('button', { onClick: () => large.value = !large.value }, '切换大尺寸角色'),
  h('button', { onClick: () => configOpen.value = !configOpen.value }, '模型配置'),
  configOpen.value ? h(AIConfig, { admin: true }) : null,
  h(Assistant, { ref: assistant, user: {id:'preview-user',username:'preview',name:'演示用户'}, showAssistant: true,
    settings: {assistantSize:large.value?220:100,assistantOpacity:100,assistantHideSeconds:0},
    onInspectTask: () => alert('已打开模拟发布任务') })
 ]);
}}).mount('#app');`
    },
    configureServer(dev) {
      dev.middlewares.use((request, response, next) => {
        const path = (request.url || '').split('?')[0]
        if (path === '/') {
          const html = '<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>智能体本地模拟预览</title></head><body><div id="app"></div><script type="module" src="/preview-entry.js"></script></body></html>'
          response.setHeader('Content-Type', 'text/html; charset=utf-8')
          void dev.transformIndexHtml('/', html).then(html => response.end(html)); return
        }
        if (!path.startsWith('/api/')) { next(); return }
        response.setHeader('Content-Type', 'application/json; charset=utf-8')
        const send = value => response.end(JSON.stringify(value))
        if (path === '/api/ai/records') return send(records)
        if (path === '/api/ai/config') return send({ providers: [{ id: 'mock', name: '本地模拟', models: [{ id: 'mock-agent', enabled: true }] }], defaultProviderId: 'mock', defaultModelId: 'mock-agent' })
        if (path === '/api/ai/agent-capabilities') return send({ engine: 'eino', codeAvailable: false, codeReason: '模拟预览不提供项目源码写入工具' })
        if (path === '/api/servers') return send([{ id: 'mock-server', name: '演示测试服务器', readOnly: false, production: false }])
        if (path === '/api/artifacts') return send([{ id: 'mock-artifact', name: '演示前端包.zip', kind: 'site' }])
        if (path === '/api/servers/mock-server/discover') return send({ sites: [{ id: 'mock-site', name: '演示门户', realPath: '/sites/demo', valid: true, shared: ['演示门户'] }], containers: [] })
        if (path === '/api/ai/conversations') return send(request.method === 'POST' ? { conversation, records } : [conversation])
        if (path === '/api/ai/conversations/preview-conversation') return send({ conversation, records })
        if (path === '/api/ai/conversations/preview-conversation/messages') {
          let body = ''
          request.on('data', chunk => { body += chunk })
          request.on('end', () => {
            const input = JSON.parse(body)
            const record = { id: 'mock-record-' + Date.now(), requestId: input.requestId, actorName: '演示用户', prompt: input.prompt, status: 'succeeded', outputTokens: 240, modelElapsedMs: 4000, answer: input.releaseGrant ? '已完成模拟发布，并核对任务成功。此预览没有连接真实服务器。' : '已查询演示服务器与安装包。你可以在「本轮操作权限」选择唯一发布目标，再发送发布要求。', providerName: '本地模拟', model: 'mock-agent', created: new Date().toISOString(), agentSteps: [{ id: 's1', title: '查询授权服务器', status: 'succeeded', tool: 'list_servers', summary: '执行完成' }, { id: 's2', title: '查询已上传安装包', status: 'succeeded', tool: 'list_artifacts', summary: '执行完成' }], ...(input.releaseGrant ? { agentTaskId: 'mock-task' } : {}) }
            records = [...records, record]; send(record)
          }); return
        }
        response.statusCode = 404; send({ error: '未知模拟接口' })
      })
    },
  }],
  server: { host: '127.0.0.1', port: 4186, strictPort: true },
})
await server.listen()
server.printUrls()
