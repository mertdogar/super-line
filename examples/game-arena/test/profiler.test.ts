import { describe, expect, it } from 'vitest'
import { barHeight, budgetLevel, chartMax, niceCeil, Ring } from '../src/profiler.js'

const contents = (r: Ring) => Array.from({ length: r.size }, (_, i) => r.at(i))

describe('Ring', () => {
  it('keeps samples oldest first and overwrites the oldest once full', () => {
    const r = new Ring(3)
    expect(r.size).toBe(0)
    expect(r.last).toBeNaN()
    r.push(1)
    r.push(2)
    expect(contents(r)).toEqual([1, 2])
    r.push(3)
    r.push(4)
    expect(contents(r)).toEqual([2, 3, 4])
    expect(r.last).toBe(4)
    expect(r.size).toBe(3)
  })

  it('stores a missing sample as NaN and leaves it out of peak and mean', () => {
    const r = new Ring(4)
    r.push(2)
    r.push(undefined)
    r.push(6)
    expect(r.at(1)).toBeNaN()
    expect(r.peak()).toBe(6)
    expect(r.mean()).toBe(4)
  })

  it('reports a peak of 0 and a NaN mean when empty, and empties on clear', () => {
    const r = new Ring(2)
    expect(r.peak()).toBe(0)
    expect(r.mean()).toBeNaN()
    r.push(5)
    r.clear()
    expect(r.size).toBe(0)
    r.push(7)
    expect(contents(r)).toEqual([7])
  })
})

describe('budgetLevel', () => {
  it('colours frame times against 60 and 30 fps', () => {
    const b = 1000 / 60
    expect(budgetLevel(16.7, b)).toBe(0)
    expect(budgetLevel(18, b)).toBe(0)
    expect(budgetLevel(33.3, b)).toBe(1)
    expect(budgetLevel(40, b)).toBe(2)
  })

  it('flips the ratio for rates that should reach their budget', () => {
    expect(budgetLevel(30, 30, true)).toBe(0)
    expect(budgetLevel(28, 30, true)).toBe(0)
    expect(budgetLevel(20, 30, true)).toBe(1)
    expect(budgetLevel(10, 30, true)).toBe(2)
    expect(budgetLevel(0, 30, true)).toBe(2)
  })
})

describe('scaling', () => {
  it('rounds up to 1, 2, 2.5 or 5 times a power of ten', () => {
    expect(niceCeil(0)).toBe(1)
    expect(niceCeil(0.03)).toBeCloseTo(0.05)
    expect(niceCeil(1)).toBe(1)
    expect(niceCeil(1.2)).toBe(2)
    expect(niceCeil(2.2)).toBe(2.5)
    expect(niceCeil(41.7)).toBe(50)
    expect(niceCeil(301)).toBe(500)
    expect(niceCeil(700)).toBe(1000)
  })

  it('leaves room above a budget line and grows with the peak', () => {
    expect(chartMax(10, 1000 / 30)).toBe(50)
    expect(chartMax(120, 1000 / 30)).toBe(200)
    expect(chartMax(3, 0)).toBe(5)
    expect(chartMax(0, 0)).toBe(1)
  })

  it('maps a sample to a bar height between 1 pixel and the strip', () => {
    expect(barHeight(25, 50, 30)).toBe(15)
    expect(barHeight(0, 50, 30)).toBe(1)
    expect(barHeight(500, 50, 30)).toBe(30)
    expect(barHeight(NaN, 50, 30)).toBe(0)
  })
})
