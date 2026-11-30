import { SELF, env, evictDurableObject, runInDurableObject } from 'cloudflare:test'
import { afterEach, describe, expect, it } from 'vitest'
import { createSuperLineClient } from '@super-line/client'
import type { ClientTransport, RawConn } from '@super-line/core'
import type { StateFrame, WorldRow } from '@super-line/plugin-multiplayer'
import { multiplayerClient } from '@super-line/plugin-multiplayer/client'
import { waitFor } from '../packages/core/test/wait.js'
import { counterWorld, worldContract } from './app.js'

// A ticking world in a real Durable Object, evicted mid-game: the sockets hibernate, the next real message wakes a new
// instance, and the world comes back from its row with every surviving connection seated again.

const enc = new TextEncoder()
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** Dials the Worker (so `routeToNode` picks the object) and keeps the socket, so a test can send raw text on it. */
function workerTransport(world: string) {
  const sockets: WebSocket[] = []
  const transport: ClientTransport = {
    connect(params, hooks) {
      let ws: WebSocket | undefined
      const raw: RawConn = {
        get writable() {
          return ws?.readyState === WebSocket.OPEN
        },
        send: (bytes) => ws?.send(bytes),
        close: (code = 1000, reason) => ws?.close(code, reason),
        terminate: () => ws?.close(1011, 'terminated'),
        onMessage() {},
        onClose() {},
        onDrain() {},
      }
      SELF.fetch(`https://lane/mp/${encodeURIComponent(world)}?${new URLSearchParams(params)}`, {
        headers: { Upgrade: 'websocket' },
      }).then(
        (res) => {
          if (!res.webSocket) return hooks.onClose(1006)
          ws = res.webSocket
          ws.accept()
          sockets.push(ws)
          ws.addEventListener('message', (e) =>
            hooks.onMessage(typeof e.data === 'string' ? enc.encode(e.data) : new Uint8Array(e.data as ArrayBuffer)),
          )
          ws.addEventListener('close', (e) => hooks.onClose(e.code))
          hooks.onOpen()
        },
        () => hooks.onClose(1006),
      )
      return raw
    },
  }
  return { transport, sockets }
}

const clients: Array<{ close(): void }> = []
afterEach(() => {
  for (const c of clients.splice(0)) c.close()
})

type Frame = StateFrame<{ players: string[]; ticks: number; n: number }>

function connect(dial: string, user: string) {
  const { transport, sockets } = workerTransport(dial)
  const lifecycle: string[] = []
  const client = createSuperLineClient(worldContract, {
    transport,
    role: 'user',
    params: { user },
    onDisconnect: (code) => lifecycle.push(`disconnect:${code}`),
    onReconnect: () => lifecycle.push('reconnect'),
  })
  clients.push(client)
  const got = { frames: [] as Frame[], closed: [] as string[] }
  client.on('mp.state', (f) => got.frames.push(f as Frame))
  client.on('mp.closed', (e) => got.closed.push(e.reason))
  return Object.assign(client, {
    got,
    lifecycle,
    socket: () => sockets[0]!,
    mp: () => multiplayerClient(client, { world: counterWorld(() => {}) }),
  })
}

function world(prefix = 'world') {
  const name = `${prefix}-${crypto.randomUUID()}`
  const stub = env.WORLDS.getByName(name)
  const inside = <T>(fn: (state: DurableObjectState) => T) => runInDurableObject(stub, (_i, state) => fn(state))
  const boots = () => inside((s) => s.storage.sql.exec<{ name: string | null }>('SELECT name FROM mp_boots ORDER BY n').toArray().map((r) => r.name))
  const joins = () => inside((s) => s.storage.sql.exec<{ player: string }>('SELECT player FROM mp_joins').toArray().map((r) => r.player))
  const row = () =>
    inside((s) => s.storage.sql.exec<{ tick: number }>('SELECT tick FROM col_mpWorlds WHERE id = ?', name).toArray()[0] as Pick<WorldRow, 'tick'> | undefined)
  return { name, stub, boots, joins, row }
}

describe('a multiplayer world in a Durable Object', () => {
  it('a ticking world is not evicted: workerd refuses while its clock is pending', async () => {
    const w = world()
    const ann = connect(w.name, 'ann')
    await ann.mpJoin({ world: w.name })
    await expect(evictDurableObject(w.stub)).rejects.toThrow(/active references/)
    expect(await w.boots()).toEqual([w.name])
    expect((await ann.mpClock({ world: w.name })).epoch).toBe(ann.got.frames.at(-1)!.epoch)
  }, 60_000)

  it('a ticking world evicted mid-game reloads from its row: seats intact, no second onJoin, the clock from the saved tick', async () => {
    const w = world()
    const ann = connect(w.name, 'ann')
    const bob = connect(w.name, 'bob')
    await ann.mpJoin({ world: w.name })
    await bob.mpJoin({ world: w.name })
    await bob.mpCommand({ world: w.name, seq: 1, command: { add: 3 } })
    await sleep(1_600)

    expect(await w.stub.freeze()).toBeGreaterThan(0)
    const before = ann.got.frames.at(-1)!
    const saved = (await w.row())!
    await evictDurableObject(w.stub)
    const lostTicks = before.tick - saved.tick
    ann.got.frames.length = bob.got.frames.length = 0

    const clock = await ann.mpClock({ world: w.name }) // a real message: it is what wakes the object
    expect(clock.epoch).toBeDefined()
    expect(clock.epoch).not.toBe(before.epoch)

    await waitFor(() => bob.got.frames.length > 0)
    const first = bob.got.frames[0]!
    expect(first.tick).toBe(saved.tick)
    expect(first.epoch).toBe(clock.epoch)
    expect(first.state).toMatchObject({ players: ['ann', 'bob'], n: 3 })
    expect(lostTicks).toBeGreaterThanOrEqual(0)
    expect(lostTicks).toBeLessThanOrEqual(20) // one save interval at 20 ticks/s

    expect(await bob.mpCommand({ world: w.name, seq: 2, command: { add: 1 } })).toMatchObject({ applied: true })
    await waitFor(() => ann.got.frames.at(-1)?.state.n === 4)
    expect(ann.got.frames.at(-1)!.tick).toBeGreaterThan(saved.tick)
    expect(await w.joins()).toEqual(['ann', 'bob'])
    expect(await w.boots()).toEqual([w.name, w.name]) // ctx.id.name is set on a wake caused by a WebSocket message
    expect([...ann.lifecycle, ...bob.lifecycle, ...ann.got.closed, ...bob.got.closed]).toEqual([])
  })

  it('a world with no tick hibernates between commands and wakes with its seats, one frame, no onJoin', async () => {
    const w = world('still')
    const ann = connect(w.name, 'ann')
    const bob = connect(w.name, 'bob')
    await ann.mpJoin({ world: w.name })
    await bob.mpJoin({ world: w.name })
    await ann.mpCommand({ world: w.name, seq: 1, command: { add: 2 } })
    await waitFor(() => bob.got.frames.at(-1)?.state.n === 2)
    await evictDurableObject(w.stub)
    ann.got.frames.length = bob.got.frames.length = 0

    expect(await bob.mpCommand({ world: w.name, seq: 2, command: { add: 5 } })).toMatchObject({ applied: true })
    await waitFor(() => ann.got.frames.at(-1)?.state.n === 7)
    expect(ann.got.frames.map((f) => f.state.n)).toEqual([2, 7]) // the wake frame, then the command's
    expect(await w.joins()).toEqual(['ann', 'bob'])
    expect(await w.boots()).toEqual([w.name, w.name])
    expect([...ann.lifecycle, ...bob.lifecycle, ...ann.got.closed, ...bob.got.closed]).toEqual([])
  })

  it('the platform answers {"t":"ping"} without waking the object; mpClock reaches it', async () => {
    const w = world('still')
    const ann = connect(w.name, 'ann')
    await ann.mpJoin({ world: w.name })
    await evictDurableObject(w.stub)

    const pong = new Promise<string>((resolve) =>
      ann.socket().addEventListener('message', (e) => resolve(String(e.data)), { once: true }),
    )
    ann.socket().send('{"t":"ping"}')
    expect(await pong).toBe('{"t":"pong"}')
    await expect(evictDurableObject(w.stub)).rejects.toThrow() // still asleep: nothing reached it

    await ann.mpClock({ world: w.name })
    await evictDurableObject(w.stub) // running again: the clock request woke it
    expect(await w.boots()).toEqual([w.name, w.name, w.name])
  })

  it('reaches one object per world name and refuses a join naming another world', async () => {
    const a = world()
    const b = world()
    const ann = connect(a.name, 'ann')
    const bob = connect(a.name, 'bob')
    const cat = connect(b.name, 'cat')
    await ann.mpJoin({ world: a.name })
    expect((await bob.mpJoin({ world: a.name })).frame.state.players).toEqual(['ann', 'bob'])
    expect((await cat.mpJoin({ world: b.name })).frame.state.players).toEqual(['cat'])

    await expect(cat.mpJoin({ world: a.name })).rejects.toMatchObject({ code: 'WRONG_WORLD' })
    expect(await a.joins()).toEqual(['ann', 'bob'])
    expect(await b.joins()).toEqual(['cat'])
    expect(await a.boots()).toEqual([a.name])
  })

  it('patch frames survive an eviction mid-game: a whole frame after the wake, then every client in step', async () => {
    const w = world('patch')
    const annClient = connect(w.name, 'ann')
    const bobClient = connect(w.name, 'bob')
    const ann = await annClient.mp().join(w.name)
    const bob = await bobClient.mp().join(w.name)
    await bob.send({ add: 3 })
    await sleep(1_600)
    expect(annClient.got.frames.at(-1)).toHaveProperty('patch')

    expect(await w.stub.freeze()).toBeGreaterThan(0)
    await evictDurableObject(w.stub)
    annClient.got.frames.length = 0

    await annClient.mpClock({ world: w.name })
    await waitFor(() => annClient.got.frames.length > 0)
    expect(annClient.got.frames[0]).toHaveProperty('state')
    expect(await bob.send({ add: 1 })).toMatchObject({ applied: true })
    await waitFor(() => ann.state.n === 4 && bob.state.n === 4)
    await waitFor(() => annClient.got.frames.length > 3)
    expect(annClient.got.frames.slice(1).every((f) => 'patch' in f)).toBe(true)
    await waitFor(() => JSON.stringify(ann.state) === JSON.stringify(bob.state))
    expect(ann.state.players).toEqual(['ann', 'bob'])
    expect(await w.joins()).toEqual(['ann', 'bob'])
    expect([...annClient.lifecycle, ...bobClient.lifecycle, ...annClient.got.closed, ...bobClient.got.closed]).toEqual([])
  })
})
