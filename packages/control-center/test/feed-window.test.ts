import { describe, expect, it } from 'vitest'
import { rowTop, scrollToShow, visibleRows } from '../src/lib/feed-window.js'

const list = { count: 100, rowHeight: 10, unfolded: [] as { index: number; height: number }[] }

describe('feed row window', () => {
  it('renders the rows in view plus the overscan, and spaces out the rest', () => {
    expect(visibleRows(list, { scrollTop: 200, height: 50, overscan: 2 })).toEqual({
      first: 20,
      start: 18,
      end: 27,
      before: 180,
      after: 730,
    })
  })

  it('stops at both ends', () => {
    expect(visibleRows(list, { scrollTop: 0, height: 50, overscan: 2 })).toMatchObject({ start: 0, end: 7, before: 0 })
    expect(visibleRows(list, { scrollTop: 5000, height: 50, overscan: 2 })).toMatchObject({ end: 100, after: 0 })
    expect(visibleRows({ ...list, count: 0 }, { scrollTop: 0, height: 50, overscan: 2 })).toMatchObject({
      start: 0,
      end: 0,
      before: 0,
      after: 0,
    })
  })

  it('counts the height of unfolded rows wherever they are', () => {
    const unfolded = { ...list, unfolded: [{ index: 3, height: 100 }, { index: 50, height: 40 }] }
    expect(rowTop(unfolded, 3)).toBe(30)
    expect(rowTop(unfolded, 4)).toBe(140)
    expect(rowTop(unfolded, 100)).toBe(1140)
    // the viewport is inside the detail of row 3
    expect(visibleRows(unfolded, { scrollTop: 60, height: 50, overscan: 0 })).toEqual({
      first: 3,
      start: 3,
      end: 4,
      before: 30,
      after: 1000,
    })
  })

  it('scrolls the least that brings a row into view', () => {
    const viewport = { scrollTop: 200, height: 50 }
    expect(scrollToShow(list, 22, viewport)).toBe(200)
    expect(scrollToShow(list, 10, viewport)).toBe(100)
    expect(scrollToShow(list, 25, viewport)).toBe(210)
  })
})
