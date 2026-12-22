import type { ConnDescriptor } from '@super-line/core'
import { eventConnId, isErrorEvent } from './events'
import type { Arrival, Feed } from './feed-buffer'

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

const COUNT_STEP_MS = 250

interface NodeCount {
  events: number
  errors: number
}
/** Per node, one step of {@link COUNT_STEP_MS} after another, oldest first, for the longest window above. */
export type ArrivalCounts = readonly { from: number; servers: ReadonlyMap<string, NodeCount> }[]

export function countArrivals(counts: ArrivalCounts, arrived: readonly Arrival[]): ArrivalCounts {
  const next = [...counts]
  let step: { from: number; servers: Map<string, NodeCount> } | undefined
  for (const { envelope, receivedAt } of arrived) {
    const from = Math.floor(receivedAt / COUNT_STEP_MS) * COUNT_STEP_MS
    if (step?.from !== from) {
      const last = next.at(-1)
      if (last?.from === from) next.pop()
      step = { from, servers: new Map(last?.from === from ? last.servers : []) }
      next.push(step)
    }
    const { events, errors } = step.servers.get(envelope.originNodeId) ?? { events: 0, errors: 0 }
    step.servers.set(envelope.originNodeId, {
      events: events + 1,
      errors: errors + (isErrorEvent(envelope.event) ? 1 : 0),
    })
  }
  const oldest = (step?.from ?? 0) - ERROR_WINDOW_MS
  return next.filter(({ from }) => from >= oldest)
}

/**
 * Only what an event proves counts as movement: a publish names no subscriber and a row change no receiver, so
 * they move no connection.
 */
export function trafficOf(
  { entries, counts: arrivals }: Pick<Feed, 'entries' | 'counts'>,
  connections: readonly ConnDescriptor[],
  now: number,
): Traffic {
  const counts = new Map<string, NodeCount>()
  for (const { from, servers } of arrivals) {
    if (now - from > ERROR_WINDOW_MS) continue
    for (const [nodeId, { events, errors }] of servers) {
      const count = counts.get(nodeId) ?? { events: 0, errors: 0 }
      if (now - from <= RATE_WINDOW_MS) count.events += events
      count.errors += errors
      if (count.events > 0 || count.errors > 0) counts.set(nodeId, count)
    }
  }

  const activeConnections = new Set<string>()
  const activeServers = new Set<string>()
  const nodeOf = new Map(connections.map(({ id, nodeId }) => [id, nodeId]))
  for (const { envelope, receivedAt } of entries) {
    if (now - receivedAt >= ACTIVE_WINDOW_MS) break
    const { event, originNodeId } = envelope
    const endpoint = eventConnId(event)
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
