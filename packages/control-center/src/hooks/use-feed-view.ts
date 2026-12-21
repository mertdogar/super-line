import * as React from 'react'
import type { CollectionInfo } from '@super-line/core'
import type { Cluster } from '@/hooks/use-cluster'
import type { FeedResolver } from '@/lib/events'
import type { Feed } from '@/lib/feed-buffer'
import { collectionSecrets, type CollectionSecrets } from '@/lib/feed-secrets'
import { createFeedResolver, rememberConnections, type KnownConnections } from '@/lib/feed-resolver'
import { LIVE_VIEW, type FeedView } from '@/lib/feed-view'
import type { Directory } from '@/lib/identity'

export interface FeedViewState {
  feed: Feed
  view: FeedView
  onViewChange: (next: FeedView) => void
  resolver: FeedResolver
  secrets: CollectionSecrets
}

/**
 * The parts of the Live feed page that outlive it: the pause with its rows and sort, and the names it has learned.
 * Kept in the shell, so they survive a visit to another view; discarded when the server changes.
 */
export function useFeedView(cluster: Cluster, directory: Directory): FeedViewState {
  const { url, client, feed, connections, topology } = cluster
  const [state, setState] = React.useState<{ url: string; view: FeedView; known: KnownConnections }>({
    url,
    view: LIVE_VIEW,
    known: new Map(),
  })
  if (state.url !== url) setState({ url, view: LIVE_VIEW, known: new Map() })

  // a connection shorter than the refresh interval is only ever seen in its own `connect` event
  const known = React.useMemo(() => {
    const announced = feed.entries.flatMap(({ envelope }) =>
      envelope.event.type === 'connect' ? envelope.event.descriptor : [],
    )
    return rememberConnections(state.known, [...announced, ...connections], directory)
  }, [state.known, feed, connections, directory])
  if (known !== state.known && state.url === url) setState((previous) => ({ ...previous, known }))

  const resolver = React.useMemo(
    () => createFeedResolver({ known, connections, topology, directory }),
    [known, connections, topology, directory],
  )

  const [collections, setCollections] = React.useState<CollectionInfo[] | null>(null)
  React.useEffect(() => {
    setCollections(null)
    let live = true
    client?.listCollections().then(
      (infos) => live && setCollections(infos),
      () => {}, // unknown collections keep their row ids hidden
    )
    return () => {
      live = false
    }
  }, [client])
  const secrets = React.useMemo(() => collectionSecrets(collections), [collections])

  const onViewChange = React.useCallback((view: FeedView) => setState((previous) => ({ ...previous, view })), [])
  return { feed, view: state.view, onViewChange, resolver, secrets }
}
