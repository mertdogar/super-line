# Send frames over a lossy fast path

A [`@super-line/plugin-multiplayer`](/how-to/plugin-multiplayer) world sends its frames and receives its
commands over each player's connection. A WebSocket runs over TCP, so one lost packet holds up every packet
behind it until it is resent. For a fast game that is the wrong trade: by the time the lost frame arrives, a
newer one already says more.

The **fast path** is a second, lossy route between a world and each seated player, beside the connection.
It carries only state frames and the commands you mark as fast, on an unordered channel that never resends.
A frame that is lost or late is skipped, and the next one replaces it. Everything else stays on the
connection, and a player whose fast path fails keeps playing over the connection.

The fast path is a seam in the plugin with pluggable providers. The first provider is
`@super-line/multiplayer-cloudflare`, which relays WebRTC data channels through the
[Cloudflare Realtime SFU](https://developers.cloudflare.com/realtime/sfu/).

::: warning Not in a Durable Object
Only a WebRTC peer can publish or subscribe an SFU data channel, and a Durable Object can't be one. A world
that uses the fast path must run where WebRTC exists: a Node server or a
[Cloudflare Container](#run-it-in-a-cloudflare-container). A world in a Durable Object stays on its
WebSocket; see [Run game worlds on Cloudflare](/how-to/multiplayer-on-cloudflare).
:::

## When to use it

The fast path is for games where the newest state matters and an old one is worthless: a shooter, a racing
game, anything a player steers continuously. Its job is to remove head-of-line blocking, so a lost packet
costs one frame instead of a stall.

Leave it off when:

- **The game is turn-based or slow.** A board game, a card game, or a world with no `tickRate` gains
  nothing. The plugin only uses the fast path in a world that ticks.
- **The world runs in a Durable Object.** See the warning above.
- **Every command needs an answer.** A fast command gives up its result (see
  [Handle command results](#handle-command-results)). Commands that must be confirmed or refused, such as
  buying an item, stay on the connection anyway; only mark the replaceable ones as fast.
- **Your players are on clean networks.** The fast path is not faster on its own. On a clean network
  nothing is lost, so there is nothing to skip, and frames take a detour: from your server to Cloudflare's
  edge, then to the player, instead of straight over the WebSocket.

Whether it pays off for your players depends on their packet loss, which this page can't measure for you.
See [What has not been measured](#what-has-not-been-measured).

## What travels on which route

The connection stays mandatory. The fast path adds a route; it never replaces the connection.

| Traffic | Route |
| --- | --- |
| Joining, leaving, seats, `mp.seat` and `mp.closed` events | The connection |
| Messages from `ctx.send` and `ctx.broadcast` | The connection |
| Clock requests and resyncs | The connection |
| State frames | The fast path while it is up for that seat, else the connection |
| Commands your world marks as fast | The fast path while it is up, else the connection |
| Every other command | The connection |
| Setting up the fast path (WebRTC signaling) | The connection, through one plugin request |

While a seat's fast path is up, the world sends that seat no frames over its connection: one route at a time
per seat. Seats without a fast path in the same world keep getting frames over their connections.

## Install

```bash
pnpm add @super-line/multiplayer-cloudflare node-datachannel
```

`@super-line/multiplayer-cloudflare` has two entry points: `.` for the server half and `/client` for the
browser half. Only the server half needs `node-datachannel`, which gives Node a WebRTC stack; the browser
half uses the browser's own `RTCPeerConnection`.

You also need a Realtime SFU app in your Cloudflare account. Its app id and API token are read by the
server only.

## Wire it in

Turning the fast path on takes three changes: mark the fast commands in the world, pass the server half to
`multiplayer()`, and pass the browser half to `multiplayerClient()`. A game that passes no `fastPath`
behaves exactly as before.

### 1 · Mark fast commands in the world

`fast(command)` in `defineWorld` says which commands may travel on the fast path. A command is fast when it
is replaced by the next one anyway, such as a stick position or a walking direction:

```ts [world.ts]
import * as z from 'zod'
import { defineWorld } from '@super-line/plugin-multiplayer'

export const arena = defineWorld({
  state: z.object({
    players: z.record(z.string(), z.object({ x: z.number(), y: z.number(), ix: z.number(), iy: z.number() })),
  }),
  command: z.discriminatedUnion('type', [
    z.object({ type: z.literal('move'), x: z.number().min(-1).max(1), y: z.number().min(-1).max(1) }),
    z.object({ type: z.literal('fire') }),
  ]),
  tickRate: 30,
  sendRate: 20,
  maxPlayers: 16,
  initialState: () => ({ players: {} }),
  // movement is replaced by the next move; firing must be answered
  fast: (command) => command.type === 'move',
  onCommand(s, command, { player }) {
    const me = s.players[player]
    if (me && command.type === 'move') Object.assign(me, { ix: command.x, iy: command.y })
  },
  // onJoin, onLeave, onTick, entity, lerp as in any world
})
```

Without `fast`, no command is fast, but frames still use the fast path. The server checks `fast` again for
every command that arrives on the fast path, so a client can't move an unmarked command there.

### 2 · Server

Build the server half once per process with the SFU credentials and pass it as `fastPath`:

```ts [server.ts]
import { cloudflareFastPath } from '@super-line/multiplayer-cloudflare'
import { multiplayer } from '@super-line/plugin-multiplayer/server'
import { arena } from './world.js'

const fastPath = cloudflareFastPath({
  appId: process.env.REALTIME_SFU_APP_ID!,
  token: process.env.REALTIME_SFU_BEARER_TOKEN!,
})

const mp = multiplayer({ world: arena, onlyWorld: null, authorize, fastPath })

// on shutdown, after closing the super-line server
await fastPath.close()
```

Mount `mp.plugin` on the server as usual. The fast path changes nothing else about the server.

| `multiplayer()` option | Default | Meaning |
| --- | --- | --- |
| `fastPath` | none | The server half of a fast-path provider. Used only by a world with a `tickRate`. |
| `fastPathFallbackMs` | `1000` | How long a seat on the fast path may go without acknowledging a newer frame that came over it before its frames go back to the connection. |

| `cloudflareFastPath()` option | Default | Meaning |
| --- | --- | --- |
| `appId` | required | The Realtime SFU app id. |
| `token` | required | The app's API token. It stays in the server process. |
| `timeoutMs` | `10000` | How long each SFU API call may take before it fails. |
| `fetch` | `globalThis.fetch` | The `fetch` used for SFU API calls. |
| `rtc` | node-datachannel's polyfill | The `RTCPeerConnection` constructor for the server's own peer. |
| `iceServers` | Cloudflare's STUN server | ICE servers for that peer. |

The object `cloudflareFastPath()` returns also has `seats` (seats holding a fast path now, set up or
setting up), `framesDropped` (see [Size and backpressure](#size-and-backpressure)), and `close()`, which
ends every link and then the server's own peer.

### 3 · Client

Pass the browser half to the client wrapper:

```ts [main.ts]
import { multiplayerClient } from '@super-line/plugin-multiplayer/client'
import { cloudflareFastPathClient } from '@super-line/multiplayer-cloudflare/client'
import { arenaContract } from './contract.js'

const mp = multiplayerClient(client, arenaContract, { fastPath: cloudflareFastPathClient() })
const world = await mp.join('arena-1')
```

The wrapper opens the fast path on its own after the join and reopens it after a failure or a reconnect.
`world.stats().fastPath` turns `true` once frames arrive over it, usually about a second after joining.
If the server has no fast path, the wrapper stops asking for that handle and plays over the connection.

In Node, for bots and tests, pass node-datachannel's `RTCPeerConnection` polyfill:

```ts
import { RTCPeerConnection } from 'node-datachannel/polyfill'

cloudflareFastPathClient({ rtc: RTCPeerConnection as unknown as typeof globalThis.RTCPeerConnection })
```

`cloudflareFastPathClient()` also takes `iceServers`, default Cloudflare's STUN server.

## Handle command results

A command sent over the connection gets an answer: the world applied it or rejected it. A command sent on
the fast path gets no answer. The client resends it in every packet until a frame's `acks` show the world
took it, and that frame can't say whether `onCommand` applied it or called `reject()`. A frame that
comes over the fast path carries only your own seat's entry in `acks` (a frame from the connection carries every
seat's), so a `frame` listener that reads other players' acks sees them only on connection frames. So
`world.send()` resolves with one of three shapes:

| Result | When |
| --- | --- |
| `{ applied: true, tick }` | Sent over the connection; `onCommand` returned. |
| `{ applied: false, code, reason? }` | Sent over the connection and rejected, or `SUPERSEDED` before it left, or `UNCONFIRMED` (below). |
| `{ handled: true, tick }` | Sent on the fast path; a frame showed the world consumed it. Applied or rejected is unknown. `tick` is an estimate. |

Each shape leaves the other key `undefined`, so you can narrow on `handled` or `applied` directly:

```ts
const result = await world.send({ type: 'move', x: 1, y: 0 })
if (result.handled) {
  // a frame shows the world took it; read the state to see what it did
} else if (result.applied) {
  // answered over the connection
} else if (result.code === 'UNCONFIRMED') {
  // given up on the fast path before a frame confirmed it; it may or may not have run
} else {
  console.warn(result.code, result.reason)
}
```

- **Any fast command can come back as any shape.** A command marked fast goes over the connection, and gets
  an ordinary answer, whenever the fast path is down, when 64 fast commands are still unconfirmed, or when
  it is too large for one packet. Write code that accepts all three.
- **A rejection on the fast path is never reported.** The `rejected` event does not fire and
  `commandsRejected` does not count it. `stats().commandsHandled` counts fast commands a frame confirmed.
- **`UNCONFIRMED`** means the client left the fast path, or the handle closed, while the command was still
  unconfirmed. It is not resent over the connection. With absolute input, the next `send` covers it.
- **Prediction works the same.** A fast command stays in `world.predicted` until a frame acknowledges it.
- **Order holds across routes.** Each fast command runs once, in the order you sent it, also when a later
  command goes over the connection while earlier fast ones are still unconfirmed.

At most one command leaves per tick, as without the fast path, and `SUPERSEDED` still applies.

## Fallback and reconnect

The fast path fails quietly: the frames move back to the connection and the game goes on. What you observe:

- **Switching on.** After the join, the client opens the fast path. While it comes up, frames keep arriving
  over the connection. They stop only once the server sees that frames are getting through on the fast path.
  So there is no gap in either direction.
- **The fast path goes quiet.** If a seat acknowledges no newer frame that came over the fast path for
  `fastPathFallbackMs` (1 second by default), the server sends its frames over the connection again, whole
  state first. `fastFallbacks` counts it on both sides. The client's fast commands that were still
  unconfirmed resolve `UNCONFIRMED`. The server tries the fast path again when packets arrive from the seat.
- **The client hears nothing.** If no frame of any kind arrives for 2 seconds (longer at a send rate below
  1.5 a second), the client closes its fast path and opens a new one later.
- **Retries back off.** A fast path that fails, or isn't up within 10 seconds, is retried after 1 second,
  then 2, 4, and so on, up to 30 seconds. The backoff resets when a frame arrives on the fast path.
- **A dropped connection takes the fast path with it.** The fast path belongs to one connection. On a
  drop, the server closes the seat's fast path and the seat's grace period runs as usual. After the client
  reconnects, it joins again, receives a whole frame, and opens a new fast path.
- **A new clock epoch** sends every seat a whole frame, on whichever route it is using.

## Size and backpressure

Each fast-path link has a largest message it carries, `maxBytes`. With the Cloudflare provider it is the
smallest maximum either end advertised, at most 64 KiB (the SFU closes a channel on a larger message, whatever
the peers advertise). The plugin never hands the provider a larger
message, because a message over the limit would close the receiving channel without an error.

- **A frame too large for the link** goes to that seat over the connection as a whole frame, for that frame
  only. The seat stays on the fast path, and the next frame goes back to it. `fastFramesTooLarge` in the
  server stats counts these.
- **A packet of commands too large** leaves its newest commands for later packets (`fastPacketsTrimmed`).
  A fast command too large to fit in a packet on its own goes over the connection
  (`fastCommandsTooLarge`).
- **Large frames are fragile under loss.** One network packet holds about 1,100 bytes of a message; a larger
  frame is split over several packets, and it is lost if any one of them is lost. On a lossy network, frames
  above about one packet arrive less often than small ones. Fast frames are already patches (below), so what
  makes them large is how much of the state changes between the frames a seat holds: keep in the state only
  what clients draw or predict, and keep moving things in records keyed by id.
- **Backpressure.** The Cloudflare provider skips a seat's new frame while that seat's channel still holds
  more unsent data than the new frame's size; the next frame carries the newer state. `fastPath.framesDropped` on the
  server half counts the skipped frames.
- **Frames are spread over the tick.** The Cloudflare provider sends a burst of more than 20 frames in up to
  five slices, at most 10 ms apart, instead of all at once.

A fast frame is a patch against the last frame that seat acknowledged, not against the previous frame of the
world, so it is usually somewhat larger than a connection patch. This holds whatever the kit's `frames`
option says; `frames` decides only what goes over connections. The first frames on the fast path, and any
frame after the seat's acknowledged frame falls out of the server's history of 64 frames, are whole.

## Read the numbers

`world.stats()` on the client and the server stats (`multiplayer({ stats: true })`) gain fast-path fields.
[Measure and tune a game world](/how-to/multiplayer-measure-and-tune) lists all of them; these are the ones
to watch:

| Where | Field | Read it as |
| --- | --- | --- |
| client | `fastPath` | Frames are arriving over the fast path now. |
| client | `fastFramesLost` | Fast frames that never arrived, from gaps in the frame numbers. Your players' real loss shows here. |
| client | `fastFallbacks` | Times the frames went back to the connection. A steady rise means the path keeps failing. |
| client | `commandsHandled` | Fast commands a frame confirmed. |
| server | `fastSeats` | Seats whose frames go over the fast path. Compare with `seated`. |
| server | `fastFrameBytes` | Mean size of the latest send's fast frames. Keep it near one packet (about 1,100 bytes). |
| server | `fastFramesTooLarge` | Frames sent over the connection because they did not fit the link. |
| server | `framesSent`, `frameBytes` | Connection frames only, once a kit has a fast path. `frameBytes` reads `0` when the latest send reached no connection. |

Client `frameBytes` is the latest frame as it arrived, on whichever route.

## Where the world runs

The world server must be a process with a WebRTC stack, which in Node is `node-datachannel`. Both halves of
the fast path connect out to the SFU; nothing connects in to your server.

### Run it on Node

Any Node server with `node-datachannel` installed works, with `onlyWorld: null` so one process hosts many
worlds. Read the SFU app id and token from the environment and keep them out of the page: the browser never
needs them. The client's signaling goes through the connection to your server, which creates the player's
SFU session on the player's behalf. A client's signaling carries no session id, channel name or seat, so a
client can reach nothing but its own session.

### Run it in a Cloudflare Container

To host the same Node server on Cloudflare, bundle it into a
[Cloudflare Container](https://developers.cloudflare.com/containers/). The
[`game-arena-fast`](https://github.com/mertdogar/super-line/tree/main/examples/game-arena-fast) example does
this:

- A small Worker serves the page and forwards only the socket path to a Durable Object.
- That Durable Object owns the Container. It starts it with internet access (the SFU API and its WebRTC
  traffic are on the Internet), passes the SFU credentials from Worker secrets as environment variables,
  waits for a health check, and forwards the socket.
- The Container runs every world. A deployment with several Containers needs a record of which Container
  holds which world, and routing by it; the example does not do that.

The example has run under `wrangler dev`. It has not been deployed; see its README for what to check first.

## Costs and limits

Know these before you plan a launch.

- **About 500 seats per server process.** The server half keeps one live SFU session and one peer connection
  at a time, and one peer connection holds about 511 channel ids each way. Each seat uses one each way, so the
  provider takes at most 500 fast-path seats per process; an open beyond that fails, and the player stays on
  the connection.
- **SFU egress is billed.** Cloudflare bills Realtime traffic sent from Cloudflare to clients at $0.05 per GB,
  after 1,000 GB free each month shared with TURN; traffic published into Cloudflare is free. See
  [Realtime pricing](https://developers.cloudflare.com/realtime/sfu/platform/pricing/). Every frame to every
  seat is egress: a player receiving 1 KB frames 20 times a second costs about 72 MB an hour, so the free
  allowance covers about 14,000 such player-hours a month.
- **A Container's own egress is billed separately.** See
  [Containers pricing](https://developers.cloudflare.com/containers/platform/pricing/). Cloudflare's pages
  don't say whether frames a Container publishes into the SFU count as Container egress.
- **One public address, one or two connections at a time.** WebRTC sessions opened from one public IP
  address at the same moment connect reliably one or two at a time; three or more tend to lose their first
  connectivity checks and connect only after retries of several seconds, or not at all. This binds a bot
  runner (connect bots two at a time), several players behind one office or home router who join together,
  and a server opening several SFU sessions.
- **Large frames are fragile under loss.** See [Size and backpressure](#size-and-backpressure).
- **SFU API limits.** Cloudflare documents
  [50 API requests per second per session](https://developers.cloudflare.com/realtime/sfu/platform/limits/).
  The server half queues and batches its calls, so seats joining together share requests.
- **JSON only.** Frames and packets are JSON. A binary encoding is not built.

## What has not been measured

These numbers come from one busy laptop on one home network, against the real SFU, with about 13 ms of ping
to it:

- One player: frames took 13 ms at the median and 22 to 25 ms at p99, from the server to the client through
  the SFU. No loss, no reordering.
- 100 players, 1 KB frames 20 times a second: at least 99.95% of frames and all inputs arrived, with the
  server at about 40% of one laptop core and 16 Mbps out. With frames spread over the tick, the median was
  18 ms and p99 44 ms.
- Setting up a fast path took about a second from opening to the first frame.

Not measured at all:

- **Behaviour under real packet loss.** The fast path exists for lossy networks, and none was tested. The
  plugin's own tests drop, duplicate and reorder packets through an in-memory provider, which checks
  correctness, not timing.
- **Any gain over WebSocket.** No comparison of the two routes under the same conditions has been made.
- **A deployed Container.** The example ran in a Container only under `wrangler dev`. Whether a deployed
  Container reaches the SFU over UDP, and its CPU cost per seat, are unchecked.

Measure with your own players before you rely on it. The example's bot runner runs the same game with and
without the fast path (`--no-fast`).

## Write another provider

`@super-line/plugin-multiplayer` imports no WebRTC and no Cloudflare code. A provider implements two
interfaces, exported from the package root: `FastPathServer`, passed as `multiplayer({ fastPath })`, and
`FastPathClient`, passed as `multiplayerClient(..., { fastPath })`. Each half makes a link that sends bytes
which may be lost, duplicated or reordered, reports `maxBytes` if it has a limit, and reports `down()` once
when it fails. Signaling is an opaque payload that the plugin carries over the connection from the client
half to the server half's `link.signal()`, so the provider decides what it contains. The plugin owns the
frame format, acknowledgements, fallback and retries.

## Next steps

- [Add game worlds](/how-to/plugin-multiplayer): the main multiplayer guide.
- [Measure and tune a game world](/how-to/multiplayer-measure-and-tune): every client and server number.
- [Server-ticked worlds](/concepts/server-ticked-worlds#the-fast-path): why fast frames are patched per seat.
- Run [`examples/game-arena-fast`](https://github.com/mertdogar/super-line/tree/main/examples/game-arena-fast):
  the arena with the fast path on, a WebSocket-only switch on the page, a bot runner, and Container packaging.
