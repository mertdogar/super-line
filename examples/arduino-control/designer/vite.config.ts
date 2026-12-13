import { fileURLToPath, URL } from 'node:url'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

const r = (p: string) => fileURLToPath(new URL(p, import.meta.url))

// Builds the designer page into ../dist/designer, beside the page the Worker already serves. This folder is its
// own package, outside the workspace: its one outside dependency is a tarball that is not in git.
export default defineConfig({
  base: '/designer/',
  resolve: {
    alias: {
      '@super-line/core': r('../../../packages/core/src/index.ts'),
      '@super-line/client': r('../../../packages/client/src/index.ts'),
      '@super-line/transport-websocket': r('../../../packages/transport-websocket/src/index.ts'),
    },
    dedupe: ['react', 'react-dom'],
  },
  build: { outDir: '../dist/designer', emptyOutDir: true },
  plugins: [react()],
})
