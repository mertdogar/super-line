import type { ClientTransport, RawConn } from '@super-line/core'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { delayedTransport, getNetSim, netSimFromQuery, onNetSim, setNetSim } from '../src/netsim.js'
import type { NetSim } from '../src/netsim.js'

type Hooks = Parameters<ClientTransport['connect']>[1]

function fakeInner() {
  const sent: string[] = []
  let hooks!: Hooks
  let open = false
  const conns: Array<{ closed?: number; terminated?: boolean }> = []
  const transport: ClientTransport = {
    connect(_params, h) {
      hooks = h
      const rec: { closed?: number; terminated?: boolean } = {}
      conns.push(rec)
      return {
        get writable() {
          return open
        },
        send: (b) => void (open && sent.push(String(b))),
        onMessage() {},
        onClose() {},
        onDrain() {},
        close: (code) => {
          open = false
          rec.closed = code ?? 1000
        },
        terminate: () => {
          open = false
          rec.terminated = true
        },
      }
    },
  }
  return {
    transport,
    sent,
    conns,
    open: () => ((open = true), hooks.onOpen()),
    message: (s: string) => hooks.onMessage(new TextEncoder().encode(s)),
    close: (code: number) => ((open = false), hooks.onClose(code)),
  }
}

function dial(setting: NetSim, random = () => 0) {
  const inner = fakeInner()
  let current = setting
  const t = delayedTransport(inner.transport, { setting: () => current, random })
  const got: string[] = []
  const events: string[] = []
  const connect = (): RawConn =>
    t.connect(
      {},
      {
        onOpen: () => events.push('open'),
        onMessage: (b) => got.push(new TextDecoder().decode(b)),
        onClose: (code) => events.push(`close ${code}`),
        onDrain: () => {},
      },
    )
  const conn = connect()
  return { inner, conn, got, events, connect, set: (s: NetSim) => (current = s) }
}

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

describe('delayedTransport', () => {
  it('holds each frame for the one-way delay in both directions', () => {
    const d = dial({ delayMs: 100, jitterMs: 0 })
    d.inner.open()
    vi.advanceTimersByTime(100)
    d.conn.send('up')
    d.inner.message('down')
    vi.advanceTimersByTime(99)
    expect(d.inner.sent).toEqual([])
    expect(d.got).toEqual([])
    vi.advanceTimersByTime(1)
    expect(d.inner.sent).toEqual(['up'])
    expect(d.got).toEqual(['down'])
  })

  it('adds jitter within its bound and never lets a frame overtake an earlier one', () => {
    const draws = [0.9, 0, 0.5, 0.99, 0]
    const d = dial({ delayMs: 50, jitterMs: 40 }, () => draws.shift() ?? 0)
    d.inner.open()
    vi.advanceTimersByTime(50 + 36)
    const arrived: Array<[string, number]> = []
    const start = Date.now()
    for (const m of ['a', 'b', 'c', 'd']) {
      d.inner.message(m)
      vi.advanceTimersByTime(5)
    }
    for (let t = 0; t < 200; t++) {
      while (arrived.length < d.got.length) arrived.push([d.got[arrived.length]!, Date.now() - start])
      vi.advanceTimersByTime(1)
    }
    expect(arrived.map(([m]) => m)).toEqual(['a', 'b', 'c', 'd'])
    // a: 0+50+0 · b: sent 5, 5+50+20=75 · c: sent 10, 10+50+39.6=99.6 · d: sent 15, 15+50+0=65 waits behind c
    expect(arrived.map(([, at]) => at)).toEqual([50, 75, 100, 100])
  })

  it('applies a new setting from the next frame without reordering the ones in flight', () => {
    const d = dial({ delayMs: 300, jitterMs: 0 })
    d.inner.open()
    vi.advanceTimersByTime(300)
    d.conn.send('slow')
    d.set({ delayMs: 0, jitterMs: 0 })
    d.conn.send('fast')
    vi.advanceTimersByTime(299)
    expect(d.inner.sent).toEqual([])
    vi.advanceTimersByTime(1)
    expect(d.inner.sent).toEqual(['slow', 'fast'])
    d.conn.send('now')
    expect(d.inner.sent).toEqual(['slow', 'fast', 'now'])
  })

  it('is not writable until the delayed open is delivered', () => {
    const d = dial({ delayMs: 100, jitterMs: 0 })
    d.inner.open()
    expect(d.conn.writable).toBe(false)
    vi.advanceTimersByTime(100)
    expect(d.events).toEqual(['open'])
    expect(d.conn.writable).toBe(true)
  })

  it('drops frames still in flight when the client closes', () => {
    const d = dial({ delayMs: 100, jitterMs: 0 })
    d.inner.open()
    vi.advanceTimersByTime(100)
    d.conn.send('lost')
    d.inner.message('lost too')
    d.conn.close(1000)
    expect(d.inner.conns[0]!.closed).toBe(1000)
    expect(d.conn.writable).toBe(false)
    d.inner.close(1000)
    vi.advanceTimersByTime(1000)
    expect(d.inner.sent).toEqual([])
    expect(d.got).toEqual([])
    expect(d.events).toEqual(['open', 'close 1000'])
  })

  it('delivers a server close after the frames that came before it', () => {
    const d = dial({ delayMs: 100, jitterMs: 0 })
    d.inner.open()
    vi.advanceTimersByTime(100)
    d.inner.message('last words')
    d.inner.close(1006)
    expect(d.events).toEqual(['open'])
    vi.advanceTimersByTime(100)
    expect(d.got).toEqual(['last words'])
    expect(d.events).toEqual(['open', 'close 1006'])
  })

  it('gives a reconnect its own fresh connection with the delay still on', () => {
    const d = dial({ delayMs: 100, jitterMs: 0 })
    d.inner.open()
    vi.advanceTimersByTime(100)
    d.conn.terminate()
    expect(d.inner.conns[0]!.terminated).toBe(true)
    d.inner.close(1006)
    vi.advanceTimersByTime(100)
    const again = d.connect()
    d.inner.open()
    vi.advanceTimersByTime(100)
    again.send('hello again')
    vi.advanceTimersByTime(100)
    expect(d.inner.sent).toEqual(['hello again'])
    expect(d.events).toEqual(['open', 'close 1006', 'open'])
  })
})

describe('the simulated-network setting', () => {
  it('reads delay and jitter from a query string, ignoring junk', () => {
    expect(netSimFromQuery('?world=lobby&delay=150&jitter=20')).toEqual({ delayMs: 150, jitterMs: 20 })
    expect(netSimFromQuery('?delay=-5&jitter=abc')).toEqual({ delayMs: 0, jitterMs: 0 })
    expect(netSimFromQuery('')).toEqual({ delayMs: 0, jitterMs: 0 })
  })

  it('tells subscribers when it changes, until they unsubscribe', () => {
    const seen: number[] = []
    const off = onNetSim((s) => seen.push(s.delayMs))
    setNetSim({ delayMs: 50, jitterMs: 0 })
    expect(getNetSim()).toEqual({ delayMs: 50, jitterMs: 0 })
    off()
    setNetSim({ delayMs: 300, jitterMs: 0 })
    expect(seen).toEqual([50])
    expect(getNetSim().delayMs).toBe(300)
  })
})
