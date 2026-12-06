import { afterEach, describe, expect, it, vi } from 'vitest'
import * as z from 'zod'
import { defineContract, SuperLineError } from '@super-line/core'
import { createSuperLineServer } from '@super-line/server'
import { createSuperLineClient } from '@super-line/client'
import { createLoopbackTransport } from '@super-line/transport-loopback'
import { memoryCollections } from '@super-line/collections-memory'
import { defineWorld, multiplayerContract, reject } from '../src/index.js'
import { multiplayer } from '../src/server.js'
import { multiplayerClient } from '../src/client.js'
import { waitFor } from '../../core/test/wait.js'

const counter = defineWorld({
  state: z.object({ players: z.record(z.string(), z.number()), total: z.number() }),
  command: z.discriminatedUnion('type', [
    z.object({ type: z.literal('add'), n: z.number().int() }),
    z.object({ type: z.literal('locked') }),
    z.object({ type: z.literal('shout'), text: z.string() }),
  ]),
  message: z.object({ text: z.string() }),
  maxPlayers: 4,
  initialState: () => ({ players: {}, total: 0 }),
  onJoin(state, { player }) {
    state.players[player] = 0
  },
  onLeave(state, { player }) {
    delete state.players[player]
  },
  onCommand(state, command, { player, broadcast }) {
    if (command.type === 'locked') reject('LOCKED', 'not now')
    if (command.type === 'shout') return broadcast({ text: command.text })
    if (command.type === 'add') {
      state.total += command.n
      state.players[player] = (state.players[player] ?? 0) + command.n
    }
  },
})

const counterContract = multiplayerContract(counter)
const contract = defineContract({ roles: { user: {} }, plugins: [counterContract] })

type Ctx = { user: string }

const cleanups: Array<() => unknown> = []
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn()
})

function node() {
  const loopback = createLoopbackTransport()
  const conns = new Map<string, string>()
  const srv = createSuperLineServer(contract, {
    transports: [loopback.server],
    collections: memoryCollections(),
    authenticate: (h) => ({ role: 'user' as const, ctx: { user: h.query.user ?? 'anon' } }),
    identify: (conn) => (conn.ctx as Ctx).user,
    onConnection: (conn) => void conns.set((conn.ctx as Ctx).user, conn.id),
    plugins: [multiplayer({ world: counter, onlyWorld: null, authorize: () => true }).plugin],
  })
  cleanups.push(() => srv.close())
  const connect = (user: string) => {
    const client = createSuperLineClient(contract, {
      transport: loopback.client(),
      role: 'user',
      params: { user },
      reconnectBaseMs: 5,
      reconnectMaxMs: 20,
    })
    cleanups.push(() => client.close())
    const mp = multiplayerClient(client, counterContract)
    cleanups.push(() => mp.close())
    return mp
  }
  const drop = (user: string) => srv.toConn(conns.get(user)!).close()
  return { srv, connect, drop }
}

const arena = defineWorld({
  state: z.object({ x: z.number() }),
  command: z.object({ dx: z.number() }),
  tickRate: 30,
  sendRate: 10,
  maxPlayers: 8,
  initialState: () => ({ x: 0 }),
  onCommand(state, command) {
    state.x += command.dx
  },
})
const arenaContract = multiplayerContract(arena)
const arenaApp = defineContract({ roles: { user: {} }, plugins: [arenaContract] })

/** A hand-written server for the ticking game: it reads its clock from `clocks` and records what reached it. */
function scripted(tickRate = 30) {
  const loopback = createLoopbackTransport()
  const clocks = new Map<string, { tick: number; ms?: number; epoch?: string }>()
  const seen = { joins: 0, clocks: [] as string[], commands: [] as number[] }
  const conns: string[] = []
  const reading = (world: string) => clocks.get(world) ?? { tick: 0, ms: 0, epoch: 'e1' }
  const srv = createSuperLineServer(arenaApp, {
    transports: [loopback.server],
    authenticate: () => ({ role: 'user' as const, ctx: {} }),
    onConnection: (conn) => void conns.push(conn.id),
  }).implement({
    shared: {
      mpJoin: async ({ world }, _ctx, conn) => {
        seen.joins++
        if (out.joinDelayMs) await new Promise((r) => setTimeout(r, out.joinDelayMs))
        if (out.refuseJoins) throw new SuperLineError('FORBIDDEN', 'no')
        const r = reading(world)
        return {
          seat: conn.id,
          tickRate,
          sendRate: tickRate ? 10 : 0,
          maxPlayers: 8,
          frame: { world, ...r, acks: {}, state: { x: 0 } },
        }
      },
      mpLeave: () => ({}),
      mpFast: () => ({}),
      mpCommand: ({ command }) => {
        seen.commands.push(command.dx)
        return { applied: true as const, tick: 0 }
      },
      mpClock: ({ world }) => {
        seen.clocks.push(world)
        return reading(world)
      },
    },
  })
  cleanups.push(() => srv.close())
  const client = createSuperLineClient(arenaApp, {
    transport: loopback.client(),
    role: 'user',
    reconnectBaseMs: 5,
    reconnectMaxMs: 20,
  })
  cleanups.push(() => client.close())
  const mp = multiplayerClient(client, arenaContract)
  cleanups.push(() => mp.close())
  const out = { srv, client, mp, clocks, seen, conns, refuseJoins: false, joinDelayMs: 0 }
  return out
}

describe('multiplayerClient — join and state', () => {
  it('join resolves with the seat and the current state; state follows mp.state in order', async () => {
    const n = node()
    const ann = await n.connect('ann').join('w')
    expect(ann.id).toBe('w')
    expect(ann.seat).toBe('ann')
    expect(ann.state).toEqual({ players: { ann: 0 }, total: 0 })

    const totals: number[] = []
    ann.on('frame', (f) => totals.push(f.state.total))
    const bob = await n.connect('bob').join('w')
    expect(bob.state.players).toEqual({ ann: 0, bob: 0 })
    for (const k of [1, 2, 3]) await bob.send({ type: 'add', n: k })
    await waitFor(() => ann.state.total === 6, { label: 'ann sees total 6' })
    expect(totals).toEqual([0, 1, 3, 6])
    expect(ann.state.players).toEqual({ ann: 0, bob: 6 })
  })

  it('joining a world already joined returns the same handle', async () => {
    const mp = node().connect('ann')
    const [a, b] = await Promise.all([mp.join('w'), mp.join('w')])
    expect(a).toBe(b)
    expect(await mp.join('w')).toBe(a)
  })
})

describe('multiplayerClient — commands and events', () => {
  it('send resolves applied, or applied:false with the reason and a rejected event', async () => {
    const ann = await node().connect('ann').join('w')
    const rejected: unknown[] = []
    ann.on('rejected', (e) => rejected.push(e))
    expect(await ann.send({ type: 'add', n: 2 })).toEqual({ applied: true, tick: 0 })
    const refused = await ann.send({ type: 'locked' })
    expect(refused).toEqual({ applied: false, code: 'LOCKED', reason: 'not now' })
    expect(rejected).toEqual([{ seq: 2, code: 'LOCKED', reason: 'not now' }])
  })

  it('delivers seat changes and game messages to the world they belong to', async () => {
    const n = node()
    const ann = await n.connect('ann').join('w')
    const seats: string[] = []
    const heard: string[] = []
    ann.on('seat', (e) => seats.push(`${e.player} ${e.change}`))
    ann.on('message', (m) => heard.push(m.text))
    const bob = await n.connect('bob').join('w')
    await bob.send({ type: 'shout', text: 'hi' })
    await bob.leave()
    await waitFor(() => seats.length === 2, { label: 'joined and left' })
    expect(seats).toEqual(['bob joined', 'bob left'])
    expect(heard).toEqual(['hi'])
  })

  it('leave closes the handle with left; a later send rejects NOT_SEATED', async () => {
    const n = node()
    const ann = await n.connect('ann').join('w')
    const bob = await n.connect('bob').join('w')
    const closed: string[] = []
    bob.on('closed', (e) => closed.push(e.reason))
    await bob.leave()
    expect(bob.closed).toBe('left')
    expect(closed).toEqual(['left'])
    await expect(bob.send({ type: 'add', n: 1 })).rejects.toMatchObject({ code: 'NOT_SEATED' })
    await waitFor(() => !('bob' in ann.state.players), { label: 'bob gone from the state' })
  })
})

describe('multiplayerClient — a ticking world', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('sends at most one command per tick: a newer send supersedes the queued one before it leaves', async () => {
    const s = scripted()
    const w = await s.mp.join('w')
    const first = w.send({ dx: 1 })
    const second = w.send({ dx: 2 })
    expect(await first).toEqual({ applied: false, code: 'SUPERSEDED' })
    expect(await second).toEqual({ applied: true, tick: 0 })
    expect(s.seen.commands).toEqual([2])
  })

  it('pings on joining and every 5 s while seated, and stops on leave', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const s = scripted()
    const w = await s.mp.join('w')
    await vi.advanceTimersByTimeAsync(4_999)
    expect(s.seen.clocks).toEqual(['w'])
    await vi.advanceTimersByTimeAsync(1)
    expect(s.seen.clocks).toEqual(['w', 'w'])
    await vi.advanceTimersByTimeAsync(10_000)
    expect(s.seen.clocks).toHaveLength(4)
    await w.leave()
    await vi.advanceTimersByTimeAsync(20_000)
    expect(s.seen.clocks).toHaveLength(4)
  })

  it('leaves no timer running once the underlying client closes, though the wrapper stays open', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const s = scripted()
    await s.mp.join('w')
    await s.client.close()
    await vi.advanceTimersByTimeAsync(6_000)
    await vi.runOnlyPendingTimersAsync()
    const open = vi.getTimerCount()
    s.mp.close()
    await vi.runOnlyPendingTimersAsync()
    expect(open).toBe(vi.getTimerCount())
    expect(s.seen.clocks).toEqual(['w'])
  })

  it('resumes the clock pings after a reconnect that outlasted one', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const s = scripted()
    const w = await s.mp.join('w')
    await vi.advanceTimersByTimeAsync(4_998)
    s.srv.toConn(s.conns[0]!).close()
    await vi.advanceTimersByTimeAsync(100)
    expect(s.conns).toHaveLength(2)
    expect(s.seen.joins).toBe(2)
    expect(s.seen.clocks).toEqual(['w', 'w'])
    await vi.advanceTimersByTimeAsync(10_000)
    expect(s.seen.clocks).toHaveLength(4)
    expect(w.serverTick()).toBeDefined()
  })

  it('measures the round trip from clock pings, not from a join that took long on the server', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
    const s = scripted()
    s.joinDelayMs = 800
    const joining = s.mp.join('w')
    await vi.advanceTimersByTimeAsync(800)
    const w = await joining
    await vi.advanceTimersByTimeAsync(0)
    expect(w.stats().rttMs).toBe(0)
  })

  it('stops pinging when the server closes the world', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const s = scripted()
    const w = await s.mp.join('w')
    const reasons: string[] = []
    w.on('closed', (e) => reasons.push(e.reason))
    s.srv.toConn(s.conns[0]!).emit('mp.closed', { world: 'w', reason: 'deleted' })
    await vi.advanceTimersByTimeAsync(20_000)
    expect(reasons).toEqual(['deleted'])
    expect(s.seen.clocks).toEqual(['w'])
  })

  it('never pings a world with no tick', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const s = scripted(0)
    s.clocks.set('w', { tick: 0 })
    await s.mp.join('w')
    await vi.advanceTimersByTimeAsync(30_000)
    expect(s.seen.clocks).toEqual([])
  })

  it('keeps one clock per world', async () => {
    const s = scripted()
    s.clocks.set('a', { tick: 900, ms: 0, epoch: 'a1' })
    s.clocks.set('b', { tick: 12, ms: 0, epoch: 'b1' })
    const a = await s.mp.join('a')
    const b = await s.mp.join('b')
    expect(a.serverTick()).toBeGreaterThanOrEqual(900)
    expect(b.serverTick()).toBeGreaterThanOrEqual(12)
    expect(b.serverTick()).toBeLessThan(100)
  })

  it('takes a reading from a frame whose epoch differs, and stands still on a stopped one', async () => {
    const s = scripted()
    const w = await s.mp.join('w')
    s.srv
      .toConn(s.conns[0]!)
      .emit('mp.state', { world: 'w', tick: 400, ms: 0, epoch: 'e2', acks: {}, state: { x: 0 } })
    await waitFor(() => w.tick === 400, { label: 'frame with the new epoch' })
    expect(w.serverTick()).toBeGreaterThanOrEqual(400)
    s.srv
      .toConn(s.conns[0]!)
      .emit('mp.state', { world: 'w', tick: 410, acks: {}, state: { x: 0 } })
    await waitFor(() => w.tick === 410, { label: 'final frame of a stopped loop' })
    expect(w.serverTick()).toBe(410)
  })
})

describe('multiplayerClient — reconnect', () => {
  it('re-sends mpJoin after a dropped connection comes back, and keeps the handle', async () => {
    const n = node()
    const ann = await n.connect('ann').join('w')
    await ann.send({ type: 'add', n: 1 })
    const frames: number[] = []
    ann.on('frame', (f) => frames.push(f.tick))
    n.drop('ann')
    await waitFor(() => frames.length > 0, { label: 'a frame after the re-join' })
    expect(ann.closed).toBeUndefined()
    expect(ann.state.players).toHaveProperty('ann')
    expect(await ann.send({ type: 'add', n: 1 })).toMatchObject({ applied: true })
  })

  it('does not re-join after mp.closed replaced, including after a later reconnect', async () => {
    const s = scripted()
    const w = await s.mp.join('w')
    s.srv.toConn(s.conns[0]!).emit('mp.closed', { world: 'w', reason: 'replaced' })
    await waitFor(() => w.closed === 'replaced', { label: 'closed replaced' })
    s.srv.toConn(s.conns[0]!).close()
    await waitFor(() => s.conns.length === 2, { label: 'reconnected' })
    await new Promise((r) => setTimeout(r, 30))
    expect(s.seen.joins).toBe(1)
    await expect(w.send({ dx: 1 })).rejects.toMatchObject({ code: 'NOT_SEATED' })
  })

  it('a re-join refused by the server closes the handle with disconnected', async () => {
    const s = scripted()
    const w = await s.mp.join('w')
    s.refuseJoins = true
    s.srv.toConn(s.conns[0]!).close()
    await waitFor(() => w.closed === 'disconnected', { label: 'closed disconnected' })
  })
})
