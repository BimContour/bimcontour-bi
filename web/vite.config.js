import { fileURLToPath, URL } from 'node:url'
import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'

// BimContour BI — клиент (Vue 3 + Vite).
// dev: http://localhost:5173, API проксируется на локальный сервер (порт 8790).
// prod: npm run build -> web/dist (сервер Fastify отдаёт статику).
export default defineConfig({
  plugins: [vue()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  server: {
    port: 5173,
    strictPort: true,
    watch: {
      // OneDrive + атомарные записи редактора иногда блокируют временные файлы:
      // не даём watcher упасть с EBUSY на *.tmp / *.TMP / ~RFxxxx.TMP / ~$lock.
      ignored: [
        '**/node_modules/**',
        '**/.git/**',
        '**/*.tmpdir/**',
        '**/*.tmp',
        '**/*.TMP',
        '**/~*',
      ],
    },
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:8790',
        changeOrigin: true,
        // SSE (/api/sync/jobs/:id/events) должен идти потоком, без буферизации.
        configure(proxy) {
          proxy.on('proxyReq', (proxyReq) => {
            proxyReq.setHeader('accept-encoding', 'identity')
          })
        },
      },
    },
    fs: {
      // демо-сид лежит в server/seed рядом с web/, разрешаем читать корень репозитория
      allow: [fileURLToPath(new URL('..', import.meta.url))],
    },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    chunkSizeWarningLimit: 1600,
  },
})
