import * as z from 'zod'
import type { StatePatch } from './patch.js'
import type { PlayerId } from './index.js'

/** One fast path, either half: bytes sent on it may be lost, duplicated or reordered. */
export interface FastPathLink {
  send(data: Uint8Array): void
  /** The largest message, in bytes, the other side accepts; absent for no limit. The plugin sends none larger. */
  readonly maxBytes?: number
  /** End the path and free what it holds. Events from a closed link are ignored. */
  close(): void
}

export interface FastPathServerLink extends FastPathLink {
  /** A signaling payload from the client half, untrusted and opaque to the plugin; resolves the reply it gets back. */
  signal(payload: unknown): Promise<unknown>
}

/** The server half of a fast-path provider, passed as `multiplayer({ fastPath })`. */
export interface FastPathServer {
  /**
   * A seated connection opened a fast path to `world`. Make its link; signaling for it then arrives through
   * `link.signal`. Call `message` with each packet from the client and `down` once if the path fails.
   */
  accept(
    seat: { world: string; player: PlayerId; connId: string },
    on: { message(data: Uint8Array): void; down(): void },
  ): FastPathServerLink
}

/** The client half of a fast-path provider, passed as `multiplayerClient(client, fragment, { fastPath })`. */
export interface FastPathClient {
  /**
   * Open a fast path. `signal` carries a payload to the server half's `link.signal` and resolves its reply; call it as
   * many times as setup needs. Call `up` once the path can carry bytes, `message` with each frame from the server and
   * `down` once if it fails or never comes up; the plugin then closes it and opens a new one later.
   */
  open(
    signal: (payload: unknown) => Promise<unknown>,
    on: { up(): void; message(data: Uint8Array): void; down(): void },
  ): FastPathLink
}

/**
 * A state frame on the fast path: whole, or a patch against frame `base`, which that seat acknowledged. Its `acks` holds
 * only the receiving seat's own entry.
 */
export type FastFrame = {
  n: number
  tick: number
  ms?: number
  epoch?: string
  acks: Record<PlayerId, number>
} & ({ state: unknown } | { base: number; patch: StatePatch })

/**
 * What a client sends on the fast path: its epoch, the newest frame it holds (`ack`, from either route), the newest
 * frame that came on the fast path (`fast`), and its unconfirmed fast commands.
 */
export interface FastPacket {
  epoch: string
  ack?: number
  fast?: number
  commands: [seq: number, command: unknown][]
}

const seq = z.number().int().positive().max(Number.MAX_SAFE_INTEGER)

const packetSchema = z.strictObject({
  epoch: z.string().max(64),
  ack: z.number().int().min(0).optional(),
  fast: z.number().int().min(0).optional(),
  commands: z.array(z.tuple([seq, z.unknown()])).max(64),
})

const text = new TextEncoder()
const bytes = new TextDecoder()

export const encode = (value: FastFrame | FastPacket): Uint8Array => text.encode(JSON.stringify(value))

/** A fast frame for one seat: its own head, then a body encoded once for every seat patched against the same frame. */
export const encodeFrame = (head: Omit<FastFrame, 'state' | 'base' | 'patch'>, body: string): Uint8Array =>
  text.encode(`${JSON.stringify(head).slice(0, -1)},${body.slice(1)}`)

const parse = (data: Uint8Array): unknown => {
  try {
    return JSON.parse(bytes.decode(data))
  } catch {
    return undefined
  }
}

type Fitted = { data: Uint8Array; commands: number }

/** The packet with as many of its oldest commands as fit in `maxBytes`; undefined if it does not fit with none. */
export const encodePacket = (p: FastPacket, maxBytes = Infinity): Fitted | undefined => {
  const data = encode(p)
  if (data.byteLength <= maxBytes) return { data, commands: p.commands.length }
  let fit: Fitted | undefined
  let lo = 0
  let hi = p.commands.length - 1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    const d = encode({ ...p, commands: p.commands.slice(0, mid) })
    if (d.byteLength <= maxBytes) {
      fit = { data: d, commands: mid }
      lo = mid + 1
    } else hi = mid - 1
  }
  return fit
}

export const decodePacket = (data: Uint8Array): FastPacket | undefined => {
  const result = packetSchema.safeParse(parse(data))
  return result.success ? (result.data as FastPacket) : undefined
}

export const decodeFrame = (data: Uint8Array): FastFrame | undefined => {
  const value = parse(data) as FastFrame | undefined
  return typeof value === 'object' && value !== null && typeof value.n === 'number' ? value : undefined
}
