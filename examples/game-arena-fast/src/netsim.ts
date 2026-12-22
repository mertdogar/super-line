import type { ClientTransport, RawConn } from '@super-line/core'

/** Simulated network: every frame waits `delayMs` plus up to `jitterMs` more, in each direction. */
export interface NetSim {
  delayMs: number
  jitterMs: number
}

/** One-way delays the page's control offers, in ms. */
export const PRESETS = [0, 50, 150, 300] as const

const ms = (v: string | null): number => {
  const n = Number(v)
  return Number.isFinite(n) && n > 0 ? n : 0
}

/** `?delay=<ms>&jitter=<ms>`; anything missing or invalid is 0. */
export function netSimFromQuery(search: string): NetSim {
  const q = new URLSearchParams(search)
  return { delayMs: ms(q.get('delay')), jitterMs: ms(q.get('jitter')) }
}

let current: NetSim = { delayMs: 0, jitterMs: 0 }
const listeners = new Set<(s: NetSim) => void>()

/** The setting in force for this page; {@link delayedTransport} reads it when given `setting: getNetSim`. */
export const getNetSim = (): NetSim => current

export function setNetSim(next: NetSim): void {
  current = next
  for (const l of listeners) l(next)
}

export function onNetSim(listener: (s: NetSim) => void): () => void {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}

export interface DelayedTransportOptions {
  /** Read for every frame, so a change applies from the next one. */
  setting: () => NetSim
  /** In [0, 1); defaults to `Math.random`. */
  random?: () => number
}

function lane(opts: DelayedTransportOptions) {
  const random = opts.random ?? Math.random
  const queue: Array<{ due: number; run: () => void }> = []
  let last = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  const pump = (): void => {
    timer = undefined
    while (queue.length && queue[0]!.due <= Date.now()) queue.shift()!.run()
    if (queue.length) timer = setTimeout(pump, queue[0]!.due - Date.now())
  }
  return {
    push(run: () => void): void {
      const { delayMs, jitterMs } = opts.setting()
      const now = Date.now()
      last = Math.max(last, now + delayMs + random() * jitterMs)
      if (!queue.length && last <= now) return run()
      queue.push({ due: last, run })
      if (!timer) timer = setTimeout(pump, last - now)
    },
    drop(): void {
      clearTimeout(timer)
      timer = undefined
      queue.length = 0
    },
  }
}

/** Wraps a client transport so frames in both directions arrive late but never out of order. */
export function delayedTransport(inner: ClientTransport, opts: DelayedTransportOptions): ClientTransport {
  return {
    connect(params, hooks) {
      const up = lane(opts)
      const down = lane(opts)
      let open = false
      let closing = false
      const shut = (): void => {
        closing = true
        open = false
        up.drop()
        down.drop()
      }
      const raw: RawConn = inner.connect(params, {
        onOpen: () =>
          down.push(() => {
            open = true
            hooks.onOpen()
          }),
        onMessage: (bytes) => {
          if (!closing) down.push(() => hooks.onMessage(bytes))
        },
        onClose: (code, reason) =>
          down.push(() => {
            shut()
            hooks.onClose(code, reason)
          }),
        onDrain: () => hooks.onDrain(),
      })
      return {
        get writable() {
          return open && raw.writable
        },
        send: (bytes) => up.push(() => raw.send(bytes)),
        onMessage() {},
        onClose() {},
        onDrain() {},
        close(code, reason) {
          shut()
          raw.close(code, reason)
        },
        terminate() {
          shut()
          raw.terminate()
        },
      }
    },
  }
}
