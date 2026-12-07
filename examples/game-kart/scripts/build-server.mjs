// Bundles src/server.ts and the workspace packages it uses (from source, through the tsconfig paths) into one file for
// the Container image. node-datachannel is a native addon, so the image installs it instead.
import { build } from 'esbuild'

await build({
  entryPoints: ['src/server.ts'],
  outfile: 'dist-server/server.mjs',
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node24',
  tsconfig: 'tsconfig.json',
  external: ['node-datachannel', 'node-datachannel/*', 'bufferutil', 'utf-8-validate'],
  banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
  logLevel: 'info',
})
