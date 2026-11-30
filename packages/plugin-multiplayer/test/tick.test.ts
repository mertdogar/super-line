import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as z from 'zod'
import { configureSync, resetSync, type LogRecord } from '@logtape/logtape'
import { defineContract } from '@super-line/core'
import { createSuperLineServer } from '@super-line/server'
import { createSuperLineClient } from '@super-line/client'
import { createLoopbackTransport } from '@super-line/transport-loopback'
import { memoryCollections } from '@super-line/collections-memory'
import { defineWorld, multiplayerContract, type StateFrame } from '../src/index.js'
import { multiplayer } from '../src/server.js'

interface Rates {
  tickRate?: number
  sendRate?: number
  throwOn?: number
}

function setup(rates: Rates = { tickRate: 30, sendRate: 10 }) {
  const ticks: Array<{ tick: number; dt: number }> = []
  const world = defineWorld({
    state: z.object({ n: z.number(), added: z.number(), players: z.array(z.string()) }),
    command: z.object({ add: z.number() }),
    maxPlayers: 4,
    ...(rates.tickRate !== undefined ? { tickRate: rates.tickRate } : {}),
    ...(rates.sendRate !== undefined ? { sendRate: rates.sendRate } : {}),
    initialState: () => ({ n: 0, added: 0, players: [] as string[] }),
    onJoin(state, { player }) {
      state.players.push(player)
    },
    onLeave(state, { player }) {
      state.players = state.players.filter((p) => p !== player)
    },
    onCommand(state, command) {
      state.added += command.add
    },
    onTick(state, { tick, dt }) {
      ticks.push({ tick, dt })
      state.n += 1
      if (tick === rates.throwOn) throw new Error('tick bug')
    },
  })
  const contract = defineContract({ roles: { user: {} }, plugins: [multiplayerContract(world)] })
  const loopback = createLoopbackTransport()
  const srv = createSuperLineServer(contract, {
    transports: [loopback.server],
    collections: memoryCollections(),
    authenticate: (h) => ({ role: 'user' as const, ctx: { user: h.query.user ?? 'anon' } }),
    identify: (conn) => (conn.ctx as { user: string }).user,
    plugins: [multiplayer({ world, onlyWorld: null, authorize: () => true }).plugin],
  })
  cleanups.push(() => srv.close())
  const connect = (user: string) => {
    const client = createSuperLineClient(contract, {
      transport: loopback.client(),
      role: 'user',
      params: { user },
    })
    cleanups.push(() => client.close())
    const frames: StateFrame<{ n: number; added: number; players: string[] }>[] = []
    client.on('mp.state', (f) => frames.push(f as (typeof frames)[number]))
    return Object.assign(client, { frames })
  }
  return { ticks, connect }
}

const cleanups: Array<() => unknown> = []
beforeEach(() => {
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
  })
})
afterEach(async () => {
  vi.useRealTimers()
  resetSync()
  for (const fn of cleanups.splice(0).reverse()) await fn()
})

const tickNumbers = (frames: StateFrame<unknown>[]) => frames.map((f) => f.tick)

describe('the tick loop', () => {
  it('runs onTick 30 times a second with dt = 1/30 at tickRate 30', async () => {
    const { ticks, connect } = setup()
    await connect('ann').mpJoin({ world: 'w' })
    await vi.advanceTimersByTimeAsync(1000)
    expect(ticks.map((t) => t.tick)).toEqual(Array.from({ length: 30 }, (_, i) => i + 1))
    expect(ticks.every((t) => t.dt === 1 / 30)).toBe(true)
  })

  it('holds no timer before the first join or after the last leave', async () => {
    const { ticks, connect } = setup()
    const ann = connect('ann')
    await expect(ann.mpClock({ world: 'w' })).rejects.toMatchObject({ code: 'NOT_SEATED' })
    await vi.runOnlyPendingTimersAsync()
    const idle = vi.getTimerCount()
    await ann.mpJoin({ world: 'w' })
    await vi.runOnlyPendingTimersAsync()
    expect(vi.getTimerCount()).toBe(idle + 1)
    await ann.mpLeave({ world: 'w' })
    await vi.runOnlyPendingTimersAsync()
    expect(vi.getTimerCount()).toBe(idle)
    const ran = ticks.length
    await vi.advanceTimersByTimeAsync(1000)
    expect(ticks.length).toBe(ran)
  })

  it('starts no timer and never ticks in a world with no tickRate, sending after each applied command', async () => {
    const { ticks, connect } = setup({})
    const ann = connect('ann')
    const bob = connect('bob')
    await expect(ann.mpClock({ world: 'w' })).rejects.toMatchObject({ code: 'NOT_SEATED' })
    await vi.runOnlyPendingTimersAsync()
    const idle = vi.getTimerCount()
    const joined = await ann.mpJoin({ world: 'w' })
    expect(joined).toMatchObject({ tickRate: 0, sendRate: 0 })
    expect(joined.frame).not.toHaveProperty('ms')
    expect(joined.frame).not.toHaveProperty('epoch')
    await bob.mpJoin({ world: 'w' })
    await ann.mpCommand({ world: 'w', seq: 1, command: { add: 2 } })
    await vi.advanceTimersByTimeAsync(0)
    expect(ann.frames.map((f) => f.state.added)).toEqual([0, 2])
    expect(await ann.mpClock({ world: 'w' })).toEqual({ tick: 0 })
    await vi.advanceTimersByTimeAsync(1000)
    await vi.runOnlyPendingTimersAsync()
    expect(vi.getTimerCount()).toBe(idle)
    expect(ticks).toEqual([])
  })
})

describe('the send rate', () => {
  it('sends on ticks 3, 6, 9… at 30/10', async () => {
    const { connect } = setup({ tickRate: 30, sendRate: 10 })
    const ann = connect('ann')
    await ann.mpJoin({ world: 'w' })
    await vi.advanceTimersByTimeAsync(1000)
    expect(tickNumbers(ann.frames)).toEqual([3, 6, 9, 12, 15, 18, 21, 24, 27, 30])
    expect(ann.frames.map((f) => f.state.n)).toEqual([3, 6, 9, 12, 15, 18, 21, 24, 27, 30])
  })

  it('alternates gaps and sends 7 a second at 30/7', async () => {
    const { connect } = setup({ tickRate: 30, sendRate: 7 })
    const ann = connect('ann')
    await ann.mpJoin({ world: 'w' })
    await vi.advanceTimersByTimeAsync(1000)
    expect(tickNumbers(ann.frames)).toEqual([5, 9, 13, 18, 22, 26, 30])
  })

  it('sends a command and a join on the send rate, not when they land', async () => {
    const { connect } = setup({ tickRate: 30, sendRate: 10 })
    const ann = connect('ann')
    const bob = connect('bob')
    await ann.mpJoin({ world: 'w' })
    await vi.advanceTimersByTimeAsync(40)
    await bob.mpJoin({ world: 'w' })
    expect(await ann.mpCommand({ world: 'w', seq: 1, command: { add: 5 } })).toEqual({
      applied: true,
      tick: 1,
    })
    await vi.advanceTimersByTimeAsync(0)
    expect(ann.frames).toEqual([])
    await vi.advanceTimersByTimeAsync(60)
    expect(ann.frames).toHaveLength(1)
    expect(ann.frames[0]).toMatchObject({
      tick: 3,
      acks: { ann: 1, bob: 0 },
      state: { added: 5, players: ['ann', 'bob'] },
    })
    expect(bob.frames).toHaveLength(1)
  })
})

describe('catch-up', () => {
  it('runs at most 5 overdue ticks after a stall, takes a new epoch and moves to a new schedule', async () => {
    const { ticks, connect } = setup()
    const ann = connect('ann')
    await ann.mpJoin({ world: 'w' })
    await vi.advanceTimersByTimeAsync(1000)
    expect(ticks).toHaveLength(30)
    const { epoch } = await ann.mpClock({ world: 'w' })

    vi.setSystemTime(Date.now() + 340)
    await vi.advanceTimersByTimeAsync(34)
    expect(ticks).toHaveLength(35)
    const after = await ann.mpClock({ world: 'w' })
    expect(after).toMatchObject({ tick: 35, ms: 0 })
    expect(after.epoch).not.toBe(epoch)

    await vi.advanceTimersByTimeAsync(33)
    expect(ticks).toHaveLength(35)
    await vi.advanceTimersByTimeAsync(1)
    expect(ticks).toHaveLength(36)
  })
})

describe('the frame clock', () => {
  it('stamps ms = round(now − dueAt(tick)) on a late send', async () => {
    const { connect } = setup()
    const ann = connect('ann')
    await ann.mpJoin({ world: 'w' })
    await vi.advanceTimersByTimeAsync(90)
    vi.setSystemTime(Date.now() + 50)
    await vi.advanceTimersByTimeAsync(10)
    expect(ann.frames).toHaveLength(1)
    expect(ann.frames[0]).toMatchObject({ tick: 4, ms: 17 })
  })

  it('keeps one epoch within a run and never repeats one over 1 000 restarts', async () => {
    const { connect } = setup()
    const ann = connect('ann')
    const first = await ann.mpJoin({ world: 'w' })
    expect(first.frame.epoch).toMatch(/^[\w-]{22}$/)
    expect(first.frame).toMatchObject({ tick: 0, ms: 0 })
    expect(first).toMatchObject({ tickRate: 30, sendRate: 10 })
    await vi.advanceTimersByTimeAsync(300)
    expect(new Set(ann.frames.map((f) => f.epoch))).toEqual(new Set([first.frame.epoch]))
    await ann.mpLeave({ world: 'w' })

    const epochs = new Set([first.frame.epoch])
    for (let i = 0; i < 1000; i++) {
      epochs.add((await ann.mpJoin({ world: 'w' })).frame.epoch)
      await ann.mpLeave({ world: 'w' })
    }
    expect(epochs.size).toBe(1001)
  })

  it('sends one final frame without ms or epoch when the last seat leaves', async () => {
    const { ticks, connect } = setup()
    const ann = connect('ann')
    const bob = connect('bob')
    await ann.mpJoin({ world: 'w' })
    await bob.mpJoin({ world: 'w' })
    await vi.advanceTimersByTimeAsync(50)
    await bob.mpLeave({ world: 'w' })
    await vi.advanceTimersByTimeAsync(0)
    expect(ann.frames).toEqual([])
    await ann.mpLeave({ world: 'w' })
    await vi.advanceTimersByTimeAsync(0)
    expect(ann.frames).toHaveLength(1)
    expect(ann.frames[0]).toMatchObject({ tick: 1, state: { n: 1, players: [] } })
    expect(ann.frames[0]).not.toHaveProperty('ms')
    expect(ann.frames[0]).not.toHaveProperty('epoch')
    await vi.advanceTimersByTimeAsync(1000)
    expect(ticks).toHaveLength(1)
  })

  it('answers mpClock with { tick, ms, epoch } while ticking', async () => {
    const { connect } = setup()
    const ann = connect('ann')
    const { frame } = await ann.mpJoin({ world: 'w' })
    await vi.advanceTimersByTimeAsync(50)
    expect(await ann.mpClock({ world: 'w' })).toEqual({ tick: 1, ms: 17, epoch: frame.epoch })
    await expect(connect('bob').mpClock({ world: 'w' })).rejects.toMatchObject({
      code: 'NOT_SEATED',
    })
  })
})

describe('a throwing onTick', () => {
  it('is logged, keeps what it changed, and the next tick runs', async () => {
    const records: LogRecord[] = []
    configureSync({
      reset: true,
      sinks: { rec: (r) => records.push(r) },
      loggers: [
        { category: ['super-line', 'plugin-multiplayer'], lowestLevel: 'error', sinks: ['rec'] },
        { category: ['logtape', 'meta'], sinks: [] },
      ],
    })
    const { ticks, connect } = setup({ tickRate: 30, sendRate: 10, throwOn: 2 })
    const ann = connect('ann')
    await ann.mpJoin({ world: 'w' })
    await vi.advanceTimersByTimeAsync(200)
    expect(ticks.map((t) => t.tick)).toEqual([1, 2, 3, 4, 5, 6])
    expect(ann.frames.map((f) => f.state.n)).toEqual([3, 6])
    expect(records).toHaveLength(1)
    expect(records[0]!.properties).toMatchObject({ world: 'w', tick: 2 })
  })
})
