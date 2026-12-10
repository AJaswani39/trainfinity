import react from '@vitejs/plugin-react'
import { defineConfig, loadEnv } from 'vite'

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), ['API_PORT', 'CARTO_KEY'])
  const cartoKey = (process.env.CARTO_KEY ?? env.CARTO_KEY ?? '').trim()
  const proxy = { '/api': 'http://127.0.0.1:' + (process.env.API_PORT ?? env.API_PORT ?? '3001') }
  return {
    plugins: [react()],
    define: { __CARTO_KEY__: JSON.stringify(cartoKey) },
    server: { proxy },
    preview: { proxy },
  }
})
