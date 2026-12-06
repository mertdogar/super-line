# example: game-arena-fast

The game from `examples/game-arena` (a top-down arena: round characters, walls, one shared ball) with the
multiplayer **fast path** turned on. The world runs in a plain Node server instead of a Durable Object, and each
seated player gets a second, lossy route beside their WebSocket: frames come down, and movement commands go up, on
unordered, never-retransmitted WebRTC data channels through the Cloudflare Realtime SFU. A late frame is dropped
instead of holding up the ones behind it.

- **`@super-line/plugin-multiplayer`** runs the worlds: 30 ticks a second, frames 10 times a second, many worlds in
  one process (`onlyWorld: null`).
- **`@super-line/multiplayer-cloudflare`** is the fast path: `cloudflareFastPath({ appId, token })` on the server,
  `cloudflareFastPathClient()` in the page.
- **`@super-line/plugin-auth`** gives every player a real account, so a seat belongs to a signed-in user.
- **PlayCanvas** draws it, as in `game-arena`.

Joining, seats, the clock and resync stay on the WebSocket. A player whose WebRTC fails keeps playing over it.

## What changes against game-arena

- **The command is marked fast** (`fast: () => true` in `src/world.ts`): the only command is the walking direction,
  which is worthless once a newer one exists. With the fast path up, `world.send()` settles `{ handled: true }` once a
  frame shows the server took the command; a rejection is not reported on that route. Without it the command goes
  over the WebSocket and settles `applied` or `rejected` as before.
- **The server is Node** (`src/server.ts`): one `http.Server` with `/health` and the WebSocket on `/ws`, accounts and
  worlds in memory, so a restart starts with neither.
- **The page** has a link in the top-right panel to switch between the fast path and WebSocket only (`?fast=0`), and
  the profiling card adds the route: whether the fast path is up, frames lost, fallbacks to the WebSocket, packets
  trimmed, and the server's fast seats, fast frame size, frames too large for a link, and fallbacks.
- The operator buttons of `game-arena` are left out.

## Run it locally

No Docker and no Cloudflare account, only a Realtime SFU app. From the repo root, once: `pnpm install`. Then, from
this directory:

```bash
cp .dev.vars.example .dev.vars   # fill in REALTIME_SFU_APP_ID and REALTIME_SFU_BEARER_TOKEN; .dev.vars is gitignored
pnpm dev                         # world server on :8080, page on http://localhost:5173 (Vite, proxies /ws)
```

Variables already in the environment work too, so `.dev.vars` is optional. The credentials are read by the server
only; the page never sees them. Without them the server starts anyway and says so:

```
fast path: OFF, REALTIME_SFU_APP_ID and REALTIME_SFU_BEARER_TOKEN are not set; frames and commands use the WebSocket only
```

Open the page in two tabs, sign up as two people, and walk with WASD or the arrow keys. The card's **Fast path**
line turns to `up` about a second after joining. Follow the **WebSocket only** link to compare the same game on the
connection alone; the card then says `off (?fast=0)`.

The **WebSocket delay** control (`?delay=150&jitter=20`) delays the super-line connection only. It does not delay the
fast path's WebRTC traffic, so with a delay set the two routes are no longer compared on the same network.

## Benchmark with bots

`bench/run.ts` plays N headless players against a running server. Each bot signs up, joins and, unless `--no-fast`,
opens the fast path through node-datachannel's `RTCPeerConnection` polyfill; bots join **two at a time** (see
below). After two quiet seconds it measures for the set duration and exits non-zero with its reasons on any failure.

```bash
pnpm start                                   # terminal 1: the server, as in pnpm dev but without the page
pnpm bench --players 10 --duration 25        # terminal 2: fast path
pnpm bench --players 10 --duration 25 --no-fast   # same game, WebSocket only
```

| flag | default | |
| --- | --- | --- |
| `--players` | 10 | bots to run; the server allows 10 per world unless `MAX_PLAYERS` says otherwise |
| `--duration` | 20 | seconds measured |
| `--no-fast` | off | keep every bot on the WebSocket |
| `--world` | `bench-<time>` | world to join |
| `--url` | `ws://localhost:8080` | base socket URL (`ws://localhost:8787` under `wrangler dev`) |
| `--delay`, `--jitter` | 0 | simulated one-way delay on each bot's WebSocket, ms; the fast path is not delayed |
| `--json` | | also write the whole report to this file |

It reports, per bot and per route, frames per second, frame size and frame latency; commands applied (WebSocket
replies) and handled (acknowledged by a fast-path frame) with their times; frames lost, fallbacks, packets trimmed;
and from the server, tick time, tick rate and its fast-path counters. **Frame latency** is the bot's estimate of the
server clock when the frame arrives, minus when the server built it; the estimate comes from the clock pings over the
WebSocket, so it is only as good as their round trip (about a millisecond against a local server). A fast-path run
fails if a bot's fast path does not come up within 20 seconds, if any frame arrives over the WebSocket during the
measured window, or on any fallback. Every run prints the machine's load average.

The byte columns are unequal on purpose: a fast-path frame is a patch against the last frame **that seat
acknowledged**, so it is larger than a WebSocket patch against the previous broadcast. The server's numbers
(`multiplayer({ stats: true })`, which this server sets for the card and the bench) ride only in the clock reply,
not in frames on either route.

**A local run measures this machine.** The server, the bots and their WebRTC stacks share its cores. Read the load
average before trusting a number, and do not take one run as a baseline.

## One public address, two at a time

WebRTC sessions opened from one public IP address connect reliably one or two at a time; three or more at once
tend to lose their first connectivity checks and connect only after retries of several seconds, or not at all. This
binds the bot runner (hence two at a time), several players behind one office or home router joining at the same
moment, and a server opening several SFU sessions.

## Run it in a Container

The same server, bundled, runs in a Cloudflare Container. A small Worker (`src/worker.ts`) serves the page from
`./dist` and forwards `/ws` to a Durable Object that starts the Container with `enableInternet: true` (the SFU API and
its WebRTC traffic are on the Internet), passes it the two SFU values from **Worker secrets** as environment
variables, waits for `/health`, and forwards the socket to port 8080.

```bash
pnpm build      # the page into dist/, the server into dist-server/server.mjs (node-datachannel stays outside)
docker build -t game-arena-fast .
docker run --rm -p 8080:8080 --env-file .dev.vars game-arena-fast   # then pnpm bench, or open it with pnpm dev:client
pnpm container:dev   # pnpm build && wrangler dev: Worker + Container on http://localhost:8787 (needs Docker)
```

`wrangler dev` reads the secrets from `.dev.vars` (or `--env-file <file>`).

**Every world lives in one Container.** The Worker always asks for the Durable Object named `arena`, so the record of
which Container holds which world is that constant name. A deployment with several Containers would add a record of
world → Container (a Durable Object or KV keyed by world), route `/ws?world=` by it, and place new worlds by load.

To deploy (not done from this repo):

```bash
pnpm build
npx wrangler secret put REALTIME_SFU_APP_ID
npx wrangler secret put REALTIME_SFU_BEARER_TOKEN
npx wrangler deploy
```

Before you do: getting a Container can take minutes the first time; the instance size is set in `start()`
(`standard-1`); the Container stops 10 minutes after its Durable Object goes inactive, and whether an open WebSocket
forwarded through that object keeps it active has not been checked; accounts and worlds are in memory, so a new
Container starts empty; anyone who can open the page can sign up.

## What has been checked

On one laptop, against the real SFU: `pnpm dev` with the page in Chrome (fast path up, fast commands handled, the
`?fast=0` switch), the bench at 2 and 10 players with and without `--no-fast` against the Node server, `docker build`
and the image run locally with the bench against it, and `wrangler dev` with the Container and the bench through the
Worker. Not checked: a deployed Worker and Container, and the page in browsers other than Chrome.

## How it fits together

- **`src/world.ts`** — the game, copied from `game-arena` with the command marked fast.
- **`src/contract.ts`** — plugin-auth's fragment and the game's.
- **`src/server.ts`** — the Node server: plugin-auth, the multiplayer kit with the fast path when the credentials are
  set, `/health`, a clean shutdown on `SIGTERM`.
- **`src/main.ts`** — sign-in, join with `cloudflareFastPathClient()` unless `?fast=0`, keyboard to commands.
- **`src/profiler.ts`**, **`src/scene.ts`**, **`src/netsim.ts`** — the card (with the fast-path lines), the PlayCanvas
  scene and the simulated WebSocket delay, copied from `game-arena`.
- **`src/worker.ts`**, **`wrangler.jsonc`**, **`Dockerfile`**, **`scripts/build-server.mjs`** — the Container
  packaging.
- **`bench/run.ts`** — the bot runner.
