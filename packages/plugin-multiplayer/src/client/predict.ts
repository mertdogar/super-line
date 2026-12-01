/*
 * Ported from Tickflare (https://github.com/Giamme/tickflare), src/client/predict.ts at commit 2dc0fa0.
 * Changes: it runs the world's own onCommand / predict ?? onTick on a structuredClone, keeps the pending list itself,
 * drops a command when a frame's acks cover it, reads the tick from the world's ServerClock, and takes the tick a
 * command lands at from the server's response (a frame only says it landed by then).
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
import type { AnyWorld, PlayerContext, PlayerId, TickContext } from '../index.js'
import { localNow } from './clock.js'

/** What a `Predictor` reads the world from: a world handle will do. */
export interface PredictSource {
  readonly seat: PlayerId
  readonly tickRate: number
  readonly sendRate: number
  /** The tick of the latest server state. */
  readonly tick: number
  /** The latest server state. */
  readonly state: unknown
  serverTick(now?: number): number | undefined
}

interface Pending {
  seq: number
  command: unknown
  sentAt: number
  link: number
  at?: number
}

/** How many of the latest commands the lead is worked out from. */
const LEADS_KEPT = 7

const noop = (): void => {}

/**
 * The latest server state with this player's unconfirmed commands re-applied through the world's own `onCommand`,
 * and in a world that ticks, `predict ?? onTick` run forward to the tick a command sent now would first show at.
 * Every new frame throws the guess away and makes it again, so a wrong guess lasts until the next frame.
 */
export class Predictor {
  readonly #world: AnyWorld
  readonly #source: PredictSource
  #pending: Pending[] = []
  #version = 0
  #link = 0
  #leads: number[] = []
  #lead = 1
  #made: { base: unknown; version: number; from: number; to: number; state: unknown } | undefined

  constructor(world: AnyWorld, source: PredictSource) {
    this.#world = world
    this.#source = source
  }

  /** How many ticks after it is sent a command first shows: how far ahead of the clock the prediction runs. */
  get lead(): number {
    return this.#lead
  }

  /** The seqs still waiting for a frame that shows them, oldest first. */
  get pending(): readonly number[] {
    return this.#pending.map((p) => p.seq)
  }

  /** How many commands are still waiting for a frame that shows them. */
  get pendingCount(): number {
    return this.#pending.length
  }

  /** A command went out. */
  sent(seq: number, command: unknown, now = localNow()): void {
    const clock = this.#source.serverTick(now)
    const sentAt = Math.max(this.#source.tick, clock === undefined ? this.#source.tick : Math.floor(clock))
    this.#pending.push({ seq, command, sentAt, link: this.#link })
    this.#version++
  }

  /** The server applied a command to the state of `tick`, so it first shows at the tick after. */
  applied(seq: number, tick: number): void {
    const p = this.#pending.find((q) => q.seq === seq)
    if (!p) return
    p.at = tick + 1
    const { tickRate } = this.#source
    if (tickRate > 0 && p.link === this.#link) this.#learn(p.at - p.sentAt, tickRate)
    this.#version++
  }

  /** A command was rejected or its request failed: its effect goes at once. */
  settle(seq: number): void {
    const at = this.#pending.findIndex((p) => p.seq === seq)
    if (at < 0) return
    this.#pending.splice(at, 1)
    this.#version++
  }

  /** A frame arrived, with the highest seq of this player's the server has handled. Call it after the source moved on. */
  shown(acked: number | undefined): void {
    if (acked === undefined) return
    const kept = this.#pending.filter((p) => p.seq > acked)
    if (kept.length === this.#pending.length) return
    this.#pending = kept
    this.#version++
  }

  /** The connection dropped and came back: commands sent before it say nothing about the network. */
  reconnected(): void {
    this.#link++
  }

  /** Forget every pending command. */
  clear(): void {
    this.#pending = []
    this.#version++
  }

  /** The last prediction made and the server state it started from; reading it computes nothing. */
  get made(): { readonly base: unknown; readonly state: unknown } | undefined {
    return this.#made
  }

  /** The predicted state at `now`. The same object until a frame, a command or the tick changes it. */
  predicted(now = localNow()): unknown {
    const { tick, tickRate, sendRate, state: base } = this.#source
    const clock = tickRate > 0 ? this.#source.serverTick(now) : undefined
    let from = tick
    let to = tick
    if (clock !== undefined) {
      const at = Math.floor(clock)
      const perSend = sendRate > 0 && sendRate < tickRate ? Math.ceil(tickRate / sendRate) : 1
      from = Math.max(tick, at - Math.max(perSend + 2, Math.ceil(tickRate / 4)))
      to = Math.max(from, at + this.#lead)
    }
    const made = this.#made
    if (made && made.base === base && made.version === this.#version && made.from === from && made.to === to)
      return made.state

    const world = this.#world
    const seat = this.#source.seat
    const pending = this.#pending
    let state = structuredClone(base)
    let next = 0
    const base_ = { now: Date.now(), players: [seat], predicting: true, send: noop, broadcast: noop }
    const applyDue = (before: number, at: number): void => {
      while (next < pending.length && (pending[next]!.at ?? pending[next]!.sentAt + this.#lead) <= before) {
        const copy = structuredClone(state)
        try {
          world.onCommand(copy, pending[next]!.command, { ...base_, tick: at, player: seat, profile: undefined } satisfies PlayerContext<unknown, unknown>)
          state = copy
        } catch {}
        next++
      }
    }
    const step = world.predict ?? world.onTick
    for (let at = from + 1; at <= to; at++) {
      applyDue(at, at - 1)
      if (!step) continue
      try {
        step.call(world, state, { ...base_, tick: at, dt: 1 / tickRate } satisfies TickContext<unknown>)
      } catch {}
    }
    applyDue(Number.POSITIVE_INFINITY, to)
    this.#made = { base, version: this.#version, from, to, state }
    return state
  }

  #learn(ticks: number, tickRate: number): void {
    if (!Number.isFinite(ticks)) return
    this.#leads.push(Math.max(-2 * tickRate, Math.min(ticks, 2 * tickRate)))
    if (this.#leads.length > LEADS_KEPT) this.#leads.shift()
    const sorted = [...this.#leads].sort((a, b) => a - b)
    this.#lead = sorted[Math.floor(sorted.length / 2)]!
  }
}
