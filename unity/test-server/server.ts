// The real TS server the C# client is tested against (`pnpm test:unity`). Prints `READY <port>` once listening.
// Each test connects with its own `user` param, so tests never share server-side state.

import { createServer } from 'node:http'
import * as z from 'zod'
import { SuperLineError, defineContract } from '@super-line/core'
import { createSuperLineServer } from '@super-line/server'
import { webSocketServerTransport } from '@super-line/transport-websocket'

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

await srv.ready
http.listen(Number(process.env.PORT ?? 0), () => {
  const address = http.address()
  console.log(`READY ${typeof address === 'object' && address ? address.port : ''}`)
})
