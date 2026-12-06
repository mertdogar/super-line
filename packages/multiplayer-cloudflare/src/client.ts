import type { FastPathClient, FastPathLink } from '@super-line/plugin-multiplayer/client'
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

export interface CloudflareFastPathClientOptions {
  /** The `RTCPeerConnection` constructor. Default `globalThis.RTCPeerConnection`; in Node, node-datachannel's polyfill. */
  rtc?: Rtc
  /** Default Cloudflare's STUN server. */
  iceServers?: RTCIceServer[]
}

const reply = <T extends ServerSignal['t']>(value: unknown, t: T): Extract<ServerSignal, { t: T }> => {
  const v = value as Record<string, unknown> | null
  if (typeof v !== 'object' || v === null || v.t !== t) throw new Error(`Expected a '${t}' signal`)
  if (t === 'offer' && typeof v.sdp !== 'string') throw new Error('The offer has no SDP')
  if (t === 'channels' && ![v.frame, v.input].every((n) => typeof n === 'number' && n >= 0))
    throw new Error('The channels reply is malformed')
  return v as Extract<ServerSignal, { t: T }>
}

/**
 * The browser half: one peer connection to the SFU, set up from the SFU's offer through `signal`; frames arrive on
 * one lossy channel, input leaves on another. Retrying after `down()` is the plugin's job.
 */
export function cloudflareFastPathClient(opts: CloudflareFastPathClientOptions = {}): FastPathClient {
  return {
    open(signal, on): FastPathLink {
      const Peer = opts.rtc ?? globalThis.RTCPeerConnection
      if (!Peer) throw new Error('RTCPeerConnection is not available here; pass `rtc`')
      const pc = new Peer({ iceServers: opts.iceServers ?? ICE_SERVERS })
      let ended = false
      let up = false
      let frame: RTCDataChannel | undefined
      let input: RTCDataChannel | undefined
      let maxBytes: number | undefined

      const release = (): void => {
        ended = true
        void shut([frame, input], pc)
      }
      const down = (): void => {
        if (ended) return
        release()
        on.down()
      }
      const ask = <T extends ServerSignal['t']>(s: ClientSignal, t: T) =>
        signal(s).then((value) => {
          if (ended) throw new Error('closed')
          return reply(value, t)
        })

      pc.addEventListener('connectionstatechange', () => {
        if (pc.connectionState === 'failed' || pc.connectionState === 'closed') down()
      })

      void (async () => {
        const offer = await ask({ t: 'open' }, 'offer')
        const sdp = await answer(pc, offer.sdp)
        await ask({ t: 'answer', sdp }, 'answered')
        await connected(pc)
        if (ended) return
        const ch = await ask({ t: 'connected' }, 'channels')
        frame = pc.createDataChannel('frames', { negotiated: true, id: ch.frame, ...LOSSY })
        input = pc.createDataChannel('input', { negotiated: true, id: ch.input, ...LOSSY })
        frame.binaryType = 'arraybuffer'
        frame.addEventListener('message', (e: MessageEvent) => {
          const b = ended ? undefined : bytes(e.data)
          if (b) on.message(b)
        })
        frame.addEventListener('close', down)
        input.addEventListener('close', down)
        await Promise.all([opened(frame), opened(input)])
        await ack(frame)
        if (ended) return
        const theirs = typeof ch.maxBytes === 'number' && ch.maxBytes > 0 ? ch.maxBytes : Number.POSITIVE_INFINITY
        maxBytes = Math.min(MAX_BYTES, theirs, maxMessageSize(sdp), sctpMax(pc))
        up = true
        on.up()
      })().catch(down)

      return {
        get maxBytes() {
          return maxBytes
        },
        send(data) {
          if (!up || ended || !input || data.byteLength > maxBytes!) return
          try {
            input.send(data as Uint8Array<ArrayBuffer>)
          } catch {
            down()
          }
        },
        close() {
          if (!ended) release()
        },
      }
    },
  }
}
