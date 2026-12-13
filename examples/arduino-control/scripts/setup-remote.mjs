import { randomBytes } from 'node:crypto'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'

// Sets the live Worker up once: its database and its secret, then a deploy.
// Later deploys need only `pnpm exec wrangler deploy --secrets-file .dev.vars`.
const config = 'wrangler.jsonc'
const vars = '.dev.vars'
const placeholder = '00000000-0000-0000-0000-000000000000'

function wrangler(...args) {
  if (spawnSync('pnpm', ['exec', 'wrangler', ...args], { stdio: 'inherit' }).status !== 0) throw new Error(`wrangler ${args.join(' ')} failed`)
}
const output = (...args) => execFileSync('pnpm', ['exec', 'wrangler', ...args], { encoding: 'utf8', stdio: ['inherit', 'pipe', 'inherit'] })

if (!existsSync(vars)) writeFileSync(vars, `BETTER_AUTH_SECRET=${randomBytes(32).toString('hex')}\n`, { mode: 0o600 })

const text = readFileSync(config, 'utf8')
if (text.includes(placeholder)) {
  const created = output('d1', 'create', 'arduino-control', '--update-config=false')
  const id = /"database_id":\s*"([0-9a-f-]{36})"/.exec(created)?.[1]
  if (!id) throw new Error(`No database id in wrangler's output:\n${created}`)
  writeFileSync(config, text.replace(placeholder, id))
  console.log(`Created the D1 database arduino-control (${id}) and saved its id to ${config}`)
}
wrangler('d1', 'migrations', 'apply', 'arduino-control', '--remote')
wrangler('deploy', '--secrets-file', vars)
