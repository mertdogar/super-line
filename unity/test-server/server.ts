// The real TS server the C# client is tested against (`pnpm test:unity`). Prints `READY <port> <authPort> <mpPort> <fastPort> <relayPort>` once listening.
// Each test connects with its own `user` param, so tests never share server-side state.

import { createServer } from 'node:http'
import { WebSocketServer, type WebSocket } from 'ws'
import * as z from 'zod'
import { SuperLineError, and, defineContract, eq, neq } from '@super-line/core'
import { createSuperLineServer } from '@super-line/server'
import { webSocketServerTransport } from '@super-line/transport-websocket'
import { memoryCollections } from '@super-line/collections-memory'
import { authContract } from '@super-line/plugin-auth'
import { auth } from '@super-line/plugin-auth/server'
import { chatContract } from '@super-line/plugin-chat'
import { chat } from '@super-line/plugin-chat/server'
import { defineWorld, multiplayerContract, reject } from '@super-line/plugin-multiplayer'
import { multiplayer } from '@super-line/plugin-multiplayer/server'
import type { FastPathServer } from '@super-line/plugin-multiplayer'

const note = z.object({ id: z.string(), owner: z.string(), n: z.number(), tag: z.string().nullable() })
const contract = defineContract({
  collections: { notes: { schema: note, key: 'id' }, vault: { schema: z.object({ id: z.string() }), key: 'id' } },
  shared: {
    serverToClient: {
      tick: { payload: z.object({ n: z.number() }), subscribe: true },
      secret: { payload: z.object({ n: z.number() }), subscribe: true },
      notice: { payload: z.object({ text: z.string() }) },
      ask: { input: z.object({ q: z.string() }), output: z.object({ a: z.string() }) },
    },
  },
  roles: {
    user: {
      env: z.object({ user: z.string(), level: z.number() }),
      clientToServer: {
        echo: { input: z.unknown(), output: z.unknown() },
        fail: { input: z.object({ code: z.string(), message: z.string() }), output: z.null() },
        slow: { input: z.object({ ms: z.number() }), output: z.object({ waited: z.number() }) },
        emitNotice: { input: z.object({ text: z.string() }), output: z.null() },
        publishTick: { input: z.object({ n: z.number() }), output: z.null() },
        askMe: { input: z.object({ q: z.string() }), output: z.unknown() },
        setLevel: { input: z.object({ level: z.number() }), output: z.null() },
        kick: { input: z.null(), output: z.null() },
        putNote: { input: note, output: z.null() },
        delNote: { input: z.object({ id: z.string() }), output: z.null() },
      },
    },
  },
})

const http = createServer()
const srv = createSuperLineServer(contract, {
  transports: [webSocketServerTransport({ server: http })],
  authenticate: (h) => {
    if (h.query.token === 'bad') throw new SuperLineError('UNAUTHORIZED', 'bad token')
    const user = h.query.user ?? 'anon'
    return { role: 'user' as const, ctx: { user }, env: { user, level: 1 } }
  },
  identify: (conn) => (conn.ctx as { user: string }).user,
  collections: memoryCollections(),
  // `notes`: a connection reads its own user's rows, minus those tagged `hidden`. `vault` has no policy: refused.
  policies: { notes: { read: (principal) => and(eq('owner', principal), neq('tag', 'hidden')) } },
  use: [
    (_ctx, info, next) => {
      if (info.kind === 'subscribe' && info.name === 'secret') throw new SuperLineError('FORBIDDEN', 'not for you')
      return next()
    },
  ],
})

srv.implement({
  user: {
    echo: (input) => input,
    fail: ({ code, message }) => {
      throw new SuperLineError(code, message, { detail: true })
    },
    slow: async ({ ms }) => {
      await new Promise((r) => setTimeout(r, ms))
      return { waited: ms }
    },
    emitNotice: ({ text }, _ctx, conn) => {
      conn.emit('notice', { text })
      return null
    },
    publishTick: ({ n }) => {
      srv.publish('tick', { n })
      return null
    },
    askMe: ({ q }, _ctx, conn) => srv.toConn(conn.id).request('ask', { q }),
    setLevel: ({ level }, ctx, conn) => {
      conn.setEnv({ user: ctx.user, level })
      return null
    },
    kick: (_input, _ctx, conn) => {
      setTimeout(() => srv.toConn(conn.id).close(), 20)
      return null
    },
    putNote: async (row) => {
      const notes = srv.collection('notes')
      if (await notes.read(row.id)) await notes.update(row)
      else await notes.insert(row)
      return null
    },
    delNote: async ({ id }) => {
      await srv.collection('notes').delete(id)
      return null
    },
  },
})

// A second server with first-party auth: guest + user, email/password, and `GET /mint?userId=` vending a signed
// assertion the way a host backend would (the client then connects with `?jwt=`).
const authApp = defineContract({
  roles: { user: { clientToServer: { hello: { input: z.null(), output: z.string() } } } },
  plugins: [authContract(), chatContract()],
})
const authBackend = memoryCollections()
const authKit = auth({ contract: authApp, collections: authBackend, defaultRoles: ['user'], jwt: { secret: 'unity-test-only' } })
const chatKit = chat({ contract: authApp })
const authHttp = createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://localhost')
  if (url.pathname !== '/mint') return void res.writeHead(404).end()
  const { token } = await authKit.tokens.mintSigned(url.searchParams.get('userId') ?? '')
  res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ token }))
})
const authSrv = createSuperLineServer(authApp, {
  nodeKey: 'unity-test-auth',
  transports: [webSocketServerTransport({ server: authHttp })],
  collections: authBackend,
  authenticate: authKit.authenticate,
  identify: authKit.identify,
  plugins: [authKit.plugin, chatKit.plugin],
})
authSrv.implement({ user: { hello: (_input, ctx) => `hello ${(ctx as { userId: string }).userId}` } })

// A third server with one ticking world in patch frames: players move by `dx`, `onTick` drifts them by `vx`, and a
// shared `count` only commands change. `kick` ends a seat server-side; `drop` closes the connection.
const arena = defineWorld({
  state: z.object({
    players: z.record(z.string(), z.object({ x: z.number(), vx: z.number() })),
    count: z.number(),
    ticks: z.number(),
  }),
  command: z.discriminatedUnion('type', [
    z.object({ type: z.literal('move'), dx: z.number() }),
    z.object({ type: z.literal('drift'), vx: z.number() }),
    z.object({ type: z.literal('locked') }),
    z.object({ type: z.literal('shout'), text: z.string() }),
  ]),
  message: z.object({ text: z.string() }),
  tickRate: 20,
  maxPlayers: 8,
  initialState: () => ({ players: {}, count: 0, ticks: 0 }),
  onJoin(state, { player }) {
    state.players[player] = { x: 0, vx: 0 }
  },
  onLeave(state, { player }) {
    delete state.players[player]
  },
  onCommand(state, command, { player, broadcast }) {
    const me = state.players[player]!
    if (command.type === 'locked') reject('LOCKED', 'not now')
    if (command.type === 'shout') return broadcast({ text: command.text })
    if (command.type === 'move') me.x += command.dx
    if (command.type === 'drift') me.vx = command.vx
    state.count++
  },
  onTick(state) {
    state.ticks++
    for (const p of Object.values(state.players)) p.x += p.vx
  },
})
const mpFragment = multiplayerContract(arena)
const mpApp = defineContract({
  roles: {
    user: {
      clientToServer: {
        kick: { input: z.object({ world: z.string() }), output: z.boolean() },
        drop: { input: z.null(), output: z.null() },
      },
    },
  },
  plugins: [mpFragment],
})
const mpKit = multiplayer({ world: arena, onlyWorld: null, authorize: () => true, frames: 'patch', stats: true })
const mpHttp = createServer()
const mpSrv = createSuperLineServer(mpApp, {
  transports: [webSocketServerTransport({ server: mpHttp })],
  collections: memoryCollections(),
  authenticate: (h) => ({ role: 'user' as const, ctx: { user: h.query.user ?? 'anon' } }),
  identify: (conn) => (conn.ctx as { user: string }).user,
  plugins: [mpKit.plugin],
})
mpSrv.implement({
  user: {
    kick: ({ world }, ctx) => mpKit.worlds.removeSeat(world, (ctx as { user: string }).user, { reason: 'kicked' }),
    drop: (_input, _ctx, conn) => {
      setTimeout(() => mpSrv.toConn(conn.id).close(), 20)
      return null
    },
  },
})

// A fourth server: a world with a fast path. The path is a binary WebSocket per link on its own port (`/?token=`), a
// stand-in for a datagram channel; the C# provider makes it lossy. Signaling: `{ step: 'offer', token }` binds the
// socket that connected with that token, `{ step: 'done' }` confirms. `cut` closes a player's live path, `handled`
// lists the command ids the world ran for real, `downMaxBytes` caps what the server may send on a path.
const fastArena = defineWorld({
  state: z.object({ players: z.record(z.string(), z.object({ x: z.number() })), shots: z.number() }),
  command: z.discriminatedUnion('type', [
    z.object({ type: z.literal('move'), dx: z.number(), id: z.number() }),
    z.object({ type: z.literal('fire') }),
  ]),
  tickRate: 20,
  sendRate: 20,
  maxPlayers: 8,
  initialState: () => ({ players: {}, shots: 0 }),
  fast: (command) => command.type !== 'fire',
  onJoin(state, { player }) {
    state.players[player] = { x: 0 }
  },
  onLeave(state, { player }) {
    delete state.players[player]
  },
  onCommand(state, command, { player, predicting }) {
    if (command.type === 'fire') {
      state.shots++
      return
    }
    if (!predicting) (handled[player] ??= []).push(command.id)
    state.players[player]!.x += command.dx
  },
})
const handled: Record<string, number[]> = {}
const sockets = new Map<string, WebSocket>()
const live = new Map<string, { close(): void }>()
let downMaxBytes: number | undefined
const relayHttp = createServer()
new WebSocketServer({ server: relayHttp }).on('connection', (socket, req) => {
  const url = new URL(req.url ?? '/', 'http://localhost')
  // `/close` ends the socket with 4403 and the request's Authorization header as the reason.
  if (url.pathname === '/close') return socket.close(4403, req.headers.authorization ?? 'none')
  const token = url.searchParams.get('token') ?? ''
  sockets.set(token, socket)
  socket.on('close', () => sockets.delete(token))
})
const relay: FastPathServer = {
  accept(seat, on) {
    let socket: WebSocket | undefined
    let down = false
    const fail = () => {
      if (down) return
      down = true
      on.down()
    }
    const link = {
      async signal(payload: unknown) {
        const { step, token } = payload as { step: string; token: string }
        if (step === 'offer') {
          socket = sockets.get(token)
          if (!socket) throw new Error('unknown token')
          socket.on('message', (data: Buffer) => on.message(new Uint8Array(data)))
          socket.on('close', fail)
          live.set(seat.player, link)
          return { step: 'answer' }
        }
        if (step === 'done' && socket) return { step: 'ready' }
        throw new Error(`unexpected signal ${step}`)
      },
      get maxBytes() {
        return downMaxBytes
      },
      send(data: Uint8Array) {
        if (socket?.readyState === socket?.OPEN) socket?.send(data, { binary: true })
      },
      close() {
        down = true
        if (live.get(seat.player) === link) live.delete(seat.player)
        socket?.close()
      },
    }
    return link
  },
}
const fastFragment = multiplayerContract(fastArena)
const fastApp = defineContract({
  roles: {
    user: {
      clientToServer: {
        cut: { input: z.null(), output: z.boolean() },
        handled: { input: z.null(), output: z.array(z.number()) },
        downMaxBytes: { input: z.object({ bytes: z.number().nullable() }), output: z.null() },
      },
    },
  },
  plugins: [fastFragment],
})
const fastKit = multiplayer({ world: fastArena, onlyWorld: null, authorize: () => true, stats: true, fastPath: relay })
const fastHttp = createServer()
const fastSrv = createSuperLineServer(fastApp, {
  transports: [webSocketServerTransport({ server: fastHttp })],
  collections: memoryCollections(),
  authenticate: (h) => ({ role: 'user' as const, ctx: { user: h.query.user ?? 'anon' } }),
  identify: (conn) => (conn.ctx as { user: string }).user,
  plugins: [fastKit.plugin],
})
const userOf = (ctx: unknown) => (ctx as { user: string }).user
fastSrv.implement({
  user: {
    cut: (_input, ctx) => {
      const link = live.get(userOf(ctx))
      link?.close()
      return link !== undefined
    },
    handled: (_input, ctx) => handled[userOf(ctx)] ?? [],
    downMaxBytes: ({ bytes }) => {
      downMaxBytes = bytes ?? undefined
      return null
    },
  },
})

await Promise.all([srv.ready, authSrv.ready, mpSrv.ready, fastSrv.ready])
const listen = (server: ReturnType<typeof createServer>, port: number): Promise<number> =>
  new Promise((resolve) =>
    server.listen(port, () => {
      const address = server.address()
      resolve(typeof address === 'object' && address ? address.port : 0)
    }),
  )
const port = await listen(http, Number(process.env.PORT ?? 0))
const authPort = await listen(authHttp, Number(process.env.AUTH_PORT ?? 0))
const mpPort = await listen(mpHttp, Number(process.env.MP_PORT ?? 0))
const fastPort = await listen(fastHttp, 0)
const relayPort = await listen(relayHttp, 0)
console.log(`READY ${port} ${authPort} ${mpPort} ${fastPort} ${relayPort}`)
