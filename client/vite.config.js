import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    host: true,
    port: 5173,
    // Dev-only: allow the Vite dev server to serve requests arriving through an
    // HTTPS tunnel (e.g. trycloudflare.com) so share links work externally.
    // The proxy below forwards /api to the local backend, so one tunnel URL
    // serves both the app and the API same-origin (cookies keep working).
    allowedHosts: true,
    proxy: {
      '/api': {
        target: process.env.VITE_API_URL || `http://localhost:${process.env.PORT || 4000}`,
        changeOrigin: true,
        xfwd: true,
      },
    },
  },
  build: {
    chunkSizeWarningLimit: 1600,
  },
});

//
//
