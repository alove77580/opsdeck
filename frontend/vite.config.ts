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
