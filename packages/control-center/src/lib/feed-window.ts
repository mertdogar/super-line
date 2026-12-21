/** A list of equally tall rows, where an unfolded row has a detail of its own height below it. */
export interface RowList {
  count: number
  rowHeight: number
  unfolded: readonly { index: number; height: number }[]
}

export interface RowWindow {
  /** The topmost row in view. */
  first: number
  /** The rows to render: `start` up to, not including, `end`. */
  start: number
  end: number
  /** The height of the rows left out above and below. */
  before: number
  after: number
}

/** The distance from the top of the list to row `index`; for `count` it is the height of the whole list. */
export function rowTop(list: RowList, index: number): number {
  let top = index * list.rowHeight
  for (const detail of list.unfolded) if (detail.index < index) top += detail.height
  return top
}

/** The last row that starts at or above `position`. */
function rowAt(list: RowList, position: number): number {
  let low = 0
  let high = list.count - 1
  while (low < high) {
    const middle = Math.ceil((low + high) / 2)
    if (rowTop(list, middle) <= position) low = middle
    else high = middle - 1
  }
  return low
}

export function visibleRows(
  list: RowList,
  viewport: { scrollTop: number; height: number; overscan: number },
): RowWindow {
  if (list.count === 0) return { first: 0, start: 0, end: 0, before: 0, after: 0 }
  const first = rowAt(list, viewport.scrollTop)
  const last = rowAt(list, viewport.scrollTop + viewport.height - 1)
  const start = Math.max(0, first - viewport.overscan)
  const end = Math.min(list.count, last + 1 + viewport.overscan)
  return { first, start, end, before: rowTop(list, start), after: rowTop(list, list.count) - rowTop(list, end) }
}

/** The scroll position nearest to the current one that shows all of row `index`. */
export function scrollToShow(
  list: RowList,
  index: number,
  viewport: { scrollTop: number; height: number },
): number {
  const top = rowTop(list, index)
  return Math.min(top, Math.max(viewport.scrollTop, top + list.rowHeight - viewport.height))
}
