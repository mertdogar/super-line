import * as React from 'react'
import type { CollectionInfo, CollectionQuery } from '@super-line/core'
import {
  EMPTY_SNAPSHOT,
  openSnapshot,
  watchRow,
  type CollectionSnapshot,
  type OpenSnapshot,
  type RowState,
} from '@/lib/collection-snapshot'
import type { InspectorClient } from '@/lib/inspector-client'

export interface CollectionSnapshotState extends CollectionSnapshot {
  /** The rows still answer the previous query; the current one has not been answered yet. */
  outdated: boolean
  reload: () => void
  loadMore: () => void
}

/**
 * The rows of one collection for one query. A new `queryKey` reads the first page; a new `client` (the inspector
 * reconnected) reads as many rows as were loaded, because changes during the drop were not seen.
 * Remount it for another collection.
 */
export function useCollectionSnapshot(
  client: InspectorClient | null,
  info: CollectionInfo,
  queryKey: string,
  buildQuery: () => CollectionQuery,
): CollectionSnapshotState {
  const [state, setState] = React.useState({ queryKey, snapshot: EMPTY_SNAPSHOT })
  const openRef = React.useRef<OpenSnapshot | null>(null)
  const latest = React.useRef({ state, buildQuery })
  React.useEffect(() => {
    latest.current = { state, buildQuery }
  })
  const { name, key } = info

  React.useEffect(() => {
    if (!client) return
    const { state: previous } = latest.current
    const isSameQuery = previous.queryKey === queryKey
    const open = openSnapshot(
      client,
      { name, key },
      () => latest.current.buildQuery(),
      (snapshot) =>
        setState((shown) =>
          // until there is an answer, the rows on screen stay, marked as outdated when the query is another one
          snapshot.asOf === null && snapshot.loading ? { ...shown, snapshot: { ...shown.snapshot, loading: true, error: null } } : { queryKey, snapshot },
        ),
      isSameQuery && previous.snapshot.rows.length > 0 ? previous.snapshot.rows.length : undefined,
    )
    openRef.current = open
    return () => {
      open.close()
      openRef.current = null
    }
  }, [client, name, key, queryKey])

  const reload = React.useCallback(() => openRef.current?.reload(), [])
  const loadMore = React.useCallback(() => openRef.current?.loadMore(), [])
  return { ...state.snapshot, outdated: state.queryKey !== queryKey, reload, loadMore }
}

/** One row, kept current. */
export function useCollectionRow(
  client: InspectorClient | null,
  { name, key, crdt }: CollectionInfo,
  id: string,
): RowState & { retry: () => void } {
  const [state, setState] = React.useState<RowState>({ row: null, loading: true, error: null })
  const [attempt, setAttempt] = React.useState(0)
  React.useEffect(() => {
    if (!client) return
    return watchRow(client, { name, key, crdt }, id, setState)
  }, [client, name, key, crdt, id, attempt])
  const retry = React.useCallback(() => setAttempt((previous) => previous + 1), [])
  return { ...state, retry }
}
