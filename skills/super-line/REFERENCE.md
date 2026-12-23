# super-line — API reference

## @super-line/plugin-queue

`queue({ queues, pollIntervalMs?, shutdownGraceMs?, maxCatchUp?, timezone? })` returns `{ contract, plugin, queue, enqueue, get, list, cancel, retry, schedules }`. Each queue declares input/result schemas, positive `concurrency`, and an OPTIONAL `worker`; workers receive `{ jobId, attempt, signal }`. `queue(name)` is one queue's namespace — `name`, `hasWorker`, `setWorker(fn)`, `enqueue(input, options?)`, `list(query?)` and `schedules.create`/`.list`, all scoped to that queue (`get`/`cancel`/`retry` stay on the kit, being keyed by job id). `setWorker` binds late (for a contract package that cannot import the server's worker modules), applies immediately, is per node, and wins over an inline `worker`. A node never claims a queue it has not bound: those jobs stay `queued` for a node that has one rather than failing, and an unbound node still reaps expired leases and still advances schedules. The contract adds deny-all `queueJobs`, `queueSchedules`, and `queueSlots`. Schedules expose `create`, `update`, `pause`, `resume`, `delete`, `trigger`, `get`, and `list`. Jobs are at least once; `runId` fences leased runs. Use `pgliteCollections` with shared Postgres for cluster-wide claims and cron.

Exact public surface. Signatures verified against source. `C` is the contract type, `R` a role (`keyof C['roles']`). `ctx` is whatever `authenticate` returns for that role.

## @super-line/core

```ts
defineContract(<const C>): C                 // identity; preserves literal keys + `subscribe: true`
// contract shape:
{
  shared?: {
    clientToServer?: Record<string, { input: Schema; output: Schema }>   // requests
    serverToClient?: Record<string, ServerEntry>                          // event | topic | server→client request
  }
  roles: Record<string, {                    // at least one role
    data?: Schema                            // optional: types this role's mutable, server-only conn.data
    env?: Schema                             // optional: types this role's server-vended, CLIENT-VISIBLE conn.env
    clientToServer?: Record<string, { input: Schema; output: Schema }>
    serverToClient?: Record<string, ServerEntry>
  }>
}
// Cluster event bus: a bus channel is just a SHARED topic
// ({ payload, subscribe: true } under shared.serverToClient). One publish fans out to
// same-node server.subscribe listeners, other nodes' server.subscribe listeners, AND subscribed clients.
// ServerEntry (serverToClient): { payload } => push event; { payload, subscribe: true } => topic;
//                               { input, output } => server→client request (client answers via client.implement)
// A role's effective surface = shared ∪ roles[R].
// Schema = any StandardSchemaV1 validator (Zod, Valibot, ArkType…). Zod in examples.

validate(schema, value): Promise<Output>     // async-capable; throws SuperLineError('VALIDATION')
jsonSchemaOf(schema): Record<string, unknown> | undefined
//   The schema's OUTPUT shape as JSON Schema, via the Standard JSON Schema companion spec
//   (`~standard.jsonSchema`). undefined when the validator's library hasn't implemented it, or
//   when the shape is unrepresentable. This is how typed tables learn a column layout without
//   super-line depending on any schema library.
validateSync(schema, value): Output          // sync; throws on async schemas

class SuperLineError<Data> extends Error { code: ErrorCode; data?: Data
  constructor(code, message?, data?) }
// SuperLineErrorCode: BAD_REQUEST | UNAUTHORIZED | FORBIDDEN | NOT_FOUND | TIMEOUT | VALIDATION | DISCONNECTED | INTERNAL
// ErrorCode = SuperLineErrorCode | (string & {})  -> custom codes allowed

jsonSerializer: Serializer                   // default
interface Serializer { encode(v): string|Uint8Array; decode(d: string|Uint8Array): unknown }

interface Adapter {                          // cross-node fan-out seam
  subscribe(channel): void|Promise<void>
  unsubscribe(channel): void|Promise<void>
  publish(channel, payload: string|Uint8Array): void|Promise<void>
  onMessage(cb: (channel, payload) => void): void
  close?(): void|Promise<void>
  presence?: PresenceStore                   // optional: powers srv.cluster.* / isOnline (in-memory + redis have it)
}
// PresenceStore: set/del/beat/clearNode + addRoom/removeRoom + list/get/byUser/roomMembers/count/topology
// ConnDescriptor { id, role, nodeId, connectedAt, userId?, rooms, [extra] }; NodeStat { nodeId, connections, rooms, alive }

// contract type: Contract, Directional, RoleBlock, RequestDef, ServerMessageDef, ServerRequestDef, ServerEntry, Schema
// surface helpers: RoleOf<C>, Requests<C,R>, ServerMessages<C,R>, Events<C,R>, Topics<C,R>,
//   SharedRequests<C>, RoleRequests<C,R>, SharedEvents<C>, SharedTopics<C>, RoleTopics<C,R>,
//   ServerRequests<C,R>, SharedServerRequests<C>, DataOf<C,R>, AnyData<C>, EnvOf<C,R>, AnyEnv<C>
// presence: PresenceStore, ConnDescriptor, NodeStat
// transport interfaces: RawConn, Handshake, AuthOutcome, ServerTransport, ClientTransport, ConnectionSnapshot, PingFrame, PongFrame, EndFrame
//   (the WS transport is @super-line/transport-websocket; HTTP/SSE + libp2p transports are separate packages)
// extractors (guarded): ClientInput<T>, ServerInput<T>, Output<T>, EventData<T>, EmitData<T>
// InferIn<S>, InferOut<S>
```

### Logging

super-line logs internally through [LogTape](https://logtape.org) under the category tree `['super-line', '<pkg>', '<subsystem>']` (e.g. `['super-line','server','dispatch']`, `['super-line','plugin-auth','authn']`). There is **no per-instance `logger:` option** — logging is app-configured, so a host filters or routes it once for the whole process.

```ts
enableSuperLineLogging(opts?: { level?: LogLevel; redact?: boolean }): void   // default level 'debug', redact true
LOG_ROOT: 'super-line'                    // the category root to filter on in your own configure()
SUPER_LINE_REDACT_FIELDS: RegExp[]        // curated secret field-name patterns (password/token/jwt/apiKey/secret/email/…)
```

- **The one-line debug switch:** `enableSuperLineLogging({ level: 'debug' })` — a pretty console sink with field-name redaction over structured props plus JWT-pattern redaction over the formatted text.
- **It owns the process-global LogTape config** (it calls `configureSync({ reset: true })`). Use it **or** your own `configure()`, never both — the later call replaces the earlier. An app that manages LogTape itself should add a `['super-line']` logger to its own config and wrap its sink in `redactByField(sink, SUPER_LINE_REDACT_FIELDS)`.
- `redact: false` only for trusted local runs. Guide: `/how-to/debugging-with-logs`.

## @super-line/server

```ts
createSuperLineServer<C, A extends AuthResult<C>>(contract: C, opts: SuperLineServerOptions<C, A>): SuperLineServer<C, A>
// A is inferred from authenticate's return — the discriminated { role, ctx } union.

type AuthResult<C> = { [R in keyof C['roles']]: { role: R; ctx: unknown; env?: EnvOf<C, R> } }[keyof C['roles']]

interface SuperLineServerOptions<C, A> {
  transports: ServerTransport[]               // REQUIRED. e.g. [webSocketServerTransport({ server })] from @super-line/transport-websocket
  serializer?: Serializer                     // default jsonSerializer; what a connection speaks unless it names one of `serializers`
  serializers?: Record<string, Serializer>    // others a connection may pick with the handshake param `encoding` (`?encoding=msgpack`);
                                              // unknown name refused at the handshake (BAD_REQUEST). The cluster bus always uses `serializer`
  adapter?: Adapter                           // default: per-server in-memory; use redis for multi-node
  nodeName?: string                           // friendly name in srv.nodeName + cluster descriptor + Control Center topology
  nodeKey?: string                            // STABLE replica identity across restarts, for plugins that persist node-owned
                                              // state. REQUIRED by @super-line/plugin-auth (it keys per-node session
                                              // reconciliation on it) — a changing value leaks prior-boot sessions.
  authenticate: (h: Handshake) => A | Promise<A>   // REQUIRED. Return { role, ctx, env? }; throw SuperLineError('UNAUTHORIZED') -> close 4401 (the client stops), any other throw -> 401 (it retries). h = { transport, headers, query, peer?, raw }
  // env (optional) seeds the connection's client-visible conn.env before the connection is ready — see "Connection env" below
  authorizeSubscribe?: (topic, ctx, conn) => boolean | void | Promise<boolean | void> // false/throw -> deny
  use?: Middleware<A>[]                        // run before request/subscribe handlers
  onConnection?: (conn, ctx) => void           // runs just BEFORE the presence snapshot (seed conn.data here)
  onDisconnect?: (conn, ctx, code: number, reason: string) => void   // reason '' when none was given
  onError?: (error: unknown, info: MiddlewareInfo) => void
  identify?: (conn) => string | undefined      // stable user key -> cluster.byUser / isOnline / toUser
  describeConn?: (conn) => Record<string, unknown>  // extra fields merged into the cluster descriptor (ctx never auto-serialized)
  heartbeat?: { interval?: number; maxMissed?: number } | false  // default { interval: 30_000 }; maxMissed -> reap
  collections?: CollectionStore                // ONE row-collection backend for ALL row collections (single tx domain → atomic cross-collection batches). See Collections.
  crdtCollections?: CrdtCollectionStore        // SEPARATE backend for CRDT document collections (never joins a cross-collection batch). See CRDT document collections.
  policies?: Record<string, CollectionPolicy>  // per-collection access; DENY-BY-DEFAULT (omit read/write ⇒ that op is server-only). Row shape (read→IR filter) vs CRDT guard shape (read/write→bool).
  checkReferences?: boolean                    // opt-in advisory FK existence check on row writes (no cascades)
  plugins?: SuperLinePlugin[]                  // runtime plugins: inspector() (Control Center), authKit.plugin (@super-line/plugin-auth), your own
}
// path + backpressure now live on the transport: webSocketServerTransport({ server, path, backpressure })
// The Backpressure type lives in @super-line/transport-websocket (no longer in @super-line/server).
// Handshake (from @super-line/core): { transport, headers, query: Record<string,string>, peer?, raw } — raw is the escape hatch (IncomingMessage for WS).

interface SuperLineServer<C, A> {
  readonly nodeId: string                                            // this process's stable id
  readonly ready: Promise<void>                                      // reply channel subscribed + every transport started; rejects if one failed
  implement(handlers: Handlers<C, A>): SuperLineServer<C, A>             // chainable
  room(name: string): Room<C>                                        // mixed-role group
  publish<T extends keyof SharedTopics<C>>(topic: T, data): void      // SHARED topics — cluster event bus: fans out to server.subscribe (this + other nodes) AND subscribed clients
  forRole<R>(role: R): { publish<T extends keyof RoleTopics<C,R>>(topic: T, data): void }  // role topics
  subscribe<T extends keyof SharedTopics<C>>(topic: T, cb: (data, meta: { from: string }) => void): Unsubscribe  // SHARED topics only; server-side, cluster-wide
  // server.subscribe fires for a publish from ANY node INCLUDING this one (local echo, in-process, NO Redis/WS hop).
  // meta.from = origin node id; self-exclude with: if (from === srv.nodeId) return. Role-scoped server.subscribe is deferred.
  // The returned unsubscribe fn also carries `.ready` — see Readiness below.
  // introspection
  readonly local: LocalView                                          // sync, THIS node
  readonly cluster: ClusterView                                      // async, registry-backed (needs presence adapter)
  isOnline(userId: string): Promise<boolean>                          // any live conn for this user key?
  // targeted cross-node send (no registry lookup on the delivery path)
  toConn(id: string): ConnTarget<C>                                  // one connection, any node
  toUser(userId: string): UserTarget<C>                              // all of a user's connections, any node
  collection(name: string): ServerCollectionHandle                   // server-authoritative: co-write rows (insert/update/delete/read/snapshot/count/countBy) or create+open CRDT docs; typed by the contract. See Collections.
  batch(ops: ServerCollectionOp[]): Promise<void>                    // ONE atomic, schema-validated, policy-free batch across row collections (all or none)
  conditionalBatch(conditions: ServerRowCondition[], ops: ServerCollectionOp[]): Promise<boolean>  // same, only while every condition's row still matches its filter; false = nothing applied
  close(): Promise<void>                                              // idempotent; closes conns + cleans registry + adapter + ws
}

interface LocalView {                                                // synchronous, this node
  readonly connections: Conn[]
  readonly rooms: string[]
  readonly topics: string[]
}
interface ClusterView {                                              // async; rejects if the adapter has no presence
  connections(): Promise<ConnDescriptor[]>
  count(): Promise<number>
  byUser(userId: string): Promise<ConnDescriptor[]>
  room(name: string): Promise<ConnDescriptor[]>
  topology(): Promise<NodeStat[]>                                    // [{ nodeId, nodeName, connections, rooms, alive }]; this node always, another only while it holds a connection
}
interface ConnTarget<C> {                                            // single, unambiguous target
  emit<E extends keyof SharedEvents<C>>(event: E, data): void        // shared events only
  request<M extends keyof SharedServerRequests<C>>(name: M, input, opts?: { timeout?: number; signal?: AbortSignal }): Promise<output>
  close(): void                                                      // cross-node kick
  setEnv(env: AnyEnv<C>): void                                       // vend/update this conn's client-visible env, cross-node
}
interface UserTarget<C> {                                            // 0..N devices — NO request() (ambiguous)
  emit<E extends keyof SharedEvents<C>>(event: E, data): void
  disconnect(): void
  setEnv(env: AnyEnv<C>): void                                       // vend/update env on EVERY one of the user's conns, cross-node
}
// ConnDescriptor: serializable snapshot (NOT a live Conn). { id, role, nodeId, connectedAt, userId?, rooms, ...describeConn }
// lastPongAt is node-local and NOT in the registry. Snapshot is taken at connect (seed via onConnection).

// handler map mirrors the contract: { shared?, [role]: {...} }
// `shared` key is required only if the contract has shared requests; otherwise omit it.
Handlers<C, A> = { shared: { [K in keyof SharedRequests<C>]: SharedHandler } }   // (present only when non-empty)
              & { [R in keyof C['roles']]: { [K in keyof RoleRequests<C,R>]: RoleHandler } }
// RoleHandler:   (input: InferOut<input>, ctx: <role ctx>,            conn: Conn</role events/, roleCtx, R>) => Awaitable<InferOut<output>>
// SharedHandler: (input: InferOut<input>, ctx: <union of role ctx>,   conn: Conn<shared events, ctxUnion, role union>) => Awaitable<InferOut<output>>

interface Room<C> {
  add(conn: Conn): void | Promise<void>        // any role (mixed membership); awaitable — see Readiness
  remove(conn: Conn): void
  broadcast<E extends keyof SharedEvents<C>>(event: E, data): void  // SHARED events only
  readonly size: number                        // LOCAL member count on this node
}

// ── Readiness ────────────────────────────────────────────────────────────────
// Declaring an interest and holding it are two moments: the adapter has to reach the broker before
// anything published on ANOTHER node can arrive. Three surfaces let you close that window.
interface Unsubscribe { (): void; readonly ready: Promise<void> }

await srv.room('lobby').add(conn)          // resolves when the room channel is live (first local member)
const off = srv.subscribe('announce', cb); await off.ready
const off = ctx.channel('feed').subscribe(cb); await off.ready   // plugin channels
await srv.ready                            // reply channel + every transport.start()

// A plugin holding work that lives only in memory (an open stream) takes a busy token, so a transport whose
// host can hibernate keeps it awake until release. plugin-chat holds one per open streaming message.
const release = ctx.hold(); try { /* … */ } finally { release() }   // release is idempotent

// Ignoring them is fine in an app — nothing real subscribes and publishes in the same millisecond.
// Await them in TESTS, which always do, and in code that publishes immediately after subscribing.
// `ready` says the channel is now delivered HERE. It does NOT say a peer has noticed: a gossip mesh
// may still be forming, and no adapter reports that.

type Middleware<A> = (ctx, info: MiddlewareInfo, next: () => Promise<void>) => void|Promise<void>
interface MiddlewareInfo { kind: 'request' | 'subscribe'; name: string; conn: Conn }
// call next() to proceed; throw to short-circuit (reject).

class Conn<Ev, Ctx, Role, Data = unknown, Env = unknown> {
  readonly id: string                          // server-assigned unique id (stable for life)
  readonly role: Role                          // this connection's role (typed literal)
  readonly ctx: Ctx
  readonly connectedAt: number                 // Date.now() at the upgrade
  lastPongAt?: number                          // last heartbeat pong (liveness) — node-local
  lastPingAt?: number                          // last heartbeat ping sent
  data: Data                                   // mutable, SERVER-ONLY per-conn state, typed per role (contract `data` schema); starts {}
  env: Env                                     // server-vended, CLIENT-VISIBLE per-conn state (contract `env` schema); null if the role declares none
  readonly channels: Set<string>
  send(frame): void                            // internal frame (you rarely call this)
  sendRaw(payload): void
  emit<E extends keyof Ev>(event: E, data): void   // push an event to THIS conn (node-local, role-scoped)
  setEnv(value: Env): void                      // vend/update THIS conn's env (node-local); validates against the role's schema, pushes an `env` frame
  close(): void
  terminate(): void                            // abruptly drop the underlying transport
}
// conn.terminate() abruptly drops the connection — handy in tests to simulate a network drop. (conn.ws is removed.)

// also exported: MemoryBus, createInMemoryAdapter (share one MemoryBus across servers to simulate nodes)
createInMemoryAdapter(bus?: MemoryBus): Adapter
```

Notes:
- Dispatch resolves a handler by `conn.role`, which inherently enforces the boundary: a request not on `shared ∪ roles[conn.role]` returns **`NOT_FOUND`** (does not reveal other roles' surface).
- `room.size` is the count on the *current node* only. A "room" and a "topic" share the same channel substrate; the difference is who subscribes (server `add` vs client `subscribe`).
- Role topics are namespaced per role on the wire; the client subscribes by the plain topic name.
- Cluster event bus (`server.publish` + `server.subscribe` on a shared topic): same-node listeners fire directly in-process (local echo, trusted, NOT re-validated); other nodes' listeners fire via the adapter (inbound payload validated against the topic schema). A throwing listener or a bad inbound payload routes to `opts.onError(err, { kind: 'event', name })`; each listener is isolated — one throw never stops the others or the message pump. Self-exclude with `if (from === srv.nodeId) return`.
- The bus is OPT-IN pub/sub. It's distinct from server-CHOSEN **events** (`conn.emit` / `room.broadcast` / `toConn(id).emit` / `toUser(id).emit`) — those have no client opt-in and no server-side subscribe. Different tools; both exist.

## @super-line/client

```ts
createSuperLineClient<C, R extends keyof C['roles']>(contract: C, opts: SuperLineClientOptions<C, R>): SuperLineClient<C, R>

interface SuperLineClientOptions<C, R> {
  transport: ClientTransport                   // REQUIRED. e.g. webSocketClientTransport({ url }) from @super-line/transport-websocket
  role: R                                      // REQUIRED: narrows the surface AND is sent to the server to verify
  params?: Record<string, string>             // appended as query string (read in authenticate via h.query); `role` is added automatically
  serializer?: Serializer                       // MUST match the server's `serializer`, or the `serializers` entry named by params.encoding
  timeoutMs?: number                            // default 30000
  validate?: 'off' | 'inbound'                  // default 'off'; 'inbound' re-validates server->client (catch drift)
  onValidationError?: (error, info: { kind: 'response'|'event'|'topic'; name }) => void
  reconnect?: boolean                           // default true. A 4401 close (refused credential) ends it: requests and every `ready`, pending and later, reject UNAUTHORIZED with the message authenticate threw; onDisconnect(4401, reason) fires
  reconnectBaseMs?: number                      // default 500
  reconnectMaxMs?: number                       // default 30000
  reconnectFactor?: number                      // default 2
  keepalive?: number                            // ms, off by default: ping every N ms; nothing heard back by the next ping → drop the socket and reconnect. Use against a transport that runs no server heartbeat
  onError?: (error, info: ClientErrorInfo) => void  // a lifecycle hook threw, or kind 'resubscribe': a subscription is no longer live — info { collection } (rows) · { collection, id } (doc) · { topic }
  crdtCollections?: CrdtCollectionClient       // universal client CRDT engine — `crdtCollectionsClient()`; REQUIRED to open any CRDT document collection. Row collections need no client backend (driven by the contract + server).
  onStoreError?: (error, info: { store: string; id: string }) => void   // a rejected CRDT-doc write (schema/policy); the client then hard-resyncs its replica
}
// url + a custom WebSocket impl now live on the transport: webSocketClientTransport({ url, WebSocket }).
// Other transports (HTTP/SSE, libp2p) are available — see the Transports guide.

// SuperLineClient<C, R> is a typed proxy narrowed to role R's effective surface (shared ∪ R):
type SuperLineClient<C, R> = {
  [K in keyof Requests<C, R>]: (input, opts?: CallOptions) => Promise<output>  // throws SuperLineError
} & {
  on<E extends keyof Events<C, R>>(event: E, handler: (data) => void): () => void   // returns unsubscribe
  subscribe<T extends keyof Topics<C, R>>(topic: T, handler: (data) => void): Subscription
  implement(handlers: { [K in keyof ServerRequests<C, R>]?: (input) => Awaitable<output> }): void  // answer server→client requests; throw SuperLineError for typed failure
  collection(name: string): CollectionHandle | DocHandle   // typed by the contract: a row collection → query handle (subscribe/query one-shot/insert/update/delete/batch); a CRDT collection → open-by-id DocHandle. See Collections.
  close(): void
  readonly connected: boolean
  readonly role: R
  readonly env: EnvHandle<EnvOf<C, R> | null>   // server-vended, client-visible per-conn state. See "Connection env" below.
}

interface EnvHandle<E> {
  readonly current: E                // latest env pushed by the server (null until the first push / for a role with no env)
  readonly ready: Promise<void>       // resolves after the first `env` push — await before reading `current`
  subscribe(cb: (env: E) => void): () => void
}

interface CallOptions { timeoutMs?: number; signal?: AbortSignal }
interface Subscription { readonly ready: Promise<void>; unsubscribe(): void }  // ready rejects if denied/disconnected

backoffDelay(attempt, { baseMs, maxMs, factor }): number   // exponential + full jitter (exported util)
```

Client behavior:
- Auto-reconnect (backoff + jitter; the delay starts over at the first frame received, not when the socket opens); topics auto-re-subscribe on reconnect.
- In-flight requests reject `DISCONNECTED` on drop; calls made while reconnecting are queued and flushed.
- At-most-once: messages sent while offline are not replayed.
- A server resuming this connection on a fresh instance (a hibernation wake) may refuse one subscription while the socket stays open: it arrives as `onError(err, { kind: 'resubscribe', … })`. A refused topic also drops its listeners.

## Transports (client↔server wire — pluggable)

Pass to `transports: [...]` (server) / `transport:` (client). WebSocket is the default; the others are drop-in alternatives. `RawConn`/`ServerTransport`/`ClientTransport`/`Handshake`/`AuthOutcome` are core types.

```ts
// @super-line/transport-websocket — default
webSocketServerTransport(opts?: { server?; path?; backpressure?; perMessageDeflate? }): ServerTransport   // perMessageDeflate: boolean | ws options, off by default; compresses frames for clients that offer it   // inspector is now a plugin — plugins: [inspector()], not a transport option
webSocketClientTransport(opts: { url: string; WebSocket?: typeof WebSocket }): ClientTransport
wsServerRawConn(ws, backpressure?): RawConn        // adopt a raw ws (e.g. attach to an existing server)

// @super-line/transport-http — SSE downstream + POST upstream, or long-poll; mounts on an http.Server
httpServerTransport(opts: { server: http.Server; basePath?; sessionTimeout?; keepalive?; pollTimeout?; maxBodyBytes?; cors?: { origin? } }): ServerTransport
httpClientTransport(opts: { url: string; basePath?; mode?: 'sse' | 'longpoll'; EventSource?; fetch? }): ClientTransport   // carries close codes and reasons, 4401 refusals included, as WS does; libp2p carries no reason

// @super-line/transport-libp2p — BYO started libp2p node (transport + noise + yamux); see the libp2p-nat example
libp2pServerTransport(opts: { node: Libp2p; protocol?: string }): ServerTransport
libp2pClientTransport(opts: { node: Libp2p; multiaddr: Multiaddr | Multiaddr[] | PeerId; protocol?: string; dialTimeoutMs?: number }): ClientTransport

// @super-line/transport-loopback — in-memory, zero-dependency, for tests
createLoopbackTransport(): { server: ServerTransport; client(): ClientTransport }

// @super-line/transport-cloudflare — the server runs INSIDE a Durable Object (one object = one node; no adapter).
// Needs a SQLite-backed class (wrangler `new_sqlite_classes`) and the `nodejs_compat` flag for plugin-auth/inspector.
createDurableNode((ctx, env, base: { transports; nodeKey }) => server): DurableObject class   // extend + export it; build reruns on EVERY wake
routeToNode(request, namespace, { name?: (req) => string }): Promise<Response>               // Worker fetch → the node object (default name 'super-line'); a typed DurableObjectNamespace<Node> is fine
cloudflareServerTransport(ctx): ServerTransport & { fetch, webSocketMessage, webSocketClose, webSocketError }   // for a hand-written DO class: blockConcurrencyWhile(() => server.ready) — on a wake `ready` waits for every surviving socket
CLOSE_NOT_RESUMABLE  // 4409: a socket whose connection could not be resumed on wake; the client reconnects as on any drop

// @super-line/collections-cloudflare — row collections in the node object's own SQLite (relay; single node)
cloudflareCollections(ctx.storage, contract.collections): RelayCollectionStore   // build it in createDurableNode's build

// Remote rows — the runtime-created tables of OTHER Durable Objects (sources) as ONE read-only row collection on the node.
// In the SOURCE object (its own SQLite):
syncedSql(ctx, { onChange?(push: RemotePush), maxInlineChanges? = 500, maxTombstones? = 1000, maxPullChanges? = 5000 }): SyncedSql
  .query(statements: { sql, params? }[], { readOnly?, maxBytes? }): { results } | { error, statement, bytes? }   // the ONE write funnel: one tx, moves the clock, pushes after commit
  .snapshot(table, limit) · .get(table, id) · .changesSince(clock): { epoch, clock, changes, wipeAll }           // expose all three as RPC methods — the node calls them
// In the NODE (clustering 'self', read-only — every write → FORBIDDEN):
remoteRows({ collection, storage: ctx.storage, stub: (storeId) => sourceStub, onWipe?(storeId), snapshotLimit? = 1000 }): RemoteRowsStore
  .ingest(storeId, push)   // call it from the node RPC method the source's onChange targets
  .resume(storeIds?)       // after `server.ready` on a wake: pull what these sources changed while the node slept; no ids = every source with a saved clock
// @super-line/collections-cloudflare/contract — imports only zod + core, never cloudflare:workers
remoteRowsCollection(name): ContractPlugin   // defineContract({ plugins: [remoteRowsCollection('storeRows')] }); rows { key: `${storeId}:${table}:${id}`, storeId, table, id, data: Record<string, string | number | null | { blob: base64 }> }
type Statement, Outcome, Result, Value, QueryOptions   // the source `query` wire types, for a browser that calls it through your Worker
// @super-line/server — one backend over several, routed by collection name
composeCollections({ default: CollectionStore, [collection]: CollectionStore }): CollectionStore

// @super-line/collections-crdt-cloudflare — CRDT docs in the same object's SQLite (relay; snapshot-per-doc)
crdtCloudflareCollections(ctx.storage, contract.collections, { debounceMs? }): CrdtCollectionStore   // sync; peer: collections-crdt-memory
```

On Cloudflare the object hibernates between events while sockets stay open; on wake the server resumes every connection (subscriptions, open docs, rooms, env) and the client sees nothing. The server runs no heartbeat there (pings are answered by the platform without waking it), so give browser clients `keepalive`. In-memory state does not survive a wake: `conn.data`, and anything in a memory collection backend — use `cloudflareCollections` for rows. The `createDurableNode` factory is the object's constructor and `onConnection` runs again for every resumed socket, so seed shared rows inside `ctx.blockConcurrencyWhile` (it completes before any event) and make connection side effects idempotent (join only if not already a member). Keep `ctx`/`env` JSON-serializable — the connection snapshot is JSON, so a `Date` comes back as a string. plugin-auth's sessions survive a wake (only a session whose socket didn't come back is ended), but no heartbeat refreshes `lastSeenAt` while a session is open — read `connectedAt !== null` as online there, and give the chat client `presenceTimeoutMs: Infinity` (a vanished client stays online until the platform reports its socket closed, timing undocumented). It lays tables out exactly as `sqliteCollections` does, opens them on first use, and within Durable Object SQLite's limits: at most 98 schema fields per collection, 2 MB per row. A collection whose schema changed non-additively (a field changed type or was removed, a required field added) fails its own operations with an `INTERNAL` error naming it, without touching the rest of the object; rename the collection or migrate its table yourself. For CRDT docs use `crdtCloudflareCollections`: a doc loads on first use after a wake, edits are written through per doc after `debounceMs` (250 ms; a pending write keeps the object awake that long, and only a forced reset such as a deploy loses that window), and a doc whose encoded state outgrows 2 MB is refused with an `INTERNAL` error naming it — split big content across docs. A plugin running timers keeps the object awake: plugin-queue's polls always, plugin-inspector only while a Control Center watches the live feed. Every request the object receives wakes it, so route only the WebSocket path to it.

Remote rows: a source pushes every committed batch to the node, which applies the next clock inline and otherwise pulls `changesSince`; a lost push is never retried and heals at the source's next push, the next subscribe, or `resume`. A subscribe must pin `storeId` with `eq()`, and may pin `table` (omit it to read every table of the store), or pin `key` alone to read one row, which `snapshotLimit` doesn't cap (else `VALIDATION`); the rest of the filter and `orderBy` run on the node over at most `snapshotLimit` rows read from the source table. Live changes aren't capped but every (re)snapshot is, so a subscription to a table over the limit can shrink on any reconnect. `data` is untyped on the contract — parse it on the client. Row id = the single-column primary key, else `rowid`; a `WITHOUT ROWID` table with a composite key is skipped. Store ids and table names must be colon-free (row ids may hold colons). Dropping/renaming a table, adding/dropping/renaming a column, deletes pruned past `maxTombstones`, a backlog over `maxPullChanges`, or `deleteAll()` on the source breaks its history: `onWipe(storeId)` runs, and you close that source's readers with `conn.raw.close(4409, 'resync')` so they reconnect into a fresh snapshot — no resync frame exists. A delete reaches every subscriber of the collection on the node as a data-less delete carrying the key, so deleted rows' store ids, table names and row ids are visible to all of them (data never is); an insert/update reaches only subscribers whose filter + policy admit its `storeId` and `table`. A backend can declare such never-changing fields with the optional `CollectionStore.fixedFields?(n)` (`remoteRows` names `storeId`, `table`). The source runs with `recursive_triggers` on, owns every `_sl_`-prefixed object, and its `meta.rowsWritten` includes the change log's writes. A write made with `ctx.storage.sql.exec` instead of `query` isn't pushed when it commits. Pass `cloudflareCollections` only the collections it owns (`const { storeRows, ...owned } = contract.collections`), or it lays out an unused table. `composeCollections`: a batch spanning two backends throws `VALIDATION`; a composite is `self` only when every backend is, and any mix is `relay` with its `self` collections read-only (`FORBIDDEN`); a backend named twice is one backend; the server refuses to start when a name other than `default` isn't a row collection on the contract.

Writing a transport for a host that hibernates (sockets outlive the server instance, e.g. a Durable Object) uses three optional `ServerTransport` members and one start hook:

```ts
interface ServerTransport {
  liveness?: 'server' | 'socket'   // 'socket' on EVERY started transport → the server runs no heartbeat timer (it would keep the host awake)
  onSnapshotChanged?(connId: string, snapshot: ConnectionSnapshot): void   // declaring it turns snapshots on; called synchronously from accept onward — persist before returning, forget on close
  onHold?(count: number): void     // outstanding plugin busy tokens; stay awake while > 0
}
// start(hooks): hooks.adoptConnection(raw, snapshot) hands a surviving socket to the NEW server instance; do it from the
// promise start() returns, so `srv.ready` (and PluginContext.ready) mean every surviving socket is back. Its live
// subscriptions are re-run through the ordinary handlers (policies re-evaluated) without acks to the client; a
// refused one reaches the client as onError 'resubscribe'. Pass `auth.connectionId` (keep the one authenticate
// returned, else mint one) to hooks.onConnection so the transport knows which id to tag the socket with.
interface ConnectionSnapshot {
  auth: AuthOutcome & { connectionId: string }   // env as currently vended
  connectedAt: number
  rooms: string[]                                // host-joined rooms
  frames: Array<SubFrame | CSubFrame | CDOpenFrame>   // acknowledged, still-live subscribes
}
// A snapshot is JSON-safe only when ctx and env are. conn.data is NOT kept; onConnection runs again on adoption.
```

## Adapters (server↔server fan-out — pluggable)

```ts
// @super-line/adapter-redis
createRedisAdapter(options?: { url?: string; presenceTtlMs?: number } | string): Adapter
// createRedisAdapter('redis://localhost:6379')  — pass to every server's `adapter`
// presenceTtlMs (default 90_000): node liveness key TTL, refreshed by the heartbeat; must exceed heartbeat interval

// @super-line/adapter-libp2p — broker-less gossipsub mesh (BYO node OR a built-in one); presence via gossip
// discovery: 'mdns' (LAN/docker) | { mdns } | { bootstrap: [multiaddr] } | { relay: multiaddr } | array; omit = none
createLibp2pAdapter(opts?: { node?; discovery?; listen?; transport?; identity?; topic?; presence? }): Promise<Adapter & { node }>
createRelayNode(opts?: { port?; listen?; identity?; topic?; relay? }): Promise<Libp2p>  // public rendezvous node for { relay }

// @super-line/adapter-rabbitmq — one durable `direct` exchange; per-node exclusive queue
createRabbitmqAdapter(opts?: { url?; connection?; exchange?; queuePrefix?; presence? } | string): Promise<Adapter & { connection }>

// @super-line/adapter-zeromq — brokerless mesh / central proxy / BYO sockets
createZeroMqAdapter(opts: { bind; peers? } | { mode: 'proxy'; frontendUrl; backendUrl } | { pub; sub }): Promise<Adapter>
```
Redis: Pub/Sub (two connections) + a presence store. All adapters are at-most-once. Run more than one server process? Every server needs an adapter (the SAME backend). They carry rooms, topics (including cluster-bus `server.publish`/`server.subscribe`), targeted `toConn`/`toUser` sends, server→client request replies, change/delete fan-out for `relay` collection backends, AND the cluster presence registry (redis/libp2p/rabbitmq/zeromq all ship a `PresenceStore`).

## @super-line/react

**Registered module-level binding (the default).** Declare `Register` ONCE (one declaration per TS
program) and import hooks directly — no factory, no destructuring:

```ts
declare module '@super-line/react' {                       // an ambient .ts in the app source
  interface Register { contract: typeof api; role: 'user' }
}

// then, module-level (all typed by Register; unregistered app = hard type error at the provider):
SuperLineProvider: ({ client: SuperLineClient | null; children }) => ReactNode   // null = hooks idle
useSuperLineClient(make: () => SuperLineClient, deps?: unknown[]): SuperLineClient | null
  // StrictMode-safe ownership: builds in a committed effect, closes in its cleanup, rebuilds on deps
  // change; null until the first commit. NEVER build a client in useState(() => …) — construction
  // connects and close() is terminal, so a discarded double-render leaks a live socket.
useClient(): SuperLineClient           // throws with no client
useMaybeClient(): SuperLineClient | null
useEvent(event, handler): void
useSubscription(topic): data | undefined                   // latest value
useRequest(method, input?, opts?: { enabled?: boolean }): {
  data?; error?: unknown; loading: boolean
  refetch: () => Promise<output>       // re-runs with the hook's input; rejects in manual mode
  call: (input) => Promise<output>     // the manual path
}
  // ARITY IS THE MODE SWITCH: with an input it AUTO-FETCHES (mount + JSON-stable input change +
  // client swap; exactly once per (client, input) even under StrictMode); without one nothing ever
  // auto-fires (mutation form). No-input methods opt in with an explicit `undefined` input;
  // enabled: false holds fire (enabled: !!id covers "wait until known").
useCollection(name, query?: CollectionQuery | null): {     // live row-set; query: null = explicit idle
  rows: RowOf<C, N>[]                  // ordered + limited by the query
  ready: boolean                       // initial snapshot applied ("loading" vs "genuinely empty")
  error?: unknown                      // denied subscribe
  insert / update / delete             // write-through
  batch: (ops) => Promise<void>        // ONE atomic batch
  handle: CollectionHandle | undefined // underlying handle (stable; handle.query(q) = one-shot read)
  sub: LiveRowSet | undefined          // underlying live set — windows, not ownership
}
useDoc(name, id, deps?): {             // id: string | null | undefined | (() => id | Promise<id>)
  data: SnapshotOf<C, N> | undefined   // pre-ready this may be a (possibly empty) LOCAL snapshot
  ready: boolean                       // catch-up snapshot applied — THE gate (bind editors on this)
  error: unknown                       // denied/absent open (NOT_FOUND/FORBIDDEN), resolver failure
  deleted: boolean
  handle: DocHandle | undefined        // reactive underlying handle
  native: unknown                      // engine doc (yDocOf(...) for Yjs); identity-stable until replaced
  set / update / delete                // whole-doc replace / merge keys / surgical key removal
}
  // null/undefined id = idle; a resolver re-runs when `deps` change (inline arrows safe)
useEnv(): EnvOf<C, R> | null

useLiveQuery<Row>(make: (() => LiveRowSet<Row>) | null, deps): { rows; ready; error?; sub }
  // context-free LiveRowSet → React glue (what useCollection is built on); null make = idle
```

With plugin-auth, mount `<SuperLineAuthProvider>` instead of `SuperLineProvider` — it feeds this same
context. StrictMode is supported everywhere (providers build clients in committed effects).

**Factory escape hatch** — for multi-contract apps and tests (each instance is a PRIVATE context;
never mix a factory's hooks with the registered provider): `createSuperLineHooks<C, R>()` returns
`{ Provider, useClient, useMaybeClient, useEvent, useSubscription, useRequest, useDoc, useCollection, useEnv }`
with the same shapes as above.

## Connection env

`env` is a typed, per-connection, **server-owned, client-visible**, mutable, ephemeral state bag — the visibility-mirror of `conn.data` (server-only): `data` is your server-side scratch, `env` is the same but the client sees it. It exists to hand a live connection working credentials/config (an external API key, a project id) that the CLIENT's own code — never an LLM — wires into outbound calls. Never persisted; re-seeded on every reconnect.

```ts
// CONTRACT — declared per role, sibling to `data`:
roles: {
  user: { env: z.object({ apiKey: z.string() }), clientToServer: {…}, serverToClient: {…} },
}
// EnvOf<C,R> — role R's env type (its schema's output, or `null` if the role declares no `env`)
// AnyEnv<C>  — union over every role's env

// SERVER — authenticate seeds the INITIAL value (env is optional; omit/return undefined = none):
authenticate: async (h) => ({ role: 'user', ctx, env: { apiKey: await mintKey() } })
// AuthResult<C> = { [R]: { role: R; ctx: unknown; env?: EnvOf<C,R> } }[R] — ctx/env are one connect-time call,
// two separate bags: ctx is frozen + server-only (authorization keys on it); env is mutable + client-visible.

// updated LIVE later (rotation/re-scope) — each call validates against the role's env schema and pushes
// a full-value `env` wire frame (last-write-wins, no client-held history):
conn.setEnv(value)                    // node-local — THIS connection only
srv.toConn(id).setEnv(value)          // cross-node — one connection, wherever it lives
srv.toUser(userId).setEnv(value)      // cross-node — every one of the user's connections

// CLIENT — a reactive handle, `client.env` (EnvHandle<EnvOf<C,R> | null>):
await client.env.ready                // resolves after the first push — kills the connect-time race
client.env.current                    // latest value (null until the first push / for a role with no env)
client.env.subscribe((env) => { … })  // fires on every update; returns an unsubscribe fn

// REACT
const env = useEnv()                  // EnvOf<C,R> | null; reactive, re-renders on every push
```

- **Server-vended — the client cannot write it.** There is no client-side `set`; only `conn.setEnv` / `srv.toConn(id).setEnv` / `srv.toUser(uid).setEnv` push a new value.
- **`@super-line/plugin-auth` integration:** `auth({ resolveEnv })` computes the initial `env` from the resolved `AuthContext` at connect — `resolveEnv?: (ctx: AuthContext) => AnyEnv<C> | undefined | Promise<AnyEnv<C> | undefined>` (`undefined` = none; since `authKit` owns `authenticate` on the host's behalf, this is where identity-keyed env logic lives). `authKit.pushEnv(userId, env): void` updates it live, cluster-wide, later (a key rotation/re-scope) — a thin wrapper over `srv.toUser(userId).setEnv(env)`.
- **Never persisted.** Lives only in memory on the connection; re-seeded from `authenticate`/`resolveEnv` on reconnect. Any durable *authorization* is the host app's concern, not super-line's.
- **Inspector: masked by default.** The Control Center's `ConnView` and its `env.set` live-feed event show `env`'s shape but mask every value to `•••` — the OPPOSITE of `ctx`/`data`'s deny-list `redact`. Allow-list the safe keys with `inspector({ revealEnvKeys: ['projectId'] })`.

Code-only: wire `env` into tool implementations / outbound calls in your own code; never render or forward a raw value to an LLM.

## Collections (typed rows)

Collections are super-line's **typed, on-contract** persisted state: named sets of **rows**, each schema-validated. super-line is the server-authoritative **sync source**; **TanStack DB is the client query engine** (joins/live-queries/optimism) via `@super-line/tanstack-db`. Rows are declared IN the contract, so the server validates every write and types flow end-to-end (`RowOf<C,N>`). Deletion/routing is filter-based, not per-id channels.

```ts
// CONTRACT — a top-level `collections` block (rows flow end-to-end via RowOf<C,N>):
defineContract({
  collections: {
    users: { schema: z.object({ id: z.string(), name: z.string() }), key: 'id' },
    messages: { schema: z.object({ id: z.string(), channelId: z.string(), authorId: z.string(), text: z.string() }), key: 'id', references: { authorId: 'users' } },
  },
  roles: { /* … */ },
})

// SERVER — ONE backend serves all collections (single tx domain → atomic cross-collection batches) + row policies:
createSuperLineServer(api, {
  collections: memoryCollections(),            // or sqliteCollections({ file, collections: api.collections }) (relay) · cloudflareCollections(ctx.storage, api.collections) (relay, in a Durable Object) · await pgliteCollections({ pgUrl, electricUrl?, collections: api.collections }) (self)
  // SQL backends derive one typed table per collection by reading the schema's Standard JSON Schema
  // — works with Zod 4.2+, Zod Mini 4.2+, ArkType 2.1.28+, VineJS 4.3+, Sury 11+, stnl 2.1+, and
  // Valibot 1.2+ via toStandardJsonSchema() from @valibot/to-json-schema. A validator whose library
  // lacks the companion spec, or a root that isn't an object (a union), still works: that collection
  // falls back to key + one _sl_data JSON column (correct, just no SQL column typing or pushdown,
  // except a filter on the key: on SQLite/Durable Objects it still finds rows without a table scan).
  // Same per-field fallback for anything JSON Schema can't express, e.g. a .transform(). A root
  // .meta({ id }) plans like the object without one.
  // composeCollections({ default: backend, storeRows: otherBackend }) from @super-line/server serves the named
  // collections from another backend (atomic per backend: a batch spanning two throws VALIDATION).
  checkReferences: true,                        // opt-in advisory FK existence check (no cascades)
  policies: {                                   // DENY-BY-DEFAULT: omit read/write ⇒ that op is server-only
    messages: {
      read: (principal, ctx) => isIn('channelId', ctx.channels),  // → IR filter ANDed into every snapshot + live change; return undefined = whole collection
      write: (principal, op, next, prev) => op === 'delete' ? prev?.authorId === principal : next?.authorId === principal,
    },
  },
})
srv.collection('messages').insert/update/delete/read/snapshot   // server co-write: policy-free, schema-validated
await srv.collection('messages').count(eq('channelId', 'general')) // → number, without reading rows (SQL: one COUNT(*) when the filter compiles exactly); policy-free — AND in the caller's visibility yourself; omit the filter for the whole collection
await srv.collection('screens').countBy('labels', filter?, { order?: 'count'|'value', limit? }) // → [{ value, count }] facet counts, most rows first; null is a group, missing joins none;
//   an array field counts each row once per distinct element (= what has() matches); top-level fields run as one GROUP BY on SQL backends; policy-free like count
await srv.batch([                                               // several co-writes, across row collections, as ONE atomic batch
  { op: 'delete', collection: 'messages', id: 'm1' },
  { op: 'insert', collection: 'messages', row: { /* … */ } },
])
await srv.conditionalBatch([{ collection: 'messages', id: 'm2', filter: eq('channelId', 'general') }], ops) // false = a condition failed, nothing applied
// An update that leaves a row exactly as it was reaches no subscriber (pglite excepted: its feed has no prior row).

// CLIENT — client.collection(name), typed by the contract:
const sub = client.collection('messages').subscribe({ filter: eq('channelId', 'general'), orderBy: [{ field: 'createdAt', dir: 'asc' }], limit: 50 })
await sub.ready                                 // AWAIT before depending on live delivery (frames process concurrently)
sub.rows()                                      // current rows, ordered + limited
sub.subscribe((ev) => {})                       // { type: 'insert'|'update'|'delete', id, row } — NON-optimistic (optimism is TanStack's job)
await client.collection('messages').insert(row) // also update(row) / delete(id) / batch([{type,row}|{type:'delete',id}]) — atomic
// React: const { rows, insert, update, delete: del } = useCollection('messages', { filter: eq('channelId', id) })

// QUERY IR (from @super-line/core) — one evaluator shared by routing/snapshots/client re-filter:
and/or/not · eq/neq/lt/lte/gt/gte(field, value) · isIn(field, values) · like/ilike(field, pattern) · has(field, value)   // field = dot path
// has = the array at `field` holds an element === value (never matches a non-array). Strings compare by code point (= SQL binary collation); like's % spans newlines.
// SQL backends run a query entirely in SQL (WHERE + ORDER BY + LIMIT/OFFSET) when it compiles exactly: scalar comparisons incl. text ranges/ISO dates, in, like, ASCII ilike, has on a top-level array,
// orderBy on number/text columns. like with `_`, ilike with non-ASCII, JSON-field filters, boolean orderBy → SQL narrows, JS sorts + windows. End orderBy on a unique field for stable pages.
type CollectionQuery = { filter?: Expr; orderBy?: { field, dir: 'asc'|'desc' }[]; limit?; offset? }
matchesFilter(filter, row): boolean · applyQuery(rows, query): rows   // the evaluator — for a backend that filters/sorts/windows in JS
excludesOn(filter, row, fields): boolean   // true only if `filter` is false on `row` judged on `fields` alone (a leaf on any other field is unknown; `and` excludes if any conjunct does, `or` if every branch does, `not` never)

// BACKEND SEAM (writing your own CollectionStore) — optional:
count?(n, filter): number   // rows matching filter (undefined = all); absent ⇒ the server counts snapshot(n, { filter })
countBy?(n, field, filter): ValueCount[]   // every group, unordered, exactly as core's countValues(rows, field) forms them; absent ⇒ countValues over a snapshot. The server orders + limits (orderValueCounts)
fixedFields?(n): readonly string[]   // fields of collection n whose value never changes for a key (remoteRows: ['storeId', 'table']).
// A `self` backend's prev-less update otherwise reaches EVERY subscriber, a non-matching one as a data-less delete; with
// fixedFields the server skips a subscriber whose filter (policy included) excludesOn those fields. A prev-less DELETE
// carries no row, so it still reaches every subscriber. Never name a field that can change: a subscriber on
// `status = 'open'` holding the row must still get the delete when an update closes it.

// TANSTACK DB adapter — the query engine (joins, live queries):
import { createCollection, createLiveQueryCollection, eq as teq } from '@tanstack/db'
import { superLineCollectionOptions } from '@super-line/tanstack-db'
const messages = createCollection(superLineCollectionOptions(client, api, 'messages', { query: { filter: eq('channelId', 'general') } }))
const users = createCollection(superLineCollectionOptions(client, api, 'users'))
createLiveQueryCollection((q) => q.from({ m: messages }).join({ u: users }, ({ m, u }) => teq(u.id, m.authorId), 'inner').select(({ m, u }) => ({ id: m.id, text: m.text, author: u.name })))
```

Backends (all drop-in, one line to swap): `@super-line/collections-memory` (in-memory · relay) · `collections-sqlite` (SQLite · relay, IR→SQL snapshot pushdown) · `collections-cloudflare` (Durable Object SQLite · relay, same pushdown; plus `remoteRows`, other Durable Objects' tables as one read-only `self` collection — see the Cloudflare section) · `collections-pglite` (central Postgres + Electric→PGlite · **self**, no adapter). Inspector: `listCollections` / `queryCollection` + a Control Center **Collections** view (schema, references and a row browser). Guide: `/collections/`; example: `examples/collections`.

### CRDT document collections

A collection has **two consistency models** — LWW **rows** (above, queryable) and CRDT **docs** (whole-document merge, opened by id). A CRDT collection is declared with a `crdt` key (**no `key`** — the id is external) and is **opened by id, not queried**.

```ts
// CONTRACT — the `crdt` key discriminates
// (DocOptions: { mode?: 'shallow'|'document'; opaque?: string[]; validate?: boolean }):
defineContract({ collections: { scenes: { schema: z.object({ shapes: z.record(z.any()) }), crdt: { mode: 'document' } } } })

// SERVER — a SEPARATE backend (crdtCollections:, NOT collections:) + guard-shaped policies (deny-by-default):
createSuperLineServer(api, {
  crdtCollections: crdtMemoryCollections(),           // relay · in-memory (ships the universal crdtCollectionsClient)
  //             or await crdtLibsqlCollections({ url, authToken?, table?, debounceMs?, docOptions? })  // durable · relay (libsql/Turso)
  //             or crdtCloudflareCollections(ctx.storage, api.collections)  // durable · relay, inside a Durable Object
  policies: { scenes: { read: (principal, id, snapshot?) => true, write: (principal, id) => true } },  // guard shape, NOT the RLS filter
})
await srv.collection('scenes').create(id, data)       // creation is SERVER-authoritative; clients open EXISTING docs (nonexistent → NOT_FOUND)
const co = srv.collection('scenes').open(id, { origin? })  // reactive server co-writer: getSnapshot/subscribe/set/update/delete(path)/close

// CLIENT — needs crdtCollections: crdtCollectionsClient() (the universal client engine, any tier):
const doc = client.collection('scenes').open(id)      // → DocHandle { getSnapshot, subscribe, set, update, delete(path), native(), deleted, ready, close }
await doc.ready
// React: const { data, set, update, delete: del, deleted } = useDoc('scenes', id)
```

- **Validate-before-commit** — CRDT deltas ARE schema-validated. The ingress node merges each delta onto a scratch copy, snapshots to plaintext, validates against the contract schema, then commits + fans out **only if valid**; relay nodes trust the already-validated relayed delta. So a CRDT doc is schema-enforced end-to-end.
- **Reject → resync.** A rejected write (schema or write-policy) was applied optimistically, so the client re-opens and hard-**resets** its replica to authoritative, discarding the bad edit (`onStoreError` still fires). Validation runs on the **post-merge** state, so keep CRDT schemas to per-field/structural rules — an aggregate/cross-field constraint (maxItems, sum-of-fields) can reject a valid-looking concurrent write; put those in requests.
- Access = guard-shaped `CrdtCollectionPolicy` (`read(principal,id,snapshot?)→bool`, `write(principal,id)→bool`), deny-by-default — NOT the RLS filter shape LWW rows use. Wire: per-doc channel `d:<n>:<id>`, frames `cdopen/cdwr/cdchg/cddel/cdclose`.
- Backends: `collections-crdt-memory` (relay + the universal `crdtCollectionsClient`) · `collections-crdt-libsql` (durable · relay, `await crdtLibsqlCollections`, snapshot-per-doc) · `collections-crdt-cloudflare` (durable · relay, `crdtCloudflareCollections(ctx.storage, collections)`, snapshot-per-doc in a Durable Object's SQLite, ≤ 2 MB per doc) · `collections-crdt-pglite` (**self**: `await crdtPgliteCollections({ pgUrl, electricUrl?, docOptions? })` — central Postgres Yjs op-log + per-node Electric→PGlite replica, validate-before-commit at ingress, no adapter). Inspector surfaces them in `listCollections` (synthetic `id` key) + `queryCollection` synthesizes `{ id, ...snapshot }` doc-rows (browsable in the Control Center Collections view). Guide: `/collections/crdt-documents`; example: `examples/ai-canvas`.

**Collaborative text — a native root.** A described field is diff-and-patched **whole** on every write, so a string in the schema is *replaced*, not merged: two people in one paragraph and one loses their keystrokes. Rich text therefore lives in a **native root** — a CRDT type bound *beside* the described root, in the same document.

```ts
collections: { notes: { schema: z.object({}), crdt: { mode: 'document', validate: false } } }

import { yDocOf } from '@super-line/collections-crdt-memory'
const handle = client.collection('notes').open(docId)
await handle.ready
Collaboration.configure({ document: yDocOf(handle), field: 'body' })   // Tiptap: `field` IS the Yjs root key
// React: const { native } = useDoc('notes', docId)  → pass to yDocOf(); it is a VALUE, so it can be a dep
```

- **No provider.** An editor wants a `Y.Doc` and does not care how it syncs. A native root replicates with no extra work (the wire already carries whole-document updates) and survives op-log compaction for the same reason.
- **Replication is free, legibility is forfeit.** The plaintext snapshot materialises only the described root, so a native root is absent from the inferred type, from validation, from the queryable projection and from the inspector. `yDocOf` lives in the engine package so `@super-line/client` gains no CRDT dependency (`DocHandle.native()` is `unknown`).
- **Set `validate: false`** (see below) and **keep validatable state out of that document** — a rejected write rebuilds the replica on a fresh `Y.Doc`, orphaning the editor bound to the old one. Put the title/owner in a **row collection** beside it, which you want regardless: a CRDT collection is opened by id and never queried, so a document's own title could not live in it and stay sortable.
- **A Yjs root's kind is fixed on first use** — open `body` as a text type once and nothing can later open it as the fragment an editor expects. Keep the root name in a shared constant.

**`crdt: { validate: false }` — skipping ingress validation.** The server passes **no** validator, so the backend skips the merge-and-check entirely instead of running it and discarding the result. Use it when writes are too fine-grained to validate: the check is proportional to document size and history depth (a CRDT has no cheap clone; a durable backend re-reads the log), which is fine per shape and ruinous per keystroke. **The cost is exact — the policy becomes the only gate on content:** it still decides *who* may write, and nothing then decides *what*. Row-collection validation is unaffected (per-row, cheap, no history). Relayed deltas already skipped it, having been validated at their own ingress node. Example: `examples/react-chat-transports` (a Tiptap document per chat channel, with live carets).

## @super-line/plugin-auth

First-party authentication as a **paired plugin** — a contract fragment + a runtime server plugin + a client. Subpath exports: `.` (contract half), `/server`, `/client`, `/react`. Identity lives in **seven** collections: `users` (public directory) and `userPresence` (safe public aggregate) are client-readable; `credentials`/`accessTokens`/`sessions`/`apiKeys`/`passwordResets` are deny-all. Only the `guest` role is hardcoded; every other role is data-driven from the user's `roles[]`.

```ts
// . (contract half)
authContract(): ContractPlugin        // merges the `guest` role + the 7 identity collections + the shared/guest auth requests INTO the contract
GUEST_ROLE = 'guest'
// schemas: userSchema/credentialSchema/accessTokenSchema/sessionSchema/userPresenceSchema/apiKeySchema/passwordResetSchema
// types:   AuthUser, AuthCredential, AuthAccessToken, AuthSession, AuthUserPresence, AuthApiKey, AuthPasswordReset
interface AuthContext<Claims = Record<string, unknown>, Sealed = Record<string, unknown>> {  // = conn.ctx, uniform across roles
  userId: string | null; roles: string[]; sessionId: string | null
  authMethod: string | null    // 'access-token' | 'api-key' | 'jwt' (signed) | 'jwt-sealed' | null (guest)
  authId: string | null        // the access-token / api-key row id backing this connection
  claims?: Claims              // a bearer assertion's PUBLIC payload — assertion connections only
  sealed?: Sealed              // a sealed assertion's ENCRYPTED payload, decrypted server-side; never readable by the holder
}
// userPresence row: { userId, connectedAt: number|null, lastSeenAt: number|null } (key 'userId') — client-readable
//   when usersReadable; the safe aggregate of a user's sessions (drives online dots without exposing session rows).

// /server — the factory is `auth`; bind the result to `authKit`
auth<C>(opts: AuthServerOptions<C>): AuthServer<C>
interface AuthServerOptions<C> {
  contract: C
  collections: CollectionStore          // MUST be the SAME store instance passed to createSuperLineServer
  defaultRoles?: string[]               // default ['user']; must be contract roles
  accessTokenTtlMs?: number             // default 30 days
  usersReadable?: boolean               // default true (open read on `users` + `userPresence`)
  jwt?: AssertionOptions                // enables server-side minting (authKit.tokens.*) + stateless params:{ jwt } connect. See "Bearer assertions"
  rejectUnauthenticated?: boolean       // default false. true ⇒ a PRESENTED-but-invalid credential throws UNAUTHORIZED at
                                        // connect instead of silently resolving to guest — the client gets close 4401 and stops. A credential-LESS connect (and an
                                        // explicit role:'guest') still resolves guest either way.
  sendPasswordReset?: (a: { user: AuthUser; token: string }) => void | Promise<void>
  passwordResetTtlMs?: number           // default 1 hour
  resolveEnv?: (ctx: AuthContext) => AnyEnv<C> | undefined | Promise<AnyEnv<C> | undefined>   // seeds client.env at connect from the resolved identity; undefined = none
  hooks?: AuthHooks<C>                  // before/after around authenticate + the imperative kit. ⚠️ payloads carry RAW secrets
  onHookError?: (error: unknown, op: string) => void   // sink for a swallowed non-vetoable hook throw. Default console.error
}
interface AuthServer<C> {
  authenticate: (h: Handshake) => Promise<AuthResult<C>>   // → { role, ctx: AuthContext, env? }
  identify: (conn) => string | undefined                   // principal = ctx.userId
  plugin: SuperLinePlugin                                  // runtime half: auth handlers + row policies for the identity collections
  revoke: (userId: string) => Promise<void>               // revoke access tokens + end sessions + toUser(userId).disconnect() cluster-wide
  pushEnv: (userId: string, env: AnyEnv<C>) => void        // update client.env live, cluster-wide (rotation/re-scope) — wraps srv.toUser(userId).setEnv
  users: AuthUsersApi                                      // get/find/create/update/setRoles/deactivate/reactivate
  credentials: AuthCredentialsApi                          // create/setPassword
  apiKeys: AuthApiKeysApi                                  // create/listFor/revoke
  tokens: AuthTokensApi                                    // mintSigned/mintSealed/verify — needs auth({ jwt })
}

// hooks — nested to MIRROR the authKit surface; every field optional. Server-invoked ops only:
// the client request handlers (signIn/signUp/…) are deliberately absent — they already have a veto seam in `use:` middleware.
interface AuthOpHook<In, Out> {
  before?: (input: In) => In | undefined | void | Promise<…>   // return a value to TRANSFORM, throw to VETO
  after?: (result: Out) => void | Promise<void>                // a throw propagates; the write already happened
}
interface AuthHooks<C> {
  authenticate?: {                                          // fires for EVERY resolution, guests included
    before?: (h: Handshake) => Handshake | undefined | void | Promise<…>          // ⚠️ h.query carries jwt / apiKey
    after?: (r: AuthResultOf<C>, h: Handshake) => AuthResultOf<C> | undefined | void | Promise<…>  // may TRANSFORM (enrich ctx, override env, change role)
  }
  users?: { create?; update?; setRoles?; deactivate?; reactivate? }   // deactivate.before CANNOT veto → throw routes to onHookError
  credentials?: { create?; setPassword? }
  apiKeys?: { create?; revoke? }                             // apiKeys.create.after receives the raw `slp_…` key
  tokens?: { mintSigned?; mintSealed? }
}

// /client
authClient<C, R>(opts: AuthClientOptions<C, R>): AuthClient<C, R>
interface AuthClientOptions<C, R> {
  authedRole: R
  connect: (a: { role: string; params: Record<string, string> }) => SuperLineClient<C, R>   // build a client for the given role + params
  storage?: TokenStorage                // default localStorage key 'superline.auth.token'
  tokenParam?: string                   // handshake param the token rides under. Default 'token' (password access token);
                                        // set 'jwt' to connect with a server-minted assertion (→ authMethod 'jwt'/'jwt-sealed')
  resolveToken?: () => Promise<{ token: string } | null>
  // The CREDENTIAL SOURCE, not a boot hook — boot is its first consultation, every reauthenticate() another.
  // REPLACES the persisted-storage restore: start as `guest`, await the first call before `ready` resolves, swap
  // to authedRole if it yields a token. `null` ⇒ a deliberate "no credential" (guest, no error). NEVER persisted.
}
interface AuthState {
  status: 'guest' | 'authed'           // the CURRENT session; unchanged while a replacement is in flight
  pending: boolean                     // a session replacement is running (boot, signIn/Out, reauthenticate)
  error: { reason: string } | null     // set when a PRESENTED token was rejected (bad source result, or a
                                       // rejectUnauthenticated refusal) — render a reconnect banner instead of
                                       // NOT_FOUND-ing every call. A source returning null stays guest with NO error.
  userId: string | null; displayName: string | null; roles: string[]
}
interface AuthClient<C, R> {
  readonly client: SuperLineClient<C, R>   // swaps guest↔authed under the hood
  readonly state: AuthState
  readonly ready: Promise<void>            // BOOT-only, one-shot: await before reading state on load
  subscribe(cb: (s: AuthState) => void): () => void
  signUp(i: { email; password; displayName }): Promise<void>
  signIn(i: { email; password }): Promise<void>
  signOut(): Promise<void>
  reauthenticate(): Promise<AuthState>     // re-consult the source, replace the session; resolves SETTLED state
}
// Every transition throws CONFLICT if another is already in flight (state.pending) — one at a time.
// A replacement NEVER destroys a session it could not replace: the candidate is confirmed before the incumbent
// closes, so a source that throws / a refused credential leaves you signed in with `error` set.

// /react — the session owner; it feeds @super-line/react's SHARED registered binding. Register is
// declared on '@super-line/react' (see the react section) — this module exports ONLY what is auth's:
<SuperLineAuthProvider authedRole="user" connect={connect} tokenParam? resolveToken? storage?>
<SuperLineAuthProvider client={existingAuthClientInstance}>   // adopt form; never closed by the provider
useAuth(): AuthClient<C, R>                  // the STABLE instance — live .state/.client getters, re-renders
// Data hooks (useMaybeClient/useCollection/useDoc/useEvent/useSubscription/useRequest/useEnv) come
// from '@super-line/react' and idle before auth: reads empty, writes REJECT. StrictMode-safe: the
// provider builds its authClient in a committed effect and withholds children for that one commit.
```

Shared requests (every role): `signOut` / `whoami` / `createApiKey` / `listApiKeys` / `revokeApiKey`. Guest-only: `signIn` / `signUp` / `requestPasswordReset` / `confirmPasswordReset`.

### Bearer assertions — signed vs sealed

Both kinds are JWTs, both connect through the same `params: { jwt }` (super-line tells them apart by shape: a compact JWS has 2 dots, a JWE has 4), and both are **server-minted only** — there is no client-facing mint, which is exactly what makes `ctx.claims`/`ctx.sealed` trustworthy as server-authored data.

|  | **signed** (JWS) | **sealed** (JWE) |
|---|---|---|
| payload | **public** — any holder can read it | **opaque even to its own holder** |
| roles from | the token's own claims | the **user row at connect** (a later grant is live on the next connection) |
| `authMethod` | `'jwt'` | `'jwt-sealed'` |
| use it to | hand identity to a service that can't call home (verifies offline with `jose`) | route a secret **through** an untrusted client |

```ts
interface AssertionOptions {              // = the `jwt` option
  secret?: string                         // zero-config: HS256 signing + an HKDF-SHA256-derived `dir` content-encryption key
  ttlMs?: number                          // default 15 minutes
  signed?: { alg?: string; key?: string | JWK }          // alg defaults to the JWK's own, else HS256
  sealed?: { alg?: string; enc?: string; key?: string | JWK }   // defaults alg 'dir', enc 'A256GCM'
  claims?: Schema                         // any Standard Schema — validates the PUBLIC bag at mint AND verify
  sealedClaims?: Schema                   // same for the sealed bag
}
interface AuthTokensApi {
  mintSigned(userId, opts?: { claims?: unknown; expiresInMs?: number }): Promise<{ token: string; expiresAt: number }>
  mintSealed(userId, opts?: { claims?: unknown; sealed?: unknown; expiresInMs?: number }): Promise<{ token: string; expiresAt: number }>
  verify(token: string): Promise<VerifiedAssertion | null>   // null for anything that would NOT authenticate:
  //   bad signature, wrong alg, expired, undecryptable, or a DEACTIVATED subject. Returns the subject's CURRENT roles.
}
interface VerifiedAssertion { kind: 'signed'|'sealed'; userId; jti: string|null; issuedAt; expiresAt
                              roles: string[]   // asserted by a `signed` token; always [] for `sealed`
                              claims: Record<string, unknown>; sealed?: Record<string, unknown> }
```

- **Verification always uses the algorithms YOU configured** — the token's own header never selects a key, which closes the alg-confusion attack.
- **You cannot revoke an assertion.** `authKit.revoke(userId)` flushes access tokens, ends sessions and disconnects live connections, but an outstanding assertion is in no table and works until `exp` — keep `ttlMs` short. The escape hatch is `authKit.users.deactivate(id)`: connect performs one user read (the deliberate dent in statelessness), so deactivation closes even a validly-signed door.

Notes:
- **A stable `nodeKey` is REQUIRED.** `createSuperLineServer({ nodeKey: 'app-replica-1', … })` — the plugin keys per-node session reconciliation on it and **throws at boot without one**. Use a stable replica name, never a random id: a value that changes each restart leaks prior-boot sessions.
- **The factory is `auth()`**, not `createAuthKit`. Pass the **same `CollectionStore`** to `auth({ collections })` and `createSuperLineServer({ collections })` — `authenticate` reads sessions/users/apiKeys directly off it.
- **Login is a reconnect, not an upgrade.** A connection's role is frozen at connect, so `signIn`/`signUp` tear down the guest socket and reconnect as `authedRole` with `params: { token }`. Token persisted at `superline.auth.token`; `authClient` hides the guest↔authed swap.
- **Handshake precedence in `authenticate`:** `role === 'guest'` → guest; else `params.apiKey` (`slp_…`, one fixed role, stateful + revocable); else `params.jwt` (only if `jwt` is configured — stateless, unrevocable pre-expiry); else `params.token` (access token). Token/JWT paths throw `BAD_REQUEST` if no role requested, `FORBIDDEN` if the role isn't granted.
- **A bad credential DEGRADES TO GUEST by default** — an expired/forged/deactivated credential resolves to `guest` and the connection is *accepted* there, so a client built for `user` then `NOT_FOUND`s on every call rather than seeing a connect error. Either confirm with `whoami()` (shared; `null` for a guest — this is what `authClient` does) or set `rejectUnauthenticated: true` to make a presented-but-invalid credential throw `UNAUTHORIZED` at connect. A credential-*less* connect still resolves guest either way.
- **`userPresence` is the client-readable presence surface.** The plugin maintains one row per user (`connectedAt`/`lastSeenAt`, `null` when offline) as a safe aggregate of the deny-all `sessions` rows — subscribe to it for online dots instead of exposing session rows. Readable when `usersReadable` (the default); a contract that hand-declares the auth collections instead of merging `authContract()` must declare it too, or `chat()` and presence break.
- `createApiKey` returns the raw `slp_…` value **once** and requires you already hold the requested role. `revoke(userId)` deletes sessions + disconnects cluster-wide but does NOT revoke API keys (do those per-key). `requestPasswordReset` is a silent no-op without `sendPasswordReset` and always returns `{ ok: true }` (never leaks email existence); `confirmPasswordReset` flushes all the user's sessions.
- **Imperative server management** (on `AuthServer`, for provisioning users + agents from server code — all require the running server): `authKit.users.get/find/create/update/setRoles/deactivate/reactivate`, `authKit.credentials.create/setPassword`, and `authKit.apiKeys.create/listFor/revoke`. `users.create({ displayName, roles?, metadata? })` creates only a profile. Attach email/password authentication with `credentials.create(userId, { email, password? })`; omit `password` for the invite flow. API-key-only agents have no credential row. Users **soft-delete**: `deactivate(id)` stamps `deletedAt`, revokes access tokens and API keys, ends sessions, clears reset tokens, and kicks live connections. `apiKeys.create(userId, { role, label, expiresInMs? })` mints an agent's key server-side (raw `slp_…` returned once).
- **`env`:** since `authKit` owns `authenticate` on the host's behalf, `resolveEnv(ctx)` is where identity-keyed `client.env` business logic lives — it runs right after identity resolves and seeds the connection's initial `env`. `pushEnv(userId, env)` updates it later (a key rotation/re-scope), cluster-wide. See REFERENCE.md → Connection env.

## @super-line/plugin-chat

A reusable **chat backbone** as a paired plugin — channels (public/private), owner/member membership control, and messages (send/edit/delete) as typed collections. Subpaths: `.` (contract) · `/server` · `/client` · `/react` · `/ai` (AI SDK agent toolset). **Requires `@super-line/plugin-auth`** (identity + the `users` directory the FKs reference). Design: every mutation is a server-authoritative, hookable **request**; collections are client-read-only.

```ts
// . (contract half) — generic over the message body (default z.string())
chatContract<S, D>(opts?: { content?: S; data?: D }): ContractPlugin
//   adds SIX collections (channels/memberships/messages/messageParts/resources/resourcePresence),
//   20 shared requests (every mutation — collections are client-READ-ONLY), and 2 shared events
//   (chat.streamDelta / chat.streamCancelled — the ephemeral token-smooth streaming transport).
//   content = the message body schema (default z.string()); data = the CUSTOM DATA PART schema
//   (default z.never()) — declare it to type what `mapDataPart` emits on the producer side.
// plugins: [authContract(), chatContract()]  OR  chatContract({ content: myZodSchema })
// schemas/types: channelSchema/membershipSchema/messageSchema, ChatChannel/ChatMembership/ChatMessage, memId(channelId,userId)

// /server — factory is `chat`; bind to `chatKit`
chat<C>(opts: { contract: C; hooks?: ChatHooks; streaming?: { checkpointMs?; maxParts?; maxPartBytes?; maxEventsPerAppend?; project?(parts)→content } }): ChatServer
// hooks wrap DOMAIN cores → fire for client requests AND imperative chatKit calls, with an initiator { kind:'client',userId } | { kind:'server' }
//   ChatOpHook<In,Out> = { before?(input,initiator)→In|void (transform or throw-to-veto); after?(result,initiator) (throw propagates, write stays) }
//   hook keys: createChannel/updateChannel/deleteChannel/joinChannel/leaveChannel/addMember/removeMember/setMemberRole/sendMessage/editMessage/deleteMessage
//              + startMessage/finalizeMessage (STREAMING gates intent/audit only — appends are hook-free; forced aborts skip `before`, `after` always fires)
//              + createResource/detachResource/writeResource (CHANNEL RESOURCES — announceResource is hook-free, same as appends)
interface ChatServer {
  plugin: SuperLinePlugin            // read-RLS/write-deny policies + the 20 request handlers
  channels: { create({name,visibility?,owner?,metadata?}) / get / find({filter?,limit?,offset?}) / update / delete(cascades) }
  members:  { add(channelId,userId,{role?}) / remove / setRole / get(channelId,userId) (point-read; undefined = not a member, role comes free)
              / of(channelId) / channelsOf(userId) }
  messages: { send({channelId,authorId,content,metadata?}) / edit / delete / find({filter?,orderBy?,limit?,offset?})
              / stream({channelId,authorId})→ChatStreamWriter{push,finalize,abort} / abort(id,error?) (kill-switch)
              / partsOf(messageId) / sweepStale({olderThanMs}) (crashed-node repair — host-invoked, never automatic) }
  resources:{ create({channelId,kind,title?,id?,params?}) / detach(channelId,kind,docId) / of(channelId)
              / find({filter?,limit?,offset?}) (bulk read across channels, for host RLS + audits)
              / sweepPresence({olderThanMs})
              // THE access resolvers for resource docs — shared VERBATIM with the auto-contributed kind guards, so a
              // host's own policies can never drift from the plugin's. Scope-first, principal-last. A collection no
              // registered kind points at throws NOT_FOUND (a typo must not read as a denial); they answer for *now*.
              / channelsOfDoc(collection,docId)→string[]          (the channels granting access to a doc)
              / canAccessDoc(collection,docId,userId)→boolean     (member of any granting channel?)
              / docIdsOf(collection,userId)→string[]              (one-hop input for a host RLS filter) }
}

// /client — NO TanStack/React dependency; owns the membership-driven re-subscribe mechanic. Agents use this too.
chatClient<C,R>(client, opts?: { userId?: string|null; messageLimit?: number; partsLimit?: number }): ChatClient<C>
//   request methods: createChannel/updateChannel/deleteChannel/join/leave/addMember/removeMember/setMemberRole/send/editMessage/deleteMessage
//   live stores: channels() / members(channelId) / messages(channelId,{limit?,since?:{createdAt,id}})  → each { rows(), subscribe(cb), ready, close() }
//   STREAMING: messages() serves ONE ASSEMBLED feed — a streamed message gains `status` ('streaming'|'complete'|'aborted'|'error')
//   and live tree-ordered `parts` (text/reasoning/tool; subagent lanes nest via `parent`); plain messages untouched. Producer:
//   stream(channelId)→ChatStreamHandle{ push(...events) (sync, micro-batched), flush(), finalize(), abort() } — settle in a `finally`.
//   Events: part_start{key,partType,toolName?,parent?} · delta{key,text} · part_patch{key,args?,result?,isError?,state?} · part_end{key,text?}
//   (tool part key === toolCallId). Old turns whose parts left the partsLimit recency window render via `content` (parts absent).

// /react — registered MODULE-LEVEL binding (typed by @super-line/react's Register) + the factory
// escape hatch createChatHooks<C>(): ChatBinding<C>. Each hook owns its store's lifecycle.
//   <ChatProvider>…</ChatProvider>                      — AUTO-BUILDS chatClient from the shared context
//     (userId via whoami unless passed; closes on session swap/unmount; ChatClientOptions ride as
//     props; chat={instance} adopts and never closes). No hand-written build/rebuild bridge.
//   useChat(): ChatClient | null                        — request methods (send, join, …); MODULE-LEVEL
//     form is null until the session's chat client exists (factory's useChat still throws; factory
//     also has useMaybeChat)
//   useChannels(): Channel[]                            — live directory; re-subscribes on membership change
//   useMembers(channelId): ChatMember[]                 — live member list
//   useMessages(channelId, { limit? }): Message[]       — live chronological newest-N envelopes
//   useMessageParts(channelId, messageId): Part[]       — live durable parts of ONE message; mount only while it needs detailed rendering
//   useMe(): { userId: string|null; ready: boolean }    — signed-in user (null for guests / until resolved)
//   useChannelBusy(channelId): boolean                  — true while ANY message in the channel is still `streaming` (the turn-in-flight signal)
//   useChatHistory(channelId, { liveLimit?, pageSize? }): { messages, loadOlder(), hasOlder, loading, error }  — live window + keyset pagination; after the first loadOlder() everything newer than the loaded pages stays listed and live (grows past liveLimit), the older pages are snapshots
//   useChannelResources(channelId): ChatResource[]      — live registry rows
//   useResourcePresence({ kind, collection, docId }): ResourcePresence[]  — announces open/heartbeat/close, returns live rows
//   EVERY channel/message-scoped hook is NULL-TOLERANT: a null/undefined id is the idle state → [] and NO subscription
//   (so a "no channel selected" render needs no conditional-hook gymnastics). useChatHistory takes a required channelId.

// /ai — Vercel AI SDK toolset for an LLM bot; `ai` is an OPTIONAL peer dep. Takes the RAW SuperLineClient (needs `users` for author names).
chatAgentTools<C,R,S>(client, opts?: { content?: S; management?: boolean }): ToolSet   // spread into ToolLoopAgent({tools}) / generateText({tools})
//   CLIENT-SIDE by design: every tool rides the bot's own connection, so the server re-authorizes it (RLS reads, membership sends, owner management) — the model can't exceed the bot's permissions. STATELESS (one-shot subscribe→rows→close reads, typed-request writes; nothing to close). snake_case names; content host-parametrized (opts.content, default z.string()); failures return structured { error: code, message } so the model adapts instead of aborting.
//   core (default): list_channels(+member flag) · list_members · read_messages · send_message · join_channel · leave_channel
//   { management: true } adds: create_channel/update_channel/delete_channel · add_member/remove_member/set_member_role · edit_message/delete_message · list_users
pipeUIMessageStream<Data>(writer, stream, opts?: { mapDataPart?; onUnsupported? }): Promise<{ error?: string }>
//   AI SDK v6 bridge: streamText(...).toUIMessageStream() / agent.stream(...) → a streamed chat message. Maps
//   text/reasoning/tool chunks onto parts (tool-input-delta + step framing dropped); NEVER settles — finalize/abort
//   stay yours; a turn-level error chunk is RETURNED, not thrown.
//   mapDataPart(chunk) → { data, key? } | undefined  — turn a host-defined data / file / source / approval chunk into ONE
//     complete custom data part. It gets FIRST REFUSAL on every chunk; unmapped framing drops silently without reaching
//     onUnsupported. onUnsupported(chunk) observes what is neither transcript content nor known framing.

// /mastra — plain Mastra Agents → streamed messages (the harness hookup, chat-scoped); `@mastra/core` OPTIONAL peer dep.
mastraEngine({ agent, subagents?: [{agent, delegatesTo?}], delegatesTo?, maxDepth? (3), suppressTools?, mapDataPart? }): MastraEngine
//   Agents arrive FULLY CONFIGURED — per-agent knobs (maxSteps, thinking, memory) are the host Agent's `defaultOptions` (may be a function
//   of the forwarded requestContext, e.g. root-only per-channel memory { thread: channelId }; with memory on, pass ONLY the new turn as
//   input — Mastra saves stream input to the thread + recalls the past itself). The engine's stream calls carry ONLY abortSignal +
//   requestContext + the injected `delegate` tool (per call via toolsets, {agentType,task}→{content,isError}); the engine owns
//   edges/depth gates (violations = isError tool results), lane keys (root s:, worker w:{toolCallId}: nested via `parent` under
//   the delegate part — which is ALWAYS emitted: it is the nesting anchor; never suppress it), and the harness-ported chunk mapping.
//   run(sink, input: string|ChatTurnMessage[], { abortSignal?, requestContext? }): Promise<{ text, error? }>  — never settles; root error RETURNED,
//     subagent failure = the delegate's isError result (turn continues). Abort = ONE turn signal at every depth, also fired by a dead sink
//     (flush checked at each step-finish: kill-switch/cap/disconnect ⇒ ~1 LLM step of waste, not a whole tree).
//   respond(chat, channelId, input, opts?): Promise<MessageRowOf|undefined>  — open→run→settle: error-finalize on turn error, DELETES
//     never-pushed empty turns (returns undefined), abort+rethrow on throw.
pipeMastraStream<Data>(sink, fullStream, { lane?, suppressTools?, mapDataPart?, onUnsupported? }): Promise<{ text, error? }>   // single-lane escape hatch, sibling of pipeUIMessageStream
//   Reasoning tokens stream as `reasoning` parts automatically ONCE THE MODEL EMITS THEM — enable thinking on the user's Agent, not the engine:
//   `defaultOptions: { providerOptions: { anthropic: { thinking: { type: 'enabled', budgetTokens: N≥1024 } } } }` (Mastra deep-merges it under
//   the engine's per-lane options, so it applies at every delegation depth). AI-SDK path: same providerOptions on ToolLoopAgent/streamText
//   (toUIMessageStream sends reasoning by default). With tools, Anthropic thinks at the START of each turn (interleaved thinking = separate beta).

// bot runtime (framework-agnostic — pairs with mastraEngine OR any AI-SDK producer)
provisionChatBot(authKit, chatKit, { name, email?, role? ('user'), keyLabel?, metadata?, channels? }): Promise<{ user, apiKey }>   // /server
//   restart-idempotent: find by DISPLAY NAME (public users row has no email), reactivate if soft-deleted, REVOKE+re-mint same-label key, idempotent joins
onChatMessage(chat, handler: ({channelId, message, history}) => …, { channels? ('all'|string[]), historyLimit? (8) }): () => void   // /client
//   'all' = RLS-visible channels (public + member-private), auto-join public on appear; backlog/own messages skipped; other producers'
//   streaming envelopes DEFER until settled; history = model-ready ChatTurnMessage[] w/ honest `[status — no text]` placeholders;
//   turns SERIALIZED per channel (queued msg's history sees the finished answer), channels concurrent; failed join retries next directory tick.
//   chatClient also exposes `userId` (resolved own id, read after `ready`). onChatMessage SKIPS resource cards (they never trigger a turn).

// ── Channel resources — your CRDT documents, attached to channels ─────────────
// A resource = one CRDT document (a `collections: { n: { schema, crdt } }` collection YOU declare) + a
// registry row linking it to a channel. Access is membership-gated through the registry. Needs the
// server's `crdtCollections:` backend + the client's `crdtCollections: crdtCollectionsClient()`.

// . / server — register kinds on the chat() factory (ONE act = createResource + policies + cascade):
chat({ contract, resources: { kinds: { [kind]: ResourceKindDef } }, hooks?, streaming? }): ChatServer
interface ResourceKindDef { collection: string; lifecycle?: 'owned'|'linked' (owned); init: (ctx: ResourceInitCtx) => data|Promise<data> }
//   ResourceInitCtx = { channelId, kind, id, title, params, userId: string|null, ctx: unknown }  — throw SuperLineError('VALIDATION') on bad params
//   Registering a kind AUTO-contributes membership-gated read/write policies for its collection — do NOT also declare `policies` for that
//   collection (server boot-throws "policy … collides", G4). Kind names must not contain ':' (composite-pk segment). Boot-throws if the
//   collection is missing or not a `crdt` collection. owned: chat mints the id, one channel, deleted on detach/channel-delete. linked:
//   host-supplied id (createResource({id})), attachable to MANY channels, doc NEVER chat-deleted (it's your content).
interface ChatServer { …; resources: {          // added to the kit
  create({ channelId, kind, title?, id?, params? }): Promise<ChatResource>   // create-or-attach; server-initiated (createdBy:null, NO card)
  detach(channelId, kind, docId): Promise<ChatResource>                       // owned ⇒ also deletes the doc
  of(channelId): Promise<ChatResource[]>
  sweepPresence({ olderThanMs }): Promise<number>                             // reap stale presence rows (host-invoked, never automatic)
} }

// /client (chatClient) — resource methods + live stores:
resources(channelId): ChatLiveStore<ChatResource>                              // the channel's registry rows
resourcePresence(collection, docId): ChatLiveStore<ResourcePresence>           // who's-open rows for one doc
createResource(channelId, { kind, title?, id?, params? }): Promise<ChatResource>   // create-or-attach; client-initiated ⇒ drops a resource CARD
detachResource(channelId, kind, docId): Promise<ChatResource>
writeResource(channelId, kind, docId, ops: ResourceWriteOp[] (≤64)): Promise<{ snapshot }>
//   ResourceWriteOp = { path: string[] (object-KEYS only, ≥1), set } | { path: string[], delete: true }  — arrays are opaque leaves: set the
//   whole array at its key, never index into one (→ VALIDATION). Acked: applied server-side, JSON-projection validated (honest VALIDATION whose
//   zod message the model reads), returns the post-write snapshot. Best-effort (a concurrent delta between validate+apply is an accepted race);
//   .catch() fields never reject. Contrast srv.collection(n).open(id): trusted, unvalidated, off the membership model — use writeResource for an
//   agent that is a channel MEMBER, srv.collection for an in-process privileged actor.
announceResource(kind, docId, state: 'open'|'heartbeat'|'close'): Promise<void>    // coarse presence; the human edits the doc via client.collection(n).open(id)

// the human edits the doc through the NATIVE surface — chat wraps nothing here:
client.collection(n).open(id): DocHandle          // or react useDoc(n, id); id = the resource row's docId

// /react (module-level, or via createChatHooks<C>())
useChannelResources · useResourcePresence
useChannelResources(channelId): ChatResource[]                                  // live registry rows
useResourcePresence(row: { kind, collection, docId }): ResourcePresence[]       // announces open on mount, 20s heartbeat, close on unmount; recency-filtered rows

// /ai — chatAgentTools gains 5 resource tools (core set): list_resources · read_resource (16KB-capped snapshot) · create_resource ·
//   detach_resource · write_resource. Pass opts.resourceShapes: { [kind]: '{ shape note }' } → appended to read/write descriptions so the model
//   writes without a read-first round-trip.

// shapes: ChatResource = { id (`${channelId}:${kind}:${docId}`), channelId, kind, collection, docId, title, createdBy: string|null, createdAt }
//   ResourcePresence = { id (`${collection}:${docId}:${userId}`), docKey (`${collection}:${docId}`), collection, docId, userId, openedAt, heartbeatAt }
//   resource CARD = a content-less message with metadata.resource = { action: 'created'|'attached'|'detached', kind, docId, title }
//   presence liveness = heartbeatAt recency (PRESENCE_LIVE_MS 45s; useResourcePresence heartbeats every 20s)
```

Rules: **public** channels are self-service join/leave; **private** are add-by-owner and answer `NOT_FOUND` to a non-member's `joinChannel` (anti-probing). Creator is the first `owner`; owners manage membership + rename/delete. **Last-owner protection**: leave/remove/demote throws `CONFLICT` if it would leave members with zero owners. Messages **hard-delete**; edit stamps `editedAt`. **A streamed message always settles before it vanishes** — deleting one that is still `streaming` settles it first, so a viewer never sees a turn blink out mid-flight and a producer writing behind the settle gets `CONFLICT` instead of resurrecting the row. Membership is required for EVERY send (server included) — add an agent to a channel before it posts. **AI agents = regular users**: provision via `authKit.users.create` (no password) + `authKit.apiKeys.create`, add to a channel, connect with `params: { apiKey }` and the same `chatClient`. Known v1 caveat: per-channel serialization is in-process, so under relay clustering requests on other nodes can still interleave (no cross-node CAS).

## @super-line/plugin-peer

**Direct client-to-client rooms.** Members exchange typed messages over WebRTC data channels; the server authorizes who may create and who may ask to join, relays the WebRTC handshake, and is then out of the data path. Subpaths: `.` (contract) · `/server` · `/client`. No React half (use the vanilla client from components). Reach for it only when the server hop costs too much (phones as game controllers for a desktop screen); for everything else use requests/events/topics, which the server validates.

```ts
// . (contract half)
peerContract<const Ch extends Record<string, PeerChannelDef>>(opts: { channels: Ch }): ContractPlugin & { channels: Ch }
interface PeerChannelDef<S extends Schema = Schema> {
  schema: S          // any Standard Schema; channels are SYMMETRIC (both ends send and receive it)
  reliable?: boolean // default true (reliable + ordered); false = unordered, maxRetransmits 0
  maxBytes?: number  // inbound size cap, checked BEFORE decoding (default 65536)
}
// put the fragment in defineContract({ plugins: [fragment] }) AND pass the same object to peerClient
// adds to `shared` of every role: requests peerCreateRoom/peerCloseRoom/peerJoin/peerAdmit/peerRemove/peerSignal,
// events peer.joinRequest/peer.admitted/peer.joined/peer.left/peer.signal — internal; never call them yourself
// also exports: PeerInfo, PeerSelf, PeerMember, PeerChannels, PeerMessageIn/Out<Ch, N>, peerSecret(), peerHash()

// /server — factory is `peer`
peer<Ctx = unknown>(opts: {
  authorizeCreate: (a: { creator: ConnDescriptor; ctx: Ctx }) => Awaitable<boolean>             // REQUIRED, deny-by-default
  authorize: (a: { joiner: ConnDescriptor; roomKey: string; ctx: Ctx }) => Awaitable<boolean | { info?: PeerInfo }> // REQUIRED, deny-by-default
  maxRoomsPerConn?: number                                                                      // rooms one conn may OWN at once (default 8)
}): { plugin: SuperLinePlugin }
// PeerInfo = flat record, ≤16 keys (≤64 chars), values string(≤256) | number | boolean | null — else the join fails VALIDATION
// stateless: no plugin state; one server room per peer room, named `peer-owner:<hash>`

// /client
peerClient<C, R, Ch>(client: SuperLineClient<C, R>, fragment: { channels: Ch }, opts?: PeerClientOptions<Ch>): PeerClient<Ch>
interface PeerClientOptions<Ch> {
  iceServers?: RTCIceServer[] | (() => Awaitable<RTCIceServer[]>) // fn is called per peer connection (short-lived TURN creds)
  iceTransportPolicy?: RTCIceTransportPolicy                       // 'relay' forces TURN, hides IPs from peers
  serializer?: Serializer          // default core jsonSerializer; EVERY member must use the same
  rtc?: new (config?: RTCConfiguration) => RTCPeerConnection       // default globalThis.RTCPeerConnection; Node: node-datachannel/polyfill
  onError?: (error: unknown, info: { room?; channel?; member? }) => void // default: LogTape warn on ['super-line','plugin-peer','client'] (channel + member id, never the room key)
  joinTimeoutMs?: number           // 30000 — join waits this long for admission
  connectTimeoutMs?: number        // 15000 — a link not open by then → 'failed'
  pingIdleMs?: number              // 1000  — control ping after this long without sending on a link
  livenessTimeoutMs?: number       // 3000  — member dropped after this long of silence on an open link
  lossyBufferedAmount?: number     // 16384 — a reliable:false channel SKIPS a link whose bufferedAmount exceeds this
  rejoinAttempts?: number          // 8     — then the joined room closes 'lost' (≈30 s with defaults)
  rejoinBaseMs?: number            // 500   — first re-join retry delay, doubling…
  rejoinMaxMs?: number             // 5000  — …up to this
  document?: PeerDocument | null   // default globalThis.document (visibilitychange + pagehide); null turns both off
}
interface PeerClient<Ch> {
  createRoom(o: { accept: (j: { id: string; role: string; info?: PeerInfo }) => Awaitable<boolean>; maxMembers?: number }): Promise<PeerRoom<Ch>>
  //   accept: deny-by-default (falsy or throw = reject). maxMembers counts the creator, 2..33, default 33
  join(key: string): Promise<PeerRoom<Ch>>   // resolves on admission; same key again → same room
  close(): void                              // leave every room ('closed'), close links; does NOT close the SuperLineClient
}
interface PeerRoom<Ch> {
  readonly key: string                         // 43-char base64url; share via QR/link — anyone holding it may ASK to join
  readonly self: { id: string; role: string }  // creator's id CHANGES after its reconnect
  readonly members: Array<{ id: string; role?: string; info?: PeerInfo; link: 'connecting' | 'open' | 'failed' }> // everyone but you
  readonly state: 'active' | 'rejoining' | 'closed'
  onState(cb: (s) => void): () => void
  onMember(cb: (e: { type: 'joined' | 'left' | 'link'; member }) => void): () => void
  channel<N extends keyof Ch>(name: N): {
    send(msg: In): void                                  // every member whose link is open; never throws for a not-ready link
    to(memberId: string): { send(msg: In): void }        // NOT_FOUND no such member · DISCONNECTED link not open
    on(h: (msg: Out, from: PeerRoomMember) => void): () => void // msg = schema's PARSED OUTPUT, from = link's member
  }
  kick(memberId: string): Promise<void>        // creator only (else FORBIDDEN); forgets the member's ticket
  leave(): void                                // closes with 'left'; a creator's leave → joiners close 'ended'
  onClose(cb: (reason: PeerCloseReason) => void): () => void
}
type PeerCloseReason = 'left' | 'closed' | 'kicked' | 'ended' | 'refused' | 'lost'
```

**Close reasons.** `left` you called `room.leave()` · `closed` you called `peers.close()` · `kicked` the creator kicked you · `ended` the creator left, closed its peer client, or lost the room on a refused re-claim (joiners only) · `refused` a joiner's re-join was denied (by `authorize` or the creator), or `authorizeCreate` denied the creator's re-claim · `lost` re-join ran out of attempts.

**Error codes** (all `SuperLineError`):

| Code | Where |
|---|---|
| `FORBIDDEN` | `createRoom`: `authorizeCreate` denied or `maxRoomsPerConn` reached · `join`: `authorize` denied, `accept` false/threw, or room full · `kick` by a non-creator · `onError`: a peer whose hello doesn't match its link |
| `TIMEOUT` | `join`: nobody admitted within `joinTimeoutMs` (no such room — the server can't tell — creator offline, or >8 requests queued) |
| `BAD_REQUEST` | `peerClient` with no `RTCPeerConnection` and no `rtc` · `createRoom` without `crypto.subtle` (non-secure context) or bad `maxMembers` · `join` on a room you created · a send larger than the link's max message size (65536 until the browser reports the live SCTP limit) · `onError`: an inbound message over `maxBytes` |
| `NOT_FOUND` | `room.channel(name)` undeclared · `to(id)` unknown member |
| `DISCONNECTED` | `to(id).send` on a link that isn't open · `createRoom`/`join` after `peers.close()` (pending joins reject with it too) |
| `VALIDATION` | `join` with a malformed key · `onError`: an inbound message failing the channel schema · `authorize` returning bad `info` |
| `INTERNAL` | `onError`: every inbound message when the channel schema validates ASYNCHRONOUSLY (unsupported) |

**Links.** One `RTCPeerConnection` per member pair — a room is a FULL MESH (`n(n−1)/2` links; 33 members = 528). A link is `open` once both ends verified each other and every channel is open; never-opened → `failed` after `connectTimeoutMs` (stays listed; the creator removes it instead). `left` fires on goodbye (`leave()`, `pagehide`, `close()`), kick, an open link closing, or `livenessTimeoutMs` silence. `member.role` may be `undefined` until that member's first relayed signal. No relay through the server: a pair with no direct path and no TURN stays `failed`.

**Reconnect.** Links don't use the server, so they survive a server outage. The CREATOR re-claims its rooms on reconnect (same key, links kept, `self.id` changes; admissions wait for the re-claim). A re-claim `authorizeCreate` denies closes the room `refused` and ends it for members (`ended`); any other re-claim failure keeps the room open and retries on the next reconnect. A JOINER re-joins with its ticket when its client reconnects, when an open link to the creator closes, or when the page becomes visible while that link isn't open → `state: 'rejoining'`, backoff 500 ms ×2 to 5 s, 8 attempts → `lost`; `refused` on denial. A new connection id rebuilds every link (`left` then `joined` for each member); the room object is the same. A returning ticket is admitted WITHOUT `accept` and replaces the old member. A link to the creator that failed BEFORE ever opening does not auto re-join (the next `visible` does) — offer "Join again": `room.leave()` then `peers.join(key)` (same ticket → re-admitted without `accept`). A plugin-auth session replacement builds a new `SuperLineClient` → `close()` the old peerClient and build a new one.

**Secure contexts.** `createRoom` needs `crypto.subtle` → HTTPS or `localhost`; `join` (only `crypto.getRandomValues`) and `RTCPeerConnection` work on plain-HTTP LAN pages. Screen Wake Lock (yours, for phones) needs a secure context too.

**Trust model.** The server: authorizes creation/join (deny-by-default), stamps each sender's verified `{ connId, role }` on join requests and relayed signals, and proves ownership by the client-held room secret (joining the `peer-owner:` server room grants NOTHING). The server does NOT: see, validate, store or revoke peer messages (the RECEIVER validates against the channel schema — keep schemas tight and `maxBytes` small); enforce membership or kicks (honest clients do; an open link survives server-side revocation of either end); hide members (they learn each other's connection ids — the session id under plugin-auth — and IP addresses; `iceTransportPolicy: 'relay'` hides IPs). A ticket alone grants a seat.

**Operations.** Redact the plugin's secrets in the inspector: `inspector({ redact: ['ownerSecret', 'roomKey', 'ticket', 'sdp', 'candidate'] })`. Rate-limit `peerJoin` / `peerSignal` / `peerAdmit` with `use` middleware (it runs before validation). Every member must reach the same node or cluster (on Cloudflare: the same Durable Object name — put the route in the join link). The Control Center and DevTools panel see only the signaling requests/events, never channel messages. Tested: node-datachannel (automated) and desktop Chrome (by hand); NOT tested: real phones, TURN, Firefox, Safari. Smart-TV web runtimes are unsupported.

## @super-line/plugin-multiplayer

**Server-ticked game worlds.** A world is one JSON state that only the game's own functions change. The server runs them, ticks the world on a fixed clock and sends the state to every seated player (whole by default, or patches of what changed with `frames: 'patch'`); the client predicts its own player and draws everyone else a moment behind. Subpaths: `.` (contract + `defineWorld`) · `/server` · `/client`. No React half (use the vanilla client from components). Clients: TypeScript (`/client`) and Unity C# (`com.superline.client`, see its section below). Reach for it when the server must referee a shared simulation; latency-critical data that needs no referee belongs on `@super-line/plugin-peer`, and turn-based or low-rate state on requests + collections/topics.

```ts
// . (contract half)
defineWorld<S, C, M = never, P = undefined, E = never>(world: {
  state: S                    // any Standard Schema with a SYNCHRONOUS validator (async → TypeError at validation)
  command: C                  // what a player sends
  message?: M                 // optional server→player messages (ctx.send / ctx.broadcast)
  profile?: P                 // per-seat data returned by authorize, reaches the game as ctx.profile
  tickRate?: number           // ticks a second, (0, 60]; omit → the world only reacts to commands (no timer, may hibernate)
  sendRate?: number           // frames a second, (0, tickRate]; default min(10, tickRate)
  maxPlayers: number          // > 0; away seats count toward it
  initialState(): State       // must be plain JSON
  onJoin?(state, ctx: PlayerContext): void
  onLeave?(state, ctx: PlayerContext): void   // on mpLeave, or when a dropped seat's grace runs out
  onCommand(state, command, ctx: PlayerContext): void
  onTick?(state, ctx: TickContext): void
  fast?(command): boolean     // may this command travel on the fast path (when both halves have one)? default: none is fast.
                              //   A fast command is resent until a frame acks it, run once in seq order, and NEVER answered
  predict?(state, ctx: TickContext): void     // client-side stand-in for onTick when the tick does work the client can't repeat
  entity?(state, id: EntityId): E | undefined // what the client draws for an id (player ids and e.g. 'ball' share one space)
  lerp?(from: E, to: E, alpha: number): E     // how to blend two entities
}): WorldDefinition  // throws TypeError: maxPlayers ≤ 0 · tickRate outside (0, 60] · sendRate above tickRate · non-JSON initialState()
// WorldContext = { tick, now, players: PlayerId[], predicting: boolean, send(to, message), broadcast(message) }
// PlayerContext = WorldContext & { player: PlayerId, profile } · TickContext = WorldContext & { dt }   // dt = 1 / tickRate seconds
// functions MUTATE state in place. Messages queue and go out after the function returns (dropped if the command is rejected).
// while the browser predicts: predicting = true, players = [your seat], profile = undefined, send/broadcast are no-ops

reject(code: string, reason?: string): never  // inside onCommand: state is restored, sender gets { applied: false, code, reason }
// any OTHER throw in onCommand → { applied: false, code: 'INTERNAL' } (logged); a throw in onTick is logged and the loop goes on

multiplayerContract<W>(world: W): ContractPlugin & { world: W }
// put the fragment in defineContract({ plugins: [fragment] }) AND pass the same object to multiplayerClient
// adds to `shared` of every role: requests mpJoin/mpLeave/mpCommand/mpClock/mpFast (fast-path signaling), events mp.state/mp.message/mp.seat/mp.closed
//   — internal; use the client wrapper. Plus the server-only collection `mpWorlds` (deny-all to clients → FORBIDDEN)
// world ids are 1..128 chars; player ids (principals) 1..256
// also exports: CommandRejected, WORLDS_COLLECTION, types StateOf/CommandOf/MessageOf/ProfileOf/EntityOf<W>, CommandResult,
//   CommandAnswer (CommandResult without `handled`: what a command over the connection gets), the fast-path provider
//   interfaces FastPathServer/FastPathServerLink/FastPathClient/FastPathLink,
//   StateFrame (has n?: number), PatchFrame, StatePatch, ArrayPatch, WorldServerStats, ClockReading, SeatChange, WorldClosedReason, WorldRow, JoinResult, PlayerId, EntityId
// StatePatch mirrors the state's shape, holding only changed keys, each one of:
//   a nested patch object (go into the key) · [value] (set the key) · 0 (delete the key)
//   · [changes, length] (the key holds an array: new length; changes = by-index element changes in these same forms)
//   e.g. { "units": { "u7": { "x": [12.5] }, "u3": 0 }, "phase": ["over"], "path": [{ "2": [9] }, 3] }
//   an array whose elements shifted (insert/remove before the end) is sent whole as [value]
// PatchFrame = { world, tick, acks, n, patch: StatePatch, ms?, epoch? }. A raw client.on('mp.state') listener receives
//   StateFrame | PatchFrame; the world handle's 'frame' event is always a whole StateFrame (with n in patch mode)
// WorldClosedReason = 'deleted' | 'replaced' | 'lost' | 'removed'

// /server — factory is `multiplayer`
multiplayer<W, Ctx = unknown>(opts: {
  world: W
  onlyWorld: string | null  // REQUIRED. A string = the ONE world id this server hosts (any other → WRONG_WORLD before authorize); null = any id
  authorize: (a: { joiner: ConnDescriptor; player: PlayerId; world: string; exists: boolean; ctx: Ctx }) =>
    Awaitable<false | true | { profile }>  // REQUIRED, deny-by-default (false → FORBIDDEN). With a `profile` schema return { profile } (validated)
  seatGraceMs?: number      // a dropped seat is held this long for a reconnect, default 30000; 0 = leave at once
  saveEveryMs?: number      // a ticking world saves its row this often, ms, default 5000
  stats?: boolean           // measure each world (one extra encode per frame); default false = nothing measured
  frames?: 'whole' | 'patch' // default 'whole'. 'patch': each frame carries only what changed since the previous frame of
                            //   the world (one baseline per world, encoded once per room, frame counter `n`). Client: a patch at or
                            //   below its latest n is dropped (out-of-order join response vs broadcast, e.g. Redis adapter); one that
                            //   skips ahead (a frame lost, e.g. backpressure onExceed: 'drop') triggers ONE resync via mpJoin on the
                            //   same connection (no new seat, no onJoin); patches are ignored while a join/resync is in flight.
                            //   Joins, resyncs, a new clock epoch and a wake send a whole frame
  initialState?: (world: string) => Awaitable<State> // seeds a NEW world (no row, not in memory) from outside, e.g. a database.
                            //   Concurrent first joins share one call. Not plain JSON / fails the state schema → join fails STATE_INVALID;
                            //   a throw reaches the joiner (SuperLineError keeps its code, else INTERNAL). No world/row is
                            //   created either way, and the next join retries. Re-runs after delete(id).
                            //   Without it, defineWorld's initialState() is used (which stays required)
  fastPath?: FastPathServer // a second, lossy route to each seat for frames + fast commands, beside its connection. Ticking
                            //   worlds only (ignored without tickRate). The world must run where WebRTC exists (Node, a
                            //   Cloudflare Container) — NOT a Durable Object. Provider: cloudflareFastPath() below. With it,
                            //   frames carry `n` in whole mode too
  fastPathFallbackMs?: number // a seat that acks no newer frame that came over the fast path for this long goes back to
                            //   its connection, whole frame first; default 1000
}): {
  plugin: SuperLinePlugin   // createSuperLineServer({ collections, plugins: [mp.plugin] }) — no `collections` → throws at startup
  worlds: {
    get(id): Promise<WorldInfo<State> | undefined>  // the live world, else its saved row
    list(): Promise<WorldSummary[]>                  // WorldInfo without `state`
    delete(id): Promise<boolean>                     // the ONLY way a world ends: row deleted, seated conns get closed 'deleted'
    run(id, fn: (state, ctx: WorldContext<MessageOf<W>>) => void): Promise<boolean>
      // change a world from trusted code, no player as sender, with a command's guarantees: runs on a copy, a throw
      //   (incl. reject()) leaves the state untouched and rethrows. Clock running → the loop frames it next frame and saves
      //   at the next saveEveryMs; no clock running (no tickRate, or a ticking world with no seats) → framed + saved at
      //   once, and run awaits the save. Messages go out after the frame. Loads a non-live world from its row; resolves
      //   false when the world doesn't exist (never creates one)
    removeSeat(id, player: PlayerId, opts?: { reason?: string }): Promise<boolean>
      // ends a seat now (held or away): onLeave runs, others get seat 'left'; its connection gets closed 'removed'
      //   with detail = opts.reason, socket stays OPEN, handle does not re-join. Loads a non-live world from its row (so an
      //   away seat can be removed after a restart). false when the world or seat doesn't exist. The player may join
      //   again later through authorize
  }
}
// WorldInfo = { id, tick, state, seats: { player, profile }[], live: boolean, updatedAt, stats?: WorldServerStats }

// /client
multiplayerClient<C, R, W>(client: SuperLineClient<C, R>, fragment: { world: W },
  opts?: { clockEveryMs?: number; fastPath?: FastPathClient }): MultiplayerClient<W>
// clockEveryMs: a ticking world is pinged for a clock reading this often (default 5000) — it also keeps a Durable Object awake
// fastPath: the client half of a provider (cloudflareFastPathClient()). Opened after each join, reopened after a failure
//   (backoff 1 s doubling to 30 s; 10 s to come up) or a reconnect; a server without one → the handle stops asking
interface MultiplayerClient<W> {
  join(world: string): Promise<World<W>>  // same id again → same handle. Rejects FORBIDDEN · WORLD_FULL · WRONG_WORLD · STATE_INVALID
  close(): void                           // closes every handle 'disconnected'; does NOT close the SuperLineClient
}
interface World<W> {
  readonly id: string
  readonly seat: PlayerId                 // your player id (the connection's principal)
  readonly tickRate: number; readonly sendRate: number; readonly maxPlayers: number
  readonly tick: number                   // tick of the latest server state
  readonly state: State                   // the latest server state
  readonly predicted: State               // state + your unconfirmed commands re-applied (+ the tick run forward); cheap to read every frame
  at(id: EntityId): E | undefined         // what to draw NOW: your seat from the prediction (glided over one tick), others interpolated
                                          //   a little in the past. undefined without `entity`, or when the state lacks the id
  readonly closed: WorldCloseReason | undefined
  serverTick(now?: number): number | undefined // estimated fractional server tick; undefined until a clock reading
  stats(): WorldStats                     // plain numbers, cheap enough every render frame
  send(command): Promise<CommandResult>   // { applied: true, tick } | { applied: false, code, reason? } | { handled: true, tick }
                                          //   each shape leaves the other key undefined: narrow on result.handled / result.applied
  on(type: 'frame' | 'message' | 'seat' | 'rejected' | 'closed', listener): () => void
  leave(): Promise<void>                  // closes 'left' and vacates the seat (game hears onLeave)
}
// events: frame StateFrame · message MessageOf<W> · seat { player, change: 'joined'|'left'|'dropped'|'resumed' }
//   · rejected { seq, code, reason? } · closed { reason: WorldCloseReason, detail?: string }
// frame and world.state are ALWAYS whole, also under patch frames (the client applies patches; untouched subtrees keep identity)
type WorldCloseReason = 'deleted' | 'replaced' | 'lost' | 'removed' | 'left' | 'disconnected'
// also exports types: WorldStats, WorldServerStats, WorldEvents, MultiplayerClientOptions
```

**Commands.** In a ticking world at most one command leaves per tick: a newer `send` before the next tick resolves the waiting one `{ applied: false, code: 'SUPERSEDED' }`, so sending every render frame is fine. In a world with no tick each `send` goes out at once. `send` rejects `DISCONNECTED` while the connection is down (never queued across a reconnect) and `NOT_SEATED` on a closed handle. Each command runs on a copy of the state, so `reject()` leaves nothing behind. A command counts as confirmed when a frame shows the server handled it, not when its response arrives — the two can arrive in either order.

**Close reasons.** `left` you called `world.leave()` · `disconnected` `mp.close()`, or the automatic re-join after a reconnect failed · `deleted` the host called `worlds.delete(id)` · `replaced` the same principal joined from another connection, which took the seat (this socket stays open; the handle is closed for good — don't re-join automatically) · `removed` the host called `worlds.removeSeat` (`detail` carries its reason; socket stays open; don't re-join automatically) · `lost` after a Durable Object wake, nothing saved to go back to.

**Seats.** A seat belongs to the connection's principal (`identify(conn)`, else the connection id) — with plugin-auth that is the user id, so a seat follows the account across reloads. A drop puts the seat away for `seatGraceMs` (others get `seat` `dropped`; the character stays; it still counts toward `maxPlayers` and keeps the world ticking); a reconnect within the grace resumes it with no `authorize` or `onJoin` (the wrapper re-joins on its own). Without `identify` every connection is its own principal, so a reconnect is a new player.

**Error codes** (all `SuperLineError`, on `join` unless noted):

| Code | Where |
|---|---|
| `FORBIDDEN` | `authorize` returned `false` (or is missing) · a client touching the `mpWorlds` collection |
| `WRONG_WORLD` | an id other than `onlyWorld` (checked before `authorize`) |
| `WORLD_FULL` | every seat (away seats included) is held; a seated player re-joining is still admitted |
| `STATE_INVALID` | the saved row's state no longer fits the state schema — fix or `worlds.delete` it |
| `VALIDATION` | `send` with a command that fails the world's `command` schema |
| `NOT_SEATED` | `send` on a closed handle · the server's answer to a connection that no longer holds the seat |
| `DISCONNECTED` | `send` while the connection is down · the connection closed during `authorize` · `join` after `mp.close()` |
| `INTERNAL` | `authorize` returned a `profile` failing the profile schema |
| `STATE_INVALID` (seed) | the kit's `initialState` hook returned a state that isn't plain JSON or fails the state schema; no world is created |
| thrown code / `INTERNAL` | the kit's `initialState` hook threw: a `SuperLineError` keeps its code, anything else is `INTERNAL`; no world is created |

`CommandResult` codes (not thrown): your `reject(code)` codes · `INTERNAL` (onCommand threw something else) · `SUPERSEDED` (client-side, replaced before it left) · `UNCONFIRMED` (fast path only: the client left the fast path, or the handle closed, before a frame confirmed the command; it may or may not have run, and is not resent over the connection).

**Stats.** `world.stats(): WorldStats` = `{ rttMs, clockErrorMs, renderDelayTicks, renderDelayMs, latenessMs, jitterMs, predictionLeadTicks, framesPerSecond, frameBytes, msSinceFrame, pendingCommands, commandsSent, commandsApplied, commandsHandled, commandsRejected, commandsSuperseded, correction, server, fastPath, fastFramesLost, fastFallbacks, fastPacketsTrimmed, fastCommandsTooLarge }` (`rttMs`/`clockErrorMs`/`latenessMs`/`correction` may be `undefined`; `frameBytes` on client and server is the frame as sent on the wire, so the patch under `frames: 'patch'`; `correction` = how far the latest frame moved your predicted entity, over the numeric fields `entity` returns). `server` is `WorldServerStats | undefined` from the latest clock reply, present only when the server runs `stats: true`: `{ tickMsLast, tickMsMean, tickMsMax, ticksPerSecond, ticksDropped, frameBytes, framesSent, seated, away, saveMs, fastSeats?, fastFallbacks?, fastFrameBytes?, fastFramesSent?, fastFramesTooLarge? }` (the `fast*` fields only when the kit has a fast path; `frameBytes`/`framesSent` then count connection frames only; `frameBytes`/`fastFrameBytes` read 0 when the latest send carried no frame on that route; server stats ride only in the `mpClock` reply, never in a frame) (mean/max/rate over the last completed one-second window; `ticksDropped` = catch-up ticks skipped after the loop fell more than 5 behind). The kit returns the same as `stats` from `worlds.get`/`worlds.list`. Pass `clockEveryMs: 1000` to refresh `server` about once a second. On deployed Cloudflare Workers `performance.now()` advances only on I/O, so tick (and save) durations read `0`; `wrangler dev` measures them.

**Saving.** A new world's state comes from the kit's `initialState(worldId)` hook when given, else `defineWorld`'s `initialState()`. Each world is one row in `mpWorlds` (state, tick, seats with profiles), written on join, leave/grace expiry, every `saveEveryMs` while ticking, and after every applied command in a world with no tick. A crash can lose up to one save interval of a ticking world. On the first join after a restart the world loads from its row with every seat away. A row is capped at 2 MB on Durable Object SQLite; a failed save is logged and the world keeps running from memory.

**On Cloudflare.** One Durable Object per world, reached by name, with `onlyWorld: ctx.id.name`; route only the socket path to the object (every request wakes it). A world with no tick hibernates between commands; on a wake the plugin reloads each world from its row and gives surviving connections their seats back without `onJoin`, with one fresh frame (no saved seat → `closed` `lost`).

**Patch frames.** `frames: 'patch'` cuts bytes when most of the state does not change between frames (a big layout beside moving players). When nearly everything moves every frame it gains little and costs a diff per frame, so whole is the default. An array is patched per element only while its elements keep their places (an insert or removal before the end sends it whole): keep things that come and go in records keyed by id, and keep still parts apart from moving ones (`{ layout, players }`).

**Limits.** Every player gets the same frames at the send rate, whole or patched. No per-player views, so tens of players rather than hundreds with whole frames, and no per-player secrets in the state (player ids are visible to all; send private data as a `message` to one player). A world lives on one node (no cluster routing; one kit — one world definition — per server). No physics engine, matchmaking, lockstep, spectators or lag compensation. The client imports no rendering engine.

**Fast path.** An optional second, lossy route between a ticking world and each seated player, beside the connection, carrying only state frames and commands `fast(cmd)` marks. Joining, seats, messages, the clock and resyncs stay on the connection; a player whose fast path fails keeps playing over it. One route at a time per seat: frames keep coming over the connection until frames are seen arriving on the fast path, then stop; with no newer fast frame acked for `fastPathFallbackMs` they return to the connection, whole frame first (`fastFallbacks`). Fast frames are patches against the frame THAT seat acknowledged (whole when it holds none of the server's last 64), whatever `frames` says, and their `acks` hold only the receiving seat's own entry (connection frames hold every seat's), so the handle's `frame` event shows other seats' acks only on frames from the connection. Fast commands: resent in every packet until a frame's acks cover them, deduped by seq, validated against `command` and `fast` on the server, run once in order (also when a later command goes over the connection meanwhile); the result is `{ handled: true, tick }` (estimated tick), never applied-vs-rejected, no `rejected` event. A command marked fast goes over the connection, with an ordinary answer, while the path is down, when 64 are unconfirmed, or when a packet with only it would not fit the link. Size: the plugin never hands a provider a message above the link's `maxBytes`; a frame too large goes to that seat's connection whole for that one frame (`fastFramesTooLarge`), a packet too large drops its newest commands for later packets (`fastPacketsTrimmed`). The fast path belongs to one connection: a drop closes it, the reconnect rejoins from a whole frame and opens a new one. Not measured: behaviour under real loss, any gain over WebSocket, a deployed Container.

## @super-line/multiplayer-cloudflare

**The fast-path provider over the Cloudflare Realtime SFU.** Subpaths: `.` (server half, runs with the world; needs the optional peer `node-datachannel`) · `/client` (browser half, the browser's `RTCPeerConnection`). Frames and input ride unordered, never-retransmitted WebRTC data channels (`ordered: false, maxRetransmits: 0`) relayed by the SFU. **A world in a Durable Object can't use it** (only a WebRTC peer can use an SFU data channel): run the world in a Node server or a Cloudflare Container.

```ts
// .  (server)
cloudflareFastPath(opts: {
  appId: string            // Realtime SFU app id
  token: string            // its API token — stays in this process; the browser half never sees it
  timeoutMs?: number       // each SFU API call fails after this long, default 10000
  fetch?: typeof fetch     // default globalThis.fetch
  rtc?: typeof RTCPeerConnection // default node-datachannel's polyfill
  iceServers?: RTCIceServer[]    // default Cloudflare's STUN server
}): FastPathServer & {
  readonly seats: number          // seats holding a fast path now, set up or setting up
  readonly framesDropped: number  // frames skipped because the seat's channel still held more unsent data than the new frame's size
  close(): Promise<void>          // ends every link, then the server's own peer; call on shutdown
}
// also exports: MAX_SEATS (500), SfuError, types ClientSignal/ServerSignal, CloudflareFastPathOptions, CloudflareFastPath

// /client  (browser)
cloudflareFastPathClient(opts?: { rtc?: typeof RTCPeerConnection; iceServers?: RTCIceServer[] }): FastPathClient
// in Node (bots, tests): rtc: RTCPeerConnection from 'node-datachannel/polyfill' (cast to typeof globalThis.RTCPeerConnection)
```

- **Wiring:** `multiplayer({ ..., fastPath: cloudflareFastPath({ appId, token }) })` + `multiplayerClient(client, fragment, { fastPath: cloudflareFastPathClient() })`. Retry and fallback are the plugin's job, not the provider's.
- **Credentials:** the server creates each player's SFU session on the player's behalf; client signaling carries no session id, channel name or seat, so a client reaches only its own session.
- **Capacity:** one live SFU session and one peer connection at a time per server process (retired and replaced, the old one draining, when its channel-id budget could be spent — calls with an unknown outcome count against it — or the peer refuses an id as too high); one seat = one channel id each way, ~511 ids fit a peer connection, so at most 500 fast seats per process (`MAX_SEATS`; the next open fails, that player stays on the connection).
- **Size:** each link's `maxBytes` = the smallest maximum either end advertised, ≤ 64 KiB (the SFU closes a channel on anything larger). About 1,100 bytes fit one network packet; a larger frame is lost if any of its packets is.
- **Pacing/backpressure:** a burst of more than 20 frames goes out in up to five slices ≤ 10 ms apart; a seat whose channel still holds more unsent data than the new frame's size skips it (`framesDropped`).
- **One public IP connects one or two WebRTC sessions at a time** reliably; bot runners join two at a time.
- **Cost:** SFU egress (Cloudflare → clients) is $0.05/GB after 1,000 GB free per month shared with TURN (Cloudflare's Realtime pricing page); a Container's own egress is billed separately.

## com.superline.client (Unity, C#)

**A Unity client for the same TypeScript server** — no server change. UPM git URL `https://github.com/mertdogar/super-line.git?path=unity/com.superline.client#unity-v0.4.3`; Unity 6000.3+; desktop and mobile players (`System.Net.WebSockets` + `com.unity.webrtc`) and Web players (the browser's `WebSocket` + `RTCPeerConnection` through a bundled `.jslib`; `com.unity.webrtc` is not built there). Assemblies: `SuperLine.Core` (no `UnityEngine`, netstandard2.1: client, auth, multiplayer) · `SuperLine.Unity` (`PlayerPrefsTokenStorage`, `CloudflareFastPath`, `MainThread`). Scope: requests/events/topics, read-only row collections, plugin-auth, plugin-chat channels and messages, plugin-multiplayer, the Cloudflare fast path. Not: row writes, CRDT docs, chat streaming/resources, peer.

```csharp
// namespace SuperLine
new SuperLineClient(new SuperLineClientOptions {
  Transport = new WebSocketTransport("ws://host/ws"), Role = "user", Params = dict,   // handshake params (e.g. token)
  // transport.Headers["Authorization"] = "Bearer …": upgrade headers, read at every connect; Editor/desktop/mobile only, never Web
  TimeoutMs = 30_000, Reconnect = true, ReconnectBaseMs = 500, ReconnectMaxMs = 30_000, KeepaliveMs = 0,
  Json = null,      // default: Newtonsoft, camel-case names, nulls omitted
  Context = null,   // default: SynchronizationContext.Current at construction — callbacks run there
})
  .Request(method, input?, call?) → Task<JToken> · .Request<TOut>(method, input?, call?)   // CallOptions { TimeoutMs, Cancellation }
  .On(evt, Action<JToken>) / .On<T>(evt, Action<T>) → IDisposable
  .Subscribe(topic, Action<JToken>) → Subscription { Task Ready; Unsubscribe() }
  .Implement(name, Func<JToken, Task<object>>)   // answer a server→client request
  .Collection(name, key = "id")                  // a row collection; `key` = its primary-key field (no contract in C#)
    .Subscribe(new CollectionQuery { Filter, OrderBy = new[] { new OrderBy(field, descending) }, Limit, Offset })
      → LiveRows { IReadOnlyList<JObject> Rows; event Changed(RowChange { Type Insert|Update|Delete, Id, Row }); event Updated; Task Ready; Close() }
    .Query(query) → Task<IReadOnlyList<JObject>>   // read once
  // Q.Eq/Neq/Lt/Lte/Gt/Gte(field, value) · Q.In(field, values…) · Q.Like/ILike(field, pattern) · Q.Has(field, value) · Q.And/Or(…) · Q.Not(e)
  // Ready faults with the server's refusal (FORBIDDEN); resubscribes and re-diffs after a reconnect; read-only
  .IsConnected · .Env · .EnvReady · events Connected / Reconnected / Disconnected(code, reason) / Error(ex, ClientErrorKind) / EnvChanged
  .Close() / Dispose()
SuperLineError { Code, Detail }   // ErrorCodes.Unauthorized, Forbidden, NotFound, Timeout, Validation, Disconnected, Internal, Conflict, BadRequest

// namespace SuperLine.Chat: plugin-chat channels and messages
new ChatClient(client, new ChatClientOptions { UserId = null /* null → asks `whoami` */, MessageLimit = 200 })
  .Ready · .UserId · .Channels() / .Messages(channelId, limit?) → ChatLiveStore { IReadOnlyList<JObject> Rows; event Changed; Task Ready; Close() }   // messages oldest first
  .History(channelId, before?, limit = 50) → Task<HistoryPage { Messages; HistoryCursor? NextCursor }>
  .Send(channelId, content, metadata?) → Task<JObject>   · .Close()
  // stores re-open when the user's memberships change; other chat requests go through client.Request("joinChannel", …)

new AuthClient(new AuthClientOptions {
  AuthedRole = "user",
  Connect = (role, ps) => new SuperLineClient(...),   // the app owns transport + URL
  Storage = new PlayerPrefsTokenStorage(key = "superline.token"),   // default MemoryTokenStorage
  TokenParam = "token",                // "jwt" for server-minted assertions
  ResolveToken = null,                 // Func<Task<string>>: replaces the storage restore, consulted on boot + Reauthenticate
})
  .Ready · .Client (changes on every identity change) · .State { Status: Guest|Authed, Pending, Error, UserId, DisplayName, Roles }
  .SignUp(email, password, displayName) · .SignIn(email, password) · .SignOut() · .Reauthenticate() · event Changed(AuthState)

// namespace SuperLine.Multiplayer
abstract class WorldDefinition<TState, TCommand, TEntity> {   // also <TState, TCommand>, and JsonWorld (raw JToken, no rules)
  virtual void OnCommand(TState s, TCommand c, PlayerContext ctx)  // = onCommand   (omit → no prediction)
  virtual void Step(TState s, TickContext ctx)                     // = predict ?? onTick   (ctx.Tick, ctx.Dt)
  virtual bool IsFast(TCommand c)                                  // = fast
  virtual bool TryEntity(TState s, string id, out TEntity e)       // = entity
  virtual TEntity Lerp(TEntity a, TEntity b, float t)              // = lerp
  virtual TState Clone(TState s, JsonSerializer json)              // default JSON round trip; override for a large state
}
// Large states: a patch frame allocates only for what changed, but TState is still built from the whole state per frame.
// For a big member your rules never change: [JsonConverter] whose ReadJson returns
//   reader is StateReader r ? r.TakeToken() : JToken.Load(reader)   // the SAME read-only JToken until that part changes
// Test it as the client reads frames: StateNode.From(jtoken) · .Apply(patch) → StateNode · .To<TState>(json = default) · .Token()
new MultiplayerClient<TState, TCommand, TEntity>(client, def, new MultiplayerClientOptions { ClockEveryMs = 5000, FastPath = null })
  .Join(worldId) → Task<World<…>> · .Close()/Dispose()   // stops following; seats are NOT left (server grace)
World<…>: Id · SeatId · TickRate · SendRate · MaxPlayers · Tick · State · Predicted · ClosedReason · ServerTick(now) · ServerTickNow
  .Send(cmd) → Task<CommandResult { Applied, Handled, Tick, Code, Reason }>
  .TryAt(id, out entity)   // own seat predicted, others interpolated — call per render frame
  .TryAt(id, now, out entity) / .PredictedAt(now)   // the same as of one LocalClock.Now, taken once per frame
  .Stats() → WorldStats    // cheap; RttMs, Correction, FastPath, FastFallbacks, …, Server (mpClock reply)
  .Leave()
  events Frame(WorldFrame<TState>) · Message(JToken) · Seat(player, change) · Rejected(seq, code, reason) · Closed(reason, detail)

// namespace SuperLine.Unity
new CloudflareFastPath(RTCIceServer[] iceServers = null)   // IFastPathClient; no SFU credentials
new CloudflareFastPath(string iceServersJson = null)        // the same on Unity Web: the browser's RTCIceServer[] as JSON
```

- **Threads:** construct on the Unity main thread so every event and world callback runs there; WebRTC calls are marshalled to the main thread by `MainThread`.
- **Unity Web:** no threads, so the package installs a scheduler at startup (`SuperLine.Scheduler.Default`; per client `SuperLineClientOptions.Scheduler`): timers are checked once per frame and continuations run on the main thread, so timeouts, reconnects and world clocks pause while a hidden tab runs no frames. Game code must not use `ConfigureAwait(false)`, `Task.Run`, `Task.Delay` or `ContinueWith` without a scheduler there (they hang the player). The fast path needs a page on HTTPS or `localhost` (and `wss://` from HTTPS). `PlayerPrefsTokenStorage` saves on every change into IndexedDB, so a reload signs back in (per origin).
- **Prediction rules:** `OnCommand`/`Step` must match the server world's logic or show as corrections; they run on copies and must not keep references to the state.
- **Results:** as in TypeScript — `Handled` = a fast command a frame confirmed (applied or rejected unknown), `SUPERSEDED` = a newer `Send` in the same tick, `UNCONFIRMED` = given up when the client left the fast path. Don't re-join from `Closed` on `replaced`/`removed`.
- Unity 6000.6 lists `com.unity.webrtc` as deprecated in the Package Manager; it still builds and runs.

## Contract plugins (compile-time contract merge)

`defineContract({ plugins: [...] })` merges each plugin's fragment INTO the contract by plain intersection, so `RowOf` / `client.collection` / per-role `Requests` all infer from the single materialized contract with zero type-threading. Existing no-plugin callers are untouched (the overload is identity).

```ts
defineContract<const C extends Contract & { plugins: readonly ContractPlugin[] }>(c: C): ResolveContract<C>
defineContract<const C extends Contract>(c: C): C            // no-plugins overload = identity

// author a plugin — ALWAYS via the helper (a plain const widens `subscribe: true` → boolean, degrading a topic to a push event):
defineContractPlugin<const F>(name: string, fragment: F): ContractPlugin<F>
interface ContractFragment { shared?: Directional; roles?: Record<string, RoleBlock>; collections?: Record<string, CollectionDef> }
```

- **Merge is collision-throwing:** a duplicate collection name, or a duplicate direction key in a role/shared block, throws at construction (`rename or prefix`). The same key in **opposite** directions is not a collision.
- **Handler subtraction (`SubtractHandlers`):** a block a plugin **fully** owns collapses to `{}` and becomes **optional** in `implement` — the host needn't pass `shared: {}` / `guest: {}`. A **partially**-owned block still requires its remaining keys; double-implementing a plugin's key is a compile error + a runtime throw naming the key.
- **Contract half vs runtime half are separate objects.** `defineContract({ plugins })` merges the *types/surface* only; the plugin's runtime `SuperLinePlugin` (handlers, policies, taps) must still be listed in `createSuperLineServer({ plugins })`. A paired plugin ships both (e.g. `authContract()` + `authKit.plugin`).
- A runtime plugin may contribute `policies` (merged into the host's, deny-by-default); a policy for a collection **no fragment declared** throws at construction.

## Composition (`defineSurface` / `mergeSurfaces`)

Embed a library's surface into a host role under **one** connection / session / identity — namespacing is a key-prefix convention plus two collision-proof helpers.

```ts
defineSurface<const D extends Directional>(surface: D): D    // identity; preserves literal keys + subscribe:true
mergeSurfaces<A, B>(a: A, b: B): MergedSurface<A, B>         // merges per direction; a duplicate key is a COMPILE error naming the key + a runtime throw
// MergedSurface = { clientToServer: CtsOf<A> & CtsOf<B>; serverToClient: StcOf<A> & StcOf<B> }
```

- `mergeSurfaces` merges `clientToServer` / `serverToClient` only, and **rejects any other key** — a role's `data` schema is banned from the merge, so add it **beside** the merge: `user: { ...mergeSurfaces(lib, app), data: schema }`. The same key in opposite directions is allowed.
- Wrap surfaces in `defineSurface(...)` for the same literal-preservation reason as `defineContractPlugin`.

## Client devtools (plugin)

`devtoolsPlugin(opts?: { maxEvents?: number; redact?: string[] }): SuperLineClientPlugin` from `@super-line/plugin-devtools` buffers what the CLIENT sees, for the super-line Chrome DevTools panel. Add it where the client is built — `plugins: [devtoolsPlugin()]` — and nothing is observed, buffered or exposed until you do. It needs no server configuration at all and works against a server with no inspector.

It is deliberately not a second Control Center. The inspector reports the server's truth; this reports what one tab's client did and knows, which is a different set of facts and not a subset:

- a request created but never sent, because the socket was not writable
- how long the current reconnect will wait, and which attempt it is on
- which live subscription a delivered row landed in — and which one re-filtered it away, which the wire cannot distinguish from a delete
- an inbound payload that failed contract validation on arrival
- an event delivered to **zero listeners**, which has no server-side symptom whatsoever
- which of several concurrently-live clients a page is running (a session replacement runs the incumbent and its candidate at the same time)

`maxEvents` (default `5000`) is the ring capacity; past it the oldest records are evicted and the count is reported to the panel, which renders it as a visible gap rather than silently truncating. `redact` masks named fields at every depth before a payload enters the buffer — the buffer lives in the page's own memory, so this is about what ends up in a screenshot, not access control.

Payloads are snapshotted as they arrive, so the buffer never pins an app object alive and never shows one that has since been mutated.

**Tapping it yourself.** The plugin is one consumer of a general seam. Any client plugin can set `onClientSideEvent(event)` to observe the same stream — wire frames verbatim plus the client-local decisions above. It fires synchronously with live payload references, so an observer must not mutate them and must snapshot anything it keeps; a throwing tap is isolated and routed to `onError` as `kind: 'tap'`. A plugin's `setup(ctx)` additionally gets `clientId` / `role` and the accessors `getPending` / `getTopics` / `getCollectionSubs` / `getOpenDocs` / `getDocSnapshot` — the last being the only way to read a CRDT document's contents, since the wire carries opaque deltas.

Note the name: the server plugin's tap is `onEvent` and carries the server's vocabulary; the client's is `onClientSideEvent` and carries its own. The two halves of a pair look symmetric and are not.

## Control Center inspector (plugin)

`inspector(opts?: { redact?: string[]; revealEnvKeys?: string[]; auth?: InspectorAuth }): SuperLinePlugin` from `@super-line/plugin-inspector` is the **only** way to enable the Control Center — pass it in `plugins: [inspector()]`. The server no longer takes an `inspector` option and the WS transport no longer takes an `inspector` field. It taps every event (safe-snapshot + field-redact), publishes cluster-wide on its plugin channel, and serves the `InspectorContract` (`getContract` / `getTopology` / `listConnections` / `getNode` / `getConn` / `listCollections` / `queryCollection` + an `events` topic) over a reserved connection class. It publishes only while a Control Center is connected somewhere in the cluster. `redact` is a DENY-list masking named fields (`[Redacted]`, on the server) in `ctx`/`data`, payloads and collection rows; the Control Center's own masking is browser-side and does not replace it: in collection rows, the Live feed, queue jobs and connection details it hides fields with secret-looking names, and super-line API keys and JWTs under any name; `revealEnvKeys` is the OPPOSITE — an ALLOW-list, because `env` is masked (`•••`) by default. Dev / trusted-network only.

**Failed requests.** Every inbound request fires `msg.request`, and a failed one is followed by `msg.response` with `ok: false`, `error: { code, message }` and the same `connId` + `reqId`. `input` is the parsed value when the handler ran, and the client's raw, unvalidated input when the request failed before it (validation, middleware, unknown method; an unknown `name` is cut to 128 characters). A server plugin's `onEvent` tap receives the same events unredacted, so treat that input and name as untrusted.

**Row and document changes.** `collection.change` / `crdt.change` fire on `onEvent` only on the node that made the write when the backend is `relay` (memory, sqlite, libsql, cloudflare); other nodes apply and deliver the change without an event. A `self` backend (pglite, `remoteRows`) fires them on every node its feed reaches. To see every node's changes, publish them on a plugin channel, as the inspector does.

**Locking it.** Inspector connections bypass the host's `authenticate` (the reserved role isn't a contract role), so the plugin authorizes them itself. Unconfigured it admits **anyone who can reach the port** — and `queryCollection` bypasses row policies — so it warns at boot on `['super-line','plugin-inspector','auth']`.

```ts
type InspectorAuth = { username?: string; password: string } | ((handshake: Handshake) => unknown | Promise<unknown>)
```

- Env fallback, consulted when `auth` is omitted: `SUPER_LINE_INSPECTOR_PASSWORD` (+ `SUPER_LINE_INSPECTOR_USER`, default `admin`). An explicit `auth` wins.
- The literal form is compared timing-safely against the `user` / `password` handshake params the Control Center sends.
- The function form gets the raw `Handshake` and **rejects by throwing**; its message reaches the browser as the close reason. Use it to gate on your own identity system (e.g. verify a plugin-auth assertion) — the return value becomes `conn.ctx`.
- A refusal is a **4401 close on an established socket**, not a refused upgrade: a browser can read a close code but sees a rejected upgrade as an indistinguishable 1006. The Control Center renders it as `unauthorized` and stops auto-retrying.
- Configure it on **every node** — the Control Center attaches to one at a time.
- The credential rides the query string, so a fronting proxy logs it. Use `wss://`.
