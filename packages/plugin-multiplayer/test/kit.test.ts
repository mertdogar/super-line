import { afterEach, describe, expect, it } from 'vitest'
import * as z from 'zod'
import { defineContract } from '@super-line/core'
import { createSuperLineServer } from '@super-line/server'
import { createSuperLineClient } from '@super-line/client'
import { createLoopbackTransport } from '@super-line/transport-loopback'
import { memoryCollections } from '@super-line/collections-memory'
import { defineWorld, multiplayerContract, reject, type StateFrame } from '../src/index.js'
import { multiplayer, type MultiplayerServerOptions } from '../src/server.js'
import { multiplayerClient } from '../src/client.js'
import { waitFor } from '../../core/test/wait.js'

type State = { players: string[]; n: number; seed: string }

const world = defineWorld({
  state: z.object({ players: z.array(z.string()), n: z.number(), seed: z.string() }),
  command: z.object({ add: z.number() }),
  message: z.object({ text: z.string() }),
  maxPlayers: 4,
  initialState: (): State => ({ players: [], n: 0, seed: 'default' }),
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

let calls = { join: [] as string[], leave: [] as string[] }

const cleanups: Array<() => unknown> = []
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn()
})

type Extra = Partial<Pick<MultiplayerServerOptions<typeof world, unknown>, 'initialState' | 'seatGraceMs'>>

function node(extra: Extra = {}) {
  calls = { join: [], leave: [] }
  const store = memoryCollections()
  const loopback = createLoopbackTransport()
  const boot = () => {
    const kit = multiplayer({ world, onlyWorld: null, authorize: () => true, ...extra })
    const srv = createSuperLineServer(contract, {
      transports: [loopback.server],
      collections: store,
      authenticate: (h) => ({ role: 'user' as const, ctx: { user: h.query.user ?? 'anon' } }),
      identify: (conn) => (conn.ctx as { user: string }).user,
      plugins: [kit.plugin],
    })
    cleanups.push(() => srv.close())
    return { kit, srv }
  }
  let current = boot()
  const restart = async () => {
    await current.srv.close()
    current = boot()
    return current.kit
  }
  const connect = (user: string) => {
    const closes: number[] = []
    const client = createSuperLineClient(contract, {
      transport: loopback.client(),
      role: 'user',
      params: { user },
      reconnectBaseMs: 5,
      reconnectMaxMs: 20,
      onDisconnect: (code) => closes.push(code),
    })
    cleanups.push(() => client.close())
    const got = { frames: [] as StateFrame<State>[], seats: [] as string[], messages: [] as string[] }
    client.on('mp.state', (f) => got.frames.push(f as StateFrame<State>))
    client.on('mp.seat', (e) => got.seats.push(`${e.player} ${e.change}`))
    client.on('mp.message', (e) => got.messages.push(e.message.text))
    return Object.assign(client, { got, closes })
  }
  return { kit: () => current.kit, srv: () => current.srv, restart, connect }
}

describe('initialState option', () => {
  it('seeds a new world from the world id, once', async () => {
    const seeds: string[] = []
    const n = node({
      initialState: async (id) => {
        seeds.push(id)
        return { players: [], n: 10, seed: id }
      },
    })
    const joined = await n.connect('ann').mpJoin({ world: 'w' })
    expect(joined.frame.state).toEqual({ players: ['ann'], n: 10, seed: 'w' })
    await n.connect('bob').mpJoin({ world: 'w' })
    expect(seeds).toEqual(['w'])
  })

  it('is not run again for a world loaded from its row', async () => {
    const seeds: string[] = []
    const n = node({ initialState: (id) => (seeds.push(id), { players: [], n: 1, seed: id }) })
    const ann = n.connect('ann')
    await ann.mpJoin({ world: 'w' })
    await n.restart()
    const bob = await n.connect('bob').mpJoin({ world: 'w' })
    expect(bob.frame.state).toMatchObject({ n: 1, seed: 'w' })
    expect(seeds).toEqual(['w'])
  })

  it('a throw fails the join and makes no world and no row; the next join seeds again', async () => {
    let fail = true
    const n = node({
      initialState: () => {
        if (fail) throw new Error('backend down')
        return { players: [], n: 2, seed: 'ok' }
      },
    })
    await expect(n.connect('ann').mpJoin({ world: 'w' })).rejects.toBeDefined()
    expect(await n.kit().worlds.get('w')).toBeUndefined()
    expect(await n.srv().collection('mpWorlds').read('w')).toBeUndefined()
    fail = false
    const joined = await n.connect('ann').mpJoin({ world: 'w' })
    expect(joined.frame.state).toEqual({ players: ['ann'], n: 2, seed: 'ok' })
  })

  it('concurrent first joins share one call', async () => {
    let runs = 0
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    const n = node({
      initialState: async () => {
        runs++
        await gate
        return { players: [], n: 0, seed: 'shared' }
      },
    })
    const joins = Promise.all(['ann', 'bob', 'cat'].map((u) => n.connect(u).mpJoin({ world: 'w' })))
    await waitFor(() => runs > 0)
    release()
    const results = await joins
    expect(runs).toBe(1)
    expect(results.at(-1)!.frame.state.players.slice().sort()).toEqual(['ann', 'bob', 'cat'])
  })

  it('an invalid result fails the join with STATE_INVALID', async () => {
    const n = node({ initialState: () => ({ players: [], n: 'x', seed: 's' }) as unknown as State })
    await expect(n.connect('ann').mpJoin({ world: 'w' })).rejects.toMatchObject({ code: 'STATE_INVALID' })
    const m = node({ initialState: () => ({ players: [], n: 1, seed: 's', when: new Date() }) as unknown as State })
    await expect(m.connect('ann').mpJoin({ world: 'w' })).rejects.toMatchObject({ code: 'STATE_INVALID' })
    expect(await m.kit().worlds.get('w')).toBeUndefined()
  })

  it('seeds again after worlds.delete', async () => {
    let k = 0
    const n = node({ initialState: () => ({ players: [], n: ++k, seed: 's' }) })
    await n.connect('ann').mpJoin({ world: 'w' })
    expect(await n.kit().worlds.delete('w')).toBe(true)
    const again = await n.connect('bob').mpJoin({ world: 'w' })
    expect(again.frame.state).toEqual({ players: ['bob'], n: 2, seed: 's' })
  })
})

describe('worlds.run', () => {
  it('applies the change, frames it, saves it and sends its messages', async () => {
    const n = node()
    const ann = n.connect('ann')
    await ann.mpJoin({ world: 'w' })
    expect(
      await n.kit().worlds.run('w', (s, ctx) => {
        s.n = 42
        ctx.broadcast({ text: `players ${ctx.players.join()}` })
      }),
    ).toBe(true)
    await waitFor(() => ann.got.frames.at(-1)?.state.n === 42)
    expect(ann.got.messages).toEqual(['players ann'])
    expect(await n.srv().collection('mpWorlds').read('w')).toMatchObject({ state: { n: 42 } })
  })

  it('a throw leaves the state untouched, sends nothing and rethrows', async () => {
    const n = node()
    const ann = n.connect('ann')
    await ann.mpJoin({ world: 'w' })
    await new Promise((r) => setTimeout(r, 10))
    const frames = ann.got.frames.length
    await expect(
      n.kit().worlds.run('w', (s, ctx) => {
        s.n = 99
        ctx.broadcast({ text: 'never' })
        reject('NO', 'not today')
      }),
    ).rejects.toMatchObject({ code: 'NO', reason: 'not today' })
    await expect(n.kit().worlds.run('w', () => {
      throw new Error('boom')
    })).rejects.toThrow('boom')
    await new Promise((r) => setTimeout(r, 10))
    expect((await n.kit().worlds.get('w'))!.state.n).toBe(0)
    expect(ann.got.frames).toHaveLength(frames)
    expect(ann.got.messages).toEqual([])
  })

  it('resolves false for a world that does not exist, and creates none', async () => {
    const n = node()
    expect(await n.kit().worlds.run('nope', (s) => void (s.n = 1))).toBe(false)
    expect(await n.kit().worlds.get('nope')).toBeUndefined()
  })

  it('works on a world loaded from its row', async () => {
    const n = node()
    await n.connect('ann').mpJoin({ world: 'w' })
    const kit = await n.restart()
    expect(await kit.worlds.run('w', (s) => void (s.n += 5))).toBe(true)
    expect(await n.srv().collection('mpWorlds').read('w')).toMatchObject({ state: { n: 5 } })
    const bob = await n.connect('bob').mpJoin({ world: 'w' })
    expect(bob.frame.state).toEqual({ players: ['ann', 'bob'], n: 5, seed: 'default' })
  })
})

describe('worlds.removeSeat', () => {
  it('ends a held seat: onLeave, left for the others, removed with the detail for the player, socket open', async () => {
    const n = node()
    const ann = n.connect('ann')
    const bobClient = n.connect('bob')
    await ann.mpJoin({ world: 'w' })
    const bob = await multiplayerClient(bobClient, fragment).join('w')
    const closed: unknown[] = []
    bob.on('closed', (e) => closed.push(e))

    expect(await n.kit().worlds.removeSeat('w', 'bob', { reason: 'kicked by host' })).toBe(true)
    await waitFor(() => closed.length === 1)
    expect(closed).toEqual([{ reason: 'removed', detail: 'kicked by host' }])
    expect(bob.closed).toBe('removed')
    expect(calls.leave).toEqual(['bob'])
    await waitFor(() => ann.got.seats.includes('bob left'))
    expect((await n.kit().worlds.get('w'))!.state.players).toEqual(['ann'])

    const framesBefore = bobClient.got.frames.length
    await n.kit().worlds.run('w', (s) => void (s.n = 3))
    await waitFor(() => ann.got.frames.at(-1)?.state.n === 3)
    expect(bobClient.got.frames).toHaveLength(framesBefore)
    expect(bobClient.connected).toBe(true)
    expect(bobClient.closes).toEqual([])
    await new Promise((r) => setTimeout(r, 30))
    expect(calls.join).toEqual(['ann', 'bob'])
    await expect(bobClient.mpCommand({ world: 'w', seq: 1, command: { add: 1 } })).rejects.toMatchObject({ code: 'NOT_SEATED' })
  })

  it('ends an away seat before its grace runs out', async () => {
    const n = node({ seatGraceMs: 60_000 })
    const ann = n.connect('ann')
    const bob = n.connect('bob')
    await ann.mpJoin({ world: 'w' })
    await bob.mpJoin({ world: 'w' })
    bob.close()
    await waitFor(() => ann.got.seats.includes('bob dropped'))
    expect(await n.kit().worlds.removeSeat('w', 'bob')).toBe(true)
    expect(calls.leave).toEqual(['bob'])
    await waitFor(() => ann.got.seats.includes('bob left'))
    expect((await n.kit().worlds.get('w'))!.seats.map((s) => s.player)).toEqual(['ann'])
  })

  it('resolves false for an unknown world or seat', async () => {
    const n = node()
    await n.connect('ann').mpJoin({ world: 'w' })
    expect(await n.kit().worlds.removeSeat('nope', 'ann')).toBe(false)
    expect(await n.kit().worlds.removeSeat('w', 'zed')).toBe(false)
    expect(calls.leave).toEqual([])
  })
})
