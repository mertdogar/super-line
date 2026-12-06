import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as z from 'zod'
import { defineContract, type ServerTransport } from '@super-line/core'
import { createSuperLineServer } from '@super-line/server'
import { createSuperLineClient } from '@super-line/client'
import { memoryCollections } from '@super-line/collections-memory'
import { hibernatingLoopback } from '../../server/test/hibernating-loopback.js'
import { defineWorld, multiplayerContract, type StateFrame, type WorldRow } from '../src/index.js'
import { multiplayer } from '../src/server.js'
import { multiplayerClient, type MultiplayerClientOptions } from '../src/client.js'
import { lossyFastPath } from './lossy-fast-path.js'

const cleanups: Array<() => unknown> = []
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })
})
afterEach(async () => {
  vi.useRealTimers()
  for (const fn of cleanups.splice(0).reverse()) await fn()
})

const settle = () => vi.advanceTimersByTimeAsync(0)

function setup(tickRate?: number, frames?: 'patch') {
  const calls = { join: [] as string[], leave: [] as string[] }
  const world = defineWorld({
    state: z.object({ players: z.array(z.string()), n: z.number() }),
    command: z.object({ add: z.number() }),
    maxPlayers: 4,
    ...(tickRate !== undefined ? { tickRate, sendRate: 10 } : {}),
    initialState: () => ({ players: [] as string[], n: 0 }),
    onJoin(state, { player }) {
      calls.join.push(player)
      state.players.push(player)
    },
    onLeave(state, { player }) {
      calls.leave.push(player)
      state.players = state.players.filter((p) => p !== player)
    },
    onCommand(state, command) {
      state.n += command.add
    },
  })
  const fragment = multiplayerContract(world)
  const contract = defineContract({ roles: { user: {} }, plugins: [fragment] })
  const loop = hibernatingLoopback()
  const store = memoryCollections()

  // Like the Durable Object transport, `ready` resolves only once every surviving socket is adopted.
  const boot = () => {
    let release!: () => void
    const adopted = new Promise<void>((r) => (release = r))
    const transport: ServerTransport = {
      ...loop.server,
      start: (h) => {
        void loop.server.start(h)
        return adopted
      },
    }
    const srv = createSuperLineServer(contract, {
      transports: [transport],
      collections: store,
      authenticate: (h) => ({ role: 'user' as const, ctx: { user: h.query.user ?? 'anon' } }),
      identify: (conn) => (conn.ctx as { user: string }).user,
      plugins: [multiplayer({ world, onlyWorld: null, authorize: () => true, seatGraceMs: 10_000, ...(frames ? { frames } : {}) }).plugin],
    })
    cleanups.push(() => srv.close())
    return { srv, release }
  }

  let current = boot()
  current.release()

  const hibernate = async () => {
    loop.evict()
    await current.srv.close()
    current = boot()
    await loop.wake()
    current.release()
    await current.srv.ready
    await settle()
    return current.srv
  }

  const connect = (user: string) => {
    const client = createSuperLineClient(contract, { transport: loop.client(), role: 'user', params: { user } })
    cleanups.push(() => client.close())
    const got = { frames: [] as StateFrame<{ players: string[]; n: number }>[], closed: [] as string[], seats: [] as string[] }
    client.on('mp.state', (f) => got.frames.push(f as (typeof got.frames)[number]))
    client.on('mp.closed', (e) => got.closed.push(e.reason))
    client.on('mp.seat', (e) => got.seats.push(`${e.player} ${e.change}`))
    return Object.assign(client, {
      got,
      mp: (o?: MultiplayerClientOptions) => multiplayerClient(client, fragment, o),
    })
  }

  const row = () => current.srv.collection('mpWorlds').read('w') as Promise<WorldRow | undefined>
  return { calls, connect, hibernate, row, server: () => current.srv }
}

describe('wake rebuild', () => {
  it('seats every surviving connection again from the row, without onJoin, and restarts the clock from the saved tick', async () => {
    const { calls, connect, hibernate, row, server } = setup(30)
    const ann = connect('ann')
    const bob = connect('bob')
    const cara = connect('cara')
    for (const c of [ann, bob, cara]) await c.mpJoin({ world: 'w' })
    await ann.mpCommand({ world: 'w', seq: 1, command: { add: 2 } })
    for (const conn of server().local.connections) if (conn.principal === 'cara') conn.raw.close()
    await vi.advanceTimersByTimeAsync(5_100)
    const saved = (await row())!
    const before = ann.got.frames.at(-1)!
    await vi.advanceTimersByTimeAsync(1_000)
    ann.got.frames.length = bob.got.frames.length = 0

    await hibernate()

    const first = ann.got.frames[0]!
    expect(ann.got.frames).toHaveLength(1)
    expect(bob.got.frames).toHaveLength(1)
    expect(first.tick).toBe(saved.tick)
    expect(first.epoch).toBeDefined()
    expect(first.epoch).not.toBe(before.epoch)
    expect(first.state).toEqual({ players: ['ann', 'bob', 'cara'], n: 2 })
    expect(calls.join).toEqual(['ann', 'bob', 'cara'])
    expect(ann.got.closed).toEqual([])

    expect(await bob.mpCommand({ world: 'w', seq: 2, command: { add: 3 } })).toMatchObject({ applied: true })
    expect((await ann.mpClock({ world: 'w' })).epoch).toBe(first.epoch)

    await vi.advanceTimersByTimeAsync(10_000)
    expect(calls.leave).toEqual(['cara'])
    expect(ann.got.frames.at(-1)!.state).toEqual({ players: ['ann', 'bob'], n: 5 })
  })

  it('a member of the world room with no saved seat gets mp.closed lost and leaves the room', async () => {
    const { connect, hibernate, server } = setup(30)
    const ann = connect('ann')
    await ann.mpJoin({ world: 'w' })
    await server().collection('mpWorlds').delete('w')

    await hibernate()

    expect(ann.got.closed).toEqual(['lost'])
    expect(server().local.rooms).not.toContain('mp:w')
    await expect(ann.mpClock({ world: 'w' })).rejects.toMatchObject({ code: 'NOT_SEATED' })
  })

  it('a world with no tick sends one frame after the wake', async () => {
    const { calls, connect, hibernate } = setup()
    const ann = connect('ann')
    const bob = connect('bob')
    await ann.mpJoin({ world: 'w' })
    await bob.mpJoin({ world: 'w' })
    await ann.mpCommand({ world: 'w', seq: 1, command: { add: 4 } })
    await settle()
    ann.got.frames.length = 0

    await hibernate()

    expect(ann.got.frames).toHaveLength(1)
    expect(ann.got.frames[0]).toMatchObject({ tick: 0, state: { n: 4 } })
    expect(ann.got.frames[0]!.epoch).toBeUndefined()
    expect(calls.join).toEqual(['ann', 'bob'])
    expect(await bob.mpCommand({ world: 'w', seq: 2, command: { add: 1 } })).toMatchObject({ applied: true })
  })

  it('in patch mode leaves every client in step: one whole frame after the wake, then patches', async () => {
    const { connect, hibernate, row } = setup(30, 'patch')
    const ann = await connect('ann').mp().join('w')
    const bob = await connect('bob').mp().join('w')
    void ann.send({ add: 2 })
    await vi.advanceTimersByTimeAsync(5_100)
    const wire = { ann: [] as unknown[] }
    ann.on('frame', (f) => wire.ann.push(f.n))

    await hibernate()

    expect(wire.ann[0]).toBe(1)
    const sent = bob.send({ add: 3 })
    await vi.advanceTimersByTimeAsync(500)
    expect(await sent).toMatchObject({ applied: true })
    await vi.advanceTimersByTimeAsync(5_100)
    const saved = (await row())!.state
    expect(saved).toEqual({ players: ['ann', 'bob'], n: 5 })
    expect(ann.state).toEqual(saved)
    expect(bob.state).toEqual(saved)
    expect(wire.ann).toEqual(wire.ann.map((_, i) => i + 1))
  })

  it('in patch mode keeps a client with a fast path in step though frame numbers restart', async () => {
    const { connect, hibernate, row } = setup(30, 'patch')
    const ann = await connect('ann').mp({ fastPath: lossyFastPath(3).client() }).join('w')
    void ann.send({ add: 2 })
    await vi.advanceTimersByTimeAsync(5_100)
    await hibernate()
    void ann.send({ add: 3 })
    await vi.advanceTimersByTimeAsync(30_000)
    expect(ann.state).toEqual((await row())!.state)
    expect(ann.state.n).toBe(5)
  })
})
