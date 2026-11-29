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

Reading it is cheap. Counters and rolling values are kept where frames, commands and clock replies already arrive, and a frame arriving computes nothing for stats. Two numbers are worked out on the first `stats()` read after a frame, and only then: `frameBytes`, which re-encodes the latest frame as JSON, and `correction`, which needs the first prediction made from the new frame. That prediction is the one your next render reads anyway through `world.at(world.seat)` or `world.predicted`, so a page that draws its own player pays nothing extra. A client that never predicts, such as a headless bot, never pays for it.

`WorldStats` and `WorldServerStats` are both exported from `@super-line/plugin-multiplayer/client`.

| Field | Unit | Meaning | A bad value |
| --- | --- | --- | --- |
| `rttMs` | ms | Smoothed round trip of the join and clock requests. `undefined` until one comes back. | Much higher than the network's ping: the server or the client's event loop is slow to answer. |
| `clockErrorMs` | ms | How far clock readings land from the client's estimate of the server clock, smoothed. | Growing or large against a tick (33 ms at 30 ticks): the estimate is unsteady, so prediction lead and render delay wobble. |
| `renderDelayTicks` | ticks | How far behind the estimated server tick other entities are drawn. `0` in a world with no tick. | Far above `1 + tickRate / sendRate`: frames arrive late or unevenly, and other players look delayed. |
| `renderDelayMs` | ms | The same delay in milliseconds. | As above. |
| `latenessMs` | ms | How late state frames arrive against the estimated server clock, smoothed. `undefined` before the first measurement. | Rising steadily: the server or the network is falling behind. |
| `jitterMs` | ms | How much that lateness varies, smoothed. | Large against a tick: the render delay widens to cover it (it adds twice the jitter). |
| `predictionLeadTicks` | ticks | How many ticks ahead of the latest frame the prediction runs. `0` in a world with no tick. | Many ticks: your own moves are predicted far ahead, so corrections get larger. It is capped at two seconds of ticks. |
| `framesPerSecond` | per second | State frames received over about the last second. | Below the world's `sendRate`: frames are being lost, delayed, or the server is not sending them on time. |
| `frameBytes` | bytes | The latest frame's size with the default JSON serializer. | Growing with players until the send rate multiplied by it saturates the connection. See [Frame size](#frame-size-grows-with-players). |
| `msSinceFrame` | ms | Time since the latest frame arrived. | Well above `1000 / sendRate`: frames have stalled. Seconds means the world stopped sending or the socket is dead. |
| `pendingCommands` | count | Commands sent and not yet shown in a frame, rejected or failed. | Growing: the server is not acknowledging commands, so the prediction replays more and more of them. |
| `commandsSent` | count | Commands sent since the handle opened. | |
| `commandsApplied` | count | Commands the server applied. | |
| `commandsRejected` | count | Commands the server refused, including `onCommand` throws (`INTERNAL`). | Any steady rise: the client sends what the game refuses, or `onCommand` throws. Listen to the `rejected` event for the codes. |
| `commandsSuperseded` | count | Commands replaced by a newer `send` before they left. At most one command goes out per tick. | High is normal if you call `send` every render frame; it means only the newest input per tick is sent. |
| `correction` | state units | How far the latest frame moved your predicted entity: the straight-line distance over the numeric fields your `entity` returns, between the last prediction from the previous frame and the first from the new one. Keeps its last value when nothing predicted between two frames; `undefined` without `entity` or before a comparison. | Regularly large: the client's prediction disagrees with the server. Usually `onCommand` or `predict ?? onTick` reads something the client does not have. |
| `server` | | The server's numbers from the latest clock reply, or `undefined` when the server runs without `stats`. | |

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
| `frameBytes` | bytes | The latest state frame, encoded with the server's serializer as it goes on the wire. | Growing with players (see below). |
| `framesSent` | count | State frames sent since the world loaded. | Rising slower than `sendRate` per second. |
| `seated` | count | Seats held by a connection. | |
| `away` | count | Seats held for a dropped player. They count toward `maxPlayers` and keep the world ticking. | Many away seats for long: players drop and do not come back within `seatGraceMs`. |
| `saveMs` | ms | Duration of the latest save. | Long against `saveEveryMs`, or growing with the state's size. |

Durations use `performance.now()`. On deployed Cloudflare Workers that clock advances only after I/O, so tick durations, and often save durations, read `0` there. `wrangler dev` measures normally. See [Durations read 0 on deployed Workers](/how-to/multiplayer-on-cloudflare#durations-read-0-on-deployed-workers).

## Choose the rates

A world's rates are set in two places: the game's `defineWorld` and the server and client options.

| Setting | Where | Default | What it trades |
| --- | --- | --- | --- |
| `tickRate` | `defineWorld` | none: the world only reacts to commands | Simulation steps a second, at most 60. Each tick must finish in `1000 / tickRate` ms. Higher is finer movement and quicker command handling, and more server CPU. |
| `sendRate` | `defineWorld` | `min(10, tickRate)` | Frames a second, at most `tickRate`. Every frame is the whole state to every seat, so this multiplies bandwidth directly. Lower it and the render delay grows. |
| `clockEveryMs` | `multiplayerClient` options | 5 000 | How often a seated client of a ticking world asks for a clock reading. Faster keeps the clock estimate and the server numbers fresh, and costs one request per client per interval. On Cloudflare each one is a real message to the world's object. |
| `seatGraceMs` | `multiplayer` options | 30 000 | How long a dropped player's seat is held. Longer survives slower reconnects; an away seat still counts toward `maxPlayers` and keeps a ticking world running. `0` leaves at once. |
| `saveEveryMs` | `multiplayer` options | 5 000 | How often a ticking world writes its row. Lower loses less play to a restart or eviction, and writes more often. |

How the rates combine on the client:

- **Render delay.** Other players are drawn `lateness + 1 + tickRate / sendRate + 2 × jitter` ticks behind the estimated server tick. At 30 ticks and 10 sends a second with frames on time, that is 4 ticks, about 133 ms, plus whatever the network adds. To draw others closer to now, raise `sendRate`; the cost is bandwidth.
- **Prediction lead.** Your own entity is predicted ahead to the tick a command sent now would first show at, worked out from recent commands and held between one tick and two seconds of ticks. It grows with the round trip, not with the rates.
- **Command rate.** In a ticking world at most one command goes out per tick; a newer `send` before the next tick supersedes the queued one. So `tickRate` is also the highest input rate the server sees.

### Frame size grows with players

There are no deltas and no per-player views: every frame is the whole state, encoded once per world and sent to every seat. In the example arena a frame grows by about 190 bytes per player. Two consequences:

- **Per client**, inbound bytes a second are `frameBytes × sendRate`, and `frameBytes` grows with the number of players.
- **Per world**, outbound bytes a second are that times the number of seats, so they grow with the square of the player count.

Watch `frameBytes` (client or server) as players join. To keep it down, keep in the state only what clients draw or predict, prefer short keys and flat records, and lower `sendRate` before you raise `tickRate`. This design suits tens of players in a world, not hundreds.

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

Bots draw nothing and never read the prediction, so the client runs none for them. A browser player, which predicts its own character every frame, costs more on the client than a bot does.

::: warning A local run measures your machine, not Cloudflare
Under `wrangler dev` the Durable Object, the Worker in front of it and every bot share one machine's cores, so a busy machine slows all three at once. Deployed Workers place the object elsewhere and bill and limit CPU differently. The runner prints its own CPU use, its event-loop delay and the machine's load average for that reason: record the load with every run, don't treat a run on a loaded machine as a baseline, and don't publish local numbers as Cloudflare numbers. On deployed Workers the server's tick durations read `0` in any case.
:::

## Next

- [Multiplayer game worlds](/how-to/plugin-multiplayer): the main guide.
- [Run game worlds on Cloudflare](/how-to/multiplayer-on-cloudflare): one Durable Object per world, wakes and saves.
- [Server-ticked worlds](/concepts/server-ticked-worlds): why the server ticks and why frames carry the whole state.
- [Build a multiplayer game](/tutorials/build-a-multiplayer-game): the tutorial.
- [`examples/game-arena`](https://github.com/mertdogar/super-line/tree/main/examples/game-arena): the profiling card (`src/profiler.ts`), the delay wrapper (`src/netsim.ts`) and the bot runner (`bench/run.ts`).
