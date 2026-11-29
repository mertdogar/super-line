import { describe, expect, it } from 'vitest'
import { ServerClock } from '../src/client/clock.js'

const RATE = 30
const MS_PER_TICK = 1000 / RATE

/** A server ticking at RATE from local time `start`; a reading sent at `sentAt` arrives `delay` ms later. */
function server(start: number, epoch = 'e1') {
  return (sentAt: number) => {
    const elapsed = sentAt - start
    const tick = Math.floor(elapsed / MS_PER_TICK)
    return { tick, ms: elapsed - tick * MS_PER_TICK, epoch }
  }
}

describe('ServerClock', () => {
  it('has no estimate before a reading, and stands still on a reading without ms', () => {
    const clock = new ServerClock()
    expect(clock.tick(0)).toBeUndefined()
    clock.reading(12, RATE, undefined, undefined, 100)
    expect(clock.tick(100)).toBe(12)
    expect(clock.tick(5_000)).toBe(12)
  })

  it('converges on the server tick under a symmetric delay', () => {
    const delay = 40
    const read = server(0)
    const clock = new ServerClock()
    let now = 1_000
    for (let i = 0; i < 20; i++) {
      clock.roundTrip(2 * delay)
      const r = read(now - delay)
      clock.reading(r.tick, RATE, r.ms, r.epoch, now)
      now += 5_000
    }
    const truth = now / MS_PER_TICK
    expect(Math.abs(clock.tick(now)! - truth)).toBeLessThan(0.1)
  })

  it('smooths a held-up reading on the same epoch instead of jumping to it', () => {
    const read = server(0)
    const clock = new ServerClock()
    clock.roundTrip(0)
    const first = read(1_000)
    clock.reading(first.tick, RATE, first.ms, first.epoch, 1_000)
    const late = read(2_000)
    clock.reading(late.tick, RATE, late.ms, late.epoch, 2_300)
    const truth = 2_300 / MS_PER_TICK
    const shownLateBy = truth - clock.tick(2_300)!
    expect(shownLateBy).toBeCloseTo((300 / MS_PER_TICK) * 0.25, 5)
  })

  it('replaces the estimate on a new epoch', () => {
    const clock = new ServerClock()
    clock.roundTrip(0)
    const a = server(0, 'a')(1_000)
    clock.reading(a.tick, RATE, a.ms, a.epoch, 1_000)
    clock.reading(500, RATE, 0, 'b', 1_100)
    expect(clock.tick(1_100)).toBe(500)
    expect(clock.epoch).toBe('b')
  })

  it('treats a lower tick on the same epoch as a new start', () => {
    const clock = new ServerClock()
    clock.roundTrip(0)
    clock.reading(900, RATE, 0, 'a', 1_000)
    clock.reading(100, RATE, 0, 'a', 1_100)
    expect(clock.tick(1_100)).toBe(100)
  })

  it('adds half the smoothed round trip, and reset keeps the round trip', () => {
    const clock = new ServerClock()
    clock.roundTrip(60)
    clock.roundTrip(140)
    expect(clock.rtt).toBe(70)
    clock.reading(10, RATE, 0, 'a', 0)
    expect(clock.tick(0)).toBeCloseTo(10 + (35 * RATE) / 1000, 9)
    clock.reset()
    expect(clock.tick(0)).toBeUndefined()
    expect(clock.rtt).toBe(70)
    clock.roundTrip(-1)
    clock.roundTrip(Number.NaN)
    expect(clock.rtt).toBe(70)
  })
})
