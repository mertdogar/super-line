import {
  jsonSerializer,
  validateSync,
  SuperLineError,
  matchesFilter,
  applyQuery,
  isCrdtCollection,
  type Schema,
  type Serializer,
  type Contract,
  type ServerFrame,
  type RoleOf,
  type Requests,
  type Events,
  type Topics,
  type RequestDef,
  type ServerEntry,
  type ServerRequests,
  type ClientInput,
  type ServerInput,
  type Output,
  type EventData,
  type SReqFrame,
  type ClientTransport,
  type RawConn,
  type ResourceReplica,
  type StoreChange,
  type ClientTapEvent,
  type RouteDecision,
  type Frame,
  type CollectionQuery,
  type CChangeFrame,
  type CrdtCollectionClient,
  type RowOp,
  type CollectionName,
  type CrdtCollectionName,
  type RowOf,
  type DocOf,
  type EnvOf,
} from '@super-line/core'
import { getLogger } from '@logtape/logtape'
import { backoffDelay } from './backoff.js'

const logConn = getLogger(['super-line', 'client', 'conn'])
const logReconnect = getLogger(['super-line', 'client', 'reconnect'])
const logSub = getLogger(['super-line', 'client', 'sub'])
const logEnv = getLogger(['super-line', 'client', 'env'])

export { backoffDelay } from './backoff.js'
export type { BackoffOptions } from './backoff.js'

/** Per-call options for a request. */
export interface CallOptions {
  /** Override the default request timeout (ms). `0` disables the timeout. */
  timeoutMs?: number
  /** Abort the request; rejects with a `BAD_REQUEST` `SuperLineError`. */
  signal?: AbortSignal
}

/** A topic subscription handle returned by `client.subscribe`. */
export interface Subscription {
  /** Resolves when the server acknowledges the subscribe; rejects if denied, or if the client was refused or closed first. */
  readonly ready: Promise<void>
  /** Stop receiving the topic and tell the server to unsubscribe. */
  unsubscribe(): void
}

type Awaitable<T> = T | Promise<T>

/** Handlers answering server→client requests for the role's surface (`shared` ∪ role). */
export type ServerHandlers<C extends Contract, R extends RoleOf<C>> = {
  [K in keyof ServerRequests<C, R>]?: (
    input: ServerInput<ServerRequests<C, R>[K]>,
  ) => Awaitable<Output<ServerRequests<C, R>[K]>>
}

/**
 * Fixed members of the client instance. A contract request with one of these names is unreachable
 * as a proxy method at runtime — so it is OMITTED from {@link ClientMethods} too, turning the
 * shadowing into a compile error at the call site instead of a silently-wrong dispatch.
 */
type ReservedClientKeys =
  | 'on'
  | 'subscribe'
  | 'implement'
  | 'collection'
  | 'close'
  | 'onReconnect'
  | 'connected'
  | 'role'

/** The request-calling half of {@link SuperLineClient} (one method per request in the role's surface). */
export type ClientMethods<C extends Contract, R extends RoleOf<C>> = {
  [K in Exclude<keyof Requests<C, R>, ReservedClientKeys>]: (
    input: ClientInput<Requests<C, R>[K]>,
    opts?: CallOptions,
  ) => Promise<Output<Requests<C, R>[K]>>
}

/**
 * A typed client proxy, narrowed to role `R`'s effective surface (`shared` ∪ `R`).
 * Call requests as methods; listen with `on`; subscribe to topics with `subscribe`.
 */
export type SuperLineClient<C extends Contract, R extends RoleOf<C>> = ClientMethods<C, R> & {
  /** Listen for a server-pushed event. Returns an unsubscribe function. */
  on<E extends keyof Events<C, R>>(
    event: E,
    handler: (data: EventData<Events<C, R>[E]>) => void,
  ): () => void
  /** Subscribe to a topic (auto re-subscribes on reconnect). Await `.ready` to confirm. */
  subscribe<T extends keyof Topics<C, R>>(
    topic: T,
    handler: (data: EventData<Topics<C, R>[T]>) => void,
  ): Subscription
  /** Register handlers answering server→client requests. Throw a `SuperLineError` for a typed failure. */
  implement(handlers: ServerHandlers<C, R>): void
  /**
   * Client-side handle for a contract collection, typed by the contract: an LWW row collection gives a
   * `CollectionHandle` (`subscribe`/`insert`/`batch`), a CRDT document collection gives a
   * `CrdtCollectionHandle` (`open(id)` → reactive doc).
   */
  collection<N extends CollectionName<C>>(
    name: N,
  ): N extends CrdtCollectionName<C> ? CrdtCollectionHandle<DocOf<C, N>> : CollectionHandle<RowOf<C, N>>
  /** Close the connection and stop reconnecting. */
  close(): void
  /**
   * Register a listener fired on each successful reconnect (after the first connect). Post-hoc
   * counterpart of the `onReconnect` OPTION — for wrapper libraries over an existing client (e.g.
   * plugin-chat's `chatClient`) whose server-side state is connection-scoped (rooms) and must be
   * re-established after a reconnect. Returns an unregister fn.
   */
  onReconnect(cb: () => void): () => void
  /** Whether the socket is currently open. */
  readonly connected: boolean
  /** This client's role. */
  readonly role: R
  /**
   * The server-vended, client-visible per-connection `env` (ADR-0012): a reactive handle
   * over the state the server pushed to THIS connection. `current` is the latest value (`null` until the
   * first push, or for a role that declares no `env`); `ready` resolves after the first push (await it
   * before reading); `subscribe` fires on every update (rotation, re-scope). Code-only — an agent's runtime
   * reads it and wires the creds into its tool implementations; never expose it to an LLM.
   */
  readonly env: EnvHandle<EnvOf<C, R> | null>
}

/** A reactive handle over a connection's client-visible {@link SuperLineClient.env} (ADR-0012). */
export interface EnvHandle<E> {
  /** The latest env pushed by the server (`null` until the first push / for a role with no `env`). */
  readonly current: E
  /** Resolves after the first `env` push — await before reading `current`. Rejects if the client was refused or closed first. */
  readonly ready: Promise<void>
  /** Fire on every env update; returns an unsubscribe fn. */
  subscribe(cb: (env: E) => void): () => void
}

/** A fine-grained change to a {@link LiveRowSet} (fed to sync consumers like the TanStack DB adapter). */
export interface RowSetEvent<Row = unknown> {
  type: 'insert' | 'update' | 'delete'
  id: string
  /** The row (present for insert/update; absent for delete). */
  row?: Row
}

/**
 * A live view of the rows matching one subscription — the raw, **non-optimistic** sync primitive beneath the
 * TanStack DB adapter. The initial snapshot arrives via `ready`; thereafter every change to {@link LiveRowSet.rows}
 * streams as a {@link RowSetEvent}. Rows leaving the filter (an update that no longer matches) or pushed out of a
 * `limit` window arrive as `delete` events; changes beyond the window emit nothing.
 * Auto-resubscribes and re-diffs on reconnect. Optimism belongs to the layer above (TanStack), not here.
 */
export interface LiveRowSet<Row = unknown> {
  /** Current matching rows, ordered + limited per the subscription query (stable reference between changes). */
  rows(): Row[]
  /** Subscribe to per-row changes. A `() => void` consumer (e.g. useSyncExternalStore) may ignore the event. Returns an unsub. */
  subscribe(cb: (ev: RowSetEvent<Row>) => void): () => void
  /** Resolves once the initial snapshot has been applied; rejects if denied, or if the client was refused or closed first. */
  readonly ready: Promise<void>
  /** Stop the subscription and tell the server to drop it. */
  close(): void
}

/** Client-side handle for one contract collection, reached via `client.collection(name)`. Typed by the contract. */
export interface CollectionHandle<Row = unknown> {
  /** Open a live subset subscription (omit the query for the whole collection, subject to server policy). */
  subscribe(query?: CollectionQuery): LiveRowSet<Row>
  /**
   * One-shot read: the subscription's initial snapshot (ordered + limited per the query) as a detached
   * copy, with the subscription closed before the promise settles. Rejects on denial exactly like
   * `subscribe().ready`. For anything that should stay live, use `subscribe`.
   */
  query(query?: CollectionQuery): Promise<Row[]>
  /** Insert a row (its key field becomes the id). Resolves on the server ack; rejects on conflict/denial. */
  insert(row: Row): Promise<void>
  /** Replace a row by its key (LWW). */
  update(row: Row): Promise<void>
  /** Delete a row by id. */
  delete(id: string): Promise<void>
  /** Apply several ops as ONE atomic batch (all-or-nothing on the server). */
  batch(ops: Array<{ type: 'insert' | 'update'; row: Row } | { type: 'delete'; id: string }>): Promise<void>
}

/**
 * A reactive handle over one opened CRDT document (ADR-0007).
 * `set`/`update` mutate the local replica and write the resulting delta through to the server, which
 * validate-before-commits it; on rejection the server resyncs this replica.
 */
export interface DocHandle<Doc = unknown> {
  /** The current snapshot (`undefined` until the catch-up snapshot arrives). */
  getSnapshot(): Doc | undefined
  /** Subscribe to changes (local writes + remote merges). Returns an unsubscribe fn. */
  subscribe(cb: () => void): () => void
  /** Replace the document (mutates the local CRDT doc); the delta is sent to the server. */
  set(data: Doc): void
  /** Merge a partial update; the delta is sent to the server. */
  update(partial: Partial<Doc>): void
  /** Surgically remove the value at `path` (merges, unlike a full-doc `set`); sent to the server. */
  delete(path: (string | number)[]): void
  /**
   * The CRDT engine's own document handle, for a **native root** — a CRDT type bound beside the
   * contract-described root, holding content whose merge granularity is finer than a field (collaborative
   * text). Mutating it writes through exactly like `set`, and its content is invisible to the described
   * snapshot and therefore to validation.
   *
   * `unknown` by design: typing it would put the engine's CRDT library into `@super-line/client`'s public
   * surface. Narrow it with the accessor from the engine package — `yDocOf(handle)` from
   * `@super-line/collections-crdt-memory` for the Yjs engine — which also documents the caveats.
   */
  native(): unknown
  /** Resolves once the catch-up snapshot has been applied; rejects if the open is denied, the doc is absent, or the client was refused or closed first. */
  readonly ready: Promise<void>
  /** True once the server fans out a delete for this document. */
  readonly deleted: boolean
  /** Stop receiving changes and tell the server to unsubscribe. */
  close(): void
}

/** Client-side handle for one CRDT document collection, reached via `client.collection(name)` (opened by id). */
export interface CrdtCollectionHandle<Doc = unknown> {
  /**
   * Open a reactive handle for a document (catch-up snapshot + live merges + write-through).
   * `origin` tags THIS handle's writes on the wire (echo-break + inspector/CC attribution — e.g.
   * `agent:planner`). Client-claimed and untrusted; policies never see it. Default: the engine id.
   */
  open(id: string, opts?: { origin?: string }): DocHandle<Doc>
}

/** What went wrong, passed to the client `onError` sink alongside the caught error. */
export interface ClientErrorInfo {
  /**
   * Which lifecycle hook threw — or `resubscribe` when a *settled* collection subscription or open document
   * failed to re-establish after a reconnect (e.g. `FORBIDDEN` because the read policy is re-evaluated on
   * every resubscribe, or `TIMEOUT`). `ready` is long resolved by then, so this sink is the only signal.
   *
   * A `resubscribe` error means that subscription is no longer live: the failure itself triggers no retry, and
   * nothing else will until the next transport reopen. Treat it as dead — resubscribe, or fail the process.
   * The same report arrives, with the connection still open, when a server resuming this connection on a fresh
   * instance (a hibernation wake) refuses one of its subscriptions; for a topic, its listeners are dropped.
   *
   * `tap` is a plugin's `onClientSideEvent` throwing. It is isolated here rather than propagated, so an
   * observer can never fail the operation it was observing.
   */
  kind: 'connect' | 'disconnect' | 'reconnect' | 'resubscribe' | 'tap'
  /** For `resubscribe`: the collection whose subscription failed. */
  collection?: string
  /** For `resubscribe`: the document id, when it was a CRDT `open` rather than a row subscription. */
  id?: string
  /** For `resubscribe`: the topic, when it was a topic subscription. */
  topic?: string
}

/** One request the client is still waiting on. */
export interface PendingRequestView {
  /** The wire correlation id. */
  i: number
  /** The request name, or an internal `collection:*` marker for library-driven ops. */
  method: string
  /**
   * Whether it actually went out. `false` means it is queued behind an unwritable socket and will be
   * sent on the next open — a state with no wire representation at all.
   */
  sent: boolean
}

/** One live topic subscription. */
export interface TopicSubView {
  topic: string
  /** How many handlers are attached. */
  listeners: number
  /** `false` while the subscribe is still awaiting its server ack. */
  ready: boolean
}

/** One live collection subscription, carrying the rows the client is actually holding. */
export interface CollectionSubView {
  /** Collection name. */
  n: string
  /** The client-assigned subscription id. */
  sid: number
  /** The query IR this subscription was opened with. */
  query: CollectionQuery
  /** The ordered, limited view — the client's own truth, not a reconstruction of it. */
  rows: unknown[]
  /** `false` until the initial snapshot has landed; changes arriving before that are buffered. */
  settled: boolean
}

/** One open CRDT document. */
export interface OpenDocView {
  n: string
  id: string
  /** How many local replicas are attached. `0` means inbound deltas would be dropped. */
  replicas: number
  settled: boolean
  deleted: boolean
}

/**
 * What a client plugin's `setup` receives (ADR-0024) — the client's own view of itself, for observers
 * that need current state rather than the stream of changes to it.
 *
 * Deliberately read-only and deliberately *incomplete*: there is no request start time here, because
 * a reader holding the tap stream already has the timestamp of the outbound frame and can join the
 * two. Adding one would be the client keeping state solely so an observer could read it back.
 */
export interface ClientPluginContext {
  /** Stable for this client instance. A page runs several — a session replacement runs two at once. */
  readonly clientId: string
  /** The role this client connected as. */
  readonly role: string
  /** Requests awaiting a response, including those queued behind an unwritable socket. */
  getPending(): PendingRequestView[]
  /** Live topic subscriptions. */
  getTopics(): TopicSubView[]
  /** Live collection subscriptions, with the rows each is currently holding. */
  getCollectionSubs(): CollectionSubView[]
  /** Open CRDT documents. */
  getOpenDocs(): OpenDocView[]
  /**
   * The current plaintext snapshot of one open CRDT document, or `undefined` if it is not open here.
   * The wire carries only opaque deltas, so this is the only way to see document contents.
   */
  getDocSnapshot(n: string, id: string): unknown
}

/**
 * The client half of a server/client plugin pair, registered on `plugins: [...]`. All fields
 * optional. Mirrors the server half but smaller — no handler subtraction (client `implement` is
 * already optional per-key).
 */
export interface SuperLineClientPlugin {
  /** Unique among the client's plugins; a duplicate name throws at construction. */
  name: string
  /** Called on the first successful connect (multiplexed after the client's `onConnect`). */
  onConnect?: () => void
  /** Called when the socket drops, with the close `code` and the server's `reason`, `''` when it gave none (multiplexed after `onDisconnect`). */
  onDisconnect?: (code: number, reason: string) => void
  /** Called on each successful reconnect after the first (multiplexed after `onReconnect`). */
  onReconnect?: () => void
  /**
   * Client-side tap (ADR-0024), fired synchronously at each emit site with LIVE payload references —
   * an observer must not mutate them, and must snapshot anything it keeps. Zero cost when no plugin
   * taps; a throwing tap is isolated and routed to `onError` as `kind: 'tap'`, never failing the
   * operation it observed.
   *
   * Named apart from the server plugin's `onEvent` on purpose: that hook carries `TapEvent` (the
   * server's vocabulary — `connId`, `role`, `target`, `nodeId`), this one carries
   * {@link ClientTapEvent}. A pair's two halves look symmetric here and are not.
   */
  onClientSideEvent?: (event: ClientTapEvent) => void
  /**
   * Imperative escape hatch, run once at construction with the plugin's {@link ClientPluginContext}.
   * Return an optional dispose function, called on `client.close()`. Mirrors the server plugin's `setup`.
   */
  setup?: (ctx: ClientPluginContext) => (() => void) | void
  /** Handlers answering the library's server→client requests; a key collision (with the app or another plugin) throws. */
  implement?: Record<string, (input: unknown) => Awaitable<unknown>>
}

/** Describes which inbound payload failed validation, passed to `onValidationError`. */
export interface ValidationErrorInfo {
  /** The kind of inbound payload that failed. */
  kind: 'response' | 'event' | 'topic'
  /** The request/event/topic name. */
  name: string
}

/** Options for {@link createSuperLineClient}. */
export interface SuperLineClientOptions<C extends Contract, R extends RoleOf<C>> {
  /** The transport to dial on, e.g. `webSocketClientTransport({ url: 'ws://localhost:3000' })`. */
  transport: ClientTransport
  /** This client's role; narrows the surface and is sent to the server to verify. */
  role: R
  /** Extra handshake params passed to the transport (read in `authenticate`); `role` is added automatically. */
  params?: Record<string, string>
  /** Wire serializer; MUST match the server. Defaults to `jsonSerializer`. */
  serializer?: Serializer
  /** Default request timeout in ms. Defaults to `30000`. */
  timeoutMs?: number
  /** `'inbound'` re-validates server→client payloads against the contract (catches drift). Default `'off'`. */
  validate?: 'off' | 'inbound'
  /** Called when an inbound payload fails validation (only with `validate: 'inbound'`). */
  onValidationError?: (error: unknown, info: ValidationErrorInfo) => void
  /**
   * The client-side CRDT engine for CRDT document collections (ADR-0007), e.g.
   * `crdtCollections: crdtCollectionsClient()`. Universal across backend tiers — the client only merges
   * opaque deltas. Required to `open` any CRDT collection.
   */
  crdtCollections?: CrdtCollectionClient
  /** Called when a CRDT document write is rejected by the server (e.g. FORBIDDEN, validation). Default: logs to console. */
  onStoreError?: (error: unknown, info: { store: string; id: string }) => void
  /** Client plugin halves (lifecycle, server→client handlers). See {@link SuperLineClientPlugin}. */
  plugins?: SuperLineClientPlugin[]
  /** Called on the first successful connect. */
  onConnect?: () => void
  /** Called when the socket drops, with the close `code` and the server's `reason` (`''` when it gave none). */
  onDisconnect?: (code: number, reason: string) => void
  /** Called on each successful reconnect after the first. */
  onReconnect?: () => void
  /** Receives a throw from any lifecycle hook (host or plugin). Default: logs to console. */
  onError?: (error: unknown, info: ClientErrorInfo) => void
  /** Auto-reconnect on drop. Defaults to `true`. */
  reconnect?: boolean
  /** Initial reconnect backoff in ms. Defaults to `500`. */
  reconnectBaseMs?: number
  /** Maximum reconnect backoff in ms. Defaults to `30000`. */
  reconnectMaxMs?: number
  /** Backoff growth factor. Defaults to `2`. */
  reconnectFactor?: number
  /**
   * Liveness from this side (ADR-0028), in ms; off by default. The client pings every `keepalive` ms, and when
   * nothing at all has arrived from the server by the next ping it drops the socket and reconnects. Use it when
   * the server's transport runs no heartbeat — a hibernating host answers these pings without waking.
   */
  keepalive?: number
}

interface Request {
  method: string
  frame: string | Uint8Array
  /** The pre-encode frame, kept only so the tap can report the SEND — which may be a reconnect later. */
  obj: object
  resolve: (value: unknown) => void
  reject: (error: unknown) => void
  timer?: ReturnType<typeof setTimeout>
  sent: boolean
}

interface Deferred {
  promise: Promise<void>
  resolve: () => void
  reject: (error: unknown) => void
}

/** Module-local counter, so two clients built in the same millisecond still differ. */
let clientSeq = 1

function deferred(): Deferred {
  let resolve!: () => void
  let reject!: (error: unknown) => void
  const promise = new Promise<void>((res, rej) => {
    resolve = res
    reject = rej
  })
  void promise.catch(() => {}) // avoid unhandled rejection when callers don't await
  return { promise, resolve, reject }
}

/**
 * Create a typed client for role `R`. Connects immediately and reconnects on its own.
 *
 * @param contract - the shared contract.
 * @param opts - client options; `url` and `role` are required.
 * @returns a {@link SuperLineClient} proxy narrowed to the role's surface.
 *
 * @example
 * ```ts
 * const client = createSuperLineClient(api, {
 *   transport: webSocketClientTransport({ url: 'ws://localhost:3000' }),
 *   role: 'user',
 *   params: { token },
 * })
 * client.on('message', (m) => console.log(m.text))
 * const out = await client.send({ text: 'hi' }) // throws SuperLineError on failure
 * ```
 */
export function createSuperLineClient<C extends Contract, R extends RoleOf<C>>(
  contract: C,
  opts: SuperLineClientOptions<C, R>,
): SuperLineClient<C, R> {
  const c: Contract = contract
  const role = opts.role
  const serializer = opts.serializer ?? jsonSerializer
  const defaultTimeout = opts.timeoutMs ?? 30_000
  const validateInbound = (opts.validate ?? 'off') === 'inbound'
  const reconnectEnabled = opts.reconnect ?? true
  const backoff = {
    baseMs: opts.reconnectBaseMs ?? 500,
    maxMs: opts.reconnectMaxMs ?? 30_000,
    factor: opts.reconnectFactor ?? 2,
  }

  // Identifies THIS client instance to observers. A page routinely runs several — a session
  // replacement builds its candidate before closing the incumbent — so the instance, not the page,
  // is the unit an observer groups by.
  const clientId = `c_${(clientSeq++).toString(36)}${Math.random().toString(36).slice(2, 8)}`

  // role rides along in the handshake params so the server's authenticate can verify it
  const handshakeParams = { ...opts.params, role }
  const requests = new Map<number, Request>()
  const listeners = new Map<string, Set<(data: unknown) => void>>()
  const topicListeners = new Map<string, Set<(data: unknown) => void>>()
  const readyByTopic = new Map<string, Deferred>() // topics awaiting their first ack
  const subAckById = new Map<number, string>() // outstanding sub frame id -> topic
  const serverHandlers = new Map<string, (input: unknown) => unknown>() // answer server→client requests
  const crdtClient = opts.crdtCollections // client-side CRDT engine for CRDT document collections (ADR-0007)

  const clientPlugins = opts.plugins ?? []
  const pluginNames = new Set<string>()
  for (const p of clientPlugins) {
    if (pluginNames.has(p.name)) throw new Error(`Duplicate plugin name: ${p.name}`)
    pluginNames.add(p.name)
  }
  // register a server→client handler, throwing on a name collision (app implement, or another plugin)
  function registerServerHandler(name: string, handler: (input: unknown) => unknown): void {
    if (serverHandlers.has(name)) throw new Error(`Duplicate server→client handler for '${name}'`)
    serverHandlers.set(name, handler)
  }
  for (const p of clientPlugins) {
    if (p.implement) for (const [name, handler] of Object.entries(p.implement)) registerServerHandler(name, handler)
  }

  // lifecycle fan-out: host hook first, then plugins in order; a throw is isolated + routed to onError.
  let connectedOnce = false
  const connectHooks = [opts.onConnect, ...clientPlugins.map((p) => p.onConnect)]
  const disconnectHooks = [opts.onDisconnect, ...clientPlugins.map((p) => p.onDisconnect)]
  const reconnectHooks = [opts.onReconnect, ...clientPlugins.map((p) => p.onReconnect)]
  const reconnectListeners = new Set<() => void>() // post-hoc `client.onReconnect(cb)` registrations

  // client-visible per-connection env (ADR-0012): the server's first `env` frame resolves `envReady`;
  // every frame updates `envCurrent` and fires listeners. Re-seeded on reconnect (server re-sends at accept).
  let envCurrent: unknown = null
  const envReady = deferred()
  const envListeners = new Set<(env: unknown) => void>()
  function routeError(error: unknown, kind: ClientErrorInfo['kind'], where?: Omit<ClientErrorInfo, 'kind'>): void {
    if (opts.onError) {
      try {
        opts.onError(error, { kind, ...where })
      } catch {
        // an onError that itself throws has nowhere left to go
      }
    } else if (kind === 'resubscribe') {
      // Loud by default: with no sink this would otherwise be a silently deaf subscription on a live client.
      const what = where?.topic ?? (where?.id ? `${where.collection}/${where.id}` : where?.collection)
      console.error(`[super-line] client failed to re-subscribe ${what} — it is no longer live`, error)
    } else console.error(`[super-line] client ${kind} handler threw`, error)
  }
  // Client-side tap (ADR-0024). `tapping` is checked before every emit so an un-tapped client pays one
  // boolean per site and never builds an event object.
  const taps = clientPlugins.map((p) => p.onClientSideEvent).filter((t) => t !== undefined)
  const tapping = taps.length > 0
  function tap(event: ClientTapEvent): void {
    for (const t of taps) {
      try {
        t(event)
      } catch (err) {
        routeError(err, 'tap')
      }
    }
  }
  const sizeOf = (bytes: string | Uint8Array): number =>
    typeof bytes === 'string' ? bytes.length : bytes.byteLength
  function tapFrame(dir: 'out' | 'in', f: object, bytes: string | Uint8Array): void {
    if (tapping) tap({ k: 'frame', dir, f: f as Frame, bytes: sizeOf(bytes) })
  }
  /**
   * Encode, send, and observe — the single outbound path for fire-and-forget frames, so a new send site
   * is instrumented by construction rather than by remembering. Returns whether it went out.
   */
  function sendFrame(f: object): boolean {
    if (!rawConn?.writable) return false
    const bytes = serializer.encode(f)
    rawConn.send(bytes)
    tapFrame('out', f, bytes)
    return true
  }
  function fireLifecycle<Args extends unknown[]>(
    hooks: Array<((...args: Args) => void) | undefined>,
    kind: ClientErrorInfo['kind'],
    ...args: Args
  ): void {
    for (const hook of hooks) {
      if (!hook) continue
      try {
        hook(...args)
      } catch (err) {
        routeError(err, kind)
      }
    }
  }
  // opened CRDT documents (ADR-0007), keyed `n\0id`: routes inbound `cdchg` to local replicas, re-opens on reconnect
  interface OpenDocEntry {
    n: string
    id: string
    replicas: Set<ResourceReplica>
    waiting: Deferred[] // handles not yet seeded: the next `cdopen` reply seeds every replica, then settles these
    settled: boolean
    deleted: boolean
  }
  const openDocs = new Map<string, OpenDocEntry>()
  // live collection subscriptions: `cchg` frames route here by collection name; all re-subscribe (+ re-diff) on reconnect
  interface LiveSub {
    n: string
    subId: number
    query: CollectionQuery
    key: string // primary-key field, from the contract
    map: Map<string, unknown> // every filter-matching row seen (unbounded by limit; the view applies the window)
    view: unknown[] // ordered + limited derivation, recomputed on change (stable ref between changes)
    listeners: Set<(ev: RowSetEvent) => void>
    ready: Deferred
    settled: boolean
    // `cchg` frames that arrived BEFORE the initial snapshot (the server registers the sub before
    // reading it, so a write racing the subscribe fans out first) — replayed in order after seeding.
    pending: CChangeFrame[]
  }
  const collectionSubs = new Map<number, LiveSub>() // subId → sub (drives reconnect re-subscribe)
  const collectionSubsByName = new Map<string, Set<LiveSub>>() // collection → subs (drives `cchg` dispatch)
  let nextSubId = 1

  // resolve contract defs from this role's effective surface (shared ∪ role)
  function reqDef(method: string): RequestDef | undefined {
    return c.roles[role]?.clientToServer?.[method] ?? c.shared?.clientToServer?.[method]
  }
  function serverEntry(name: string): ServerEntry | undefined {
    return c.roles[role]?.serverToClient?.[name] ?? c.shared?.serverToClient?.[name]
  }
  function payloadOf(name: string): Schema | undefined {
    const def = serverEntry(name)
    return def && 'payload' in def ? def.payload : undefined
  }

  let rawConn: RawConn | undefined
  let nextId = 1
  let ended: SuperLineError | undefined // why this client will never connect again, once it won't
  let attempt = 0
  let reconnectTimer: ReturnType<typeof setTimeout> | undefined
  let keepaliveTimer: ReturnType<typeof setInterval> | undefined
  let heard = true // anything from the server since the last keepalive ping

  function startKeepalive(): void {
    if (!opts.keepalive) return
    heard = true
    keepaliveTimer = setInterval(() => {
      if (!heard) {
        logConn.debug('keepalive: no answer in {ms}ms, dropping the socket', { ms: opts.keepalive })
        rawConn?.terminate()
        return
      }
      heard = false
      sendFrame({ t: 'ping' })
    }, opts.keepalive)
  }
  function stopKeepalive(): void {
    clearInterval(keepaliveTimer)
    keepaliveTimer = undefined
  }

  function connect(): void {
    rawConn = opts.transport.connect(handshakeParams, {
      onOpen,
      onMessage,
      onClose,
      onDrain: () => {},
    })
  }

  function onOpen(): void {
    startKeepalive()
    if (tapping) tap({ k: 'conn', phase: 'open' })
    for (const op of requests.values()) {
      if (!op.sent) {
        rawConn?.send(op.frame)
        op.sent = true
        tapFrame('out', op.obj, op.frame)
      }
    }
    if (connectedOnce && (topicListeners.size || openDocs.size || collectionSubs.size))
      logSub.debug('re-subscribing {topics} topics, {docs} docs, {collections} collection subs', {
        topics: topicListeners.size,
        docs: openDocs.size,
        collections: collectionSubs.size,
      })
    for (const topic of topicListeners.keys()) sendSub(topic)
    for (const entry of openDocs.values()) sendDocOpen(entry) // re-open CRDT docs → fresh full Yjs state (client re-merges)
    for (const sub of collectionSubs.values()) sendCollectionSub(sub) // re-snapshot collection subscriptions (client re-diffs)
    if (connectedOnce) {
      logConn.debug('reconnected as {role}', { role })
      fireLifecycle([...reconnectHooks, ...reconnectListeners], 'reconnect')
    } else {
      connectedOnce = true
      logConn.debug('connected as {role}', { role })
      fireLifecycle(connectHooks, 'connect')
    }
  }

  function onClose(code = 1006, reason = ''): void {
    // 4401: the server refused this client's credential, which is fixed at construction — a retry is refused too
    const dropped =
      code === 4401
        ? new SuperLineError('UNAUTHORIZED', reason || 'The server refused the credential')
        : new SuperLineError('DISCONNECTED', reason || 'Connection closed')
    if (code === 4401 || !reconnectEnabled) ended ??= dropped
    stopKeepalive()
    logConn.debug('connection closed ({code}) {reason}', { code, reason })
    if (tapping) tap({ k: 'conn', phase: 'close', code, reason })
    fireLifecycle(disconnectHooks, 'disconnect', code, reason)
    for (const [id, op] of requests) {
      if (op.sent) {
        if (op.timer) clearTimeout(op.timer)
        if (tapping) tap({ k: 'req.dropped', i: id, m: op.method, why: 'disconnected' })
        op.reject(dropped)
        requests.delete(id)
      }
    }
    subAckById.clear() // acks won't arrive; reconnect re-subscribes

    if (ended) {
      for (const [id, op] of requests) {
        if (op.timer) clearTimeout(op.timer)
        if (tapping) tap({ k: 'req.dropped', i: id, m: op.method, why: 'disconnected' })
        op.reject(dropped)
        requests.delete(id)
      }
      rejectWaiting(ended)
      return
    }
    const delay = backoffDelay(attempt, backoff)
    logReconnect.debug('reconnect scheduled in {ms}ms (attempt {attempt})', { ms: delay, attempt: attempt + 1 })
    if (tapping) tap({ k: 'conn', phase: 'retry', attempt: attempt + 1, delayMs: delay })
    reconnectTimer = setTimeout(connect, delay)
    attempt++
  }

  // Everything whose `ready` only a connection could settle.
  function rejectWaiting(error: SuperLineError): void {
    for (const ready of readyByTopic.values()) ready.reject(error)
    readyByTopic.clear()
    for (const sub of collectionSubs.values()) {
      if (sub.settled) continue
      sub.settled = true
      sub.ready.reject(error)
    }
    for (const entry of openDocs.values()) {
      for (const ready of entry.waiting.splice(0)) ready.reject(error)
      entry.settled = true
    }
    envReady.reject(error)
  }

  function onMessage(data: Uint8Array): void {
    heard = true
    attempt = 0 // not in onOpen: a server may accept the socket only to close it, asking for a later retry
    let frame: ServerFrame
    try {
      frame = serializer.decode(data) as ServerFrame
    } catch {
      return
    }
    tapFrame('in', frame, data)
    if (frame.t === 'ping') {
      sendFrame({ t: 'pong' })
      return
    }
    if (frame.t === 'res') {
      const topic = subAckById.get(frame.i)
      if (topic !== undefined) {
        subAckById.delete(frame.i)
        const r = readyByTopic.get(topic)
        if (r) {
          readyByTopic.delete(topic)
          r.resolve()
        }
        return
      }
      settleRequest(frame.i, (op) => {
        if (validateInbound) {
          const def = reqDef(op.method)
          if (def) {
            try {
              validateSync(def.output, frame.d)
            } catch (e) {
              op.reject(e)
              return
            }
          }
        }
        op.resolve(frame.d)
      })
    } else if (frame.t === 'err' && frame.i !== undefined) {
      const topic = subAckById.get(frame.i)
      if (topic !== undefined) {
        subAckById.delete(frame.i)
        const r = readyByTopic.get(topic)
        if (r) {
          readyByTopic.delete(topic)
          r.reject(new SuperLineError(frame.code, frame.m, frame.d))
        }
        topicListeners.delete(topic) // denied -> drop local listeners
        return
      }
      settleRequest(frame.i, (op) => op.reject(new SuperLineError(frame.code, frame.m, frame.d)))
    } else if (frame.t === 'evt') {
      if (!checkInbound(payloadOf(frame.e), frame.d, { kind: 'event', name: frame.e }))
        return
      const set = listeners.get(frame.e)
      if (tapping) tap({ k: 'deliver', kind: 'event', name: frame.e, listeners: set?.size ?? 0 })
      if (set) for (const cb of set) cb(frame.d)
    } else if (frame.t === 'pub') {
      if (!checkInbound(payloadOf(frame.c), frame.d, { kind: 'topic', name: frame.c }))
        return
      const set = topicListeners.get(frame.c)
      if (tapping) tap({ k: 'deliver', kind: 'topic', name: frame.c, listeners: set?.size ?? 0 })
      if (set) for (const cb of set) cb(frame.d)
    } else if (frame.t === 'env') {
      logEnv.trace('env frame received {keys}', { keys: frame.d && typeof frame.d === 'object' ? Object.keys(frame.d) : [] })
      envCurrent = frame.d
      envReady.resolve()
      for (const cb of envListeners) cb(frame.d)
    } else if (frame.t === 'sreq') {
      void handleServerRequest(frame)
    } else if (frame.t === 'cchg') {
      const subs = collectionSubsByName.get(frame.n)
      if (subs)
        for (const sub of subs) {
          // before the initial snapshot lands, buffer — seeding would otherwise clobber this change
          if (!sub.settled) {
            sub.pending.push(frame)
            if (tapping) tap({ k: 'route', n: frame.n, sid: sub.subId, id: frame.id, decision: 'buffered' })
          } else applyCollectionChange(sub, frame) // client re-filters per subscription
        }
    } else if (frame.t === 'cdchg') {
      const entry = openDocs.get(docKey(frame.n, frame.id))
      // a delta for a document this client has not opened is dropped here, and nowhere else is that visible
      if (tapping) tap({ k: 'doc', n: frame.n, id: frame.id, replicas: entry?.replicas.size ?? 0 })
      if (entry) {
        const change = { id: frame.id, update: frame.u, origin: frame.o }
        for (const replica of entry.replicas) replica.applyRemote(change) // own-origin merges are no-ops
      }
    } else if (frame.t === 'cddel') {
      const entry = openDocs.get(docKey(frame.n, frame.id))
      if (entry) {
        entry.deleted = true
        for (const replica of entry.replicas) replica.applyDelete()
      }
    } else if (frame.t === 'end') {
      const err = new SuperLineError(frame.code, frame.m)
      if (frame.kind === 'topic') {
        topicListeners.delete(frame.c!) // as when a subscribe is denied
        readyByTopic.delete(frame.c!)
        routeError(err, 'resubscribe', { topic: frame.c! })
      } else routeError(err, 'resubscribe', frame.kind === 'doc' ? { collection: frame.n!, id: frame.id! } : { collection: frame.n! })
    }
  }

  async function handleServerRequest(frame: SReqFrame): Promise<void> {
    const send = sendFrame
    const handler = serverHandlers.get(frame.m)
    if (!handler) {
      send({ t: 'serr', i: frame.i, code: 'NOT_FOUND', m: `No handler for ${frame.m}` })
      return
    }
    let input = frame.d
    const def = serverEntry(frame.m)
    if (validateInbound && def && 'input' in def) {
      try {
        input = validateSync(def.input as Schema, frame.d)
      } catch {
        send({ t: 'serr', i: frame.i, code: 'VALIDATION', m: 'Validation failed' })
        return
      }
    }
    try {
      const output = await handler(input)
      send({ t: 'sres', i: frame.i, d: output })
    } catch (e) {
      const se = e instanceof SuperLineError ? e : new SuperLineError('INTERNAL', 'Internal client error')
      send({ t: 'serr', i: frame.i, code: se.code, m: se.message, d: se.data })
    }
  }

  function checkInbound(schema: Schema | undefined, data: unknown, info: ValidationErrorInfo): boolean {
    if (!validateInbound || !schema) return true
    try {
      validateSync(schema, data)
      return true
    } catch (e) {
      if (tapping)
        tap({
          k: 'validate.fail',
          kind: info.kind,
          name: info.name,
          message: e instanceof Error ? e.message : String(e),
        })
      if (opts.onValidationError) opts.onValidationError(e, info)
      else console.error(`[super-line] inbound validation failed for ${info.kind} '${info.name}'`, e)
      return false
    }
  }

  function settleRequest(id: number, run: (op: Request) => void): void {
    const op = requests.get(id)
    if (!op) return
    requests.delete(id)
    if (op.timer) clearTimeout(op.timer)
    run(op)
  }

  function call(method: string, input: unknown, callOpts?: CallOptions): Promise<unknown> {
    if (ended) return Promise.reject(ended)
    const id = nextId++
    const obj = { t: 'req', i: id, m: method, d: input }
    const frame = serializer.encode(obj)
    return new Promise<unknown>((resolve, reject) => {
      const ms = callOpts?.timeoutMs ?? defaultTimeout
      const timer =
        ms > 0
          ? setTimeout(() => {
              requests.delete(id)
              if (tapping) tap({ k: 'req.dropped', i: id, m: method, why: 'timeout' })
              reject(new SuperLineError('TIMEOUT', `Request '${method}' timed out`))
            }, ms)
          : undefined
      const op: Request = { method, frame, obj, resolve, reject, timer, sent: false }
      requests.set(id, op)
      callOpts?.signal?.addEventListener(
        'abort',
        () => {
          if (requests.delete(id)) {
            if (timer) clearTimeout(timer)
            reject(new SuperLineError('BAD_REQUEST', 'Aborted'))
          }
        },
        { once: true },
      )
      if (rawConn?.writable) {
        rawConn.send(frame)
        op.sent = true
        tapFrame('out', obj, frame)
      } else if (tapping) tap({ k: 'req.queued', i: id, m: method })
    })
  }

  function sendSub(topic: string): void {
    const id = nextId++
    subAckById.set(id, topic)
    sendFrame({ t: 'sub', i: id, c: topic })
  }

  function topicSet(topic: string): Set<(data: unknown) => void> {
    let set = topicListeners.get(topic)
    if (!set) {
      set = new Set()
      topicListeners.set(topic, set)
    }
    return set
  }

  function subscribe(topic: string, handler: (data: unknown) => void): Subscription {
    const isNew = !topicListeners.has(topic)
    topicSet(topic).add(handler)

    let ready: Promise<void>
    if (isNew || ended) {
      const d = deferred()
      readyByTopic.set(topic, d)
      ready = d.promise
      if (ended) rejectWaiting(ended)
      else if (rawConn?.writable) sendSub(topic) // else onOpen re-subscribes
    } else {
      ready = readyByTopic.get(topic)?.promise ?? Promise.resolve()
    }

    let active = true
    return {
      ready,
      unsubscribe: () => {
        if (!active) return
        active = false
        const set = topicListeners.get(topic)
        if (!set) return
        set.delete(handler)
        if (set.size === 0) {
          topicListeners.delete(topic)
          readyByTopic.delete(topic)
          sendFrame({ t: 'unsub', c: topic })
        }
      },
    }
  }

  // Request/response correlation reuses the `requests` map: an op gets a res/err carrying the same `i`, and
  // `reqDef` is undefined for these internal methods so inbound validation is skipped. One-shot ops ride the
  // generic unsent-resend on reconnect; CRDT doc opens are driven by `sendDocOpen` + the onOpen entry loop.
  function trackRequest(method: string, makeFrame: (id: number) => object): Promise<unknown> {
    if (ended) return Promise.reject(ended)
    const id = nextId++
    const obj = makeFrame(id)
    const frame = serializer.encode(obj)
    return new Promise<unknown>((resolve, reject) => {
      const timer =
        defaultTimeout > 0
          ? setTimeout(() => {
              requests.delete(id)
              if (tapping) tap({ k: 'req.dropped', i: id, m: method, why: 'timeout' })
              reject(new SuperLineError('TIMEOUT', `${method} timed out`))
            }, defaultTimeout)
          : undefined
      const op: Request = { method, frame, obj, resolve, reject, timer, sent: false }
      requests.set(id, op)
      if (rawConn?.writable) {
        rawConn.send(frame)
        op.sent = true
        tapFrame('out', obj, frame)
      } else if (tapping) tap({ k: 'req.queued', i: id, m: method })
    })
  }

  // ---- CRDT document collections (ADR-0007): open-by-id merging docs ----
  const docKey = (n: string, id: string): string => n + ' ' + id

  function sendDocWrite(n: string, change: StoreChange): void {
    void trackRequest('collection:doc-write', (i) => ({ t: 'cdwr', i, n, id: change.id, u: change.update, o: change.origin })).catch(
      (err) => {
        // A rejected write (validate-before-commit or a write-policy denial) was already applied optimistically,
        // so the replica now diverges from authoritative state. Resync from the server and hard-reset it,
        // discarding the bad edit. (A DISCONNECTED failure is left to the reconnect re-seed.)
        if (!(err instanceof SuperLineError && err.code === 'DISCONNECTED')) {
          const entry = openDocs.get(docKey(n, change.id))
          if (entry) sendDocOpen(entry, true)
        }
        if (opts.onStoreError) opts.onStoreError(err, { store: n, id: change.id })
        else console.error(`[super-line] CRDT collection write rejected for ${n}/${change.id} — resyncing`, err)
      },
    )
  }

  function sendDocOpen(entry: OpenDocEntry, reset = false): void {
    if (ended) return rejectWaiting(ended)
    if (!rawConn?.writable) return // onOpen re-sends for every entry on (re)connect
    void trackRequest('collection:doc-open', (i) => ({ t: 'cdopen', i, n: entry.n, id: entry.id }))
      .then((snapshot) => {
        for (const replica of entry.replicas) {
          if (reset && replica.reset) replica.reset(snapshot) // reject→resync: discard the optimistic edit
          else replica.seed(snapshot) // catch-up / reconnect: merge
        }
        entry.settled = true
        for (const ready of entry.waiting.splice(0)) ready.resolve()
      })
      .catch((err) => {
        if (ended || (err instanceof SuperLineError && err.code === 'DISCONNECTED')) return // rejectWaiting settled it, or reconnect retries
        entry.settled = true
        const waiting = entry.waiting.splice(0)
        if (waiting.length) {
          for (const ready of waiting) ready.reject(err)
          return
        }
        routeError(err, 'resubscribe', { collection: entry.n, id: entry.id }) // settled: see sendCollectionSub
      })
  }

  function openDoc(n: string, id: string, o?: { origin?: string }): DocHandle {
    if (!crdtClient)
      throw new SuperLineError('NOT_FOUND', `No CRDT collection engine configured — pass crdtCollections: crdtCollectionsClient()`)
    const def = c.collections?.[n]
    const docOpts = def && isCrdtCollection(def) ? def.crdt : undefined
    const replica = crdtClient.open(n, id, docOpts, o?.origin)
    const key = docKey(n, id)
    let entry = openDocs.get(key)
    if (!entry) {
      entry = { n, id, replicas: new Set(), waiting: [], settled: false, deleted: false }
      openDocs.set(key, entry)
    }
    entry.replicas.add(replica)
    const ready = deferred()
    entry.waiting.push(ready)
    sendDocOpen(entry)
    // Every local change writes through here, whoever produced it: `set`/`update`/`delete` below, or a direct
    // mutation of the replica's native handle (a rich-text editor bound to a native root). Registered once per
    // replica and owned by the replica, so it survives the doc swap a reject→resync performs.
    const offLocal = replica.onLocalChange((change) => sendDocWrite(n, change))
    return {
      getSnapshot: () => replica.getSnapshot(),
      subscribe: (cb) => replica.subscribe(cb),
      native: () => replica.native?.(),
      set: (data) => replica.set(data),
      update: (partial) => replica.update(partial),
      delete: (path) => replica.delete(path),
      ready: ready.promise,
      get deleted() {
        return entry.deleted
      },
      close: () => {
        offLocal() // stop writing through: a closed handle must not keep publishing its replica's edits
        const e = openDocs.get(key)
        if (!e) return
        e.replicas.delete(replica)
        if (e.replicas.size === 0) {
          openDocs.delete(key)
          sendFrame({ t: 'cdclose', n, id })
        }
      },
    }
  }

  function crdtCollectionHandle(name: string): CrdtCollectionHandle {
    return { open: (id, o) => openDoc(name, id, o) }
  }

  // Route client.collection(n) by the contract's declared mode: CRDT doc collections → open-by-id handle,
  // LWW row collections → the query/batch handle.
  function collectionDispatch<N extends CollectionName<C>>(
    name: N,
  ): N extends CrdtCollectionName<C> ? CrdtCollectionHandle<DocOf<C, N>> : CollectionHandle<RowOf<C, N>> {
    const def = c.collections?.[name]
    if (!def) throw new SuperLineError('NOT_FOUND', `Collection not declared: ${name}`)
    const handle = isCrdtCollection(def) ? crdtCollectionHandle(name) : collectionHandle(name)
    return handle as N extends CrdtCollectionName<C> ? CrdtCollectionHandle<DocOf<C, N>> : CollectionHandle<RowOf<C, N>>
  }

  // ---- Collections --------------------------------------------------------
  // Recompute the view and notify ITS delta, so events describe rows(): churn beyond a `limit` window stays silent
  // and a row pushed out of the window leaves as a `delete`. Filter (redundant, already matched) + sort + limit;
  // the snapshot already skipped `offset`, so skipping again empties page 2.
  function updateView(sub: LiveSub): void {
    const idOf = (row: unknown): string => (row as Record<string, unknown>)[sub.key] as string
    const left = new Map(sub.view.map((row) => [idOf(row), row]))
    const view = applyQuery([...sub.map.values()], { ...sub.query, offset: undefined })
    const events: RowSetEvent[] = []
    for (const row of view) {
      const id = idOf(row)
      if (!left.has(id)) events.push({ type: 'insert', id, row })
      else if (left.get(id) !== row) events.push({ type: 'update', id, row })
      left.delete(id)
    }
    for (const id of left.keys()) events.push({ type: 'delete', id })
    if (events.length === 0) return // the view didn't change: keep rows() reference-stable
    sub.view = view
    for (const ev of events) for (const cb of sub.listeners) cb(ev)
  }

  // Seed from a snapshot: first snapshot populates + resolves ready; a reconnect re-snapshot diffs against the
  // current rows and emits only the delta (no flicker, correct on whatever node we reconnected to).
  function seedCollection(sub: LiveSub, rows: unknown[]): void {
    const next = new Map<string, unknown>()
    for (const r of rows) {
      const id = (r as Record<string, unknown>)[sub.key]
      if (typeof id === 'string') next.set(id, r)
    }
    if (!sub.settled) {
      sub.map = next
      sub.settled = true
      // replay changes that raced the snapshot (server registers-then-reads): upserts are idempotent
      // against snapshot rows, deletes remove rows the stale snapshot still carried
      const raced = sub.pending
      sub.pending = []
      for (const f of raced) applyCollectionChange(sub, f)
      // Notify the seed itself (the view is still empty, so this inserts every row): a listener attached BEFORE
      // the snapshot (useSyncExternalStore, any reactive wrapper) must learn the rows exist — silence here left UIs
      // frozen at [] until some unrelated live change happened to arrive. Fired BEFORE `ready` resolves, so
      // consumers that seed from rows() at ready-time (the TanStack adapter) still see exactly-once delivery.
      updateView(sub)
      sub.ready.resolve()
      return
    }
    // ponytail: reconnect emits `update` for still-present rows without an equality check; add one if it causes re-render churn.
    sub.map = next
    updateView(sub)
  }

  // Apply one `cchg`, re-filtering against THIS subscription: a row matching the filter is upserted; one that no
  // longer matches (an update that left the filter) or a delete is removed.
  function applyCollectionChange(sub: LiveSub, frame: CChangeFrame): void {
    const { id } = frame
    const routed = (decision: RouteDecision): void => {
      if (tapping) tap({ k: 'route', n: sub.n, sid: sub.subId, id, decision })
    }
    if (frame.k === 'delete' || frame.d === undefined) {
      if (sub.map.delete(id)) {
        updateView(sub)
        routed('delete')
      } else routed('skip')
      return
    }
    const row = frame.d
    if (matchesFilter(sub.query.filter, row)) {
      const was = sub.map.has(id)
      sub.map.set(id, row)
      updateView(sub)
      routed(was ? 'update' : 'insert')
    } else if (sub.map.delete(id)) {
      // still exists — it just no longer matches THIS subscription's query
      updateView(sub)
      routed('left-filter')
    } else routed('skip')
  }

  function sendCollectionSub(sub: LiveSub): void {
    if (ended) return rejectWaiting(ended)
    if (!rawConn?.writable) return // onOpen re-sends for every sub on (re)connect
    void trackRequest('collection:sub', (i) => ({ t: 'csub', i, n: sub.n, s: sub.subId, q: sub.query }))
      .then((snapshot) => seedCollection(sub, (snapshot as unknown[]) ?? []))
      .catch((err) => {
        if (ended || (err instanceof SuperLineError && err.code === 'DISCONNECTED')) return // rejectWaiting settled it, or reconnect retries
        if (!sub.settled) {
          sub.settled = true
          sub.ready.reject(err)
          return
        }
        // Already settled: `ready` was resolved on the first subscribe, so a failed RE-subscribe has nowhere to
        // throw. Route it — the sub stays registered but no longer receives changes, and dropping this silently
        // leaves a long-lived client deaf while still reporting `connected`.
        routeError(err, 'resubscribe', { collection: sub.n })
      })
  }

  // Plugin `setup` (ADR-0024): built here because it closes over the state maps above, and run once
  // at construction. Disposers fire on `client.close()`.
  const pluginContext: ClientPluginContext = {
    clientId,
    role,
    getPending: () => [...requests].map(([i, op]) => ({ i, method: op.method, sent: op.sent })),
    getTopics: () =>
      [...topicListeners].map(([topic, set]) => ({
        topic,
        listeners: set.size,
        ready: !readyByTopic.has(topic),
      })),
    getCollectionSubs: () =>
      [...collectionSubs.values()].map((sub) => ({
        n: sub.n,
        sid: sub.subId,
        query: sub.query,
        rows: sub.view,
        settled: sub.settled,
      })),
    getOpenDocs: () =>
      [...openDocs.values()].map((e) => ({
        n: e.n,
        id: e.id,
        replicas: e.replicas.size,
        settled: e.settled,
        deleted: e.deleted,
      })),
    getDocSnapshot: (n, id) => {
      const entry = openDocs.get(docKey(n, id))
      // every replica of one document converges, so the first is as good as any
      for (const replica of entry?.replicas ?? []) return replica.getSnapshot()
      return undefined
    },
  }
  const disposers: Array<() => void> = []
  for (const p of clientPlugins) {
    if (!p.setup) continue
    const dispose = p.setup(pluginContext)
    if (dispose) disposers.push(dispose)
  }

  const sendBatch = (ops: RowOp[]): Promise<void> =>
    trackRequest('collection:batch', (i) => ({ t: 'cbat', i, ops })).then(() => undefined)

  function collectionHandle(name: string): CollectionHandle {
    const def = c.collections?.[name]
    if (!def) throw new SuperLineError('NOT_FOUND', `Collection not declared: ${name}`)
    if (isCrdtCollection(def)) throw new SuperLineError('NOT_FOUND', `Collection ${name} is a CRDT document collection — use collection(n).open(id)`) // routed away by collectionDispatch; narrows def to LWW
    const key = def.key
    const idOf = (row: unknown): string => {
      const v = (row as Record<string, unknown>)[key]
      if (typeof v !== 'string') throw new SuperLineError('VALIDATION', `Collection ${name} row is missing string key '${key}'`)
      return v
    }
    const handle: CollectionHandle = {
      subscribe(query = {}) {
        const subId = nextSubId++
        const sub: LiveSub = {
          n: name,
          subId,
          query,
          key,
          map: new Map(),
          view: [],
          listeners: new Set(),
          ready: deferred(),
          settled: false,
          pending: [],
        }
        collectionSubs.set(subId, sub)
        let set = collectionSubsByName.get(name)
        if (!set) collectionSubsByName.set(name, (set = new Set()))
        set.add(sub)
        sendCollectionSub(sub)
        return {
          rows: () => sub.view,
          subscribe: (cb) => {
            sub.listeners.add(cb)
            return () => sub.listeners.delete(cb)
          },
          ready: sub.ready.promise,
          close: () => {
            collectionSubs.delete(subId)
            collectionSubsByName.get(name)?.delete(sub)
            sendFrame({ t: 'cuns', n: name, s: subId })
          },
        }
      },
      async query(query?: CollectionQuery) {
        const sub = handle.subscribe(query)
        try {
          await sub.ready
          return [...sub.rows()] // a detached copy — the live view array dies with the sub
        } finally {
          sub.close()
        }
      },
      insert: (row) => sendBatch([{ op: 'insert', n: name, id: idOf(row), d: row }]),
      update: (row) => sendBatch([{ op: 'update', n: name, id: idOf(row), d: row }]),
      delete: (id) => sendBatch([{ op: 'delete', n: name, id }]),
      batch: (ops) =>
        sendBatch(
          ops.map((o) => (o.type === 'delete' ? { op: 'delete', n: name, id: o.id } : { op: o.type, n: name, id: idOf(o.row), d: o.row })),
        ),
    }
    return handle
  }

  connect()

  const base = {
    role,
    on(event: string, handler: (data: unknown) => void): () => void {
      let set = listeners.get(event)
      if (!set) {
        set = new Set()
        listeners.set(event, set)
      }
      set.add(handler)
      return () => {
        const current = listeners.get(event)
        if (!current) return
        current.delete(handler)
        if (current.size === 0) listeners.delete(event)
      }
    },
    subscribe,
    collection: collectionDispatch,
    implement(handlers: Record<string, (input: unknown) => unknown>): void {
      for (const [name, handler] of Object.entries(handlers)) {
        if (handler) registerServerHandler(name, handler) // throws on a collision (plugin or a prior implement)
      }
    },
    close(): void {
      ended ??= new SuperLineError('DISCONNECTED', 'Client closed')
      stopKeepalive()
      if (reconnectTimer) clearTimeout(reconnectTimer)
      rawConn?.close()
      rejectWaiting(ended)
      for (const dispose of disposers.splice(0)) {
        try {
          dispose()
        } catch (err) {
          routeError(err, 'tap')
        }
      }
    },
    onReconnect(cb: () => void): () => void {
      reconnectListeners.add(cb)
      return () => void reconnectListeners.delete(cb)
    },
    get connected(): boolean {
      return rawConn?.writable ?? false
    },
    env: {
      get current(): unknown {
        return envCurrent
      },
      ready: envReady.promise,
      subscribe(cb: (env: unknown) => void): () => void {
        envListeners.add(cb)
        return () => void envListeners.delete(cb)
      },
    },
  }

  return new Proxy(base, {
    get(target, prop, receiver) {
      if (prop in target) return Reflect.get(target, prop, receiver)
      if (typeof prop !== 'string' || prop === 'then') return undefined
      return (input: unknown, callOpts?: CallOptions) => call(prop, input, callOpts)
    },
  }) as unknown as SuperLineClient<C, R>
}
