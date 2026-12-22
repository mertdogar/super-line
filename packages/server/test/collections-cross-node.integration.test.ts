import { afterEach, describe, expect, it } from 'vitest'
import * as z from 'zod'
import { defineContract, type CrdtServerReplica, type TapEvent } from '@super-line/core'
import { createInMemoryAdapter, createSuperLineServer, MemoryBus, type SuperLinePlugin } from '@super-line/server'
import { createSuperLineClient, type SuperLineClient } from '@super-line/client'
import { createLoopbackTransport } from '@super-line/transport-loopback'
import { memoryCollections } from '@super-line/collections-memory'
import { crdtCollectionsClient, crdtMemoryCollections } from '@super-line/collections-crdt-memory'
import { waitFor } from '../../core/test/wait.js'

// Characterization of the CROSS-NODE collection paths — the only part of collections with no other coverage.
// Both families are `relay` here: every node keeps its own replica and the batch/delta travels over the Adapter.
// These pin CURRENT behaviour ahead of the Collection-runtime extraction; they are documentation, not a wishlist.
//
// The two families deliver locally by OPPOSITE strategies, and that is the thing most at risk in a refactor:
//   rows — deliver at the SOURCE (store.apply → onChange → route), then DROP the looped-back copy.
//   crdt — do NOT deliver on the local onChange at all; publish, and let the Adapter's loopback come back and
//          fan out (index.ts forwards raw to local subscribers BEFORE the echo-break check). Loopback IS delivery.

const contract = defineContract({
  collections: {
    messages: { schema: z.object({ id: z.string(), text: z.string() }), key: 'id' },
    scenes: { schema: z.object({ title: z.string().optional(), note: z.string().optional() }), crdt: { mode: 'document' } },
  },
  roles: { user: { clientToServer: {} } },
})

type Client = SuperLineClient<typeof contract, 'user'>
type Scene = { title?: string; note?: string }

const tick = (ms = 10): Promise<void> => new Promise((r) => setTimeout(r, ms))

const open = { read: () => undefined, write: () => true }

const nodes: Array<{ close: () => Promise<void> }> = []
const clients: Client[] = []

const rowChanges = (n: { taps: TapEvent[] }): string[] =>
  n.taps.flatMap((e) => (e.type === 'collection.change' ? [`${e.op} ${e.id}`] : []))

function node(bus: MemoryBus, collections = memoryCollections(), crdtCollections = crdtMemoryCollections()) {
  const loop = createLoopbackTransport()
  const taps: TapEvent[] = []
  const srv = createSuperLineServer(contract, {
    transports: [loop.server],
    adapter: createInMemoryAdapter(bus),
    authenticate: (h) => ({ role: 'user' as const, ctx: { uid: h.query.uid ?? 'anon' } }),
    identify: (conn) => (conn.ctx as { uid: string }).uid,
    collections, // node-local replica: relay re-applies the batch on every node
    crdtCollections,
    plugins: [{ name: 'tap', onEvent: (e) => taps.push(e) } satisfies SuperLinePlugin],
    policies: {
      messages: open,
      scenes: { read: () => true, write: () => true },
    },
  })
  nodes.push({ close: () => srv.close() })
  const client = (uid: string): Client => {
    const cl = createSuperLineClient(contract, {
      transport: loop.client(),
      role: 'user',
      params: { uid },
      crdtCollections: crdtCollectionsClient(),
    })
    clients.push(cl)
    return cl
  }
  return { srv, client, taps }
}

afterEach(async () => {
  for (const c of clients.splice(0)) c.close()
  for (const n of nodes.splice(0)) await n.close()
})

describe('collections across nodes — row relay', () => {
  it('a batch written on one node reaches a subscriber on the other', async () => {
    const bus = new MemoryBus()
    const a = node(bus)
    const b = node(bus)

    const sub = b.client('bob').collection('messages').subscribe({})
    await sub.ready

    await a.client('alice').collection('messages').insert({ id: 'm1', text: 'hi' })

    await waitFor(() => sub.rows().length === 1)
    expect(sub.rows()).toMatchObject([{ id: 'm1', text: 'hi' }])
    // relay means node B re-applied the batch into its OWN replica, not just forwarded a frame
    expect(await b.srv.collection('messages').read('m1')).toMatchObject({ text: 'hi' })
  })

  it('the origin node delivers its own write exactly once — the looped-back batch is dropped', async () => {
    const bus = new MemoryBus()
    const a = node(bus)
    node(bus) // a second node, so the batch really does go out over the bus and loop back

    const ca = a.client('alice')
    const sub = ca.collection('messages').subscribe({})
    await sub.ready

    await ca.collection('messages').insert({ id: 'm1', text: 'hi' })
    await waitFor(() => sub.rows().length === 1)
    await tick(40) // give the loopback every chance to arrive and be (wrongly) re-applied

    // rows route at the SOURCE; `env.nd === instanceId` drops the echo. A regression here fires twice.
    expect(a.taps.filter((e) => e.type === 'collection.change')).toHaveLength(1)
    expect(sub.rows()).toHaveLength(1)
  })

  it('a server co-write on one node reaches a client subscribed on the other', async () => {
    const bus = new MemoryBus()
    const a = node(bus)
    const b = node(bus)

    const sub = b.client('bob').collection('messages').subscribe({})
    await sub.ready

    await a.srv.collection('messages').insert({ id: 'm1', text: 'from-server' })

    await waitFor(() => sub.rows().length === 1)
    expect(sub.rows()).toMatchObject([{ id: 'm1', text: 'from-server' }])
  })

  it.each(['client', 'server'] as const)(
    'a %s write is tapped once, on the node that made it, and still reaches subscribers on the other',
    async (writer) => {
      const bus = new MemoryBus()
      const a = node(bus)
      const b = node(bus)
      const sub = b.client('bob').collection('messages').subscribe({})
      await sub.ready
      const messages = writer === 'client' ? a.client('alice').collection('messages') : a.srv.collection('messages')

      await messages.insert({ id: 'm1', text: 'hi' })
      await waitFor(() => sub.rows()[0]?.text === 'hi')
      await messages.update({ id: 'm1', text: 'edited' })
      await waitFor(() => sub.rows()[0]?.text === 'edited')
      await messages.delete('m1')
      await waitFor(() => sub.rows().length === 0)
      expect(await b.srv.collection('messages').read('m1')).toBeUndefined()

      expect(rowChanges(a)).toEqual(['insert m1', 'update m1', 'delete m1'])
      expect(rowChanges(b)).toEqual([])
    },
  )

  it('a relayed batch that fails to apply leaves the next local write tapped', async () => {
    const bus = new MemoryBus()
    const a = node(bus)
    const replica = memoryCollections()
    replica.apply([{ op: 'insert', n: 'messages', id: 'm1', row: { id: 'm1', text: 'already here' } }], 'seed')
    const b = node(bus, replica)

    await a.srv.collection('messages').insert({ id: 'm1', text: 'conflicts on b' })
    await tick(40)
    expect(await b.srv.collection('messages').read('m1')).toMatchObject({ text: 'already here' })

    await b.srv.collection('messages').insert({ id: 'm2', text: 'local' })
    expect(rowChanges(b)).toEqual(['insert m2'])
  })

  it('a write made from a change callback is tapped, the relayed changes around it are not', async () => {
    const bus = new MemoryBus()
    const a = node(bus)
    const replica = memoryCollections()
    const b = node(bus, replica)
    await b.srv.collection('messages').insert({ id: 'old', text: 'old' })
    await waitFor(async () => (await a.srv.collection('messages').read('old')) !== undefined)
    replica.onChange((change) => {
      if (change.id === 'm1') void b.srv.collection('messages').delete('old') // applies before this callback returns
    })

    await a.srv.batch([
      { op: 'insert', collection: 'messages', row: { id: 'm1', text: 'one' } },
      { op: 'insert', collection: 'messages', row: { id: 'm2', text: 'two' } },
    ])
    await waitFor(async () => (await a.srv.collection('messages').read('old')) === undefined)

    expect(rowChanges(b)).toEqual(['insert old', 'delete old'])
    expect(rowChanges(a)).toEqual(['insert m1', 'insert m2'])
  })
})

describe('collections across nodes — CRDT relay', () => {
  // creates are node-local for a relay backend (index.ts drops a delta for a doc this node has never seen),
  // so a two-node CRDT test seeds the document on both nodes.
  async function seed(...ns: Array<{ srv: { collection: (n: 'scenes') => { create: (id: string, d: Scene) => Promise<void> } } }>) {
    for (const n of ns) await n.srv.collection('scenes').create('s1', {})
  }

  it('a delta written on one node reaches a client on the other', async () => {
    const bus = new MemoryBus()
    const a = node(bus)
    const b = node(bus)
    await seed(a, b)

    const da = a.client('alice').collection('scenes').open('s1')
    const db = b.client('bob').collection('scenes').open('s1')
    await Promise.all([da.ready, db.ready])

    da.update({ title: 'from-a' })

    await waitFor(() => (db.getSnapshot() as Scene)?.title === 'from-a')
    expect((db.getSnapshot() as Scene).title).toBe('from-a')
  })

  it('a second client on the ORIGIN node receives the delta — local delivery rides the adapter loopback', async () => {
    const bus = new MemoryBus()
    const a = node(bus)
    node(bus)
    await seed(a)

    // both clients are on node A. CRDT does not deliver on its own onChange — it publishes, and the loopback
    // is what fans out locally. A cluster port that filtered own-messages would break exactly this.
    const d1 = a.client('alice').collection('scenes').open('s1')
    const d2 = a.client('carol').collection('scenes').open('s1')
    await Promise.all([d1.ready, d2.ready])

    d1.update({ title: 'from-alice' })

    await waitFor(() => (d2.getSnapshot() as Scene)?.title === 'from-alice')
    expect((d2.getSnapshot() as Scene).title).toBe('from-alice')
  })

  it('the receiving node applies a relayed delta without re-publishing it — the `relaying` guard holds', async () => {
    const bus = new MemoryBus()
    const a = node(bus)
    const b = node(bus)
    await seed(a, b)

    const da = a.client('alice').collection('scenes').open('s1')
    const db = b.client('bob').collection('scenes').open('s1')
    await Promise.all([da.ready, db.ready])

    da.update({ title: 'x' })
    await waitFor(() => (db.getSnapshot() as Scene)?.title === 'x')
    await tick(50)

    // B's store fired onChange while applying the relayed delta; `relaying` must suppress the re-publish.
    // Without it each node re-publishes the other's delta forever — an echo storm, not a failed assertion.
    expect(a.taps.filter((e) => e.type === 'crdt.change')).toHaveLength(1)
    expect(b.taps.filter((e) => e.type === 'crdt.change')).toHaveLength(0)
  })

  const crdtChanges = (n: { taps: TapEvent[] }): Array<string | undefined> =>
    n.taps.flatMap((e) => (e.type === 'crdt.change' ? [e.origin] : []))

  // A co-writer that reacts from inside its subscribe callback writes while the edit it reacts to is still applying.
  describe('a synchronous reaction to a relayed edit', () => {
    const reactions: Array<[string, (replica: CrdtServerReplica) => void, Scene]> = [
      ['set', (replica) => replica.set({ title: 'x', note: 'set' }), { title: 'x', note: 'set' }],
      ['update', (replica) => replica.update({ note: 'updated' }), { title: 'x', note: 'updated' }],
      ['delete', (replica) => replica.delete(['note']), { title: 'x' }],
    ]

    it.each(reactions)('%s: is published and tapped once, under its own origin, and reaches every client', async (_name, react, expected) => {
      const bus = new MemoryBus()
      const a = node(bus)
      const b = node(bus)
      for (const n of [a, b]) await n.srv.collection('scenes').create('s1', {})
      const writer = a.client('alice').collection('scenes').open('s1', { origin: 'alice' })
      const bystander = a.client('carol').collection('scenes').open('s1', { origin: 'carol' })
      const remote = b.client('bob').collection('scenes').open('s1', { origin: 'bob' })
      await Promise.all([writer.ready, bystander.ready, remote.ready])
      writer.update({ note: 'initial' })
      await waitFor(() => (remote.getSnapshot() as Scene).note === 'initial')

      const bot = b.srv.collection('scenes').open('s1', { origin: 'bot' })
      let reacted = false
      bot.subscribe(() => {
        if (reacted || (bot.getSnapshot() as Scene).title !== 'x') return
        reacted = true
        react(bot)
      })
      a.taps.length = 0
      b.taps.length = 0
      writer.update({ title: 'x' })
      await waitFor(() => reacted)
      await tick(50)

      for (const doc of [writer, bystander, remote, bot]) expect(doc.getSnapshot()).toEqual(expected)
      expect(await a.srv.collection('scenes').read('s1')).toEqual(expected)
      expect(crdtChanges(a)).toEqual(['alice'])
      expect(crdtChanges(b)).toEqual(['bot'])
    })

    it('two nodes that react to each other settle, and each change is tapped once', async () => {
      const bus = new MemoryBus()
      const a = node(bus)
      const b = node(bus)
      await seed(a, b)
      const ca = a.client('alice').collection('scenes').open('s1')
      const cb = b.client('bob').collection('scenes').open('s1')
      await Promise.all([ca.ready, cb.ready])
      const step = (n: typeof a, origin: string, from: string, to: string): void => {
        const replica = n.srv.collection('scenes').open('s1', { origin })
        replica.subscribe(() => {
          if ((replica.getSnapshot() as Scene).title === from) replica.update({ title: to })
        })
      }
      step(b, 'b1', 'start', 'one')
      step(a, 'a1', 'one', 'two')
      step(b, 'b2', 'two', 'three')

      a.srv.collection('scenes').open('s1', { origin: 'human' }).update({ title: 'start' })
      await waitFor(() => (ca.getSnapshot() as Scene).title === 'three' && (cb.getSnapshot() as Scene).title === 'three')
      await tick(50)

      expect(crdtChanges(a)).toEqual(['human', 'a1'])
      expect(crdtChanges(b)).toEqual(['b1', 'b2'])
    })

    it('a co-write after a relayed edit that failed to apply is published', async () => {
      const bus = new MemoryBus()
      const a = node(bus)
      const store = crdtMemoryCollections()
      let failures = 0
      const failing = {
        ...store,
        apply: () => {
          failures++
          throw new Error('cannot apply')
        },
      }
      const b = node(bus, undefined, failing)
      await seed(a, b)
      const ca = a.client('alice').collection('scenes').open('s1')
      const cb = b.client('bob').collection('scenes').open('s1')
      await Promise.all([ca.ready, cb.ready])

      ca.update({ title: 'refused by b' })
      await waitFor(() => failures === 1)
      b.srv.collection('scenes').open('s1', { origin: 'bot' }).update({ note: 'after' })

      await waitFor(() => (ca.getSnapshot() as Scene).note === 'after')
      expect(crdtChanges(b)).toEqual(['bot'])
    })
  })

  it('a server-side delete fans out to clients on every node', async () => {
    const bus = new MemoryBus()
    const a = node(bus)
    const b = node(bus)
    await seed(a, b)

    const db = b.client('bob').collection('scenes').open('s1')
    await db.ready

    await a.srv.collection('scenes').delete('s1')

    await waitFor(() => db.deleted)
    expect(db.deleted).toBe(true)
  })
})
