import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  base: './',
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      '/api': 'https://smartpdf.phongdang.io.vn',
      '/ws': {
        target: 'wss://smartpdf.phongdang.io.vn',
        ws: true,
      },
    },
  },
})
