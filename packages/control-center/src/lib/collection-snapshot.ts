import { eq } from '@super-line/core'
import type { CollectionInfo, CollectionQuery, InspectorEvent } from '@super-line/core'
import type { InspectorClient } from './inspector-client'
import { messageOf } from './utils'
import { rowId, type Row } from './collection-fields'

export const PAGE_SIZE = 100
const NOTIFY_MS = 250
/** Changed rows are counted up to here. */
export const TRACKED_CHANGES = 10_000

/** The id of the row or document an inspector event says has changed, if it is in this collection. */
export function changedRowId(event: InspectorEvent, collection: string): string | undefined {
  if (event.type !== 'collection.change' && event.type !== 'crdt.change' && event.type !== 'crdt.delete') return undefined
  return event.n === collection ? event.id : undefined
}

/** Rows as they were at `asOf`. They never change on their own: `changed` says what moved on since. */
export interface CollectionSnapshot {
  rows: Row[]
  /** The server has rows after these. */
  more: boolean
  asOf: number | null
  /** Rows of the whole collection, loaded or not, that changed after `asOf`. */
  changed: ReadonlySet<string>
  loading: boolean
  error: string | null
}

export const EMPTY_SNAPSHOT: CollectionSnapshot = {
  rows: [],
  more: false,
  asOf: null,
  changed: new Set(),
  loading: true,
  error: null,
}

export interface OpenSnapshot {
  /** Read the same number of rows again. */
  reload: () => void
  loadMore: () => void
  close: () => void
}

/**
 * Read one page of a collection and count what changes after it. Only the answer to the latest request is used,
 * and none after `close`, so an answer never lands in a table that has moved on to another query.
 */
export function openSnapshot(
  client: InspectorClient,
  info: Pick<CollectionInfo, 'name' | 'key'>,
  /** Called for each full read, so a window such as "within the last hour" ends at the time of that read. */
  buildQuery: () => CollectionQuery,
  onSnapshot: (snapshot: CollectionSnapshot) => void,
  /** What was read before the inspector reconnected. It stays until a new read succeeds. */
  previous = EMPTY_SNAPSHOT,
): OpenSnapshot {
  let snapshot = previous
  let query: CollectionQuery = {}
  let latestRequest = 0
  let closed = false
  let hasRead = false
  let changed = new Set(previous.changed)
  let changedSinceRequest = new Set<string>()
  let notifyTimer: ReturnType<typeof setTimeout> | undefined

  const publish = (patch: Partial<CollectionSnapshot>): void => {
    snapshot = { ...snapshot, ...patch }
    onSnapshot(snapshot)
  }

  const request = (offset: number, count: number, onRows: (rows: Row[]) => void): void => {
    const requestNumber = ++latestRequest
    const isCurrent = (): boolean => !closed && requestNumber === latestRequest
    publish({ loading: true, error: null })
    client.queryCollection(info.name, { ...query, offset, limit: count + 1 }).then(
      (rows) => {
        if (!isCurrent()) return
        onRows((rows as Row[]).slice(0, count))
        publish({ more: rows.length > count, loading: false })
      },
      (error: unknown) => {
        if (isCurrent()) publish({ loading: false, error: messageOf(error) })
      },
    )
  }

  const read = (count: number): void => {
    const asOf = Date.now()
    query = buildQuery()
    changedSinceRequest = new Set()
    request(0, count, (rows) => {
      hasRead = true
      changed = new Set(changedSinceRequest)
      snapshot = { ...snapshot, rows, asOf, changed: new Set(changed) }
    })
  }

  const offEvent = client.onEvent(({ event }) => {
    const id = changedRowId(event, info.name)
    if (id === undefined) return
    if (changedSinceRequest.size < TRACKED_CHANGES) changedSinceRequest.add(id)
    if (changed.has(id) || changed.size >= TRACKED_CHANGES) return
    changed.add(id)
    notifyTimer ??= setTimeout(() => {
      notifyTimer = undefined
      publish({ changed: new Set(changed) })
    }, NOTIFY_MS)
  })
  const reload = (): void => read(Math.max(PAGE_SIZE, snapshot.rows.length))
  reload()

  return {
    reload,
    loadMore: () => {
      const { rows } = snapshot
      // a changed collection has moved its offsets, so the next page alone could repeat or skip rows
      if (!hasRead || changed.size > 0) return read(rows.length + PAGE_SIZE)
      const loadedIds = new Set(rows.map((row) => rowId(row, info.key)))
      request(rows.length, PAGE_SIZE, (page) => {
        const added = page.filter((row) => {
          const id = rowId(row, info.key)
          return id === undefined || !loadedIds.has(id)
        })
        snapshot = { ...snapshot, rows: [...rows, ...added] }
      })
    },
    close: () => {
      closed = true
      clearTimeout(notifyTimer)
      offEvent()
    },
  }
}

export interface RowState {
  /** Null when the collection has no such row. */
  row: Row | null
  loading: boolean
  error: string | null
}

const DOCUMENT_MATCHES = 100

/** Follow one row: read it, and again each time the server reports that it changed. */
export function watchRow(
  client: InspectorClient,
  info: Pick<CollectionInfo, 'name' | 'key' | 'crdt'>,
  id: string,
  onState: (state: RowState) => void,
): () => void {
  let state: RowState = { row: null, loading: true, error: null }
  let latestRequest = 0
  let closed = false
  let readTimer: ReturnType<typeof setTimeout> | undefined
  const publish = (next: RowState): void => {
    state = next
    onState(state)
  }

  const read = (): void => {
    const requestNumber = ++latestRequest
    const isCurrent = (): boolean => !closed && requestNumber === latestRequest
    // the inspector matches documents by a part of their id, so other ids that contain this one come back too
    const limit = info.crdt ? DOCUMENT_MATCHES : 1
    client.queryCollection(info.name, { filter: eq(info.key, id), limit }).then(
      (rows) => {
        if (!isCurrent()) return
        const found = info.crdt ? (rows as Row[]).find((row) => row[info.key] === id) : (rows as Row[])[0]
        if (!found && info.crdt && rows.length === limit) {
          publish({ row: null, loading: false, error: `more than ${limit} document ids contain ${id}` })
        } else publish({ row: found ?? null, loading: false, error: null })
      },
      (error: unknown) => {
        if (isCurrent()) publish({ ...state, loading: false, error: messageOf(error) })
      },
    )
  }

  const offEvent = client.onEvent(({ event }) => {
    if (changedRowId(event, info.name) !== id) return
    readTimer ??= setTimeout(() => {
      readTimer = undefined
      read()
    }, NOTIFY_MS)
  })
  publish(state)
  read()
  return () => {
    closed = true
    clearTimeout(readTimer)
    offEvent()
  }
}
