import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  base: '/mediamanager/',
  plugins: [react()],
  server: {
    port: 5174,
    proxy: {
      '/mediamanager/api': {
        target: 'http://127.0.0.1:8788',
        rewrite: (p) => p.replace(/^\/mediamanager/, ''),
      },
    },
  },
  build: { outDir: 'dist', emptyOutDir: true },
});
