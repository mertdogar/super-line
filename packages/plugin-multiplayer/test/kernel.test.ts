import { afterEach, describe, expect, it, vi } from 'vitest'
import * as z from 'zod'
import { defineContract } from '@super-line/core'
import { createSuperLineServer } from '@super-line/server'
import { createSuperLineClient } from '@super-line/client'
import { createLoopbackTransport } from '@super-line/transport-loopback'
import { memoryCollections } from '@super-line/collections-memory'
import { defineWorld, multiplayerContract, reject, type StateFrame, type StateOf } from '../src/index.js'
import { tick, waitFor } from '../../core/test/wait.js'
import { multiplayer, type MultiplayerServerOptions } from '../src/server.js'

const counter = defineWorld({
  state: z.object({
    players: z.record(z.string(), z.object({ name: z.string(), score: z.number() })),
    total: z.number(),
  }),
  command: z.discriminatedUnion('type', [
    z.object({ type: z.literal('add'), n: z.number().int() }),
    z.object({ type: z.literal('risky'), n: z.number().int() }),
    z.object({ type: z.literal('boom') }),
    z.object({ type: z.literal('say'), text: z.string(), to: z.string().optional() }),
  ]),
  message: z.object({ text: z.string() }),
  profile: z.object({ name: z.string() }),
  maxPlayers: 2,
  initialState: () => ({ players: {}, total: 0 }),
  onJoin(state, { player, profile }) {
    state.players[player] = { name: profile.name, score: 0 }
  },
  onLeave(state, { player }) {
    delete state.players[player]
  },
  onCommand(state, command, { player, send, broadcast }) {
    switch (command.type) {
      case 'add':
        state.total += command.n
        state.players[player]!.score += command.n
        return
      case 'risky':
        state.total += command.n
        broadcast({ text: 'risky' })
        reject('LOCKED', 'why')
      case 'boom':
        state.total += 1
        throw new Error('bug')
      case 'say':
        if (command.to) send(command.to, { text: command.text })
        else broadcast({ text: command.text })
    }
  },
})

type State = StateOf<typeof counter>

const counterContract = multiplayerContract(counter)
const contract = defineContract({ roles: { user: {} }, plugins: [counterContract] })

const cleanups: Array<() => unknown> = []
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn()
})

type Ctx = { user: string }
type Options = Omit<MultiplayerServerOptions<typeof counter, Ctx>, 'world'>
const allowAll: Options = { onlyWorld: null, authorize: ({ ctx }) => ({ profile: { name: ctx.user } }) }

function node(opts: Options = allowAll) {
  const loopback = createLoopbackTransport()
  const srv = createSuperLineServer(contract, {
    transports: [loopback.server],
    collections: memoryCollections(),
    authenticate: (h) => ({ role: 'user' as const, ctx: { user: h.query.user ?? 'anon' } }),
    identify: (conn) => (conn.ctx as Ctx).user,
    plugins: [multiplayer({ world: counter, ...opts }).plugin],
  })
  cleanups.push(() => srv.close())
  const connect = (user: string) => {
    const client = createSuperLineClient(contract, { transport: loopback.client(), role: 'user', params: { user } })
    cleanups.push(() => client.close())
    const got = {
      frames: [] as StateFrame<State>[],
      messages: [] as string[],
      seats: [] as string[],
    }
    client.on('mp.state', (f) => got.frames.push(f as (typeof got.frames)[number]))
    client.on('mp.message', (m) => got.messages.push(m.message.text))
    client.on('mp.seat', (e) => got.seats.push(`${e.player} ${e.change}`))
    return Object.assign(client, { got })
  }
  return { srv, connect }
}

describe('multiplayerContract', () => {
  it('merges five requests, four events and the mpWorlds collection into the contract', () => {
    expect(Object.keys(contract.shared?.clientToServer ?? {}).sort()).toEqual([
      'mpClock',
      'mpCommand',
      'mpFast',
      'mpJoin',
      'mpLeave',
    ])
    expect(Object.keys(contract.shared?.serverToClient ?? {}).sort()).toEqual([
      'mp.closed',
      'mp.message',
      'mp.seat',
      'mp.state',
    ])
    expect(contract.collections?.mpWorlds?.key).toBe('id')
    expect(counterContract.world).toBe(counter)
  })

  it('a host contract without the fragment makes the server refuse the handlers at construction', () => {
    const bare = defineContract({ roles: { user: {} } })
    const loopback = createLoopbackTransport()
    expect(() =>
      createSuperLineServer(bare, {
        transports: [loopback.server],
        authenticate: () => ({ role: 'user' as const, ctx: {} }),
        plugins: [multiplayer({ world: counter, onlyWorld: null, authorize: () => ({ profile: { name: 'x' } }) }).plugin],
      }),
    ).toThrow(/mpJoin/)
  })
})

describe('mpJoin', () => {
  it('denies when authorize returns false, and fails INTERNAL when it throws', async () => {
    const refusing = node({ onlyWorld: null, authorize: () => false })
    await expect(refusing.connect('ann').mpJoin({ world: 'w' })).rejects.toMatchObject({ code: 'FORBIDDEN' })

    const throwing = node({
      onlyWorld: null,
      authorize: () => {
        throw new Error('db down')
      },
    })
    await expect(throwing.connect('ann').mpJoin({ world: 'w' })).rejects.toMatchObject({ code: 'INTERNAL' })
  })

  it('denies when no authorize is given at runtime', async () => {
    // @ts-expect-error authorize is required; a JS caller that omits it gets deny-all
    const missing = node({ onlyWorld: null })
    await expect(missing.connect('ann').mpJoin({ world: 'w' })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  })

  it('tells authorize whether the world exists, and hands its profile to onJoin', async () => {
    const seen: unknown[] = []
    const n = node({
      onlyWorld: null,
      authorize: ({ joiner, player, world, exists, ctx }) => {
        seen.push({ userId: joiner.userId, player, world, exists })
        return { profile: { name: ctx.user.toUpperCase() } }
      },
    })
    await n.connect('ann').mpJoin({ world: 'w' })
    const joined = await n.connect('bob').mpJoin({ world: 'w' })
    expect(seen).toEqual([
      { userId: 'ann', player: 'ann', world: 'w', exists: false },
      { userId: 'bob', player: 'bob', world: 'w', exists: true },
    ])
    expect(joined.frame.state.players).toEqual({ ann: { name: 'ANN', score: 0 }, bob: { name: 'BOB', score: 0 } })
  })

  it('answers with the seat, zero rates for a world with no tick, and the first frame', async () => {
    const joined = await node().connect('ann').mpJoin({ world: 'w' })
    expect(joined).toEqual({
      seat: 'ann',
      tickRate: 0,
      sendRate: 0,
      maxPlayers: 2,
      frame: { world: 'w', tick: 0, acks: { ann: 0 }, state: { players: { ann: { name: 'ann', score: 0 } }, total: 0 } },
    })
  })

  it('refuses a new player with WORLD_FULL once every seat is held, but lets a seated player re-join', async () => {
    const n = node()
    const ann = n.connect('ann')
    await ann.mpJoin({ world: 'w' })
    await n.connect('bob').mpJoin({ world: 'w' })
    await expect(n.connect('cat').mpJoin({ world: 'w' })).rejects.toMatchObject({ code: 'WORLD_FULL' })
    await expect(ann.mpJoin({ world: 'w' })).resolves.toMatchObject({ seat: 'ann' })
  })

  it('with onlyWorld set, refuses any other world before authorize runs', async () => {
    let asked = 0
    const n = node({
      onlyWorld: 'a',
      authorize: ({ ctx }) => {
        asked++
        return { profile: { name: ctx.user } }
      },
    })
    await expect(n.connect('ann').mpJoin({ world: 'b' })).rejects.toMatchObject({ code: 'WRONG_WORLD' })
    expect(asked).toBe(0)
    await expect(n.connect('ann').mpJoin({ world: 'a' })).resolves.toMatchObject({ seat: 'ann' })
  })

  it('with onlyWorld null, hosts several worlds whose states stay apart', async () => {
    const n = node()
    const ann = n.connect('ann')
    const a = await ann.mpJoin({ world: 'a' })
    const b = await n.connect('bob').mpJoin({ world: 'b' })
    expect(Object.keys(a.frame.state.players)).toEqual(['ann'])
    expect(Object.keys(b.frame.state.players)).toEqual(['bob'])
    const again = await ann.mpJoin({ world: 'a' })
    expect(Object.keys(again.frame.state.players)).toEqual(['ann'])
  })
})

describe('mpCommand', () => {
  async function pair() {
    const n = node()
    const ann = n.connect('ann')
    const bob = n.connect('bob')
    await ann.mpJoin({ world: 'w' })
    await bob.mpJoin({ world: 'w' })
    await tick()
    ann.got.frames.length = 0
    bob.got.frames.length = 0
    return { n, ann, bob }
  }

  it('applies the command and sends the new state, with the ack, to every seated player once', async () => {
    const { ann, bob } = await pair()
    await expect(ann.mpCommand({ world: 'w', seq: 1, command: { type: 'add', n: 5 } })).resolves.toEqual({
      applied: true,
      tick: 0,
    })
    await waitFor(() => ann.got.frames.length === 1 && bob.got.frames.length === 1)
    await tick()
    for (const c of [ann, bob]) {
      expect(c.got.frames).toHaveLength(1)
      expect(c.got.frames[0]).toMatchObject({ world: 'w', tick: 0, acks: { ann: 1, bob: 0 } })
      expect(c.got.frames[0]!.state).toEqual({
        players: { ann: { name: 'ann', score: 5 }, bob: { name: 'bob', score: 0 } },
        total: 5,
      })
    }
  })

  it('a rejected command leaves the state untouched, still advances the ack, and drops its messages', async () => {
    const { ann, bob } = await pair()
    await expect(ann.mpCommand({ world: 'w', seq: 3, command: { type: 'risky', n: 9 } })).resolves.toEqual({
      applied: false,
      code: 'LOCKED',
      reason: 'why',
    })
    await ann.mpCommand({ world: 'w', seq: 4, command: { type: 'add', n: 1 } })
    await waitFor(() => bob.got.frames.length === 1)
    expect(bob.got.frames[0]).toMatchObject({ acks: { ann: 4 } })
    expect(bob.got.frames[0]!.state.total).toBe(1)
    expect(bob.got.messages).toEqual([])
  })

  it('a command that throws a plain error answers INTERNAL and leaves the state untouched', async () => {
    const { ann, bob } = await pair()
    await expect(ann.mpCommand({ world: 'w', seq: 1, command: { type: 'boom' } })).resolves.toEqual({
      applied: false,
      code: 'INTERNAL',
    })
    await ann.mpCommand({ world: 'w', seq: 2, command: { type: 'add', n: 0 } })
    await waitFor(() => bob.got.frames.length === 1)
    expect(bob.got.frames[0]!.state.total).toBe(0)
  })

  it('refuses a malformed command with VALIDATION and an unseated sender with NOT_SEATED', async () => {
    const { n, ann } = await pair()
    // @ts-expect-error not a command of this world
    await expect(ann.mpCommand({ world: 'w', seq: 1, command: { type: 'fly' } })).rejects.toMatchObject({
      code: 'VALIDATION',
    })
    const cat = n.connect('cat')
    await expect(cat.mpCommand({ world: 'w', seq: 1, command: { type: 'add', n: 1 } })).rejects.toMatchObject({
      code: 'NOT_SEATED',
    })
    await expect(ann.mpCommand({ world: 'other', seq: 1, command: { type: 'add', n: 1 } })).rejects.toMatchObject({
      code: 'NOT_SEATED',
    })
  })

  it('send reaches only its player and broadcast reaches every seated player', async () => {
    const { n, ann, bob } = await pair()
    const cat = n.connect('cat')
    await ann.mpCommand({ world: 'w', seq: 1, command: { type: 'say', text: 'psst', to: 'bob' } })
    await ann.mpCommand({ world: 'w', seq: 2, command: { type: 'say', text: 'hi all' } })
    await waitFor(() => ann.got.messages.length === 1 && bob.got.messages.length === 2)
    await tick()
    expect(ann.got.messages).toEqual(['hi all'])
    expect(bob.got.messages).toEqual(['psst', 'hi all'])
    expect(cat.got.messages).toEqual([])
  })
})

describe('mpLeave', () => {
  it('runs onLeave, tells the others, and sends the leaver nothing more', async () => {
    const n = node()
    const ann = n.connect('ann')
    const bob = n.connect('bob')
    await ann.mpJoin({ world: 'w' })
    await bob.mpJoin({ world: 'w' })
    await expect(bob.mpLeave({ world: 'w' })).resolves.toEqual({})
    await waitFor(() => ann.got.seats.includes('bob left'))
    expect(ann.got.frames.at(-1)!.state.players).toEqual({ ann: { name: 'ann', score: 0 } })
    expect(ann.got.frames.at(-1)!.acks).toEqual({ ann: 0 })

    const seen = bob.got.frames.length
    await ann.mpCommand({ world: 'w', seq: 1, command: { type: 'add', n: 1 } })
    await waitFor(() => ann.got.frames.at(-1)!.state.total === 1)
    await tick()
    expect(bob.got.frames).toHaveLength(seen)
    expect(bob.got.seats).not.toContain('bob left')
    await expect(bob.mpCommand({ world: 'w', seq: 2, command: { type: 'add', n: 1 } })).rejects.toMatchObject({
      code: 'NOT_SEATED',
    })
  })

  it('refuses an unseated leaver with NOT_SEATED', async () => {
    await expect(node().connect('ann').mpLeave({ world: 'w' })).rejects.toMatchObject({ code: 'NOT_SEATED' })
  })

  it('frees the seat when its connection closes and there is no grace period', async () => {
    const n = node({ ...allowAll, seatGraceMs: 0 })
    const ann = n.connect('ann')
    const bob = n.connect('bob')
    await ann.mpJoin({ world: 'w' })
    await bob.mpJoin({ world: 'w' })
    bob.close()
    await waitFor(() => ann.got.seats.includes('bob left'))
    expect(ann.got.frames.at(-1)!.state.players).toEqual({ ann: { name: 'ann', score: 0 } })
    await expect(n.connect('cat').mpJoin({ world: 'w' })).resolves.toMatchObject({ seat: 'cat' })
  })
})

describe('mpClock', () => {
  it('answers the tick to a seated player and NOT_SEATED to anyone else', async () => {
    const n = node()
    const ann = n.connect('ann')
    await ann.mpJoin({ world: 'w' })
    await expect(ann.mpClock({ world: 'w' })).resolves.toEqual({ tick: 0 })
    await expect(n.connect('bob').mpClock({ world: 'w' })).rejects.toMatchObject({ code: 'NOT_SEATED' })
  })
})

describe('defineWorld', () => {
  const base = {
    state: z.object({ n: z.number() }),
    command: z.object({ n: z.number() }),
    maxPlayers: 4,
    initialState: () => ({ n: 0 }),
    onCommand: () => {},
  }

  it('throws for a non-JSON initial state, a send rate above the tick rate, and no seats', () => {
    expect(() => defineWorld({ ...base, initialState: () => ({ n: 0, at: new Date() }) })).toThrow(TypeError)
    expect(() => defineWorld({ ...base, initialState: () => ({ n: Number.NaN }) })).toThrow(TypeError)
    expect(() => defineWorld({ ...base, tickRate: 10, sendRate: 20 })).toThrow(TypeError)
    expect(() => defineWorld({ ...base, tickRate: 61 })).toThrow(TypeError)
    expect(() => defineWorld({ ...base, maxPlayers: 0 })).toThrow(TypeError)
    expect(() => defineWorld({ ...base, maxPlayers: Number.POSITIVE_INFINITY })).toThrow(TypeError)
    expect(defineWorld({ ...base, tickRate: 30, sendRate: 10 }).tickRate).toBe(30)
  })
})

describe('a world with no tick rate', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('starts no timer through joins, commands and leaves', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval'] })
    const n = node()
    const ann = n.connect('ann')
    const bob = n.connect('bob')
    await expect(ann.mpClock({ world: 'w' })).rejects.toMatchObject({ code: 'NOT_SEATED' })
    await vi.runOnlyPendingTimersAsync()
    const idle = vi.getTimerCount()
    await ann.mpJoin({ world: 'w' })
    await bob.mpJoin({ world: 'w' })
    await ann.mpCommand({ world: 'w', seq: 1, command: { type: 'add', n: 1 } })
    await ann.mpCommand({ world: 'w', seq: 2, command: { type: 'risky', n: 1 } })
    await bob.mpLeave({ world: 'w' })
    await vi.runOnlyPendingTimersAsync()
    expect(vi.getTimerCount()).toBe(idle)
  })
})
