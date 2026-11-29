import { readdirSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import * as z from 'zod'
import { defineWorld } from '../src/index.js'
import { BufferedInterpolator } from '../src/client/buffered.js'

const line = defineWorld({
  state: z.object({ things: z.record(z.string(), z.object({ x: z.number() })) }),
  command: z.object({}),
  tickRate: 30,
  sendRate: 10,
  maxPlayers: 2,
  initialState: () => ({ things: {} }),
  onCommand() {},
  entity: (state, id) => state.things[id],
  lerp: (a, b, t) => ({ x: a.x + (b.x - a.x) * t }),
})

const MS = 1000 / 30
const stateAt = (tick: number) => ({ things: { a: { x: tick } } })

function run(arrivals: Array<{ tick: number; at: number }>, until: number, step = 4) {
  const src = { tickRate: 30, sendRate: 10, serverTick: (now: number) => now / MS }
  const lerp = new BufferedInterpolator(line, src)
  const queue = [...arrivals].sort((a, b) => a.at - b.at)
  const drawn: Array<{ now: number; x: number }> = []
  for (let now = 0; now <= until; now += step) {
    while (queue.length && queue[0]!.at <= now) {
      const f = queue.shift()!
      lerp.update(stateAt(f.tick), f.tick, f.at)
    }
    const x = lerp.at('a', now)?.x
    if (x !== undefined) drawn.push({ now, x })
  }
  return { lerp, drawn }
}

const sends = (lastTick: number, latencyMs = 40) =>
  Array.from({ length: lastTick / 3 + 1 }, (_, i) => ({ tick: i * 3, at: i * 3 * MS + latencyMs }))

describe('BufferedInterpolator', () => {
  it('draws the past at an even pace, about 1 + ticksPerSend ticks behind plus lateness', () => {
    const { lerp, drawn } = run(sends(90), 3000)
    const mid = drawn.find((d) => d.now >= 2000)!
    expect(2000 / MS - mid.x).toBeGreaterThan(4)
    expect(2000 / MS - mid.x).toBeLessThan(6)
    expect(lerp.delay).toBeGreaterThan(4)
  })

  it('is continuous and never goes backwards across a late frame and a missing frame', () => {
    const arrivals = sends(90).filter((f) => f.tick !== 30)
    for (const f of arrivals) if (f.tick >= 45) f.at = Math.max(f.at, 45 * MS + 160)
    const { drawn } = run(arrivals, 3000)
    for (let i = 1; i < drawn.length; i++) {
      const dx = drawn[i]!.x - drawn[i - 1]!.x
      expect(dx).toBeGreaterThanOrEqual(0)
      expect(dx).toBeLessThan(0.4)
    }
  })

  it('extrapolates at most 2 + ticksPerSend ticks past the newest state, then holds', () => {
    const { drawn } = run(sends(30), 3000)
    expect(drawn.at(-1)!.x).toBeCloseTo(35, 5)
    expect(Math.max(...drawn.map((d) => d.x))).toBeCloseTo(35, 5)
  })

  it('a frame with a lower tick (a restore) clears the buffer', () => {
    const { lerp } = run(sends(60), 2100)
    lerp.update({ things: { a: { x: -7 } } }, 12, 2100)
    expect(lerp.at('a', 2104)).toEqual({ x: -7 })
    lerp.update({ things: { a: { x: -4 } } }, 15, 2200)
    const x = lerp.at('a', 2250)!.x
    expect(x).toBeGreaterThanOrEqual(-7)
    expect(x).toBeLessThanOrEqual(-4)
  })

  it('shows the newest state while the clock stands still or is unknown, and undefined for an unknown id', () => {
    let clock: number | undefined
    const lerp = new BufferedInterpolator(line, { tickRate: 30, sendRate: 10, serverTick: () => clock })
    lerp.update(stateAt(3), 3, 0)
    lerp.update(stateAt(6), 6, 100)
    expect(lerp.at('a', 150)).toEqual({ x: 6 })
    clock = 6
    expect(lerp.at('a', 200)).toEqual({ x: 6 })
    expect(lerp.at('b', 200)).toBeUndefined()
  })

  it('forgets an entity the newest state no longer has', () => {
    const src = { tickRate: 30, sendRate: 10, serverTick: (now: number) => now / MS }
    const lerp = new BufferedInterpolator(line, src)
    lerp.update(stateAt(0), 0, 0)
    lerp.update({ things: {} }, 3, 100)
    expect(lerp.at('a', 400)).toBeUndefined()
  })
})

describe('the client bundle', () => {
  it('imports nothing outside super-line core and client, logtape and its own files', () => {
    const src = new URL('../src/', import.meta.url)
    const files = ['client.ts', 'index.ts', 'schema.ts', ...readdirSync(new URL('client/', src)).map((f) => `client/${f}`)]
    const imports = new Set<string>()
    for (const file of files)
      for (const [, from] of readFileSync(new URL(file, src), 'utf8').matchAll(/from '([^']+)'/g)) if (!from!.startsWith('.')) imports.add(from!)
    expect([...imports].sort()).toEqual(['@logtape/logtape', '@super-line/client', '@super-line/core', 'zod'])
  })
})
