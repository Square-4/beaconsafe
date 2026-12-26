import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  base: './',
  plugins: [react()],
  // cli/src/pq.ts is shared with the CLI, and has to find the package here.
  resolve: { dedupe: ['@noble/post-quantum'] },
  server: {
    host: '127.0.0.1',
    port: 5173,
    // The page uses files from the whole repo. Keep the dev server out of the local keys.
    fs: { allow: ['..'], deny: ['.env', '.env.*', '**/.git/**', '**/.secrets/**'] },
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:4177',
        changeOrigin: false,
      },
    },
  },
  build: {
    target: 'es2022',
  },
});
