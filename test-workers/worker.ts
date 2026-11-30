import { AsyncLocalStorage } from 'node:async_hooks'
import { DurableObject } from 'cloudflare:workers'
import { INSPECTOR_SUBPROTOCOL, SuperLineError, type AuthOutcome, type Handshake } from '@super-line/core'
import { cloudflareServerTransport, createDurableNode, routeToNode } from '@super-line/transport-cloudflare'
import { composeCollections, createSuperLineServer } from '@super-line/server'
import { cloudflareCollections, remoteRows, syncedSql } from '@super-line/collections-cloudflare'
import type { QueryOptions, RemotePush, Statement } from '@super-line/collections-cloudflare'
import { crdtCloudflareCollections } from '@super-line/collections-crdt-cloudflare'
import { auth } from '@super-line/plugin-auth/server'
import { multiplayer } from '@super-line/plugin-multiplayer/server'
import { appContract, authApp, counterWorld, rowsContract, worldContract } from './app.js'

// Smoke Durable Object for the workers lane. Counts its own constructions in SQLite so a test can
// prove the constructor reran after eviction while the hibernated socket stayed open.
export class SmokeNode extends DurableObject<Cloudflare.Env> {
  constructor(ctx: DurableObjectState, env: Cloudflare.Env) {
    super(ctx, env)
    ctx.storage.sql.exec('CREATE TABLE IF NOT EXISTS boots (n INTEGER NOT NULL)')
    const row = ctx.storage.sql.exec<{ n: number }>('SELECT n FROM boots').toArray()[0]
    if (row) ctx.storage.sql.exec('UPDATE boots SET n = ?', row.n + 1)
    else ctx.storage.sql.exec('INSERT INTO boots (n) VALUES (1)')
  }

  override fetch(request: Request): Response {
    if (request.headers.get('Upgrade') !== 'websocket') return new Response('expected websocket', { status: 426 })
    const pair = new WebSocketPair()
    const id = crypto.randomUUID()
    this.ctx.acceptWebSocket(pair[1], [id])
    pair[1].serializeAttachment({ id })
    return new Response(null, { status: 101, webSocket: pair[0] })
  }

  override webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): void {
    const boots = this.ctx.storage.sql.exec<{ n: number }>('SELECT n FROM boots').one().n
    const text = typeof message === 'string' ? message : new TextDecoder().decode(message)
    ws.send(`echo:${text} boots=${boots}`)
  }

  override webSocketClose(ws: WebSocket, code: number, reason: string): void {
    ws.close(code, reason)
  }
}

// The bare transport inside a Durable Object, started with recording hooks — the Cloudflare counterpart of
// transport-websocket's own tests. Accepts `user` unless the query says `reject`; echoes bytes upper-cased.
export class RawNode extends DurableObject<Cloudflare.Env> {
  readonly transport = cloudflareServerTransport(this.ctx)
  readonly handshakes: Handshake[] = []
  readonly accepted: AuthOutcome[] = []

  constructor(ctx: DurableObjectState, env: Cloudflare.Env) {
    super(ctx, env)
    void this.transport.start({
      authenticate: async (h) => {
        this.handshakes.push(h)
        if (h.query.reject === 'unauthorized') throw new SuperLineError('UNAUTHORIZED', 'revoked')
        if (h.query.reject) throw new Error('rejected by test')
        return { role: 'user', ctx: { uid: h.query.uid } }
      },
      onConnection: (raw, auth) => {
        this.accepted.push(auth)
        raw.onMessage((bytes) => raw.send(new TextDecoder().decode(bytes).toUpperCase()))
      },
      reserved: [
        {
          role: 'inspector',
          subprotocol: INSPECTOR_SUBPROTOCOL,
          authenticate: (h) => {
            if (h.query.pw !== 'open sesame') throw new Error('bad inspector password')
            return { admin: true }
          },
        },
      ],
    })
  }

  override fetch(request: Request): Promise<Response> {
    return this.transport.fetch(request)
  }
  override webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): void {
    this.transport.webSocketMessage(ws, message)
  }
  override webSocketClose(ws: WebSocket, code: number, reason: string): void {
    this.transport.webSocketClose(ws, code, reason)
  }
  override webSocketError(ws: WebSocket, error: unknown): void {
    this.transport.webSocketError(ws, error)
  }
}

// A whole super-line node. Counts its constructions, so a test can tell a real wake from a warm instance.
export class AppNode extends createDurableNode((ctx, _env, base) => {
  const sql = ctx.storage.sql
  sql.exec('CREATE TABLE IF NOT EXISTS app_state (k TEXT PRIMARY KEY, v INTEGER NOT NULL)')
  sql.exec("INSERT INTO app_state (k, v) VALUES ('boots', 1) ON CONFLICT(k) DO UPDATE SET v = v + 1")
  const locked = () => sql.exec("SELECT v FROM app_state WHERE k = 'locked'").toArray().length > 0
  const srv = createSuperLineServer(appContract, {
    ...base,
    collections: cloudflareCollections(ctx.storage, appContract.collections),
    crdtCollections: crdtCloudflareCollections(ctx.storage, appContract.collections),
    policies: {
      notes: { read: () => undefined, write: () => true },
      boards: { read: () => true, write: () => true },
    },
    authenticate: (h) => ({ role: 'user' as const, ctx: { uid: h.query.uid } }),
    identify: (conn) => (conn.ctx as { uid: string }).uid,
    authorizeSubscribe: () => !locked(),
  })
  return srv.implement({
    user: {
      ping: async ({ n }) => ({ n }),
      shout: async ({ msg }) => {
        srv.forRole('user').publish('announce', { msg })
        return null
      },
      lock: async () => {
        sql.exec("INSERT OR REPLACE INTO app_state (k, v) VALUES ('locked', 1)")
        return null
      },
      createBoard: async ({ id, title }) => {
        await srv.collection('boards').create(id, { title })
        return null
      },
    },
  })
}) {}

// A node running plugin-auth, its sessions and presence on the object's SQLite.
export class AuthNode extends createDurableNode((ctx, _env, base) => {
  const collections = cloudflareCollections(ctx.storage, authApp.collections)
  const authKit = auth({ contract: authApp, collections, defaultRoles: ['user'] })
  return createSuperLineServer(authApp, {
    ...base,
    collections,
    authenticate: authKit.authenticate,
    identify: authKit.identify,
    plugins: [authKit.plugin],
  }).implement({ user: { ping: async () => null } })
}) {}

// A bare object: the collection-backend tests drive its storage through `runInDurableObject`.
export class StoreNode extends DurableObject<Cloudflare.Env> {}

// A raw SQL source: syncedSql over the object's own SQLite, with low caps so a test reaches them. Records its pushes,
// and when named `<node>:<store>` forwards them to that RowsNode, less the ones a test drops.
export class SqlSourceNode extends DurableObject<Cloudflare.Env> {
  readonly pushes: RemotePush[] = []
  private dropping = 0
  readonly sync = syncedSql(this.ctx, {
    maxTombstones: 4,
    maxInlineChanges: 3,
    maxPullChanges: 5,
    onChange: (push) => {
      this.pushes.push(push)
      const [node, store] = this.ctx.id.name?.split(':') ?? []
      if (!node || !store) return
      if (this.dropping > 0) return void this.dropping--
      return this.env.ROWS.getByName(node).storeChanged(store, push)
    },
  })

  query(statements: Statement[], opts?: QueryOptions) {
    return this.sync.query(statements, opts)
  }
  snapshot(table: string | undefined, limit: number) {
    return this.sync.snapshot(table, limit)
  }
  get(table: string, id: string) {
    return this.sync.get(table, id)
  }
  changesSince(clock: number) {
    return this.sync.changesSince(clock)
  }
  takePushes() {
    return this.pushes.splice(0)
  }
  dropPushes(n: number) {
    this.dropping = n
  }
  destroy() {
    return this.ctx.storage.deleteAll()
  }
}

// A node fronting SqlSourceNodes named `<this node>:<store>`: their rows are its `storeRows`, beside its own `notes`.
// A wipe closes every connection 4409 and is recorded.
export class RowsNode extends createDurableNode((ctx, env, base) => {
  const wipes: string[] = []
  const rows = remoteRows({
    collection: 'storeRows',
    storage: ctx.storage,
    stub: (storeId) => env.SQL_SOURCE.getByName(`${ctx.id.name}:${storeId}`),
    onWipe: (storeId) => {
      wipes.push(storeId)
      for (const conn of srv.local.connections) conn.raw.close(4409, 'resync')
    },
  })
  const { storeRows: _, ...owned } = rowsContract.collections
  const srv = createSuperLineServer(rowsContract, {
    ...base,
    collections: composeCollections({ default: cloudflareCollections(ctx.storage, owned), storeRows: rows }),
    policies: {
      notes: { read: () => undefined, write: () => true },
      storeRows: { read: () => undefined, write: () => true },
    },
    authenticate: () => ({ role: 'user' as const, ctx: {} }),
  }).implement({ user: { ping: async () => null } })
  return Object.assign(srv, { rows, wipes })
}) {
  storeChanged(storeId: string, push: RemotePush) {
    return this.server.rows.ingest(storeId, push)
  }
  resume(storeIds?: string[]) {
    return this.server.rows.resume(storeIds)
  }
  wipes() {
    return this.server.wipes
  }
}

// workerd will not evict an object with a pending timer, and a ticking world always has one. `freeze()` clears the
// world's timers (what an eviction does to them) so `evictDurableObject` can tear the instance down mid-game. Only
// timers started inside a WorldNode are tracked: each node runs its server and every event inside `worldTimers`.
const worldTimers = new AsyncLocalStorage<Set<ReturnType<typeof setTimeout>>>()
const platformSetTimeout = globalThis.setTimeout
globalThis.setTimeout = ((fn: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) => {
  const timers = worldTimers.getStore()
  if (!timers) return platformSetTimeout(fn, ms, ...args)
  const handle = platformSetTimeout(() => {
    timers.delete(handle)
    fn(...args)
  }, ms)
  timers.add(handle)
  return handle
}) as typeof setTimeout

// One game world per object, reached by name at `/mp/<world>`; a name starting `still-` has no tick, one starting
// `patch-` sends patch frames. Records every
// construction with the name it saw, and every `onJoin`, in its own SQLite.
export class WorldNode extends createDurableNode((ctx, _env, base) => {
  const sql = ctx.storage.sql
  sql.exec('CREATE TABLE IF NOT EXISTS mp_boots (n INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT)')
  sql.exec('CREATE TABLE IF NOT EXISTS mp_joins (player TEXT NOT NULL)')
  sql.exec('INSERT INTO mp_boots (name) VALUES (?)', ctx.id.name ?? null)
  const name = ctx.id.name
  if (name === undefined) throw new Error('WorldNode must be reached by name')
  const timers = new Set<ReturnType<typeof setTimeout>>()
  const mp = multiplayer({
    world: counterWorld((player) => sql.exec('INSERT INTO mp_joins (player) VALUES (?)', player), name.startsWith('still-') ? 0 : 20),
    onlyWorld: name,
    authorize: () => true,
    saveEveryMs: 1_000,
    ...(name.startsWith('patch-') ? { frames: 'patch' as const } : {}),
  })
  const srv = worldTimers.run(timers, () =>
    createSuperLineServer(worldContract, {
      ...base,
      collections: cloudflareCollections(ctx.storage, worldContract.collections),
      authenticate: (h) => ({ role: 'user' as const, ctx: { user: h.query.user ?? 'anon' } }),
      identify: (conn) => (conn.ctx as { user: string }).user,
      plugins: [mp.plugin],
    }),
  )
  return Object.assign(srv, { timers })
}) {
  override fetch(request: Request): Promise<Response> {
    return worldTimers.run(this.server.timers, () => this.transport.fetch(request))
  }
  override webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): void {
    worldTimers.run(this.server.timers, () => this.transport.webSocketMessage(ws, message))
  }
  override webSocketClose(ws: WebSocket, code: number, reason: string): void {
    worldTimers.run(this.server.timers, () => this.transport.webSocketClose(ws, code, reason))
  }
  freeze(): number {
    const n = this.server.timers.size
    for (const t of this.server.timers) clearTimeout(t)
    this.server.timers.clear()
    return n
  }
}

export default {
  fetch: (request: Request, env: Cloudflare.Env) => {
    const world = /^\/mp\/([^/]+)$/.exec(new URL(request.url).pathname)?.[1]
    if (world) return routeToNode(request, env.WORLDS, { name: () => decodeURIComponent(world) })
    return env.SMOKE.get(env.SMOKE.idFromName('smoke')).fetch(request)
  },
}
