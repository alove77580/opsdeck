// 作者：Lethe；创建日期：2026-11-16。
// 仅本地视觉预览，桌面桥接和发布状态全部使用模拟数据。
import { createServer } from 'vite'
import vue from '@vitejs/plugin-vue'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
const root = fileURLToPath(new URL('..', import.meta.url)), desktop = path.resolve(root, '../desktop/ui')
const days = n => new Date(Date.now() + n * 86400000).toISOString()
const fixture = { status: '局域网已连接', connected: true, platform: 'win32', theme: 'dark', mica: false, diagnostics: {}, mode: 'auto', aiUsage: { enabled: true, accountName: '个人GPT', intervalMinutes: 30, updatedAt: Date.now(), nextQueryAt: Date.now() + 1800000, quota: { platform: 'openai', cards: { count: 3, cards: [1, 2, 3].map(n => ({ expiresAt: days(n) })) }, credits: { label: '0' }, referral: { available: 10, show: true, programId: 'consumer', requiresConfirmation: true, rules: ['受邀者须满足上游推荐活动资格。', '请在提交前确认邮箱与邀请规则。'] }, fetchedAt: new Date().toISOString() }, data: { fiveHour: { percent: 5, resetsAt: days(.2), cost: .34, actualCost: .34, requests: 26, tokens: 1700000 }, sevenDay: { percent: 76, resetsAt: days(6.9), cost: 41.12, requests: 1500, tokens: 191000000, estimatedCost: 33.92 } } }, usageExpanded: true }
const bridge = `const state=${JSON.stringify(fixture)}; const listeners=[]; window.desktop={ onState:fn=>{listeners.push(fn);queueMicrotask(()=>fn(state))},onSound(){},onPage(){},action:async(action,value)=>{ if(action==='usage-toggle')state.usageExpanded=!state.usageExpanded; if(action==='usage-reset')state.aiUsage.operation={message:'本地模拟：等待系统二次确认，未发送真实请求'}; if(action==='usage-query')state.aiUsage.operation={message:'本地模拟：查询已更新'}; if(action==='ready'||action==='usage-toggle'||action==='usage-query'||action==='usage-reset')listeners.forEach(fn=>fn(state)); } };`
const entry = `import {createApp,h} from 'vue'; import ReleaseFlight from '/src/ReleaseFlight.vue'; import {activeFlight,flightRequest,syncFlight} from '/src/releaseFlight'; import {setPerformanceMode} from '/src/performanceMode'; import '/src/style.css';
let current; const task=status=>({id:'preview',kind:'site',targetName:'网站发布',serverId:'preview',serverName:'本地模拟',target:'site',artifactId:'',backupPath:'',status,actor:'模拟用户',created:new Date().toISOString(),events:[]});
const button=(label,action)=>h('button',{class:'secondary',onClick:action},label);
createApp({setup(){return()=>h('main',{style:'padding:48px'},[h('h1','发布动效 · 本地模拟'),h('p','按钮变成二维火箭。以下只切换模拟状态，不连接任何服务器。'),h('div',{style:'display:flex;gap:12px;flex-wrap:wrap'},[button('发布网站',()=>flightRequest('site','OpsDeck 网站',async()=>{await new Promise(r=>setTimeout(r,1200));current=task('queued');return current})),button('进入执行',()=>{current=task('running');syncFlight([current])}),button('发布成功',()=>{current=task('succeeded');syncFlight([current])}),button('结果待核对',()=>{current=task('interrupted');syncFlight([current])}),button('性能模式',()=>setPerformanceMode(true))]),h(ReleaseFlight,{onInspect:()=>{}})])}}).mount('#app');`
const server = await createServer({ root, configFile: false, plugins: [vue(), {
  name: 'release-experience-preview', resolveId(id) { if (id === '/preview-entry.js') return '\0release-preview' }, load(id) { if (id === '\0release-preview') return entry },
  configureServer(vite) { vite.middlewares.use((req, res, next) => {
    const route = req.url?.split('?')[0];
    if (route === '/preview-bridge.js') { res.setHeader('Content-Type', 'application/javascript'); return res.end(bridge) }
    if (route === '/desktop-preview' || route === '/tray-preview') {
      const html = readFileSync(path.join(desktop, route === '/tray-preview' ? 'tray.html' : 'index.html'), 'utf8').replace('<head>', '<head><base href="/desktop/ui/"><script src="/preview-bridge.js"></script>');
      res.setHeader('Content-Type', 'text/html; charset=utf-8'); return res.end(html)
    }
    if (route?.startsWith('/desktop/ui/')) {
      const file = path.resolve(desktop, route.slice('/desktop/ui/'.length));
      if (path.dirname(file) !== desktop || !/\.(css|js)$/.test(file)) { res.statusCode = 404; return res.end() }
      res.setHeader('Content-Type', file.endsWith('.css') ? 'text/css' : 'application/javascript'); return res.end(readFileSync(file))
    }
    if (route === '/') { res.setHeader('Content-Type', 'text/html; charset=utf-8'); return void vite.transformIndexHtml('/', '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>发布动效预览</title><div id="app"></div><script type="module" src="/preview-entry.js"></script></html>').then(html => res.end(html)) }
    next()
  }) },
}], server: { host: '127.0.0.1', port: 0 } })
await server.listen(); console.log(`RELEASE_EXPERIENCE_PREVIEW=http://127.0.0.1:${server.httpServer.address().port}`)
