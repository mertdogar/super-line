import { cloudflareCollections } from '@super-line/collections-cloudflare'
import { crdtCloudflareCollections } from '@super-line/collections-crdt-cloudflare'
import { and, eq, isIn, lt, SuperLineError, type Expr } from '@super-line/core'
import type { AuthUser, AuthUserPresence } from '@super-line/plugin-auth'
import { chat as chatKitFactory, type EditMessageArgs, type SendMessageArgs } from '@super-line/plugin-chat/server'
import { createSuperLineServer } from '@super-line/server'
import { createDurableNode, routeToNode } from '@super-line/transport-cloudflare'
import { betterAuth } from 'better-auth'
import { organization } from 'better-auth/plugins'
import {
  attachmentSchema,
  BOARD_KIND,
  chat,
  MAX_FILE_BYTES,
  NOTE_KIND,
  reactionId,
  type Attachment,
  type Message,
  type MessageContent,
  type StoredFile,
} from './contract.js'

interface Env {
  DB: D1Database
  ORGS: DurableObjectNamespace<OrgNode>
  FILES: R2Bucket
  BETTER_AUTH_SECRET: string
}

interface OrgUser {
  userId: string
  name: string
  /** The id of their D1 `member` row. Being invited back creates a new one. */
  membershipId: string
}

type Upload = Pick<StoredFile, 'channelId' | 'uploaderId' | 'name' | 'type' | 'size'>

const USER_ID = 'x-chat-user-id'
const USER_NAME = 'x-chat-user-name'
const MEMBERSHIP_ID = 'x-chat-membership-id'
const DEFAULT_CHANNELS = ['general', 'random']
const DOCUMENT_ROOM = 'document:'
const FILES_PATH = '/api/files'
// A browser shows these in the page. Everything else is a download: an SVG or HTML file can carry a script, and it
// would run as this site.
const INLINE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp']
const UNSENT_FILE_MS = 60 * 60 * 1000
const R2_DELETE_LIMIT = 1000

const fileKey = (orgId: string, fileId: string) => `${orgId}/${fileId}`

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
export class OrgNode extends createDurableNode((ctx, env: Env, base) => {
  // Printed on first use and again on every wake, so a line after a quiet spell is a wake.
  console.log(`org node constructed: ${ctx.id.name}`)
  const chatKit = chatKitFactory({
    contract: chat,
    resources: {
      kinds: {
        [NOTE_KIND]: { collection: 'notes', lifecycle: 'owned', init: () => ({}) },
      },
    },
    hooks: {
      createChannel: {
        after: async (channel) => {
          await chatKit.resources.create({ channelId: channel.id, kind: NOTE_KIND, title: `${channel.name} notes` })
        },
      },
      deleteChannel: {
        after: async (channel) => {
          await deleteReactions(eq('channelId', channel.id))
          await deleteFiles(eq('channelId', channel.id))
        },
      },
      sendMessage: {
        before: (args) => withStoredAttachments(args),
        after: (message) => assignFiles(message as Message),
      },
      editMessage: { before: (args) => withSameAttachments(args) },
      deleteMessage: {
        after: async (message) => {
          await deleteReactions(eq('messageId', message.id))
          await deleteFiles(eq('messageId', message.id))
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
    policies: {
      users: { read: () => undefined },
      userPresence: { read: () => undefined },
      // Boards too: anyone in the org can open and draw on any of them. Only the requests below change the rows.
      boards: { read: () => undefined },
      boardDrawings: { read: () => true, write: () => true },
      // The same rule plugin-chat has for messages: you see the channels you are in.
      reactions: {
        read: async (_principal, conn) => {
          const memberships = await chatKit.members.channelsOf((conn as OrgUser).userId)
          return isIn('channelId', memberships.map((membership) => membership.channelId))
        },
      },
    },
    plugins: [chatKit.plugin],
    onConnection: (_conn, { userId }) => recordPresence(userId),
    onDisconnect: (_conn, { userId }) => recordPresence(userId),
  })

  srv.implement({
    user: {
      awarenessUpdate: async ({ kind, id, update }, { userId }, conn) => {
        const allowed = kind === BOARD_KIND ? await srv.collection('boards').read(id) : await chatKit.members.get(id, userId)
        if (!allowed) throw new SuperLineError('FORBIDDEN', 'You cannot open this')
        const documentRoom = `${DOCUMENT_ROOM}${kind}:${id}`
        // Read from the live rooms, which survive a wake; a map kept here would come back empty.
        for (const room of srv.local.rooms)
          if (room.startsWith(DOCUMENT_ROOM) && room !== documentRoom) srv.room(room).remove(conn)
        srv.room(documentRoom).add(conn)
        srv.room(documentRoom).broadcast('awareness', { kind, id, update })
        return { ok: true }
      },
      createBoard: async ({ title }, { userId }) => {
        await requireFreeTitle(title)
        const id = crypto.randomUUID()
        await srv.collection('boardDrawings').create(id, {})
        await srv.collection('boards').insert({ id, title, createdBy: userId, createdAt: Date.now() })
        return { id }
      },
      renameBoard: async ({ id, title }) => {
        const boards = srv.collection('boards')
        const board = await boards.read(id)
        if (!board) throw new SuperLineError('NOT_FOUND', 'No such board')
        await requireFreeTitle(title, id)
        await boards.update({ ...board, title })
        return { ok: true }
      },
      react: async ({ messageId, emoji, on }, { userId }) => {
        const message = (await srv.collection('messages').read(messageId)) as Message | undefined
        if (!message || !(await chatKit.members.get(message.channelId, userId)))
          throw new SuperLineError('NOT_FOUND', 'No such message')
        const { channelId } = message
        const id = reactionId(messageId, userId, emoji)
        const reactions = srv.collection('reactions')
        if (on) await reactions.insert({ id, channelId, messageId, userId, emoji, createdAt: Date.now() }).catch(unlessConflict)
        else await reactions.delete(id)
        return { ok: true }
      },
    },
  })

  const requireFreeTitle = async (title: string, exceptId?: string) => {
    const boards = await srv.collection('boards').snapshot({})
    if (boards.some((board) => board.id !== exceptId && board.title.toLowerCase() === title.toLowerCase()))
      throw new SuperLineError('CONFLICT', `There is already a board called ${title}`)
  }

  const deleteReactions = async (filter: Expr) => {
    const reactions = srv.collection('reactions')
    for (const { id } of await reactions.snapshot({ filter })) await reactions.delete(id)
  }

  // Rows first: without its row a file cannot be downloaded, even if deleting the bytes fails.
  const deleteFiles = async (filter: Expr) => {
    const files = srv.collection('files')
    const ids = (await files.snapshot({ filter })).map((file) => file.id)
    for (const id of ids) await files.delete(id)
    for (let start = 0; start < ids.length; start += R2_DELETE_LIMIT)
      await env.FILES.delete(ids.slice(start, start + R2_DELETE_LIMIT).map((id) => fileKey(ctx.id.name!, id)))
  }

  // What a client says about a file is not trusted: only the id is read, and the rest comes from the upload.
  const withStoredAttachments = async (args: SendMessageArgs): Promise<SendMessageArgs> => {
    const content = args.content as MessageContent | undefined
    if (!content?.attachments.length) return args
    const files = srv.collection('files')
    const attachments: Attachment[] = []
    for (const fileId of new Set(content.attachments.map((attachment) => attachment.id))) {
      const file = await files.read(fileId)
      if (!file || file.messageId || file.uploaderId !== args.authorId || file.channelId !== args.channelId)
        throw new SuperLineError('NOT_FOUND', 'Upload the file to this channel first')
      attachments.push({ id: file.id, name: file.name, type: file.type, size: file.size })
    }
    return { ...args, content: { ...content, attachments } }
  }

  const assignFiles = async (message: Message) => {
    const files = srv.collection('files')
    for (const { id } of message.content?.attachments ?? []) {
      const file = await files.read(id)
      if (file) await files.update({ ...file, messageId: message.id })
    }
  }

  // An edit changes the text and nothing else.
  const withSameAttachments = async (args: EditMessageArgs): Promise<EditMessageArgs> => {
    const message = (await srv.collection('messages').read(args.id)) as Message | undefined
    if (!args.content || !message) return args
    return { ...args, content: { ...args.content, attachments: message.content?.attachments ?? [] } }
  }

  /** Makes room for one file and returns its id, or null when this person is not in the channel. */
  const startUpload = async (upload: Upload): Promise<string | null> => {
    if (!(await chatKit.members.get(upload.channelId, upload.uploaderId))) return null
    // Files whose message was never sent. Cleared here rather than on a timer, which would wake an idle object.
    await deleteFiles(and(eq('messageId', null), lt('createdAt', Date.now() - UNSENT_FILE_MS)))
    const id = crypto.randomUUID()
    await srv.collection('files').insert({ ...upload, id, messageId: null, createdAt: Date.now() })
    return id
  }

  /** The file, if a message carries it and this person is in that message's channel. */
  const readFile = async (userId: string, fileId: string): Promise<StoredFile | null> => {
    const file = await srv.collection('files').read(fileId)
    if (!file?.messageId || !(await chatKit.members.get(file.channelId, userId))) return null
    return file
  }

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

  return { ready: prepare(), removeOrgMember, startUpload, readFile }
}) {
  removeOrgMember(user: OrgUser): Promise<void> {
    return this.server.removeOrgMember(user)
  }
  startUpload(upload: Upload): Promise<string | null> {
    return this.server.startUpload(upload)
  }
  readFile(userId: string, fileId: string): Promise<StoredFile | null> {
    return this.server.readFile(userId, fileId)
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

/** Who is asking, and for which org (`?org=`): the check in front of every socket, upload and download. */
const identify = async (request: Request, env: Env): Promise<{ orgId: string; user: OrgUser } | { refusal: string }> => {
  const session = await authOf(env, request.url).api.getSession({ headers: request.headers })
  if (!session) return { refusal: 'Sign in first' }
  const orgId = new URL(request.url).searchParams.get('org')
  // Checked before the object is reached, so a stranger's guess at an org id never creates or wakes one.
  const membership = await env.DB.prepare('select "id" from "member" where "organizationId" = ? and "userId" = ?')
    .bind(orgId, session.user.id)
    .first<{ id: string }>()
  if (!orgId || !membership) return { refusal: 'Not a member of this organization' }
  return { orgId, user: { userId: session.user.id, name: session.user.name, membershipId: membership.id } }
}

const connect = async (request: Request, env: Env) => {
  if (request.headers.get('upgrade') !== 'websocket') return new Response('Expected a WebSocket upgrade', { status: 426 })
  const caller = await identify(request, env)
  if ('refusal' in caller) return refuse(caller.refusal)
  const headers = new Headers(request.headers)
  headers.set(USER_ID, caller.user.userId)
  headers.set(USER_NAME, encodeURIComponent(caller.user.name))
  headers.set(MEMBERSHIP_ID, caller.user.membershipId)
  return routeToNode(new Request(request, { headers }), env.ORGS, { name: () => caller.orgId })
}

/** `POST /api/files?org=&channel=&name=` with the file as the body. Answers with the attachment to send. */
const upload = async (request: Request, env: Env) => {
  const caller = await identify(request, env)
  if ('refusal' in caller) return new Response(caller.refusal, { status: 403 })
  const { searchParams } = new URL(request.url)
  const length = request.headers.get('content-length')
  if (length === null) return new Response('Content-Length is required', { status: 411 })
  if (Number(length) > MAX_FILE_BYTES) return new Response('The file is too large', { status: 413 })
  const details = attachmentSchema.omit({ id: true }).safeParse({
    name: searchParams.get('name'),
    type: request.headers.get('content-type') ?? 'application/octet-stream',
    size: Number(length),
  })
  if (!details.success) return new Response('The file name or type is not valid', { status: 400 })
  const id = await env.ORGS.getByName(caller.orgId).startUpload({
    ...details.data,
    channelId: searchParams.get('channel') ?? '',
    uploaderId: caller.user.userId,
  })
  if (!id) return new Response('Not a member of this channel', { status: 403 })
  await env.FILES.put(fileKey(caller.orgId, id), request.body)
  return Response.json({ id, ...details.data } satisfies Attachment)
}

/** `GET /api/files/<id>?org=`. The bucket stays private: every download passes the same checks as a socket. */
const download = async (request: Request, env: Env, fileId: string) => {
  const caller = await identify(request, env)
  if ('refusal' in caller) return new Response(caller.refusal, { status: 403 })
  const file = await env.ORGS.getByName(caller.orgId).readFile(caller.user.userId, fileId)
  const object = file && (await env.FILES.get(fileKey(caller.orgId, file.id), { onlyIf: request.headers }))
  if (!object) return new Response('Not found', { status: 404 })
  const inline = INLINE_TYPES.includes(file.type)
  const headers = new Headers({
    'content-type': inline ? file.type : 'application/octet-stream',
    'content-disposition': `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(file.name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16)}`)}`,
    'x-content-type-options': 'nosniff',
    // The browser may keep a copy but has to ask before reusing it, so a removed member loses the file.
    'cache-control': 'private, no-cache',
    etag: object.httpEtag,
  })
  return 'body' in object ? new Response(object.body, { headers }) : new Response(null, { status: 304, headers })
}

export default {
  fetch: (request, env) => {
    const { pathname } = new URL(request.url)
    if (pathname === '/ws') return connect(request, env)
    if (pathname.startsWith('/api/auth/')) return authOf(env, request.url).handler(request)
    if (pathname === FILES_PATH && request.method === 'POST') return upload(request, env)
    if (pathname.startsWith(`${FILES_PATH}/`) && request.method === 'GET')
      return download(request, env, pathname.slice(FILES_PATH.length + 1))
    return new Response('Not found', { status: 404 })
  },
} satisfies ExportedHandler<Env>
