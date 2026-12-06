import { afterEach, describe, expect, it } from 'vitest'
import * as z from 'zod'
import { defineContract } from '@super-line/core'
import { createSuperLineServer } from '@super-line/server'
import { createSuperLineClient } from '@super-line/client'
import { createLoopbackTransport } from '@super-line/transport-loopback'
import { memoryCollections } from '@super-line/collections-memory'
import { defineWorld, multiplayerContract } from '@super-line/plugin-multiplayer'
import { multiplayer } from '@super-line/plugin-multiplayer/server'
import { multiplayerClient } from '@super-line/plugin-multiplayer/client'
import { cloudflareFastPath } from '../src/index.js'
import { cloudflareFastPathClient } from '../src/client.js'
import { fakeSfu, type FakeChannel } from './fake-sfu.js'

const arena = defineWorld({
  state: z.object({ players: z.record(z.string(), z.object({ x: z.number() })), ticks: z.number() }),
  command: z.object({ type: z.literal('move'), dx: z.number() }),
  maxPlayers: 8,
  tickRate: 20,
  sendRate: 20,
  initialState: () => ({ players: {} as Record<string, { x: number }>, ticks: 0 }),
  fast: () => true,
  onJoin(state, { player }) {
    state.players[player] = { x: 0 }
  },
  onLeave(state, { player }) {
    delete state.players[player]
  },
  onCommand(state, command, { player }) {
    state.players[player]!.x += command.dx
  },
  onTick(state) {
    state.ticks++
  },
})

const fragment = multiplayerContract(arena)
const contract = defineContract({ roles: { user: {} }, plugins: [fragment] })

const cleanups: Array<() => unknown> = []
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn()
})

async function until(pred: () => boolean | Promise<boolean>, label: string, ms = 5_000) {
  const start = Date.now()
  while (!(await pred())) {
    if (Date.now() - start > ms) throw new Error(`timed out waiting for ${label}`)
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

describe('a plugin-multiplayer world on the Cloudflare fast path', () => {
  it('comes up, carries patch frames and fast commands, and cleans up a dropped client', async () => {
    const net = fakeSfu()
    const fast = cloudflareFastPath({ appId: 'app', token: 't', fetch: net.fetch, rtc: net.rtc('server') })
    const loopback = createLoopbackTransport()
    const kit = multiplayer({ world: arena, onlyWorld: null, authorize: () => true, fastPath: fast, stats: true })
    const srv = createSuperLineServer(contract, {
      transports: [loopback.server],
      collections: memoryCollections(),
      authenticate: (h) => ({ role: 'user' as const, ctx: { user: h.query.user ?? 'anon' } }),
      identify: (conn) => (conn.ctx as { user: string }).user,
      plugins: [kit.plugin],
    })
    cleanups.push(() => srv.close(), () => fast.close())

    const connect = (user: string) => {
      const client = createSuperLineClient(contract, { transport: loopback.client(), role: 'user', params: { user } })
      const mp = multiplayerClient(client, fragment, { fastPath: cloudflareFastPathClient({ rtc: net.rtc(user) }) })
      cleanups.push(() => client.close(), () => mp.close())
      return { client, mp }
    }

    const ann = connect('ann')
    const bob = connect('bob')
    const a = await ann.mp.join('w')
    const b = await bob.mp.join('w')
    await until(() => a.stats().fastPath && b.stats().fastPath, 'fast path up')

    const frames = () =>
      [...net.peers.find((p) => p.owner === 'server')!.channels.values()].flatMap((c: FakeChannel) =>
        c.sent.filter((m): m is Uint8Array => m instanceof Uint8Array).map((m) => JSON.parse(new TextDecoder().decode(m))),
      )
    await until(() => frames().some((f: { patch?: unknown }) => f.patch !== undefined), 'a patch frame')

    const result = a.send({ type: 'move', dx: 3 })
    await expect(result).resolves.toMatchObject({ handled: true })
    await until(async () => (await kit.worlds.get('w'))!.state.players.ann!.x === 3, 'the command ran')
    expect((await kit.worlds.get('w'))!.stats!.fastSeats).toBe(2)

    expect(fast.seats).toBe(2)
    bob.client.close()
    await until(() => fast.seats === 1, 'bob released')
    expect(a.stats().fastPath).toBe(true)

    await srv.close()
    await fast.close()
    await until(() => net.open().peers <= 1, 'peers closed')
    ann.client.close()
    await until(() => net.open().peers === 0 && net.open().channels === 0, 'nothing open')
    expect(net.leaked).toBe(0)
  })
})
