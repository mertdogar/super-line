import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineContract } from '@super-line/core'
import { createSuperLineClient } from '@super-line/client'
import { createSuperLineServer } from '@super-line/server'
import { createLoopbackTransport } from '@super-line/transport-loopback'
import { memoryCollections } from '@super-line/collections-memory'
import { multiplayerContract } from '@super-line/plugin-multiplayer'
import { multiplayer } from '@super-line/plugin-multiplayer/server'
import { decodeBody, encodeBody } from '../src/body.js'
import { releaseSim } from '../src/sim.js'
import { admit, kartWorld, seed, worldId } from '../src/world.js'
import type { State } from '../src/world.js'

const contract = defineContract({ roles: { user: {} }, plugins: [multiplayerContract(kartWorld)] })

const cleanups: Array<() => unknown> = []
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })
})
afterEach(async () => {
  vi.useRealTimers()
  for (const fn of cleanups.splice(0).reverse()) await fn()
})

function node() {
  const loopback = createLoopbackTransport()
  const kit = multiplayer({
    world: kartWorld,
    onlyWorld: null,
    initialState: seed,
    authorize: async ({ world, player }) => {
      await admit(world)
      return { profile: { name: player } }
    },
  })
  const srv = createSuperLineServer(contract, {
    transports: [loopback.server],
    collections: memoryCollections(),
    authenticate: (h) => ({ role: 'user' as const, ctx: { user: h.query.user ?? 'anon' } }),
    identify: (conn) => (conn.ctx as { user: string }).user,
    plugins: [kit.plugin],
  })
  cleanups.push(() => srv.close())
  const connect = (user: string) => {
    const client = createSuperLineClient(contract, { transport: loopback.client(), role: 'user', params: { user } })
    cleanups.push(() => client.close())
    return client
  }
  const state = async (id: string): Promise<State> => structuredClone((await kit.worlds.get(id))!.state)
  return { kit, connect, state }
}

const nextTick = () => vi.advanceTimersByTimeAsync(Math.ceil(1000 / 30))

describe('joining', () => {
  it('refuses a world whose track hash this server does not have', async () => {
    const n = node()
    const wrong = worldId('race', '0'.repeat(64))
    await expect(n.connect('ann').mpJoin({ world: wrong })).rejects.toMatchObject({ code: 'TRACK_MISMATCH' })
    expect(await n.kit.worlds.get(wrong)).toBeUndefined()
    await expect(n.connect('bob').mpJoin({ world: 'race' })).rejects.toMatchObject({ code: 'TRACK_MISMATCH' })
  })

  it('seats a kart on the grid of a world with the right hash', async () => {
    const n = node()
    const id = worldId('race')
    cleanups.push(() => releaseSim(id))
    const joined = await n.connect('ann').mpJoin({ world: id })
    expect(Object.keys(joined.frame.state.karts)).toEqual(['0'])
    expect(joined.frame.state.seats).toEqual({ ann: 0 })
    expect(joined.frame.state.karts['0']).toMatchObject({ name: 'ann', lap: 0, next: 0, place: 0 })
  })
})

describe('seats', () => {
  it('a player who rejoins within the grace period keeps their seat and kart', async () => {
    const n = node()
    const id = worldId('grace')
    cleanups.push(() => releaseSim(id))
    await n.connect('ann').mpJoin({ world: id })
    const bob = n.connect('bob')
    await bob.mpJoin({ world: id })
    await nextTick()
    bob.close()
    await nextTick()
    const back = await n.connect('bob').mpJoin({ world: id })
    expect(back.frame.state.seats).toEqual({ ann: 0, bob: 1 })
    expect(back.frame.state.karts['1']!.name).toBe('bob')
  })
})

describe('commands and the JSON', () => {
  it('a rejected command leaves every body unchanged', async () => {
    const n = node()
    const id = worldId('reject')
    cleanups.push(() => releaseSim(id))
    const ann = n.connect('ann')
    await ann.mpJoin({ world: id })
    for (let i = 0; i < 10; i++) await nextTick()
    await n.kit.worlds.run(id, (s) => {
      s.karts['0']!.place = 1
    })
    const before = await n.state(id)
    const answer = await ann.mpCommand({ world: id, seq: 1, command: { steer: 1, throttle: 1, brake: 0 } })
    expect(answer).toMatchObject({ applied: false, code: 'FINISHED' })
    expect(await n.state(id)).toEqual(before)
  })

  it('an applied command writes only the input', async () => {
    const n = node()
    const id = worldId('apply')
    cleanups.push(() => releaseSim(id))
    const ann = n.connect('ann')
    await ann.mpJoin({ world: id })
    await nextTick()
    const before = await n.state(id)
    const answer = await ann.mpCommand({ world: id, seq: 1, command: { steer: 0.333, throttle: 1, brake: 0 } })
    expect(answer).toMatchObject({ applied: true })
    const after = await n.state(id)
    expect(after.karts['0']!.input).toEqual({ steer: 0.33, throttle: 1, brake: 0 })
    expect({ ...after.karts['0'], input: null }).toEqual({ ...before.karts['0'], input: null })
    expect(after.props).toEqual(before.props)
  })

  it('a body changed by worlds.run is taken over by the simulation on the next tick', async () => {
    const n = node()
    const id = worldId('run')
    cleanups.push(() => releaseSim(id))
    await n.connect('ann').mpJoin({ world: id })
    for (let i = 0; i < 30; i++) await nextTick()
    const settled = decodeBody((await n.state(id)).karts['0']!.body)
    const target: [number, number, number] = [settled.position[0], settled.position[1], settled.position[2] + 15]
    await n.kit.worlds.run(id, (s) => {
      s.karts['0']!.body = encodeBody({ ...settled, position: target })
    })
    await nextTick()
    const now = decodeBody((await n.state(id)).karts['0']!.body).position
    expect(Math.hypot(now[0] - target[0], now[1] - target[1], now[2] - target[2])).toBeLessThan(0.01)
  })
})
