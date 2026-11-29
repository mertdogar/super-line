/*
 * Ported from Tickflare (https://github.com/Giamme/tickflare), src/client/buffered.ts and src/client/interpolate.ts
 * at commit 2dc0fa0. Changes: it keeps whole states by tick and reads entities out of them with the world's `entity`,
 * blending with its `lerp` instead of named numeric fields; no snapDistance, angles or arrival-timed fallback; the
 * glide follows one value; lateness and jitter are readable.
 *
 * MIT License
 *
 * Copyright (c) 2026 Giamme
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */
import { localNow } from './clock.js'

/** What a `BufferedInterpolator` reads the ticks from: a world handle will do. */
export interface TickSource {
  readonly tickRate: number
  readonly sendRate: number
  serverTick(now?: number): number | undefined
}

interface Snapshot {
  tick: number
  state: unknown
}

/** States kept at the most, whatever the delay. */
const MAX_SNAPSHOTS = 64

/**
 * Draws entities a little in the past, at the world's pace, from the states of the ticks they belong to.
 *
 * It keeps the last few states keyed by tick and draws the moment `delay` ticks behind the world's clock, blending
 * the entity in the states either side. The delay is one tick more than there are between two sends, plus how late
 * states arrive and a margin for how much that varies. Past the newest state an entity carries on at its last speed
 * for up to `2 + ticksPerSend` ticks, then holds. What is drawn never goes back in time.
 */
/** The two parts of a world definition it draws with. */
export interface Drawable<E> {
  entity?(state: never, id: string): E | undefined
  lerp?(from: E, to: E, alpha: number): E
}

export class BufferedInterpolator<E> {
  readonly #world: Drawable<E>
  readonly #source: TickSource
  #track: Snapshot[] = []
  #lateness: number | undefined
  #jitter = 0
  #newestTick = -Infinity
  #shown: { tick: number; now: number } | undefined

  constructor(world: Drawable<E>, source: TickSource) {
    this.#world = world
    this.#source = source
  }

  /** The delay it draws at right now, in ticks behind the world's clock. */
  get delay(): number {
    return (this.#lateness ?? 0) + 1 + this.#ticksPerSend() + 2 * this.#jitter
  }

  /** How late states arrive, smoothed, in ticks. Undefined until one has been measured. */
  get lateness(): number | undefined {
    return this.#lateness
  }

  /** How much that lateness varies, smoothed, in ticks. */
  get jitter(): number {
    return this.#jitter
  }

  /** The state of tick `tick` arrived at `now`. */
  update(state: unknown, tick: number, now = localNow()): void {
    if (tick < this.#newestTick) this.clear()
    if (tick > this.#newestTick) {
      this.#newestTick = tick
      this.#measure(tick, now)
    }
    const track = this.#track
    const last = track[track.length - 1]
    if (last?.tick === tick) last.state = state
    else track.push({ tick, state })
    const drawn = this.#shown?.tick ?? -Infinity
    let drop = 0
    while (drop < track.length - 2 && track[drop + 1]!.tick <= drawn) drop += 1
    drop = Math.max(drop, track.length - MAX_SNAPSHOTS)
    if (drop > 0) track.splice(0, drop)
  }

  /** The entity `id` to draw at `now`, or undefined if the newest state does not have it. */
  at(id: string, now = localNow()): E | undefined {
    const world = this.#world
    const track = this.#track
    const newest = track[track.length - 1]
    if (!world.entity || !newest) return undefined
    const of = (s: Snapshot | undefined): E | undefined => (s ? world.entity!(s.state as never, id) : undefined)
    const last = of(newest)
    if (last === undefined) return undefined
    const tick = this.#moment(now)
    if (tick === undefined || !world.lerp) return last
    const lerp = (a: E, b: E, t: number): E => world.lerp!(a, b, t)

    if (tick >= newest.tick) {
      const before = track[track.length - 2]
      const from = of(before)
      const ahead = Math.min(tick - newest.tick, 2 + this.#ticksPerSend())
      if (!before || from === undefined || ahead <= 0) return last
      return lerp(from, last, 1 + ahead / (newest.tick - before.tick))
    }
    let i = track.length - 1
    while (i > 0 && track[i - 1]!.tick > tick) i -= 1
    const to = track[i]!
    const before = track[i - 1]
    const a = of(before)
    const b = of(to)
    if (a === undefined) return b ?? last
    if (b === undefined) return a
    return lerp(a, b, (tick - before!.tick) / (to.tick - before!.tick))
  }

  /** Forget everything. */
  clear(): void {
    this.#track = []
    this.#lateness = undefined
    this.#jitter = 0
    this.#newestTick = -Infinity
    this.#shown = undefined
  }

  #ticksPerSend(): number {
    const { tickRate, sendRate } = this.#source
    return sendRate > 0 && sendRate < tickRate ? Math.ceil(tickRate / sendRate) : 1
  }

  #clockTick(now: number): number | undefined {
    const told = this.#source.serverTick(now)
    if (told === undefined || this.#source.serverTick(now + 1000) === told) return undefined
    return told
  }

  #measure(tick: number, now: number): void {
    if (!(this.#source.tickRate > 0)) return
    const clock = this.#clockTick(now)
    if (clock === undefined) return
    const late = clock - tick
    if (this.#lateness === undefined) {
      this.#lateness = late
      return
    }
    this.#jitter += (Math.abs(late - this.#lateness) - this.#jitter) / 4
    this.#lateness += (late - this.#lateness) / 8
  }

  #moment(now: number): number | undefined {
    if (!(this.#source.tickRate > 0)) return undefined
    const clock = this.#clockTick(now)
    if (clock === undefined) return undefined
    let tick = clock - this.delay
    const shown = this.#shown
    if (shown && now >= shown.now) tick = Math.max(tick, shown.tick)
    if (!shown || now >= shown.now) this.#shown = { tick, now }
    return tick
  }
}

/**
 * Glides to each new value from wherever it was being drawn, over `durationMs`: a correction bends the motion
 * instead of making it jump.
 */
export class Glide<E> {
  readonly #lerp: (from: E, to: E, alpha: number) => E
  readonly #durationMs: number
  #track: { from: E; to: E; since: number } | undefined

  constructor(lerp: (from: E, to: E, alpha: number) => E, durationMs: number) {
    this.#lerp = lerp
    this.#durationMs = Math.max(1, durationMs)
  }

  to(target: E, now = localNow()): void {
    this.#track = { from: this.at(now) ?? target, to: target, since: now }
  }

  at(now = localNow()): E | undefined {
    const track = this.#track
    if (!track) return undefined
    const t = Math.min(1, Math.max(0, (now - track.since) / this.#durationMs))
    return t === 1 ? track.to : this.#lerp(track.from, track.to, t)
  }

  clear(): void {
    this.#track = undefined
  }
}
