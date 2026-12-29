// 作者：Lethe；创建日期：2026-11-13。
// 使用本地模拟部署记录验证更新日志，不连接真实服务。
import { createServer } from 'vite'
import vue from '@vitejs/plugin-vue'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
const root = fileURLToPath(new URL('..', import.meta.url))
const catalogue = JSON.parse(readFileSync(new URL('../../internal/app/changelog/catalog.json', import.meta.url), 'utf8'))
const release = (id, entries, version = '') => ({ id, version, commit: '0dd6aaac709b95c32bf23e5e7c5a727676b21154', builtAt: '', deployedAt: `2026-11-${id}T10:50:14+08:00`, mode: 'frontend', entries })
const fixture = { published: true, entries: catalogue.entries, releases: [release('13', catalogue.entries.slice(0, 5), '0.2.13'), release('12', []), release('11', []), release('10', [{ ...catalogue.entries[5], pendingScopes: ['backend'] }])] }
const entry = `import { createApp, h, ref } from 'vue';
import ChangelogDialog from '/src/ChangelogDialog.vue'; import '/src/style.css';
const mode = new URL(location.href).searchParams.get('mode');
if (mode === 'dark') document.documentElement.dataset.theme = 'dark';
const fixture = ${JSON.stringify(fixture)};
if (mode === 'empty') fixture.releases = fixture.releases.map(item => ({ ...item, entries: [] }));
if (mode === 'source') fixture.published = false;
window.fetch = async () => new Response(JSON.stringify(fixture), { headers: { 'Content-Type': 'application/json' } });
createApp({ setup() { const open = ref(false); setTimeout(() => { open.value = true }, 50); return () => h(ChangelogDialog, { open: open.value, onClose: () => { open.value = false } }); } }).mount('#app');`
const server = await createServer({ root, configFile: false, plugins: [vue(), {
  name: 'changelog-preview',
  resolveId(id) { if (id === '/preview-entry.js') return '\0changelog-preview' },
  load(id) { if (id === '\0changelog-preview') return entry },
  configureServer(vite) {
    vite.middlewares.use((req, res, next) => {
      if (req.url?.split('?')[0] !== '/') return next()
      res.setHeader('Content-Type', 'text/html; charset=utf-8')
      void vite.transformIndexHtml('/', '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>更新日志 · 本地预览</title><div id="app"></div><script type="module" src="/preview-entry.js"></script></html>').then(html => res.end(html))
    })
  },
}], server: { host: '127.0.0.1', port: 0 } })
await server.listen()
console.log(`CHANGELOG_PREVIEW_URL=http://127.0.0.1:${server.httpServer.address().port}`)
