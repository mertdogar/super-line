interface ViewItem {
  id: string
  label: string
}

const MAX_DIGIT = 9

export function viewForDigit<Item extends ViewItem>(items: readonly Item[], key: string): Item['id'] | undefined {
  return /^[1-9]$/.test(key) ? items[Number(key) - 1]?.id : undefined
}

export function digitForView(items: readonly ViewItem[], id: string): string | undefined {
  const index = items.findIndex((item) => item.id === id)
  return index >= 0 && index < MAX_DIGIT ? String(index + 1) : undefined
}

/** The "switch view" line of the shortcuts sheet, for the views the nav shows now. */
export function viewShortcut(items: readonly ViewItem[]): { keys: string; label: string } {
  const reachable = items.slice(0, MAX_DIGIT)
  return {
    keys: `1–${reachable.length}`,
    label: `Switch view (${reachable[0]?.label} → ${reachable.at(-1)?.label})`,
  }
}

export const FEED_SHORTCUTS = [
  { keys: 'p', label: 'Live feed: pause or resume' },
  { keys: 'e', label: 'Live feed: show only errors, or all' },
  { keys: 'j / k', label: 'Live feed: next or previous event' },
  { keys: 'Space', label: 'Live feed: unfold or fold the focused event' },
]

export type FeedAction = 'pause' | 'errors' | 'next' | 'previous'

/** What a key does on the Live feed page. `target` is the element that has the focus. */
export function feedAction(
  event: Pick<KeyboardEvent, 'key' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey' | 'repeat'>,
  target: { closest(selector: string): unknown } | null,
): FeedAction | undefined {
  if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return undefined
  if (target?.closest('input,textarea,select,[contenteditable="true"],[role="dialog"]')) return undefined
  if (event.key === 'j') return 'next'
  if (event.key === 'k') return 'previous'
  if (event.repeat) return undefined
  if (event.key === 'e') return 'errors'
  return event.key === 'p' ? 'pause' : undefined
}
