// 作者：Lethe；创建日期：2026-12-11。
import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
export default defineConfig({ base: './', resolve: { dedupe: ['vue'] }, plugins: [vue()], build: { outDir: 'dist', emptyOutDir: true } })
