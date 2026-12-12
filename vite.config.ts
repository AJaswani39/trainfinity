import react from '@vitejs/plugin-react'
import { defineConfig, loadEnv } from 'vite'
import { VitePWA } from 'vite-plugin-pwa'
import { apiPort } from './server/port.ts'

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), 'CARTO_KEY')
  const cartoKey = (process.env.CARTO_KEY ?? env.CARTO_KEY ?? '').trim()
  const proxy = { '/api': 'http://127.0.0.1:' + apiPort() }
  return {
    plugins: [react(), VitePWA({
      registerType: 'prompt',
      injectRegister: null,
      manifest: {
        id: '/',
        name: 'trainFinity',
        short_name: 'trainFinity',
        description: 'MARTA rail and bus tracking, departure boards, and journey planning for Atlanta.',
        start_url: '/',
        scope: '/',
        display: 'standalone',
        theme_color: '#0b1018',
        background_color: '#0b1018',
        icons: [
          { src: '/pwa/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
          { src: '/pwa/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
          { src: '/pwa/maskable-192.png', sizes: '192x192', type: 'image/png', purpose: 'maskable' },
          { src: '/pwa/maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      workbox: {
        cacheId: 'trainfinity',
        cleanupOutdatedCaches: true,
        navigateFallback: '/index.html',
        navigateFallbackDenylist: [/^\/api(?:\/|$)/],
        globPatterns: [
          'index.html', 'favicon.svg', 'manifest.webmanifest', 'pwa/*.png',
          'assets/**/*.{js,css,png,svg,woff2}', 'assets/marta{Schedule,AlertIndex,BusCatalog}-*.json',
        ],
        maximumFileSizeToCacheInBytes: 5 * 1024 * 1024,
        manifestTransforms: [async entries => {
          const bytes = entries.reduce((sum, entry) => sum + entry.size, 0)
          if (bytes > 10 * 1024 * 1024) throw new Error('trainFinity offline assets exceed the 10 MiB precache budget')
          return { manifest: entries }
        }],
      },
    })],
    define: { __CARTO_KEY__: JSON.stringify(cartoKey) },
    server: { proxy },
    preview: { proxy },
  }
})
