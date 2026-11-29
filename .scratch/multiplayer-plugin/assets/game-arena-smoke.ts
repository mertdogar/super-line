import { createSuperLineClient } from '@super-line/client'
import { SuperLineError } from '@super-line/core'
import { authClient } from '@super-line/plugin-auth/client'
import type { TokenStorage } from '@super-line/plugin-auth/client'
import { multiplayerClient } from '@super-line/plugin-multiplayer/client'
import { webSocketClientTransport } from '@super-line/transport-websocket'
import { arenaContract, contract } from './src/contract.js'

const base = process.argv[2] ?? 'ws://localhost:8799'
const WORLD = `smoke-${Date.now()}`
const url = `${base}/ws?world=${WORLD}`
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const ok = (cond: unknown, what: string) => {
  console.log(cond ? 'PASS' : 'FAIL', what)
  if (!cond) process.exitCode = 1
}

const memory = (): TokenStorage => {
  let t: string | null = null
  return { get: () => t, set: (v) => void (t = v) }
}
const person = (storage = memory()) =>
  authClient({
    authedRole: 'user',
    storage,
    connect: ({ role, params }) =>
      createSuperLineClient(contract, { transport: webSocketClientTransport({ url }), role: role as 'user', params }),
  })

const guest = person()
await guest.ready
try {
  await multiplayerClient(guest.client, arenaContract).join(WORLD)
  ok(false, 'guest join refused')
} catch (err) {
  ok(err instanceof SuperLineError && err.code === 'FORBIDDEN', `guest join refused (${(err as Error).message})`)
}
guest.client.close()

const aStore = memory()
const a = person(aStore)
const b = person()
await Promise.all([a.ready, b.ready])
await a.signUp({ email: 'ada@example.com', password: 'password123', displayName: 'Ada' })
await b.signUp({ email: 'bo@example.com', password: 'password123', displayName: 'Bo' })
const wa = await multiplayerClient(a.client, arenaContract).join(WORLD)
const wb = await multiplayerClient(b.client, arenaContract).join(WORLD)
await sleep(300)
ok(wa.state.players[wb.seat]?.name === 'Bo' && wb.state.players[wa.seat]?.name === 'Ada', 'both see each other with account names')

const ballStart = { ...wa.state.ball }
const bStart = { ...wb.state.players[wb.seat]! }
const towardBall = (from: { x: number; y: number }) => {
  const dx = ballStart.x - from.x
  const dy = ballStart.y - from.y
  const d = Math.hypot(dx, dy)
  return { x: dx / d, y: dy / d }
}
const seenByA: number[] = []
wa.on('frame', (f) => seenByA.push(f.state.players[wb.seat]!.x))
await wa.send({ x: 1, y: 0 })
await wb.send({ x: -1, y: 0 })
await sleep(1400)
await wa.send(towardBall(wa.state.players[wa.seat]!))
await wb.send(towardBall(wb.state.players[wb.seat]!))
await sleep(2000)
ok(new Set(seenByA).size > 5, `A received B moving across ${seenByA.length} frames`)
const ballNow = wa.state.ball
ok(Math.hypot(ballNow.x - ballStart.x, ballNow.y - ballStart.y) > 0.5, `ball moved (${JSON.stringify(ballStart)} → ${JSON.stringify(ballNow)})`)
ok(JSON.stringify(wa.state.ball) === JSON.stringify(wb.state.ball) || Math.abs(wa.tick - wb.tick) <= 3, 'both see the same ball')
const drawnB = wa.at(wb.seat)
ok(drawnB && Math.hypot(drawnB.x - wb.state.players[wb.seat]!.x, drawnB.y - wb.state.players[wb.seat]!.y) < 2, 'A interpolates B near its server position')

await wa.send({ x: 0, y: 0 })
await sleep(300)
const before = wa.state.players[wa.seat]!
const seatA = wa.seat
a.client.close()
await sleep(1500)
ok(wb.state.players[seatA] !== undefined, 'a dropped player stays in the world inside the grace period')
const a2 = person(aStore)
await a2.ready
ok(a2.state.status === 'authed', 'a reload restores the session from storage')
const wa2 = await multiplayerClient(a2.client, arenaContract).join(WORLD)
const after = wa2.state.players[wa2.seat]!
ok(wa2.seat === seatA && Math.abs(after.x - before.x) < 0.01 && Math.abs(after.y - before.y) < 0.01, 'the reload resumed the same character where it stood')

const a3 = person(aStore)
await a3.ready
let closed: string | undefined
wa2.on('closed', ({ reason }) => (closed = reason))
const wa3 = await multiplayerClient(a3.client, arenaContract).join(WORLD)
await sleep(300)
ok(closed === 'replaced' && wa3.seat === seatA, `a second tab of the same user takes the seat; the first hears "${closed}"`)

await wb.leave()
await b.signOut()
for (const c of [a2, a3, b]) c.client.close()
process.exit()
