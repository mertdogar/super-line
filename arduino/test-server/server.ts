// The super-line server the Arduino library is tested against (`pnpm test:arduino`, `scripts/device_check.py`).
// Prints `READY <port> <apiKey> <peerPort>` once listening; the key connects as the `device` role. `peerPort` is a
// bare WebSocket peer that does what a super-line server never does, one behaviour per path.

import { createServer } from 'node:http'
import { WebSocketServer } from 'ws'
import { decode, encode } from '@msgpack/msgpack'
import * as z from 'zod'
import { defineContract, type Serializer } from '@super-line/core'
import { createSuperLineServer } from '@super-line/server'
import { webSocketServerTransport } from '@super-line/transport-websocket'
import { memoryCollections } from '@super-line/collections-memory'
import { authContract } from '@super-line/plugin-auth'
import { auth } from '@super-line/plugin-auth/server'

const surface = {
  echo: { input: z.unknown(), output: z.unknown() },
  time: { input: z.void(), output: z.object({ now: z.number() }) },
  notify: { input: z.object({ text: z.string() }), output: z.null() },
  drop: { input: z.void(), output: z.null() },
  blob: { input: z.object({ bytes: z.number().int().min(0).max(1_000_000) }), output: z.object({ data: z.string() }) },
  setReading: { input: z.object({ id: z.string(), room: z.string(), value: z.number() }), output: z.null() },
  removeReading: { input: z.object({ id: z.string() }), output: z.null() },
}

const contract = defineContract({
  shared: {
    serverToClient: {
      tick: { payload: z.object({ n: z.number() }), subscribe: true },
      notice: { payload: z.object({ text: z.string() }) },
      headline: { payload: z.object({ text: z.string() }), subscribe: true },
    },
  },
  roles: {
    guest: { clientToServer: surface },
    device: {
      clientToServer: {
        ...surface,
        me: { input: z.void(), output: z.object({ userId: z.string() }) },
        report: { input: z.object({ celsius: z.number() }), output: z.object({ from: z.string() }) },
      },
    },
  },
  collections: {
    readings: { schema: z.object({ id: z.string(), room: z.string(), value: z.number() }), key: 'id' },
    notes: {
      schema: z.object({ id: z.string(), group: z.string(), text: z.string(), score: z.number().nullable(), tags: z.array(z.string()) }),
      key: 'id',
    },
  },
  plugins: [authContract()],
})

// A connection that dials with `?encoding=msgpack` speaks MessagePack; every other one speaks JSON.
const msgpack: Serializer = {
  encode: (value) => encode(value, { ignoreUndefined: true }),
  decode: (data) => decode(typeof data === 'string' ? new TextEncoder().encode(data) : data),
}

const collections = memoryCollections()
const authKit = auth({ contract, collections, defaultRoles: ['device'], rejectUnauthenticated: true })

const http = createServer((req, res) => {
  if (req.url === '/health') return void res.writeHead(200, { 'content-type': 'text/plain' }).end('ok')
  // `/say?text=...` publishes the text on the `headline` topic (the EPaper example draws it).
  const url = new URL(req.url ?? '/', 'http://localhost')
  if (url.pathname === '/say') {
    srv.publish('headline', { text: url.searchParams.get('text') ?? '' })
    return void res.writeHead(200, { 'content-type': 'text/plain' }).end('ok')
  }
  res.writeHead(404).end()
})
const srv = createSuperLineServer(contract, {
  nodeKey: 'arduino-test',
  transports: [webSocketServerTransport({ server: http })],
  collections,
  authenticate: authKit.authenticate,
  identify: authKit.identify,
  plugins: [authKit.plugin],
  serializers: { msgpack },
  // Anyone reads `readings`; only the `setReading` and `removeReading` requests write it. Anyone reads and writes `notes`.
  policies: { readings: { read: () => undefined }, notes: { read: () => undefined, write: () => true } },
})

const handlers = {
  echo: (input: unknown) => input,
  time: () => ({ now: Date.now() }),
  notify: ({ text }: { text: string }, _ctx: unknown, conn: { emit: (event: 'notice', payload: { text: string }) => void }) => {
    conn.emit('notice', { text })
    return null
  },
  drop: (_input: void, _ctx: unknown, conn: { id: string }) => {
    setTimeout(() => srv.toConn(conn.id).close(), 20)
    return null
  },
  blob: ({ bytes }: { bytes: number }) => ({ data: 'x'.repeat(bytes) }),
  setReading: async (row: { id: string; room: string; value: number }) => {
    const readings = srv.collection('readings')
    await ((await readings.read(row.id)) ? readings.update(row) : readings.insert(row))
    return null
  },
  removeReading: async ({ id }: { id: string }) => {
    await srv.collection('readings').delete(id)
    return null
  },
}

srv.implement({
  guest: handlers,
  device: {
    ...handlers,
    me: (_input, ctx) => ({ userId: ctx.userId as string }),
    report: (_input, ctx) => ({ from: ctx.userId as string }),
  },
})

let n = 0
setInterval(() => srv.publish('tick', { n: n++ }), 1000)

const peerSockets = new WebSocketServer({ noServer: true })
const seen = { pings: 0, pongs: 0, reqs: 0, last: '' }
let log: string[] = []
const peer = createServer((req, res) => {
  if (req.url === '/seen') return void res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(seen))
  if (req.url === '/last') return void res.writeHead(200, { 'content-type': 'text/plain' }).end(seen.last)
  // `/log`: every text frame but the keepalive that `/line/...` connections sent since the last read, one per line.
  if (req.url === '/log') return void res.writeHead(200, { 'content-type': 'text/plain' }).end(log.splice(0).join('\n'))
  res.writeHead(404).end()
})
peer.on('upgrade', (req, socket, head) => {
  const url = new URL(req.url ?? '/', 'http://localhost')
  const path = url.pathname
  if (path === '/silent') return
  if (path === '/status') return void socket.end('HTTP/1.1 401 Unauthorized\r\nContent-Length: 0\r\n\r\n')
  if (path === '/bad-accept')
    return void socket.write(
      'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: AAAAAAAAAAAAAAAAAAAAAAAAAAA=\r\n\r\n',
    )
  // `/line/query` only upgrades when the query decodes to these exact values.
  if (path === '/line/query' && (url.searchParams.get('role') !== 'a b&c' || url.searchParams.get('token') !== 'x/y=z?'))
    return void socket.end('HTTP/1.1 400 Bad Request\r\nContent-Length: 0\r\n\r\n')
  if (path === '/line/jwt' && url.searchParams.get('jwt') !== 'a.b.c') return void socket.end('HTTP/1.1 400 Bad Request\r\nContent-Length: 0\r\n\r\n')
  peerSockets.handleUpgrade(req, socket, head, (ws) => {
    const held: { i: number; m: string; d?: unknown }[] = []
    ws.on('message', (data, isBinary) => {
      // A binary frame of a `/line/...` connection is MessagePack: the log gets what it decodes to.
      const text = !isBinary ? data.toString() : path.startsWith('/line/') ? JSON.stringify(decode(data as Buffer)) : ''
      if (text === '{"t":"ping"}') seen.pings++
      if (text === '{"t":"pong"}') seen.pongs++
      else if (text !== '{"t":"ping"}' && path.startsWith('/line/')) log.push(text)
      if (text.startsWith('{"t":"req"')) {
        seen.reqs++
        seen.last = text
      }
      if (path === '/line/revoke' && text.startsWith('{"t":"req"')) return void ws.close(4401, 'revoked')
      // `/line/reverse` holds every request until one named `go`, then answers them newest first; `fail` gets an `err`.
      if (path === '/line/reverse') {
        const req = JSON.parse(text) as { t: string; i: number; m: string; d?: unknown }
        if (req.t !== 'req') return
        held.push(req)
        if (req.m !== 'go') return
        for (const { i, m, d } of held.splice(0).reverse())
          ws.send(
            m === 'fail'
              ? JSON.stringify({ t: 'err', i, code: 'TEAPOT', m: 'short and stout', d: { why: d ?? null } })
              : JSON.stringify({ t: 'res', i, d: { m, d: d ?? null } }),
          )
        return
      }
      if (path !== '/line/quiet') ws.send(data, { binary: isBinary })
    })
    ws.on('pong', (data) => ws.send(`pong:${data.toString()}`))
    // `/line/...` paths open the way a super-line server does, with an `env` frame.
    if (path.startsWith('/line/')) ws.send(path === '/line/env' ? '{"t":"env","d":{"base":"https://cdn.example"}}' : '{"t":"env","d":null}')
    // `/line/env` changes the env once the client has sent anything.
    if (path === '/line/env') ws.once('message', () => ws.send('{"t":"env","d":{"base":"https://other.example"}}'))
    if (path === '/line/ping') ws.send('{"t":"ping"}')
    if (path === '/line/sreq') {
      const sreq = { t: 'sreq', i: 3, m: 'confirm', d: { question: 'ok?' } }
      ws.send(url.searchParams.get('encoding') === 'msgpack' ? encode(sreq) : JSON.stringify(sreq))
    }
    // `/line/rows` answers a `csub` with a change first and the snapshot after it, the order a real server can produce.
    // `/line/flood` answers it with nine changes and no snapshot.
    if (path === '/line/rows' || path === '/line/flood')
      ws.on('message', (data) => {
        const frame = JSON.parse(data.toString()) as { t: string; i: number; n: string }
        if (frame.t !== 'csub') return
        const change = (value: number) => JSON.stringify({ t: 'cchg', n: frame.n, k: 'update', id: 'r1', d: { id: 'r1', room: 'a', value } })
        if (path === '/line/flood') return void Array.from({ length: 9 }, (_, value) => ws.send(change(value)))
        ws.send(change(2))
        ws.send(JSON.stringify({ t: 'cchg', n: 'other', k: 'delete', id: 'x' }))
        ws.send(JSON.stringify({ t: 'res', i: frame.i, d: [{ id: 'r1', room: 'a', value: 1 }, { id: 'r2', room: 'a', value: 5 }, { nokey: true }] }))
      })
    // `/line/notes` answers a `csub` with an empty snapshot and then a change for each of four rows, whatever the query:
    // the board's own filter decides which it keeps.
    if (path === '/line/notes')
      ws.on('message', (data) => {
        const frame = JSON.parse(data.toString()) as { t: string; i: number; n: string }
        if (frame.t !== 'csub') return
        ws.send(JSON.stringify({ t: 'res', i: frame.i, d: [] }))
        const rows = [
          { id: 'q1a', group: 'q1', text: 'Alpha', score: 1, tags: ['red'] },
          { id: 'q1b', group: 'q1', text: 'beta', score: 5, tags: ['blue'] },
          { id: 'q1c', group: 'q1', text: 'alto', score: 9, tags: [] },
          { id: 'q1d', group: 'q1', text: 'gamma', score: null, tags: ['red'] },
        ]
        for (const d of rows) ws.send(JSON.stringify({ t: 'cchg', n: frame.n, k: 'update', id: d.id, d }))
      })
    // `/stall` starts a ten-byte text message and sends one byte of it.
    if (path === '/stall') socket.write(Buffer.from([0x81, 10, 0x7b]))
    if (path === '/line/vanish') setTimeout(() => ws.terminate(), 50)
    if (path === '/fragments') {
      ws.send('one ', { fin: false })
      ws.ping('between')
      ws.send('two ', { fin: false })
      ws.send('three', { fin: true })
    }
    if (path === '/binary') {
      ws.send(new Uint8Array([1, 2, 3]))
      ws.send('after')
    }
    if (path === '/close') ws.close()
    if (path === '/vanish') ws.terminate()
  })
})
peer.listen(0, '127.0.0.1')

http.listen(Number(process.env.PORT ?? 0), '0.0.0.0', async () => {
  const device = await authKit.users.create({ displayName: 'board', roles: ['device'] })
  const { key } = await authKit.apiKeys.create(device.id, { role: 'device', label: 'board' })
  const address = http.address()
  const port = (a: ReturnType<typeof http.address>) => (typeof a === 'object' && a ? a.port : 0)
  console.log(`READY ${port(address)} ${key} ${port(peer.address())}`)
})
