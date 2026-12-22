import {
  andFilters,
  countValues,
  excludesOn,
  isCrdtCollection,
  matchesFilter,
  orderValueCounts,
  orFilters,
  SuperLineError,
  validate,
  type CBatchFrame,
  type CChangeFrame,
  type CollectionQuery,
  type CollectionStore,
  type CSubFrame,
  type CUnsubFrame,
  type Expr,
  type ResolvedRowOp,
  type RowCondition,
  type RowChange,
  type ValueCount,
} from '@super-line/core'
import type {
  CollectionConn,
  CollectionHost,
  CollectionRuntimeConfig,
  CollectionPolicy,
  ServerCollectionHandle,
  ServerCollectionOp,
  ServerRowCondition,
  WriteOp,
} from './types.js'
import { REPLAY_BASE } from '../snapshot.js'

/** The store's own count, else the length of a snapshot. */
export async function countRows(store: CollectionStore, n: string, filter: Expr | undefined): Promise<number> {
  return store.count ? store.count(n, filter) : (await store.snapshot(n, { filter })).length
}

/** The store's own grouping, else `countValues` over a snapshot. */
export async function countRowsBy(store: CollectionStore, n: string, field: string, filter: Expr | undefined): Promise<ValueCount[]> {
  return store.countBy ? store.countBy(n, field, filter) : countValues(await store.snapshot(n, { filter }), field)
}

/** Fixed cluster channel carrying relayed row batches (compared by `===`, not a prefix). */
export const COLL_CHANNEL = 'cbatch'
/** Origin stamped on server co-writes, distinct from any client writer id. */
export const SERVER_ORIGIN = 'server'

/** The envelope a relayed batch travels in. `nd` is stamped by the Cluster, not by this module. */
export interface CollRelay {
  ops: ResolvedRowOp[]
  origin: string
}

// Structural equality over row values, blind to key order (backends rebuild rows in their own order). Anything
// but a plain object or array counts as different, so a value this can't judge still goes out.
function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (!isPlain(a) || !isPlain(b) || Array.isArray(a) !== Array.isArray(b)) return false
  const keys = Object.keys(a)
  if (keys.length !== Object.keys(b).length) return false
  return keys.every((k) => Object.hasOwn(b, k) && sameValue(a[k], b[k]))
}

function isPlain(v: unknown): v is Record<string, unknown> {
  if (typeof v !== 'object' || v === null) return false
  const proto = Object.getPrototypeOf(v)
  return proto === Object.prototype || proto === Array.prototype || proto === null
}

type ConnCollState = {
  subs: Map<string, Map<number, CollectionQuery>>
  policy: Map<string, Expr | undefined>
}

export interface RowCollections {
  onSub(conn: CollectionConn, frame: CSubFrame): Promise<void>
  onUnsub(conn: CollectionConn, frame: CUnsubFrame): void
  onBatch(conn: CollectionConn, frame: CBatchFrame): Promise<void>
  onRelay(payload: string | Uint8Array): void
  detach(conn: CollectionConn): void
  handle(name: string): ServerCollectionHandle
  batch(ops: ServerCollectionOp[]): Promise<void>
  conditionalBatch(conditions: ServerRowCondition[], ops: ServerCollectionOp[]): Promise<boolean>
  readonly coordination?: 'local' | 'cluster'
  /** True when this node must subscribe to {@link COLL_CHANNEL} (a relay backend fans batches over the Adapter). */
  readonly isRelay: boolean
}

/**
 * Typed rows (ADR-0006). Routing is FILTER-based: each row change is evaluated against every subscribed
 * connection's effective visibility (policy read-filter ∧ the OR of its subscription filters), so the server
 * keeps only predicates per connection — never per-row membership. The CLIENT re-filters per subscription.
 * Writes are atomic batches; under relay the whole batch fans as ONE adapter message and re-applies on each
 * node, which then routes to its own local subscribers.
 *
 * Local delivery is **at the source**: `store.apply` fires `onChange` on the writing node, which routes
 * immediately — so the looped-back copy is dropped (`msg.own`). This is the opposite of the CRDT family, which
 * delivers on receipt. Neither is wrong; see the {@link Cluster} docs.
 */
export function createRowCollections(config: CollectionRuntimeConfig, host: CollectionHost): RowCollections {
  const { store, defs, policies, checkReferences } = config
  const isRelay = store?.clustering === 'relay'

  // collection name → conns with ≥1 live subscription (the routing index)
  const subscribers = new Map<string, Set<CollectionConn>>()
  // per-conn: subscription filters + cached policy read-filter
  const connState = new Map<CollectionConn, ConnCollState>()
  // true while applying a relayed batch, so `route` doesn't tap a change its writing node already tapped. Sound
  // only because a relay backend fires onChange before `apply` returns — see RelayCollectionStore.apply.
  let relaying = false

  const policyOf = (n: string): CollectionPolicy<unknown, unknown> | undefined =>
    policies[n] as CollectionPolicy<unknown, unknown> | undefined

  const stateOf = (conn: CollectionConn): ConnCollState => {
    let s = connState.get(conn)
    if (!s) connState.set(conn, (s = { subs: new Map(), policy: new Map() }))
    return s
  }

  const principalOf = (conn: CollectionConn): string => conn.principal ?? conn.id

  function detach(conn: CollectionConn): void {
    connState.delete(conn)
    for (const set of subscribers.values()) set.delete(conn)
  }

  async function onSub(conn: CollectionConn, frame: CSubFrame): Promise<void> {
    if (!store || !defs[frame.n]) {
      conn.send({ t: 'err', i: frame.i, code: 'NOT_FOUND', m: `Unknown collection: ${frame.n}` })
      return
    }
    await host.dispatch(
      conn,
      frame.i,
      { kind: 'subscribe', name: `collection:${frame.n}`, conn },
      async () => {
        const policy = policyOf(frame.n)
        if (!policy?.read) throw new SuperLineError('FORBIDDEN', `Read denied: ${frame.n}`) // deny-by-default
        const policyFilter = await policy.read(principalOf(conn), conn.ctx)
        const eff = andFilters(policyFilter, frame.q.filter)
        // Register BEFORE the snapshot read: a write committing while the snapshot query runs must
        // fan out as a live `cchg` — registering after the read put such a write in NEITHER the
        // snapshot NOR the feed (a permanently lost row; the auto-join-on-connect race). The client
        // buffers pre-snapshot changes and replays them after seeding, so cchg-before-res is safe.
        const state = stateOf(conn)
        let subs = state.subs.get(frame.n)
        if (!subs) state.subs.set(frame.n, (subs = new Map()))
        subs.set(frame.s, frame.q)
        state.policy.set(frame.n, policyFilter) // principal-derived; refreshed each (re)subscribe (staleness caveat)
        let set = subscribers.get(frame.n)
        if (!set) subscribers.set(frame.n, (set = new Set()))
        set.add(conn)
        let rows: unknown[] = []
        try {
          // a hibernation replay's reply is muted and the client's rows are still current, so skip the read
          if (frame.i < REPLAY_BASE) rows = await store.snapshot(frame.n, { ...frame.q, filter: eff })
        } catch (e) {
          subs.delete(frame.s) // failed subscribe must not leave a live registration behind
          if (subs.size === 0) {
            state.subs.delete(frame.n)
            set.delete(conn)
          }
          throw e
        }
        host.tap(() => ({
          type: 'collection.sub',
          connId: conn.id,
          role: conn.role,
          n: frame.n,
          sid: frame.s,
          query: frame.q,
          ok: true,
          count: rows.length,
        }))
        conn.send({ t: 'res', i: frame.i, d: rows }) // initial snapshot
      },
      (error) =>
        host.tap(() => ({
          type: 'collection.sub',
          connId: conn.id,
          role: conn.role,
          n: frame.n,
          sid: frame.s,
          query: frame.q,
          ok: false,
          error,
        })),
    )
  }

  function onUnsub(conn: CollectionConn, frame: CUnsubFrame): void {
    const state = connState.get(conn)
    const subs = state?.subs.get(frame.n)
    if (!state || !subs) return
    subs.delete(frame.s)
    host.tap(() => ({ type: 'collection.unsub', connId: conn.id, n: frame.n, sid: frame.s }))
    if (subs.size === 0) {
      state.subs.delete(frame.n)
      state.policy.delete(frame.n)
      subscribers.get(frame.n)?.delete(conn)
    }
  }

  // Validate + policy-guard every op against the current state. Throws to abort the whole batch (nothing applied).
  async function resolveOps(ops: CBatchFrame['ops'], principal: string, ctx: unknown): Promise<ResolvedRowOp[]> {
    if (!store) throw new SuperLineError('NOT_FOUND', 'No collection backend configured')
    const out: ResolvedRowOp[] = []
    for (const op of ops) {
      const def = defs[op.n]
      if (!def) throw new SuperLineError('NOT_FOUND', `Unknown collection: ${op.n}`)
      if (isCrdtCollection(def))
        throw new SuperLineError(
          'NOT_FOUND',
          `Collection ${op.n} is a CRDT document collection — use collection(n).open(id), not a row batch`,
        )
      const policy = policyOf(op.n)
      if (!policy?.write) throw new SuperLineError('FORBIDDEN', `Write denied: ${op.n}`) // deny-by-default
      const prev = await store.read(op.n, op.id)
      if (op.op === 'delete') {
        if (!(await policy.write(principal, 'delete', undefined, prev, ctx)))
          throw new SuperLineError('FORBIDDEN', `Write denied: ${op.n}/${op.id}`)
        out.push({ op: 'delete', n: op.n, id: op.id })
        continue
      }
      const row = await validate(def.schema, op.d)
      const key = (row as Record<string, unknown>)[def.key]
      if (typeof key !== 'string')
        throw new SuperLineError('VALIDATION', `Collection ${op.n} row is missing string key '${def.key}'`)
      if (key !== op.id) throw new SuperLineError('VALIDATION', `Row key '${key}' does not match op id '${op.id}'`)
      if (checkReferences && def.references) {
        for (const [field, refCollection] of Object.entries(def.references)) {
          const ref = (row as Record<string, unknown>)[field]
          if (ref === undefined || ref === null) continue // an absent/null FK is "no reference"
          if ((await store.read(refCollection, String(ref))) === undefined)
            throw new SuperLineError(
              'VALIDATION',
              `Dangling reference: ${op.n}.${field} → ${refCollection}/${String(ref)} does not exist`,
            )
        }
      }
      const kind: WriteOp = op.op
      if (!(await policy.write(principal, kind, row, prev, ctx)))
        throw new SuperLineError('FORBIDDEN', `Write denied: ${op.n}/${op.id}`)
      out.push({ op: kind, n: op.n, id: op.id, row })
    }
    return out
  }

  // `relaying` is restored, not cleared: a change callback may write while a relayed batch is still applying.
  function applyOps(rowStore: CollectionStore, { ops, origin }: CollRelay, relayed: boolean): ReturnType<CollectionStore['apply']> {
    const outer = relaying
    relaying = relayed
    try {
      return rowStore.apply(ops, origin)
    } finally {
      relaying = outer
    }
  }

  // Apply a resolved batch atomically, fan out locally (via onChange → route), and — under relay — publish the
  // whole batch to other nodes. Shared by client batches and server co-writes.
  // ponytail: the guard reads `prev` in resolveOps then applies here; the backend's synchronous apply is the
  // real serialization point, so a TOCTOU only affects guards that read prev, and durable backends will wrap
  // resolve+apply in one transaction later.
  async function commit(ops: ResolvedRowOp[], origin: string, relay: boolean): Promise<void> {
    if (ops.length === 0 || !store) return
    await applyOps(store, { ops, origin }, false)
    if (relay && isRelay) host.cluster.broadcast(COLL_CHANNEL, { ops, origin } satisfies CollRelay)
  }

  async function resolveServerOps(ops: ServerCollectionOp[]): Promise<ResolvedRowOp[]> {
    const resolved: ResolvedRowOp[] = []
    for (const op of ops) {
      const def = defs[op.collection]
      if (!def || isCrdtCollection(def)) throw new SuperLineError('NOT_FOUND', `Collection not declared: ${op.collection}`)
      if (op.op === 'delete') {
        resolved.push({ op: 'delete', n: op.collection, id: op.id })
        continue
      }
      const row = await validate(def.schema, op.row)
      const id = (row as Record<string, unknown>)[def.key]
      if (typeof id !== 'string')
        throw new SuperLineError('VALIDATION', `Collection ${op.collection} row is missing string key '${def.key}'`)
      resolved.push({ op: op.op, n: op.collection, id, row })
    }
    return resolved
  }

  async function serverBatch(ops: ServerCollectionOp[]): Promise<void> {
    await commit(await resolveServerOps(ops), SERVER_ORIGIN, true)
  }

  async function conditionalBatch(conditions: ServerRowCondition[], ops: ServerCollectionOp[]): Promise<boolean> {
    if (!store) throw new SuperLineError('NOT_FOUND', 'No collection backend configured')
    const resolvedConditions: RowCondition[] = conditions.map(({ collection, id, filter }) => {
      const def = defs[collection]
      if (!def || isCrdtCollection(def)) throw new SuperLineError('NOT_FOUND', `Collection not declared: ${collection}`)
      return { n: collection, id, filter }
    })
    const resolved = await resolveServerOps(ops)
    const applied = await store.conditionalApply(resolvedConditions, resolved, SERVER_ORIGIN)
    if (applied && isRelay) host.cluster.broadcast(COLL_CHANNEL, { ops: resolved, origin: SERVER_ORIGIN } satisfies CollRelay)
    return applied
  }

  async function onBatch(conn: CollectionConn, frame: CBatchFrame): Promise<void> {
    if (!store) {
      conn.send({ t: 'err', i: frame.i, code: 'NOT_FOUND', m: 'No collection backend configured' })
      return
    }
    await host.dispatch(
      conn,
      frame.i,
      { kind: 'request', name: 'collection:batch', conn },
      async () => {
        const principal = principalOf(conn)
        const resolved = await resolveOps(frame.ops, principal, conn.ctx)
        await commit(resolved, principal, true)
        host.tap(() => ({ type: 'collection.write', connId: conn.id, role: conn.role, ops: frame.ops, ok: true }))
        conn.send({ t: 'res', i: frame.i, d: null })
      },
      (error) =>
        host.tap(() => ({ type: 'collection.write', connId: conn.id, role: conn.role, ops: frame.ops, ok: false, error })),
    )
  }

  // The single fan-out source: route one applied row change to local subscribers whose effective filter admits
  // it (pre-op OR post-op — so a row that leaves a filter on update is delivered too, and the client removes it).
  function route(change: RowChange): void {
    if (change.k === 'update' && sameValue(change.prev, change.next)) return // nothing changed, so nothing to send
    if (!relaying)
      host.tap(() => ({
        type: 'collection.change',
        n: change.n,
        op: change.k,
        id: change.id,
        origin: change.origin,
        row: change.next,
      }))
    const targets = subscribers.get(change.n)
    if (!targets || targets.size === 0) return
    const fixed = store?.fixedFields?.(change.n) ?? []
    for (const conn of targets) {
      try {
        routeTo(conn, change, fixed)
      } catch (error) {
        // a client's filter is unvalidated, so it can throw here: that is its problem, not the writer's
        host.reportError(error, `collection:${change.n}`, conn)
      }
    }
  }

  function routeTo(conn: CollectionConn, change: RowChange, fixed: readonly string[]): void {
    const state = connState.get(conn)
    const subs = state?.subs.get(change.n)
    if (!state || !subs || subs.size === 0) return
    const eff = andFilters(state.policy.get(change.n), orFilters([...subs.values()].map((q) => q.filter)))
    const inPrev = change.prev !== undefined && matchesFilter(eff, change.prev)
    const inNext = change.next !== undefined && matchesFilter(eff, change.next)
    if (inPrev || inNext) {
      conn.send({ t: 'cchg', n: change.n, k: change.k, id: change.id, d: change.next } satisfies CChangeFrame)
    } else if (change.k !== 'insert' && change.prev === undefined) {
      // A `self` backend surfaces deletes and updates via its feed WITHOUT the prior row, so this subscriber may
      // hold it: a delete, or an update that left its filter. Send it data-less to every subscriber (the row
      // would leak past the filter) and let the client remove-if-present. Relay changes always carry `prev`. A
      // filter that rules the row out on fields fixed for its key never matched any version of it: skip.
      if (change.next !== undefined && excludesOn(eff, change.next, fixed)) return
      conn.send({ t: 'cchg', n: change.n, k: 'delete', id: change.id } satisfies CChangeFrame)
    }
  }

  function onRelay(payload: string | Uint8Array): void {
    const msg = host.cluster.receive(payload)
    if (!msg) return
    if (msg.own) return // deliver-at-source: our own publish looped back; already applied + routed locally
    if (!store || !isRelay) return
    const env = msg.data as CollRelay
    try {
      // relay backends apply synchronously (see CollectionStore.apply) — an async one would escape this catch
      void applyOps(store, env, true) // → onChange → route (this node's local conns)
    } catch {
      // insert-conflict / not-found from a cross-node race — drop; it converges on the next write.
      // ponytail: LWW-merge-on-conflict for concurrent same-id inserts is a phase-2 multi-node hardening.
    }
  }

  // Server co-writes: schema-validated, policy-free (server-authoritative), fan out + relay like a client batch.
  function handle(name: string): ServerCollectionHandle {
    if (!store) throw new SuperLineError('NOT_FOUND', 'No collection backend configured')
    const def = defs[name]
    // the runtime dispatches by family before calling here, so this only narrows the union for the compiler
    if (!def || isCrdtCollection(def)) throw new SuperLineError('NOT_FOUND', `Collection not declared: ${name}`)
    const resolve = async (row: unknown): Promise<{ id: string; row: unknown }> => {
      const v = await validate(def.schema, row)
      const key = (v as Record<string, unknown>)[def.key]
      if (typeof key !== 'string')
        throw new SuperLineError('VALIDATION', `Collection ${name} row is missing string key '${def.key}'`)
      return { id: key, row: v }
    }
    return {
      async insert(row) {
        const { id, row: v } = await resolve(row)
        await commit([{ op: 'insert', n: name, id, row: v }], SERVER_ORIGIN, true)
      },
      async update(row) {
        const { id, row: v } = await resolve(row)
        await commit([{ op: 'update', n: name, id, row: v }], SERVER_ORIGIN, true)
      },
      async delete(id) {
        await commit([{ op: 'delete', n: name, id }], SERVER_ORIGIN, true)
      },
      read(id) {
        return Promise.resolve(store.read(name, id))
      },
      snapshot(query) {
        return Promise.resolve(store.snapshot(name, query ?? {}))
      },
      count(filter) {
        return countRows(store, name, filter)
      },
      async countBy(field, filter, opts) {
        return orderValueCounts(await countRowsBy(store, name, field, filter), opts)
      },
      ...(store.rowMeta ? { rowMeta: (ids: string[]) => Promise.resolve(store.rowMeta!(name, ids)) } : {}),
    }
  }

  if (store) store.onChange(route) // one subscription drives all local delivery

  return {
    onSub,
    onUnsub,
    onBatch,
    onRelay,
    detach,
    handle,
    batch: serverBatch,
    conditionalBatch,
    coordination: store?.coordination,
    isRelay,
  }
}
