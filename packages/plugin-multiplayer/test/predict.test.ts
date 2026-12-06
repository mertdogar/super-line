import { afterEach, describe, expect, it, vi } from 'vitest'
import * as z from 'zod'
import { defineContract } from '@super-line/core'
import { createSuperLineServer } from '@super-line/server'
import { createSuperLineClient } from '@super-line/client'
import { createLoopbackTransport } from '@super-line/transport-loopback'
import { defineWorld, multiplayerContract, reject } from '../src/index.js'
import type { CommandAnswer, StateFrame } from '../src/index.js'
import { Predictor } from '../src/client/predict.js'
import { multiplayerClient } from '../src/client.js'

const counter = defineWorld({
  state: z.object({ total: z.number(), log: z.array(z.string()) }),
  command: z.object({ n: z.number() }),
  maxPlayers: 4,
  initialState: () => ({ total: 0, log: [] }),
  onCommand(state, command) {
    state.log.push(`+${command.n}`)
    if (command.n < 0) reject('NEGATIVE')
    state.total += command.n
  },
})

function source(over: Partial<{ tickRate: number; sendRate: number; serverTick: () => number | undefined }> = {}) {
  return {
    seat: 'me',
    tickRate: 0,
    sendRate: 0,
    tick: 0,
    state: { total: 10, log: [] as string[] },
    serverTick: () => undefined as number | undefined,
    ...over,
  }
}

describe('Predictor — a world with no tick', () => {
  it('shows own input before any frame shows it, and leaves the server state alone', () => {
    const src = source()
    const p = new Predictor(counter, src)
    p.sent(1, { n: 2 })
    p.sent(2, { n: 3 })
    expect(p.predicted()).toEqual({ total: 15, log: ['+2', '+3'] })
    expect(src.state).toEqual({ total: 10, log: [] })
  })
})

describe('Predictor — pending commands', () => {
  it('a command the world would reject leaves nothing behind, not even a half-mutation', () => {
    const p = new Predictor(counter, source())
    p.sent(1, { n: -1 })
    p.sent(2, { n: 4 })
    expect(p.predicted()).toEqual({ total: 14, log: ['+4'] })
  })

  it('a rejected command disappears from the prediction at once', () => {
    const p = new Predictor(counter, source())
    p.sent(1, { n: 2 })
    p.sent(2, { n: 3 })
    expect(p.predicted()).toMatchObject({ total: 15 })
    p.settle(1)
    expect(p.predicted()).toMatchObject({ total: 13 })
    expect(p.pending).toEqual([2])
  })

  it('only a frame whose acks cover a command drops it', () => {
    const src = source()
    const p = new Predictor(counter, src)
    p.sent(1, { n: 2 })
    p.sent(2, { n: 3 })
    p.shown(undefined)
    expect(p.pending).toEqual([1, 2])
    src.state = { total: 12, log: ['+2'] }
    p.shown(1)
    expect(p.pending).toEqual([2])
    expect(p.predicted()).toEqual({ total: 15, log: ['+2', '+3'] })
  })

  it('runs the game with predicting: true and inert send / broadcast', () => {
    const seen: unknown[] = []
    const chatty = defineWorld({
      state: z.object({ n: z.number() }),
      command: z.object({}),
      message: z.string(),
      tickRate: 10,
      maxPlayers: 2,
      initialState: () => ({ n: 0 }),
      onCommand(state, _c, ctx) {
        seen.push(['command', ctx.predicting, ctx.player])
        ctx.send('other', 'hi')
        ctx.broadcast('hi')
        state.n++
      },
      onTick(_s, ctx) {
        seen.push(['tick', ctx.predicting, ctx.dt])
        ctx.broadcast('tick')
      },
    })
    const p = new Predictor(chatty, { ...source({ tickRate: 10, sendRate: 10, serverTick: () => 0.5 }), state: { n: 0 } })
    p.sent(1, {})
    expect(p.predicted()).toEqual({ n: 1 })
    expect(seen).toEqual([
      ['command', true, 'me'],
      ['tick', true, 0.1],
    ])
  })
})

const mover = defineWorld({
  state: z.object({ x: z.number(), v: z.number() }),
  command: z.object({ v: z.number() }),
  tickRate: 30,
  sendRate: 10,
  maxPlayers: 2,
  initialState: () => ({ x: 0, v: 0 }),
  onCommand(state, command) {
    state.v = command.v
  },
  onTick(state) {
    state.x += state.v
  },
})

describe('Predictor — a world that ticks', () => {
  function ticking() {
    const clock = { now: 0 }
    const src = {
      ...source({ tickRate: 30, sendRate: 10, serverTick: () => clock.now }),
      state: { x: 0, v: 0 },
    }
    return { src, clock, p: new Predictor(mover, src) }
  }

  it('runs onTick from the frame to the clock tick plus the lead, applying a command at the tick it lands', () => {
    const { src, clock, p } = ticking()
    expect(p.lead).toBe(1)
    expect(p.predicted()).toEqual({ x: 0, v: 0 })
    clock.now = 2.4
    p.sent(1, { v: 1 })
    expect(p.predicted()).toEqual({ x: 1, v: 1 })
    clock.now = 4.2
    expect(p.predicted()).toEqual({ x: 3, v: 1 })
    src.tick = 3
    src.state = { x: 1, v: 1 }
    p.shown(1)
    expect(p.predicted()).toEqual({ x: 3, v: 1 })
  })

  it('holds the prediction a few ticks past a frame that is late, not for ever', () => {
    const { clock, p } = ticking()
    p.sent(1, { v: 1 })
    clock.now = 60
    expect(p.predicted()).toEqual({ x: 9, v: 1 })
  })

  it('the lead starts at 1 and is the median of the last 7 samples', () => {
    const { src, clock, p } = ticking()
    const samples = [5, 2, 9, 4, 4, 30, 1, 3]
    samples.forEach((ticks, i) => {
      clock.now = src.tick
      p.sent(i + 1, { v: 0 })
      p.applied(i + 1, src.tick + ticks - 1)
      src.tick += ticks
      p.shown(i + 1)
    })
    expect(p.lead).toBe(4)
    expect(new Predictor(mover, src).lead).toBe(1)
  })

  it('ignores lead samples from commands that waited through a reconnect', () => {
    const { clock, p } = ticking()
    clock.now = 0
    p.sent(1, { v: 0 })
    p.reconnected()
    p.applied(1, 39)
    expect(p.lead).toBe(1)
    clock.now = 40
    p.sent(2, { v: 0 })
    p.applied(2, 42)
    expect(p.lead).toBe(3)
  })

  it('learns the lead from the tick the server applied a command at, not from the frame that acks it', () => {
    const { src, clock, p } = ticking()
    clock.now = 10
    p.sent(1, { v: 1 })
    p.applied(1, 10)
    src.tick = 12
    src.state = { x: 1, v: 1 }
    p.shown(1)
    expect(p.lead).toBe(1)
  })

  it('is the same object until something it is made from changes', () => {
    const { clock, p } = ticking()
    clock.now = 1.2
    const a = p.predicted()
    clock.now = 1.9
    expect(p.predicted()).toBe(a)
    clock.now = 2.1
    expect(p.predicted()).not.toBe(a)
  })
})

const vec = z.object({ x: z.number(), v: z.number() })
const field = defineWorld({
  state: z.object({ players: z.record(z.string(), vec) }),
  command: z.object({ v: z.number() }),
  tickRate: 30,
  sendRate: 10,
  maxPlayers: 4,
  initialState: () => ({ players: {} }),
  onCommand(state, command, { player }) {
    const me = state.players[player]
    if (!me) return reject('NOT_SEATED')
    if (command.v < 0) reject('BACKWARDS')
    me.v = command.v
  },
  onTick(state) {
    for (const p of Object.values(state.players)) p.x += p.v
  },
  entity: (state, id) => state.players[id],
  lerp: (a, b, t) => ({ x: a.x + (b.x - a.x) * t, v: b.v }),
})
const fieldContract = multiplayerContract(field)
const fieldApp = defineContract({ roles: { user: {} }, plugins: [fieldContract] })
type FieldState = z.infer<typeof field.state>

const cleanups: Array<() => unknown> = []
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn()
  vi.useRealTimers()
})

/** A hand-written server: it answers commands as told and sends the frames the test writes. */
async function scriptedField(ackedBefore = 0) {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
  const loopback = createLoopbackTransport()
  const conns: string[] = []
  const answers: Array<(r: CommandAnswer) => void> = []
  const srv = createSuperLineServer(fieldApp, {
    transports: [loopback.server],
    authenticate: () => ({ role: 'user' as const, ctx: {} }),
    onConnection: (conn) => void conns.push(conn.id),
  }).implement({
    shared: {
      mpJoin: ({ world }, _ctx, conn) => ({
        seat: conn.id,
        tickRate: 30,
        sendRate: 10,
        maxPlayers: 4,
        frame: {
          world,
          tick: 0,
          ms: 0,
          epoch: 'e1',
          acks: ackedBefore ? { [conn.id]: ackedBefore } : {},
          state: { players: { [conn.id]: { x: 0, v: 0 }, bot: { x: 0, v: 0 } } },
        },
      }),
      mpLeave: () => ({}),
      mpFast: () => ({}),
      mpCommand: () => new Promise<CommandAnswer>((resolve) => answers.push(resolve)),
      mpClock: () => ({ tick: 0, ms: 0, epoch: 'e1' }),
    },
  })
  cleanups.push(() => srv.close())
  const client = createSuperLineClient(fieldApp, { transport: loopback.client(), role: 'user' })
  cleanups.push(() => client.close())
  const mp = multiplayerClient(client, fieldContract)
  cleanups.push(() => mp.close())
  const world = await mp.join('w')
  const frame = async (f: Omit<StateFrame<FieldState>, 'world'>) => {
    srv.toConn(conns[0]!).emit('mp.state', { world: 'w', ...f })
    await vi.advanceTimersByTimeAsync(0)
  }
  const answer = async (r: CommandAnswer) => {
    answers.shift()!(r)
    await vi.advanceTimersByTimeAsync(0)
  }
  return { world, frame, answer, answers }
}

describe('world.predicted and world.at — the handle', () => {
  it('shows own input before any frame, keeps it after the applied response, drops it on the ack', async () => {
    const { world, frame, answer, answers } = await scriptedField()
    const me = world.seat
    void world.send({ v: 2 })
    await vi.advanceTimersByTimeAsync(40)
    expect(answers).toHaveLength(1)
    expect(world.state.players[me]).toEqual({ x: 0, v: 0 })
    expect(world.predicted.players[me]?.v).toBe(2)
    await answer({ applied: true, tick: 1 })
    expect(world.predicted.players[me]?.v).toBe(2)
    await frame({ tick: 3, ms: 0, epoch: 'e1', acks: { [me]: 1 }, state: { players: { [me]: { x: 0, v: 0 }, bot: { x: 0, v: 0 } } } })
    expect(world.predicted.players[me]?.v).toBe(0)
  })

  it('numbers commands on from what the seat had acked, so a frame cannot ack a new client\'s command early', async () => {
    const { world, frame } = await scriptedField(37)
    const me = world.seat
    world.send({ v: 2 }).catch(() => {})
    await vi.advanceTimersByTimeAsync(40)
    await frame({ tick: 3, ms: 0, epoch: 'e1', acks: { [me]: 37 }, state: { players: { [me]: { x: 0, v: 0 }, bot: { x: 0, v: 0 } } } })
    expect(world.predicted.players[me]?.v).toBe(2)
    await frame({ tick: 6, ms: 0, epoch: 'e1', acks: { [me]: 38 }, state: { players: { [me]: { x: 0, v: 0 }, bot: { x: 0, v: 0 } } } })
    expect(world.predicted.players[me]?.v).toBe(0)
  })

  it('a rejected command disappears from the prediction when the answer comes', async () => {
    const { world, answer } = await scriptedField()
    const sent = world.send({ v: -1 })
    await vi.advanceTimersByTimeAsync(40)
    expect(world.predicted.players[world.seat]?.v).toBe(0)
    await answer({ applied: false, code: 'BACKWARDS' })
    expect(await sent).toEqual({ applied: false, code: 'BACKWARDS' })
    expect(world.predicted.players[world.seat]?.v).toBe(0)
  })

  it('a correction glides the own entity over one tick instead of jumping', async () => {
    const { world, frame, answer } = await scriptedField()
    const me = world.seat
    void world.send({ v: 1 })
    await vi.advanceTimersByTimeAsync(40)
    await answer({ applied: true, tick: 1 })
    await vi.advanceTimersByTimeAsync(60)
    const before = world.at(me)!.x
    expect(before).toBeGreaterThan(0)
    await frame({ tick: 3, ms: 0, epoch: 'e1', acks: { [me]: 1 }, state: { players: { [me]: { x: 20, v: 1 }, bot: { x: 0, v: 0 } } } })
    const target = world.predicted.players[me]!.x
    expect(target).toBeGreaterThan(20)
    expect(Math.abs(world.at(me)!.x - before)).toBeLessThan(0.5)
    await vi.advanceTimersByTimeAsync(1000 / 30)
    expect(world.at(me)!.x).toBeCloseTo(target, 5)
  })

  it('draws others in the past; a restore with a lower tick and a new epoch clears the buffer and the clock', async () => {
    const { world, frame } = await scriptedField()
    const me = world.seat
    const players = (bot: number) => ({ players: { [me]: { x: 0, v: 0 }, bot: { x: bot, v: 1 } } })
    for (let tick = 3; tick <= 30; tick += 3) {
      await vi.advanceTimersByTimeAsync(100)
      await frame({ tick, ms: 0, epoch: 'e1', acks: {}, state: players(tick) })
    }
    const drawn = world.at('bot')!.x
    expect(drawn).toBeGreaterThan(20)
    expect(drawn).toBeLessThan(30)
    await frame({ tick: 6, ms: 0, epoch: 'e2', acks: {}, state: players(-50) })
    expect(world.serverTick()).toBeLessThan(8)
    expect(world.at('bot')).toEqual({ x: -50, v: 1 })
  })
})
