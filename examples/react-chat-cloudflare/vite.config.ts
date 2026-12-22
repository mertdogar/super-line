import { fileURLToPath, URL } from 'node:url'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

const r = (p: string) => fileURLToPath(new URL(p, import.meta.url))

// Resolve the workspace packages to source so the SPA bundles without a build step, and with one copy of each.
export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      '@': r('src'),
      '@super-line/core': r('../../packages/core/src/index.ts'),
      '@super-line/client': r('../../packages/client/src/index.ts'),
      '@super-line/react': r('../../packages/react/src/index.ts'),
      '@super-line/collections-crdt-memory': r('../../packages/collections-crdt-memory/src/index.ts'),
      '@super-line/transport-websocket': r('../../packages/transport-websocket/src/index.ts'),
      '@super-line/plugin-auth': r('../../packages/plugin-auth/src/index.ts'),
      '@super-line/plugin-chat/client': r('../../packages/plugin-chat/src/client.ts'),
      '@super-line/plugin-chat/react': r('../../packages/plugin-chat/src/react.tsx'),
      '@super-line/plugin-chat': r('../../packages/plugin-chat/src/index.ts'),
    },
  },
})
