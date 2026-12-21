import type { ConnDescriptor, InspectorEnvelope, InspectorEvent } from '@super-line/core'
import { isErrorEvent } from './events'

export const RATE_WINDOW_MS = 10_000
export const ERROR_WINDOW_MS = 60_000
export const ACTIVE_WINDOW_MS = 3_000

/** What the cluster did recently, read off the live feed. */
export interface Traffic {
  /** Per node that emitted something in the windows above. */
  servers: ReadonlyMap<string, { eventsPerSecond: number; errors: number }>
  /** Connections that carried an event within {@link ACTIVE_WINDOW_MS}. */
  activeConnections: ReadonlySet<string>
  /** Nodes that exchanged an event with the bus within {@link ACTIVE_WINDOW_MS}. */
  activeServers: ReadonlySet<string>
}

/** The connection or, for an event sent to a user, the user the event names. */
function endpointOf(event: InspectorEvent): string | undefined {
  if (event.type === 'connect') return event.descriptor.id
  if ('connId' in event) return event.connId
  return 'target' in event ? event.target : undefined
}

/**
 * Only what an event proves counts as movement: a publish names no subscriber and a row change no receiver, so
 * they move no connection.
 */
export function trafficOf(
  feed: readonly InspectorEnvelope[],
  connections: readonly ConnDescriptor[],
  now: number,
): Traffic {
  const counts = new Map<string, { events: number; errors: number }>()
  const activeConnections = new Set<string>()
  const activeServers = new Set<string>()
  const nodeOf = new Map(connections.map(({ id, nodeId }) => [id, nodeId]))

  for (const { event, ts, originNodeId } of feed) {
    const age = now - ts
    const isRecent = age < RATE_WINDOW_MS
    const isRecentError = age < ERROR_WINDOW_MS && isErrorEvent(event)
    if (isRecent || isRecentError) {
      const count = counts.get(originNodeId) ?? { events: 0, errors: 0 }
      if (isRecent) count.events++
      if (isRecentError) count.errors++
      counts.set(originNodeId, count)
    }
    if (age >= ACTIVE_WINDOW_MS) continue

    const endpoint = endpointOf(event)
    if (endpoint && nodeOf.has(endpoint)) {
      activeConnections.add(endpoint)
      const holder = nodeOf.get(endpoint)!
      if (holder !== originNodeId) activeServers.add(holder).add(originNodeId)
    } else if (event.type === 'msg.event') {
      for (const { id, nodeId, userId } of connections) {
        if (userId !== event.target) continue
        activeConnections.add(id)
        activeServers.add(nodeId).add(originNodeId)
      }
    } else if (event.type === 'msg.broadcast') {
      activeServers.add(originNodeId)
      for (const { id, nodeId, rooms } of connections) {
        if (!rooms.includes(event.room)) continue
        activeConnections.add(id)
        activeServers.add(nodeId)
      }
    } else if (event.type === 'msg.publish') {
      activeServers.add(originNodeId)
    }
  }

  return {
    servers: new Map(
      [...counts].map(([id, { events, errors }]) => [
        id,
        { eventsPerSecond: events / (RATE_WINDOW_MS / 1000), errors },
      ]),
    ),
    activeConnections,
    activeServers,
  }
}

const sameSet = (first: ReadonlySet<string>, second: ReadonlySet<string>): boolean =>
  first.size === second.size && [...first].every((value) => second.has(value))

export function sameTraffic(first: Traffic, second: Traffic): boolean {
  return (
    first.servers.size === second.servers.size &&
    [...first.servers].every(([id, { eventsPerSecond, errors }]) => {
      const other = second.servers.get(id)
      return other?.eventsPerSecond === eventsPerSecond && other.errors === errors
    }) &&
    sameSet(first.activeConnections, second.activeConnections) &&
    sameSet(first.activeServers, second.activeServers)
  )
}

/** `2.5`, `12`, `1.2k`. */
export function formatRate(perSecond: number): string {
  const short = (value: number): string => String(value < 10 ? Math.round(value * 10) / 10 : Math.round(value))
  return perSecond < 999.5 ? short(perSecond) : `${short(perSecond / 1000)}k`
}
