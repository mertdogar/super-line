// Builds the designer page into dist/designer when its package is installed (`pnpm designer:vendor`), and
// leaves the rest of the build alone when it is not.
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'

const designer = new URL('../designer/', import.meta.url)
if (!existsSync(new URL('node_modules/@ommaworks/super-designer', designer))) {
  console.log('designer page left out: `pnpm designer:vendor <path to super-designer>` adds it')
  process.exit(0)
}
const built = spawnSync(process.execPath, ['node_modules/vite/bin/vite.js', 'build'], { cwd: designer, stdio: 'inherit' })
process.exit(built.status ?? 1)
