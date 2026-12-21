import { describe, expect, it } from 'vitest'
import type { InspectorEnvelope } from '@super-line/core'
import { appendToFeed, emptyFeed } from '../src/lib/feed-buffer.js'
import { arrivedWhilePaused, LIVE_VIEW, sortBy, togglePause } from '../src/lib/feed-view.js'

const publish = (ts: number): InspectorEnvelope => ({
  event: { type: 'msg.publish', topic: 't', data: null },
  ts,
  originNodeId: 'node-a',
})
const feed = appendToFeed(emptyFeed(0), [publish(1), publish(2)])

describe('feed pause and sort', () => {
  it('freezes the rows and the clock, and counts what arrives meanwhile', () => {
    const paused = togglePause(LIVE_VIEW, feed, 100)
    expect(paused.frozen).toEqual({ feed, at: 100 })
    expect(arrivedWhilePaused(paused, appendToFeed(feed, [publish(3), publish(4), publish(5)]))).toBe(3)
    expect(togglePause(paused, feed, 200)).toEqual(LIVE_VIEW)
    expect(arrivedWhilePaused(LIVE_VIEW, feed)).toBe(0)
  })

  it('sorting pauses a live feed, and the third click resumes it', () => {
    const descending = sortBy(LIVE_VIEW, 'size', feed, 100)
    expect(descending).toMatchObject({ frozen: { at: 100 }, sort: { column: 'size', direction: 'desc' } })
    const ascending = sortBy(descending, 'size', feed, 200)
    expect(ascending).toMatchObject({ frozen: { at: 100 }, sort: { column: 'size', direction: 'asc' } })
    expect(sortBy(ascending, 'size', feed, 300)).toEqual(LIVE_VIEW)
  })

  it('a feed that was paused by hand stays paused when the sort clears', () => {
    let view = togglePause(LIVE_VIEW, feed, 100)
    for (let click = 0; click < 3; click++) view = sortBy(view, 'latency', feed, 200)
    expect(view).toEqual({ frozen: { feed, at: 100 }, pausedBySort: false, sort: null })
  })

  it('another column starts again at descending, and still resumes at the end', () => {
    let view = sortBy(sortBy(LIVE_VIEW, 'size', feed, 100), 'time', feed, 200)
    expect(view.sort).toEqual({ column: 'time', direction: 'desc' })
    view = sortBy(sortBy(view, 'time', feed, 300), 'time', feed, 400)
    expect(view).toEqual(LIVE_VIEW)
  })

  it('resuming clears the sort, because live rows are always newest first', () => {
    expect(togglePause(sortBy(LIVE_VIEW, 'size', feed, 100), feed, 200)).toEqual(LIVE_VIEW)
  })
})
