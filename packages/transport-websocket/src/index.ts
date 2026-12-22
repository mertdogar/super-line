import type { IncomingMessage, Server as HttpServer } from 'node:http'
import type { Duplex } from 'node:stream'
import { getLogger } from '@logtape/logtape'
import { WebSocketServer, type PerMessageDeflateOptions, type RawData, type WebSocket as WsServerSocket } from 'ws'
import {
  SuperLineError,
  type RawConn,
  type ServerTransport,
  type ClientTransport,
  type Handshake,
  type AuthOutcome,
  type ReservedConnection,
} from '@super-line/core'

const logAuth = getLogger(['super-line', 'transport-websocket', 'auth'])
const logSocket = getLogger(['super-line', 'transport-websocket', 'socket'])

// An `error` event nobody listens for throws out of the socket and ends the process. A peer can cause one at will
// (a reset, a broken frame), and the socket closes by itself afterwards, so all that is left to do is report it.
const reportSocketError = (error: Error): void => logSocket.debug('socket error {error}', { error })

/** Backpressure policy for the WS server: what to do when a connection's send buffer grows too large. */
export interface Backpressure {
  /** Buffer size (bytes) above which {@link Backpressure.onExceed} kicks in. */
  maxBufferedBytes: number
  /** `'close'` (default) drops the connection with code 1013; `'drop'` skips the frame. */
  onExceed?: 'close' | 'drop'
}

/** Options for {@link webSocketServerTransport}. */
export interface WebSocketServerTransportOptions {
  /** The `http.Server` to attach to (compose with Express/Fastify/Hono). */
  server?: HttpServer
  /** Only handle upgrades for this pathname; others are left untouched. */
  path?: string
  /** Guard against slow consumers: when a connection's send buffer exceeds the limit, close or drop. */
  backpressure?: Backpressure
  /**
   * Compress frames for clients that offer `permessage-deflate` (browsers do). Off by default: it trades server
   * CPU and memory per connection for bytes. `true` uses `ws`'s defaults; an object is passed to `ws` as is.
   */
  perMessageDeflate?: boolean | PerMessageDeflateOptions
}

/** Options for {@link webSocketClientTransport}. */
export interface WebSocketClientTransportOptions {
  /** The server URL, e.g. `ws://localhost:3000`. */
  url: string
  /** Override the WebSocket implementation (defaults to `globalThis.WebSocket`). */
  WebSocket?: typeof WebSocket
}

/** A WebSocket server transport: attaches to an `http.Server` and accepts upgrades. */
export function webSocketServerTransport(opts: WebSocketServerTransportOptions = {}): ServerTransport {
  let hooks: Parameters<ServerTransport['start']>[0] | undefined
  let upgradeHandler: ((req: IncomingMessage, socket: Duplex, head: Buffer) => void) | undefined
  let stopped = false

  // reserved connection classes the server declared via the start hooks (e.g. the inspector plugin's)
  const negotiable = (): ReservedConnection[] => hooks?.reserved ?? []

  // echo a reserved subprotocol the browser offered, so the WS handshake completes. Runs per-upgrade
  // (after start), so reading `hooks.reserved` is safe even though the server is built before start().
  const wss = new WebSocketServer({
    noServer: true,
    perMessageDeflate: opts.perMessageDeflate ?? false,
    handleProtocols: (protocols) => {
      for (const rc of negotiable()) if (rc.subprotocol && protocols.has(rc.subprotocol)) return rc.subprotocol
      return false
    },
  })

  // the reserved class for this upgrade, if one matches (by subprotocol, then by handshake)
  function reservedFor(req: IncomingMessage): ReservedConnection | undefined {
    const list = negotiable()
    if (list.length === 0) return undefined
    const raw = req.headers['sec-websocket-protocol']
    const offered = raw ? (Array.isArray(raw) ? raw.join(',') : raw).split(',').map((p) => p.trim()) : []
    for (const rc of list) if (rc.subprotocol && offered.includes(rc.subprotocol)) return rc
    if (list.some((rc) => rc.match)) {
      const handshake = buildHandshake(req)
      for (const rc of list) if (rc.match?.(handshake)) return rc
    }
    return undefined
  }

  async function handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): Promise<void> {
    if (opts.path) {
      const { pathname } = new URL(req.url ?? '/', 'http://localhost')
      if (pathname !== opts.path) return
    }
    socket.on('error', reportSocketError)
    const completeUpgrade = (use: (ws: WsServerSocket) => void): void => {
      wss.handleUpgrade(req, socket, head, (ws) => {
        ws.on('error', reportSocketError)
        use(ws)
      })
    }
    const accept = (auth: AuthOutcome): void => {
      completeUpgrade((ws) => hooks!.onConnection(wsServerRawConn(ws, opts.backpressure), auth))
    }
    const reserved = reservedFor(req)
    if (reserved) {
      // A reserved (plugin-owned) class short-circuits the HOST's authenticate — it resolves contract roles and
      // this role is deliberately not one. The class authorizes its own admission instead (ADR-0022); with no
      // hook declared, admission stays unconditional with an empty ctx.
      let ctx: unknown = {}
      if (reserved.authenticate) {
        try {
          ctx = (await reserved.authenticate(buildHandshake(req))) ?? {}
        } catch (err) {
          // Deliberately NOT a 401 on the upgrade: a refused handshake reaches a browser as a bare code 1006,
          // indistinguishable from an unreachable host, so a client cannot stop retrying a bad credential.
          // Complete the upgrade and close 4401 instead — `onConnection` never fires, so the core never sees it.
          logAuth.warning('reserved connection rejected for role={role} {error}', { role: reserved.role, error: err })
          const reason = err instanceof Error && err.message ? err.message : 'unauthorized'
          completeUpgrade((ws) => ws.close(4401, truncateReason(reason)))
          return
        }
      }
      if (stopped) {
        socket.destroy() // stopped while authorizing — drop instead of accepting on a dead server
        return
      }
      accept({ role: reserved.role, ctx })
      return
    }
    let auth: AuthOutcome
    try {
      auth = await hooks!.authenticate(buildHandshake(req))
    } catch (err) {
      // Logged via LogTape (off by default), not console — an app whose authenticate throws per-attempt would
      // otherwise flood stderr.
      logAuth.warning('authenticate threw — refusing the connection {error}', { error: err })
      // A thrown UNAUTHORIZED refuses the credential: close 4401 after the upgrade, as for a reserved class, so
      // the client can stop retrying it. Anything else may be transient (a down auth store), so it stays a 401
      // the client keeps retrying.
      if (err instanceof SuperLineError && err.code === 'UNAUTHORIZED') {
        completeUpgrade((ws) => ws.close(4401, truncateReason(err.message || 'unauthorized')))
        return
      }
      socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n')
      socket.destroy()
      return
    }
    if (stopped) {
      socket.destroy() // the transport was stopped while authenticating — drop instead of accepting on a dead server
      return
    }
    accept(auth)
  }

  return {
    start(h) {
      hooks = h
      if (opts.server) {
        upgradeHandler = (req, socket, head) => {
          handleUpgrade(req, socket, head).catch((error: unknown) => {
            logSocket.warning('upgrade failed {error}', { error }) // e.g. a request target that is not a URL
            socket.destroy()
          })
        }
        opts.server.on('upgrade', upgradeHandler)
      }
    },
    async stop() {
      stopped = true
      if (opts.server && upgradeHandler) opts.server.removeListener('upgrade', upgradeHandler)
      await new Promise<void>((resolve) => wss.close(() => resolve()))
    },
  }
}

/** A WebSocket client transport: dials one server URL per `connect`. */
export function webSocketClientTransport(opts: WebSocketClientTransportOptions): ClientTransport {
  const resolved = opts.WebSocket ?? (globalThis.WebSocket as typeof WebSocket | undefined)
  if (!resolved) throw new Error('No WebSocket implementation found; pass opts.WebSocket')
  const WS: typeof WebSocket = resolved
  return {
    connect(handshakeParams, hooks) {
      const ws = new WS(buildUrl(opts.url, handshakeParams))
      ws.binaryType = 'arraybuffer'
      // A dead socket must report exactly one close, whichever event announces it. On **Node 22** the global
      // WebSocket (undici) fires ONLY `error` when a dial is refused — no `close` ever follows — so a
      // transport listening for `close` alone leaves the core with no reconnect signal and the client dead
      // for the life of the process. Browsers and Node 24 fire `error` THEN `close`, which is why the gap is
      // invisible on a modern dev machine and fatal in a `node:22` container. Hence the latch: whichever
      // event arrives first announces, the second is dropped, so a failure never schedules two reconnects.
      let announced = false
      const announceClose = (code: number, reason?: string): void => {
        if (announced) return
        announced = true
        hooks.onClose(code, reason)
      }
      ws.onopen = () => hooks.onOpen()
      ws.onmessage = (event: MessageEvent) => hooks.onMessage(toClientBytes(event.data))
      ws.onclose = (event: CloseEvent) => announceClose(event.code, event.reason)
      ws.onerror = () => announceClose(1006) // abnormal: the spec gives a failed handshake no close code
      return {
        get writable() {
          return ws.readyState === WS.OPEN
        },
        send(bytes) {
          if (ws.readyState === WS.OPEN) ws.send(bytes)
        },
        onMessage() {}, // client core uses the hooks passed to connect()
        onClose() {},
        onDrain() {},
        close(code, reason) {
          ws.close(code, reason)
        },
        terminate() {
          ws.close() // browser WebSocket has no hard terminate
        },
      } satisfies RawConn
    },
  }
}

/** Wrap a `ws` socket as a {@link RawConn} (the server transport's per-connection adapter). Exported for tests. */
export function wsServerRawConn(ws: WsServerSocket, backpressure?: Backpressure): RawConn {
  // true => the frame was handled by the backpressure policy and must not be sent
  function overBackpressure(): boolean {
    if (!backpressure || ws.bufferedAmount <= backpressure.maxBufferedBytes) return false
    if (backpressure.onExceed === 'drop') {
      console.warn('[super-line] dropping frame: connection over backpressure limit')
      return true
    }
    ws.close(1013) // 'close' (default): too much backlog
    return true
  }
  return {
    get writable() {
      return ws.readyState === ws.OPEN
    },
    send(bytes) {
      if (ws.readyState !== ws.OPEN || overBackpressure()) return
      ws.send(bytes)
    },
    onMessage(cb) {
      ws.on('message', (data: RawData, isBinary: boolean) => cb(toWire(data, isBinary)))
    },
    onClose(cb) {
      ws.on('close', (code: number, reason: Buffer) => cb(code, reason.toString()))
    },
    onDrain() {},
    close(code, reason) {
      ws.close(code, reason)
    },
    terminate() {
      ws.terminate()
    },
  }
}

// A close reason rides the control frame, capped at 123 bytes by RFC 6455 — `ws` throws above it.
function truncateReason(reason: string): string {
  const encoded = new TextEncoder().encode(reason)
  if (encoded.length <= 123) return reason
  return new TextDecoder().decode(encoded.slice(0, 123)).replace(/�$/, '')
}

function buildHandshake(req: IncomingMessage): Handshake {
  const url = new URL(req.url ?? '/', 'http://localhost')
  const query: Record<string, string> = {}
  for (const [k, v] of url.searchParams) query[k] = v
  return { transport: 'websocket', headers: req.headers, query, raw: req }
}

function buildUrl(url: string, params: Record<string, string>): string {
  if (Object.keys(params).length === 0) return url
  const u = new URL(url)
  for (const [key, value] of Object.entries(params)) u.searchParams.set(key, value)
  return u.toString()
}

const encoder = new TextEncoder()
function toClientBytes(data: string | ArrayBuffer | Blob): Uint8Array {
  if (typeof data === 'string') return encoder.encode(data)
  if (data instanceof ArrayBuffer) return new Uint8Array(data)
  return new Uint8Array() // binaryType is 'arraybuffer', so Blob should not occur
}

function toWire(data: RawData, _isBinary: boolean): Uint8Array {
  if (Array.isArray(data)) return new Uint8Array(Buffer.concat(data))
  if (data instanceof ArrayBuffer) return new Uint8Array(data)
  return new Uint8Array(data as Buffer)
}
