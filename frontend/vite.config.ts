// 作者：Lethe；创建日期：2026-10-12。
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig, normalizePath, searchForWorkspaceRoot, type Plugin } from 'vite'
import vue from '@vitejs/plugin-vue'

const frontendDir = path.dirname(fileURLToPath(import.meta.url))
const officialShellPath = normalizePath(path.join(frontendDir, 'src', 'OfficialShell.vue'))
// 开源导出后不包含官网壳文件；私有仓也可通过 VITE_ENABLE_COMMERCIAL=false 预演开源构建。
const officialEnabled = process.env.VITE_ENABLE_COMMERCIAL !== 'false' && fs.existsSync(officialShellPath)
const virtualOfficialId = 'virtual:official-shell'
const resolvedVirtualOfficialId = `\0${virtualOfficialId}`

function opsdeckOfficialEntry(): Plugin {
  return {
    name: 'opsdeck-official-entry',
    resolveId(id) {
      if (id !== virtualOfficialId) return null
      return officialEnabled ? officialShellPath : resolvedVirtualOfficialId
    },
    load(id) {
      if (id === resolvedVirtualOfficialId) {
        return 'export default { name: "OfficialShellDisabled", render: () => null }\n'
      }
      return null
    },
    transformIndexHtml: {
      order: 'post',
      handler(html, ctx) {
        const marker = '<!--__OPSDECK_OFFICIAL_PRELOAD__-->'
        if (!officialEnabled || !ctx.bundle) return html.replace(marker, '')
        // 收集 OfficialShell 入口及其同步依赖 JS/CSS，让官网访问在第 2 轮并行下载，避免串行等待 index.js 执行。
        const normalizedTarget = officialShellPath.toLowerCase()
        const chunks = Object.values(ctx.bundle).filter(item => item.type === 'chunk')
        const entry = chunks.find(item => item.facadeModuleId && normalizePath(item.facadeModuleId).toLowerCase() === normalizedTarget)
          || chunks.find(item => item.name === 'OfficialShell')
          || chunks.find(item => item.fileName.includes('OfficialShell-') && item.fileName.endsWith('.js'))
        if (!entry) return html.replace(marker, '')
        const jsSet = new Set<string>()
        const cssSet = new Set<string>()
        const visited = new Set<string>()
        const walk = (fileName: string) => {
          if (visited.has(fileName)) return
          visited.add(fileName)
          const chunk = ctx.bundle?.[fileName]
          if (!chunk || chunk.type !== 'chunk') return
          jsSet.add(`/${chunk.fileName}`)
          chunk.viteMetadata?.importedCss?.forEach(css => cssSet.add(`/${css}`))
          for (const dep of chunk.imports) walk(dep)
        }
        walk(entry.fileName)
        const existingHrefs = new Set(Array.from(html.matchAll(/(?:href|src)="([^"]+)"/g), match => match[1]))
        const jsList = Array.from(jsSet).filter(href => !existingHrefs.has(href))
        const cssList = Array.from(cssSet).filter(href => !existingHrefs.has(href))
        if (!jsList.length && !cssList.length) return html.replace(marker, '')
        const script = `<script>if(window.__ydOfficialBoot){(function(d,j,c){c.forEach(function(h){var l=d.createElement('link');l.rel='stylesheet';l.crossOrigin='';l.href=h;d.head.appendChild(l)});j.forEach(function(h){var l=d.createElement('link');l.rel='modulepreload';l.crossOrigin='';l.href=h;d.head.appendChild(l)})})(document,${JSON.stringify(jsList)},${JSON.stringify(cssList)})}</script>`
        return html.includes(marker) ? html.replace(marker, script) : html.replace('</head>', `${script}\n  </head>`)
      },
    },
  }
}

export default defineConfig({
  define: {
    __OPSDECK_OFFICIAL_ENABLED__: JSON.stringify(officialEnabled),
  },
  plugins: [opsdeckOfficialEntry(), vue()],
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          const path = id.replaceAll('\\', '/')
          if (!path.includes('/node_modules/')) return
          if (path.includes('/@vue/') || path.includes('/vue/')) return 'vendor-vue'
          if (path.includes('/gsap/')) return 'vendor-gsap'
          if (path.includes('/three/')) return 'vendor-three'
          if (path.includes('/@xterm/')) return 'vendor-xterm'
          if (path.includes('/marked/') || path.includes('/dompurify/')) return 'vendor-markdown'
        },
      },
    },
  },
  server: {
    // 桌面和业务页共享材质资源，仅放行这三个文件，避免开发态纹理请求被拒绝。
    fs: {
      allow: [
        searchForWorkspaceRoot('.'),
        ...['glass.css', 'glass.js', 'glass-noise.png'].map(name => `../desktop/ui/${name}`),
      ],
    },
    proxy: {
      // 保留浏览器的 Host 和 Origin，让后端继续执行同源校验。
      '/api': { target: 'http://127.0.0.1:8088', ws: true },
      '/healthz': 'http://127.0.0.1:8088',
      '/desktop-updates': 'http://127.0.0.1:8088',
    },
  },
})
