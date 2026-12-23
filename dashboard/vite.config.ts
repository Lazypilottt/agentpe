import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

const target = process.env.SWITCH_URL ?? 'http://localhost:8080';

export default defineConfig({
  plugins: [react()],
  test: { include: ['test/**/*.test.ts'] },
  server: {
    port: 5173,
    proxy: { '/api': { target, rewrite: (path) => path.replace(/^\/api/, '') } },
  },
  preview: {
    port: 5173,
    proxy: { '/api': { target, rewrite: (path) => path.replace(/^\/api/, '') } },
  },
});
