// 作者：Lethe；创建日期：2026-11-10。
// 只使用本机模拟安装包目录，不连接真实服务，也不提供可执行安装包。
import { createServer } from 'vite'
import vue from '@vitejs/plugin-vue'
import { fileURLToPath } from 'node:url'
const root = fileURLToPath(new URL('..', import.meta.url))
const html = '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>桌面下载引导 · 本地模拟</title></head><body><div id="app"></div><script type="module" src="/preview-entry.js"></script></body></html>'
const entry = `import { createApp, h } from 'vue';
import DesktopDownload from '/src/DesktopDownload.vue'; import '/src/style.css';
const platform = new URL(location.href).searchParams.get('platform') || 'windows';
Object.defineProperty(document, 'hidden', { value: false });
Object.defineProperty(navigator, 'platform', { value: platform === 'windows' ? 'Win32' : 'MacIntel' });
Object.defineProperty(navigator, 'maxTouchPoints', { value: platform === 'ipad' ? 5 : 0 });
Object.defineProperty(navigator, 'userAgentData', { value: { platform: platform === 'windows' ? 'Windows' : 'macOS' } });
Object.defineProperty(navigator, 'userAgent', { value: platform === 'desktop' ? 'OpsDeckDesktop/0.1.3' : platform === 'windows' ? 'Mozilla Windows NT 10.0' : 'Mozilla Macintosh' });
createApp({ setup() { return () => h('main', { style: 'padding:40px' }, [h('h1', 'OpsDeck 本地模拟'), h('p', '以下安装包为测试数据，不连接真实服务。'), h(DesktopDownload, { allowPrompt: true })]); } }).mount('#app');`;
const platforms = ['windows', 'mac'].map(platform => ({ platform, arch: platform === 'windows' ? 'x64' : 'universal', label: platform === 'windows' ? 'Windows 64 位' : 'macOS · Intel / Apple 芯片', available: true, version: '0.1.3', size: 128000000, url: `/desktop-updates/${platform}/${platform === 'windows' ? 'x64' : 'universal'}/versions/0.1.3/OpsDeck-0.1.3-${platform === 'windows' ? 'win-x64.exe' : 'mac-universal.dmg'}` }))
const server = await createServer({ root, configFile: false, plugins: [vue(), { name: 'desktop-guide-fixture',
resolveId(id) { if (id === '/preview-entry.js') return '\0desktop-guide-fixture-entry' },
load(id) { if (id === '\0desktop-guide-fixture-entry') return entry },
configureServer(vite) {
  vite.middlewares.use((req, res, next) => {
    if (req.url?.split('?')[0] === '/') { res.setHeader('Content-Type', 'text/html; charset=utf-8'); void vite.transformIndexHtml('/', html).then(value => res.end(value)); }
    else if (req.url === '/api/desktop-downloads') { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ platforms })); }
    else next();
  });
} }], server: { host: '127.0.0.1', port: 0 } })
await server.listen()
console.log(`DESKTOP_PREVIEW_URL=http://127.0.0.1:${server.httpServer.address().port}`)
