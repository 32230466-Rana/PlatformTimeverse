import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// The backend listens on 127.0.0.1:3100 and sets its refresh cookie on /api/auth; proxying keeps everything same-origin.
export default defineConfig({
  plugins: [react()],
  server: { port: 5173, proxy: { '/api': { target: process.env.TV_API_URL || 'http://127.0.0.1:3100', changeOrigin: false } } },
  preview: { port: 5173, proxy: { '/api': { target: process.env.TV_API_URL || 'http://127.0.0.1:3100', changeOrigin: false } } },
});
