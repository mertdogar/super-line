import type { FastPathClient, FastPathServer, FastPathServerLink } from '../src/fast.js'

/** How one direction of the path misbehaves. Probabilities from 0 to 1; times in ms. */
export interface Weather {
  drop: number
  duplicate: number
  delayMs: number
  /** Extra delay drawn from 0 up to this, per packet, so packets overtake each other. */
  reorderMs: number
  /** The largest message the receiving side accepts, as its link's `maxBytes`. */
  maxBytes?: number
}

interface Half<On> {
  on: On
  closed: boolean
}

interface ClientOn {
  up(): void
  message(data: Uint8Array): void
  down(): void
}

interface ServerOn {
  message(data: Uint8Array): void
  down(): void
}

export interface Pair {
  token: string
  client: Half<ClientOn>
  server?: Half<ServerOn> & { player: string; world: string }
}

const calm = (): Weather => ({ drop: 0, duplicate: 0, delayMs: 1, reorderMs: 0 })

const text = new TextDecoder()
const read = (data: Uint8Array): Record<string, unknown> => JSON.parse(text.decode(data)) as Record<string, unknown>

/**
 * An in-memory fast path with a seeded random source. Setup takes two signaling round trips through the plugin's
 * request, like a server-offer WebRTC flow. Closing either half tells the other it went down.
 */
export function lossyFastPath(seed = 1) {
  let s = seed
  const random = (): number => {
    s = (s + 0x6d2b79f5) | 0
    let t = Math.imul(s ^ (s >>> 15), 1 | s)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  const pairs = new Map<string, Pair>()
  let tokens = 0

  const carry = (weather: Weather, deliver: () => void): void => {
    if (random() < weather.drop) return
    const copies = random() < weather.duplicate ? 2 : 1
    for (let i = 0; i < copies; i++) setTimeout(deliver, weather.delayMs + random() * weather.reorderMs)
  }

  const later = (fn: () => void): void => void setTimeout(fn, 0)

  const net = {
    /** Client to server. */
    up: calm(),
    /** Server to client. */
    down: calm(),
    /** Opens that fail after the first signaling round trip, before coming up. */
    failOpens: 0,
    pairs: [] as Pair[],
    /** Messages over the receiver's `maxBytes`, which the path drops. A real one closes the receiver's channel. */
    oversize: 0,
    /** Every frame the server sent, decoded, by player and path. */
    frames: [] as { player: string; token: string; frame: Record<string, unknown> }[],
    /** Every packet the server received, decoded, by player. */
    packets: [] as { player: string; packet: Record<string, unknown> }[],
    accepted: 0,
    serverClosed: 0,
    live(player: string): Pair | undefined {
      return net.pairs.find((p) => p.server?.player === player && !p.server.closed && !p.client.closed)
    },
    /** Both halves of a player's live path go down, as when the network between them fails. */
    cut(player: string): void {
      const pair = net.live(player)
      if (!pair) return
      pair.client.closed = true
      pair.server!.closed = true
      later(() => pair.client.on.down())
      later(() => pair.server!.on.down())
    },
    /** Hand the server bytes as if they came from a player's client. */
    inject(player: string, value: unknown): void {
      net.live(player)!.server!.on.message(new TextEncoder().encode(JSON.stringify(value)))
    },
    server: {
      accept(seat, on) {
        net.accepted++
        let pair: Pair | undefined
        const link: FastPathServerLink = {
          async signal(payload) {
            const { step, token } = payload as { step: string; token: string }
            if (step === 'offer') {
              pair = pairs.get(token)
              if (!pair || pair.client.closed) throw new Error('unknown token')
              pair.server = { on, closed: false, player: seat.player, world: seat.world }
              return { step: 'answer' }
            }
            if (step === 'done' && pair?.token === token) return { step: 'ready' }
            throw new Error(`unexpected signal ${step}`)
          },
          get maxBytes() {
            return net.down.maxBytes
          },
          send(data) {
            const p = pair
            if (!p?.server || p.server.closed || p.client.closed) return
            if (data.byteLength > (net.down.maxBytes ?? Infinity)) return void net.oversize++
            net.frames.push({ player: p.server.player, token: p.token, frame: read(data) })
            carry(net.down, () => {
              if (!p.client.closed) p.client.on.message(data)
            })
          },
          close() {
            const p = pair
            if (!p?.server || p.server.closed) return
            net.serverClosed++
            p.server.closed = true
            if (!p.client.closed) later(() => p.client.on.down())
          },
        }
        return link
      },
    } satisfies FastPathServer,
    client(): FastPathClient {
      return {
        open(signal, on) {
          const pair: Pair = { token: `t${++tokens}`, client: { on, closed: false } }
          pairs.set(pair.token, pair)
          net.pairs.push(pair)
          const fail = net.failOpens > 0
          if (fail) net.failOpens--
          void (async () => {
            try {
              const answer = (await signal({ step: 'offer', token: pair.token })) as { step: string }
              if (answer.step !== 'answer' || fail) throw new Error('setup failed')
              await signal({ step: 'done', token: pair.token })
              if (!pair.client.closed) on.up()
            } catch {
              if (!pair.client.closed) on.down()
            }
          })()
          return {
            get maxBytes() {
              return net.up.maxBytes
            },
            send(data) {
              if (pair.client.closed || !pair.server || pair.server.closed) return
              if (data.byteLength > (net.up.maxBytes ?? Infinity)) return void net.oversize++
              const server = pair.server
              carry(net.up, () => {
                if (server.closed) return
                net.packets.push({ player: server.player, packet: read(data) })
                server.on.message(data)
              })
            },
            close() {
              if (pair.client.closed) return
              pair.client.closed = true
              if (pair.server && !pair.server.closed) later(() => pair.server!.on.down())
            },
          }
        },
      }
    },
  }
  return net
}
