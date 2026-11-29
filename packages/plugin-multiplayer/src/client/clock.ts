/*
 * Ported from Tickflare (https://github.com/Giamme/tickflare), src/client/clock.ts at commit 2dc0fa0.
 * Changes: epochs are strings, a lower tick on the same epoch starts over, the epoch is readable, and it keeps how
 * far readings land from its estimate.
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

/**
 * Keeps an estimate of which tick a world is on, from the clock readings the server sends and the round trip to it.
 *
 * A reading says that tick `tick` fell due `ms` milliseconds before it was sent. It took about half a round trip to
 * arrive, so on this machine `tick` fell due `ms + rtt / 2` before it arrived, and the world has gone on at `tickRate`
 * ticks a second since. Readings of one epoch are averaged, so one held-up reading moves the estimate only a little;
 * a new epoch replaces the estimate.
 */
export class ServerClock {
  #tickRate = 0
  #epoch: string | undefined
  #baseAt: number | undefined
  #base = 0
  #stopped: number | undefined
  #rtt: number | undefined
  #error: number | undefined

  static readonly SMOOTHING = 0.25

  /** The smoothed round trip to the server, in milliseconds. Undefined until one has been measured. */
  get rtt(): number | undefined {
    return this.#rtt
  }

  /** How far readings of one epoch land from the estimate, smoothed, in milliseconds. Undefined until two have arrived. */
  get error(): number | undefined {
    return this.#error
  }

  get epoch(): string | undefined {
    return this.#epoch
  }

  /** A round trip took `ms` milliseconds. Averaged as TCP does: each new one counts for an eighth. */
  roundTrip(ms: number): void {
    if (!Number.isFinite(ms) || ms < 0) return
    this.#rtt = this.#rtt === undefined ? ms : this.#rtt + (ms - this.#rtt) / 8
  }

  /** The server said where its clock is, in a message that arrived at `now`. With `ms` absent the world stands at `tick`. */
  reading(tick: number, tickRate: number, ms: number | undefined, epoch: string | undefined, now = localNow()): void {
    if (ms === undefined || !(tickRate > 0)) {
      this.#stopped = tick
      this.#baseAt = undefined
      this.#epoch = undefined
      return
    }
    this.#stopped = undefined
    const at = now - ms
    if (this.#baseAt === undefined || epoch !== this.#epoch || tickRate !== this.#tickRate || tick < this.#base) {
      this.#tickRate = tickRate
      this.#epoch = epoch
      this.#base = tick
      this.#baseAt = at
      return
    }
    const expected = this.#baseAt + ((tick - this.#base) * 1000) / tickRate
    const off = Math.abs(at - expected)
    this.#error = this.#error === undefined ? off : this.#error + (off - this.#error) / 8
    this.#base = tick
    this.#baseAt = expected + (at - expected) * ServerClock.SMOOTHING
  }

  /** Forget the clock, keeping the round trip. */
  reset(): void {
    this.#baseAt = undefined
    this.#epoch = undefined
    this.#stopped = undefined
  }

  /** The fractional tick the world is on at `now`; the tick it stands at when not ticking; undefined with no reading. */
  tick(now = localNow()): number | undefined {
    if (this.#stopped !== undefined) return this.#stopped
    if (this.#baseAt === undefined) return undefined
    const since = now - this.#baseAt + (this.#rtt ?? 0) / 2
    return this.#base + (since * this.#tickRate) / 1000
  }
}

/** A clock that only goes forward, in milliseconds. */
export function localNow(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now()
}
