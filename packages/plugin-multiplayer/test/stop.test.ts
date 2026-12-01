import { afterEach, describe, expect, it, vi } from 'vitest'
import * as z from 'zod'
import { defineContract } from '@super-line/core'
import { createSuperLineServer } from '@super-line/server'
import { createSuperLineClient } from '@super-line/client'
import { createLoopbackTransport } from '@super-line/transport-loopback'
import { memoryCollections } from '@super-line/collections-memory'
import { defineWorld, multiplayerContract } from '../src/index.js'
import { multiplayer } from '../src/server.js'
import { multiplayerClient } from '../src/client.js'

const field = defineWorld({
  state: z.object({ players: z.record(z.string(), z.object({ x: z.number(), v: z.number() })) }),
  command: z.object({ v: z.number() }),
  tickRate: 30,
  sendRate: 10,
  maxPlayers: 4,
  initialState: () => ({ players: {} }),
  onJoin(state, { player }) {
    state.players[player] = { x: 0, v: 0 }
  },
  onLeave(state, { player }) {
    delete state.players[player]
  },
  onCommand(state, command, { player }) {
    const me = state.players[player]
    if (me) me.v = command.v
  },
  onTick(state) {
    for (const p of Object.values(state.players)) p.x += p.v
  },
  entity: (state, id) => state.players[id],
  lerp: (a, b, t) => ({ x: a.x + (b.x - a.x) * t, v: b.v }),
})
const fragment = multiplayerContract(field)
const contract = defineContract({ roles: { user: {} }, plugins: [fragment] })

const cleanups: Array<() => unknown> = []
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn()
  vi.useRealTimers()
})

async function play(holdMs: number) {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance', 'Date'] })
  const loopback = createLoopbackTransport()
  const srv = createSuperLineServer(contract, {
    transports: [loopback.server],
    collections: memoryCollections(),
    authenticate: () => ({ role: 'user' as const, ctx: {} }),
    identify: () => 'me',
    plugins: [multiplayer({ world: field, onlyWorld: null, authorize: () => true }).plugin],
  })
  cleanups.push(() => srv.close())
  const client = createSuperLineClient(contract, { transport: loopback.client(), role: 'user' })
  cleanups.push(() => client.close())
  const mp = multiplayerClient(client, fragment, { clockEveryMs: 1000 })
  cleanups.push(() => mp.close())
  const world = await mp.join('w')
  const me = world.seat
  const xs: number[] = []
  const render = async (ms: number) => {
    for (let t = 0; t < ms; t += 4) {
      await vi.advanceTimersByTimeAsync(4)
      xs.push(world.at(me)!.x)
    }
  }
  await render(500)
  for (let i = 0; i < 4; i++) {
    void world.send({ v: 1 })
    await render(holdMs)
    void world.send({ v: 0 })
    await render(400)
  }
  return xs
}

const backwards = (xs: number[]): number => {
  let peak = 0
  let back = 0
  for (const x of xs) {
    peak = Math.max(peak, x)
    back = Math.max(back, peak - x)
  }
  return back
}

describe('releasing the key', () => {
  it.each([301, 317, 333, 350, 366, 383, 399])(
    'the own entity stops where it is drawn, within a fraction of a tick (held %i ms)',
    async (holdMs) => {
      expect(backwards(await play(holdMs))).toBeLessThan(0.25)
    },
  )
})
