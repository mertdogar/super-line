import { cloudflareCollections } from '@super-line/collections-cloudflare'
import { SuperLineError } from '@super-line/core'
import { defineWorld } from '@super-line/plugin-multiplayer'
import type { AuthUser } from '@super-line/plugin-auth'
import { chat } from '@super-line/plugin-chat/server'
import { multiplayer } from '@super-line/plugin-multiplayer/server'
import { createSuperLineServer } from '@super-line/server'
import { createDurableNode, routeToNode } from '@super-line/transport-cloudflare'
import { betterAuth } from 'better-auth'
import { Hono } from 'hono'
import { contract } from './contract.js'
import { arena, layout } from './world.js'

interface Env {
  DB: D1Database
  WORLDS: DurableObjectNamespace
  BETTER_AUTH_SECRET: string
  MAX_PLAYERS?: string
  FRAMES?: string
  OPERATOR_KEY: string
}

interface Player {
  userId: string
  name: string
}

const USER_ID = 'x-arena-user-id'
const USER_NAME = 'x-arena-user-name'

const authOf = (env: Env, url: string) =>
  betterAuth({
    database: env.DB,
    secret: env.BETTER_AUTH_SECRET,
    baseURL: new URL(url).origin,
    emailAndPassword: { enabled: true },
  })

// Two tabs of one player can connect at once; the second write finds the first one's row.
const unlessConflict = (err: unknown) => {
  if (!(err instanceof SuperLineError && err.code === 'CONFLICT')) throw err
}

const header = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value)

// One Durable Object per world, reached by name. It trusts the identity headers the Worker sets; it never sees a cookie.
export class WorldNode extends createDurableNode((ctx, env: Env, base) => {
  const name = ctx.id.name
  if (name === undefined) throw new Error('WorldNode must be reached by name')
  const mp = multiplayer<typeof arena, Player>({
    world: env.MAX_PLAYERS ? defineWorld({ ...arena, maxPlayers: Number(env.MAX_PLAYERS) }) : arena,
    onlyWorld: name,
    stats: true,
    frames: env.FRAMES === 'whole' ? 'whole' : 'patch',
    initialState: (world) => ({ ...arena.initialState(), walls: layout(world) }),
    authorize: ({ joiner, ctx }) => (joiner.userId ? { profile: { name: ctx.name.slice(0, 64) } } : false),
  })
  const chatKit = chat({ contract })
  // One world, one channel. It lives in this object's storage, as the world's state does.
  let channel: Promise<string> | undefined
  const worldChannel = () =>
    (channel ??= chatKit.channels
      .find({ limit: 1 })
      .then(async ([found]) => found?.id ?? (await chatKit.channels.create({ name })).id)
      .catch((err: unknown) => {
        channel = undefined
        throw err
      }))
  // Chat shows names from `users` and only lets members send, so a player gets both before the socket opens.
  const enter = async ({ userId, name: displayName }: Player) => {
    const users = srv.collection('users')
    const known = (await users.read(userId)) as AuthUser | undefined
    if (!known)
      await users.insert({ id: userId, displayName, roles: ['user'], createdAt: Date.now() }).catch(unlessConflict)
    else if (known.displayName !== displayName) await users.update({ ...known, displayName })
    const channelId = await worldChannel()
    if (!(await chatKit.members.get(channelId, userId)))
      await chatKit.members.add(channelId, userId).catch(unlessConflict)
  }
  const operator = (key: string) => {
    if (key !== env.OPERATOR_KEY) throw new SuperLineError('FORBIDDEN', 'Wrong operator key')
  }
  const srv = createSuperLineServer(contract, {
    ...base,
    collections: cloudflareCollections(ctx.storage, contract.collections),
    authenticate: async (handshake) => {
      const userId = header(handshake.headers[USER_ID])
      if (!userId) throw new SuperLineError('UNAUTHORIZED', 'Sign in first')
      const player: Player = { userId, name: decodeURIComponent(header(handshake.headers[USER_NAME]) ?? '') }
      await enter(player)
      return { role: 'user' as const, ctx: player }
    },
    identify: (conn) => (conn.ctx as Player).userId,
    // plugin-chat policies its own collections. The two directory collections are this contract's to open.
    policies: { users: { read: () => undefined }, userPresence: { read: () => undefined } },
    plugins: [mp.plugin, chatKit.plugin],
  })
  srv.implement({
    user: {
      arenaNewLayout: async ({ key }) => {
        operator(key)
        const ok = await mp.worlds.run(name, (s) => {
          s.walls = layout(`${name}:${Date.now()}`)
        })
        return { ok }
      },
      arenaRemove: async ({ key, player, reason }) => {
        operator(key)
        return { ok: await mp.worlds.removeSeat(name, player, { reason }) }
      },
    },
  })
  return srv
}) {}

const app = new Hono<{ Bindings: Env }>()

app.on(['GET', 'POST'], '/api/auth/*', (c) => authOf(c.env, c.req.url).handler(c.req.raw))

// Files in ./dist are served before this runs. Only the socket path reaches a world: every request wakes it.
app.get('/ws', async (c) => {
  const world = c.req.query('world')
  if (!world) return c.text('Missing ?world=', 400)
  const session = await authOf(c.env, c.req.url).api.getSession({ headers: c.req.raw.headers })
  if (!session) {
    if (c.req.header('upgrade') !== 'websocket') return c.text('Unauthorized', 401)
    // The client stops reconnecting only on close code 4401; an HTTP 401 on the upgrade would make it retry forever.
    const { 0: client, 1: server } = new WebSocketPair()
    server.accept()
    server.close(4401, 'unauthorized')
    return new Response(null, { status: 101, webSocket: client })
  }
  const headers = new Headers(c.req.raw.headers)
  headers.set(USER_ID, session.user.id)
  headers.set(USER_NAME, encodeURIComponent(session.user.name))
  return routeToNode(new Request(c.req.raw, { headers }), c.env.WORLDS, { name: () => world })
})

export default app
