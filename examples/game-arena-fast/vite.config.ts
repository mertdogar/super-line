import { fileURLToPath, URL } from 'node:url'
import { defineConfig } from 'vite'

const r = (p: string) => fileURLToPath(new URL(p, import.meta.url))

export default defineConfig({
  resolve: {
    alias: {
      '@super-line/core': r('../../packages/core/src/index.ts'),
      '@super-line/client': r('../../packages/client/src/index.ts'),
      '@super-line/plugin-auth/client': r('../../packages/plugin-auth/src/client.ts'),
      '@super-line/plugin-auth': r('../../packages/plugin-auth/src/index.ts'),
      '@super-line/plugin-multiplayer/client': r('../../packages/plugin-multiplayer/src/client.ts'),
      '@super-line/plugin-multiplayer': r('../../packages/plugin-multiplayer/src/index.ts'),
      '@super-line/multiplayer-cloudflare/client': r('../../packages/multiplayer-cloudflare/src/client.ts'),
      '@super-line/transport-websocket': r('../../packages/transport-websocket/src/index.ts'),
    },
  },
  // `pnpm dev` runs the world server on :8080 beside this; the page's socket goes through here to it.
  server: {
    port: 5173,
    proxy: { '/ws': { target: 'ws://localhost:8080', ws: true } },
  },
})
