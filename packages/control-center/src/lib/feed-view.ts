import type { Feed } from './feed-buffer'

export type SortColumn = 'time' | 'size' | 'latency'
export interface FeedSort {
  column: SortColumn
  direction: 'asc' | 'desc'
}

/** Whether the feed is live or held still. A sort only exists while it is held: live rows are newest first. */
export interface FeedView {
  /** The rows and the clock at the moment of the pause; null while live. */
  frozen: { feed: Feed; at: number } | null
  pausedBySort: boolean
  sort: FeedSort | null
}

export const LIVE_VIEW: FeedView = { frozen: null, pausedBySort: false, sort: null }

export function togglePause(view: FeedView, feed: Feed, now: number): FeedView {
  return view.frozen ? LIVE_VIEW : { frozen: { feed, at: now }, pausedBySort: false, sort: null }
}

/** Descending, ascending, then unsorted. Sorting a live feed pauses it, and clearing that sort resumes it. */
export function sortBy(view: FeedView, column: SortColumn, feed: Feed, now: number): FeedView {
  if (view.sort?.column === column && view.sort.direction === 'asc')
    return view.pausedBySort ? LIVE_VIEW : { ...view, sort: null }
  return {
    frozen: view.frozen ?? { feed, at: now },
    pausedBySort: view.pausedBySort || view.frozen === null,
    sort: { column, direction: view.sort?.column === column ? 'asc' : 'desc' },
  }
}

export function arrivedWhilePaused(view: FeedView, feed: Feed): number {
  return view.frozen ? feed.received - view.frozen.feed.received : 0
}
