# @super-line/plugin-multiplayer

Server-run game worlds for super-line. A **world** is one JSON state that only the game's own functions change
(join, leave, command, tick). The server runs them, ticks the world on a fixed clock and sends the state to every
seated player: the whole state, or only what changed. Clients predict their own player and draw everyone else smoothly a moment behind. The same
code runs in one Node process, which hosts many worlds, and on Cloudflare, with one Durable Object per world.

```bash
pnpm add @super-line/plugin-multiplayer
```

Guides: [run a game world](https://super-line.dogar.biz/how-to/plugin-multiplayer) ·
[game worlds on Cloudflare](https://super-line.dogar.biz/how-to/multiplayer-on-cloudflare) ·
[measure and tune](https://super-line.dogar.biz/how-to/multiplayer-measure-and-tune) ·
[tutorial](https://super-line.dogar.biz/tutorials/build-a-multiplayer-game) ·
[how it works](https://super-line.dogar.biz/concepts/server-ticked-worlds).

> **0.x.** The API may change between minor versions.

## The game

A game is a plain object of functions over its state. The schemas are any Standard Schema with a synchronous
validator; zod is used below.

```ts
// world.ts: imported by the server and the browser
import * as z from 'zod'
import { defineWorld } from '@super-line/plugin-multiplayer'

const player = z.object({ name: z.string(), x: z.number(), y: z.number(), ix: z.number(), iy: z.number() })

export const arena = defineWorld({
  state: z.object({ players: z.record(z.string(), player) }),
  command: z.object({ x: z.number().min(-1).max(1), y: z.number().min(-1).max(1) }),
  profile: z.object({ name: z.string().max(64) }),
  tickRate: 30, // ticks a second; leave it out and the world only reacts to commands
  sendRate: 10, // frames a second, at most tickRate; default min(10, tickRate)
  maxPlayers: 10,

  initialState: () => ({ players: {} }),
  onJoin(s, { player: id, profile }) {
    s.players[id] = { name: profile.name, x: 3, y: 3, ix: 0, iy: 0 }
  },
  onLeave(s, { player: id }) {
    delete s.players[id]
  },
  onCommand(s, input, { player: id }) {
    const me = s.players[id]
    if (me) Object.assign(me, { ix: input.x, iy: input.y })
  },
  onTick(s, { dt }) {
    for (const p of Object.values(s.players)) {
      p.x += p.ix * 7 * dt
      p.y += p.iy * 7 * dt
    }
  },

  // What the client draws: an entity per id, and how to blend two of them.
  entity: (s, id): { x: number; y: number } | undefined => {
    const p = s.players[id]
    return p && { x: p.x, y: p.y }
  },
  lerp: (a, b, t) => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t }),
})
```

- Functions change the state **in place**. Call `reject(code, reason?)` inside `onCommand` to refuse a command:
  the state goes back to what it was before the command, and the sender gets
  `{ applied: false, code, reason }`. If `onCommand` throws anything else, the result is `{ applied: false, code: 'INTERNAL' }`
  and the error is logged. A throw in `onTick` is logged and the loop goes on.
- Every function gets one context: `tick`, `now`, `players`, `predicting`, and `send(player, message)` /
  `broadcast(message)` for the optional `message` schema. Join, leave and command add `player` and `profile`;
  tick adds `dt` (always `1 / tickRate` seconds). Messages are sent only after the function returns, and are
  dropped if the command is rejected.
- The browser runs `onCommand` and `predict ?? onTick` to predict its own moves. Keep them free of anything only
  the server knows: while predicting, `ctx.players` is just your own seat, `ctx.profile` is `undefined`, and
  `send`/`broadcast` do nothing. Pass a separate `predict` when the tick does work the client cannot repeat.
- `defineWorld` throws a `TypeError` for a `maxPlayers` that is not positive, a `tickRate` outside `(0, 60]`, a
  `sendRate` above `tickRate`, and an `initialState()` that is not plain JSON.
- A player id is the seat's principal (below). It is a key in the state, so every player sees it. Entity ids
  share the space with player ids: name a non-player entity something no principal can be (`'ball'` next to
  UUIDs).

## Wiring

```ts
// contract.ts
import { defineContract } from '@super-line/core'
import { multiplayerContract } from '@super-line/plugin-multiplayer'
import { arena } from './world.js'

export const arenaContract = multiplayerContract(arena)
export const contract = defineContract({ roles: { user: {} }, plugins: [arenaContract] })
```

```ts
// server.ts: one Node process, any number of worlds
import { createServer } from 'node:http'
import { createSuperLineServer } from '@super-line/server'
import { webSocketServerTransport } from '@super-line/transport-websocket'
import { memoryCollections } from '@super-line/collections-memory'
import { multiplayer } from '@super-line/plugin-multiplayer/server'

const mp = multiplayer({
  world: arena,
  onlyWorld: null, // host any world id
  authorize: ({ player }) => ({ profile: { name: player } }), // who may take a seat; return false to refuse
})

const server = createServer()
createSuperLineServer(contract, {
  transports: [webSocketServerTransport({ server })],
  collections: memoryCollections(), // required: each world is saved as a row
  authenticate: () => ({ role: 'user', ctx: {} }),
  plugins: [mp.plugin],
})
server.listen(8080)
```

```ts
// browser
import { multiplayerClient } from '@super-line/plugin-multiplayer/client'

const mp = multiplayerClient(client, arenaContract) // one wrapper per connected super-line client
const world = await mp.join('lobby')

function onRenderFrame(input: { x: number; y: number }) {
  void world.send(input) // at most one command goes out per tick
  const me = world.at(world.seat) // your own character, predicted
  for (const id of Object.keys(world.state.players)) {
    if (id !== world.seat) draw(id, world.at(id)) // everyone else, interpolated
  }
  draw(world.seat, me)
}

world.on('closed', ({ reason }) => showNotice(reason))
```

The server kit's options:

| Option | Meaning |
| --- | --- |
| `world` | the game from `defineWorld` |
| `onlyWorld` | `string \| null`, required. A string is the one world id this server hosts; any other id gets `WRONG_WORLD` before `authorize` runs. `null` hosts any id. |
| `authorize` | required. `({ joiner, player, world, exists, ctx }) => false \| true \| { profile }`, may be async. Deny-by-default: `false` or a missing hook refuses the join with `FORBIDDEN`; a throw fails the join with that error if it is a `SuperLineError`, otherwise with `INTERNAL`. When the world has a `profile` schema, return `{ profile }`; it is validated and reaches the game as `ctx.profile`. `exists` is whether the world has been created. |
| `seatGraceMs` | how long a dropped player's seat is held, default 30 000; `0` leaves at once |
| `saveEveryMs` | how often a ticking world saves, default 5 000 |
| `stats` | measure each world, default `false`. See [Stats](#stats). |
| `frames` | `'whole'` (default) sends the whole state in every frame; `'patch'` sends only what changed since the previous frame. See [Patch frames](#patch-frames). |
| `initialState` | `(world) => state`, may be async. Builds a new world's state from outside the game, for example from a database. See [Server-side control](#server-side-control). |

The kit also has `worlds.get(id)`, `worlds.list()`, `worlds.delete(id)`, `worlds.run(id, fn)` and
`worlds.removeSeat(id, player, opts?)`. Deleting is the only way a world ends: the row goes, and every seated client
gets `closed` with `deleted`. See [Server-side control](#server-side-control).

### The world handle

`world.state` and `world.tick` are the latest server state. `world.predicted` is that state with your unconfirmed
commands re-applied and the tick run forward. `world.at(id)` is the entity to draw now: your own from the
prediction, glided over one tick so a correction bends instead of jumping, and everyone else's from a buffer of
recent states, a little in the past. At 30 ticks and 10 sends a second that is about 133 ms plus the network delay
behind. `world.serverTick()` is the estimated server tick. Events: `frame`, `message`, `seat`
(`joined | left | dropped | resumed`), `rejected` and `closed` (`{ reason, detail? }`). The `frame` event and
`world.state` always carry the whole state, also when the server sends patch frames.

`send(command)` resolves `{ applied: true, tick }` or `{ applied: false, code, reason? }`. In a ticking world a
newer `send` before the next tick resolves the waiting one with `SUPERSEDED`. It rejects with `DISCONNECTED` while
the connection is down: a command is never queued across a reconnect. A command counts as confirmed when a
state frame shows the server handled it, not when its response arrives, because the two can arrive in either
order.

While seated in a ticking world the client sends a clock request every 5 s (`clockEveryMs`). It feeds
`serverTick()` and, on Cloudflare, is a real message to the world's object. A world with no tick is never pinged.

## Patch frames

By default every frame is the whole state, so a frame costs the state's size whether or not anything moved. When
most of the state stands still, such as a large layout beside a few moving players, send patches instead:

```ts
const mp = multiplayer({ world: office, onlyWorld: null, authorize, frames: 'patch' })
```

Each frame then carries only what changed since the previous frame of that world, still encoded once for the whole
room. A patch is plain JSON, the exported type `StatePatch`. It mirrors the shape of the state and holds only the
keys that changed, each as one of: a nested patch object (go into the key); `[value]` (set the key); `[changes,
length]` (the key holds an array: `length` is its new length, `changes` holds by index what changed in each element,
in these same forms); `0` (delete the key). For example,
`{ "units": { "u7": { "x": [12.5] }, "u3": 0 }, "phase": ["over"], "path": [{ "2": [9] }, 3] }` moves unit `u7`,
removes `u3`, sets `phase`, and makes `path` three long with `9` as its last element. An array whose elements shifted
(one inserted or removed before the end) is sent whole as `[value]`, so keep things that come and go in records
keyed by id.

Nothing changes on the client. A joining or re-joining player gets the whole state first. The client applies each
patch, and parts it did not touch keep their object identity (`next.layout === prev.layout` when nothing under
`layout` changed), so a renderer can skip them by reference. Each patch frame carries a counter `n`. A patch at or
below the latest `n` is dropped (a join's response and room broadcasts can arrive out of order through a broker
adapter such as Redis). A patch that skips ahead means a frame was lost, for example to a WebSocket server set to
drop frames under backpressure: the client asks once for the whole state by joining again on the same connection
(no new seat, no `onJoin`) and ignores patches until it arrives, as it does while any join is in flight. A new clock
epoch and a wake send a whole frame. A raw `client.on('mp.state')` listener receives `StateFrame | PatchFrame`; the
world handle's `frame` event stays a whole `StateFrame`, carrying `n` in patch mode. A 0.2.0 client reads both modes with no
option, and needs nothing beyond ECMAScript built-ins to apply a patch.

Turn it on when most of the state does not change between frames. When nearly everything moves every frame, a patch
is about as large as the state and the server diffs it each frame for nothing.

## Server-side control

**Seed a new world.** `multiplayer({ initialState: (world) => state })` builds the state of a new world from the
world id, for example from a database. It runs only when a world is created (no saved row, not in memory), may be
async, and concurrent first joins share one call. Its result must be plain JSON and pass the state schema, or the join
fails with `STATE_INVALID`. A throw reaches the joiner unchanged (a `SuperLineError` keeps its code, anything else is
`INTERNAL`). Either way no world and no row are created, and the next join tries again. After
`worlds.delete(id)` the next join seeds again. `defineWorld`'s `initialState()` stays required: the client and
`defineWorld`'s JSON check use it.

```ts
const mp = multiplayer({
  world: office,
  onlyWorld: null,
  authorize,
  initialState: async (world) => ({ layout: await loadLayout(world), players: {} }),
})
```

**Change a world.** `worlds.run(id, fn)` runs `fn(state, ctx)` on a world with no player as the sender and the
guarantees of a command: it runs on a copy, so a throw (including `reject()`) leaves the state untouched and is
rethrown. Then the change goes out the way a command's result does: in a world whose clock runs, in the next frame
and the next periodic save; in a world with no clock running (no `tickRate`, or a ticking world with no seats), as
one frame and a save at once, which `run` awaits. Its messages go out after the frame. A world that is not live is
loaded from its row. It never creates a world: it resolves `false` when there is none.

```ts
await mp.worlds.run('lobby', (s, ctx) => {
  s.layout = newLayout
  ctx.broadcast({ type: 'layout-changed' })
})
```

**Remove a seat.** `worlds.removeSeat(id, player, { reason })` ends a seat now, held or away: `onLeave` runs, the
player leaves the state, and others get `seat` with `left`. The seat's connection gets `closed` with `removed` and
`detail` set to your `reason`. Its socket stays open, as with `replaced`, and its handle does not re-join. A world that
is not live is loaded from its row, so an away seat can be removed after a restart. It resolves `false` when the
world or the seat does not exist. The player can join again later through `authorize`.

## Stats

Both halves measure what the plugin does, for a profiling overlay or a load run.

**Client.** `world.stats()` returns plain numbers and is cheap enough to call every render frame: the counters
and rolling values are kept where frames, commands and clock replies already arrive, and a frame arriving computes
nothing for stats. Two numbers are worked out on the first `stats()` read after a frame, and only then: the frame
size, which re-encodes the latest frame as JSON, and `correction`, which needs the prediction from the new frame.
That is the prediction the next render reads anyway (`world.at(world.seat)` or `world.predicted`), so a page that
draws its own player pays nothing extra; a client that never predicts, such as a headless bot, never pays for it.

| Field | Unit | Meaning |
| --- | --- | --- |
| `rttMs` | ms | smoothed round trip of the clock requests; undefined until one returns, and in a world with no tick |
| `clockErrorMs` | ms | how far clock readings land from the client's estimate of the server clock, smoothed |
| `renderDelayTicks`, `renderDelayMs` | ticks, ms | how far behind the server clock other entities are drawn |
| `latenessMs`, `jitterMs` | ms | how late frames arrive against the clock, and how much that varies |
| `predictionLeadTicks` | ticks | how many ticks after it is sent a command first shows; the prediction runs that far ahead of the server's clock |
| `framesPerSecond` | per second | state frames received over about the last second |
| `frameBytes` | bytes | the latest frame's size on the wire with the default JSON serializer; with patch frames, the patch |
| `msSinceFrame` | ms | time since the latest frame arrived |
| `pendingCommands` | count | sent and not yet shown in a frame, rejected or failed |
| `commandsSent`, `commandsApplied`, `commandsRejected`, `commandsSuperseded` | count | since the handle opened |
| `correction` | state units | how far the latest frame moved your predicted entity: the straight-line distance over the numeric fields `entity` returns, between the last prediction made from the previous frame and the first made from the new one. It keeps its last value when nothing predicted between two frames, and is undefined without `entity` or before a comparison |
| `server` | | the server's numbers from the latest clock reply, or undefined |

**Server.** With `multiplayer({ ..., stats: true })` each world records the numbers below. They ride in every
clock reply, so a client sees them as `world.stats().server`, and the kit returns them as `stats` from
`worlds.get` and `worlds.list` for a live world. With `stats` off nothing is measured and the clock reply carries
only `tick`, `ms` and `epoch`. The type is `WorldServerStats`.

| Field | Unit | Meaning |
| --- | --- | --- |
| `tickMsLast` | ms | the latest tick: `onTick` and sending the messages it queued, not the frame |
| `tickMsMean`, `tickMsMax` | ms | over the last completed one-second window |
| `ticksPerSecond` | per second | ticks run in that window |
| `ticksDropped` | ticks | catch-up ticks skipped because the loop fell more than 5 behind, since the world loaded |
| `frameBytes` | bytes | the latest state frame, encoded once more with the server's serializer, as it goes on the wire; with patch frames, the patch |
| `framesSent` | count | state frames sent since the world loaded |
| `seated`, `away` | count | seats held by a connection, and seats held for a dropped player |
| `saveMs` | ms | the latest save |

Measuring a frame costs one extra encode per send, which is why `stats` is off by default. Durations use
`performance.now()`. On deployed Cloudflare Workers, `performance.now()` and `Date.now()` only advance after I/O,
so a tick that does no I/O reads `0` there; `wrangler dev` advances them normally. Use Cloudflare's CPU profiling
for production tick cost. A save writes to the object's SQLite, and may read `0` for the same reason.

To refresh the server's numbers about once a second, ping faster:
`multiplayerClient(client, arenaContract, { clockEveryMs: 1000 })`. `WorldStats` and `WorldServerStats` are both
exported from `/client`.

## Seats

A seat belongs to the connection's principal, which is the server's `identify(conn)` and falls back to the
connection id.

- **A drop** puts the seat away for `seatGraceMs`. The character stays in the world, others get `seat` with
  `dropped`, and the game hears `onLeave` only when the grace runs out. An away seat still counts toward
  `maxPlayers` and keeps the world ticking.
- **A reconnect** within the grace resumes the seat without `authorize` or `onJoin`. The wrapper re-joins on its
  own after a reconnect.
- **The newest connection wins.** The same principal joining from a second connection takes the seat. The first
  gets `closed` with `replaced`, and its socket stays open. Its handle is closed for good: to play there again,
  build a new wrapper and join.
- **Without `identify`**, every connection is its own principal, so a reconnect is a new player and the old
  seat expires after the grace.
- **The server can remove a seat** with `worlds.removeSeat`. The client gets `closed` with `removed`; its socket
  stays open and its handle does not re-join.

## Saving

Each world is one row in the server-only collection `mpWorlds`, which the contract fragment declares: the state,
the tick and the seats with their profiles. Clients get `FORBIDDEN` on it. The row is written on join, on leave
and grace expiry, every `saveEveryMs` while ticking, and after every applied command in a world with no tick. A crash or restart can lose up to one save interval of a ticking world.

On the first join after a restart the world loads from its row with every seat away. A row whose state no longer
fits the state schema fails the join with `STATE_INVALID` until the host fixes or deletes it.

A server with no `collections` backend refuses to start. A row is capped at 2 MB on Durable Object SQLite. A save
over a backend's limit is logged on every attempt, and the world keeps running from memory.

## On Cloudflare

Run one Durable Object per world, reached by the world's name, and set `onlyWorld` to that name so one socket can
only ever reach its own world. Route only the socket path to the object, because every request wakes it:

```ts
// worker.ts
import { cloudflareCollections } from '@super-line/collections-cloudflare'
import { createDurableNode, routeToNode } from '@super-line/transport-cloudflare'

export class WorldNode extends createDurableNode((ctx, _env: Env, base) => {
  const name = ctx.id.name
  if (name === undefined) throw new Error('WorldNode must be reached by name')
  const collections = cloudflareCollections(ctx.storage, contract.collections)
  const mp = multiplayer({ world: arena, onlyWorld: name, authorize: () => ({ profile: { name: 'guest' } }) })
  return createSuperLineServer(contract, {
    ...base,
    collections,
    authenticate: () => ({ role: 'user', ctx: {} }),
    plugins: [mp.plugin],
  })
}) {}

export default {
  fetch: (request, env) => {
    const url = new URL(request.url)
    const world = url.searchParams.get('world')
    if (url.pathname !== '/ws' || !world) return new Response('Not found', { status: 404 })
    return routeToNode(request, env.WORLDS, { name: () => world })
  },
} satisfies ExportedHandler<Env>
```

A world with no tick can hibernate between commands, once no dropped player's seat is still inside its grace
period (that timer keeps the object awake). When an object wakes, the plugin reloads each world from its
row and gives the surviving connections their seats back without `onJoin`. The clock restarts from the saved
tick, so a ticking world loses what happened since its last save, and everyone gets one fresh frame. A connection with nothing saved to go back to gets `closed` with `lost`.
`ctx.id.name` is set on a wake caused by a WebSocket message, so the host does not need to store the name.

## With plugin-auth

The plugin works with any `identify`. With plugin-auth the principal is the user id, so a seat follows the account
across reloads and tabs. A common `authorize` admits only signed-in users and hands the game their name:

```ts
const authKit = auth({ contract, collections, defaultRoles: ['user'] })
const mp = multiplayer({
  world: arena,
  onlyWorld: name,
  authorize: async ({ joiner }) => {
    if (!joiner.userId) return false
    const user = await authKit.users.get(joiner.userId)
    return user && !user.deletedAt ? { profile: { name: user.displayName } } : false
  },
})
createSuperLineServer(contract, {
  ...base,
  collections,
  authenticate: authKit.authenticate,
  identify: authKit.identify,
  plugins: [authKit.plugin, mp.plugin],
})
```

Put `authContract()` beside the game's fragment in `defineContract({ plugins })`. A plugin-auth sign-in or
sign-out replaces the super-line client, so build a new `multiplayerClient` on each new client. Leave the world
before signing out if the character should disappear at once instead of after the grace. If plugin-auth runs
inside each world's Durable Object, accounts belong to that world.

## Limits and what is not in this version

- Every player gets the same frames at the send rate, whole or patched. There are no private per-player views.
  Whole frames suit tens of players, not hundreds; patch frames help when most of the state stands still.
- A saved row whose state no longer fits the schema is not migrated: it fails joins with `STATE_INVALID`.
- A world lives on one node. In a Node cluster, every player of a world must reach the same process.
- Commands are not exactly-once across a reconnect: one sent while disconnected fails.
- One row per world, capped by the backend, with no splitting.
- No physics engine (collision is the game's code), and no matchmaking, lockstep, spectators or lag compensation.
- TypeScript client only. There is no written wire protocol yet.
- The client imports no rendering engine: the game decides what an entity is and how to blend one.

See [`examples/game-arena`](../../examples/game-arena): a PlayCanvas arena on Cloudflare with plugin-auth.

## Third-party code

The client's clock, prediction and interpolation, and the patch format with the diff that produces it, are ported
from [Tickflare](https://github.com/Giamme/tickflare) (MIT). The files and the license are listed in [`THIRD_PARTY_NOTICES.md`](./THIRD_PARTY_NOTICES.md).
