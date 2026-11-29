import { createSuperLineClient } from '@super-line/client'
import type { RawConn } from '@super-line/core'
import { authClient } from '@super-line/plugin-auth/client'
import type { TokenStorage } from '@super-line/plugin-auth/client'
import { multiplayerClient } from '@super-line/plugin-multiplayer/client'
import { webSocketClientTransport } from '@super-line/transport-websocket'
import { arenaContract, contract } from './src/contract.js'
import { delayedTransport, getNetSim, setNetSim } from './src/netsim.js'

const WORLD = `netsim-${Date.now()}`
const url = `ws://localhost:8787/ws?world=${WORLD}`
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
let token: string | null = null
const storage: TokenStorage = { get: () => token, set: (v) => void (token = v) }
let raw: RawConn | undefined
const inner = delayedTransport(webSocketClientTransport({ url }), { setting: getNetSim })
const transport = { connect: (p: Record<string, string>, h: Parameters<typeof inner.connect>[1]) => (raw = inner.connect(p, h)) }
const auth = authClient({
  authedRole: 'user',
  storage,
  connect: ({ role, params }) => createSuperLineClient(contract, { transport, role: role as 'user', params }),
})
await auth.ready
await auth.signUp({ email: `n${Date.now()}@example.com`, password: 'password123', displayName: 'Net' })
const client = auth.client!
const world = await multiplayerClient(client, arenaContract).join(WORLD)
let lastTick = -1
let reordered = 0
world.on('frame', (f) => {
  if (f.tick < lastTick) reordered++
  lastTick = f.tick
})

const rtt = async () => {
  const ms: number[] = []
  for (let i = 0; i < 8; i++) {
    const t = performance.now()
    await (client as unknown as { mpClock(i: { world: string }): Promise<unknown> }).mpClock({ world: WORLD })
    ms.push(performance.now() - t)
  }
  ms.sort((a, b) => a - b)
  return { median: ms[4]!.toFixed(1), min: ms[0]!.toFixed(1), max: ms[7]!.toFixed(1) }
}

for (const delayMs of process.env.D ? [] : [0, 50, 150, 300]) {
  setNetSim({ delayMs, jitterMs: 0 })
  await sleep(delayMs * 2 + 50)
  console.log(`delay ${delayMs} jitter 0`, await rtt())
}
if (!process.env.D) setNetSim({ delayMs: 150, jitterMs: 50 })
await sleep(400)
const before = lastTick
await sleep(3000)
console.log('delay 150 jitter 50', await rtt(), `frames reordered: ${reordered}, ticks advanced ${lastTick - before}`)

const tStart = performance.now()
const D = Number(process.env.D ?? 150)
setNetSim({ delayMs: D, jitterMs: 0 })
let reconnected = false
client.onReconnect(() => ((reconnected = true), console.log('reconnected at', (performance.now() - tStart).toFixed(0))))
world.on('closed', (e) => console.log('world closed', e))
raw!.terminate()
const t0 = lastTick
let waited = 0
while ((!reconnected || lastTick <= t0 + 3) && waited < 70_000) (waited += 100, await sleep(100))
console.log('frames resumed after', (performance.now() - tStart).toFixed(0), 'ms')
console.log('after terminate: reconnected', reconnected, 'frames resumed', lastTick > t0, 'rtt', await rtt())
await world.leave()
client.close()
process.exit(0)
