import react from '@vitejs/plugin-react'
import { defineConfig } from 'vitest/config'

// vitest 4 utilise le Vite 8 du projet : le plugin React configure le JSX.
export default defineConfig({
  plugins: [react()],
  test: {
    environment: 'jsdom',
    include: ['src/**/*.test.{js,jsx}'],
    setupFiles: ['src/__tests__/setup.js'],
    restoreMocks: true,
    // Tests d'integration (App complete) : marge quand la machine est chargee.
    testTimeout: 20000,
  },
})
