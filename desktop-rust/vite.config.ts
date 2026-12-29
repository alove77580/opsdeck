// 作者：Lethe；创建日期：2026-12-11。
import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'

// 预览不连接任何业务服务器；正式桌面由 Rust 提供同源业务网关。
export default defineConfig({
  plugins: [vue()],
  server: { host: '127.0.0.1', port: 1420, strictPort: true, watch: { ignored: ['**/.tools/**', '**/.checks/**', '**/src-tauri/**'] } },
  preview: { host: '127.0.0.1', port: 1420, strictPort: true },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    rollupOptions: {
      output: {
        manualChunks(id) {
          const normalized = id.replaceAll('\\', '/')
          if (!normalized.includes('/node_modules/')) return
          if (normalized.includes('/@vue/') || normalized.includes('/vue/')) return 'vendor-vue'
          if (normalized.includes('/gsap/')) return 'vendor-gsap'
          if (normalized.includes('/three/')) return 'vendor-three'
          if (normalized.includes('/@xterm/')) return 'vendor-xterm'
          if (normalized.includes('/marked/') || normalized.includes('/dompurify/')) return 'vendor-markdown'
        },
      },
    },
  },
})
