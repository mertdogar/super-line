import * as React from 'react'
import type { ConnDescriptor, InspectedContract, InspectorEnvelope, NodeStat, NodeView } from '@super-line/core'
import type { InspectorClient, InspectorStatus } from '@/lib/inspector-client'
import { createRefreshScheduler, partsChangedBy, type ClusterPart } from '@/lib/cluster-refresh'

const FEED_LIMIT = 200
// a node that joins without a connection, or dies without closing one, emits no event
const PRESENCE_POLL_MS = 5000

interface ClusterParts {
  topology: NodeStat[]
  connections: ConnDescriptor[]
  node: NodeView | null
  contract: InspectedContract | null
}

export interface Cluster extends ClusterParts {
  /** The endpoint all of this came from. */
  url: string
  /**
   * The client for pages to query with. It has a new identity each time the inspector connects, so an effect
   * that depends on it re-queries after a drop; it stays set while disconnected, so pages keep their rows.
   */
  client: InspectorClient | null
  feed: InspectorEnvelope[]
  /** Something has loaded from this endpoint. */
  loaded: boolean
  /** The data comes from the connection that is open now. False from a drop until the reload lands. */
  current: boolean
  /** When the connection was last lost. */
  lostAt: number | null
  errors: Partial<Record<ClusterPart, string>>
}

const emptyCluster = (url: string): Cluster => ({
  url,
  client: null,
  topology: [],
  connections: [],
  node: null,
  contract: null,
  feed: [],
  loaded: false,
  current: false,
  lostAt: null,
  errors: {},
})

/** Everything the shell knows about the inspected cluster. Kept through a drop, discarded when `url` changes. */
export function useCluster(url: string, client: InspectorClient | null, status: InspectorStatus): Cluster {
  const [cluster, setCluster] = React.useState(() => emptyCluster(url))
  if (cluster.url !== url) setCluster(emptyCluster(url))

  React.useEffect(() => {
    if (!client || status !== 'open') return
    let live = true
    const update = (change: (previous: Cluster) => Partial<Cluster>): void => {
      if (!live) return
      setCluster((previous) => (previous.url === url ? { ...previous, ...change(previous) } : previous))
    }

    const requests: { [Part in ClusterPart]: () => Promise<ClusterParts[Part]> } = {
      topology: client.getTopology,
      connections: client.listConnections,
      node: client.getNode,
      contract: client.getContract,
    }
    const load = (parts: readonly ClusterPart[]): Promise<unknown> =>
      Promise.all(
        parts.map((part) =>
          requests[part]().then(
            (value) =>
              update(({ errors }) => ({ [part]: value, loaded: true, errors: { ...errors, [part]: undefined } })),
            (error: unknown) =>
              update(({ errors }) => ({
                errors: { ...errors, [part]: error instanceof Error ? error.message : String(error) },
              })),
          ),
        ),
      )

    update(() => ({ client: { ...client } }))
    void load(['topology', 'connections', 'node', 'contract']).then(() => update(() => ({ current: true })))

    const scheduler = createRefreshScheduler({ refresh: (parts) => void load(parts) })
    const offEvent = client.onEvent((envelope) => {
      update(({ feed }) => ({ feed: [envelope, ...feed].slice(0, FEED_LIMIT) }))
      scheduler.request(partsChangedBy(envelope.event))
    })
    const poll = setInterval(() => void load(['topology', 'connections']), PRESENCE_POLL_MS)
    return () => {
      update(() => ({ current: false, lostAt: Date.now() }))
      live = false
      offEvent()
      scheduler.dispose()
      clearInterval(poll)
    }
    // `url` is read, not watched: a new url brings a new client, and until then this one is still the old server's
  }, [client, status])

  return cluster
}
