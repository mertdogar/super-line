// The real TS server the C# client is tested against (`pnpm test:unity`). Prints `READY <port> <authPort> <mpPort>` once listening.
// Each test connects with its own `user` param, so tests never share server-side state.

import { createServer } from 'node:http'
import * as z from 'zod'
import { SuperLineError, defineContract } from '@super-line/core'
import { createSuperLineServer } from '@super-line/server'
import { webSocketServerTransport } from '@super-line/transport-websocket'
import { memoryCollections } from '@super-line/collections-memory'
import { authContract } from '@super-line/plugin-auth'
import { auth } from '@super-line/plugin-auth/server'
import { defineWorld, multiplayerContract, reject } from '@super-line/plugin-multiplayer'
import { multiplayer } from '@super-line/plugin-multiplayer/server'

const contract = defineContract({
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
  },
})

// A second server with first-party auth: guest + user, email/password, and `GET /mint?userId=` vending a signed
// assertion the way a host backend would (the client then connects with `?jwt=`).
const authApp = defineContract({
  roles: { user: { clientToServer: { hello: { input: z.null(), output: z.string() } } } },
  plugins: [authContract()],
})
const authBackend = memoryCollections()
const authKit = auth({ contract: authApp, collections: authBackend, defaultRoles: ['user'], jwt: { secret: 'unity-test-only' } })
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
  plugins: [authKit.plugin],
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

await Promise.all([srv.ready, authSrv.ready, mpSrv.ready])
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
console.log(`READY ${port} ${authPort} ${mpPort}`)
