import { describe, expect, it } from 'vitest'
import type { InspectorEvent } from '@super-line/core'
import { appendToFeed, describeReach, emptyFeed, feedConnected, type Arrival, type Feed } from '../src/lib/feed-buffer.js'

const arrival = (event: InspectorEvent, receivedAt: number, ts = receivedAt): Arrival => ({
  envelope: { event, ts, originNodeId: 'node-a' },
  receivedAt,
})
const publish = (ts: number): Arrival => arrival({ type: 'msg.publish', topic: `t${ts}`, data: null }, ts)
const request = (ts: number, reqId: number): Arrival =>
  arrival({ type: 'msg.request', connId: 'c1', role: 'user', name: 'send', input: { reqId }, reqId }, ts)
const failure = (ts: number, reqId: number): Arrival =>
  arrival(
    { type: 'msg.response', connId: 'c1', name: 'send', ok: false, error: { code: 'VALIDATION', message: 'no' }, reqId },
    ts,
  )
const times = (feed: Feed): number[] => feed.entries.map((entry) => entry.envelope.ts)

describe('feed buffer', () => {
  const limits = { recent: 3, held: 3 }

  it('keeps events newest first, with ids that never repeat', () => {
    const feed = appendToFeed(appendToFeed(emptyFeed(0), [publish(1), publish(2)], limits), [publish(3)], limits)
    expect(times(feed)).toEqual([3, 2, 1])
    expect(feed.entries.map((entry) => entry.id)).toEqual([2, 1, 0])
    expect(feed.received).toBe(3)
  })

  it('returns the same feed when nothing arrived', () => {
    const feed = emptyFeed(0)
    expect(appendToFeed(feed, [], limits)).toBe(feed)
  })

  it('drops the oldest event past the limit, and says since when it is complete', () => {
    const feed = appendToFeed(emptyFeed(0), [publish(1), publish(2), publish(3), publish(4)], limits)
    expect(times(feed)).toEqual([4, 3, 2])
    expect(feed).toMatchObject({ received: 4, heldCount: 0, completeSince: 2, trimmed: true })
  })

  it('holds a failure and the request that caused it after their neighbours are dropped', () => {
    let feed = appendToFeed(emptyFeed(0), [publish(1), request(2, 1), failure(3, 1), request(4, 2)], limits)
    feed = appendToFeed(feed, [publish(5), publish(6), publish(7)], limits)
    expect(times(feed)).toEqual([7, 6, 5, 3, 2])
    expect(feed.heldCount).toBe(2)
    feed = appendToFeed(feed, [publish(8)], limits)
    expect(times(feed)).toEqual([8, 7, 6, 3, 2])
  })

  it('bounds the held failures too', () => {
    const failures = [1, 2, 3, 4, 5, 6, 7, 8].map((ts) => failure(ts, ts))
    expect(times(appendToFeed(emptyFeed(0), failures, limits))).toEqual([8, 7, 6, 5, 4, 3])
  })

  it('goes by the time of arrival, because every node reports with its own clock', () => {
    const hourBehind = (receivedAt: number): Arrival =>
      arrival({ type: 'msg.publish', topic: 't', data: null }, receivedAt, receivedAt - 3_600_000)
    const feed = appendToFeed(emptyFeed(100), [101, 102, 103, 104].map(hourBehind), limits)
    expect(feed).toMatchObject({ completeSince: 102, trimmed: true })
  })

  it('is complete only since the reconnect after a drop, until the buffer reaches past it', () => {
    let feed = feedConnected(appendToFeed(emptyFeed(0), [publish(1), publish(2)], limits), 10)
    expect(feed).toMatchObject({ completeSince: 10, trimmed: false })
    feed = appendToFeed(feed, [publish(11), publish(12)], limits)
    expect(feed).toMatchObject({ completeSince: 10, trimmed: false })
    feed = appendToFeed(feed, [publish(13), publish(14)], limits)
    expect(feed).toMatchObject({ completeSince: 12, trimmed: true })
  })
})

describe('describeReach', () => {
  const at = Date.UTC(2026, 0, 1, 12)
  const clock = (ms: number): string => new Date(ms).toLocaleTimeString()

  it('says the feed starts at the connection while nothing was dropped', () => {
    expect(describeReach(feedConnected(emptyFeed(at), at), at + 20_000, null)).toBe(
      `Every event received since ${clock(at)} (20s ago), when this page last connected.`,
    )
  })

  it('says events were dropped, and from when errors are held', () => {
    const feed = appendToFeed(
      emptyFeed(at),
      [failure(at + 1000, 1), publish(at + 2000), publish(at + 60_000)],
      { recent: 1, held: 5 },
    )
    expect(describeReach(feed, at + 180_000, null)).toBe(
      `Every event received since ${clock(at + 60_000)} (2m ago). Older ones are dropped, except errors since ${clock(at + 1000)}.`,
    )
  })

  it('warns when the picked time window is longer than the feed reaches', () => {
    const feed = emptyFeed(at)
    expect(describeReach(feed, at + 20_000, 60_000)).toContain('Not yet the full 1m you picked.')
    expect(describeReach(feed, at + 60_000, 60_000)).not.toContain('Not yet')
  })
})
