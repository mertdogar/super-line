// `pnpm test:arduino`: start the test server, run the host tests against it, then build Basic and Rows for both boards
// and ApiKey, Control, EPaper and ControlEPaper for ESP32.

import { spawn, spawnSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const arduino = join(dirname(fileURLToPath(import.meta.url)), '..')
const serverDir = join(arduino, 'test-server')

const server = spawn(join(serverDir, 'node_modules/.bin/tsx'), ['server.ts'], {
  cwd: serverDir,
  stdio: ['ignore', 'pipe', 'inherit'],
})
const stop = () => server.kill()
process.on('exit', stop)

const ready = await new Promise((resolve, reject) => {
  let out = ''
  server.stdout.on('data', (chunk) => {
    out += chunk
    const match = out.match(/READY (\d+) (\S+) (\d+)/)
    if (match) resolve({ port: match[1], apiKey: match[2], peerPort: match[3] })
  })
  server.on('exit', (code) => reject(new Error(`test server exited with code ${code} before it was ready`)))
  setTimeout(() => reject(new Error('test server was not ready within 30 s')), 30_000).unref()
})

const pio = (...args) => pioWith({}, ...args)
const pioWith = (env, ...args) =>
  spawnSync('pio', args, {
    cwd: arduino,
    stdio: 'inherit',
    env: { ...process.env, ...env, SUPERLINE_TEST_PORT: ready.port, SUPERLINE_TEST_API_KEY: ready.apiKey, SUPERLINE_TEST_PEER_PORT: ready.peerPort },
  }).status ?? 1

// `pnpm test:arduino -f test_requests` runs one host suite and skips the board builds.
const only = process.argv.slice(2)
const status = pio('test', '-e', 'native', ...only) || (only.length
    ? 0
    : pio('run', '-e', 'esp32', '-e', 'esp8266') || pioWith({ PLATFORMIO_SRC_DIR: 'SuperLine/examples/Rows' }, 'run', '-e', 'esp32', '-e', 'esp8266') || pioWith({ PLATFORMIO_SRC_DIR: 'SuperLine/examples/ApiKey' }, 'run', '-e', 'esp32') || pioWith({ PLATFORMIO_SRC_DIR: 'SuperLine/examples/Control' }, 'run', '-e', 'esp32') || pioWith({ PLATFORMIO_SRC_DIR: 'SuperLine/examples/EPaper' }, 'run', '-e', 'epaper') || pioWith({ PLATFORMIO_SRC_DIR: 'SuperLine/examples/ControlEPaper' }, 'run', '-e', 'epaper'))
stop()
process.exit(status)
