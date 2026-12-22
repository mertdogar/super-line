import type { InspectorEnvelope } from '@super-line/core'
import { isErrorEvent, requestKey, TIME_WINDOWS } from './events'
import { formatDuration, formatTime } from './time'
import { countArrivals, type ArrivalCounts } from './traffic'

export interface Arrival {
  envelope: InspectorEnvelope
  /** By the clock of this page. `envelope.ts` is by the clock of the node, which can be off. */
  receivedAt: number
}

export interface FeedEntry extends Arrival {
  /** Arrival number, unique for the life of the page. */
  id: number
}

export interface Feed {
  /** Newest first. The last `heldCount` are failures, and their requests, from before `completeSince`. */
  entries: readonly FeedEntry[]
  heldCount: number
  /** How many events ever arrived. */
  received: number
  /** Every event received after this instant is here. */
  completeSince: number
  /** `completeSince` moves forward because older events were dropped, not because the page connected then. */
  trimmed: boolean
  /** What arrived in the last minute, whether or not its entries are still here. */
  counts: ArrivalCounts
}

const FEED_LIMITS = { recent: 5000, held: 1000 }

export const emptyFeed = (now: number): Feed => ({
  entries: [],
  heldCount: 0,
  received: 0,
  completeSince: now,
  trimmed: false,
  counts: [],
})

/** The event stream (re)opened. Rows from before stay, but whatever happened in between was missed. */
export function feedConnected(feed: Feed, now: number): Feed {
  return { ...feed, completeSince: now, trimmed: false }
}

export function appendToFeed(feed: Feed, arrived: readonly Arrival[], limits = FEED_LIMITS): Feed {
  if (arrived.length === 0) return feed
  const recentCount = feed.entries.length - feed.heldCount
  const recent = arrived.map((arrival, index): FeedEntry => ({ ...arrival, id: feed.received + index })).reverse()
  for (let index = 0; index < recentCount; index++) recent.push(feed.entries[index]!)
  const dropped = recent.splice(limits.recent)
  let held = feed.entries.slice(recentCount)
  let { completeSince, trimmed } = feed

  if (dropped.length > 0) {
    const failedRequests = new Set<string | undefined>()
    for (const entries of [recent, dropped])
      for (const { envelope } of entries) if (isErrorEvent(envelope.event)) failedRequests.add(requestKey(envelope.event))
    failedRequests.delete(undefined)
    const kept = dropped.filter(
      ({ envelope }) => isErrorEvent(envelope.event) || failedRequests.has(requestKey(envelope.event)),
    )
    held = [...kept, ...held].slice(0, limits.held)
    const oldest = recent.at(-1)!.receivedAt
    if (oldest >= completeSince) {
      completeSince = oldest
      trimmed = true
    }
  }

  return {
    entries: [...recent, ...held],
    heldCount: held.length,
    received: feed.received + arrived.length,
    completeSince,
    trimmed,
    counts: countArrivals(feed.counts, arrived),
  }
}

/** One line on how far back the feed can be trusted, for `windowMs` as the picked time window. */
export function describeReach(feed: Feed, now: number, windowMs: number | null): string {
  const since = `Every event received since ${formatTime(feed.completeSince)} (${formatDuration(feed.completeSince, now)} ago)`
  const oldestHeld = feed.heldCount > 0 ? feed.entries.at(-1) : undefined
  const parts = [
    feed.trimmed
      ? `${since}. Older ones are dropped${oldestHeld ? `, except errors since ${formatTime(oldestHeld.receivedAt)}` : ''}.`
      : `${since}, when this page last connected.`,
  ]
  if (windowMs !== null && now - feed.completeSince < windowMs) {
    const label = TIME_WINDOWS.find((timeWindow) => timeWindow.ms === windowMs)?.label
    parts.push(`Not yet the full ${label} you picked.`)
  }
  return parts.join(' ')
}
