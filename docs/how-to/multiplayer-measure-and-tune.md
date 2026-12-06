# Measure and tune a game world

Both halves of [`@super-line/plugin-multiplayer`](/how-to/plugin-multiplayer) measure what they do: the client handle reports its network, rendering and prediction numbers, and the server kit can report each world's tick, frame and save numbers. This page shows how to read them, what a bad value looks like, how to choose the rates a world runs at, and how to load a world with simulated delay and headless bots.

It assumes a working game. The numbers and tools here are the ones the [`examples/game-arena`](https://github.com/mertdogar/super-line/tree/main/examples/game-arena) profiling card and bot runner are built on.

## Read the client's numbers

`world.stats()` returns plain numbers for one world handle. Call it every render frame:

```ts
const world = await multiplayerClient(client, arenaContract).join('lobby')

function onRenderFrame() {
  draw(world)
  const s = world.stats()
  overlay.text = `rtt ${s.rttMs?.toFixed(0) ?? '-'} ms · delay ${s.renderDelayMs.toFixed(0)} ms · ${s.framesPerSecond.toFixed(1)} fps in`
}
```

Reading it is cheap. Counters and rolling values are kept where frames, commands and clock replies already arrive, and a frame arriving computes nothing for stats. Two numbers are worked out on the first `stats()` read after a frame, and only then: `frameBytes`, which re-encodes the latest frame as it arrived as JSON (a frame from the [fast path](/how-to/multiplayer-fast-path) is sized when it arrives, from its byte length), and `correction`, which needs the first prediction made from the new frame. That prediction is the one your next render reads anyway through `world.at(world.seat)` or `world.predicted`, so a page that draws its own player pays nothing extra. A client that never predicts, such as a headless bot, never pays for it.

`WorldStats` and `WorldServerStats` are both exported from `@super-line/plugin-multiplayer/client`.

| Field | Unit | Meaning | A bad value |
| --- | --- | --- | --- |
| `rttMs` | ms | Smoothed round trip of the clock requests; the first leaves on joining. `undefined` until one comes back, and in a world with no tick. | Much higher than the network's ping: the server or the client's event loop is slow to answer. |
| `clockErrorMs` | ms | How far clock readings land from the client's estimate of the server clock, smoothed. | Growing or large against a tick (33 ms at 30 ticks): the estimate is unsteady, so prediction lead and render delay wobble. |
| `renderDelayTicks` | ticks | How far behind the estimated server tick other entities are drawn. `0` in a world with no tick. | Far above `1 + tickRate / sendRate`: frames arrive late or unevenly, and other players look delayed. |
| `renderDelayMs` | ms | The same delay in milliseconds. | As above. |
| `latenessMs` | ms | How late state frames arrive against the estimated server clock, smoothed. `undefined` before the first measurement. | Rising steadily: the server or the network is falling behind. |
| `jitterMs` | ms | How much that lateness varies, smoothed. | Large against a tick: the render delay widens to cover it (it adds twice the jitter). |
| `predictionLeadTicks` | ticks | How many ticks after it is sent a command first shows, which is how far ahead of the server's clock the prediction runs. Near `0` on a short link, and `0` in a world with no tick. | Many ticks: your own moves are predicted far ahead, so corrections get larger. It is capped at two seconds of ticks. |
| `framesPerSecond` | per second | State frames received over about the last second. | Below the world's `sendRate`: frames are being lost, delayed, or the server is not sending them on time. |
| `frameBytes` | bytes | The latest frame's size as it arrived, with the default JSON serializer, on whichever route it came. With [patch frames](#patch-frames) that is the patch, not the whole state; a fast-path frame is always a patch against the frame this seat acknowledged, or whole. | Growing with players until the send rate multiplied by it saturates the connection. See [Frame size](#frame-size-grows-with-players). |
| `msSinceFrame` | ms | Time since the latest frame arrived. | Well above `1000 / sendRate`: frames have stalled. Seconds means the world stopped sending or the socket is dead. |
| `pendingCommands` | count | Commands sent and not yet shown in a frame, rejected or failed. | Growing: the server is not acknowledging commands, so the prediction replays more and more of them. |
| `commandsSent` | count | Commands sent since the handle opened. | |
| `commandsApplied` | count | Commands the server applied, as answered over the connection. | |
| `commandsHandled` | count | Fast commands a frame confirmed. The fast path doesn't say whether each was applied or rejected. `0` without a fast path. | |
| `commandsRejected` | count | Commands the server refused, including `onCommand` throws (`INTERNAL`). | Any steady rise: the client sends what the game refuses, or `onCommand` throws. Listen to the `rejected` event for the codes. |
| `commandsSuperseded` | count | Commands replaced by a newer `send` before they left. At most one command goes out per tick. | High is normal if you call `send` every render frame; it means only the newest input per tick is sent. |
| `correction` | state units | How far the latest frame moved your predicted entity: the straight-line distance over the numeric fields your `entity` returns, between the last prediction from the previous frame and the first from the new one. Keeps its last value when nothing predicted between two frames; `undefined` without `entity` or before a comparison. | Regularly large: the client's prediction disagrees with the server. Usually `onCommand` or `predict ?? onTick` reads something the client does not have. |
| `server` | | The server's numbers from the latest clock reply, or `undefined` when the server runs without `stats`. | |
| `fastPath` | boolean | Whether frames are arriving over the [fast path](/how-to/multiplayer-fast-path) now. Always `false` without one. | `false` for long while the client and server both have one: the path doesn't come up, or keeps falling back. |
| `fastFramesLost` | count | Fast-path frames that never arrived, counted from gaps in the frame numbers. | Rising steadily: real loss on the player's network, which the fast path is there to absorb. Compare with `framesPerSecond`. |
| `fastFallbacks` | count | Times the frames went back from the fast path to the connection. | Any steady rise: the path keeps failing; each fallback gives up the unconfirmed fast commands (`UNCONFIRMED`). |
| `fastPacketsTrimmed` | count | Packets that left unconfirmed fast commands for later packets to fit the link's size limit. | Rising: fast commands are large, or many are unconfirmed at once. |
| `fastCommandsTooLarge` | count | Fast commands sent over the connection because a packet with only them would not fit the link. | Anything above `0`: make that command smaller or don't mark it fast. |

## Server stats

Turn the server's measurements on per kit:

```ts
const mp = multiplayer({ world: arena, onlyWorld: null, authorize, stats: true })
```

With `stats: true` each world records the numbers below. They reach you three ways:

- **In every clock reply**, so a client reads them as `world.stats().server`. The client asks for a clock reading every `clockEveryMs` (default 5 000 ms). To refresh them about once a second, pass `multiplayerClient(client, arenaContract, { clockEveryMs: 1000 })`.
- **From `mp.worlds.get(id)`**, as `stats`, for a world that is live on this node.
- **From `mp.worlds.list()`**, as `stats` on each live world's summary.

With `stats` off (the default) nothing is measured and the clock reply carries only `tick`, `ms` and `epoch`. Measuring costs one extra encode of each frame, which is why it is off by default.

| Field | Unit | Meaning | A bad value |
| --- | --- | --- | --- |
| `tickMsLast` | ms | Duration of the latest tick: `onTick` and sending the messages it queued, not the frame. | |
| `tickMsMean` | ms | Mean tick duration over the last completed one-second window. | Near `1000 / tickRate` (the tick budget, 33.3 ms at 30 ticks): there is no headroom left. |
| `tickMsMax` | ms | Longest tick in that window. | Above the budget: that tick made the loop late. |
| `ticksPerSecond` | per second | Ticks run in that window. | Below `tickRate`: the loop is not keeping up. |
| `ticksDropped` | ticks | Catch-up ticks skipped since the world loaded. The loop runs at most five late ticks at once; beyond that it skips the rest and starts a new clock epoch. | Anything above `0`: the world stalled long enough that clients saw it jump. |
| `frameBytes` | bytes | The latest state frame sent over connections, encoded with the server's serializer as it goes on the wire: the patch, with [patch frames](#patch-frames). `0` when the latest send reached no connection, because every seat was on the fast path. | Growing with players (see below). |
| `framesSent` | count | State frames sent over connections since the world loaded: one per send, however many connections got it. With a fast path, a send that reached no connection, because every seat was on the fast path, doesn't count. | Rising slower than `sendRate` per second, while seats are on the connection. |
| `seated` | count | Seats held by a connection. | |
| `away` | count | Seats held for a dropped player. They count toward `maxPlayers` and keep the world ticking. | Many away seats for long: players drop and do not come back within `seatGraceMs`. |
| `saveMs` | ms | Duration of the latest save. | Long against `saveEveryMs`, or growing with the state's size. |

A kit with a [fast path](/how-to/multiplayer-fast-path) adds five fields. They are absent without one.

| Field | Unit | Meaning | A bad value |
| --- | --- | --- | --- |
| `fastSeats` | count | Seats whose frames go over the fast path. | Well below `seated` while clients have a fast path: their paths don't come up, or keep falling back. |
| `fastFallbacks` | count | Times a seat's frames went back from the fast path to its connection since the world loaded. | A steady rise. |
| `fastFrameBytes` | bytes | Mean size of the fast-path frames of the latest send. `0` when that send carried none. | Above about 1,100 bytes: a frame that no longer fits one network packet is lost if any of its packets is. |
| `fastFramesSent` | count | Fast-path frames sent since the world loaded, one per seat per send. | |
| `fastFramesTooLarge` | count | Fast-path frames larger than the seat's link carries, since the world loaded. Each went to that seat's connection whole. | Rising with every send: the state outgrew the link. |

Durations use `performance.now()`. On deployed Cloudflare Workers that clock advances only after I/O, so tick durations, and often save durations, read `0` there. `wrangler dev` measures normally. See [Durations read 0 on deployed Workers](/how-to/multiplayer-on-cloudflare#durations-read-0-on-deployed-workers).

## Choose the rates

A world's rates are set in two places: the game's `defineWorld` and the server and client options.

| Setting | Where | Default | What it trades |
| --- | --- | --- | --- |
| `tickRate` | `defineWorld` | none: the world only reacts to commands | Simulation steps a second, at most 60. Each tick must finish in `1000 / tickRate` ms. Higher is finer movement and quicker command handling, and more server CPU. |
| `sendRate` | `defineWorld` | `min(10, tickRate)` | Frames a second, at most `tickRate`. Every frame goes to every seat, so this multiplies bandwidth directly. Lower it and the render delay grows. |
| `clockEveryMs` | `multiplayerClient` options | 5 000 | How often a seated client of a ticking world asks for a clock reading. Faster keeps the clock estimate and the server numbers fresh, and costs one request per client per interval. On Cloudflare each one is a real message to the world's object. |
| `seatGraceMs` | `multiplayer` options | 30 000 | How long a dropped player's seat is held. Longer survives slower reconnects; an away seat still counts toward `maxPlayers` and keeps a ticking world running. `0` leaves at once. |
| `saveEveryMs` | `multiplayer` options | 5 000 | How often a ticking world writes its row. Lower loses less play to a restart or eviction, and writes more often. |
| `frames` | `multiplayer` options | `'whole'` | `'patch'` sends only what changed since the previous frame. Fewer bytes when most of the state stands still, and one diff of the state per frame on the server. See [Patch frames](#patch-frames). |
| `fastPathFallbackMs` | `multiplayer` options | 1 000 | With a [fast path](/how-to/multiplayer-fast-path): how long a seat may go without acknowledging a newer frame over it before its frames return to the connection. Shorter recovers sooner from a dead path; too short falls back on a brief burst of loss. |

How the rates combine on the client:

- **Render delay.** Other players are drawn `lateness + 1 + tickRate / sendRate + 2 × jitter` ticks behind the estimated server tick. At 30 ticks and 10 sends a second with frames on time, that is 4 ticks, about 133 ms, plus whatever the network adds. To draw others closer to now, raise `sendRate`; the cost is bandwidth.
- **Prediction lead.** Your own entity is predicted ahead to the tick a command sent now would first show at, worked out from the tick the server says it applied each recent command at, and capped at two seconds of ticks. It grows with the round trip, not with the rates.
- **Command rate.** In a ticking world at most one command goes out per tick; a newer `send` before the next tick supersedes the queued one. So `tickRate` is also the highest input rate the server sees.

### Frame size grows with players

There are no per-player views: every frame is encoded once per world and sent to every seat. With whole frames (the default), each frame is the whole state. In the example arena a whole frame grows by about 190 bytes per player. Two consequences:

- **Per client**, inbound bytes a second are `frameBytes × sendRate`, and `frameBytes` grows with the number of players.
- **Per world**, outbound bytes a second are that times the number of seats, so they grow with the square of the player count.

A seat on the [fast path](/how-to/multiplayer-fast-path) is the exception to "encoded once": its frames are patches against the frame that seat acknowledged, so the server diffs and encodes per group of seats that acknowledged the same frame. Watch `fastFrameBytes` for those seats.

Watch `frameBytes` (client or server) as players join. To keep it down, keep in the state only what clients draw or predict, prefer short keys and flat records, and lower `sendRate` before you raise `tickRate`. This design suits tens of players in a world, not hundreds.

### Patch frames

With `multiplayer({ ..., frames: 'patch' })` a frame carries only what changed since the previous frame of the world (see [Patch frames](/how-to/plugin-multiplayer#patch-frames)). `frameBytes` on both sides then measures that patch as sent on the wire, not the state. The whole state still goes to a player once when it joins, re-joins or falls behind; those whole frames are not what `frameBytes` reports between them.

The rule of thumb: **turn patch frames on when most of the state does not change between frames.** A world with a large map, a board or a layout beside a few moving players is the typical case. A 55 KB state where only the players move drops to frames about the size of the players' changed fields. A world where nearly everything moves every frame, such as the example arena, gains little: the patch is about as large as the state, and the server diffs the state once per frame on top.

That diff walks the whole state, so its cost follows the state's size. As one measurement on one machine, a heavily loaded laptop: on a ~51 KB state (50 players, 247 objects, 60 walls) where only the players changed, one diff plus the baseline update took 0.35 to 0.39 ms on average and about 1 ms at p99. Against a 33 ms tick budget at 30 ticks a second that is small, and it runs once per frame, not per tick. The server stats don't time it (`tickMsLast` excludes the frame), so if your state is much larger, time a diff of it yourself.

To decide, compare `frameBytes` with patches against the whole state's size (about `JSON.stringify(world.state).length` on a client). If the patch is much smaller, keep patch frames on. If it is close, whole frames are simpler and cost the server less. Two things keep patches small:

- **Keep things that come and go in records keyed by id, not arrays.** An array is patched element by element only while its elements keep their places; inserting or removing one before the end shifts the rest, and the whole array is sent.
- **Keep what stands still apart from what moves.** A patch is as fine as the objects in the state: `{ layout, players }` lets a frame skip the layout entirely.

### Compression

`frameBytes` is the size of a frame as JSON, before the WebSocket compresses it. What crosses the network can be much smaller:

- **On Cloudflare**, a Durable Object's WebSocket is compressed for every client that offers `permessage-deflate`. Browsers offer it. There is nothing to turn on.
- **On Node**, `@super-line/transport-websocket` sends frames uncompressed unless you pass `webSocketServerTransport({ server, perMessageDeflate: true })`. Compression costs the server CPU and memory per connection.
- **A client that is not a browser** has to offer `permessage-deflate` itself, or it receives the JSON as it is.

Measured over a real WebSocket: 50 players who all move every frame, positions rounded to one decimal, bytes per frame.

| State | Frame | JSON (`frameBytes`) | Compressed |
| --- | --- | --- | --- |
| Players only | whole | 7,120 | 464 |
| Players only | patch | 4,203 | 432 |
| Players and a 32 KB layout | whole | 39,318 | 5,510 |
| Players and a 32 KB layout | patch | 4,363 | 457 |

Compression does most of the work when everything in the state moves: patch frames then save little more. Patch frames still pay when a large part of the state stands still, and they are what a client without compression depends on. Round positions before they reach the state: a number with all its decimals compresses far worse than one rounded to a tenth.

## Simulate delay and jitter

On localhost every frame arrives at once, which hides what prediction and interpolation do. The example page holds its own frames back: open it with `?delay=150` to delay every frame by 150 ms in each direction (a round trip of about 300 ms), and add `&jitter=20` for up to 20 ms more at random per frame. A control on the page switches between 0, 50, 150 and 300 ms while you play.

It is done by wrapping the client transport. `delayedTransport` in the example's [`src/netsim.ts`](https://github.com/mertdogar/super-line/blob/main/examples/game-arena/src/netsim.ts) takes any `ClientTransport` and delays every frame the client sends, and the open, every message and the close it receives, keeping frames in order as a real socket does. It reads its setting for every frame, so a change applies from the next one. The file has no browser dependency and is not part of a published package; copy it into your project:

```ts
import { createSuperLineClient } from '@super-line/client'
import { webSocketClientTransport } from '@super-line/transport-websocket'
import { delayedTransport, getNetSim, netSimFromQuery, setNetSim } from './netsim.js'

setNetSim(netSimFromQuery(location.search)) // ?delay=<ms>&jitter=<ms>, anything else is 0

const client = createSuperLineClient(contract, {
  transport: delayedTransport(webSocketClientTransport({ url }), { setting: getNetSim }),
  role: 'user',
  keepalive: 30_000,
})
```

In Node, give each connection a fixed setting instead: `delayedTransport(ws, { setting: () => ({ delayMs: 100, jitterMs: 10 }) })`. Pass `random` as well for a repeatable jitter sequence in tests.

The idea carries to any transport because the wrapper sits at the `ClientTransport` seam: each direction is a queue whose release time is `max(previous release, now + delay + random × jitter)`, so later frames never overtake earlier ones. It delays only the client's own traffic; the server sees an ordinary slow client.

## Load a world with bots

The example ships a bot runner, `bench/run.ts`. It plays N headless players against a world that is already running; it does not start one. Each bot signs up, joins, and walks in a random direction that changes every 0.3–1.5 s. After every bot has joined and two more seconds have passed, the runner measures for the set duration, prints a table, and exits.

The world allows 10 players unless the `MAX_PLAYERS` variable says otherwise, so start it with room for the bots. From `examples/game-arena`:

```bash
pnpm dev --var MAX_PLAYERS:100                                # terminal 1: build, then wrangler dev
pnpm bench --players 50 --duration 20 --json bench-50.json    # terminal 2
```

| Flag | Default | |
| --- | --- | --- |
| `--players` | 10 | bots to run |
| `--duration` | 20 | seconds measured, after the ramp |
| `--world` | `bench-<time>` | world to join; a fresh name means fresh accounts |
| `--url` | `ws://localhost:8787` | base socket URL |
| `--delay`, `--jitter` | 0 | simulated one-way delay and jitter per bot, ms, through `delayedTransport` |
| `--ramp` | 5 | bots started per second |
| `--json` | | also write the whole report to this file |
| `--timestamp` | now | the run's timestamp in the report |

Per bot it reports the command round trip (from `send` until the command is applied, so up to one tick of queueing is included) as median and p95, frames received per second, frame size, and commands sent, applied, rejected and superseded, with what was still pending at the end. From the server, read through each bot's clock ping once a second, it reports tick duration against the budget, the achieved tick rate, catch-up ticks dropped, and seats.

A run exits non-zero and names the reasons on any join failure (with its code, such as `WORLD_FULL`), a world that closed, fewer than 90% of the expected ticks or frames, any dropped ticks, or a runner that is itself saturated. At the end every bot leaves its seat and the script exits at once instead of waiting for its sockets to close, which under Node against `wrangler dev` takes about 40 seconds.

[`examples/game-arena-fast`](https://github.com/mertdogar/super-line/tree/main/examples/game-arena-fast) has a bot runner of its own for the [fast path](/how-to/multiplayer-fast-path), against its Node server: `pnpm bench --players 10 --duration 25`, and the same game over the WebSocket alone with `--no-fast`. It reports frames and commands per route, and fails a fast-path run on any fallback or any frame that arrives over the WebSocket while it measures. Its bots join two at a time, because WebRTC sessions from one public address connect reliably only one or two at once.

Bots draw nothing and never read the prediction, so the client runs none for them. A browser player, which predicts its own character every frame, costs more on the client than a bot does.

::: warning A local run measures your machine, not Cloudflare
Under `wrangler dev` the Durable Object, the Worker in front of it and every bot share one machine's cores, so a busy machine slows all three at once. Deployed Workers place the object elsewhere and bill and limit CPU differently. The runner prints its own CPU use, its event-loop delay and the machine's load average for that reason: record the load with every run, don't treat a run on a loaded machine as a baseline, and don't publish local numbers as Cloudflare numbers. On deployed Workers the server's tick durations read `0` in any case.
:::

## Next

- [Multiplayer game worlds](/how-to/plugin-multiplayer): the main guide.
- [Run game worlds on Cloudflare](/how-to/multiplayer-on-cloudflare): one Durable Object per world, wakes and saves.
- [Send frames over a lossy fast path](/how-to/multiplayer-fast-path): frames and movement over WebRTC, and what it costs.
- [Server-ticked worlds](/concepts/server-ticked-worlds): why the server ticks and how frames are sent.
- [Build a multiplayer game](/tutorials/build-a-multiplayer-game): the tutorial.
- [`examples/game-arena`](https://github.com/mertdogar/super-line/tree/main/examples/game-arena): the profiling card (`src/profiler.ts`), the delay wrapper (`src/netsim.ts`) and the bot runner (`bench/run.ts`).
