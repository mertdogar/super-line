import { existsSync } from 'node:fs'
import { fileURLToPath, URL } from 'node:url'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

const r = (p: string) => fileURLToPath(new URL(p, import.meta.url))

// Builds the page in ./page into ./dist, which the Worker serves as static files.
export default defineConfig({
  root: 'page',
  // The designer page is built only where its package is installed, and the link to it shows only then.
  define: { __DESIGNER__: existsSync(r('./designer/node_modules/@ommaworks/super-designer')) },
  resolve: {
    alias: {
      '@/': r('./page/'),
      '@super-line/core': r('../../packages/core/src/index.ts'),
      '@super-line/client': r('../../packages/client/src/index.ts'),
      '@super-line/transport-websocket': r('../../packages/transport-websocket/src/index.ts'),
    },
  },
  build: { outDir: '../dist', emptyOutDir: true },
  plugins: [tailwindcss(), react()],
})
