import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: {
    host: '127.0.0.1',
    port: 5173,
    proxy: {
      // 本地声音克隆可能跑数小时；默认代理超时会空响应 → 前端 "Unexpected end of JSON input"
      '/api': {
        target: 'http://127.0.0.1:5174',
        timeout: 6 * 60 * 60 * 1000,
        proxyTimeout: 6 * 60 * 60 * 1000,
      },
      '/files': {
        target: 'http://127.0.0.1:5174',
        timeout: 6 * 60 * 60 * 1000,
        proxyTimeout: 6 * 60 * 60 * 1000,
      },
    },
  },
});
