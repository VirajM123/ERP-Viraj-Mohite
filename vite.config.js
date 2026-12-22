import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'

// https://vitejs.dev/config/
const config = {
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
    strictPort: true,
    open: true,
    watch: { ignored: ['**/.local-security-mongo/**'] }
  },
  
  // Preview configuration for testing production build
  preview: {
    port: 4173,
    open: true
  }
}

export default defineConfig(({ command, mode }) => {
  const env = loadEnv(mode, process.cwd(), 'VITE_')
  if (command === 'build') {
    const apiRoot = String(env.VITE_API_ROOT || '').trim()
    if (!apiRoot) {
      throw new Error('Production builds require VITE_API_ROOT to identify the API origin.')
    }

    if (apiRoot.startsWith('//')) {
      throw new Error('VITE_API_ROOT must be an absolute HTTPS origin or a same-origin path.')
    }

    let parsedApiRoot
    try {
      parsedApiRoot = new URL(apiRoot, 'https://same-origin.invalid')
    } catch {
      throw new Error('VITE_API_ROOT must be a valid HTTP(S) URL or same-origin path.')
    }

    const isAbsoluteUrl = /^[a-z][a-z\d+.-]*:/i.test(apiRoot)
    if (parsedApiRoot.username || parsedApiRoot.password || parsedApiRoot.search || parsedApiRoot.hash) {
      throw new Error('VITE_API_ROOT must not contain credentials, query parameters or fragments.')
    }
    if (isAbsoluteUrl && (parsedApiRoot.protocol !== 'https:' ||
      ['localhost', '127.0.0.1', '[::1]'].includes(parsedApiRoot.hostname))) {
      throw new Error('Production VITE_API_ROOT must use a non-loopback HTTPS origin.')
    }
  }
  return config
})
