import { afterEach, describe, expect, it } from 'vitest'
import * as z from 'zod'
import { WebSocket } from 'ws'
import { defineContract, SuperLineError, type TapEvent } from '@super-line/core'
import { MemoryBus, createInMemoryAdapter } from '@super-line/server'
import { createHarness, tick, waitFor } from './harness.js'

const contract = defineContract({
  shared: {
    clientToServer: { hello: { input: z.object({}), output: z.object({ ok: z.boolean() }) } },
    serverToClient: {
      confirm: { input: z.object({ q: z.string() }), output: z.object({ ok: z.boolean() }) },
    },
  },
  roles: { user: {} },
})

function auth(h: { query: Record<string, string> }) {
  return { role: 'user' as const, ctx: { userId: h.query.uid ?? 'anon' } }
}
const identify = (conn: { ctx: unknown }) => (conn.ctx as { userId: string }).userId

const h = createHarness()
afterEach(() => h.dispose())

async function server(adapter?: ReturnType<typeof createInMemoryAdapter>) {
  const n = await h.server(contract, { authenticate: auth, identify, ...(adapter ? { adapter } : {}) })
  n.srv.implement({ shared: { hello: async () => ({ ok: true }) }, user: {} })
  return n
}

describe('server→client request (slice 6)', () => {
  it('requests a client and resolves with typed output', async () => {
    const { srv, url } = await server()
    const client = h.client(contract, { url, role: 'user', params: { uid: 'u1' } })
    client.implement({ confirm: async ({ q }) => ({ ok: q === 'ready?' }) })
    await client.hello({})
    await waitFor(() => srv.local.connections.length === 1)
    const id = srv.local.connections[0]!.id

    expect(await srv.toConn(id).request('confirm', { q: 'ready?' })).toEqual({ ok: true })
    expect(await srv.toConn(id).request('confirm', { q: 'nope' })).toEqual({ ok: false })
  })

  it('relays a typed SuperLineError thrown by the client handler', async () => {
    const { srv, url } = await server()
    const client = h.client(contract, { url, role: 'user', params: { uid: 'u1' } })
    client.implement({
      confirm: async () => {
        throw new SuperLineError('FORBIDDEN', 'no', { why: 'x' })
      },
    })
    await client.hello({})
    await waitFor(() => srv.local.connections.length === 1)
    const id = srv.local.connections[0]!.id

    await expect(srv.toConn(id).request('confirm', { q: 'x' })).rejects.toMatchObject({
      code: 'FORBIDDEN',
      data: { why: 'x' },
    })
  })

  it('times out when the client never answers', async () => {
    const { srv, url } = await server()
    const client = h.client(contract, { url, role: 'user', params: { uid: 'u1' } })
    client.implement({ confirm: () => new Promise(() => {}) }) // never resolves
    await client.hello({})
    await waitFor(() => srv.local.connections.length === 1)
    const id = srv.local.connections[0]!.id

    await expect(
      srv.toConn(id).request('confirm', { q: 'x' }, { timeout: 150 }),
    ).rejects.toMatchObject({ code: 'TIMEOUT' })
  })

  it('rejects with TIMEOUT when no live node owns the connection id', async () => {
    const { srv } = await server()
    await expect(
      srv.toConn('ghost').request('confirm', { q: 'x' }, { timeout: 200 }),
    ).rejects.toMatchObject({ code: 'TIMEOUT' })
  })

  it('routes a request to a client held by another node', async () => {
    const bus = new MemoryBus()
    const n1 = await server(createInMemoryAdapter(bus))
    const n2 = await server(createInMemoryAdapter(bus))
    const client = h.client(contract, { url: n1.url, role: 'user', params: { uid: 'u1' } })
    client.implement({ confirm: async ({ q }) => ({ ok: q === 'go' }) })
    await client.hello({})
    await waitFor(() => n1.srv.local.connections.length === 1)
    const id = n1.srv.local.connections[0]!.id

    expect(await n2.srv.toConn(id).request('confirm', { q: 'go' })).toEqual({ ok: true })
  })
})

describe('who may answer a server→client request', () => {
  // A raw socket, so it can send replies the client library never would.
  async function connectRaw(url: string) {
    const ws = new WebSocket(url)
    const received: Array<{ t: string; i?: number }> = []
    ws.on('message', (data) => received.push(JSON.parse(String(data))))
    await new Promise<void>((resolve, reject) => ws.on('open', () => resolve()).on('error', reject))
    const send = (frame: object): void => ws.send(JSON.stringify(frame))
    const settled = async (): Promise<void> => {
      const pongs = received.filter((frame) => frame.t === 'pong').length
      send({ t: 'ping' })
      await waitFor(() => received.filter((frame) => frame.t === 'pong').length > pongs)
    }
    return { ws, received, send, settled }
  }

  it.each([['its own node', false], ['another node', true]])(
    'ignores a reply from a connection that was not asked, for a request from %s',
    async (_name, remote) => {
      const bus = new MemoryBus()
      const owner = await server(createInMemoryAdapter(bus))
      const origin = remote ? await server(createInMemoryAdapter(bus)) : owner
      const asked = await connectRaw(owner.url)
      await waitFor(() => owner.srv.local.connections.length === 1)
      const askedId = owner.srv.local.connections[0]!.id
      const forger = await connectRaw(owner.url)

      let answer: unknown
      const request = origin.srv
        .toConn(askedId)
        .request('confirm', { q: 'pay?' })
        .then((reply) => (answer = reply), (error) => (answer = error))
      await waitFor(() => asked.received.some((frame) => frame.t === 'sreq'))
      const { i } = asked.received.find((frame) => frame.t === 'sreq')!

      forger.send({ t: 'sres', i, d: { ok: false } })
      forger.send({ t: 'serr', i, code: 'FORBIDDEN', m: 'forged' })
      await forger.settled()
      expect(answer).toBeUndefined()

      asked.send({ t: 'sres', i, d: { ok: true } })
      await request
      expect(answer).toEqual({ ok: true })
      asked.ws.close()
      forger.ws.close()
    },
  )

  it('forgets a request that timed out', async () => {
    const replies: TapEvent[] = []
    const { srv, url } = await h.server(contract, {
      authenticate: auth,
      plugins: [{ name: 'tap', onEvent: (event) => void (event.type === 'msg.serverReply' && replies.push(event)) }],
    })
    srv.implement({ shared: { hello: async () => ({ ok: true }) }, user: {} })
    const asked = await connectRaw(url)
    await waitFor(() => srv.local.connections.length === 1)
    const target = srv.toConn(srv.local.connections[0]!.id)

    await expect(target.request('confirm', { q: 'one' }, { timeout: 20 })).rejects.toMatchObject({ code: 'TIMEOUT' })
    await tick(20) // a timer may fire a millisecond before its deadline
    const second = target.request('confirm', { q: 'two' })
    await waitFor(() => asked.received.filter((frame) => frame.t === 'sreq').length === 2)
    const [first, last] = asked.received.filter((frame) => frame.t === 'sreq')
    asked.send({ t: 'sres', i: first!.i, d: { ok: true } })
    asked.send({ t: 'sres', i: last!.i, d: { ok: true } })
    expect(await second).toEqual({ ok: true })
    expect(replies).toHaveLength(1)
    asked.ws.close()
  })
})
