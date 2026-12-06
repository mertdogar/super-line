import { afterEach, describe, expect, it, vi } from 'vitest'
import * as z from 'zod'
import { defineContract } from '@super-line/core'
import { createSuperLineServer } from '@super-line/server'
import { createSuperLineClient } from '@super-line/client'
import { createLoopbackTransport } from '@super-line/transport-loopback'
import {
  defineWorld,
  multiplayerContract,
  type ClockReading,
  type CommandAnswer,
  type StateFrame,
  type WorldServerStats,
} from '../src/index.js'
import { multiplayerClient, type WorldStats } from '../src/client.js'

const field = defineWorld({
  state: z.object({ players: z.record(z.string(), z.object({ x: z.number(), y: z.number() })) }),
  command: z.object({ dx: z.number() }),
  tickRate: 30,
  sendRate: 10,
  maxPlayers: 4,
  initialState: () => ({ players: {} }),
  onCommand(state, command, { player }) {
    const me = state.players[player]
    if (me) me.x += command.dx
  },
  entity: (state, id) => state.players[id],
  lerp: (a, b, t) => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t }),
})
const fieldContract = multiplayerContract(field)
const app = defineContract({ roles: { user: {} }, plugins: [fieldContract] })
type FieldState = z.infer<typeof field.state>

const serverNumbers: WorldServerStats = {
  tickMsLast: 0.5,
  tickMsMean: 0.4,
  tickMsMax: 1.5,
  ticksPerSecond: 30,
  ticksDropped: 0,
  frameBytes: 120,
  framesSent: 10,
  seated: 1,
  away: 0,
  saveMs: 2,
}

const cleanups: Array<() => unknown> = []
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn()
  vi.useRealTimers()
})

/** A hand-written server: it answers commands and clock pings as told and sends the frames the test writes. */
async function scripted(clockEveryMs?: number, game: typeof field = field) {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
  const loopback = createLoopbackTransport()
  const conns: string[] = []
  const answers: Array<(r: CommandAnswer) => void> = []
  const clock: { next: ClockReading } = { next: { tick: 0, ms: 0, epoch: 'e1' } }
  const srv = createSuperLineServer(app, {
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
        frame: { world, tick: 0, ms: 0, epoch: 'e1', acks: {}, state: { players: { [conn.id]: { x: 0, y: 0 } } } },
      }),
      mpLeave: () => ({}),
      mpFast: () => ({}),
      mpCommand: () => new Promise<CommandAnswer>((resolve) => answers.push(resolve)),
      mpClock: () => clock.next,
    },
  })
  cleanups.push(() => srv.close())
  const wire: number[] = []
  const client = createSuperLineClient(app, {
    transport: loopback.client(),
    role: 'user',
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
  const mp = multiplayerClient(client, { world: game }, clockEveryMs !== undefined ? { clockEveryMs } : {})
  cleanups.push(() => mp.close())
  const world = await mp.join('w')
  const me = world.seat
  const frame = async (f: Omit<StateFrame<FieldState>, 'world'>) => {
    srv.toConn(conns[0]!).emit('mp.state', { world: 'w', ...f })
    await vi.advanceTimersByTimeAsync(0)
  }
  const at = (x: number) => ({ players: { [me]: { x, y: 0 } } })
  const answer = async (r: CommandAnswer) => {
    answers.shift()!(r)
    await vi.advanceTimersByTimeAsync(0)
  }
  return { world, me, frame, at, answer, answers, clock, wire }
}

describe('world.stats() — commands', () => {
  it('counts sent, applied, rejected and superseded commands, and the ones still pending', async () => {
    const { world, answer, answers } = await scripted()
    const zero: Partial<WorldStats> = {
      commandsSent: 0,
      commandsApplied: 0,
      commandsRejected: 0,
      commandsSuperseded: 0,
      pendingCommands: 0,
    }
    expect(world.stats()).toMatchObject(zero)
    void world.send({ dx: 1 })
    void world.send({ dx: 2 })
    await vi.advanceTimersByTimeAsync(40)
    void world.send({ dx: 3 })
    await vi.advanceTimersByTimeAsync(40)
    expect(answers).toHaveLength(2)
    expect(world.stats()).toMatchObject({ commandsSent: 2, commandsSuperseded: 1, pendingCommands: 2 })
    await answer({ applied: true, tick: 1 })
    await answer({ applied: false, code: 'NOPE' })
    expect(world.stats()).toMatchObject({
      commandsSent: 2,
      commandsApplied: 1,
      commandsRejected: 1,
      commandsSuperseded: 1,
      pendingCommands: 1,
    })
  })
})

describe('world.stats() — frames', () => {
  it('reports frames a second, the size of the last frame as it crossed the wire, and the time since it', async () => {
    const { world, frame, at, wire } = await scripted()
    for (let i = 1; i <= 12; i++) {
      await vi.advanceTimersByTimeAsync(100)
      await frame({ tick: 3 * i, ms: 0, epoch: 'e1', acks: {}, state: at(i) })
    }
    await vi.advanceTimersByTimeAsync(40)
    const stats = world.stats()
    expect(stats.framesPerSecond).toBeCloseTo(10, 5)
    expect(stats.frameBytes).toBe(wire.at(-1))
    expect(stats.msSinceFrame).toBe(40)
  })

  it('draws 4 ticks (133 ms) behind the clock at 30/10 when frames arrive on time', async () => {
    const { world, frame, at } = await scripted()
    for (let i = 1; i <= 5; i++) {
      await vi.advanceTimersByTimeAsync(100)
      await frame({ tick: 3 * i, ms: 0, epoch: 'e1', acks: {}, state: at(0) })
    }
    const stats = world.stats()
    expect(stats.latenessMs).toBeCloseTo(0, 5)
    expect(stats.jitterMs).toBeCloseTo(0, 5)
    expect(stats.renderDelayTicks).toBeCloseTo(4, 5)
    expect(stats.renderDelayMs).toBeCloseTo(133.333, 2)
    expect(stats.predictionLeadTicks).toBe(1)
  })

  it('measures how far a frame moved the predicted own entity', async () => {
    const { world, me, frame, at, answers } = await scripted()
    expect(world.stats().correction).toBeUndefined()
    world.send({ dx: 5 }).catch(() => {})
    await vi.advanceTimersByTimeAsync(40)
    expect(answers).toHaveLength(1)
    expect(world.predicted.players[me]?.x).toBe(5)
    await frame({ tick: 3, ms: 0, epoch: 'e1', acks: { [me]: 1 }, state: at(3) })
    expect(world.stats().correction).toBeCloseTo(2, 5)
    await frame({ tick: 6, ms: 0, epoch: 'e1', acks: { [me]: 1 }, state: at(3) })
    expect(world.stats().correction).toBe(0)
  })

  it('runs no prediction when frames arrive and nothing reads the prediction', async () => {
    let runs = 0
    const counted = {
      ...field,
      onCommand: (...args: Parameters<typeof field.onCommand>) => {
        runs++
        field.onCommand(...args)
      },
      onTick: () => {
        runs++
      },
    }
    const { world, me, frame, at } = await scripted(undefined, counted)
    world.send({ dx: 5 }).catch(() => {})
    await vi.advanceTimersByTimeAsync(40)
    for (let i = 1; i <= 5; i++) {
      await vi.advanceTimersByTimeAsync(100)
      await frame({ tick: 3 * i, ms: 0, epoch: 'e1', acks: {}, state: at(i) })
    }
    expect(runs).toBe(0)
    expect(world.stats().correction).toBeUndefined()
    expect(runs).toBe(0)
    expect(world.predicted.players[me]?.x).toBe(10)
    expect(runs).toBeGreaterThan(0)
  })
})

describe('world.stats() — the clock ping', () => {
  it('pings once a second with clockEveryMs: 1000 and carries the server numbers and the clock error', async () => {
    const { world, clock } = await scripted(1000)
    expect(world.stats().server).toBeUndefined()
    clock.next = { tick: 30, ms: 10, epoch: 'e1', stats: serverNumbers }
    await vi.advanceTimersByTimeAsync(1000)
    const first = world.stats()
    expect(first.server).toEqual(serverNumbers)
    expect(first.rttMs).toBe(0)
    expect(first.clockErrorMs).toBeCloseTo(1.25, 5)
    clock.next = { tick: 60, ms: 0, epoch: 'e1', stats: { ...serverNumbers, framesSent: 20 } }
    await vi.advanceTimersByTimeAsync(1000)
    expect(world.stats().server?.framesSent).toBe(20)
  })

  it('leaves server undefined when the server sends no numbers', async () => {
    const { world } = await scripted(1000)
    await vi.advanceTimersByTimeAsync(3000)
    expect(world.stats().server).toBeUndefined()
  })
})
