# example: game-arena

A top-down 2D arena for up to ten signed-in players: round characters walk around, bump into walls and into each
other, and push one shared ball. The server runs the game; each browser predicts its own character and draws
everyone else smoothly a moment behind.

- **`@super-line/plugin-multiplayer`** runs the world: 30 ticks a second, what changed sent 10 times a second.
- **`@super-line/plugin-auth`** gates it: sign up or sign in first; a guest cannot take a seat. The account name
  floats above each character.
- **Cloudflare**: one Durable Object per world, under `wrangler dev`.
- **PlayCanvas** (engine from npm) draws it; the name tags are plain HTML laid over the canvas.

## Run it locally

From the repo root, once:

```bash
pnpm install
```

Then, from this directory:

```bash
pnpm dev        # vite build && wrangler dev → http://localhost:8787
```

Open the page in two tabs, sign up as two people, and move with WASD or the arrow keys. Things to try:

- **Push the ball** — walk into it; it rolls, slows down and bounces off walls.
- **Reload** — you come back as the same character in the same spot. A dropped player keeps their seat for 30
  seconds.
- **Same account, second tab** — sign in as the same person in another tab: the new tab takes the character and
  the old one says it was replaced.
- **Another world** — `http://localhost:8787/?world=cellar` is a separate world on its own Durable Object.

Each tab keeps its own session (in `sessionStorage`), so tabs of one browser can be different players.

## What this shows from plugin-multiplayer 0.2.0

- **Patch frames** (`frames: 'patch'`): each frame carries only what changed since the last one. The walls are part
  of the state but never move, so they cost nothing after the join. Compare the profiling card's frame size with
  `pnpm dev --var FRAMES:whole`, which sends the whole state every frame. Cloudflare compresses frames for clients
  that offer `permessage-deflate`; the card's frame size is measured before compression.
- **Seeding a world** (`initialState: (world) => …`): a new world gets its own walls, placed from its name. Open
  `?world=other` to see a different arena; the same name always gives the same one.
- **Trusted changes** (`worlds.run`): open the page with `?operator=dev` and press **New layout**. The server swaps
  the walls with no player as the sender, and the next tick pushes anyone caught inside a wall out of it.
- **Removing a seat** (`worlds.removeSeat`): with two tabs in one world and `?operator=dev` on one of them, press
  **Remove** next to the other player. That tab shows the operator's reason and keeps its connection.

The operator key is the `OPERATOR_KEY` var in `wrangler.jsonc` (`dev` locally); a wrong key is `FORBIDDEN`. Change
it before deploying.

## Simulated network delay

On localhost every frame arrives at once, which hides what the netcode does. The page can hold its own frames back:
`?delay=150` delays every frame by 150 ms in each direction (so a round trip takes about 300 ms), and `&jitter=20`
adds up to 20 ms more at random per frame. Frames never overtake each other, as on a real socket. The **network
delay** control in the bottom-right corner switches between 0, 50, 150 and 300 ms while you play and keeps the URL in
step, so a reload keeps the setting.

`src/netsim.ts` has no browser dependency: `delayedTransport(transport, { setting })` wraps any client transport,
reading `setting()` for every frame, so a Node script can delay its own connections the same way.

## Profiling card

The card in the top-left corner is always on. Before you sign in it shows the browser's side only: frame rate and
frame time, CPU time split into update and render, GPU time where the browser can measure it, and draw calls. Once
you have a seat it adds the network and the server:

- **Client** (from `world.stats()`): round trip, render delay with lateness and jitter, prediction lead and
  correction, frames received per second and their size, time since the last frame, and pending, applied, rejected
  and superseded commands.
- **Server** (the server runs with `stats: true`; the page asks for a clock reading every second, so these refresh
  about once a second): tick duration (last, mean and max) against the 33.3 ms a tick may take at 30 ticks a second,
  achieved tick rate, ticks dropped, and seats seated and away.
- The simulated network setting in force.

Under the numbers each time series has its own rolling bar chart, newest at the right: frame time (green within
60 fps, yellow within 30 fps, red slower, with the CPU time in blue over it), and smaller strips for round trip,
render delay, lateness, jitter, prediction lead, correction, frames in, frame size, time since the last frame,
pending commands, server tick (max) and tick rate. Bars are coloured against their budget where one exists, which a
dashed line marks; the others are grey. The `−` in the corner folds the card to its numbers (remembered per
browser). Switch the delay control to 150 ms and the round trip climbs to about 300 ms and the render delay follows.

## Benchmark with bots

`bench/run.ts` plays N headless players against a world that is already running (it does not start one). Each bot
signs up, joins, and walks in a random direction that changes every 0.3–1.5 s. After everyone has joined and two
seconds have passed, it measures for the set duration, prints a table and exits non-zero if anything failed.
At the end every bot leaves its seat and the script exits at once rather than waiting for sockets to close, which
under Node against `wrangler dev` takes about 40 s.

```bash
pnpm dev --var MAX_PLAYERS:100     # terminal 1: the world allows 10 players unless MAX_PLAYERS says otherwise
pnpm bench --players 50 --duration 20 --json bench-50.json   # terminal 2
```

| flag | default | |
| --- | --- | --- |
| `--players` | 10 | bots to run |
| `--duration` | 20 | seconds measured, after the ramp |
| `--world` | `bench-<time>` | world to join; a fresh name means fresh accounts |
| `--url` | `ws://localhost:8787` | base socket URL |
| `--delay`, `--jitter` | 0 | simulated one-way delay and jitter per bot, ms (`src/netsim.ts`) |
| `--ramp` | 5 | bots started per second |
| `--json` | | also write the whole report to this file |
| `--timestamp` | now | the run's timestamp in the report |

Per bot it reports the command round trip (from `send` until the command is applied, so up to one tick of
queueing is included) as median and p95, frames received per second, frame size, and commands sent, applied,
rejected and superseded, with what was still pending at the end. From the server (`multiplayer({ stats: true })`,
read through each bot's clock ping once a second) it reports tick duration against the 33 ms budget, the achieved
tick rate, catch-up ticks dropped and seats. A run fails on any join failure (with its code, e.g. `WORLD_FULL`), a
closed world, fewer than 90% of the configured ticks or frames, dropped ticks, or a runner that is itself saturated.
It reports its own CPU and event-loop delay and the machine's load average, because it shares the machine. Bots
draw nothing and never read the prediction, so the client runs none for them; a browser player, which predicts its
own character every frame, costs more on the client than a bot does.

**A local run measures this laptop, not Cloudflare.** Under `wrangler dev` the Durable Object, the Worker in front
of it and every bot share one machine's cores, so a busy machine slows all three at once; real Workers place the
object elsewhere and bill and limit CPU differently. Check the load average the report prints before trusting a
number: on a machine already busy with other work a run shows stalls that are not the world's. On deployed Workers
the server's tick durations read 0, because timers only advance after I/O there.

## How it fits together

- **`src/world.ts`** — the game, imported by both the Worker and the page: the state and command schemas, the
  seeded wall `layout`, and the plain collision code (circle against rectangle, circle against circle, the ball's kick, bounce and
  friction). It never reads who is connected, because the browser runs the same code to predict its own moves.
- **`src/contract.ts`** — one contract with plugin-auth's fragment and the game's fragment.
- **`src/worker.ts`** — the Worker answers only `/ws?world=<name>` and sends it to the Durable Object named after the
  world; everything else is a static file or a 404. The object runs plugin-auth (users and sessions in its own
  SQLite) and the multiplayer plugin, whose `authorize` lets only signed-in users in and hands the game their
  account name. `onlyWorld` is the object's own name, so one socket only ever reaches its own world. The two
  operator requests check the key and call `worlds.run` and `worlds.removeSeat`.
- **`src/main.ts`** — `authClient` for the form; after every sign-in, sign-out or reload it builds a fresh
  `multiplayerClient` on the current connection and joins. Signing out leaves the world first, so the character
  disappears at once instead of after the 30-second grace. Each frame it reads `world.at(id)` for every character
  and the ball, sends the keyboard direction whenever it changes, and shows a notice when another tab took the seat.
- **`src/profiler.ts`** — the profiling card: plain DOM for the numbers and one 2D canvas for the charts, fed once per
  rendered frame from PlayCanvas's `app.stats` and `world.stats()`; history lives in fixed-size typed-array rings.
- **`src/netsim.ts`** — the simulated delay: a transport wrapper and the page's current setting.
- **`src/scene.ts`** — the PlayCanvas side: an orthographic camera looking straight down (screen up is the arena's
  smaller y), cylinders for characters, boxes for walls, a sphere for the ball.

## Things to know

- **Accounts belong to a world.** Users and sessions live in the world's Durable Object, so an account made in
  `lobby` does not exist in `cellar`.
- **A ticking world stays in memory** while anyone is seated: under `wrangler dev` its tick timer keeps the object
  running, and each browser's clock request every 5 seconds is a real message to it as well. It saves every 5
  seconds and when someone joins or leaves, so if it is ever evicted it comes back from that save. When the last
  seat empties it stops ticking and can sleep.
- **Worlds saved before the walls joined the state** fail to load: the join fails with `STATE_INVALID` because the
  saved row no longer fits the state schema. Delete the local state with `rm -rf .wrangler/state` (this also
  deletes the accounts) and sign up again.
- The tests in `test/` (collisions, the simulated delay, the card's ring buffer and scaling) run with the repo's
  fast lane (`pnpm test:fast` from the root).
