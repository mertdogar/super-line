import { afterEach, describe, expect, it, vi } from 'vitest'
import * as z from 'zod'
import { defineContract, defineContractPlugin, INSPECTOR_SUBPROTOCOL, SuperLineError } from '@super-line/core'
import type { CollectionInfo, InspectedContract, Schema, TapEvent } from '@super-line/core'
import { MemoryBus, createInMemoryAdapter, type SuperLinePlugin } from '@super-line/server'
import { authContract } from '@super-line/plugin-auth'
import { chatContract } from '@super-line/plugin-chat'
import { inspector } from '@super-line/plugin-inspector'
import { memoryCollections } from '@super-line/collections-memory'
import { connectInspector, createHarness, tick, waitFor } from './harness.js'

const contract = defineContract({
  roles: {
    user: { clientToServer: { ping: { input: z.void(), output: z.number() } } },
    agent: {},
  },
})

function authenticate(h: { query: Record<string, string> }) {
  const role = h.query.role as 'user' | 'agent'
  return { role, ctx: { role } }
}

const h = createHarness()
afterEach(() => h.dispose())

describe('inspector connection (slice 2)', () => {
  it('echoes the reserved subprotocol and bypasses authenticate', async () => {
    let authCalls = 0
    const { url } = await h.server(contract, {
      authenticate: (req) => {
        authCalls++
        return authenticate(req)
      },
      plugins: [inspector()],
    })
    const insp = await connectInspector(url)
    expect(insp.protocol).toBe(INSPECTOR_SUBPROTOCOL)
    expect(authCalls).toBe(0)
    insp.close()
  })

  it('serves getNode / listConnections / getTopology, excluding itself', async () => {
    const { srv, url } = await h.server(contract, { authenticate, plugins: [inspector()] })
    srv.implement({ user: { ping: async () => 1 }, agent: {} })

    const u1 = h.client(contract, { url, role: 'user' })
    const u2 = h.client(contract, { url, role: 'user' })
    await Promise.all([u1.ping(), u2.ping()])
    await waitFor(() => srv.local.connections.length === 2)

    const insp = await connectInspector(url)

    const node = (await insp.request('getNode')) as {
      nodeId: string
      nodeName: string
      rooms: string[]
      topics: string[]
    }
    expect(node.nodeId).toBe(srv.nodeId)
    expect(node.nodeName).toBe(srv.nodeName)
    expect(node.nodeName).toBe(srv.nodeId.slice(0, 8)) // default: short slice of nodeId
    expect(node.rooms).toEqual([])
    expect(node.topics).toEqual([])

    const conns = (await insp.request('listConnections')) as Array<{ role: string }>
    expect(conns).toHaveLength(2) // the inspector itself is excluded from presence
    expect(conns.every((cn) => cn.role === 'user')).toBe(true)

    const topo = (await insp.request('getTopology')) as Array<{ nodeId: string; nodeName: string; connections: number }>
    expect(topo).toHaveLength(1)
    expect(topo[0]?.nodeId).toBe(srv.nodeId)
    expect(topo[0]?.connections).toBe(2) // inspector not counted

    // observer-invisible in the server's own local view too
    expect(srv.local.connections).toHaveLength(2)

    insp.close()
  })

  it('surfaces a friendly nodeName through getNode / getTopology / listConnections', async () => {
    const { srv, url } = await h.server(contract, { authenticate, plugins: [inspector()], nodeName: 'node-A' })
    srv.implement({ user: { ping: async () => 1 }, agent: {} })
    expect(srv.nodeName).toBe('node-A')

    const u = h.client(contract, { url, role: 'user' })
    await u.ping()
    await waitFor(() => srv.local.connections.length === 1)

    const insp = await connectInspector(url)
    const node = (await insp.request('getNode')) as { nodeName: string }
    expect(node.nodeName).toBe('node-A')
    const topo = (await insp.request('getTopology')) as Array<{ nodeName: string }>
    expect(topo[0]?.nodeName).toBe('node-A')
    const conns = (await insp.request('listConnections')) as Array<{ nodeName: string }>
    expect(conns[0]?.nodeName).toBe('node-A')
    insp.close()
  })

  it('returns NOT_FOUND for an unknown inspector method', async () => {
    const { url } = await h.server(contract, { authenticate, plugins: [inspector()] })
    const insp = await connectInspector(url)
    await expect(insp.request('bogus')).rejects.toThrow('NOT_FOUND')
    insp.close()
  })

  it('rejects the inspector handshake when disabled', async () => {
    const { url } = await h.server(contract, { authenticate }) // inspector off
    // the server doesn't echo the reserved subprotocol, so the ws client fails the handshake
    await expect(connectInspector(url)).rejects.toThrow(/subprotocol/i)
  })
})

// a Standard Schema with an unknown vendor: no converter exists -> structure-only for that message
const mystery = {
  '~standard': { version: 1, vendor: 'mystery', validate: (value: unknown) => ({ value }) },
} as unknown as Schema

const richContract = defineContract({
  roles: {
    user: {
      clientToServer: {
        say: { input: z.object({ text: z.string() }), output: z.object({ id: z.string() }) },
        raw: { input: mystery, output: mystery },
      },
      serverToClient: {
        feed: { payload: z.object({ n: z.number() }), subscribe: true },
      },
    },
  },
})

// `billing` ships both halves (fragment + server plugin); `analytics` ships only a fragment.
const billingFragment = defineContractPlugin('billing', {
  collections: { invoices: { schema: z.object({ id: z.string() }), key: 'id' } },
  shared: { clientToServer: { charge: { input: z.void(), output: z.void() } } },
  roles: { user: { clientToServer: { refund: { input: z.void(), output: z.void() } } } },
})
const analyticsFragment = defineContractPlugin('analytics', {
  collections: { events: { schema: z.object({ id: z.string() }), key: 'id' } },
})
const pluginContract = defineContract({
  roles: { user: { clientToServer: { say: { input: z.void(), output: z.void() } } } },
  plugins: [billingFragment, analyticsFragment],
})

const chatOnlyContract = defineContract({ roles: { user: {} }, plugins: [authContract(), chatContract()] })

describe('inspector getContract (slice 3)', () => {
  it('returns structure + best-effort JSON Schema, falling back to structure-only per message', async () => {
    const { url } = await h.server(richContract, {
      authenticate: () => ({ role: 'user' as const, ctx: {} }),
      plugins: [inspector()],
    })
    const insp = await connectInspector(url)
    const got = (await insp.request('getContract')) as InspectedContract

    const cts = got.roles.user?.clientToServer ?? []
    const say = cts.find((m) => m.name === 'say')
    expect(say?.flavor).toBe('request')
    const sayInput = say?.input as { type?: string; properties?: Record<string, unknown> } | undefined
    expect(sayInput?.type).toBe('object') // zod -> JSON Schema
    expect(sayInput?.properties?.text).toBeDefined()
    expect(say?.output).toMatchObject({ type: 'object' })

    const raw = cts.find((m) => m.name === 'raw')
    expect(raw?.flavor).toBe('request')
    expect(raw?.input).toBeUndefined() // unknown vendor -> structure only
    expect(raw?.output).toBeUndefined()

    const feed = (got.roles.user?.serverToClient ?? []).find((m) => m.name === 'feed')
    expect(feed?.flavor).toBe('topic')
    expect(feed?.payload).toMatchObject({ type: 'object' })

    insp.close()
  })

  it('describes entries behind a transform, and tells no value from an unavailable schema', async () => {
    const { url } = await h.server(chatOnlyContract, {
      authenticate: () => ({ role: 'user' as const, ctx: {} }),
      collections: memoryCollections(),
      plugins: [inspector()],
    })
    const insp = await connectInspector(url)
    const { shared } = (await insp.request('getContract')) as InspectedContract
    const entry = (name: string) => shared.clientToServer.find((m) => m.name === name)

    expect(entry('sendMessage')?.input).toMatchObject({ properties: { content: { type: 'string' } } })
    expect(entry('sendMessage')?.output).toMatchObject({ properties: { content: { type: 'string' } } })
    expect(entry('whoami')?.input).toEqual({ not: {}, tsType: 'void' })
    expect(shared.clientToServer.flatMap((m) => [m.input, m.output])).not.toContain(undefined)

    const collections = (await insp.request('listCollections')) as CollectionInfo[]
    expect(collections.filter((c) => c.schema === undefined)).toEqual([])
    insp.close()
  })

  // ADR-0016: `getContract` reports what the server is composed of — the contract-time half (each merged
  // fragment's keys) joined by name with the runtime half (plugins actually registered).
  it('reports plugin provenance joined with the runtime plugin list', async () => {
    const { url } = await h.server(pluginContract, {
      authenticate: () => ({ role: 'user' as const, ctx: {} }),
      plugins: [inspector(), { name: 'billing' }],
    })
    const insp = await connectInspector(url)
    const got = (await insp.request('getContract')) as InspectedContract
    const byName = Object.fromEntries((got.plugins ?? []).map((p) => [p.name, p]))

    // both halves: fragment merged AND server plugin registered
    expect(byName.billing?.runtime).toBe(true)
    expect(byName.billing?.contract?.collections).toEqual(['invoices'])
    expect(byName.billing?.contract?.shared?.clientToServer).toEqual(['charge'])
    expect(byName.billing?.contract?.roles?.user?.clientToServer).toEqual(['refund'])

    // runtime-only: the inspector serves this very request and contributes no fragment
    expect(byName.inspector).toEqual({ name: 'inspector', runtime: true })

    // contract-only: fragment merged, server half never registered — the misconfiguration that
    // otherwise only shows up as NOT_FOUND at call time
    expect(byName.analytics?.runtime).toBe(false)
    expect(byName.analytics?.contract?.collections).toEqual(['events'])

    insp.close()
  })
})

const ctxContract = defineContract({
  roles: { user: { clientToServer: { ping: { input: z.void(), output: z.number() } } } },
})

const envContract = defineContract({
  roles: {
    agent: {
      env: z.object({ projectId: z.string(), ommaApiKey: z.string() }),
      clientToServer: { ping: { input: z.void(), output: z.number() } },
    },
  },
})

interface ConnViewResult {
  descriptor: { id: string; role: string }
  ctx?: Record<string, unknown>
  data?: Record<string, unknown>
  env?: Record<string, unknown>
  ctxAvailable: boolean
}

describe('inspector getConn (slice 4)', () => {
  it('snapshots ctx + conn.data for a local conn, redacting and safely serializing', async () => {
    const circular: Record<string, unknown> = { name: 'node' }
    circular.self = circular
    const { srv, url } = await h.server(ctxContract, {
      authenticate: () => ({
        role: 'user' as const,
        ctx: { userId: 'u1', token: 'secret', big: 10n, fn: () => 1, circular },
      }),
      onConnection: (conn) => {
        ;(conn.data as { count?: number }).count = 5
      },
      plugins: [inspector({ redact: ['token'] })],
    })
    srv.implement({ user: { ping: async () => 1 } })

    const u = h.client(ctxContract, { url, role: 'user' })
    await u.ping()
    await waitFor(() => srv.local.connections.length === 1)
    const id = srv.local.connections[0]!.id

    const insp = await connectInspector(url)
    const view = (await insp.request('getConn', { id })) as ConnViewResult
    expect(view.ctxAvailable).toBe(true)
    expect(view.descriptor.id).toBe(id)
    expect(view.descriptor.role).toBe('user')
    expect(view.ctx?.userId).toBe('u1')
    expect(view.ctx?.token).toBe('[Redacted]') // redacted by field name
    expect(view.ctx?.big).toBe('10n') // BigInt -> string
    expect(view.ctx?.fn).toBe('[Function]')
    const circ = view.ctx?.circular as { self?: unknown } | undefined
    expect(circ?.self).toBe('[Circular]')
    expect(view.data?.count).toBe(5)
    insp.close()
  })

  it('masks env by default in getConn, revealing only allow-listed keys (ADR-0012)', async () => {
    const { srv, url } = await h.server(envContract, {
      authenticate: () => ({
        role: 'agent' as const,
        ctx: { userId: 'u1' },
        env: { projectId: 'p1', ommaApiKey: 'secret-key' },
      }),
      plugins: [inspector({ revealEnvKeys: ['projectId'] })],
    })
    srv.implement({ agent: { ping: async () => 1 } })
    const u = h.client(envContract, { url, role: 'agent' })
    await u.ping()
    await waitFor(() => srv.local.connections.length === 1)
    const id = srv.local.connections[0]!.id

    const insp = await connectInspector(url)
    const view = (await insp.request('getConn', { id })) as ConnViewResult
    const env = view.env as { projectId?: unknown; ommaApiKey?: unknown } | undefined
    expect(env?.projectId).toBe('p1') // allow-listed → shown in clear
    expect(env?.ommaApiKey).toBe('•••') // masked by default (it's a credential)
    insp.close()
  })

  it('returns NOT_FOUND for an unknown connection id', async () => {
    const { url } = await h.server(ctxContract, {
      authenticate: () => ({ role: 'user' as const, ctx: {} }),
      plugins: [inspector()],
    })
    const insp = await connectInspector(url)
    await expect(insp.request('getConn', { id: 'nope' })).rejects.toThrow('NOT_FOUND')
    insp.close()
  })

  it('reports ctxAvailable:false for a conn owned by another node', async () => {
    const bus = new MemoryBus()
    const mk = () =>
      h.server(ctxContract, {
        authenticate: () => ({ role: 'user' as const, ctx: { secret: 1 } }),
        adapter: createInMemoryAdapter(bus),
        plugins: [inspector()],
      })
    const nodeA = await mk()
    const nodeB = await mk()
    nodeA.srv.implement({ user: { ping: async () => 1 } })
    nodeB.srv.implement({ user: { ping: async () => 1 } })

    const u = h.client(ctxContract, { url: nodeB.url, role: 'user' })
    await u.ping()
    await waitFor(() => nodeB.srv.local.connections.length === 1)
    const id = nodeB.srv.local.connections[0]!.id

    const insp = await connectInspector(nodeA.url) // inspector on A, conn on B
    const view = (await insp.request('getConn', { id })) as ConnViewResult
    expect(view.ctxAvailable).toBe(false)
    expect(view.ctx).toBeUndefined()
    expect(view.descriptor.id).toBe(id)
    insp.close()
  })
})

const eventsContract = defineContract({
  roles: {
    user: {
      clientToServer: { join: { input: z.object({ room: z.string() }), output: z.object({ ok: z.boolean() }) } },
      serverToClient: { feed: { payload: z.object({ n: z.number() }), subscribe: true } },
    },
  },
})
const eventsAuth = () => ({ role: 'user' as const, ctx: {} })

describe('inspector events topic (slice 5)', () => {
  it('pushes live connect / room / topic / disconnect events to subscribed inspectors', async () => {
    const { srv, url } = await h.server(eventsContract, { authenticate: eventsAuth, plugins: [inspector()] })
    srv.implement({
      user: { join: async ({ room }, _ctx, conn) => (await srv.room(room).add(conn), { ok: true }) },
    })

    const insp = await connectInspector(url)
    await insp.subscribeEvents()

    const u = h.client(eventsContract, { url, role: 'user' })
    await u.join({ room: 'lobby' })
    const sub = u.subscribe('feed', () => {})
    await sub.ready

    await waitFor(() => insp.events.some((e) => e.type === 'connect'))
    await waitFor(() => insp.events.some((e) => e.type === 'room.add'))
    await waitFor(() => insp.events.some((e) => e.type === 'topic.sub'))

    const connectEv = insp.events.find((e) => e.type === 'connect')
    expect(connectEv?.descriptor?.role).toBe('user')
    expect(insp.events.find((e) => e.type === 'room.add')?.room).toBe('lobby')
    expect(insp.events.find((e) => e.type === 'topic.sub')?.topic).toBe('feed')

    u.close()
    await waitFor(() => insp.events.some((e) => e.type === 'disconnect'))
    // disconnect also tears down the conn's room/topic memberships -> remove/unsub events
    await waitFor(() => insp.events.some((e) => e.type === 'room.remove'))
    await waitFor(() => insp.events.some((e) => e.type === 'topic.unsub'))
    insp.close()
  })

  it('fans out events across nodes (conn on B reaches an inspector on A)', async () => {
    const bus = new MemoryBus()
    const mk = () =>
      h.server(eventsContract, {
        authenticate: eventsAuth,
        adapter: createInMemoryAdapter(bus),
        plugins: [inspector()],
      })
    const nodeA = await mk()
    const nodeB = await mk()
    nodeA.srv.implement({ user: { join: async () => ({ ok: true }) } })
    nodeB.srv.implement({ user: { join: async () => ({ ok: true }) } })

    const insp = await connectInspector(nodeA.url) // inspector on A
    await insp.subscribeEvents()

    const u = h.client(eventsContract, { url: nodeB.url, role: 'user' }) // conn on B
    await u.join({ room: 'x' })

    await waitFor(() => insp.events.some((e) => e.type === 'connect'))
    const connectEv = insp.events.find((e) => e.type === 'connect')
    expect(connectEv?.descriptor?.nodeId).toBe(nodeB.srv.nodeId) // event originated on B
    // the envelope's originNodeId is the emitting (origin) node, not the receiving inspector's node
    expect(insp.envelopes.find((en) => en.event.type === 'connect')?.originNodeId).toBe(nodeB.srv.nodeId)
    insp.close()
  })

  /**
   * With nothing watching, the feed has no consumer, and on a three-node libp2p mesh the unwanted copies
   * measured 76% of ALL cross-node traffic — every frame carried, decrypted, decoded and discarded.
   */
  it('publishes nothing on the bus while no Control Center is attached', async () => {
    const bus = new MemoryBus()
    const published: string[] = []
    const watch = createInMemoryAdapter(bus)
    watch.onMessage((channel) => published.push(channel))
    void watch.subscribe('x:inspector:events')

    const node = await h.server(eventsContract, {
      authenticate: eventsAuth,
      adapter: createInMemoryAdapter(bus),
      plugins: [inspector()],
    })
    node.srv.implement({ user: { join: async () => ({ ok: true }) } })

    const u = h.client(eventsContract, { url: node.url, role: 'user' })
    await u.join({ room: 'x' })
    await waitFor(() => node.srv.local.connections.length === 1)
    await tick(50)

    expect(published).toEqual([]) // no connect, no room.add, no msg.request — nothing at all
  })

  it('starts publishing the moment a Control Center attaches, and stops when it leaves', async () => {
    const bus = new MemoryBus()
    const published: string[] = []
    const watch = createInMemoryAdapter(bus)
    watch.onMessage((channel) => published.push(channel))
    void watch.subscribe('x:inspector:events')

    const nodeA = await h.server(eventsContract, {
      authenticate: eventsAuth,
      adapter: createInMemoryAdapter(bus),
      plugins: [inspector()],
    })
    const nodeB = await h.server(eventsContract, {
      authenticate: eventsAuth,
      adapter: createInMemoryAdapter(bus),
      plugins: [inspector()],
    })
    nodeA.srv.implement({ user: { join: async () => ({ ok: true }) } })
    nodeB.srv.implement({ user: { join: async () => ({ ok: true }) } })

    const insp = await connectInspector(nodeA.url)
    await insp.subscribeEvents()

    // B has no Control Center of its own; it publishes only because A announced one.
    const u = h.client(eventsContract, { url: nodeB.url, role: 'user' })
    await u.join({ room: 'x' })
    await waitFor(() => published.some((c) => c === 'x:inspector:events'))

    insp.close()
    await waitFor(() => nodeA.srv.local.connections.length === 0 || true)
    await tick(50)
    const afterClose = published.length
    const u2 = h.client(eventsContract, { url: nodeB.url, role: 'user' })
    await u2.join({ room: 'y' })
    await tick(50)
    expect(published.length).toBe(afterClose) // the watcher left, so B went quiet again
  })

  // A Durable Object hibernates only with no timer pending, so the watcher keepalive must not outlive the watch.
  it('holds a timer only while a Control Center is attached', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    try {
      const node = await h.server(eventsContract, { authenticate: eventsAuth, heartbeat: false, plugins: [inspector()] })
      expect(vi.getTimerCount()).toBe(0)

      const insp = await connectInspector(node.url)
      await insp.subscribeEvents()
      await waitFor(() => vi.getTimerCount() === 1)

      insp.close()
      await waitFor(() => vi.getTimerCount() === 0)
    } finally {
      vi.useRealTimers()
    }
  })
})

const msgContract = defineContract({
  shared: { serverToClient: { ping: { payload: z.object({ n: z.number() }) } } },
  roles: {
    user: {
      clientToServer: {
        echo: {
          input: z.object({ text: z.string(), secret: z.string() }),
          output: z.object({ ok: z.boolean() }),
        },
        boom: { input: z.void(), output: z.void() },
      },
      serverToClient: { feed: { payload: z.object({ n: z.number() }), subscribe: true } },
    },
  },
})

describe('inspector message events (T3.2)', () => {
  it('mirrors request/response/event/broadcast/publish, redacting payload fields', async () => {
    const { srv, url } = await h.server(msgContract, {
      authenticate: () => ({ role: 'user' as const, ctx: {} }),
      plugins: [inspector({ redact: ['secret'] })],
    })
    srv.implement({
      user: {
        echo: async (_in, _ctx, conn) => {
          conn.emit('ping', { n: 3 })
          await srv.room('r').add(conn)
          srv.room('r').broadcast('ping', { n: 1 })
          srv.forRole('user').publish('feed', { n: 2 })
          return { ok: true }
        },
        boom: async () => {
          throw new Error('nope')
        },
      },
    })

    const insp = await connectInspector(url)
    await insp.subscribeEvents()
    const u = h.client(msgContract, { url, role: 'user' })
    await u.echo({ text: 'hi', secret: 's3cr3t' })

    // these fan out over the bus/WS in order and arrive independently; wait for all before asserting
    await waitFor(() =>
      ['msg.request', 'msg.response', 'msg.event', 'msg.broadcast', 'msg.publish'].every((t) =>
        insp.events.some((e) => e.type === t),
      ),
    )
    const req = insp.events.find((e) => e.type === 'msg.request')
    expect(req?.name).toBe('echo')
    const input = req?.input as { text: string; secret: string }
    expect(input.text).toBe('hi')
    expect(input.secret).toBe('[Redacted]') // redacted by field name before crossing the bus

    const res = insp.events.find((e) => e.type === 'msg.response')
    expect(res?.ok).toBe(true)
    expect(insp.events.find((e) => e.type === 'msg.event')?.name).toBe('ping') // conn.emit
    expect(insp.events.find((e) => e.type === 'msg.broadcast')?.room).toBe('r')
    expect(insp.events.find((e) => e.type === 'msg.publish')?.topic).toBe('feed')

    // a thrown handler still emits a failed response
    await u.boom().catch(() => {})
    await waitFor(() => insp.events.some((e) => e.type === 'msg.response' && e.ok === false))
    const errRes = insp.events.find((e) => e.type === 'msg.response' && e.ok === false)
    expect(errRes?.name).toBe('boom')
    insp.close()
  })

  it('wraps every event in an envelope with ts, originNodeId, and payload-only byteSize', async () => {
    const { srv, url } = await h.server(msgContract, {
      authenticate: () => ({ role: 'user' as const, ctx: {} }),
      plugins: [inspector()],
    })
    srv.implement({
      user: { echo: async () => ({ ok: true }), boom: async () => {} },
    })

    const insp = await connectInspector(url)
    await insp.subscribeEvents()
    const u = h.client(msgContract, { url, role: 'user' })
    await u.echo({ text: 'hi', secret: 's3cr3t' })

    await waitFor(() => insp.envelopes.some((en) => en.event.type === 'connect'))
    await waitFor(() => insp.envelopes.some((en) => en.event.type === 'msg.request'))

    const connect = insp.envelopes.find((en) => en.event.type === 'connect')!
    expect(typeof connect.ts).toBe('number')
    expect(connect.originNodeId).toBe(srv.nodeId)
    expect(connect.byteSize).toBeUndefined() // lifecycle event carries no payload

    const req = insp.envelopes.find((en) => en.event.type === 'msg.request')!
    expect(req.byteSize).toBeGreaterThan(0) // request input has a payload, so it's sized
    u.close()
    insp.close()
  })

  it('tags request/response with a reqId so concurrent same-name calls pair unambiguously', async () => {
    const { srv, url } = await h.server(msgContract, {
      authenticate: () => ({ role: 'user' as const, ctx: {} }),
      plugins: [inspector()],
    })
    // a tiny delay keeps both echoes in flight at once, exercising the concurrency case
    srv.implement({
      user: { echo: async () => (await tick(20), { ok: true }), boom: async () => {} },
    })

    const insp = await connectInspector(url)
    await insp.subscribeEvents()
    const u = h.client(msgContract, { url, role: 'user' })
    await Promise.all([u.echo({ text: 'a', secret: 'x' }), u.echo({ text: 'b', secret: 'y' })])

    await waitFor(() => insp.events.filter((e) => e.type === 'msg.response').length === 2)
    const reqIds = insp.events.filter((e) => e.type === 'msg.request').map((e) => e.reqId)
    expect(new Set(reqIds).size).toBe(2) // two in-flight same-name requests got distinct ids

    // every response pairs back to a request by reqId
    for (const res of insp.events.filter((e) => e.type === 'msg.response')) {
      expect(reqIds).toContain(res.reqId)
    }
    u.close()
    insp.close()
  })

  it('byteSize measures the redacted snapshot, not the raw payload', async () => {
    const big = 'x'.repeat(5000)
    const { srv, url } = await h.server(msgContract, {
      authenticate: () => ({ role: 'user' as const, ctx: {} }),
      plugins: [inspector({ redact: ['secret'] })],
    })
    srv.implement({ user: { echo: async () => ({ ok: true }), boom: async () => {} } })
    const insp = await connectInspector(url)
    await insp.subscribeEvents()
    const u = h.client(msgContract, { url, role: 'user' })
    await u.echo({ text: 'hi', secret: big })

    await waitFor(() => insp.envelopes.some((en) => en.event.type === 'msg.request'))
    const req = insp.envelopes.find((en) => en.event.type === 'msg.request')!
    // the 5000-char secret is redacted to '[Redacted]', so the sized snapshot is tiny, not ~5KB
    expect(req.byteSize).toBeGreaterThan(0)
    expect(req.byteSize).toBeLessThan(big.length)
    u.close()
    insp.close()
  })
})

describe('inspector events for requests that fail', () => {
  type UntypedCalls = Record<string, (input?: unknown) => Promise<unknown>>

  async function serveFailures(use?: SuperLinePlugin['use']) {
    const handled: unknown[] = []
    const tapped: TapEvent[] = []
    const { srv, url } = await h.server(msgContract, {
      authenticate: () => ({ role: 'user' as const, ctx: {} }),
      plugins: [inspector({ redact: ['secret'] }), { name: 'tap', use, onEvent: (event) => tapped.push(event) }],
    })
    srv.implement({
      user: {
        echo: async (input) => {
          handled.push(input)
          return { ok: true }
        },
        boom: async () => {},
      },
    })
    const insp = await connectInspector(url)
    await insp.subscribeEvents()
    const calls = h.client(msgContract, { url, role: 'user' }) as unknown as UntypedCalls
    const responses = () => insp.events.filter((e) => e.type === 'msg.response')
    const messages = () => insp.events.filter((e) => e.type === 'msg.request' || e.type === 'msg.response')
    return { insp, calls, handled, tapped, responses, messages }
  }

  it('reports the input of a request that fails validation, redacted, and never hands it to the handler', async () => {
    const { insp, calls, handled, tapped, responses, messages } = await serveFailures()
    const input = { text: 1, secret: 's3cr3t', extra: { secret: 'nested' } }
    await expect(calls.echo!(input)).rejects.toMatchObject({ code: 'VALIDATION' })

    await waitFor(() => responses().length === 1)
    const [request, response] = messages()
    expect(messages()).toHaveLength(2)
    expect(request).toMatchObject({
      type: 'msg.request',
      name: 'echo',
      role: 'user',
      input: { text: 1, secret: '[Redacted]', extra: { secret: '[Redacted]' } },
    })
    expect(response).toMatchObject({
      type: 'msg.response',
      ok: false,
      error: { code: 'VALIDATION', message: 'Validation failed' },
      connId: request!.connId,
      reqId: request!.reqId,
    })
    expect(handled).toEqual([])
    expect(tapped.find((e) => e.type === 'msg.request')).toMatchObject({ input })
    insp.close()
  })

  it('caps the depth and array length of input that fails validation', async () => {
    const { insp, calls, responses, messages } = await serveFailures()
    const input = {
      items: Array.from({ length: 1500 }, (_, i) => i),
      a: { b: { c: { d: { e: { f: { g: 'too deep' } } } } } },
    }
    await calls.echo!(input).catch(() => {})

    await waitFor(() => responses().length === 1)
    const reported = messages()[0]!.input as { items: unknown[]; a: unknown }
    expect(reported.items).toHaveLength(1000)
    expect(reported.a).toEqual({ b: { c: { d: { e: { f: '[MaxDepth]' } } } } })
    insp.close()
  })

  it('reports an unknown method as a failed request, with its name cut to a bounded length', async () => {
    const { insp, calls, responses, messages } = await serveFailures()
    await expect(calls.missing!({ secret: 's3cr3t' })).rejects.toMatchObject({ code: 'NOT_FOUND' })
    await calls['x'.repeat(100_000)]!({}).catch(() => {})

    await waitFor(() => responses().length === 2)
    const [request, response, longRequest, longResponse] = messages()
    expect(request).toMatchObject({ type: 'msg.request', name: 'missing', input: { secret: '[Redacted]' } })
    expect(response).toMatchObject({
      name: 'missing',
      ok: false,
      error: { code: 'NOT_FOUND', message: 'Unknown message: missing' },
      connId: request!.connId,
      reqId: request!.reqId,
    })
    expect(longRequest!.name!.length).toBeLessThan(200)
    expect(longResponse!.name).toBe(longRequest!.name)
    expect(longResponse!.error!.message.length).toBeLessThan(200)
    insp.close()
  })

  it('reports a request that middleware rejects before validation', async () => {
    const { insp, calls, handled, responses, messages } = await serveFailures([
      async () => {
        throw new SuperLineError('FORBIDDEN', 'not today')
      },
    ])
    await calls.echo!({ text: 'hi', secret: 's3cr3t' }).catch(() => {})

    await waitFor(() => responses().length === 1)
    const [request, response] = messages()
    expect(request).toMatchObject({ type: 'msg.request', input: { text: 'hi', secret: '[Redacted]' } })
    expect(response).toMatchObject({ ok: false, error: { code: 'FORBIDDEN', message: 'not today' }, reqId: request!.reqId })
    expect(handled).toEqual([])
    insp.close()
  })

  it('reports a request that middleware leaves unanswered', async () => {
    const { insp, calls, messages } = await serveFailures([async () => {}])
    calls.echo!({ text: 'hi', secret: 's3cr3t' }).catch(() => {})

    await waitFor(() => messages().length === 1)
    expect(messages()[0]).toMatchObject({ type: 'msg.request', name: 'echo', input: { text: 'hi' } })
    insp.close()
  })

  it('still reports the parsed input, once, when the handler ran', async () => {
    const { insp, calls, responses, tapped } = await serveFailures()
    await calls.echo!({ text: 'hi', secret: 's3cr3t', extra: 'stripped by the schema' })

    await waitFor(() => responses().length === 1)
    expect(tapped.filter((e) => e.type === 'msg.request').map((e) => e.input)).toEqual([{ text: 'hi', secret: 's3cr3t' }])
    insp.close()
  })
})

const srvReqContract = defineContract({
  shared: {
    clientToServer: { hello: { input: z.object({}), output: z.object({ ok: z.boolean() }) } },
    serverToClient: { confirm: { input: z.object({ q: z.string() }), output: z.object({ ok: z.boolean() }) } },
  },
  roles: { user: {} },
})

describe('inspector server→client request pairing', () => {
  it('tags serverRequest and serverReply with a shared reqId', async () => {
    const { srv, url } = await h.server(srvReqContract, {
      authenticate: () => ({ role: 'user' as const, ctx: {} }),
      plugins: [inspector()],
    })
    srv.implement({ shared: { hello: async () => ({ ok: true }) }, user: {} })

    const insp = await connectInspector(url)
    await insp.subscribeEvents()
    const u = h.client(srvReqContract, { url, role: 'user' })
    u.implement({ confirm: async ({ q }) => ({ ok: q === 'go' }) })
    await u.hello({})
    await waitFor(() => srv.local.connections.length === 1)
    const id = srv.local.connections[0]!.id
    await srv.toConn(id).request('confirm', { q: 'go' })

    await waitFor(() => insp.events.some((e) => e.type === 'msg.serverReply'))
    const sreq = insp.events.find((e) => e.type === 'msg.serverRequest')!
    const srep = insp.events.find((e) => e.type === 'msg.serverReply')!
    expect(typeof sreq.reqId).toBe('number')
    expect(srep.reqId).toBe(sreq.reqId) // shared id → the CC can pair reply to request for latency
    u.close()
    insp.close()
  })
})
