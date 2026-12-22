import { afterEach, describe, expect, it, vi } from 'vitest'
import { defineContract, type ClientTransport } from '@super-line/core'
import { backoffDelay, createSuperLineClient } from '@super-line/client'

const opts = { baseMs: 100, maxMs: 2000, factor: 2 }

describe('backoffDelay (exponential + full jitter)', () => {
  it('stays within [raw/2, raw] and never exceeds maxMs', () => {
    for (let attempt = 0; attempt < 10; attempt++) {
      const raw = Math.min(opts.maxMs, opts.baseMs * opts.factor ** attempt)
      for (let i = 0; i < 50; i++) {
        const d = backoffDelay(attempt, opts)
        expect(d).toBeGreaterThanOrEqual(raw / 2)
        expect(d).toBeLessThanOrEqual(raw)
        expect(d).toBeLessThanOrEqual(opts.maxMs)
      }
    }
  })

  it('caps at maxMs for large attempts', () => {
    expect(backoffDelay(50, opts)).toBeLessThanOrEqual(opts.maxMs)
    expect(backoffDelay(50, opts)).toBeGreaterThanOrEqual(opts.maxMs / 2)
  })
})

describe('reconnect backoff', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('keeps growing while the server only accepts and closes, and starts over once a frame arrives', () => {
    vi.useFakeTimers()
    let greets = false
    const acceptThenClose: ClientTransport = {
      connect: (_params, hooks) => {
        setTimeout(() => {
          hooks.onOpen()
          if (greets) hooks.onMessage(new TextEncoder().encode(JSON.stringify({ t: 'ping' })))
          hooks.onClose(1013)
        }, 0)
        return { send: () => {}, close: () => {}, terminate: () => {} } as unknown as ReturnType<ClientTransport['connect']>
      },
    }
    const attempts: (number | undefined)[] = []
    const client = createSuperLineClient(defineContract({ roles: { user: {} } }), {
      transport: acceptThenClose,
      role: 'user',
      reconnectBaseMs: 100,
      reconnectMaxMs: 2000,
      plugins: [
        {
          name: 'retries',
          onClientSideEvent: (event) => {
            if (event.k === 'conn' && event.phase === 'retry') attempts.push(event.attempt)
          },
        },
      ],
    })
    vi.advanceTimersToNextTimer()
    const waitAndReconnect = () => vi.advanceTimersToNextTimer().advanceTimersToNextTimer()
    for (let retry = 0; retry < 4; retry++) waitAndReconnect()
    expect(attempts).toEqual([1, 2, 3, 4, 5])

    greets = true
    waitAndReconnect()
    expect(attempts).toEqual([1, 2, 3, 4, 5, 1])
    client.close()
  })
})
