export type Rtc = new (config?: RTCConfiguration) => RTCPeerConnection

export const ICE_SERVERS: RTCIceServer[] = [{ urls: 'stun:stun.cloudflare.com:3478' }]

/** The largest message the SFU forwards; one byte more closes the channel, whatever the SDPs advertise. */
export const MAX_BYTES = 65_536

/** Unordered, never retransmitted: what the SFU calls `ordered: false, maxRetransmits: 0`. */
export const LOSSY = { ordered: false, maxRetransmits: 0 } as const

/** The client half's requests, in order. */
export type ClientSignal = { t: 'open' } | { t: 'answer'; sdp: string } | { t: 'connected' }

/** The server half's replies, in order. */
export type ServerSignal =
  | { t: 'offer'; sdp: string }
  | { t: 'answered' }
  | { t: 'channels'; frame: number; input: number; maxBytes?: number }

/** The `a=max-message-size` an SDP advertises; RFC 8841 makes 64 KiB the default and 0 "no limit". */
export const maxMessageSize = (sdp: string): number => {
  const m = /^a=max-message-size:(\d+)\s*$/m.exec(sdp)
  if (!m) return 65_536
  const n = Number(m[1])
  return n === 0 ? Number.POSITIVE_INFINITY : n
}

/** What the transport says one message may hold; a missing or non-positive value says nothing. */
export const sctpMax = (pc: RTCPeerConnection): number => {
  const n = pc.sctp?.maxMessageSize
  return n !== undefined && n > 0 ? n : MAX_BYTES
}

export const answer = async (pc: RTCPeerConnection, offer: string): Promise<string> => {
  await pc.setRemoteDescription({ type: 'offer', sdp: offer })
  await pc.setLocalDescription(await pc.createAnswer())
  const sdp = pc.localDescription?.sdp
  if (!sdp) throw new Error('The peer produced no answer')
  return sdp
}

export const connected = (pc: RTCPeerConnection): Promise<void> =>
  new Promise((resolve, reject) => {
    const check = (): void => {
      const s = pc.connectionState
      if (s === 'connected') resolve()
      else if (s === 'failed' || s === 'closed') reject(new Error(`The peer connection ${s}`))
      else return
      pc.removeEventListener('connectionstatechange', check)
    }
    pc.addEventListener('connectionstatechange', check)
    check()
  })

export const opened = (dc: RTCDataChannel): Promise<void> =>
  new Promise((resolve, reject) => {
    if (dc.readyState === 'open') return resolve()
    dc.addEventListener('open', () => resolve(), { once: true })
    dc.addEventListener('close', () => reject(new Error(`Channel ${dc.label} closed before it opened`)), { once: true })
  })

const ACKS = 3
const ACK_GAP_MS = 30

/**
 * A `waitForAck` subscription forwards nothing until its subscriber sends something. The channel is lossy, so the
 * ack goes three times, 30 ms apart; resolves after the last.
 */
export const ack = async (dc: RTCDataChannel): Promise<void> => {
  for (let i = 0; i < ACKS; i++) {
    if (i) await new Promise((resolve) => setTimeout(resolve, ACK_GAP_MS))
    if (dc.readyState !== 'open') return
    try {
      dc.send('ack')
    } catch {
      return
    }
  }
}

const CLOSE_WAIT_MS = 2_000

/**
 * Close channels, then the peer connection once each has reported its close: libdatachannel never finishes a channel
 * whose peer connection closed first, and its native handle then keeps Node alive.
 */
export const shut = async (channels: (RTCDataChannel | undefined)[], pc?: RTCPeerConnection): Promise<void> => {
  const closing = channels
    .filter((dc): dc is RTCDataChannel => dc !== undefined && dc.readyState !== 'closed')
    .map(
      (dc) =>
        new Promise<void>((resolve) => {
          dc.addEventListener('close', () => resolve(), { once: true })
          dc.close()
        }),
    )
  if (closing.length) {
    let timer: ReturnType<typeof setTimeout> | undefined
    await Promise.race([
      Promise.all(closing),
      new Promise((resolve) => {
        timer = setTimeout(resolve, CLOSE_WAIT_MS)
      }),
    ])
    clearTimeout(timer)
  }
  pc?.close()
}

export const bytes = (data: unknown): Uint8Array | undefined =>
  data instanceof ArrayBuffer ? new Uint8Array(data) : ArrayBuffer.isView(data) ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : undefined
