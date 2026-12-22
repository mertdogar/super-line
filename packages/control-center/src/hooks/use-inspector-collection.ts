import { useCallback, useEffect, useState } from 'react'
import type { CollectionQuery } from '@super-line/core'
import type { LiveRowSet } from '@super-line/client'
import type { InspectorClient } from '@/lib/inspector-client'
import { messageOf } from '../lib/utils'

export interface CollectionState<Row> {
  rows: Row[]
  /** No answer yet, so empty `rows` say nothing about the collection. */
  loading: boolean
  error: string | null
}

const LOADING: CollectionState<never> = { rows: [], loading: true, error: null }

/**
 * Follow a collection for as long as the inspector is connected. A live row set does not outlive its
 * socket, so each reopen subscribes again; a drop reports nothing, and the last rows stand until the next answer.
 */
export function watchCollection<Row>(
  client: InspectorClient,
  collection: string,
  query: CollectionQuery,
  onState: (state: CollectionState<Row>) => void,
): () => void {
  let current: LiveRowSet | undefined
  const closeCurrent = (): void => {
    current?.close()
    current = undefined
  }
  const offStatus = client.onStatus((status) => {
    closeCurrent()
    if (status !== 'open') return
    const rowSet = client.subscribeCollection(collection, query)
    current = rowSet
    const publish = (): void => onState({ rows: rowSet.rows() as Row[], loading: false, error: null })
    rowSet.ready.then(
      () => {
        if (current !== rowSet) return
        rowSet.subscribe(publish)
        publish()
      },
      (error: unknown) => {
        if (current !== rowSet) return
        closeCurrent()
        onState({ rows: [], loading: false, error: messageOf(error) })
      },
    )
  })
  return () => {
    offStatus()
    closeCurrent()
  }
}

export function useInspectorCollection<Row = unknown>(
  client: InspectorClient | null,
  collection: string,
  query?: CollectionQuery,
): CollectionState<Row> & { retry: () => void } {
  const queryKey = JSON.stringify(query ?? {})
  const [state, setState] = useState<CollectionState<Row>>(LOADING)
  const [attempt, setAttempt] = useState(0)

  useEffect(() => setState(LOADING), [collection, queryKey, attempt])
  useEffect(() => {
    if (!client) return
    return watchCollection<Row>(client, collection, JSON.parse(queryKey) as CollectionQuery, setState)
  }, [client, collection, queryKey, attempt])

  const retry = useCallback(() => setAttempt((previous) => previous + 1), [])
  return { ...state, retry }
}
