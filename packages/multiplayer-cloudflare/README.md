# @super-line/multiplayer-cloudflare

The fast path for `@super-line/plugin-multiplayer` worlds that run in a **Node server or a Cloudflare Container**.
A world in a **Durable Object cannot use it**: only a WebRTC peer can publish or subscribe a Realtime SFU data
channel, and a Durable Object cannot be one. Those worlds stay on their WebSocket.

The fast path is a second, lossy route beside each seated player's connection. The world sends each seat its frames
on an unordered, never-retransmitted WebRTC data channel through the Cloudflare Realtime SFU, and the player's
input packets (with its fast commands) come back the same way. A late frame is dropped instead of holding up the
ones behind it. Joining, seats, messages and resync stay on the connection, and a player whose WebRTC fails keeps
playing over it.

```bash
pnpm add @super-line/multiplayer-cloudflare node-datachannel
```

`node-datachannel` is needed by the server half only; the browser half uses the browser's `RTCPeerConnection`.

## Server

```ts
import { multiplayer } from '@super-line/plugin-multiplayer/server'
import { cloudflareFastPath } from '@super-line/multiplayer-cloudflare'

const fastPath = cloudflareFastPath({
  appId: process.env.REALTIME_SFU_APP_ID!,
  token: process.env.REALTIME_SFU_BEARER_TOKEN!,
})

const kit = multiplayer({ world: arena, onlyWorld: null, authorize: () => true, fastPath })
// on shutdown
await fastPath.close()
```

The server process holds one SFU session and one peer connection, made on first use and made again if it dies.
For each seat it creates the player's SFU session on the player's behalf, so the app token never reaches the
browser, and it publishes that seat's frame channel and subscribes to that seat's input channel. A client's
signaling carries no session id, channel name or seat: it cannot reach anything but its own session.

One server session carries at most 500 seats (`MAX_SEATS`); an open beyond that fails with an error saying so. A
call that times out may still have taken effect at the SFU, so the channel id it may hold counts against the session.
When those ids could fill it, or the peer refuses a channel id as too high, the session takes no new seats: a fresh
one does, and the old one closes once its last seat has gone.

## Browser

```ts
import { multiplayerClient } from '@super-line/plugin-multiplayer/client'
import { cloudflareFastPathClient } from '@super-line/multiplayer-cloudflare/client'

const mp = multiplayerClient(client, fragment, { fastPath: cloudflareFastPathClient() })
const world = await mp.join('arena-1')
world.stats().fastPath // true once frames arrive on the fast path
```

In Node (bots, tests), pass node-datachannel's polyfill:

```ts
import { RTCPeerConnection } from 'node-datachannel/polyfill'

cloudflareFastPathClient({ rtc: RTCPeerConnection as unknown as typeof globalThis.RTCPeerConnection })
```

If the path fails or never comes up, the plugin closes it, keeps the player on the connection and tries again later
with backoff.

## Behaviour worth knowing

- **Message size.** Each link reports `maxBytes`, the smallest maximum message size either end advertised, at most
  64 KiB: the SFU closes a channel on a larger message, whatever the peers advertise. The plugin sends nothing larger
  on it, so a state frame above 64 KiB goes over the connection instead.
- **Frame pacing.** A tick's frames do not all leave at once: a burst of n frames goes out in slices of
  max(20, n/5), up to 10 ms apart. A burst of 20 or fewer leaves at once, so a small world waits for no timer.
- **Backpressure.** A seat whose channel still holds more than one frame unsent skips the new frame; the next one
  carries the newer state anyway. `fastPath.framesDropped` counts the skipped frames.
- **SFU calls** are queued per session and batched: seats joining together share one publish and one subscribe
  request. If the SFU refuses a whole batch, its entries are retried one at a time, so one bad entry fails only its
  own seat. Every call times out (`timeoutMs`, default 10 s): most calls take well under a second, a few have taken
  13–17 s, and a seat whose setup runs past the client's 10 s open timeout is retried by the plugin anyway.
- **Connecting many players from one public address** (a bot runner, a shared office network) works best one or
  two at a time; more at once tend to lose their first connectivity checks.
