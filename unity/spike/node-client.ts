// Control for the spike: the existing TS client half against relay.ts, through node-datachannel.
import { createRequire } from 'node:module'
import { cloudflareFastPathClient } from '../../packages/multiplayer-cloudflare/src/client.js'
import type { Rtc } from '../../packages/multiplayer-cloudflare/src/shared.js'

const { RTCPeerConnection } = createRequire(new URL('../../packages/multiplayer-cloudflare/package.json', import.meta.url))(
  'node-datachannel/polyfill',
)
const base = 'http://localhost:8790'
const { id } = (await (await fetch(`${base}/open`, { method: 'POST' })).json()) as { id: string }
const t0 = Date.now()
let frames = 0
const sizes: number[] = []
const link = cloudflareFastPathClient({ rtc: RTCPeerConnection as unknown as Rtc }).open(
  async (payload) => (await fetch(`${base}/signal/${id}`, { method: 'POST', body: JSON.stringify(payload) })).json(),
  {
    up: () => console.log(`up in ${Date.now() - t0} ms, maxBytes ${link.maxBytes}`),
    message: (d) => {
      frames++
      if (d.byteLength > 1000) sizes.push(d.byteLength)
    },
    down: () => console.log('down'),
  },
)
await new Promise((r) => setTimeout(r, 8_000))
for (let i = 0; i < 20; i++) link.send(new TextEncoder().encode(`ping:${i}:${Date.now()}`))
await new Promise((r) => setTimeout(r, 1_000))
console.log({ frames, big: sizes })
console.log(await (await fetch(`${base}/stats`)).json())
link.close()
setTimeout(() => process.exit(0), 2_500)
