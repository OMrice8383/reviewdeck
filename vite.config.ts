import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const rootDir = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  root: path.resolve(rootDir, 'web'),
  plugins: [react(), tailwindcss()],
  build: {
    outDir: path.resolve(rootDir, 'dist/web'),
    emptyOutDir: true,
    target: 'es2022',
  },
  server: {
    port: 5173,
    host: '127.0.0.1',
    proxy: {
      '/api': 'http://127.0.0.1:4321',
      '/media': 'http://127.0.0.1:4321',
    },
  },
});
