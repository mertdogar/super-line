import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_PANEL_WIDTH, fitPanelWidth, maxPanelWidth, panelWidthForKey, savedPanelWidth, savePanelWidth } from '../src/lib/panel-width'

describe('panel width', () => {
  it('stays readable and leaves room for the page', () => {
    expect(fitPanelWidth(600.4, 1200)).toBe(600)
    expect(fitPanelWidth(100, 1200)).toBe(320)
    expect(fitPanelWidth(5000, 1200)).toBe(880)
    expect(fitPanelWidth(600, 400)).toBe(320)
  })

  it('moves the left edge with the arrow keys, and to its limits with Home and End', () => {
    expect(panelWidthForKey('ArrowLeft', 416, 1200)).toBe(432)
    expect(panelWidthForKey('ArrowRight', 416, 1200)).toBe(400)
    expect(panelWidthForKey('ArrowRight', 320, 1200)).toBe(320)
    expect(panelWidthForKey('Home', 416, 1200)).toBe(320)
    expect(panelWidthForKey('End', 416, 1200)).toBe(maxPanelWidth(1200))
    expect(panelWidthForKey('a', 416, 1200)).toBeUndefined()
  })
})

describe('saved panel width', () => {
  const stored = new Map<string, string>()
  beforeEach(() => {
    stored.clear()
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => stored.set(key, value),
      removeItem: (key: string) => stored.delete(key),
    })
  })
  afterEach(() => vi.unstubAllGlobals())

  it('comes back, and the default is not saved', () => {
    expect(savedPanelWidth()).toBe(DEFAULT_PANEL_WIDTH)
    savePanelWidth(640)
    expect(savedPanelWidth()).toBe(640)
    savePanelWidth(DEFAULT_PANEL_WIDTH)
    expect(stored.size).toBe(0)
  })

  it('ignores a value that is no width', () => {
    for (const value of ['wide', '-5', 'Infinity', '10']) {
      stored.set('superline.cc.panel-width', value)
      expect(savedPanelWidth()).toBe(DEFAULT_PANEL_WIDTH)
    }
  })
})
