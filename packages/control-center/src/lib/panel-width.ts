import { readStored, writeStored } from './storage'

const PANEL_WIDTH_KEY = 'superline.cc.panel-width'

export const DEFAULT_PANEL_WIDTH = 416
export const MIN_PANEL_WIDTH = 320
/** What a panel leaves for the page beside it. */
const MIN_PAGE_WIDTH = 320
const KEY_STEP = 16

export const maxPanelWidth = (availableWidth: number): number => Math.max(MIN_PANEL_WIDTH, availableWidth - MIN_PAGE_WIDTH)

export const fitPanelWidth = (width: number, availableWidth: number): number =>
  Math.round(Math.min(maxPanelWidth(availableWidth), Math.max(MIN_PANEL_WIDTH, width)))

/** The width a key asks for on the handle, which is the left edge of the panel. */
export function panelWidthForKey(key: string, width: number, availableWidth: number): number | undefined {
  if (key === 'ArrowLeft') return fitPanelWidth(width + KEY_STEP, availableWidth)
  if (key === 'ArrowRight') return fitPanelWidth(width - KEY_STEP, availableWidth)
  if (key === 'Home') return MIN_PANEL_WIDTH
  if (key === 'End') return maxPanelWidth(availableWidth)
  return undefined
}

export function savedPanelWidth(): number {
  const width = Number(readStored(PANEL_WIDTH_KEY))
  return width >= MIN_PANEL_WIDTH && Number.isFinite(width) ? width : DEFAULT_PANEL_WIDTH
}

export function savePanelWidth(width: number): void {
  writeStored(PANEL_WIDTH_KEY, width === DEFAULT_PANEL_WIDTH ? '' : String(width))
}
