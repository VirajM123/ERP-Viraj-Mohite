import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// https://vitejs.dev/config/
export default defineConfig({
  plugins: [react()],
  // Set base path for deployment - change this if deploying to a subdirectory
  // For root domain, use '/'
  // For subdirectory like /billing-software/, use '/billing-software/'
  base: '/',
  
  // Build configuration
  build: {
    outDir: 'dist',
    assetsDir: 'assets',
    sourcemap: false,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes('node_modules')) return undefined
          if (id.includes('recharts') || id.includes('d3-')) return 'charts'
          if (id.includes('jspdf') || id.includes('html2canvas')) return 'pdf-tools'
          if (id.includes('xlsx')) return 'spreadsheets'
          if (id.includes('@headlessui') || id.includes('@radix-ui') || id.includes('lucide-react')) return 'ui'
          if (id.includes('mongoose') || id.includes('express')) return 'server-vendor'
          return 'vendor'
        }
      }
    }
  },
  
  // Server configuration for local development
  server: {
    port: 5173,
    open: true,
    watch: { ignored: ['**/.local-security-mongo/**'] }
  },
  
  // Preview configuration for testing production build
  preview: {
    port: 4173,
    open: true
  }
})
