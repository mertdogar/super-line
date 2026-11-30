import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as z from 'zod'
import { configureSync, resetSync, type LogRecord } from '@logtape/logtape'
import { defineContract, type RelayCollectionStore } from '@super-line/core'
import { createSuperLineServer } from '@super-line/server'
import { createSuperLineClient } from '@super-line/client'
import { createLoopbackTransport } from '@super-line/transport-loopback'
import { memoryCollections } from '@super-line/collections-memory'
import { sqliteCollections } from '@super-line/collections-sqlite'
import { defineWorld, multiplayerContract, reject, type StateFrame, type WorldRow } from '../src/index.js'
import { multiplayer } from '../src/server.js'

interface Options {
  tickRate?: number
  seatGraceMs?: number
  saveEveryMs?: number
  rowLimit?: number
}

const makeWorld = (calls: { join: string[]; leave: string[] }, tickRate?: number) =>
  defineWorld({
    state: z.object({ players: z.array(z.string()), n: z.number(), pad: z.string() }),
    command: z.object({ add: z.number().optional(), pad: z.number().optional() }),
    profile: z.object({ name: z.string() }),
    maxPlayers: 4,
    ...(tickRate !== undefined ? { tickRate, sendRate: 10 } : {}),
    initialState: () => ({ players: [] as string[], n: 0, pad: '' }),
    onJoin(state, { player }) {
      calls.join.push(player)
      state.players.push(player)
    },
    onLeave(state, { player }) {
      calls.leave.push(player)
      state.players = state.players.filter((p) => p !== player)
    },
    onCommand(state, command) {
      if (command.add === 0) reject('ZERO')
      state.n += command.add ?? 0
      if (command.pad) state.pad = 'x'.repeat(command.pad)
    },
  })

const contractOf = (world: ReturnType<typeof makeWorld>) =>
  defineContract({ roles: { user: {} }, plugins: [multiplayerContract(world)] })

const backends = {
  memory: () => memoryCollections(),
  sqlite: () =>
    sqliteCollections({ file: ':memory:', collections: contractOf(makeWorld({ join: [], leave: [] })).collections }),
}

const cleanups: Array<() => unknown> = []
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })
})
afterEach(async () => {
  vi.useRealTimers()
  for (const fn of cleanups.splice(0).reverse()) await fn()
  resetSync()
})

const settle = () => vi.advanceTimersByTimeAsync(0)

describe.each(Object.entries(backends))('on %s collections', (_name, backend) => {
  function counted(store: RelayCollectionStore, rowLimit = Infinity) {
    const writes: string[] = []
    const wrapped: RelayCollectionStore = {
      ...store,
      apply(ops, origin) {
        for (const op of ops) {
          if (op.n !== 'mpWorlds') continue
          if (op.op !== 'delete' && JSON.stringify(op.row).length > rowLimit) throw new Error('row over the limit')
          writes.push(op.op)
        }
        return store.apply(ops, origin)
      },
    }
    return { store: wrapped, writes }
  }

  function boot(store: RelayCollectionStore, o: Options = {}) {
    const calls = { join: [] as string[], leave: [] as string[], authorize: [] as string[] }
    const world = makeWorld(calls, o.tickRate)
    const contract = contractOf(world)
    const loopback = createLoopbackTransport()
    const mp = multiplayer({
      world,
      onlyWorld: null,
      authorize: ({ player }) => {
        calls.authorize.push(player)
        return { profile: { name: player.toUpperCase() } }
      },
      ...(o.seatGraceMs !== undefined ? { seatGraceMs: o.seatGraceMs } : {}),
      ...(o.saveEveryMs !== undefined ? { saveEveryMs: o.saveEveryMs } : {}),
    })
    const srv = createSuperLineServer(contract, {
      transports: [loopback.server],
      collections: store,
      authenticate: (h) => ({ role: 'user' as const, ctx: { user: h.query.user ?? 'anon' } }),
      identify: (conn) => (conn.ctx as { user: string }).user,
      plugins: [mp.plugin],
    })
    let closed = false
    const close = async () => {
      if (closed) return
      closed = true
      await srv.close()
    }
    cleanups.push(close)
    const connect = (user: string) => {
      const client = createSuperLineClient(contract, { transport: loopback.client(), role: 'user', params: { user } })
      cleanups.push(() => client.close())
      const got = { frames: [] as StateFrame<{ players: string[]; n: number }>[], closed: [] as string[] }
      client.on('mp.state', (f) => got.frames.push(f as (typeof got.frames)[number]))
      client.on('mp.closed', (e) => got.closed.push(`${e.world} ${e.reason}`))
      return Object.assign(client, { got })
    }
    const row = () => srv.collection('mpWorlds').read('w') as Promise<WorldRow | undefined>
    return { calls, connect, srv, mp, row, close }
  }

  it('writes the row at once on join, with the seat and its profile, and on leave and grace expiry', async () => {
    const { store, writes } = counted(backend())
    const { connect, row } = boot(store, { seatGraceMs: 1_000 })
    const ann = connect('ann')
    const bob = connect('bob')
    await ann.mpJoin({ world: 'w' })
    expect(writes).toEqual(['insert'])
    expect(await row()).toMatchObject({
      id: 'w',
      tick: 0,
      state: { players: ['ann'] },
      seats: [{ player: 'ann', profile: { name: 'ANN' } }],
    })
    await bob.mpJoin({ world: 'w' })
    expect(writes).toEqual(['insert', 'update'])
    await ann.mpLeave({ world: 'w' })
    expect(writes).toHaveLength(3)
    expect((await row())!.seats).toEqual([{ player: 'bob', profile: { name: 'BOB' } }])
    bob.close()
    await settle()
    expect(writes).toHaveLength(3)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(writes).toHaveLength(4)
    expect(await row()).toMatchObject({ seats: [], state: { players: [] } })
  })

  it('writes at most once per save interval while ticking, through a catch-up burst too', async () => {
    const { store, writes } = counted(backend())
    const { connect, row } = boot(store, { tickRate: 30 })
    const ann = connect('ann')
    await ann.mpJoin({ world: 'w' })
    await vi.advanceTimersByTimeAsync(10_000)
    vi.setSystemTime(Date.now() + 4_900)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(writes.filter((w) => w === 'update').length).toBeLessThanOrEqual(4)
    expect(writes.filter((w) => w === 'update').length).toBeGreaterThanOrEqual(3)
    expect((await row())!.tick).toBeGreaterThan(0)
  })

  it('flushes the final tick when the last seat leaves', async () => {
    const { store } = counted(backend())
    const { connect, row } = boot(store, { tickRate: 30 })
    const ann = connect('ann')
    await ann.mpJoin({ world: 'w' })
    await vi.advanceTimersByTimeAsync(2_000)
    const last = ann.got.frames.at(-1)!.tick
    await ann.mpLeave({ world: 'w' })
    expect(await row()).toMatchObject({ tick: last, seats: [] })
    expect(ann.got.frames.at(-1)!.tick).toBe(last)
  })

  it('resumes a world from its row on a rebuilt server: state, tick and seats intact', async () => {
    const store = backend()
    const first = boot(store, { tickRate: 30, seatGraceMs: 10_000 })
    await first.connect('ann').mpJoin({ world: 'w' })
    const bob = first.connect('bob')
    await bob.mpJoin({ world: 'w' })
    await bob.mpCommand({ world: 'w', seq: 1, command: { add: 5 } })
    await vi.advanceTimersByTimeAsync(5_100)
    const saved = (await first.row())!
    await first.close()
    expect(saved.tick).toBeGreaterThan(0)

    const second = boot(store, { tickRate: 30, seatGraceMs: 10_000 })
    const ann = second.connect('ann')
    const res = await ann.mpJoin({ world: 'w' })
    expect(second.calls.join).toEqual([])
    expect(second.calls.authorize).toEqual([])
    expect(res.frame.state).toEqual({ players: ['ann', 'bob'], n: 5, pad: '' })
    expect(res.frame.tick).toBe(saved.tick)
    expect(await second.mp.worlds.get('w')).toMatchObject({
      live: true,
      seats: [
        { player: 'ann', profile: { name: 'ANN' } },
        { player: 'bob', profile: { name: 'BOB' } },
      ],
    })
    await vi.advanceTimersByTimeAsync(10_000)
    expect(second.calls.leave).toEqual(['bob'])
    expect(first.calls.leave).toEqual([])
    expect((await second.row())!.seats.map((s) => s.player)).toEqual(['ann'])
  })

  it('delete removes the row, tells every seated client, and stops the world', async () => {
    const store = backend()
    const { connect, row, mp } = boot(store, { tickRate: 30 })
    const ann = connect('ann')
    const bob = connect('bob')
    await ann.mpJoin({ world: 'w' })
    await bob.mpJoin({ world: 'w' })
    await vi.advanceTimersByTimeAsync(1_000)
    expect(await mp.worlds.delete('w')).toBe(true)
    await settle()
    expect(await row()).toBeUndefined()
    expect(await mp.worlds.get('w')).toBeUndefined()
    expect(ann.got.closed).toEqual(['w deleted'])
    expect(bob.got.closed).toEqual(['w deleted'])
    const frames = ann.got.frames.length
    await vi.advanceTimersByTimeAsync(10_000)
    expect(ann.got.frames).toHaveLength(frames)
    expect(await row()).toBeUndefined()
    await expect(ann.mpCommand({ world: 'w', seq: 1, command: { add: 1 } })).rejects.toMatchObject({
      code: 'NOT_SEATED',
    })
    expect(await mp.worlds.delete('w')).toBe(false)
  })

  it('lists worlds from their rows and gets a stored world that is not live', async () => {
    const store = backend()
    const { connect, mp } = boot(store)
    const ann = connect('ann')
    await ann.mpJoin({ world: 'a' })
    await ann.mpJoin({ world: 'b' })
    await ann.mpLeave({ world: 'b' })
    expect(await mp.worlds.get('b')).toMatchObject({ id: 'b', live: false, seats: [], state: { players: [] } })
    const list = await mp.worlds.list()
    expect(list.map((w) => [w.id, w.live]).sort()).toEqual([
      ['a', true],
      ['b', false],
    ])
  })

  it('lets a client neither read nor write the collection', async () => {
    const { connect } = boot(backend())
    const ann = connect('ann')
    await ann.mpJoin({ world: 'w' })
    const rows = ann.collection('mpWorlds').subscribe({})
    await expect(rows.ready).rejects.toMatchObject({ code: 'FORBIDDEN' })
    await expect(
      ann.collection('mpWorlds').insert({ id: 'x', state: {}, tick: 0, seats: [], updatedAt: 0 }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' })
  })

  it('refuses to load a row whose state no longer fits the schema with STATE_INVALID', async () => {
    const { connect, srv } = boot(backend())
    await srv.collection('mpWorlds').insert({ id: 'w', state: { players: 'nope' }, tick: 3, seats: [], updatedAt: 0 })
    await expect(connect('ann').mpJoin({ world: 'w' })).rejects.toMatchObject({ code: 'STATE_INVALID' })
  })

  it('writes after each applied command in a world with no tick, not after a rejected one', async () => {
    const { store, writes } = counted(backend())
    const { connect, row } = boot(store)
    const ann = connect('ann')
    await ann.mpJoin({ world: 'w' })
    await ann.mpCommand({ world: 'w', seq: 1, command: { add: 2 } })
    await ann.mpCommand({ world: 'w', seq: 2, command: { add: 0 } })
    await ann.mpCommand({ world: 'w', seq: 3, command: { add: 3 } })
    await settle()
    expect(writes).toEqual(['insert', 'update', 'update'])
    expect((await row())!.state).toMatchObject({ n: 5 })
  })

  it('logs a save over the row limit and keeps the world running from memory', async () => {
    const records: LogRecord[] = []
    configureSync({
      reset: true,
      sinks: { rec: (r) => records.push(r) },
      loggers: [
        { category: ['super-line', 'plugin-multiplayer'], lowestLevel: 'error', sinks: ['rec'] },
        { category: ['logtape', 'meta'], sinks: [] },
      ],
    })
    const { store } = counted(backend(), 2_000)
    const { connect, row } = boot(store)
    const ann = connect('ann')
    await ann.mpJoin({ world: 'w' })
    expect(await ann.mpCommand({ world: 'w', seq: 1, command: { pad: 5_000 } })).toMatchObject({ applied: true })
    await settle()
    expect(records).toHaveLength(1)
    expect(records[0]!.properties).toMatchObject({ world: 'w' })
    expect(await ann.mpCommand({ world: 'w', seq: 2, command: { add: 1 } })).toMatchObject({ applied: true })
    await settle()
    expect(records).toHaveLength(2)
    expect(ann.got.frames.at(-1)!.state.n).toBe(1)
    expect((await row())!.state).toMatchObject({ n: 0, pad: '' })
  })
})

it('refuses to start without a collections backend, naming the fix', () => {
  const world = makeWorld({ join: [], leave: [] })
  expect(() =>
    createSuperLineServer(contractOf(world), {
      transports: [createLoopbackTransport().server],
      authenticate: () => ({ role: 'user' as const, ctx: {} }),
      plugins: [multiplayer({ world, onlyWorld: null, authorize: () => ({ profile: { name: 'x' } }) }).plugin],
    }),
  ).toThrow(/pass `collections` to createSuperLineServer/)
})
