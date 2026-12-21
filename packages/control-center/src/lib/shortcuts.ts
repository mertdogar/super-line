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
