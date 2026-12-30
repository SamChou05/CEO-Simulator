import { frontendPlugin } from './scripts/frontend-plugin.mjs'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
export default defineConfig({
  plugins: [react(), frontendPlugin()],
  worker: { format: 'es', plugins: () => [frontendPlugin()] },
  server: { cors: false, fs: { strict: true } },
  build: {
    rollupOptions: {
      output: {
        // Preload React alongside Relay and give it a stable hash across UI changes.
        manualChunks: {
          design: ['./src/design/WorkspaceDesign.tsx'],
          react: ['react', 'react-dom/client', 'react/jsx-runtime'],
        },
      },
    },
  },
})
