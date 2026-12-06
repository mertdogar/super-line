// An in-memory Cloudflare Realtime SFU behind a `fetch`, and the `RTCPeerConnection` its peers use. It models what
// the provider depends on, as the real SFU and libdatachannel behaved when probed:
// - server-offer sessions bound to a peer by `renegotiate`;
// - the lowest free id per session, even for publications from 2, odd for subscriptions from 1, an id freed only by
//   closing it: a subscription whose publisher went (peer gone, or publication closed) turns inactive, its
//   subscriber's channel closes, and it keeps its id until the subscriber closes it;
// - per-item `errorCode`s on HTTP 200 (`not_found_track_error`, `repeated_local_track_error` for a second
//   subscription to the same publication, `internal_error` for a session that does not exist), `close_track_error`
//   for an id not held, 410 for a session whose peer is gone;
// - `waitForAck` holding a subscription until its subscriber sends; closing a subscription closes its channel;
// - a message above a subscriber's advertised maximum closing that subscriber's channel silently;
// - libdatachannel's negotiated ids: above 1023 throws; reusing an id that is still open does not throw, it orphans the
//   old channel, which never reports anything again.
// Hooks hold, fail or rewrite calls.

import type { Fetch } from '../src/sfu.js'

const later = (fn: () => void, ms = 0) => void setTimeout(fn, ms)
const SFU_MAX = 1_073_741_823

export interface Call {
  method: string
  op: string
  session?: string
  body: Record<string, unknown> | undefined
}

interface Entry {
  location: 'local' | 'remote'
  dataChannelName: string
  sessionId?: string
  waitForAck?: boolean
}

interface Pub {
  id: number
  name: string
  active: boolean
}

interface Sub {
  id: number
  from: Session
  name: string
  waitForAck: boolean
  acks: number
  active: boolean
}

interface Session {
  id: string
  offeredTo?: FakePeer
  pc?: FakePeer
  gone: boolean
  pubs: Map<string, Pub>
  subs: Map<number, Sub>
}

export class FakeChannel extends EventTarget {
  readyState: RTCDataChannelState = 'connecting'
  binaryType: BinaryType = 'blob'
  bufferedAmount = 0
  orphaned = false
  sent: unknown[] = []

  constructor(
    readonly peer: FakePeer,
    readonly label: string,
    readonly id: number,
    readonly ordered: boolean,
    readonly maxRetransmits: number | null,
  ) {
    super()
  }

  send(data: string | ArrayBufferView): void {
    if (this.readyState !== 'open') throw new Error('InvalidStateError: channel not open')
    const payload = typeof data === 'string' ? data : new Uint8Array(data.buffer, data.byteOffset, data.byteLength).slice()
    const size = typeof payload === 'string' ? new TextEncoder().encode(payload).byteLength : payload.byteLength
    if (size > this.peer.max) throw new TypeError('message too large')
    this.sent.push(payload)
    this.peer.net.route(this, payload)
  }

  close(): void {
    if (this.readyState === 'closed' || this.readyState === 'closing') return
    this.readyState = 'closing'
    later(() => this.ended())
  }

  open(): void {
    if (this.readyState !== 'connecting') return
    this.readyState = 'open'
    this.dispatchEvent(new Event('open'))
  }

  ended(): void {
    if (this.readyState === 'closed' || this.orphaned) return
    this.readyState = 'closed'
    this.dispatchEvent(new Event('close'))
  }

  deliver(data: string | Uint8Array): void {
    if (this.readyState !== 'open' || this.orphaned) return
    const body = typeof data === 'string' ? data : data.slice().buffer
    this.dispatchEvent(new MessageEvent('message', { data: body }))
  }
}

export class FakePeer extends EventTarget {
  static count = 0
  readonly n = ++FakePeer.count
  connectionState: RTCPeerConnectionState = 'new'
  localDescription: RTCSessionDescriptionInit | null = null
  remote: string | undefined
  channels = new Map<number, FakeChannel>()
  orphans: FakeChannel[] = []
  closed = false

  constructor(
    readonly net: FakeSfu,
    readonly owner: string,
    readonly max: number,
  ) {
    super()
  }

  get sctp(): { maxMessageSize: number } | null {
    return this.connectionState === 'connected' ? { maxMessageSize: Math.min(this.max, SFU_MAX) } : null
  }

  async setRemoteDescription(d: RTCSessionDescriptionInit): Promise<void> {
    const id = /a=fake-session:(\S+)/.exec(d.sdp ?? '')?.[1]
    const s = id ? this.net.sessions.get(id) : undefined
    if (d.type !== 'offer' || !s) throw new Error('not an SFU offer')
    this.remote = id
    s.offeredTo = this
  }

  async createAnswer(): Promise<RTCSessionDescriptionInit> {
    return {
      type: 'answer',
      sdp: `v=0\r\na=fake-peer:${this.n}\r\n${this.max === 65_536 ? '' : `a=max-message-size:${this.max}\r\n`}`,
    }
  }

  async setLocalDescription(d: RTCSessionDescriptionInit): Promise<void> {
    this.localDescription = d
  }

  createDataChannel(label: string, init: RTCDataChannelInit = {}): FakeChannel {
    if (!init.negotiated || init.id === undefined) throw new Error('the SFU only uses negotiated channels')
    if (init.id > 1023) throw new Error('libdatachannel error while creating datachannel: DataChannel stream id is too high')
    const old = this.channels.get(init.id)
    if (old && old.readyState !== 'closed') {
      old.orphaned = true
      this.orphans.push(old)
    }
    const ch = new FakeChannel(this, label, init.id, init.ordered ?? true, init.maxRetransmits ?? null)
    this.channels.set(init.id, ch)
    if (this.connectionState === 'connected') later(() => ch.open())
    return ch
  }

  state(s: RTCPeerConnectionState): void {
    if (this.connectionState === s || this.connectionState === 'closed') return
    this.connectionState = s
    this.dispatchEvent(new Event('connectionstatechange'))
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    this.connectionState = 'closed'
    for (const ch of [...this.channels.values(), ...this.orphans]) if (ch.readyState !== 'closed') this.net.leaked++
    this.net.gone(this)
  }
}

export interface FakeSfu {
  sessions: Map<string, Session>
  peers: FakePeer[]
  calls: Call[]
  /** Peer connections closed while one of their channels had not reported its close. */
  leaked: number
  /** Runs before each call is handled; await to hold it, throw to fail it at the network. */
  gate?: (call: Call) => Promise<void> | void
  /** Answer a call yourself. */
  override?: (call: Call) => { status: number; json?: unknown } | undefined
  /** A per-item error code for a `datachannels/new` entry. */
  itemError?: (session: string, entry: Entry) => string | undefined
  fetch: Fetch
  rtc(owner: string, max?: number): new (config?: RTCConfiguration) => RTCPeerConnection
  route(from: FakeChannel, data: string | Uint8Array): void
  gone(peer: FakePeer): void
  /** The peer's network fails: it reports `failed` and the SFU drops its session. */
  kill(peer: FakePeer): void
  session(peer: FakePeer): Session | undefined
  /** Channels still open on live peers, and peers not closed. */
  open(): { peers: number; channels: number }
}

export function fakeSfu(): FakeSfu {
  let ids = 0
  const json = (status: number, body?: unknown) =>
    new Response(body === undefined ? '' : JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

  const net: FakeSfu = {
    sessions: new Map(),
    peers: [],
    calls: [],
    leaked: 0,

    fetch: async (url, init) => {
      const path = new URL(url).pathname.replace(/^\/v1\/apps\/[^/]+/, '')
      const m = /^\/sessions\/([^/]+)(\/.*)?$/.exec(path)
      const session = m && m[1] !== 'new' ? m[1] : undefined
      const call: Call = {
        method: init.method ?? 'GET',
        op: session ? `/sessions/:id${m![2] ?? ''}` : path,
        ...(session ? { session } : {}),
        body: init.body ? (JSON.parse(init.body as string) as Record<string, unknown>) : undefined,
      }
      if (!String((init.headers as Record<string, string>).authorization).startsWith('Bearer ')) return json(401)
      net.calls.push(call)
      const aborted = new Promise<never>((_, reject) =>
        init.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))),
      )
      if (net.gate) await Promise.race([net.gate(call), aborted])
      const custom = net.override?.(call)
      if (custom) return json(custom.status, custom.json)
      return handle(call)
    },

    rtc(owner, max = 262_144) {
      return class extends FakePeer {
        constructor() {
          super(net, owner, max)
          net.peers.push(this)
        }
      } as unknown as new (config?: RTCConfiguration) => RTCPeerConnection
    },

    route(from, data) {
      const s = net.session(from.peer)
      if (!s || s.gone) return
      for (const pub of s.pubs.values()) {
        if (pub.id !== from.id || !pub.active) continue
        for (const t of net.sessions.values())
          for (const sub of t.subs.values()) {
            if (sub.from !== s || sub.name !== pub.name || !sub.active || (sub.waitForAck && !sub.acks)) continue
            const ch = t.pc?.channels.get(sub.id)
            if (!ch) continue
            const size = typeof data === 'string' ? data.length : data.byteLength
            if (size > ch.peer.max) {
              sub.active = false
              later(() => ch.ended())
            } else later(() => ch.deliver(data))
          }
      }
      const sub = s.subs.get(from.id)
      if (sub?.active) sub.acks++
    },

    gone(peer) {
      const s = net.session(peer)
      if (s && !s.gone) {
        s.gone = true
        for (const t of net.sessions.values())
          for (const sub of t.subs.values()) {
            if (sub.from !== s || !sub.active) continue
            sub.active = false
            const ch = t.pc?.channels.get(sub.id)
            if (ch) later(() => ch.ended(), 15)
          }
      }
      for (const ch of peer.channels.values()) later(() => ch.ended())
    },

    kill(peer) {
      peer.state('failed')
      net.gone(peer)
    },

    session(peer) {
      for (const s of net.sessions.values()) if (s.pc === peer) return s
      return undefined
    },

    open() {
      const live = net.peers.filter((p) => !p.closed)
      return {
        peers: live.length,
        channels: live.reduce(
          (n, p) => n + [...p.channels.values(), ...p.orphans].filter((c) => c.readyState !== 'closed').length,
          0,
        ),
      }
    },
  }

  const handle = (call: Call): Response => {
    if (call.op === '/sessions/new') {
      const id = `s${++ids}x`.padEnd(32, '0')
      net.sessions.set(id, { id, gone: false, pubs: new Map(), subs: new Map() })
      return json(201, { sessionId: id })
    }
    const s = net.sessions.get(call.session!)
    if (!s) return json(425, { errorCode: 'session_error' })
    if (s.gone) return json(410, { errorCode: 'session_error' })
    switch (call.op) {
      case '/sessions/:id/datachannels/establish':
        return json(200, {
          requiresImmediateRenegotiation: true,
          dataChannel: { dataChannelName: 'server-events', id: 0 },
          sessionDescription: { type: 'offer', sdp: `v=0\r\na=fake-session:${s.id}\r\na=max-message-size:${SFU_MAX}\r\n` },
        })
      case '/sessions/:id/renegotiate': {
        const sdp = (call.body?.sessionDescription as { sdp?: string } | undefined)?.sdp ?? ''
        const n = Number(/a=fake-peer:(\d+)/.exec(sdp)?.[1])
        const peer = s.offeredTo
        if (!peer || peer.n !== n) return json(400, { errorCode: 'invalid_sdp' })
        s.pc = peer
        later(() => peer.state('connecting'))
        later(() => {
          if (s.gone) return
          peer.state('connected')
          for (const ch of peer.channels.values()) ch.open()
        }, 5)
        return json(200, {})
      }
      case '/sessions/:id/datachannels/new': {
        const entries = (call.body?.dataChannels as Entry[] | undefined) ?? []
        if (new Set(entries.map((e) => e.location)).size !== 1) return json(400, { errorCode: 'invalid_request' })
        return json(200, {
          dataChannels: entries.map((e) => {
            const code = net.itemError?.(s.id, e)
            if (code) return { ...e, errorCode: code, errorDescription: 'injected' }
            if (s.pc?.connectionState !== 'connected') return { ...e, errorCode: 'session_error' }
            if (e.location === 'local') {
              const pub: Pub = { id: lowest(2, [...s.pubs.values()].map((p) => p.id)), name: e.dataChannelName, active: true }
              s.pubs.set(pub.name, pub)
              return { location: 'local', dataChannelName: pub.name, id: pub.id }
            }
            const from = net.sessions.get(e.sessionId ?? '')
            if (!from) return { ...e, errorCode: 'internal_error', errorDescription: 'Backend error' }
            if ([...s.subs.values()].some((x) => x.from === from && x.name === e.dataChannelName))
              return { ...e, errorCode: 'repeated_local_track_error' }
            const pub = from.pubs.get(e.dataChannelName)
            if (from.gone || from.pc?.connectionState !== 'connected' || !pub?.active)
              return { ...e, errorCode: 'not_found_track_error' }
            const id = lowest(1, [...s.subs.keys()])
            const sub: Sub = { id, from, name: pub.name, waitForAck: !!e.waitForAck, acks: 0, active: true }
            s.subs.set(sub.id, sub)
            return { location: 'remote', sessionId: from.id, dataChannelName: pub.name, id: sub.id }
          }),
        })
      }
      case '/sessions/:id/datachannels/close': {
        const items = ((call.body?.dataChannels as { id: number }[] | undefined) ?? []).map(({ id }) => {
          const pub = [...s.pubs.values()].find((p) => p.id === id && p.active)
          const sub = s.subs.get(id)
          if (pub) {
            s.pubs.delete(pub.name)
            for (const t of net.sessions.values())
              for (const other of t.subs.values())
                if (other.from === s && other.name === pub.name && other.active) {
                  other.active = false
                  const ch = t.pc?.channels.get(other.id)
                  if (ch) later(() => ch.ended())
                }
            return { location: 'local', dataChannelName: pub.name, id }
          }
          if (sub) {
            s.subs.delete(id)
            const ch = s.pc?.channels.get(id)
            if (ch) later(() => ch.ended())
            return { location: 'remote', dataChannelName: sub.name, id, sessionId: sub.from.id }
          }
          return {
            location: 'remote',
            dataChannelName: '',
            id,
            errorCode: 'close_track_error',
            errorDescription: "DataChannel doesn't exist or was already closed",
            sessionId: '',
          }
        })
        return json(200, { dataChannels: items })
      }
    }
    return json(404, { errorCode: 'not_found' })
  }

  return net
}

const lowest = (from: number, used: number[]): number => {
  let id = from
  while (used.includes(id)) id += 2
  return id
}
