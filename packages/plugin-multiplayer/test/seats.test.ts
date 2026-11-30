import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as z from 'zod'
import { defineContract } from '@super-line/core'
import { createSuperLineServer } from '@super-line/server'
import { createSuperLineClient } from '@super-line/client'
import { createLoopbackTransport } from '@super-line/transport-loopback'
import { memoryCollections } from '@super-line/collections-memory'
import { defineWorld, multiplayerContract, type StateFrame } from '../src/index.js'
import { multiplayer } from '../src/server.js'

interface Setup {
  seatGraceMs?: number
  identify?: boolean
  tickRate?: number
  maxPlayers?: number
}

function setup(o: Setup = {}) {
  const calls = { join: [] as string[], leave: [] as string[], ticks: 0 }
  const world = defineWorld({
    state: z.object({ players: z.array(z.string()), n: z.number() }),
    command: z.object({ add: z.number() }),
    message: z.object({ text: z.string() }),
    maxPlayers: o.maxPlayers ?? 4,
    ...(o.tickRate !== undefined ? { tickRate: o.tickRate } : {}),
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
    onTick() {
      calls.ticks++
    },
  })
  const contract = defineContract({ roles: { user: {} }, plugins: [multiplayerContract(world)] })
  const loopback = createLoopbackTransport()
  const srv = createSuperLineServer(contract, {
    transports: [loopback.server],
    collections: memoryCollections(),
    authenticate: (h) => ({ role: 'user' as const, ctx: { user: h.query.user ?? 'anon' } }),
    ...(o.identify === false ? {} : { identify: (conn) => (conn.ctx as { user: string }).user }),
    plugins: [
      multiplayer({
        world,
        onlyWorld: null,
        authorize: () => true,
        ...(o.seatGraceMs !== undefined ? { seatGraceMs: o.seatGraceMs } : {}),
      }).plugin,
    ],
  })
  cleanups.push(() => srv.close())
  const connect = (user: string) => {
    const closes: number[] = []
    const client = createSuperLineClient(contract, {
      transport: loopback.client(),
      role: 'user',
      params: { user },
      onDisconnect: (code) => closes.push(code),
    })
    cleanups.push(() => client.close())
    const got = {
      frames: [] as StateFrame<{ players: string[]; n: number }>[],
      seats: [] as string[],
      closed: [] as string[],
      closes,
    }
    client.on('mp.state', (f) => got.frames.push(f as (typeof got.frames)[number]))
    client.on('mp.seat', (e) => got.seats.push(`${e.player} ${e.change}`))
    client.on('mp.closed', (e) => got.closed.push(`${e.world} ${e.reason}`))
    return Object.assign(client, { got })
  }
  return { calls, connect }
}

const cleanups: Array<() => unknown> = []
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })
})
afterEach(async () => {
  vi.useRealTimers()
  for (const fn of cleanups.splice(0).reverse()) await fn()
})

const settle = () => vi.advanceTimersByTimeAsync(0)

describe('a dropped connection', () => {
  it('puts the seat away: others hear dropped, onLeave has not run, the player stays in the state', async () => {
    const { calls, connect } = setup()
    const ann = connect('ann')
    const bob = connect('bob')
    await ann.mpJoin({ world: 'w' })
    await bob.mpJoin({ world: 'w' })
    bob.close()
    await settle()
    expect(ann.got.seats).toContain('bob dropped')
    expect(calls.leave).toEqual([])
    expect(ann.got.frames.at(-1)!.state.players).toEqual(['ann', 'bob'])
  })

  it('runs onLeave once and announces left when the default 30 s grace expires', async () => {
    const { calls, connect } = setup()
    const ann = connect('ann')
    const bob = connect('bob')
    await ann.mpJoin({ world: 'w' })
    await bob.mpJoin({ world: 'w' })
    bob.close()
    await vi.advanceTimersByTimeAsync(29_000)
    expect(calls.leave).toEqual([])
    await vi.advanceTimersByTimeAsync(1_000)
    expect(calls.leave).toEqual(['bob'])
    expect(ann.got.seats.filter((s) => s.startsWith('bob'))).toEqual(['bob joined', 'bob dropped', 'bob left'])
    await vi.advanceTimersByTimeAsync(60_000)
    expect(calls.leave).toEqual(['bob'])
    expect(ann.got.frames.at(-1)!.state.players).toEqual(['ann'])
  })

  it('with seatGraceMs 0 runs onLeave on the drop itself', async () => {
    const { calls, connect } = setup({ seatGraceMs: 0 })
    const ann = connect('ann')
    const bob = connect('bob')
    await ann.mpJoin({ world: 'w' })
    await bob.mpJoin({ world: 'w' })
    bob.close()
    await settle()
    expect(calls.leave).toEqual(['bob'])
    expect(ann.got.seats.filter((s) => s.startsWith('bob'))).toEqual(['bob joined', 'bob left'])
  })
})

describe('a reconnect within the grace period', () => {
  it('resumes the same player with the current frame and no second onJoin', async () => {
    const { calls, connect } = setup({ seatGraceMs: 5_000 })
    const ann = connect('ann')
    const bob = connect('bob')
    await ann.mpJoin({ world: 'w' })
    await bob.mpJoin({ world: 'w' })
    await ann.mpCommand({ world: 'w', seq: 1, command: { add: 7 } })
    bob.close()
    await vi.advanceTimersByTimeAsync(4_000)
    const bob2 = connect('bob')
    const res = await bob2.mpJoin({ world: 'w' })
    expect(res.seat).toBe('bob')
    expect(res.frame.state).toEqual({ players: ['ann', 'bob'], n: 7 })
    expect(ann.got.seats.at(-1)).toBe('bob resumed')
    expect(calls.join).toEqual(['ann', 'bob'])
    await vi.advanceTimersByTimeAsync(10_000)
    expect(calls.leave).toEqual([])
    await expect(bob2.mpCommand({ world: 'w', seq: 1, command: { add: 1 } })).resolves.toMatchObject({ applied: true })
    expect(ann.got.frames.at(-1)!.state.n).toBe(8)
  })

  it('without identify is a new seat, and the old one expires after the grace period', async () => {
    const { calls, connect } = setup({ identify: false, seatGraceMs: 5_000 })
    const ann = connect('ann')
    const bob = connect('bob')
    await ann.mpJoin({ world: 'w' })
    const first = await bob.mpJoin({ world: 'w' })
    bob.close()
    await settle()
    const second = await connect('bob').mpJoin({ world: 'w' })
    expect(second.seat).not.toBe(first.seat)
    expect(calls.join).toHaveLength(3)
    expect(second.frame.state.players).toEqual([...calls.join])
    await vi.advanceTimersByTimeAsync(5_000)
    expect(calls.leave).toEqual([first.seat])
    expect(ann.got.seats).toContain(`${first.seat} left`)
  })
})

describe('a second connection for the same principal', () => {
  it('takes the seat; the first hears replaced, gets no more frames, is NOT_SEATED and stays open', async () => {
    const { calls, connect } = setup()
    const ann = connect('ann')
    const tab1 = connect('bob')
    await ann.mpJoin({ world: 'w' })
    await tab1.mpJoin({ world: 'w' })
    const tab2 = connect('bob')
    const res = await tab2.mpJoin({ world: 'w' })
    await settle()
    expect(res.seat).toBe('bob')
    expect(tab1.got.closed).toEqual(['w replaced'])
    expect(ann.got.seats.at(-1)).toBe('bob resumed')
    expect(calls.join).toEqual(['ann', 'bob'])
    expect(calls.leave).toEqual([])

    const framesBefore = tab1.got.frames.length
    await ann.mpCommand({ world: 'w', seq: 1, command: { add: 1 } })
    await settle()
    expect(tab1.got.frames).toHaveLength(framesBefore)
    expect(tab2.got.frames.at(-1)!.state.n).toBe(1)
    await expect(tab1.mpCommand({ world: 'w', seq: 1, command: { add: 1 } })).rejects.toMatchObject({
      code: 'NOT_SEATED',
    })

    expect(tab1.connected).toBe(true)
    expect(tab1.got.closes).toEqual([])
    await expect(tab1.mpJoin({ world: 'other' })).resolves.toMatchObject({ seat: 'bob' })
    await expect(tab2.mpCommand({ world: 'w', seq: 1, command: { add: 1 } })).resolves.toMatchObject({ applied: true })
  })

  it('closing the replaced connection does not put the seat away', async () => {
    const { calls, connect } = setup({ seatGraceMs: 1_000 })
    const ann = connect('ann')
    const tab1 = connect('bob')
    await ann.mpJoin({ world: 'w' })
    await tab1.mpJoin({ world: 'w' })
    const tab2 = connect('bob')
    await tab2.mpJoin({ world: 'w' })
    tab1.close()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(ann.got.seats).not.toContain('bob dropped')
    expect(calls.leave).toEqual([])
    await expect(tab2.mpClock({ world: 'w' })).resolves.toEqual({ tick: 0 })
  })
})

describe('capacity and the clock', () => {
  it('counts away seats toward maxPlayers', async () => {
    const { connect } = setup({ maxPlayers: 2 })
    await connect('ann').mpJoin({ world: 'w' })
    const bob = connect('bob')
    await bob.mpJoin({ world: 'w' })
    bob.close()
    await settle()
    await expect(connect('cat').mpJoin({ world: 'w' })).rejects.toMatchObject({ code: 'WORLD_FULL' })
    await expect(connect('bob').mpJoin({ world: 'w' })).resolves.toMatchObject({ seat: 'bob' })
  })

  it('keeps an away-only ticking world ticking until the grace expires, then stops it', async () => {
    const { calls, connect } = setup({ tickRate: 10, seatGraceMs: 2_000 })
    const ann = connect('ann')
    await vi.runOnlyPendingTimersAsync()
    const idle = vi.getTimerCount()
    await ann.mpJoin({ world: 'w' })
    ann.close()
    await vi.advanceTimersByTimeAsync(1_000)
    const during = calls.ticks
    expect(during).toBeGreaterThanOrEqual(9)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(calls.leave).toEqual(['ann'])
    const atStop = calls.ticks
    await vi.advanceTimersByTimeAsync(5_000)
    expect(calls.ticks).toBe(atStop)
    await vi.runOnlyPendingTimersAsync()
    expect(vi.getTimerCount()).toBe(idle)
  })
})
