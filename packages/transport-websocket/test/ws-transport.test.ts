import http from 'node:http'
import { connect, type AddressInfo, type Socket } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { WebSocket } from 'ws'
import { INSPECTOR_SUBPROTOCOL, SuperLineError, type AuthOutcome, type Handshake, type RawConn, type ReservedConnection } from '@super-line/core'
import { webSocketServerTransport, webSocketClientTransport, type WebSocketClientTransportOptions } from '../src/index.js'
import { unhandledDuring } from '../../core/test/unhandled.js'
import { tick, waitFor } from '../../core/test/wait.js'

const dec = new TextDecoder()
const cleanups: Array<() => Promise<void> | void> = []
afterEach(async () => {
  for (const fn of cleanups.splice(0)) await fn()
})

async function listen(
  authenticate: (h: Handshake) => Promise<AuthOutcome>,
  onConnection: (raw: RawConn, auth: AuthOutcome) => void,
  reserved?: ReservedConnection[],
  perMessageDeflate?: boolean,
) {
  const server = http.createServer()
  const transport = webSocketServerTransport({ server, perMessageDeflate })
  await transport.start({ authenticate, onConnection, reserved })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const { port } = server.address() as AddressInfo
  cleanups.push(async () => {
    await transport.stop()
    await new Promise<void>((r) => server.close(() => r()))
  })
  return { url: `ws://127.0.0.1:${port}`, transport }
}

describe('websocket transport', () => {
  it('compresses frames only when perMessageDeflate is on', async () => {
    const negotiated = async (on?: boolean): Promise<string> => {
      const { url } = await listen(async () => ({ role: 'user', ctx: {} }), () => {}, undefined, on)
      const ws = new WebSocket(url)
      await new Promise<void>((resolve, reject) => ws.once('open', () => resolve()).once('error', reject))
      const { extensions } = ws
      ws.terminate()
      return extensions
    }
    expect(await negotiated()).toBe('')
    expect(await negotiated(true)).toContain('permessage-deflate')
  })

  it('builds a Handshake from the URL query and round-trips bytes both ways', async () => {
    let seen: Handshake | undefined
    const serverMsgs: string[] = []
    const { url } = await listen(
      async (h) => {
        seen = h
        return { role: h.query.role!, ctx: { token: h.query.token } }
      },
      (raw) => {
        raw.onMessage((b) => {
          serverMsgs.push(dec.decode(b))
          raw.send('pong:' + dec.decode(b))
        })
      },
    )

    const clientMsgs: string[] = []
    let opened = false
    const transport = webSocketClientTransport({ url })
    const raw = transport.connect(
      { role: 'user', token: 'abc' },
      {
        onOpen: () => (opened = true),
        onMessage: (b) => clientMsgs.push(dec.decode(b)),
        onClose: () => {},
        onDrain: () => {},
      },
    )
    cleanups.unshift(() => raw.close()) // close the client before the server it connects to

    await waitFor(() => opened)
    expect(seen?.transport).toBe('websocket')
    expect(seen?.query).toMatchObject({ role: 'user', token: 'abc' })

    raw.send('hi')
    await waitFor(() => clientMsgs.length === 1)
    expect(serverMsgs).toEqual(['hi'])
    expect(clientMsgs).toEqual(['pong:hi'])
  })

  it('rejects with a 401 (no upgrade) when authenticate throws', async () => {
    let connected = 0
    const { url } = await listen(
      async () => {
        throw new Error('denied')
      },
      () => connected++,
    )

    const ws = new WebSocket(`${url}/?role=user`)
    const result = await new Promise<string>((resolve) => {
      ws.on('open', () => resolve('open'))
      ws.on('error', () => resolve('error'))
      ws.on('unexpected-response', (_req, res) => resolve('status:' + res.statusCode))
    })
    expect(['error', 'status:401']).toContain(result)
    expect(connected).toBe(0)
  })

  it('refuses a thrown UNAUTHORIZED AFTER the upgrade with 4401, so a client can tell it from a dead host', async () => {
    let connected = 0
    const { url } = await listen(
      async () => {
        throw new SuperLineError('UNAUTHORIZED', 'revoked')
      },
      () => connected++,
    )
    const ws = new WebSocket(`${url}/?role=user`)
    const closed = await new Promise<{ code: number; reason: string }>((resolve) =>
      ws.on('close', (code, reason) => resolve({ code, reason: reason.toString() })),
    )
    expect(closed).toEqual({ code: 4401, reason: 'revoked' })
    const clientClose = await new Promise<{ code: number; reason?: string }>((resolve) =>
      webSocketClientTransport({ url }).connect(
        { role: 'user' },
        { onOpen: () => {}, onMessage: () => {}, onClose: (code, reason) => resolve({ code, reason }), onDrain: () => {} },
      ),
    )
    expect(clientClose).toEqual({ code: 4401, reason: 'revoked' })
    expect(connected).toBe(0)
  })

  it('accepts a reserved (subprotocol) connection without authenticate', async () => {
    let authCalls = 0
    let inspectorAuth: AuthOutcome | undefined
    const { url } = await listen(
      async () => {
        authCalls++
        return { role: 'user', ctx: {} }
      },
      (_raw, auth) => {
        inspectorAuth = auth
      },
      [{ role: 'inspector', subprotocol: INSPECTOR_SUBPROTOCOL }],
    )

    const ws = new WebSocket(url, 'superline.inspector.v1')
    await new Promise<void>((resolve, reject) => {
      ws.on('open', () => resolve())
      ws.on('error', reject)
    })
    await waitFor(() => inspectorAuth !== undefined)
    expect(inspectorAuth?.role).toBe('inspector')
    expect(authCalls).toBe(0)
    ws.close()
  })

  /**
   * A failed dial is the ONLY close signal the core gets for a server that is not up yet, and it is what
   * schedules the reconnect. The two cases below are the two real-world event sequences; the fakes pin them
   * deterministically because which one you get depends on the runtime — **Node 22's undici fires `error`
   * alone**, while browsers and Node 24 fire `error` then `close`. A live refused-dial test would therefore
   * pass on a Node 24 dev machine while the Node 22 containers this repo actually ships stayed broken.
   */
  class ScriptedWs {
    static OPEN = 1
    static script: 'error-only' | 'error-then-close' = 'error-only'
    readyState = 0
    binaryType = ''
    onopen: (() => void) | null = null
    onmessage: ((event: unknown) => void) | null = null
    onclose: ((event: { code: number }) => void) | null = null
    onerror: (() => void) | null = null
    constructor(public url: string) {
      queueMicrotask(() => {
        this.onerror?.()
        if (ScriptedWs.script === 'error-then-close') this.onclose?.({ code: 1006 })
      })
    }
    send(): void {}
    close(): void {}
  }

  const dialWith = async (script: 'error-only' | 'error-then-close'): Promise<number[]> => {
    ScriptedWs.script = script
    const closes: number[] = []
    let opened = false
    webSocketClientTransport({
      url: 'ws://127.0.0.1:1',
      WebSocket: ScriptedWs as unknown as WebSocketClientTransportOptions['WebSocket'],
    }).connect(
      { role: 'user' },
      {
        onOpen: () => {
          opened = true
        },
        onMessage: () => {},
        onClose: (code) => closes.push(code),
        onDrain: () => {},
      },
    )
    await waitFor(() => closes.length > 0)
    await new Promise((r) => setTimeout(r, 20)) // let a second announcement land, if one is coming
    expect(opened).toBe(false)
    return closes
  }

  it('announces a close when the socket reports only an error (Node 22 undici)', async () => {
    expect(await dialWith('error-only')).toEqual([1006])
  })

  it('announces a close exactly once when the socket fires both error and close', async () => {
    // Two announcements would schedule two reconnects and double the dial rate on every failure.
    expect(await dialWith('error-then-close')).toEqual([1006])
  })

  it('reports a real refused dial as a close', async () => {
    // bind and immediately release a port, so nothing is listening on an address that was valid a moment ago
    const probe = http.createServer()
    await new Promise<void>((r) => probe.listen(0, '127.0.0.1', r))
    const { port } = probe.address() as AddressInfo
    await new Promise<void>((r) => probe.close(() => r()))

    const closes: number[] = []
    webSocketClientTransport({ url: `ws://127.0.0.1:${port}` }).connect(
      { role: 'user' },
      { onOpen: () => {}, onMessage: () => {}, onClose: (code) => closes.push(code), onDrain: () => {} },
    )
    await waitFor(() => closes.length > 0)
    expect(closes).toEqual([1006])
  })
})

describe('websocket transport, hostile peers', () => {
  const upgradeRequest = (target: string, protocol?: string): string =>
    [
      `GET ${target} HTTP/1.1`,
      'Host: x',
      'Connection: Upgrade',
      'Upgrade: websocket',
      'Sec-WebSocket-Version: 13',
      'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==',
      ...(protocol ? [`Sec-WebSocket-Protocol: ${protocol}`] : []),
      '',
      '',
    ].join('\r\n')
  const invalidWebSocketFrame = Buffer.from([0xf1, 0x80, 0, 0, 0, 0])

  async function openSocket(url: string): Promise<Socket> {
    const socket = connect(Number(new URL(url).port), '127.0.0.1').on('error', () => {})
    await new Promise<void>((resolve) => socket.once('connect', () => resolve()))
    cleanups.unshift(() => void socket.destroy())
    return socket
  }

  it('closes a connection that breaks the WebSocket protocol, and only that one', async () => {
    const closes: number[] = []
    const { url } = await listen(async () => ({ role: 'user', ctx: {} }), (raw) => raw.onClose((code) => closes.push(code)))
    const unhandled = await unhandledDuring(async () => {
      const socket = await openSocket(url)
      socket.write(upgradeRequest('/'))
      await new Promise((resolve) => socket.once('data', resolve))
      socket.write(invalidWebSocketFrame)
      await waitFor(() => closes.length === 1)
    })
    expect(unhandled).toEqual([])
  })

  it('survives a refused connection that breaks the protocol while it is being closed', async () => {
    const { url } = await listen(
      async () => {
        throw new SuperLineError('UNAUTHORIZED', 'no')
      },
      () => {},
    )
    const unhandled = await unhandledDuring(async () => {
      const socket = await openSocket(url)
      socket.write(upgradeRequest('/'))
      await new Promise((resolve) => socket.once('data', resolve))
      socket.write(invalidWebSocketFrame)
    })
    expect(unhandled).toEqual([])
  })

  it('survives a socket reset while authenticate is pending', async () => {
    let pending = 0
    const { url } = await listen(
      async () => {
        pending++
        await tick(100)
        return { role: 'user', ctx: {} }
      },
      () => {},
    )
    const unhandled = await unhandledDuring(async () => {
      const socket = await openSocket(url)
      socket.write(upgradeRequest('/'))
      await waitFor(() => pending === 1)
      socket.resetAndDestroy()
      await tick(200)
    })
    expect(unhandled).toEqual([])
  })

  it('drops an upgrade whose request target is not a URL', async () => {
    const server = http.createServer()
    const transport = webSocketServerTransport({ server, path: '/ws' })
    await transport.start({ authenticate: async () => ({ role: 'user', ctx: {} }), onConnection: () => {} })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    cleanups.push(async () => {
      await transport.stop()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    })
    const unhandled = await unhandledDuring(async () => {
      const socket = await openSocket(`ws://127.0.0.1:${(server.address() as AddressInfo).port}`)
      const closed = new Promise((resolve) => socket.once('close', resolve))
      socket.write(upgradeRequest('//'))
      await closed
    })
    expect(unhandled).toEqual([])
  })
})
