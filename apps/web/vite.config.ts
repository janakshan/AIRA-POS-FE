/// <reference types="vitest/config" />
import { Agent as HttpAgent } from 'node:http';
import { Agent as HttpsAgent } from 'node:https';
import { fileURLToPath, URL } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';

export default defineConfig(({ mode }) => {
  // Shell wins over .env, so `VITE_API_PROXY_TARGET=… pnpm dev` still overrides the file.
  const proxyTarget =
    process.env.VITE_API_PROXY_TARGET ?? loadEnv(mode, process.cwd(), '').VITE_API_PROXY_TARGET;
  const apiProxy = proxyTarget
    ? {
        '/api': {
          target: proxyTarget,
          changeOrigin: true,
          // Reuse upstream connections: without this every API call opens a new TCP connection
          // to the backend (~250 ms extra per request from Sri Lanka to us-east-1).
          agent: proxyTarget.startsWith('https:')
            ? new HttpsAgent({ keepAlive: true })
            : new HttpAgent({ keepAlive: true }),
          // The refresh cookie is set for the backend host; serve it for this origin instead.
          cookieDomainRewrite: '',
        },
      }
    : undefined;

  return {
    plugins: [
      react(),
      tailwindcss(),
      VitePWA({
        registerType: 'autoUpdate',
        injectRegister: false,
        // Online-first (ADR-013): cache the app shell only, never API responses.
        workbox: {
          globPatterns: ['**/*.{js,css,html,svg,woff2}'],
          globIgnores: ['**/mockServiceWorker.js', '**/sw-demo.js'],
          navigateFallbackDenylist: [/^\/api\//, /mockServiceWorker\.js$/, /sw-demo\.js$/],
        },
        manifest: {
          name: 'RBP Business Platform',
          short_name: 'RBP',
          description: 'POS, restaurant, inventory and operations platform',
          theme_color: '#1e2a4a',
          background_color: '#f7f8fa',
          display: 'standalone',
          start_url: '/',
          icons: [
            { src: '/icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any maskable' },
          ],
        },
      }),
    ],
    resolve: {
      alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
    },
    // Real mode: VITE_API_PROXY_TARGET (e.g. http://localhost:3000) serves /api from this origin,
    // so the httpOnly refresh cookie (SameSite=Strict, path /api/v1/auth) needs no CORS.
    server: { port: 5173, proxy: apiProxy },
    preview: { proxy: apiProxy },
    test: {
      environment: 'jsdom',
      include: ['src/**/*.test.{ts,tsx}'],
      setupFiles: ['./src/test/setup.ts'],
      css: false,
      // Unit tests always run against the MSW mocks, whatever .env selects for the dev server.
      env: { VITE_API_MODE: 'mock', VITE_RELEASE: '' },
    },
  };
});
