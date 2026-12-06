import { afterEach, describe, expect, it, vi } from 'vitest'
import * as z from 'zod'
import { defineContract } from '@super-line/core'
import { createSuperLineServer } from '@super-line/server'
import { createSuperLineClient } from '@super-line/client'
import { createLoopbackTransport } from '@super-line/transport-loopback'
import { memoryCollections } from '@super-line/collections-memory'
import { defineWorld, multiplayerContract } from '../src/index.js'
import { multiplayer } from '../src/server.js'
import { multiplayerClient } from '../src/client.js'
import { applyPatch, diff, type StatePatch } from '../src/patch.js'
import { waitFor } from '../../core/test/wait.js'

const wire = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T

describe('diff', () => {
  it('returns undefined for equal values', () => {
    expect(diff({ a: 1, b: { c: [1, 2] } }, { a: 1, b: { c: [1, 2] } })).toBeUndefined()
    expect(diff(3, 3)).toBeUndefined()
  })

  it('describes sets, nested changes and deletions', () => {
    const patch = diff(
      { keep: 1, gone: 2, nested: { x: 1, y: 2 }, list: [1, 2] },
      { keep: 1, added: { z: 1 }, nested: { x: 1, y: 3 }, list: [1, 2, 3] },
    )
    expect(patch).toEqual({ gone: 0, added: [{ z: 1 }], nested: { y: [3] }, list: [{ 2: [3] }, 3] })
  })

  it('treats undefined like JSON does: as absent', () => {
    expect(diff({ a: 1 }, { a: 1, b: undefined })).toBeUndefined()
    expect(diff({ a: 1, b: 2 }, { a: 1, b: undefined })).toEqual({ b: 0 })
  })

  it('tells null from a missing key and from an object', () => {
    expect(diff({ a: null }, { a: null })).toBeUndefined()
    expect(diff({}, { a: null })).toEqual({ a: [null] })
    expect(diff({ a: { b: 1 } }, { a: null })).toEqual({ a: [null] })
    expect(diff({ a: [1] }, { a: { 0: 1 } })).toEqual({ a: [{ 0: 1 }] })
  })

  it('returns null when the root cannot be patched', () => {
    expect(diff([1], [2])).toBeNull()
    expect(diff({ a: 1 }, 5)).toBeNull()
    expect(diff(undefined, { a: 1 })).toBeNull()
  })

  it('deletes and adds keys that share a name with something every object inherits', () => {
    const prev = { units: { toString: { x: 1 }, constructor: { x: 2 }, alice: { x: 3 } } }
    const patch = diff(prev, { units: {} })
    expect(patch).toEqual({ units: { toString: 0, constructor: 0, alice: 0 } })
    expect(applyPatch(prev, patch!)).toEqual({ units: {} })
    const empty: Record<string, unknown> = { units: {} }
    const next: Record<string, unknown> = { units: { toString: { x: 1 }, valueOf: 2 } }
    expect(diff(empty, next)).toEqual({ units: { toString: [{ x: 1 }], valueOf: [2] } })
    expect(applyPatch(empty, diff(empty, next)!)).toEqual(next)
    const into = JSON.parse('{"units":{"toString":{"x":[5]}}}') as StatePatch
    expect(applyPatch(empty, into)).toEqual(JSON.parse('{"units":{"toString":{"x":5}}}'))
  })
})

describe('applyPatch', () => {
  it('leaves the base alone and keeps the identity of unchanged subtrees', () => {
    const prev = { avatars: { a: { x: 1 } }, layout: { objects: { o1: { k: 1 } }, walls: { w1: { open: 1 } } } }
    const snapshot = structuredClone(prev)
    const next = applyPatch(prev, { avatars: { a: { x: [2] } } })
    expect(prev).toEqual(snapshot)
    expect(next).not.toBe(prev)
    expect(next.avatars).not.toBe(prev.avatars)
    expect(next.avatars.a).toEqual({ x: 2 })
    expect(next.layout).toBe(prev.layout)
    expect(next.layout.objects).toBe(prev.layout.objects)
  })

  it('cannot be used to reach the prototype', () => {
    const next = applyPatch({}, JSON.parse('{"__proto__":{"polluted":[true]}}') as StatePatch)
    expect(({} as { polluted?: boolean }).polluted).toBeUndefined()
    expect(Object.keys(next)).toEqual([])
  })

  it('rebuilds any next value from any previous one', () => {
    let seed = 42
    const random = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31
    const pick = <T,>(items: T[]): T => items[Math.floor(random() * items.length)]!
    const value = (depth: number): unknown => {
      const kind = depth > 3 ? pick(['n', 's', 'z']) : pick(['n', 's', 'z', 'a', 'o', 'o', 'o'])
      if (kind === 'n') return Math.floor(random() * 5)
      if (kind === 's') return pick(['a', 'b', ''])
      if (kind === 'z') return null
      if (kind === 'a') return Array.from({ length: Math.floor(random() * 3) }, () => value(depth + 1))
      const object: Record<string, unknown> = {}
      for (const key of ['a', 'b', 'c', 'd']) if (random() < 0.6) object[key] = value(depth + 1)
      return object
    }
    for (let i = 0; i < 500; i++) {
      const prev = { root: value(0) }
      const next = { root: value(0) }
      const patch = diff(prev, next)
      const rebuilt = patch ? applyPatch(prev, wire(patch)) : prev
      expect(rebuilt).toEqual(next)
      expect(diff(rebuilt, next)).toBeUndefined()
    }
  })
})

describe('arrays in a patch', () => {
  const units = () => [
    { id: 'a', x: 1, y: 1, tags: ['fast'] },
    { id: 'b', x: 5, y: 5, tags: [] as string[] },
    { id: 'c', x: 9, y: 9, tags: ['slow', 'big'] },
  ]

  it('are patched element by element where the elements kept their places', () => {
    const prev = { units: units() }
    const next = { units: units() }
    next.units[1]!.x = 6
    next.units[2]!.tags.push('new')
    const patch = diff(prev, next)!
    expect(patch).toEqual({ units: [{ 1: { x: [6] }, 2: { tags: [{ 2: ['new'] }, 3] } }, 3] })
    const rebuilt = applyPatch(prev, wire(patch))
    expect(rebuilt).toEqual(next)
    expect(rebuilt.units[0]).toBe(prev.units[0])
    expect(rebuilt.units[1]!.tags).toBe(prev.units[1]!.tags)
    expect(Array.isArray(rebuilt.units)).toBe(true)
  })

  it('grow and shrink at the end', () => {
    const prev = { list: [1, 2, 3, 4, 5, 6], units: units() }
    expect(diff(prev, { ...prev, list: [1, 2, 3, 4, 5, 6, 7] })).toEqual({ list: [{ 6: [7] }, 7] })
    expect(diff(prev, { ...prev, list: [1, 2, 3] })).toEqual({ list: [{}, 3] })
    expect(diff(prev, { ...prev, list: [] })).toEqual({ list: [{}, 0] })
    expect(diff(prev, { ...prev, units: units().slice(0, 2) })).toEqual({ units: [{}, 2] })
    for (const list of [[1, 2, 3, 4, 5, 6, 7], [1, 2, 3], [], [1, 9, 3, 4, 5, 6]])
      expect(applyPatch(prev, wire(diff(prev, { ...prev, list })!)).list).toEqual(list)
  })

  it('are sent whole when most of what changed is elements replaced outright', () => {
    expect(diff({ list: [1, 2, 3, 4, 5, 6] }, { list: [2, 3, 4, 5, 6] })).toEqual({ list: [[2, 3, 4, 5, 6]] })
    expect(diff({ list: [] }, { list: [1, 2] })).toEqual({ list: [[1, 2]] })
    expect(diff({ list: ['a', 'b'] }, { list: ['b', 'a'] })).toEqual({ list: [['b', 'a']] })
    const points = [{ x: 1, y: 1 }, { x: 2, y: 2 }, { x: 3, y: 3 }]
    const shifted = points.map(({ x, y }) => ({ x: x + 1, y: y + 1 }))
    expect(diff({ points }, { points: shifted })).toEqual({ points: [shifted] })
    const moved = units().map((unit) => ({ ...unit, x: unit.x + 1 }))
    expect(diff({ units: units() }, { units: moved })).toEqual({
      units: [{ 0: { x: [2] }, 1: { x: [6] }, 2: { x: [10] } }, 3],
    })
  })

  it('ignore an index that is not one, and never put anything past the length', () => {
    const odd = { list: [{ '01': [9], '-1': [9], '1.5': [9], 7: [9], 1: [8] }, 3] } as unknown as StatePatch
    const rebuilt = applyPatch(
      { list: [1, 2, 3, 4] },
      JSON.parse(JSON.stringify(odd).replace('"1":[8]', '"__proto__":[9],"1":[8]')) as StatePatch,
    )
    expect(rebuilt.list).toEqual([1, 8, 3])
    expect(applyPatch({ list: 'text' } as unknown as { list: number[] }, { list: [{ 1: [5] }, 3] }).list).toEqual([
      null,
      5,
      null,
    ])
  })

  it('rebuild any list of units from any earlier one', () => {
    let seed = 7
    const random = (n: number) => Math.floor(((seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) / 4294967296) * n)
    type Unit = { id: number; x: number; hp: number; path: number[]; cargo?: { kind: string }[] }
    const unit = (id: number): Unit => ({ id, x: random(100), hp: 10, path: [random(5), random(5)] })
    let state = { units: Array.from({ length: 12 }, (_, id) => unit(id)), tick: 0 }
    let viaPatches = wire(state)
    let patched = 0
    for (let tick = 1; tick <= 600; tick++) {
      const next = wire(state)
      next.tick = tick
      for (let change = random(5); change >= 0; change--) {
        const target = next.units[random(next.units.length)]
        const kind = random(12)
        if (!target || kind === 0) next.units.push(unit(tick * 10 + change))
        else if (kind < 6) target.x += random(7) - 3
        else if (kind === 6) target.hp -= 1
        else if (kind === 7) target.path.push(random(5))
        else if (kind === 8) target.path.pop()
        else if (kind === 9) target.cargo = [...(target.cargo ?? []), { kind: `k${random(3)}` }]
        else if (kind === 10) next.units.pop()
        else next.units.splice(random(next.units.length), 1)
      }
      const patch = diff(state, next)
      if (patch) {
        const text = JSON.stringify(patch)
        viaPatches = applyPatch(viaPatches, JSON.parse(text) as StatePatch)
        if (/\},\d+\]/.test(text)) patched += 1
      }
      state = next
      expect(viaPatches, `tick ${tick}`).toEqual(state)
    }
    expect(patched).toBeGreaterThan(300)
  })
})

type Room = { avatars: Record<string, { x: number; y: number }>; layout: { objects: Record<string, { on: boolean }> }; flag: string; log: number[] }

const room = (tickRate?: number) =>
  defineWorld({
    state: z.object({
      avatars: z.record(z.string(), z.object({ x: z.number(), y: z.number() })),
      layout: z.object({ objects: z.record(z.string(), z.object({ on: z.boolean() })) }),
      flag: z.string(),
      log: z.array(z.number()),
    }),
    command: z.discriminatedUnion('type', [
      z.object({ type: z.literal('move'), dx: z.number() }),
      z.object({ type: z.literal('toggle'), id: z.string() }),
      z.object({ type: z.literal('drop'), id: z.string() }),
      z.object({ type: z.literal('log'), n: z.number() }),
    ]),
    maxPlayers: 8,
    ...(tickRate !== undefined ? { tickRate, sendRate: 10 } : {}),
    initialState: (): Room => ({ avatars: {}, layout: { objects: { a: { on: false } } }, flag: 'a', log: [] }),
    onJoin(state, { player }) {
      state.avatars[player] = { x: 0, y: 0 }
    },
    onLeave(state, { player }) {
      delete state.avatars[player]
    },
    onCommand(state, command, { player }) {
      if (command.type === 'move') state.avatars[player]!.x += command.dx
      if (command.type === 'toggle') state.layout.objects[command.id] = { on: !state.layout.objects[command.id]?.on }
      if (command.type === 'drop') delete state.layout.objects[command.id]
      if (command.type === 'log') state.log = [...state.log.slice(-3), command.n]
    },
  })

const cleanups: Array<() => unknown> = []
afterEach(async () => {
  vi.useRealTimers()
  for (const fn of cleanups.splice(0).reverse()) await fn()
})

function node(o: { tickRate?: number; frames?: 'whole' | 'patch'; stats?: boolean } = {}) {
  const world = room(o.tickRate)
  const fragment = multiplayerContract(world)
  const contract = defineContract({ roles: { user: {} }, plugins: [fragment] })
  const loopback = createLoopbackTransport()
  const conns = new Map<string, string>()
  const kit = multiplayer({
    world,
    onlyWorld: null,
    authorize: () => true,
    frames: o.frames ?? 'patch',
    ...(o.stats ? { stats: true } : {}),
  })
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
    const wire: { d: unknown; bytes: number }[] = []
    const joins: number[] = []
    const client = createSuperLineClient(contract, {
      transport: loopback.client(),
      role: 'user',
      params: { user },
      validate: 'inbound',
      reconnectBaseMs: 5,
      reconnectMaxMs: 20,
      onValidationError: (e) => {
        throw e
      },
      plugins: [
        {
          name: 'wire',
          onClientSideEvent: (e) => {
            if (e.k !== 'frame') return
            if (e.dir === 'in' && e.f.t === 'evt' && e.f.e === 'mp.state') wire.push({ d: e.f.d, bytes: e.bytes })
            if (e.dir === 'out' && e.f.t === 'req' && e.f.m === 'mpJoin') joins.push(e.f.i)
          },
        },
      ],
    })
    cleanups.push(() => client.close())
    const mp = multiplayerClient(client, fragment)
    cleanups.push(() => mp.close())
    return { client, mp, wire, joins }
  }
  const serverState = async () => (await kit.worlds.get('w'))!.state
  const drop = (user: string) => srv.toConn(conns.get(user)!).close()
  const push = (user: string, frame: Record<string, unknown>) =>
    srv.toConn(conns.get(user)!).emit('mp.state', { world: 'w', tick: 0, acks: {}, ...frame } as never)
  return { kit, srv, fragment, connect, serverState, drop, push }
}

const fake = () => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })

describe('patch frames over the wire', () => {
  it('keeps every client equal to the server through many ticks and commands', async () => {
    fake()
    const n = node({ tickRate: 20 })
    const ann = await n.connect('ann').mp.join('w')
    const bob = await n.connect('bob').mp.join('w')
    const seen = new Map<number, unknown>()
    const mismatches: number[] = []
    ann.on('frame', (f) => seen.set(f.n!, f.state))
    bob.on('frame', (f) => {
      if (seen.has(f.n!) && JSON.stringify(seen.get(f.n!)) !== JSON.stringify(f.state)) mismatches.push(f.n!)
    })
    let r = 3
    const roll = (k: number) => ((r = (r * 1103515245 + 12345) % 2 ** 31) % k)
    const commands = [
      () => ({ type: 'move' as const, dx: roll(3) - 1 }),
      () => ({ type: 'toggle' as const, id: `o${roll(4)}` }),
      () => ({ type: 'drop' as const, id: `o${roll(4)}` }),
      () => ({ type: 'log' as const, n: roll(10) }),
    ]
    for (let i = 0; i < 200; i++) {
      void (roll(2) ? ann : bob).send(commands[roll(4)]!())
      await vi.advanceTimersByTimeAsync(25)
    }
    await vi.advanceTimersByTimeAsync(500)
    const server = await n.serverState()
    expect(ann.state).toEqual(server)
    expect(bob.state).toEqual(server)
    expect(mismatches).toEqual([])
    expect(seen.size).toBeGreaterThan(40)
  })

  it('sends patches on the wire with a counter that rises by one, and a whole state only in the join', async () => {
    const n = node()
    const a = n.connect('ann')
    const ann = await a.mp.join('w')
    const joined = ann.state
    await ann.send({ type: 'move', dx: 2 })
    await ann.send({ type: 'toggle', id: 'a' })
    await waitFor(() => ann.state.layout.objects.a!.on)
    const frames = a.wire.map((w) => w.d as { n: number; patch?: unknown; state?: unknown })
    expect(frames.every((f) => f.patch !== undefined && f.state === undefined)).toBe(true)
    const ns = frames.map((f) => f.n)
    expect(ns).toEqual(ns.map((_, i) => ns[0]! + i))
    expect(frames.at(-1)!.patch).toEqual({ layout: { objects: { a: { on: [true] } } } })
    expect(ann.state.layout.objects.a).toEqual({ on: true })
    expect(ann.state.avatars).toBe(ann.state.avatars)
    expect(joined.layout).not.toBe(ann.state.layout)
  })

  it('keeps the identity of subtrees a patch did not touch', async () => {
    const n = node()
    const ann = await n.connect('ann').mp.join('w')
    const before = ann.state
    await ann.send({ type: 'move', dx: 1 })
    await waitFor(() => ann.state.avatars.ann!.x === 1)
    expect(ann.state.layout).toBe(before.layout)
    expect(ann.state.log).toBe(before.log)
    expect(ann.state.avatars).not.toBe(before.avatars)
  })

  it('a value changed and changed back between two frames reaches a client that joined in between', async () => {
    fake()
    const n = node({ tickRate: 20 })
    const ann = await n.connect('ann').mp.join('w')
    await vi.advanceTimersByTimeAsync(100)
    await n.kit.worlds.run('w', (s) => {
      s.flag = 'b'
    })
    const bob = await n.connect('bob').mp.join('w')
    expect(bob.state.flag).toBe('b')
    await n.kit.worlds.run('w', (s) => {
      s.flag = 'a'
    })
    await vi.advanceTimersByTimeAsync(200)
    expect(bob.state.flag).toBe('a')
    expect(ann.state.flag).toBe('a')
    expect(bob.state).toEqual(await n.serverState())
  })

  it('a rejoin and a reconnect each get the whole state and stay in step', async () => {
    fake()
    const n = node({ tickRate: 20 })
    const ann = await n.connect('ann').mp.join('w')
    const b = n.connect('bob')
    let bob = await b.mp.join('w')
    void bob.send({ type: 'toggle', id: 'x' })
    await vi.advanceTimersByTimeAsync(200)
    await bob.leave()
    await vi.advanceTimersByTimeAsync(200)
    bob = await b.mp.join('w')
    expect(bob.state).toEqual(await n.serverState())

    n.drop('ann')
    void bob.send({ type: 'move', dx: 5 })
    await vi.advanceTimersByTimeAsync(300)
    expect(ann.closed).toBeUndefined()
    void ann.send({ type: 'drop', id: 'x' })
    await vi.advanceTimersByTimeAsync(300)
    const server = await n.serverState()
    expect(server.layout.objects).not.toHaveProperty('x')
    expect(ann.state).toEqual(server)
    expect(bob.state).toEqual(server)
  })

  it('a gap asks for the whole state once and ignores patches until it lands', async () => {
    const n = node()
    const a = n.connect('ann')
    const ann = await a.mp.join('w')
    const at = ann.state
    expect(a.joins).toHaveLength(1)
    n.push('ann', { n: 1000, patch: { flag: ['lost'] } })
    n.push('ann', { n: 1001, patch: { flag: ['lost'] } })
    n.push('ann', { n: 1003, patch: { flag: ['lost'] } })
    await n.kit.worlds.run('w', (s) => {
      s.flag = 'z'
    })
    await waitFor(() => ann.state.flag === 'z')
    expect(a.joins).toHaveLength(2)
    expect(ann.state).toEqual(await n.serverState())
    expect(ann.state.layout).toEqual(at.layout)
  })

  it('a stale patch, already covered by the whole state, is dropped without a resync', async () => {
    const n = node()
    const a = n.connect('ann')
    const ann = await a.mp.join('w')
    n.push('ann', { n: 0, patch: { flag: ['stale'] } })
    await n.kit.worlds.run('w', (s) => {
      s.flag = 'q'
    })
    await waitFor(() => ann.state.flag === 'q')
    expect(a.joins).toHaveLength(1)
  })

  it('reports the patch frame as frameBytes on both sides', async () => {
    const n = node({ stats: true })
    const a = n.connect('ann')
    const ann = await a.mp.join('w')
    await ann.send({ type: 'move', dx: 1 })
    await waitFor(() => ann.state.avatars.ann!.x === 1)
    const last = a.wire.at(-1)!
    expect((last.d as { patch?: unknown }).patch).toBeDefined()
    expect(ann.stats().frameBytes).toBe(last.bytes)
    expect((await n.kit.worlds.get('w'))!.stats!.frameBytes).toBe(last.bytes)
  })
})

describe('server stats', () => {
  for (const frames of ['whole', 'patch'] as const)
    it(`ride only in the clock reply, never in a ${frames} frame`, async () => {
      const n = node({ stats: true, frames, tickRate: 20 })
      const a = n.connect('ann')
      const ann = await a.mp.join('w')
      await ann.send({ type: 'move', dx: 1 })
      await waitFor(() => a.wire.length >= 3)
      const schema = n.fragment.fragment.shared.serverToClient['mp.state'].payload['~standard']
      for (const { d } of a.wire) {
        expect(d).not.toHaveProperty('stats')
        expect((await schema.validate(d)).issues).toBeUndefined()
      }
      await waitFor(() => ann.stats().server !== undefined)
      expect(ann.stats().server).toMatchObject({ seated: 1, away: 0 })
    })
})

describe('whole frames (the default)', () => {
  it('are on the wire exactly as before: no n, no patch', async () => {
    const n = node({ frames: 'whole' })
    const a = n.connect('ann')
    const ann = await a.mp.join('w')
    await ann.send({ type: 'move', dx: 1 })
    await waitFor(() => a.wire.length === 1)
    expect(a.wire.map((w) => JSON.stringify(w.d))).toEqual([
      '{"world":"w","tick":0,"acks":{"ann":1},"state":{"avatars":{"ann":{"x":1,"y":0}},"layout":{"objects":{"a":{"on":false}}},"flag":"a","log":[]}}',
    ])
    expect(ann.state.avatars.ann).toEqual({ x: 1, y: 0 })
  })
})
