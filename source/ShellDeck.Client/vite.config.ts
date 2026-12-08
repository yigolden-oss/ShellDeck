import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { VitePWA } from 'vite-plugin-pwa';
const target = process.env.services__shelldeck__http__0 ?? 'http://127.0.0.1:5128';
export default defineConfig({
  plugins: [
    react(), tailwindcss(),
    VitePWA({
      // Ask the user before activating a new service worker; the UI lives in src/pwa/UpdateToast.tsx.
      registerType: 'prompt',
      // The app imports virtual:pwa-register itself, so no registration script is injected.
      injectRegister: false,
      manifest: {
        name: 'ShellDeck',
        short_name: 'ShellDeck',
        description: 'Persistent browser terminal sessions on your Linux server.',
        theme_color: '#10141b',
        background_color: '#10141b',
        display: 'standalone',
        start_url: '/',
        scope: '/',
        icons: [
          { src: '/pwa-192.png', sizes: '192x192', type: 'image/png' },
          { src: '/pwa-512.png', sizes: '512x512', type: 'image/png' },
          { src: '/pwa-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      workbox: {
        globPatterns: ['**/*.{js,css,html,svg,png,woff,woff2}'],
        // The service worker must never answer /api/* with the cached shell.
        navigateFallbackDenylist: [/^\/api\//],
        cleanupOutdatedCaches: true,
      },
      // Run the service worker through the Caddy HTTPS dev origin so install and update flows are testable without publishing.
      devOptions: { enabled: true },
    }),
  ],
  server: {
    host: '127.0.0.1', port: Number(process.env.PORT ?? 5173), strictPort: true,
    proxy: { '/api': { target, ws: true } },
  },
  test: { include: ['src/**/*.test.{ts,tsx}'], environment: 'jsdom', setupFiles: ['./src/test/setup.ts'], globals: true },
});
