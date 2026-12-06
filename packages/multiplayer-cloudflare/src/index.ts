import { getLogger } from '@logtape/logtape'
import type { FastPathServer, FastPathServerLink } from '@super-line/plugin-multiplayer'
import {
  ICE_SERVERS,
  LOSSY,
  MAX_BYTES,
  ack,
  answer,
  bytes,
  connected,
  maxMessageSize,
  opened,
  sctpMax,
  shut,
  type ClientSignal,
  type Rtc,
  type ServerSignal,
} from './shared.js'
import { SfuError, sessionQueue, sfuApi, type Fetch, type SessionQueue } from './sfu.js'

export { SfuError } from './sfu.js'
export type { ClientSignal, ServerSignal } from './shared.js'

const log = getLogger(['super-line', 'multiplayer-cloudflare', 'server'])

export interface CloudflareFastPathOptions {
  /** The Realtime SFU app id. */
  appId: string
  /** The app's API token. It stays in this process: the browser half never sees it. */
  token: string
  /** Default `globalThis.fetch`. */
  fetch?: Fetch
  /** The `RTCPeerConnection` constructor. Default: node-datachannel's polyfill. */
  rtc?: Rtc
  /** Default Cloudflare's STUN server. */
  iceServers?: RTCIceServer[]
  /**
   * Each SFU API call fails after this long. Default 10000 ms: most calls take 80–230 ms, a few 13–17 s, and a seat's
   * setup has 10 s on the client before it gives up anyway. A call that times out may still take effect at the SFU;
   * the channel id it may hold counts against the session's seats.
   */
  timeoutMs?: number
}

export interface CloudflareFastPath extends FastPathServer {
  /** Seats holding a fast path now, set up or setting up. */
  readonly seats: number
  /** Frames dropped because the seat's channel still held about a frame unsent. */
  readonly framesDropped: number
  /** Close every link, then the server's own peer. Opens after this fail. */
  close(): Promise<void>
}

/**
 * About 511 channel ids each way fit one peer connection, and each seat uses one each way, so one SFU session carries
 * at most this many seats. A session whose ids may have leaked (calls that timed out, closes that failed) is retired
 * once its seats have gone, and a fresh one takes the new seats.
 */
export const MAX_SEATS = 500

const SETUP_MS = 15_000
const CONNECT_MS = 10_000
const MAX_SDP = 16_384

/** A tick's frames go out in up to five slices, as the spike's 100-seat run did (p99 99 ms at once, 44 ms spread). */
const SLICES = 5
/** Frames that go out back to back before spreading starts: the spike's slice size. */
const SLICE_MIN = 20
const MAX_GAP_MS = 10

interface Hub {
  session: string
  pc: RTCPeerConnection
  queue: SessionQueue
  maxBytes: number
  links: Set<Link>
  /** Channel ids on this session whose fate is unknown: they may still be held. */
  lost: number
  /** Takes no new seats; closes once its last seat has gone. */
  retiring: boolean
  /** Which link holds each channel id on this peer connection. */
  ids: Map<number, Link>
  dead: boolean
}

interface Link extends FastPathServerLink {
  readonly maxBytes: number | undefined
  fail(reason: string): void
}

const NEXT = { open: 'answer', answer: 'connected', connected: 'done' } as const
type Step = keyof typeof NEXT | 'done'

class InvalidSignal extends Error {
  constructor() {
    super('Invalid fast-path signal')
    this.name = 'InvalidSignal'
  }
}

const read = (payload: unknown, t: ClientSignal['t']): string | undefined => {
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) throw new InvalidSignal()
  const p = payload as Record<string, unknown>
  const keys = Object.keys(p).length
  if (p.t !== t) throw new InvalidSignal()
  if (t !== 'answer') {
    if (keys !== 1) throw new InvalidSignal()
    return undefined
  }
  if (keys !== 2 || typeof p.sdp !== 'string' || p.sdp.length > MAX_SDP || !p.sdp.startsWith('v=0'))
    throw new InvalidSignal()
  return p.sdp
}

const within = <T>(promise: Promise<T>, ms: number, what: string): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined
  return Promise.race([
    promise,
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${what} within ${ms} ms`)), ms)
    }),
  ]).finally(() => clearTimeout(timer))
}

const reasonOf = (error: unknown): string => (error instanceof Error ? error.message : String(error))

/**
 * Spreads a burst of frame sends: a burst of n goes out in slices of max(20, n/5), the first at once (a microtask
 * after the tick's send loop, so a lone seat waits for no timer), the rest a fifth of the time between bursts apart,
 * at most 10 ms. A newer frame for a seat still waiting replaces the older one in place.
 */
function pacer() {
  const pending = new Map<object, () => void>()
  let flushing = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let last = 0
  let period = 50
  let per = SLICE_MIN

  const step = (): void => {
    timer = undefined
    let n = per
    for (const [key, write] of pending) {
      if (n-- === 0) break
      pending.delete(key)
      write()
    }
    if (pending.size) timer = setTimeout(step, Math.min(MAX_GAP_MS, period / SLICES))
  }

  return {
    push(key: object, write: () => void): void {
      pending.set(key, write)
      if (flushing || timer) return
      flushing = true
      queueMicrotask(() => {
        flushing = false
        const now = performance.now()
        if (last) period = Math.min(1_000, now - last)
        last = now
        per = Math.max(SLICE_MIN, Math.ceil(pending.size / SLICES))
        step()
      })
    },
    clear(): void {
      pending.clear()
      clearTimeout(timer)
      timer = undefined
    },
  }
}

/** The server half: one SFU session and one peer for this process, one frame and one input channel per seat. */
export function cloudflareFastPath(opts: CloudflareFastPathOptions): CloudflareFastPath {
  const api = sfuApi(opts.appId, opts.token, opts.fetch ?? ((input, init) => globalThis.fetch(input, init)), opts.timeoutMs ?? 10_000)
  const iceServers = opts.iceServers ?? ICE_SERVERS
  const live = new Set<Link>()
  const closing = new Set<Promise<unknown>>()
  const pace = pacer()
  let current: Hub | undefined
  let connecting: Promise<Hub> | undefined
  let closed = false
  let framesDropped = 0

  const track = (p: Promise<unknown>): void => {
    const settled: Promise<unknown> = p.then(
      () => closing.delete(settled),
      () => closing.delete(settled),
    )
    closing.add(settled)
  }

  const die = (h: Hub, why: string): void => {
    if (h.dead) return
    h.dead = true
    if (current === h) current = undefined
    if (why === 'retired') log.info('Retired server session {session}', { session: h.session })
    else if (!closed) log.error('The server peer {why}; every fast path on it goes down', { why })
    for (const l of h.links) l.fail(`the server peer ${why}`)
    track(Promise.allSettled(closing).then(() => shut([], h.pc)))
  }

  const retire = (h: Hub): void => {
    if (!h.retiring) log.warn('Server session {session} may hold {lost} leaked channel ids; retiring it', { session: h.session, lost: h.lost })
    h.retiring = true
    if (current === h) current = undefined
    if (!h.links.size) die(h, 'retired')
  }

  /** A server-session call whose outcome is unknown, or a close that failed, may leave an id held. */
  const counted = <T>(h: Hub, p: Promise<T>): Promise<T> =>
    p.catch((error: unknown) => {
      if (error instanceof SfuError && error.unknown) {
        h.lost++
        if (h.links.size + h.lost >= MAX_SEATS) retire(h)
      }
      throw error
    })

  const closeId = (h: Hub, id: number): Promise<unknown> =>
    h.dead
      ? Promise.resolve()
      : h.queue.close(id).catch((error: unknown) => {
          log.warn('Closing channel {id} failed: {error}', { id, error })
          h.lost++
          if (h.links.size + h.lost >= MAX_SEATS) retire(h)
        })

  const connectHub = async (): Promise<Hub> => {
    const Peer = opts.rtc ?? ((await import('node-datachannel/polyfill')).RTCPeerConnection as unknown as Rtc)
    const session = await api.newSession()
    const offer = await api.establish(session)
    const pc = new Peer({ iceServers })
    try {
      const sdp = await answer(pc, offer)
      await api.renegotiate(session, sdp)
      await within(connected(pc), CONNECT_MS, 'The server peer did not connect')
      const h: Hub = {
        session,
        pc,
        queue: sessionQueue(api, session),
        maxBytes: Math.min(MAX_BYTES, maxMessageSize(sdp), sctpMax(pc)),
        links: new Set(),
        lost: 0,
        retiring: false,
        ids: new Map(),
        dead: false,
      }
      pc.addEventListener('connectionstatechange', () => {
        const s = pc.connectionState
        if (s === 'failed' || s === 'closed') die(h, s)
      })
      if (closed) die(h, 'closed')
      return h
    } catch (error) {
      pc.close()
      throw error
    }
  }

  const hub = (): Promise<Hub> => {
    if (current && !current.dead && current.links.size + current.lost >= MAX_SEATS) retire(current)
    if (current && !current.dead) return Promise.resolve(current)
    connecting ??= connectHub()
      .then((h) => {
        if (!h.dead) current = h
        return h
      })
      .finally(() => {
        connecting = undefined
      })
    return connecting
  }

  const accept: FastPathServer['accept'] = (seat, on) => {
    if (closed)
      return {
        maxBytes: undefined,
        signal: () => Promise.reject(new Error('This fast path is closed')),
        send: () => {},
        close: () => {},
      }
    let step: Step = 'open'
    let ended = false
    let h: Hub | undefined
    let player: { session: string; queue: SessionQueue } | undefined
    let clientMax = Number.POSITIVE_INFINITY
    let framePub: Promise<number> | undefined
    let inputSub: Promise<number> | undefined
    let frame: RTCDataChannel | undefined
    let input: RTCDataChannel | undefined
    let maxBytes: number | undefined
    const frameName = `f-${crypto.randomUUID()}`
    const timer = setTimeout(() => link.fail('setup timed out'), SETUP_MS)

    /**
     * Close the seat's channels here first, then their ids at the SFU: an id is freed only by our close, so it cannot
     * be given to another seat while this one still uses it.
     */
    const release = (): void => {
      ended = true
      clearTimeout(timer)
      live.delete(link)
      const s = h
      if (!s) return
      s.links.delete(link)
      for (const [id, holder] of s.ids) if (holder === link) s.ids.delete(id)
      const local = shut([frame, input])
      track(local)
      for (const id of [framePub, inputSub])
        if (id)
          track(
            Promise.all([id, local]).then(
              ([n]) => closeId(s, n),
              () => {},
            ),
          )
      if (s.retiring && !s.links.size) die(s, 'retired')
    }

    const channel = (s: Hub, label: string, id: number): RTCDataChannel => {
      s.ids.get(id)?.fail(`its channel id ${id} was given to another seat`)
      let dc: RTCDataChannel
      try {
        dc = s.pc.createDataChannel(label, { negotiated: true, id, ...LOSSY })
      } catch (error) {
        retire(s)
        throw error
      }
      s.ids.set(id, link)
      return dc
    }

    const link: Link = {
      get maxBytes() {
        return maxBytes
      },
      fail(reason) {
        if (ended) return
        log.warn('The fast path of {player} in world {world} went down: {reason}', { ...seat, reason })
        release()
        on.down()
      },
      async signal(payload) {
        const expected = step
        if (ended || closed || expected === 'done') throw new Error('This fast path is closed')
        let sdp: string | undefined
        try {
          sdp = read(payload, expected)
        } catch (error) {
          link.fail('invalid signal')
          throw error
        }
        step = NEXT[expected]
        try {
          const reply = await run(expected, sdp)
          if (ended) throw new Error('This fast path is closed')
          return reply
        } catch (error) {
          link.fail(reasonOf(error))
          throw error
        }
      },
      send(data) {
        if (ended || !frame || maxBytes === undefined || data.byteLength > maxBytes) return
        const dc = frame
        pace.push(link, () => {
          if (ended || dc.readyState !== 'open') return
          if (dc.bufferedAmount > data.byteLength) {
            framesDropped++
            return
          }
          try {
            dc.send(data as Uint8Array<ArrayBuffer>)
          } catch (error) {
            link.fail(`sending failed: ${reasonOf(error)}`)
          }
        })
      },
      close() {
        if (!ended) release()
      },
    }

    const run = async (expected: ClientSignal['t'], sdp: string | undefined): Promise<ServerSignal> => {
      if (expected === 'open') {
        if (live.size >= MAX_SEATS)
          throw new Error(`This server already holds ${MAX_SEATS} fast-path seats, the most one SFU session carries`)
        live.add(link)
        const s = await hub()
        if (ended || s.dead) throw new Error('This fast path is closed')
        h = s
        s.links.add(link)
        framePub = counted(s, s.queue.open({ location: 'local', dataChannelName: frameName, ...LOSSY }))
        framePub.catch(() => {})
        const session = await api.newSession()
        player = { session, queue: sessionQueue(api, session) }
        return { t: 'offer', sdp: await api.establish(session) }
      }
      if (expected === 'answer') {
        clientMax = maxMessageSize(sdp!)
        await api.renegotiate(player!.session, sdp!)
        return { t: 'answered' }
      }
      const server = h!
      const p = player!
      const inputPub = p.queue.open({ location: 'local', dataChannelName: 'input', ...LOSSY })
      const frameSub = framePub!.then(() =>
        p.queue.open({ location: 'remote', sessionId: server.session, dataChannelName: frameName, ...LOSSY, waitForAck: true }),
      )
      inputSub = inputPub.then(() =>
        counted(
          server,
          server.queue.open({ location: 'remote', sessionId: p.session, dataChannelName: 'input', ...LOSSY, waitForAck: true }),
        ),
      )
      const [frameId, inputId, clientFrame, clientInput] = await Promise.all([framePub!, inputSub, frameSub, inputPub])
      if (ended || server.dead) throw new Error('This fast path is closed')
      frame = channel(server, frameName, frameId)
      input = channel(server, `${frameName}-input`, inputId)
      input.binaryType = 'arraybuffer'
      input.addEventListener('message', (e: MessageEvent) => {
        const b = ended ? undefined : bytes(e.data)
        if (b) on.message(b)
      })
      frame.addEventListener('close', () => link.fail('the frame channel closed'))
      input.addEventListener('close', () => link.fail('the player peer is gone'))
      const sub = input
      Promise.all([opened(frame), opened(sub)]).then(
        () => {
          clearTimeout(timer)
          return ack(sub)
        },
        () => link.fail('a channel closed before it opened'),
      )
      maxBytes = Math.min(server.maxBytes, clientMax)
      return { t: 'channels', frame: clientFrame, input: clientInput, maxBytes: server.maxBytes }
    }

    return link
  }

  return {
    accept,
    get seats() {
      return live.size
    },
    get framesDropped() {
      return framesDropped
    },
    async close() {
      if (closed) return
      closed = true
      for (const l of live) l.fail('the fast path provider closed')
      pace.clear()
      const h = current ?? (await connecting?.catch(() => undefined))
      while (closing.size) await Promise.allSettled(closing)
      if (h) die(h, 'closed')
      while (closing.size) await Promise.allSettled(closing)
    },
  }
}
