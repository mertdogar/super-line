import { fileURLToPath, URL } from 'node:url'
import { defineConfig } from 'vite'

const r = (p: string) => fileURLToPath(new URL(p, import.meta.url))

export default defineConfig({
  resolve: {
    alias: {
      '@super-line/core': r('../../packages/core/src/index.ts'),
      '@super-line/client': r('../../packages/client/src/index.ts'),
      '@super-line/plugin-auth': r('../../packages/plugin-auth/src/index.ts'),
      '@super-line/plugin-chat/client': r('../../packages/plugin-chat/src/client.ts'),
      '@super-line/plugin-chat': r('../../packages/plugin-chat/src/index.ts'),
      '@super-line/plugin-multiplayer/client': r('../../packages/plugin-multiplayer/src/client.ts'),
      '@super-line/plugin-multiplayer': r('../../packages/plugin-multiplayer/src/index.ts'),
      '@super-line/transport-websocket': r('../../packages/transport-websocket/src/index.ts'),
    },
  },
})
