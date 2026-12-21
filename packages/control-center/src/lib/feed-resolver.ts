import type { ConnDescriptor, NodeStat } from '@super-line/core'
import type { FeedResolver } from './events'
import { displayNameOf, shortId, type Directory } from './identity'
import { transportsOf } from './transport'

export interface KnownConnection {
  descriptor: ConnDescriptor
  displayName?: string
}
export type KnownConnections = ReadonlyMap<string, KnownConnection>

const KNOWN_LIMIT = 5000

/**
 * Add what is known now to what was known before. The feed outlives connections, and the directory only holds
 * users who are connected, so without this an old row would lose its name when its user left. Returns `known`
 * itself when there is nothing new.
 */
export function rememberConnections(
  known: KnownConnections,
  descriptors: readonly ConnDescriptor[],
  directory: Directory,
  limit = KNOWN_LIMIT,
): KnownConnections {
  let next: Map<string, KnownConnection> | undefined
  for (const descriptor of descriptors) {
    const before = (next ?? known).get(descriptor.id)
    const displayName = displayNameOf(directory, descriptor.userId) ?? before?.displayName
    if (before && before.displayName === displayName) continue
    next ??= new Map(known)
    next.set(descriptor.id, { descriptor, displayName })
  }
  if (!next) return known
  if (next.size > limit) {
    const current = new Set(descriptors.map((descriptor) => descriptor.id))
    for (const id of next.keys()) {
      if (next.size <= limit) break
      if (!current.has(id)) next.delete(id)
    }
  }
  return next
}

export function createFeedResolver({
  known,
  connections,
  topology,
  directory,
}: {
  known: KnownConnections
  connections: readonly ConnDescriptor[]
  topology: readonly NodeStat[]
  directory: Directory
}): FeedResolver {
  const connected = new Set(connections.map((connection) => connection.id))
  const nodeNames = new Map(connections.map((connection) => [connection.nodeId, connection.nodeName]))
  for (const node of topology) nodeNames.set(node.nodeId, node.nodeName)
  const userNames = new Map<string, string>()
  for (const { descriptor, displayName } of known.values())
    if (descriptor.userId && displayName) userNames.set(descriptor.userId, displayName)
  return {
    conn: (id) => known.get(id)?.descriptor,
    isConnected: (id) => connected.has(id),
    userName: (userId) => displayNameOf(directory, userId) ?? userNames.get(userId),
    nodeName: (nodeId) => nodeNames.get(nodeId) ?? shortId(nodeId),
    roomWires: (room) => transportsOf(connections.filter((connection) => connection.rooms.includes(room))),
  }
}
