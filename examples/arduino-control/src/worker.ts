import { decode, encode } from '@msgpack/msgpack'
import { cloudflareCollections } from '@super-line/collections-cloudflare'
import { SuperLineError, type Serializer } from '@super-line/core'
import { createSuperLineServer } from '@super-line/server'
import { createDurableNode, routeToNode } from '@super-line/transport-cloudflare'
import { type AuthEnv, createAuth } from './auth'
import { type Activity, type Reading, contract } from './contract'

interface Env extends AuthEnv {
  NODE: DurableObjectNamespace
}

// The Worker checks who is connecting and names them in these headers. An object never sees a cookie or a key.
const USER_ID = 'x-control-user'
const ROLE = 'x-control-role'
const LABEL = 'x-control-label'
// The object that boards with no key reach.
const GUESTS = 'guests'

interface Who {
  userId: string
  label: string
  encoding: string
  origin: string
}

const header = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value)

// A board that dials with `?encoding=msgpack` speaks MessagePack; every other connection speaks JSON.
const msgpack: Serializer = {
  encode: (value) => encode(value, { ignoreUndefined: true }),
  decode: (data) => decode(typeof data === 'string' ? new TextEncoder().encode(data) : data),
}

// One object per account, named by the account's id: its boards, its page and its rows.
export class LineNode extends createDurableNode((ctx, _env: Env, base) => {
  const server = createSuperLineServer(contract, {
    ...base,
    collections: cloudflareCollections(ctx.storage, contract.collections),
    serializers: { msgpack },
    // Everyone on the account's object reads its rows; a signed-in board or page writes `readings`.
    policies: { readings: { read: () => undefined, write: (principal) => principal !== undefined }, frame: { read: () => undefined } },
    authenticate: (handshake) => {
      const origin = new URL((handshake.raw as Request).url).origin
      const userId = header(handshake.headers[USER_ID])
      if (userId === undefined) {
        if (handshake.query.role === 'guest') return { role: 'guest' as const, ctx: { origin } }
        throw new SuperLineError('UNAUTHORIZED', 'sign in first')
      }
      const label = decodeURIComponent(header(handshake.headers[LABEL]) ?? '')
      const who: Who = { userId, label, encoding: handshake.query.encoding ?? 'json', origin }
      return header(handshake.headers[ROLE]) === 'device' ? { role: 'device' as const, ctx: who } : { role: 'sender' as const, ctx: who }
    },
    identify: (conn) => (conn.ctx as Partial<Who>).userId,
    onConnection: (conn, who) => {
      if (conn.role === 'device') log({ board: conn.id, label: (who as Who).label, kind: 'connect' })
    },
    onDisconnect: (conn, who) => {
      if (conn.role === 'device') log({ board: conn.id, label: (who as Who).label, kind: 'disconnect' })
    },
  })

  const devices = () => server.local.connections.filter((conn) => conn.role === 'device')
  const reach = (board?: string) => devices().filter((conn) => board === undefined || conn.id === board)
  const log = (entry: Omit<Activity, 'at'>) => server.forRole('sender').publish('activity', { at: Date.now(), ...entry })
  const asked = (conn: { id: string }, who: Who, name: string, input?: unknown) => log({ board: conn.id, label: who.label, kind: 'request', name, input })

  const readings = server.collection('readings')
  const rows = {
    setReading: async (row: Reading) => {
      await ((await readings.read(row.id)) ? readings.update(row) : readings.insert(row))
      return null
    },
    removeReading: async ({ id }: { id: string }) => {
      if (await readings.read(id)) await readings.delete(id)
      return null
    },
  }

  const frame = server.collection('frame')

  // `ticks` asks for a burst on the `tick` topic. The alarm sends one a second and stops by itself, so an idle
  // object sleeps.
  const tick = async () => {
    const burst = ctx.storage.kv.get<{ left: number; n: number }>('ticks')
    if (!burst || burst.left <= 0) return
    server.forRole('device').publish('tick', { n: burst.n })
    ctx.storage.kv.put('ticks', { left: burst.left - 1, n: burst.n + 1 })
    if (burst.left > 1) await ctx.storage.setAlarm(Date.now() + 1000)
  }

  const implemented = server.implement({
    guest: {
      signIn: async ({ email, password }, { origin }) => {
        const { token } = await createAuth(_env, origin)
          .api.signInEmail({ body: { email, password } })
          .catch((error: Error) => {
            throw new SuperLineError('UNAUTHORIZED', error.message)
          })
        return { token }
      },
      time: () => ({ now: Date.now() }),
      echo: (input) => input,
    },
    sender: {
      ...rows,
      boards: () => ({
        boards: devices().map((conn) => {
          const { label, encoding } = conn.ctx as Who
          return { id: conn.id, label, encoding, connectedAt: conn.connectedAt }
        }),
      }),
      say: ({ text }) => {
        server.forRole('device').publish('headline', { text })
        return { devices: devices().length }
      },
      led: ({ on, board }) => {
        const to = reach(board)
        for (const conn of to) conn.emit('led', { on })
        return { devices: to.length }
      },
      screen: ({ layout, board }) => {
        const to = reach(board)
        for (const conn of to) conn.emit('screen', { layout })
        return { devices: to.length }
      },
      ticks: async ({ count }) => {
        ctx.storage.kv.put('ticks', { left: count, n: 0 })
        await ctx.storage.setAlarm(Date.now() + 1000)
        return { devices: devices().length }
      },
      kick: () => {
        const dropped = devices()
        for (const conn of dropped) conn.close()
        return { kicked: dropped.length }
      },
      // One row per strip, each its own change, so no message to a board holds more than one. A board draws
      // the picture once all eight carry the same `rev`.
      show: async ({ scene, strips }) => {
        ctx.storage.kv.put('scene', scene)
        const rev = Date.now()
        for (const [at, data] of strips.entries()) {
          const row = { id: String(at), rev, data }
          await ((await frame.read(row.id)) ? frame.update(row) : frame.insert(row))
        }
        return { devices: devices().length }
      },
      clear: async () => {
        for (let at = 0; at < 8; at++) if (await frame.read(String(at))) await frame.delete(String(at))
        return { devices: devices().length }
      },
      scene: () => ({ scene: ctx.storage.kv.get<Record<string, unknown>>('scene') ?? null }),
    },
    device: {
      setReading: (row, who, conn) => {
        asked(conn, who, 'setReading', row)
        return rows.setReading(row)
      },
      removeReading: (input, who, conn) => {
        asked(conn, who, 'removeReading', input)
        return rows.removeReading(input)
      },
      echo: (input, who, conn) => {
        asked(conn, who, 'echo', input)
        return input
      },
      time: (_input, who, conn) => {
        asked(conn, who, 'time')
        return { now: Date.now() }
      },
      me: (_input, who, conn) => {
        asked(conn, who, 'me')
        return { userId: who.userId, label: who.label }
      },
      notify: ({ text }, who, conn) => {
        asked(conn, who, 'notify', { text })
        conn.emit('notice', { text })
        return null
      },
      report: (input, who, conn) => {
        asked(conn, who, 'report', input)
        return { from: who.userId }
      },
      drop: (_input, who, conn) => {
        asked(conn, who, 'drop')
        setTimeout(() => server.toConn(conn.id).close(), 20)
        return null
      },
      blob: ({ bytes }, who, conn) => {
        asked(conn, who, 'blob', { bytes })
        return { data: 'x'.repeat(bytes) }
      },
    },
  })
  return Object.assign(implemented, { tick })
}) {
  alarm() {
    return this.server.tick()
  }
}

// Who is connecting: a board by its key, or an account by the page's session cookie or by a board's sign-in token.
async function caller(request: Request, url: URL, env: Env) {
  const auth = createAuth(env, url.origin)
  const role = url.searchParams.get('role')
  const key = url.searchParams.get('apiKey')
  if (key !== null) {
    const { key: found } = await auth.api.verifyApiKey({ body: { key } })
    return found && role === 'device' ? { userId: found.referenceId, role, label: found.name ?? 'board' } : undefined
  }
  if (role !== 'sender' && role !== 'device') return undefined
  const token = url.searchParams.get('token')
  // A cookie counts only from this site's own page, so no other site can open a socket as its visitor.
  const fromPage = request.headers.get('origin') === url.origin
  const headers = token !== null ? new Headers({ authorization: `Bearer ${token}` }) : fromPage ? request.headers : undefined
  const session = headers && (await auth.api.getSession({ headers }))
  return session ? { userId: session.user.id, role, label: session.user.name } : undefined
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url)
    if (url.pathname.startsWith('/api/auth/')) return createAuth(env, url.origin).handler(request)
    if (url.pathname !== '/ws') return new Response('Not found', { status: 404 })
    const who = await caller(request, url, env)
    const headers = new Headers(request.headers)
    for (const name of [USER_ID, ROLE, LABEL]) headers.delete(name)
    if (who) {
      headers.set(USER_ID, who.userId)
      headers.set(ROLE, who.role)
      headers.set(LABEL, encodeURIComponent(who.label))
    }
    // An object refuses a connection that has no account and is not a guest, which closes the socket 4401.
    return routeToNode(new Request(request, { headers }), env.NODE, { name: () => who?.userId ?? GUESTS })
  },
} satisfies ExportedHandler<Env>
