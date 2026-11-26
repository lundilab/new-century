import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
import tailwindcss from '@tailwindcss/vite'
export default defineConfig({
  root: '/home/matrice/Documents/projets/NCIL/frontend/support-Rh',
  plugins: [react(), tailwindcss()],
  server: { port: 5180, strictPort: true, proxy: { '/api': 'http://127.0.0.1:8001' } },
})
