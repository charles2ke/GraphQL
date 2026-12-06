import { fileURLToPath } from 'node:url'

import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// https://vite.dev/config/
export default defineConfig({
  base: process.env.GITHUB_PAGES === 'true' ? '/GraphQL/' : '/',
  plugins: [react()],
  // The playground bundles the API's schema and resolvers from ../src (see
  // src/browserApi.js). Their Node-only dependencies are swapped for browser
  // stand-ins: the built-ins used by the file/shared cache stores (unused in
  // the browser) and an empty `process.env`, which selects the mock finance
  // connectors and the in-memory cache.
  resolve: {
    alias: [
      {
        find: /^node:(fs|fs\/promises|module|path)$/,
        replacement: fileURLToPath(new URL('./src/nodeBuiltinStub.js', import.meta.url)),
      },
    ],
  },
  define: {
    'process.env': '{}',
  },
  server: {
    fs: {
      allow: ['.', '../src'],
    },
    proxy: {
      '/graphql': 'http://localhost:4000',
    },
  },
})
