import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as z from 'zod'
import { defineContract } from '@super-line/core'
import { createSuperLineServer } from '@super-line/server'
import { createSuperLineClient } from '@super-line/client'
import { createLoopbackTransport } from '@super-line/transport-loopback'
import { memoryCollections } from '@super-line/collections-memory'
import { defineWorld, multiplayerContract } from '../src/index.js'
import { multiplayer } from '../src/server.js'

const cost = { ms: 0, perTick: 2, spikeAt: 40, spikeMs: 7 }

const world = defineWorld({
  state: z.object({ n: z.number(), players: z.array(z.string()) }),
  command: z.object({ add: z.number() }),
  tickRate: 30,
  sendRate: 10,
  maxPlayers: 4,
  initialState: () => ({ n: 0, players: [] as string[] }),
  onJoin(state, { player }) {
    state.players.push(player)
  },
  onCommand(state, command) {
    state.n += command.add
  },
  onTick(state, { tick }) {
    state.n += 1
    cost.ms += tick === cost.spikeAt ? cost.spikeMs : cost.perTick
  },
})

const contract = defineContract({ roles: { user: {} }, plugins: [multiplayerContract(world)] })

function setup(stats: boolean | undefined) {
  const loopback = createLoopbackTransport()
  const conns = new Map<string, string>()
  const kit = multiplayer({ world, onlyWorld: null, authorize: () => true, seatGraceMs: 60_000, ...(stats !== undefined ? { stats } : {}) })
  const srv = createSuperLineServer(contract, {
    transports: [loopback.server],
    collections: memoryCollections(),
    authenticate: (h) => ({ role: 'user' as const, ctx: { user: h.query.user ?? 'anon' } }),
    identify: (conn) => (conn.ctx as { user: string }).user,
    onConnection: (conn) => void conns.set((conn.ctx as { user: string }).user, conn.id),
    plugins: [kit.plugin],
  })
  cleanups.push(() => srv.close())
  const connect = (user: string) => {
    const wire: number[] = []
    const client = createSuperLineClient(contract, {
      transport: loopback.client(),
      role: 'user',
      params: { user },
      plugins: [
        {
          name: 'wire',
          onClientSideEvent: (e) => {
            if (e.k === 'frame' && e.dir === 'in' && e.f.t === 'evt' && e.f.e === 'mp.state') wire.push(e.bytes)
          },
        },
      ],
    })
    cleanups.push(() => client.close())
    return Object.assign(client, { wire })
  }
  const drop = (user: string) => srv.toConn(conns.get(user)!).close()
  return { kit, connect, drop }
}

const cleanups: Array<() => unknown> = []
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] })
  cost.ms = 0
  const fake = performance.now.bind(performance)
  vi.spyOn(performance, 'now').mockImplementation(() => fake() + cost.ms)
})
afterEach(async () => {
  vi.restoreAllMocks()
  vi.useRealTimers()
  for (const fn of cleanups.splice(0).reverse()) await fn()
})

describe('server stats off', () => {
  it('leaves the clock response and the world info as they were', async () => {
    for (const stats of [undefined, false]) {
      const { kit, connect } = setup(stats)
      const ann = connect('ann')
      await ann.mpJoin({ world: 'w' })
      await vi.advanceTimersByTimeAsync(2000)
      const reading = await ann.mpClock({ world: 'w' })
      expect(Object.keys(reading).sort()).toEqual(['epoch', 'ms', 'tick'])
      expect(await kit.worlds.get('w')).not.toHaveProperty('stats')
      expect((await kit.worlds.list())[0]).not.toHaveProperty('stats')
    }
  })
})

describe('server stats on', () => {
  it('reports tick duration over the last second, the achieved tick rate and the frames sent', async () => {
    const { connect } = setup(true)
    const ann = connect('ann')
    await ann.mpJoin({ world: 'w' })
    await vi.advanceTimersByTimeAsync(2000)
    const { stats } = await ann.mpClock({ world: 'w' })
    expect(stats).toMatchObject({
      tickMsLast: 2,
      tickMsMax: 7,
      ticksPerSecond: 30,
      ticksDropped: 0,
      framesSent: 20,
      seated: 1,
      away: 0,
    })
    expect(stats!.tickMsMean).toBeCloseTo((29 * 2 + 7) / 30, 5)
  })

  it('reports the size of the last frame as the bytes that reached the client', async () => {
    const { connect } = setup(true)
    const ann = connect('ann')
    await ann.mpJoin({ world: 'w' })
    await vi.advanceTimersByTimeAsync(1000)
    const { stats } = await ann.mpClock({ world: 'w' })
    expect(ann.wire.length).toBeGreaterThan(0)
    expect(stats!.frameBytes).toBe(ann.wire.at(-1))
  })

  it('counts catch-up ticks dropped when the loop falls behind', async () => {
    const { connect } = setup(true)
    const ann = connect('ann')
    await ann.mpJoin({ world: 'w' })
    await vi.advanceTimersByTimeAsync(100)
    const before = (await ann.mpClock({ world: 'w' })).stats!.ticksDropped
    vi.setSystemTime(Date.now() + 1000)
    await vi.advanceTimersByTimeAsync(40)
    const after = (await ann.mpClock({ world: 'w' })).stats!.ticksDropped
    expect(before).toBe(0)
    expect(after).toBeGreaterThanOrEqual(25)
  })

  it('counts away seats and reports the last save duration; the kit reads the same numbers', async () => {
    const { kit, connect, drop } = setup(true)
    const ann = connect('ann')
    const bob = connect('bob')
    await ann.mpJoin({ world: 'w' })
    await bob.mpJoin({ world: 'w' })
    drop('bob')
    await vi.advanceTimersByTimeAsync(5000)
    const { stats } = await ann.mpClock({ world: 'w' })
    expect(stats).toMatchObject({ seated: 1, away: 1 })
    expect(stats!.saveMs).toBeGreaterThanOrEqual(0)
    const info = await kit.worlds.get('w')
    expect(info?.stats).toMatchObject({ seated: 1, away: 1, ticksPerSecond: 30 })
    expect((await kit.worlds.list())[0]?.stats).toMatchObject({ seated: 1, away: 1 })
  })
})
