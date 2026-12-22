import { cloudflareCollections } from '@super-line/collections-cloudflare'
import { crdtCloudflareCollections } from '@super-line/collections-crdt-cloudflare'
import { SuperLineError } from '@super-line/core'
import type { AuthUser, AuthUserPresence } from '@super-line/plugin-auth'
import { chat as chatKitFactory } from '@super-line/plugin-chat/server'
import { createSuperLineServer } from '@super-line/server'
import { createDurableNode, routeToNode } from '@super-line/transport-cloudflare'
import { betterAuth } from 'better-auth'
import { organization } from 'better-auth/plugins'
import { chat, NOTE_KIND } from './contract.js'

interface Env {
  DB: D1Database
  ORGS: DurableObjectNamespace<OrgNode>
  BETTER_AUTH_SECRET: string
}

interface OrgUser {
  userId: string
  name: string
  /** The id of their D1 `member` row. Being invited back creates a new one. */
  membershipId: string
}

const USER_ID = 'x-chat-user-id'
const USER_NAME = 'x-chat-user-name'
const MEMBERSHIP_ID = 'x-chat-membership-id'
const DEFAULT_CHANNELS = ['general', 'random']
const DOCUMENT_ROOM = 'document:'

// Two tabs of one person can connect at once; the second write finds the first one's row.
const unlessConflict = (err: unknown) => {
  if (!(err instanceof SuperLineError && err.code === 'CONFLICT')) throw err
}

const header = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value)

/**
 * One org is one Durable Object is one super-line node, reached by the org's id. Its channels, messages and documents
 * live in its own SQLite, so no query can reach another org's rows. It never sees a cookie: it trusts the identity
 * headers the Worker sets, and only the Worker can reach it.
 */
export class OrgNode extends createDurableNode((ctx, _env: Env, base) => {
  // Printed on first use and again on every wake, so a line after a quiet spell is a wake.
  console.log(`org node constructed: ${ctx.id.name}`)
  const chatKit = chatKitFactory({
    contract: chat,
    resources: { kinds: { [NOTE_KIND]: { collection: 'notes', lifecycle: 'owned', init: () => ({}) } } },
    hooks: {
      createChannel: {
        after: async (channel) => {
          await chatKit.resources.create({ channelId: channel.id, kind: NOTE_KIND, title: `${channel.name} notes` })
        },
      },
    },
  })

  const srv = createSuperLineServer(chat, {
    ...base,
    collections: cloudflareCollections(ctx.storage, chat.collections),
    crdtCollections: crdtCloudflareCollections(ctx.storage, chat.collections),
    authenticate: async (handshake) => {
      const userId = header(handshake.headers[USER_ID])
      const membershipId = header(handshake.headers[MEMBERSHIP_ID])
      if (!userId || !membershipId) throw new SuperLineError('UNAUTHORIZED', 'Sign in first')
      const user: OrgUser = { userId, membershipId, name: decodeURIComponent(header(handshake.headers[USER_NAME]) ?? '') }
      await enter(user)
      return { role: 'user' as const, ctx: user }
    },
    identify: (conn) => (conn.ctx as OrgUser).userId,
    // plugin-chat policies its own collections. The directory is open: everyone connected here is in this org.
    policies: { users: { read: () => undefined }, userPresence: { read: () => undefined } },
    plugins: [chatKit.plugin],
    onConnection: (_conn, { userId }) => recordPresence(userId),
    onDisconnect: (_conn, { userId }) => recordPresence(userId),
  })

  srv.implement({
    user: {
      awarenessUpdate: async ({ channelId, update }, { userId }, conn) => {
        if (!(await chatKit.members.get(channelId, userId))) throw new SuperLineError('FORBIDDEN', 'Not a member')
        const documentRoom = DOCUMENT_ROOM + channelId
        // Read from the live rooms, which survive a wake; a map kept here would come back empty.
        for (const room of srv.local.rooms)
          if (room.startsWith(DOCUMENT_ROOM) && room !== documentRoom) srv.room(room).remove(conn)
        srv.room(documentRoom).add(conn)
        srv.room(documentRoom).broadcast('awareness', { channelId, update })
        return { ok: true }
      },
    },
  })

  // Channels the server created: the org's defaults. Everyone lands in them on their first visit.
  const defaultChannels = async () => (await chatKit.channels.find()).filter((channel) => channel.createdBy === null)

  // Chat shows names from `users` and only lets members read, so a person gets both before their socket opens.
  const enter = async ({ userId, name, membershipId }: OrgUser) => {
    const users = srv.collection('users')
    const known = (await users.read(userId)) as AuthUser | undefined
    // The Worker's D1 check can pass just before a removal, or while Better Auth has yet to delete the row.
    if (known?.metadata?.endedMembershipId === membershipId)
      throw new SuperLineError('UNAUTHORIZED', 'Not a member of this organization')
    if (known && !known.deletedAt) {
      if (known.displayName !== name) await users.update({ ...known, displayName: name })
      return
    }
    if (known) await users.update({ ...known, displayName: name, deletedAt: null })
    else await users.insert({ id: userId, displayName: name, roles: ['user'], createdAt: Date.now() }).catch(unlessConflict)
    for (const channel of await defaultChannels()) await chatKit.members.add(channel.id, userId).catch(unlessConflict)
  }

  const writePresence = async (userId: string) => {
    const presence = srv.collection('userPresence')
    const row = (await presence.read(userId)) as AuthUserPresence | undefined
    const online = srv.local.connections.some((conn) => (conn.ctx as OrgUser).userId === userId)
    if (online === (row?.connectedAt != null)) return
    const now = Date.now()
    const next = { userId, connectedAt: online ? now : null, lastSeenAt: now }
    if (row) await presence.update(next)
    else await presence.insert(next).catch(unlessConflict)
  }
  const recordPresence = (userId: string) =>
    void writePresence(userId).catch((err: unknown) => console.error('writing presence failed', err))

  // Safe to run again: if the D1 delete fails after this, the owner removes the person a second time.
  const removeOrgMember = async ({ userId, name, membershipId }: OrgUser) => {
    const users = srv.collection('users')
    const known = (await users.read(userId)) as AuthUser | undefined
    const now = Date.now()
    // The row stays, so old messages keep their author. `deletedAt` takes the person out of the member picker.
    const ended = { deletedAt: now, metadata: { ...known?.metadata, endedMembershipId: membershipId } }
    if (known) await users.update({ ...known, ...ended })
    // Removed before their first visit, which may already be on its way here.
    else await users.insert({ id: userId, displayName: name, roles: ['user'], createdAt: now, ...ended })
    for (const { channelId, role } of await chatKit.members.channelsOf(userId)) {
      if (role === 'owner') {
        const others = (await chatKit.members.of(channelId)).filter((member) => member.userId !== userId)
        const heir = others.sort((a, b) => a.createdAt - b.createdAt)[0]
        if (heir && !others.some((member) => member.role === 'owner'))
          await chatKit.members.setRole(channelId, heir.userId, 'owner')
      }
      await chatKit.members.remove(channelId, userId)
    }
    srv.toUser(userId).disconnect()
  }

  // Runs on first use and on every wake, before any event is delivered.
  const prepare = async () => {
    await srv.ready
    const existing = new Set((await defaultChannels()).map((channel) => channel.name))
    for (const name of DEFAULT_CHANNELS) if (!existing.has(name)) await chatKit.channels.create({ name })
    // A deploy drops every socket without a close event, which would leave its owner online for good.
    for (const row of (await srv.collection('userPresence').snapshot({})) as AuthUserPresence[])
      if (row.connectedAt !== null) await writePresence(row.userId)
  }

  return { ready: prepare(), removeOrgMember }
}) {
  removeOrgMember(user: OrgUser): Promise<void> {
    return this.server.removeOrgMember(user)
  }
}

const authOf = (env: Env, url: string) =>
  betterAuth({
    database: env.DB,
    secret: env.BETTER_AUTH_SECRET,
    baseURL: new URL(url).origin,
    emailAndPassword: { enabled: true },
    // Both would change who belongs to an org without running `beforeRemoveMember`, leaving open sockets behind.
    disabledPaths: ['/organization/leave', '/organization/delete'],
    plugins: [
      organization({
        organizationHooks: {
          // A socket is checked only when it opens, so the org's object has to close the ones already open. Before the
          // delete, not after: if this call fails the person is still a member, and the owner can try again.
          beforeRemoveMember: async ({ member, user, organization }) => {
            await env.ORGS.getByName(organization.id).removeOrgMember({
              userId: member.userId,
              name: user.name,
              membershipId: member.id,
            })
          },
        },
      }),
    ],
  })

// The client stops reconnecting only on close code 4401; an HTTP 401 on the upgrade would make it retry forever.
const refuse = (reason: string) => {
  const { 0: client, 1: server } = new WebSocketPair()
  server.accept()
  server.close(4401, reason)
  return new Response(null, { status: 101, webSocket: client })
}

const connect = async (request: Request, env: Env) => {
  if (request.headers.get('upgrade') !== 'websocket') return new Response('Expected a WebSocket upgrade', { status: 426 })
  const session = await authOf(env, request.url).api.getSession({ headers: request.headers })
  if (!session) return refuse('Sign in first')
  const orgId = new URL(request.url).searchParams.get('org')
  // Checked before the object is reached, so a stranger's guess at an org id never creates or wakes one.
  const membership = await env.DB.prepare('select "id" from "member" where "organizationId" = ? and "userId" = ?')
    .bind(orgId, session.user.id)
    .first<{ id: string }>()
  if (!orgId || !membership) return refuse('Not a member of this organization')
  const headers = new Headers(request.headers)
  headers.set(USER_ID, session.user.id)
  headers.set(USER_NAME, encodeURIComponent(session.user.name))
  headers.set(MEMBERSHIP_ID, membership.id)
  return routeToNode(new Request(request, { headers }), env.ORGS, { name: () => orgId })
}

export default {
  fetch: (request, env) => {
    const { pathname } = new URL(request.url)
    if (pathname === '/ws') return connect(request, env)
    if (pathname.startsWith('/api/auth/')) return authOf(env, request.url).handler(request)
    return new Response('Not found', { status: 404 })
  },
} satisfies ExportedHandler<Env>
