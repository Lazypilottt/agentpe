import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const target = process.env.SWITCH_URL ?? 'http://localhost:8080';

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: { '/api': { target, rewrite: (path) => path.replace(/^\/api/, '') } },
  },
  preview: {
    port: 5173,
    proxy: { '/api': { target, rewrite: (path) => path.replace(/^\/api/, '') } },
  },
});
