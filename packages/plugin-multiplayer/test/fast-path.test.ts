import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as z from 'zod'
import { defineContract } from '@super-line/core'
import { createSuperLineServer, type SuperLinePlugin } from '@super-line/server'
import { createSuperLineClient } from '@super-line/client'
import { createLoopbackTransport } from '@super-line/transport-loopback'
import { memoryCollections } from '@super-line/collections-memory'
import { defineWorld, multiplayerContract, reject } from '../src/index.js'
import { multiplayer } from '../src/server.js'
import { multiplayerClient } from '../src/client.js'
import { lossyFastPath } from './lossy-fast-path.js'

const handled: string[] = []

const arena = defineWorld({
  state: z.object({
    players: z.record(z.string(), z.object({ x: z.number() })),
    shots: z.number(),
    log: z.array(z.number()),
  }),
  command: z.discriminatedUnion('type', [
    z.object({ type: z.literal('move'), dx: z.number(), id: z.number() }),
    z.object({ type: z.literal('fire') }),
    z.object({ type: z.literal('bad') }),
  ]),
  maxPlayers: 8,
  tickRate: 20,
  sendRate: 20,
  initialState: () => ({ players: {} as Record<string, { x: number }>, shots: 0, log: [] as number[] }),
  fast: (command) => command.type !== 'fire',
  onJoin(state, { player }) {
    state.players[player] = { x: 0 }
  },
  onLeave(state, { player }) {
    delete state.players[player]
  },
  onCommand(state, command, { player, predicting }) {
    if (command.type === 'bad') reject('BAD')
    if (command.type === 'fire') {
      if (!predicting) handled.push(`${player}:fire`)
      state.shots++
      return
    }
    if (!predicting) handled.push(`${player}:${command.id}`)
    state.players[player]!.x += command.dx
  },
  onTick(state, { tick }) {
    state.log = [...state.log.slice(-3), tick]
  },
})

const fragment = multiplayerContract(arena)
const contract = defineContract({ roles: { user: {} }, plugins: [fragment] })

type Frame = Record<string, unknown> & { n?: number; state?: unknown; patch?: unknown }

const cleanups: Array<() => unknown> = []
beforeEach(() => {
  handled.length = 0
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] })
})
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn()
  vi.useRealTimers()
})

interface Options {
  fast?: boolean
  frames?: 'whole' | 'patch'
  fallbackMs?: number
  seed?: number
  stats?: boolean
}

function node(o: Options = {}) {
  const net = lossyFastPath(o.seed ?? 7)
  const loopback = createLoopbackTransport()
  const conns = new Map<string, string>()
  const broadcasts: string[] = []
  const taps: SuperLinePlugin = {
    name: 'taps',
    onEvent: (e) => {
      if (e.type === 'msg.broadcast' && e.name === 'mp.state') broadcasts.push(e.room)
    },
  }
  const kit = multiplayer({
    world: arena,
    onlyWorld: null,
    authorize: () => true,
    stats: o.stats ?? true,
    ...(o.frames ? { frames: o.frames } : {}),
    ...(o.fast === false ? {} : { fastPath: net.server }),
    ...(o.fallbackMs !== undefined ? { fastPathFallbackMs: o.fallbackMs } : {}),
  })
  const srv = createSuperLineServer(contract, {
    transports: [loopback.server],
    collections: memoryCollections(),
    authenticate: (h) => ({ role: 'user' as const, ctx: { user: h.query.user ?? 'anon' } }),
    identify: (conn) => (conn.ctx as { user: string }).user,
    onConnection: (conn) => void conns.set((conn.ctx as { user: string }).user, conn.id),
    plugins: [kit.plugin, taps],
  })
  cleanups.push(() => srv.close())
  const connect = (user: string, c: { fast?: boolean } = {}) => {
    const frames: Frame[] = []
    const requests: string[] = []
    const client = createSuperLineClient(contract, {
      transport: loopback.client(),
      role: 'user',
      params: { user },
      validate: 'inbound',
      onValidationError: (e) => {
        throw e
      },
      reconnectBaseMs: 5,
      reconnectMaxMs: 20,
      plugins: [
        {
          name: 'wire',
          onClientSideEvent: (e) => {
            if (e.k !== 'frame') return
            if (e.dir === 'in' && e.f.t === 'evt' && e.f.e === 'mp.state') frames.push(e.f.d as Frame)
            if (e.dir === 'out' && e.f.t === 'req') requests.push(e.f.m)
          },
        },
      ],
    })
    cleanups.push(() => client.close())
    const mp = multiplayerClient(client, fragment, c.fast === false ? {} : { fastPath: net.client() })
    cleanups.push(() => mp.close())
    return { client, mp, frames, requests }
  }
  const serverState = async () => (await kit.worlds.get('w'))!.state
  const serverStats = async () => (await kit.worlds.get('w'))!.stats!
  const drop = (user: string) => srv.toConn(conns.get(user)!).close()
  const fastFrames = (player: string) => net.frames.filter((f) => f.player === player).map((f) => f.frame)
  return { net, kit, connect, serverState, serverStats, drop, fastFrames, broadcasts }
}

const run = (ms: number) => vi.advanceTimersByTimeAsync(ms)

type ArenaState = { players: Record<string, { x: number }>; shots: number; log: number[] }

/** The client holds the state of its latest frame; the server's has moved on by the ticks since. */
const caughtUp = (client: { state: ArenaState; tick: number }, server: ArenaState) => {
  expect({ ...client.state, log: [] }).toEqual({ ...server, log: [] })
  expect(client.state.log.at(-1) ?? 0).toBe(client.tick)
}

const move = (id: number, dx = 1) => ({ type: 'move' as const, dx, id })

describe('the fast path', () => {
  it('carries the frames once it is up: whole first, then patches, and none over the connection', async () => {
    const n = node()
    const a = n.connect('ann')
    const ann = await a.mp.join('w')
    await run(200)
    expect(ann.stats().fastPath).toBe(true)
    const before = a.frames.length
    await run(1000)
    expect(a.frames.length).toBe(before)
    const sent = n.fastFrames('ann')
    expect(sent.length).toBeGreaterThan(15)
    expect(sent[0]).toHaveProperty('state')
    const firstPatch = sent.findIndex((f) => 'patch' in f)
    expect(firstPatch).toBeLessThanOrEqual(2)
    expect(sent.slice(firstPatch).every((f) => 'patch' in f && (f.base as number) >= (f.n as number) - 2)).toBe(true)
    caughtUp(ann, await n.serverState())
    expect((await n.serverStats()).fastSeats).toBe(1)
  })

  it('applies patches across dropped frames, against the frame each seat acknowledged', async () => {
    const n = node()
    n.net.down.drop = 0.3
    const a = n.connect('ann')
    const ann = await a.mp.join('w')
    for (let i = 1; i <= 40; i++) {
      void ann.send(move(i))
      await run(50)
    }
    n.net.down.drop = 0
    await run(500)
    caughtUp(ann, await n.serverState())
    expect(ann.state.players.ann!.x).toBe(40)
    expect(ann.stats().fastFramesLost).toBeGreaterThan(0)
    expect(ann.stats().fastFallbacks).toBe(0)
    expect(n.fastFrames('ann').some((f) => 'patch' in f && (f.base as number) < (f.n as number) - 1)).toBe(true)
  })

  it('ignores reordered and duplicated frames', async () => {
    const n = node()
    Object.assign(n.net.down, { duplicate: 0.5, reorderMs: 120 })
    const a = n.connect('ann')
    const ann = await a.mp.join('w')
    const seen: number[] = []
    ann.on('frame', (f) => seen.push(f.n!))
    for (let i = 1; i <= 30; i++) {
      void ann.send(move(i))
      await run(50)
    }
    Object.assign(n.net.down, { duplicate: 0, reorderMs: 0 })
    await run(500)
    expect(seen.length).toBeGreaterThan(20)
    expect(seen).toEqual([...seen].sort((x, y) => x - y))
    expect(new Set(seen).size).toBe(seen.length)
    caughtUp(ann, await n.serverState())
  })

  it('sends a whole frame when the acknowledged frame fell out of the history', async () => {
    const n = node({ fallbackMs: 60_000 })
    const a = n.connect('ann')
    const ann = await a.mp.join('w')
    await run(300)
    n.net.up.drop = 1
    const at = n.fastFrames('ann').length
    await run(4000)
    const sent = n.fastFrames('ann').slice(at)
    const whole = sent.findIndex((f) => 'state' in f)
    expect(whole).toBeGreaterThan(60)
    const base = sent[whole - 1]!.base as number
    expect(sent.slice(0, whole).every((f) => f.base === base || (f.base as number) < base)).toBe(true)
    expect(sent[whole]!.n).toBe(base + 64)
    expect(ann.stats().fastPath).toBe(true)
    caughtUp(ann, await n.serverState())
  })

  it('handles a fast command exactly once, in order, through resends and duplicates', async () => {
    const n = node({ fallbackMs: 60_000 })
    Object.assign(n.net.up, { duplicate: 0.5, reorderMs: 40 })
    n.net.down.drop = 0.5
    const a = n.connect('ann')
    const ann = await a.mp.join('w')
    await run(300)
    const results: unknown[] = []
    for (let i = 1; i <= 40; i++) {
      void ann.send(move(i)).then((r) => results.push(r))
      await run(50)
    }
    n.net.down.drop = 0
    await run(1000)
    expect(handled).toEqual(Array.from({ length: 40 }, (_, i) => `ann:${i + 1}`))
    expect(ann.state.players.ann!.x).toBe(40)
    const carried = n.net.packets.flatMap((p) => (p.packet.commands as [number, unknown][]).map(([seq]) => seq))
    expect(carried.length).toBeGreaterThan(80)
    expect(results).toHaveLength(40)
    expect(ann.stats().pendingCommands).toBe(0)
    expect(a.requests).not.toContain('mpCommand')
  })

  it("carries only the receiving seat's ack in a fast frame, every seat's in a connection frame", async () => {
    const n = node({ frames: 'patch', fallbackMs: 60_000 })
    Object.assign(n.net.up, { duplicate: 0.5, reorderMs: 40 })
    n.net.down.drop = 0.3
    const a = n.connect('ann')
    const c = n.connect('cat')
    const b = n.connect('bob', { fast: false })
    const ann = await a.mp.join('w')
    const cat = await c.mp.join('w')
    const bob = await b.mp.join('w')
    await run(300)
    const seen: string[][] = []
    ann.on('frame', (f) => seen.push(Object.keys(f.acks)))
    for (let i = 1; i <= 30; i++) {
      void ann.send(move(i))
      void cat.send(move(i, 2))
      void bob.send(move(i, 3))
      await run(50)
    }
    Object.assign(n.net.up, { duplicate: 0, reorderMs: 0 })
    n.net.down.drop = 0
    await run(1000)

    for (const player of ['ann', 'cat']) {
      const sent = n.fastFrames(player)
      expect(sent.length).toBeGreaterThan(20)
      expect(sent.every((f) => JSON.stringify(Object.keys(f.acks as object)) === JSON.stringify([player]))).toBe(true)
    }
    expect(n.fastFrames('ann').at(-1)!.acks).toEqual({ ann: 30 })
    expect(n.fastFrames('cat').at(-1)!.acks).toEqual({ cat: 30 })
    expect(b.frames.slice(-5).every((f) => Object.keys(f.acks as object).sort().join() === 'ann,bob,cat')).toBe(true)
    expect(seen.slice(-5).every((keys) => keys.join() === 'ann')).toBe(true)

    for (const p of ['ann', 'cat', 'bob'])
      expect(handled.filter((h) => h.startsWith(`${p}:`))).toEqual(Array.from({ length: 30 }, (_, i) => `${p}:${i + 1}`))
    const server = await n.serverState()
    expect(server.players).toEqual({ ann: { x: 30 }, cat: { x: 60 }, bob: { x: 90 } })
    for (const mp of [ann, cat, bob]) {
      caughtUp(mp, server)
      expect(mp.stats().pendingCommands).toBe(0)
    }
  })

  it('runs fast commands in flight ahead of a later command on the connection, once each and in order', async () => {
    const n = node()
    const a = n.connect('ann')
    const ann = await a.mp.join('w')
    await run(300)
    n.net.up.drop = 1
    for (let i = 1; i <= 4; i++) {
      void ann.send(move(i))
      await run(50)
    }
    expect(handled).toEqual([])
    const fired = ann.send({ type: 'fire' })
    await run(100)
    await expect(fired).resolves.toMatchObject({ applied: true })
    expect(handled).toEqual(['ann:1', 'ann:2', 'ann:3', 'ann:4', 'ann:fire'])
    n.net.up.drop = 0
    void ann.send(move(5))
    await run(500)
    expect(handled).toEqual(['ann:1', 'ann:2', 'ann:3', 'ann:4', 'ann:fire', 'ann:5'])
    expect(ann.stats()).toMatchObject({ fastPath: true, fastFallbacks: 0, pendingCommands: 0 })
    caughtUp(ann, await n.serverState())
    expect(ann.state.players.ann!.x).toBe(5)
  })

  it('measures fast frames on both sides, apart from connection frames', async () => {
    const n = node()
    const ann = await n.connect('ann').mp.join('w')
    let latest = 0
    ann.on('frame', (f) => (latest = f.n!))
    await run(300)
    const before = await n.serverStats()
    await run(500)
    const after = await n.serverStats()
    expect(after.framesSent).toBe(before.framesSent)
    expect(after.fastFramesSent! - before.fastFramesSent!).toBe(10)
    expect(after.fastFrameBytes).toBeGreaterThan(0)
    const sent = n.fastFrames('ann').find((f) => f.n === latest)!
    expect(ann.stats().frameBytes).toBe(new TextEncoder().encode(JSON.stringify(sent)).byteLength)
  })

  it('carries no server stats in fast frames; the clock reply keeps the client up to date', async () => {
    const n = node()
    const ann = await n.connect('ann').mp.join('w')
    await run(300)
    const first = ann.stats().server!.fastFramesSent!
    await run(5000)
    expect(ann.stats().server!.fastFramesSent).toBeGreaterThan(first)
    expect(n.net.frames.length).toBeGreaterThan(50)
    expect(n.net.frames.filter((f) => 'stats' in f.frame)).toEqual([])
  })

  it('reads 0 connection frame bytes once a send puts no frame on a connection', async () => {
    const n = node()
    const ann = await n.connect('ann').mp.join('w')
    await run(60)
    expect((await n.serverStats()).frameBytes).toBeGreaterThan(0)
    await run(300)
    expect(ann.stats().fastPath).toBe(true)
    const before = await n.serverStats()
    await run(500)
    const after = await n.serverStats()
    expect(after).toMatchObject({ fastSeats: 1, frameBytes: 0, framesSent: before.framesSent })
    expect(ann.stats().frameBytes).toBeGreaterThan(0)
  })

  it('reads 0 fast frame bytes once a send carries no fast frame', async () => {
    const n = node()
    const ann = await n.connect('ann').mp.join('w')
    await run(300)
    expect((await n.serverStats()).fastFrameBytes).toBeGreaterThan(0)
    n.net.up.drop = 1
    await run(1500)
    expect(ann.stats().fastPath).toBe(false)
    const stats = await n.serverStats()
    expect(stats).toMatchObject({ fastSeats: 0, fastFallbacks: 1, fastFrameBytes: 0 })
    expect(stats.frameBytes).toBeGreaterThan(0)
  })

  it('keeps frames coming when only the frames to the client are lost, and does not churn the path', async () => {
    const n = node()
    n.net.down.drop = 1
    const a = n.connect('ann')
    const ann = await a.mp.join('w')
    const at = [Date.now()]
    const seen: number[] = []
    ann.on('frame', (f) => {
      at.push(Date.now())
      seen.push(f.n!)
    })
    await run(20_000)
    const gaps = at.slice(1).map((t, i) => t - at[i]!)
    expect(Math.max(...gaps)).toBeLessThanOrEqual(200)
    expect(seen).toEqual([...new Set(seen)].sort((x, y) => x - y))
    expect(n.net.pairs).toHaveLength(1)
    expect(ann.stats().fastPath).toBe(false)
    expect(n.fastFrames('ann').length).toBeLessThan(150)
    n.net.down.drop = 0
    await run(35_000)
    expect(ann.stats().fastPath).toBe(true)
    expect(n.net.pairs).toHaveLength(1)
    caughtUp(ann, await n.serverState())
  })

  it('applies no frame twice while frames come on both routes', async () => {
    const n = node()
    Object.assign(n.net.down, { delayMs: 30, reorderMs: 60 })
    const a = n.connect('ann')
    const ann = await a.mp.join('w')
    const seen: number[] = []
    ann.on('frame', (f) => seen.push(f.n!))
    await run(3000)
    expect(ann.stats().fastPath).toBe(true)
    expect(seen).toEqual([...new Set(seen)].sort((x, y) => x - y))
    expect(a.frames.length).toBeGreaterThan(0)
    caughtUp(ann, await n.serverState())
  })

  it('sends a fast command over the connection once 64 are unconfirmed, so none is lost', async () => {
    const n = node({ fallbackMs: 60_000 })
    const a = n.connect('ann')
    const ann = await a.mp.join('w')
    await run(300)
    n.net.up.drop = 1
    const results: Record<number, unknown> = {}
    for (let i = 1; i <= 70; i++) {
      void ann.send(move(i)).then((r) => (results[i] = r))
      await run(50)
    }
    const fired = ann.send({ type: 'fire' })
    await run(300)
    await fired
    expect(handled).toEqual([...Array.from({ length: 70 }, (_, i) => `ann:${i + 1}`), 'ann:fire'])
    expect(Object.keys(results)).toHaveLength(70)
    const tick = expect.any(Number)
    for (let i = 1; i <= 70; i++) expect(results[i]).toEqual(i === 65 ? { applied: true, tick } : { handled: true, tick })
    expect(ann.state.players.ann!.x).toBe(70)
  })

  it('closes a link whose provider reports it down while it is being accepted', async () => {
    const n = node()
    let closed = 0
    const inner = n.net.server.accept
    n.net.server.accept = (seat, on) => {
      const link = inner(seat, on)
      on.down()
      return {
        ...link,
        close: () => {
          closed++
          link.close()
        },
      }
    }
    const ann = await n.connect('ann').mp.join('w')
    await run(5000)
    expect(n.net.accepted).toBeGreaterThan(1)
    expect(closed).toBe(n.net.accepted)
    expect(ann.stats().fastPath).toBe(false)
  })

  it('goes back to one room broadcast when a seat that fell back drops before its whole frame', async () => {
    const n = node()
    const a = n.connect('ann')
    const ann = await a.mp.join('w')
    const b = n.connect('bob', { fast: false })
    await b.mp.join('w')
    await run(300)
    expect(ann.stats().fastPath).toBe(true)
    n.net.cut('ann')
    await vi.advanceTimersByTimeAsync(0)
    a.client.close()
    await run(100)
    const broadcasts = n.broadcasts.length
    const frames = b.frames.length
    await run(500)
    expect(b.frames.length - frames).toBeGreaterThan(5)
    expect(n.broadcasts.length - broadcasts).toBe(b.frames.length - frames)
  })

  it('refuses a new link while the seat\'s current one is younger than half a second', async () => {
    const n = node()
    const a = n.connect('ann', { fast: false })
    await a.mp.join('w')
    const open = (link: number) => a.client.mpFast({ world: 'w', link, signal: { step: 'offer', token: 'none' } })
    await expect(open(1)).rejects.toThrow()
    expect(n.net.accepted).toBe(1)
    for (let link = 2; link <= 20; link++) await expect(open(link)).rejects.toMatchObject({ code: 'CONFLICT' })
    expect(n.net.accepted).toBe(1)
    await run(600)
    await expect(open(21)).rejects.not.toMatchObject({ code: 'CONFLICT' })
    expect(n.net.accepted).toBe(2)
  })

  it('drops a packet from another epoch', async () => {
    const n = node()
    const ann = await n.connect('ann').mp.join('w')
    await run(300)
    const epoch = n.fastFrames('ann').at(-1)!.epoch as string
    n.net.inject('ann', { epoch: 'stale', commands: [[900, move(900, 100)]] })
    await run(100)
    expect(handled).not.toContain('ann:900')
    n.net.inject('ann', { epoch, commands: [[901, move(901, 100)]] })
    await run(100)
    expect(handled).toContain('ann:901')
    await run(100)
    expect(ann.state.players.ann!.x).toBe(100)
  })

  it('never puts an unmarked command on the fast path, and checks every command it gets there', async () => {
    const n = node()
    const a = n.connect('ann')
    const ann = await a.mp.join('w')
    await run(300)
    const fired = ann.send({ type: 'fire' })
    await run(100)
    await expect(fired).resolves.toMatchObject({ applied: true })
    expect(a.requests.filter((m) => m === 'mpCommand')).toHaveLength(1)
    const epoch = n.fastFrames('ann').at(-1)!.epoch as string
    n.net.inject('ann', { epoch, commands: [[500, { type: 'fire' }], [501, { type: 'move', dx: 'far' }]] })
    await run(200)
    expect((await n.serverState()).shots).toBe(1)
    expect(ann.state.players.ann!.x).toBe(0)
  })

  it('never reports a fast rejection; the ack takes the command off the pending list', async () => {
    const n = node()
    const ann = await n.connect('ann').mp.join('w')
    await run(300)
    const rejected: unknown[] = []
    ann.on('rejected', (e) => rejected.push(e))
    const result = ann.send({ type: 'bad' })
    await run(30)
    expect(ann.stats().pendingCommands).toBe(1)
    await run(300)
    const settled = await result
    expect(settled).toEqual({ handled: true, tick: expect.any(Number) })
    expect(settled.applied).toBeUndefined()
    expect(rejected).toEqual([])
    expect(ann.stats()).toMatchObject({ pendingCommands: 0, commandsHandled: 1, commandsApplied: 0 })
    expect(ann.stats().commandsRejected).toBe(0)
  })

  it('predicts a fast command until a frame acknowledges it', async () => {
    const n = node()
    const ann = await n.connect('ann').mp.join('w')
    await run(300)
    void ann.send(move(1, 5))
    await run(26)
    expect(ann.stats().pendingCommands).toBe(1)
    expect(ann.predicted.players.ann!.x).toBe(5)
    expect(ann.state.players.ann!.x).toBe(0)
    await run(300)
    expect(ann.state.players.ann!.x).toBe(5)
    expect(ann.stats().pendingCommands).toBe(0)
  })

  it('learns how far ahead to predict from fast commands too', async () => {
    const n = node()
    const ann = await n.connect('ann').mp.join('w')
    await run(300)
    expect(ann.stats().predictionLeadTicks).toBe(1)
    n.net.up.delayMs = 160
    for (let i = 1; i <= 10; i++) {
      void ann.send(move(i))
      await run(50)
    }
    await run(500)
    expect(ann.stats().predictionLeadTicks).toBeGreaterThanOrEqual(3)
    expect(ann.stats().predictionLeadTicks).toBeLessThanOrEqual(5)
  })

  it('goes back to the connection after silence, whole frame first, and returns when packets flow', async () => {
    const n = node()
    const a = n.connect('ann')
    const ann = await a.mp.join('w')
    await run(300)
    expect(ann.stats().fastPath).toBe(true)
    const quiet = a.frames.length
    n.net.up.drop = 1
    await run(1500)
    const back = a.frames.slice(quiet)
    expect(back.length).toBeGreaterThan(3)
    expect(back[0]).toHaveProperty('state')
    expect(ann.stats()).toMatchObject({ fastPath: false, fastFallbacks: 1 })
    expect(await n.serverStats()).toMatchObject({ fastSeats: 0, fastFallbacks: 1 })

    void ann.send(move(1))
    await run(100)
    expect(a.requests).toContain('mpCommand')
    expect(handled).toEqual(['ann:1'])

    const sentBefore = n.fastFrames('ann').length
    n.net.up.drop = 0
    await run(500)
    expect(ann.stats().fastPath).toBe(true)
    expect(n.fastFrames('ann')[sentBefore]).toHaveProperty('state')
    const settled = a.frames.length
    await run(500)
    expect(a.frames.length).toBe(settled)
    caughtUp(ann, await n.serverState())
  })

  it('closes with the connection; the returning connection opens a new one from a whole frame', async () => {
    const n = node()
    const a = n.connect('ann')
    const ann = await a.mp.join('w')
    await run(300)
    expect(n.net.accepted).toBe(1)
    n.drop('ann')
    await run(500)
    expect(n.net.serverClosed).toBe(1)
    expect(n.net.accepted).toBe(2)
    expect(ann.closed).toBeUndefined()
    expect(ann.stats().fastPath).toBe(true)
    const second = n.net.pairs[1]!
    expect(n.net.live('ann')).toBe(second)
    expect(n.net.frames.find((f) => f.token === second.token)!.frame).toHaveProperty('state')
    void ann.send(move(1))
    await run(300)
    caughtUp(ann, await n.serverState())
    expect(ann.state.players.ann!.x).toBe(1)
  })

  it('closes the fast path of a replaced connection; the new one opens its own', async () => {
    const n = node()
    const first = await n.connect('ann').mp.join('w')
    await run(300)
    const second = await n.connect('ann').mp.join('w')
    await run(300)
    expect(first.closed).toBe('replaced')
    expect(n.net.pairs[0]!.server!.closed).toBe(true)
    expect(n.net.live('ann')).toBe(n.net.pairs[1])
    expect(second.stats().fastPath).toBe(true)
    void second.send(move(1, 3))
    await run(300)
    expect(second.state.players.ann!.x).toBe(3)
  })

  it('keeps playing over the connection while the provider fails, and retries with backoff', async () => {
    const n = node()
    n.net.failOpens = 2
    const a = n.connect('ann')
    const ann = await a.mp.join('w')
    await run(100)
    expect(ann.stats().fastPath).toBe(false)
    void ann.send(move(1))
    await run(100)
    expect(handled).toEqual(['ann:1'])
    expect(ann.state.players.ann!.x).toBe(1)
    await run(700)
    expect(n.net.pairs).toHaveLength(1)
    await run(200)
    expect(n.net.pairs).toHaveLength(2)
    await run(1800)
    expect(n.net.pairs).toHaveLength(2)
    await run(300)
    expect(n.net.pairs).toHaveLength(3)
    expect(ann.stats().fastPath).toBe(true)
  })

  it('stops asking a server that has no fast path', async () => {
    const n = node({ fast: false })
    const a = n.connect('ann')
    const ann = await a.mp.join('w')
    await run(60_000)
    expect(a.requests.filter((m) => m === 'mpFast')).toHaveLength(1)
    expect(ann.stats().fastPath).toBe(false)
    void ann.send(move(1))
    await run(100)
    expect(ann.state.players.ann!.x).toBe(1)
  })

  it('a new epoch resets every baseline with a whole frame', async () => {
    const n = node()
    const ann = await n.connect('ann').mp.join('w')
    await run(300)
    const before = n.fastFrames('ann').length
    const epoch = n.fastFrames('ann').at(-1)!.epoch
    vi.setSystemTime(Date.now() + 400)
    await run(60)
    const fresh = n.fastFrames('ann').slice(before).find((f) => f.epoch !== epoch)!
    expect(fresh).toHaveProperty('state')
    await run(300)
    expect(n.fastFrames('ann').at(-1)).toHaveProperty('patch')
    expect(ann.stats().fastPath).toBe(true)
    caughtUp(ann, await n.serverState())
  })

  it('serves a seat without a fast path the room frames beside one that has it', async () => {
    const n = node({ frames: 'patch' })
    const a = n.connect('ann')
    const b = n.connect('bob', { fast: false })
    const ann = await a.mp.join('w')
    const bob = await b.mp.join('w')
    for (let i = 1; i <= 10; i++) {
      void ann.send(move(i))
      void bob.send(move(i, 2))
      await run(50)
    }
    await run(300)
    const server = await n.serverState()
    caughtUp(ann, server)
    caughtUp(bob, server)
    expect(b.frames.slice(-5).every((f) => 'patch' in f)).toBe(true)
    expect(b.requests).not.toContain('mpFast')
    expect(ann.stats().fastPath).toBe(true)
  })
})

describe("a link's size limit", () => {
  const size = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).byteLength

  it('sends a frame too large for the link over the connection, whole, and stays on the fast path', async () => {
    const n = node({ frames: 'patch' })
    const a = n.connect('ann')
    const ann = await a.mp.join('w')
    await run(300)
    const conn = a.frames.length
    n.net.down.maxBytes = 1
    void ann.send(move(1))
    await run(50)
    n.net.down.maxBytes = undefined
    await run(500)
    const over = a.frames.slice(conn)
    expect(over.length).toBeGreaterThan(0)
    expect(over.every((f) => 'state' in f)).toBe(true)
    expect(n.net.oversize).toBe(0)
    const stats = await n.serverStats()
    expect(stats.fastFramesTooLarge).toBe(over.length)
    expect(stats.fastFallbacks).toBe(0)
    expect(stats.fastSeats).toBe(1)
    expect(ann.stats()).toMatchObject({ fastPath: true, fastFallbacks: 0, fastFramesLost: 0, pendingCommands: 0 })
    const last = over.at(-1)!.n!
    expect(n.fastFrames('ann').some((f) => f.base === last)).toBe(true)
    expect(n.fastFrames('ann').filter((f) => (f.n as number) > last && 'state' in f)).toEqual([])
    caughtUp(ann, await n.serverState())
    expect(ann.state.players.ann!.x).toBe(1)
  })

  it('starts on the fast path when every whole frame is too large for the link', async () => {
    const probe = node()
    await probe.connect('ann').mp.join('w')
    await run(2000)
    const sent = probe.fastFrames('ann')
    const patchMax = Math.max(...sent.filter((f) => 'patch' in f).map(size))
    const wholeMin = Math.min(...sent.filter((f) => 'state' in f).map(size))
    expect(patchMax).toBeLessThan(wholeMin)

    const n = node()
    n.net.down.maxBytes = patchMax
    const a = n.connect('ann')
    const ann = await a.mp.join('w')
    await run(2000)
    expect(n.net.oversize).toBe(0)
    expect(ann.stats().fastPath).toBe(true)
    expect(n.fastFrames('ann').length).toBeGreaterThan(20)
    expect(n.fastFrames('ann').every((f) => 'patch' in f)).toBe(true)
    const stats = await n.serverStats()
    expect(stats).toMatchObject({ fastSeats: 1, fastFallbacks: 0, fastFramesTooLarge: 1 })
    caughtUp(ann, await n.serverState())
  })

  it('carries fewer resent commands to fit the link, oldest first', async () => {
    const n = node({ fallbackMs: 60_000 })
    const a = n.connect('ann')
    const ann = await a.mp.join('w')
    await run(300)
    const epoch = n.net.packets.at(-1)!.packet.epoch as string
    n.net.up.drop = 1
    const results: unknown[] = []
    for (let i = 1; i <= 6; i++) {
      void ann.send(move(i)).then((r) => results.push(r))
      await run(50)
    }
    n.net.up.maxBytes = size({ epoch, ack: 9999, fast: 9999, commands: [[99, move(9)], [99, move(9)]] })
    const from = n.net.packets.length
    n.net.up.drop = 0
    await run(1000)
    expect(handled).toEqual(Array.from({ length: 6 }, (_, i) => `ann:${i + 1}`))
    expect(results).toEqual(Array(6).fill({ handled: true, tick: expect.any(Number) }))
    const carried = n.net.packets.slice(from).map((p) => (p.packet.commands as unknown[]).length)
    expect(Math.max(...carried)).toBe(2)
    expect(n.net.oversize).toBe(0)
    expect(ann.stats()).toMatchObject({ fastPath: true, pendingCommands: 0, fastCommandsTooLarge: 0 })
    expect(ann.stats().fastPacketsTrimmed).toBeGreaterThan(0)
    expect(a.requests).not.toContain('mpCommand')
  })

  it('sends a fast command no packet could carry over the connection as an ordinary command', async () => {
    const n = node()
    const a = n.connect('ann')
    const ann = await a.mp.join('w')
    await run(300)
    const epoch = n.net.packets.at(-1)!.packet.epoch as string
    n.net.up.maxBytes = size({ epoch, ack: 9999, fast: 9999, commands: [] }) + 10
    const results: unknown[] = []
    for (let i = 1; i <= 3; i++) {
      void ann.send(move(i)).then((r) => results.push(r))
      await run(50)
    }
    await run(300)
    expect(handled).toEqual(['ann:1', 'ann:2', 'ann:3'])
    expect(results).toEqual(Array(3).fill({ applied: true, tick: expect.any(Number) }))
    expect(a.requests.filter((m) => m === 'mpCommand')).toHaveLength(3)
    expect(n.net.oversize).toBe(0)
    expect(ann.stats()).toMatchObject({ fastPath: true, fastFallbacks: 0, fastCommandsTooLarge: 3 })
    expect((await n.serverStats()).fastFallbacks).toBe(0)
    caughtUp(ann, await n.serverState())
  })
})

describe('without a fast path', () => {
  for (const frames of ['whole', 'patch'] as const)
    it(`sends ${frames} frames exactly as before`, async () => {
      const n = node({ fast: false, frames, stats: false })
      const a = n.connect('ann', { fast: false })
      const ann = await a.mp.join('w')
      void ann.send(move(1))
      await run(300)
      expect(a.requests.filter((m) => m !== 'mpClock')).toEqual(['mpJoin', 'mpCommand'])
      const keys = a.frames.map((f) => Object.keys(f).sort().join())
      if (frames === 'whole') expect(new Set(keys)).toEqual(new Set(['acks,epoch,ms,state,tick,world']))
      else {
        expect(keys[0]).toBe('acks,epoch,ms,n,state,tick,world')
        expect(new Set(keys.slice(1))).toEqual(new Set(['acks,epoch,ms,n,patch,tick,world']))
      }
      expect(ann.stats()).toMatchObject({ fastPath: false, fastFramesLost: 0, fastFallbacks: 0 })
      expect((await n.kit.worlds.get('w'))!.stats).toBeUndefined()
    })
})
