import { afterEach, describe, expect, it } from 'vitest'
import * as z from 'zod'
import { WebSocket } from 'ws'
import { defineContract, INSPECTOR_SUBPROTOCOL, jsonSerializer, type Serializer } from '@super-line/core'
import { memoryCollections } from '@super-line/collections-memory'
import { crdtMemoryCollections } from '@super-line/collections-crdt-memory'
import { inspector } from '@super-line/plugin-inspector'
import { unhandledDuring } from '../../core/test/unhandled.js'
import { connectInspector, createHarness, waitFor } from './harness.js'

const contract = defineContract({
  collections: {
    notes: { schema: z.object({ id: z.string(), text: z.string() }), key: 'id' },
    scenes: { schema: z.object({ title: z.string().optional() }), crdt: { mode: 'document' } },
  },
  shared: { serverToClient: { confirm: { input: z.object({}), output: z.object({ ok: z.boolean() }) } } },
  roles: {
    user: {
      clientToServer: { echo: { input: z.object({ text: z.string() }), output: z.string() } },
      serverToClient: {
        feed: { payload: z.object({ n: z.number() }), subscribe: true },
        note: { payload: z.any() },
      },
    },
  },
})

const h = createHarness()
afterEach(() => h.dispose())

interface Reply {
  t: string
  i?: number
  code?: string
  d?: unknown
}

async function connectRaw(url: string, subprotocol?: string) {
  const ws = subprotocol ? new WebSocket(url, subprotocol) : new WebSocket(url)
  const replies: Reply[] = []
  ws.on('message', (data) => replies.push(jsonSerializer.decode(data as Buffer) as Reply))
  await new Promise<void>((resolve, reject) => ws.on('open', () => resolve()).on('error', reject))
  return { ws, replies, send: (text: string) => ws.send(text) }
}

async function serve(serializers?: Record<string, Serializer>) {
  const errors: Array<{ error: unknown; name: string }> = []
  const { srv, url } = await h.server(contract, {
    authenticate: () => ({ role: 'user' as const, ctx: {} }),
    collections: memoryCollections(),
    crdtCollections: crdtMemoryCollections(),
    policies: { notes: { read: () => undefined, write: () => true }, scenes: { read: () => true, write: () => true } },
    plugins: [inspector()],
    serializers,
    onError: (error, info) => errors.push({ error, name: info.name }),
  })
  srv.implement({ user: { echo: async ({ text }) => text } })
  await srv.collection('scenes').create('s1', { title: 'hello' })
  return { srv, url, errors }
}

const unprintable = { toString: 1 }
// JSON.parse accepts this nesting and JSON.stringify overflows the stack on it, so echoing it back throws.
const nestedTooDeep = '['.repeat(50_000) + ']'.repeat(50_000)

const validFrames: Record<string, Record<string, unknown>> = {
  req: { m: 'echo', d: { text: 'hi' } },
  sub: { c: 'feed' },
  unsub: { c: 'feed' },
  sres: { d: { ok: true } },
  serr: { code: 'NO', m: 'no', d: null },
  csub: { n: 'notes', s: 1, q: {} },
  cuns: { n: 'notes', s: 1 },
  cbat: { ops: [{ op: 'insert', n: 'notes', id: 'x', d: { id: 'x', text: 'x' } }] },
  cdopen: { n: 'scenes', id: 's1' },
  cdwr: { n: 'scenes', id: 's1', u: 'AAA=', o: 'me' },
  cdclose: { n: 'scenes', id: 's1' },
  ping: {},
  pong: {},
}

const malformedFrames: Array<[string, string[]]> = [
  ['not a frame', ['', '{', 'null', '1', '"req"', 'true', '[]', '[null]', '{}', '{"t":null}', '{"t":{"toString":1}}', '{"t":"nope"}']],
  ...Object.entries(validFrames).map(([type, fields]): [string, string[]] => [
    type,
    [
      JSON.stringify({ t: type, i: 9000 }),
      ...Object.keys(fields).flatMap((field) =>
        [unprintable, null, 1, [unprintable], '__proto__', 'constructor'].map((value) =>
          JSON.stringify({ t: type, i: 9001, ...fields, [field]: value }),
        ),
      ),
      JSON.stringify({ t: type, ...fields }),
      JSON.stringify({ t: type, ...fields, i: 'deep' }).replace('"deep"', nestedTooDeep),
    ],
  ]),
]

describe('malformed frames', () => {
  describe.each([
    ['a normal connection', undefined, { m: 'echo', d: { text: 'still here' } }],
    ['an inspector connection', INSPECTOR_SUBPROTOCOL, { m: 'getNode' }],
  ])('on %s', (_name, subprotocol, probe) => {
    it.each(malformedFrames)('%s: nothing goes unhandled and both connections keep working', async (_type, frames) => {
      const { url } = await serve()
      const watching = await connectInspector(url)
      await watching.subscribeEvents()
      const attacker = await connectRaw(url, subprotocol)
      const bystander = h.client(contract, { url, role: 'user' })
      await bystander.echo({ text: 'before' })

      const unhandled = await unhandledDuring(async () => {
        for (const frame of frames) attacker.send(frame)
        attacker.send(JSON.stringify({ t: 'req', i: 1, ...probe }))
        await waitFor(() => attacker.replies.some((reply) => reply.t === 'res' && reply.i === 1))
      })

      expect(unhandled).toEqual([])
      expect(await bystander.echo({ text: 'after' })).toBe('after')
      attacker.ws.close()
      watching.close()
    })
  })

  it('answers a request whose dispatch throws, and reports it to onError', async () => {
    const { url, errors } = await serve()
    const attacker = await connectRaw(url)
    const unhandled = await unhandledDuring(async () => {
      attacker.send(JSON.stringify({ t: 'req', i: 5, m: unprintable }))
      await waitFor(() => attacker.replies.some((reply) => reply.i === 5))
    })
    expect(unhandled).toEqual([])
    expect(attacker.replies.find((reply) => reply.i === 5)).toMatchObject({ t: 'err', code: 'INTERNAL' })
    expect(errors).toEqual([{ error: expect.any(TypeError), name: 'req' }])
    attacker.ws.close()
  })

  it('never answers a malformed reply to a server request', async () => {
    const { srv, url } = await serve()
    const attacker = await connectRaw(url)
    await waitFor(() => srv.local.connections.length === 1)
    const target = srv.toConn(srv.local.connections[0]!.id)
    const unhandled = await unhandledDuring(async () => {
      const asked = [target.request('confirm', {}), target.request('confirm', {})].map((reply) => reply.catch(() => 'rejected'))
      await waitFor(() => attacker.replies.filter((reply) => reply.t === 'sreq').length === 2)
      const [first, second] = attacker.replies.filter((reply) => reply.t === 'sreq')
      attacker.send(JSON.stringify({ t: 'sres', i: first!.i, d: unprintable }))
      attacker.send(JSON.stringify({ t: 'serr', i: second!.i, code: unprintable, m: unprintable }))
      expect(await Promise.all(asked)).toEqual(['rejected', 'rejected'])
    })
    expect(unhandled).toEqual([])
    expect(attacker.replies.filter((reply) => reply.t === 'err')).toEqual([])
    attacker.ws.close()
  })

  it("a subscription filter that cannot be evaluated does not fail other clients' writes", async () => {
    const { url, errors } = await serve()
    const attacker = await connectRaw(url)
    attacker.send(JSON.stringify({ t: 'csub', i: 1, n: 'notes', s: 1, q: { filter: { op: 'and' } } }))
    await waitFor(() => attacker.replies.some((reply) => reply.i === 1))

    const bystander = h.client(contract, { url, role: 'user' })
    const notes = bystander.collection('notes').subscribe({})
    await notes.ready
    await bystander.collection('notes').insert({ id: 'n1', text: 'hello' })
    await waitFor(() => notes.rows().length === 1)
    expect(errors.some(({ name }) => name === 'collection:notes')).toBe(true)
    attacker.ws.close()
  })

  it('refuses an encoding that only exists on Object.prototype', async () => {
    const { url } = await serve({ bin: jsonSerializer })
    const unhandled = await unhandledDuring(async () => {
      for (const encoding of ['constructor', '__proto__', 'toString']) {
        await expect(connectRaw(`${url}/?encoding=${encoding}`)).rejects.toThrow()
      }
    })
    expect(unhandled).toEqual([])
  })

  it('reports a throwing identify to onError and closes that connection only', async () => {
    const errors: unknown[] = []
    const { srv, url } = await h.server(contract, {
      authenticate: (handshake) => ({ role: 'user' as const, ctx: { uid: handshake.query.uid } }),
      identify: (conn) => (conn.ctx as { uid?: string }).uid!.toLowerCase(),
      collections: memoryCollections(),
      crdtCollections: crdtMemoryCollections(),
      onError: (error) => errors.push(error),
    })
    srv.implement({ user: { echo: async ({ text }) => text } })
    const unhandled = await unhandledDuring(async () => {
      const { ws } = await connectRaw(url)
      await new Promise((resolve) => ws.on('close', resolve))
    })
    expect(unhandled).toEqual([])
    expect(errors).toEqual([expect.any(TypeError)])
    expect(await h.client(contract, { url, role: 'user', params: { uid: 'Ada' } }).echo({ text: 'ok' })).toBe('ok')
  })

  it("reports a payload one connection's encoding cannot carry instead of throwing in the adapter", async () => {
    const refusing: Serializer = {
      decode: jsonSerializer.decode,
      encode: (value) => {
        if ((value as { e?: string }).e === 'note') throw new RangeError('too deep')
        return jsonSerializer.encode(value)
      },
    }
    const { srv, url, errors } = await serve({ refusing })
    const picky = await connectRaw(`${url}/?encoding=refusing`)
    await waitFor(() => srv.local.connections.length === 1)
    await srv.room('r').add(srv.local.connections[0]!)
    expect(() => srv.room('r').broadcast('note' as never, {} as never)).not.toThrow()
    expect(errors).toEqual([{ error: expect.any(RangeError), name: 'r:r' }])
    picky.ws.close()
  })
})
