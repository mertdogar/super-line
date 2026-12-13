# Run a game world — `@super-line/plugin-multiplayer`

`@super-line/plugin-multiplayer` runs real-time game worlds on the super-line server. A **world** is one
JSON state that only your game's functions change: when a player joins or leaves, when a player sends a
command, and on every tick of a fixed clock. The server runs those functions, sends the state to every
seated player at a fixed rate (the whole state, or only what changed), and saves the world as a row. Each client predicts its own player
and draws everyone else a moment in the past, so movement looks smooth on an ordinary network.

Reach for it when a game needs one authoritative state that many players change at once: an arena, a
board game, a shared canvas with a clock. The server owns the state, so a modified client can only send
commands that pass your schema and your `onCommand`. For data without a clock or a shared state, keep
using requests, events, topics and [collections](/collections/).

```bash
pnpm add @super-line/plugin-multiplayer
```

It is a paired plugin with three entry points: `.` (`defineWorld`, `reject` and the contract fragment),
`/server`, and `/client`. There is no React half; call the vanilla client from components.

New to it? The [Build a multiplayer game](/tutorials/build-a-multiplayer-game) tutorial walks through a
whole game, and [Server-ticked worlds](/concepts/server-ticked-worlds) explains the model.

## Define the game

`defineWorld` declares a game as a plain object: schemas, rates, and functions over the state. The same
module is imported by the server and the browser, because the client runs your `onCommand` and `onTick`
to predict its own moves.

```ts [world.ts]
import * as z from 'zod'
import { defineWorld } from '@super-line/plugin-multiplayer'

const player = z.object({ name: z.string(), x: z.number(), y: z.number(), ix: z.number(), iy: z.number() })

export const arena = defineWorld({
  state: z.object({ players: z.record(z.string(), player) }),
  command: z.object({ x: z.number().min(-1).max(1), y: z.number().min(-1).max(1) }),
  profile: z.object({ name: z.string().max(64) }),
  tickRate: 30,
  sendRate: 10,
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

  entity: (s, id): { x: number; y: number } | undefined => {
    const p = s.players[id]
    return p && { x: p.x, y: p.y }
  },
  lerp: (a, b, t) => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t }),
})
```

Schemas are any [Standard Schema](https://standardschema.dev) with a synchronous validator; zod is used
here. An asynchronous validator fails at runtime.

| Field | Required | Meaning |
| --- | --- | --- |
| `state` | yes | Schema of the world's state. It types the state everywhere, and a saved row is checked against it when it loads. |
| `command` | yes | Schema of one command a player sends. The server validates every command against it before `onCommand` runs. |
| `message` | no | Schema of the side messages `send` and `broadcast` deliver. Without it, the game sends none. |
| `profile` | no | Schema of the per-seat data `authorize` returns, such as a display name. It reaches your functions as `ctx.profile`. |
| `tickRate` | no | Ticks per second, greater than 0 and at most 60. Leave it out for a world that only reacts to commands. |
| `sendRate` | no | State frames per second, at most `tickRate`. Default `min(10, tickRate)`. |
| `maxPlayers` | yes | Seats in one world. A positive number. |
| `initialState()` | yes | The state of a new world. Must return plain JSON. |
| `onJoin(state, ctx)` | no | A player took a new seat. |
| `onLeave(state, ctx)` | no | A player left, or its seat's grace period ran out. |
| `onCommand(state, command, ctx)` | yes | A player's command. Runs on the server, and on that player's client to predict. |
| `onTick(state, ctx)` | no | One tick of the clock. Runs on the server, and on the client to predict. |
| `fast(command)` | no | Whether a command may travel on the [fast path](/how-to/multiplayer-fast-path), when both halves have one. Default: no command is fast. |
| `predict(state, ctx)` | no | Used on the client instead of `onTick` when the tick does work the client can't repeat. |
| `entity(state, id)` | no | What to draw for an id: a player or another entity such as a ball. |
| `lerp(from, to, alpha)` | no | How to blend two entities. With `entity`, it drives `world.at(id)`. |

`defineWorld` throws a `TypeError` for a `maxPlayers` that isn't positive, a `tickRate` outside
`(0, 60]`, a `sendRate` that isn't positive or is above `tickRate`, and an `initialState()` that isn't
plain JSON (a `Date`, a `Map`, a class instance, `NaN`).

### The functions

Functions change the state **in place** and return nothing. Every function receives one context:

| Field | Meaning |
| --- | --- |
| `tick` | The world's current tick. |
| `now` | `Date.now()` when the function runs. |
| `players` | Every seated player id, including seats held for a dropped player. |
| `predicting` | `true` when the client runs the function to predict. |
| `send(player, message)` | Send a `message` to one player. |
| `broadcast(message)` | Send a `message` to every player in the world. |
| `player`, `profile` | `onJoin`, `onLeave` and `onCommand` only: who it is, and the profile `authorize` gave it. |
| `dt` | `onTick` and `predict` only: always `1 / tickRate` seconds. |

- A throw in `onTick` is logged and the loop goes on.
- Messages go out after the function returns. A rejected command's messages are dropped.
- **Keep `onCommand` and `onTick` free of anything only the server knows.** While predicting,
  `ctx.players` holds only your own seat, `ctx.profile` is `undefined`, and `send` and `broadcast` do
  nothing. A throw while predicting is ignored. If the tick needs data the client doesn't have, give the
  client a simpler `predict`.
- A player id is the seat's principal (see [Seats](#seats)), and it is a key in the state, so every
  player sees every other player's id. Entity ids share that space: name a non-player entity something
  no principal can be, such as `'ball'` next to UUIDs.

### A world with no clock

Leave `tickRate` out and the world only reacts. There is no timer: after every applied command, join,
leave and drop, the server sends one frame to everyone and, for commands, saves the world. `send`
dispatches at once instead of once per tick, and the client sends no clock requests.

```ts [board.ts]
import * as z from 'zod'
import { defineWorld, reject } from '@super-line/plugin-multiplayer'

export const board = defineWorld({
  state: z.object({ cells: z.array(z.string().nullable()), turn: z.string().nullable(), order: z.array(z.string()) }),
  command: z.object({ cell: z.number().int().min(0).max(8) }),
  maxPlayers: 2,

  initialState: () => ({ cells: Array(9).fill(null), turn: null, order: [] }),
  onJoin(s, { player }) {
    s.order.push(player)
    s.turn ??= player
  },
  onLeave(s, { player }) {
    s.order = s.order.filter((p) => p !== player)
    if (s.turn === player) s.turn = s.order[0] ?? null
  },
  onCommand(s, { cell }, { player }) {
    if (s.turn !== player) reject('NOT_YOUR_TURN', 'Wait for the other player')
    if (s.cells[cell] !== null) reject('TAKEN')
    s.cells[cell] = player
    s.turn = s.order.find((p) => p !== player) ?? player
  },
})
```

A world with no clock can hibernate on Cloudflare between commands; see
[Multiplayer on Cloudflare](/how-to/multiplayer-on-cloudflare).

## Wire it in

### 1 · Contract

`multiplayerContract(world)` builds the contract fragment for one game. Put it in
`defineContract({ plugins })`. It adds the plugin's requests (`mpJoin`, `mpLeave`, `mpCommand`,
`mpClock`, and `mpFast`, which sets up the fast path) and events (`mp.state`, `mp.message`, `mp.seat`, `mp.closed`) to the `shared` surface of
every role, and declares the server-only collection `mpWorlds`, where worlds are saved.

```ts [contract.ts]
import { defineContract } from '@super-line/core'
import { multiplayerContract } from '@super-line/plugin-multiplayer'
import { arena } from './world.js'

export const arenaContract = multiplayerContract(arena)
export const contract = defineContract({ roles: { user: {} }, plugins: [arenaContract] })
```

Keep `arenaContract`: the client half reads the game from it.

### 2 · Server

`multiplayer(options)` from `@super-line/plugin-multiplayer/server` returns `{ plugin, worlds }`. Mount
`plugin` on the server. The server needs a `collections` backend, because every world is saved as a row;
without one, it throws at startup.

```ts [server.ts]
import { createServer } from 'node:http'
import { createSuperLineServer } from '@super-line/server'
import { webSocketServerTransport } from '@super-line/transport-websocket'
import { memoryCollections } from '@super-line/collections-memory'
import { multiplayer } from '@super-line/plugin-multiplayer/server'
import { contract } from './contract.js'
import { arena } from './world.js'

const mp = multiplayer({
  world: arena,
  onlyWorld: null,
  authorize: ({ player }) => ({ profile: { name: player.slice(0, 8) } }),
})

const server = createServer()
createSuperLineServer(contract, {
  transports: [webSocketServerTransport({ server })],
  collections: memoryCollections(),
  authenticate: () => ({ role: 'user', ctx: {} }),
  plugins: [mp.plugin],
})
server.listen(8080)
```

| Option | Default | Meaning |
| --- | --- | --- |
| `world` | required | The game from `defineWorld`. The same object you passed to `multiplayerContract`. |
| `onlyWorld` | required | `string \| null`. A string is the one world id this server hosts; `null` hosts any id. See [One world per server](#one-world-per-server-onlyworld). |
| `authorize(args)` | required | Who may take a new seat. See [Authorize seats](#authorize-seats). |
| `seatGraceMs` | `30000` | How long a dropped player's seat is held for a reconnect. `0` leaves at once. |
| `saveEveryMs` | `5000` | How often a ticking world saves its row, in milliseconds. |
| `stats` | `false` | Measure each world's ticks, frames and saves. See [Measure and tune](/how-to/multiplayer-measure-and-tune). |
| `frames` | `'whole'` | `'whole'` sends the whole state in every frame. `'patch'` sends only what changed since the previous frame. See [Patch frames](#patch-frames). |
| `initialState(world)` | none | Builds the state of a new world from outside the game, for example from a database. Used instead of `defineWorld`'s `initialState()`. See [Seed a new world](#seed-a-new-world). |
| `fastPath` | none | A second, lossy route to each seat for frames and fast commands. Ticking worlds only; not in a Durable Object. See [Send frames over a lossy fast path](/how-to/multiplayer-fast-path). |
| `fastPathFallbackMs` | `1000` | How long a seat on the fast path may go without acknowledging a newer frame over it before its frames go back to its connection. |

One kit serves one game: mount one `multiplayer(...)` plugin per server.

### 3 · Client

`multiplayerClient(client, fragment, options?)` from `@super-line/plugin-multiplayer/client` wraps one
connected `SuperLineClient`. Pass the same fragment you put in the contract.

```ts [main.ts]
import { createSuperLineClient } from '@super-line/client'
import { webSocketClientTransport } from '@super-line/transport-websocket'
import { multiplayerClient } from '@super-line/plugin-multiplayer/client'
import { arenaContract, contract } from './contract.js'

const client = createSuperLineClient(contract, {
  transport: webSocketClientTransport({ url: 'wss://game.example.com/ws' }),
  role: 'user',
})

const mp = multiplayerClient(client, arenaContract)
const world = await mp.join('lobby')
```

`mp.join(id)` takes a seat and resolves with a world handle. Joining a world you already hold returns the
same handle. `mp.close()` closes every handle with `disconnected` and detaches from the client; it
doesn't close the super-line client, and it doesn't leave the worlds: each seat stays held by this
connection until the connection drops (then the grace period runs) or another connection takes it. After `close()`, `join` rejects with `DISCONNECTED`.

| Option | Default | Meaning |
| --- | --- | --- |
| `clockEveryMs` | `5000` | How often a handle in a ticking world asks the server for a clock reading. The readings keep `serverTick()` accurate; on Cloudflare each one is also a message that keeps the world's object awake. Set `1000` to refresh `world.stats().server` about once a second. |
| `fastPath` | none | The client half of a fast-path provider. Used in a ticking world when the server has one too. See [Send frames over a lossy fast path](/how-to/multiplayer-fast-path). |

## Authorize seats

`authorize` runs when a connection asks for a seat it doesn't already hold. It is deny by default: a
`false` result, or no hook at all, rejects the join with `FORBIDDEN`, and a throw rejects it with the
thrown error when that is a `SuperLineError`, otherwise with `INTERNAL`. It may be async.

```ts
authorize: async ({ joiner, player, world, exists, ctx }) => {
  // joiner: the connection's ConnDescriptor (id, role, userId, ...)
  // player: the seat's id, the connection's principal
  // world:  the world id being joined
  // exists: whether that world has been created already
  // ctx:    the connection's authenticate ctx
  return { profile: { name: 'Ada' } }
}
```

- When the world has a `profile` schema, return `{ profile }`. The profile is validated against the
  schema; one that fails is logged and the join rejects with `INTERNAL`, because it is a bug in your
  server. Without a `profile` schema, return `true`.
- A full world (`maxPlayers` seats held, counting seats held for dropped players) rejects with
  `WORLD_FULL` before `authorize` runs.
- A player that already holds a seat, for example after a reconnect, gets it back without `authorize`
  and without `onJoin`.
- Use `exists` to decide who may create a world: return `false` when `!exists` to let players join only
  worlds that already exist, in memory or as a saved row.

### With plugin-auth

With [`@super-line/plugin-auth`](/how-to/plugin-auth), the principal is the user id, so a seat follows
the account across reloads and tabs. This `authorize` refuses guests and takes the player's name from
their user row. It is what the example app does.

```ts [contract.ts]
import { defineContract } from '@super-line/core'
import { authContract } from '@super-line/plugin-auth'
import { multiplayerContract } from '@super-line/plugin-multiplayer'
import { arena } from './world.js'

export const arenaContract = multiplayerContract(arena)
export const contract = defineContract({
  roles: { user: {} },
  plugins: [authContract(), arenaContract],
})
```

```ts [server.ts]
import { createServer } from 'node:http'
import { createSuperLineServer } from '@super-line/server'
import { webSocketServerTransport } from '@super-line/transport-websocket'
import { memoryCollections } from '@super-line/collections-memory'
import { auth } from '@super-line/plugin-auth/server'
import { multiplayer } from '@super-line/plugin-multiplayer/server'
import { contract } from './contract.js'
import { arena } from './world.js'

const collections = memoryCollections()
const authKit = auth({ contract, collections, defaultRoles: ['user'] })

const mp = multiplayer({
  world: arena,
  onlyWorld: null,
  authorize: async ({ joiner }) => {
    if (!joiner.userId) return false // a guest connection has no user
    const user = await authKit.users.get(joiner.userId)
    return user && !user.deletedAt ? { profile: { name: user.displayName } } : false
  },
})

const server = createServer()
createSuperLineServer(contract, {
  nodeKey: 'game-node-1', // plugin-auth requires a stable node key
  transports: [webSocketServerTransport({ server })],
  collections,
  authenticate: authKit.authenticate,
  identify: authKit.identify,
  plugins: [authKit.plugin, mp.plugin],
})
server.listen(8080)
```

On the client, build the multiplayer wrapper on the client plugin-auth hands you, and build a new one
whenever it changes. A sign-in or sign-out replaces the super-line client, and the wrapper doesn't
follow the replacement.

```ts [main.ts]
import { createSuperLineClient } from '@super-line/client'
import { webSocketClientTransport } from '@super-line/transport-websocket'
import { authClient } from '@super-line/plugin-auth/client'
import { multiplayerClient } from '@super-line/plugin-multiplayer/client'
import type { MultiplayerClient } from '@super-line/plugin-multiplayer/client'
import { arenaContract, contract } from './contract.js'
import type { arena } from './world.js'

const auth = authClient({
  authedRole: 'user',
  connect: ({ role, params }) =>
    createSuperLineClient(contract, {
      transport: webSocketClientTransport({ url: 'wss://game.example.com/ws' }),
      role: role as 'user',
      params,
    }),
})

let bound: unknown
let mp: MultiplayerClient<typeof arena> | undefined

async function bind() {
  if (auth.state.pending) return
  const client = auth.state.status === 'authed' ? auth.client : undefined
  if (client === bound) return
  bound = client
  mp?.close()
  mp = undefined
  if (!client) return
  mp = multiplayerClient(client, arenaContract)
  const world = await mp.join('lobby')
  // draw the world
}

auth.subscribe(() => void bind())
void auth.ready.then(bind)
```

To make the character disappear at once on sign-out, call `world.leave()` before `auth.signOut()`.
Otherwise it stays in the world until the seat's grace period runs out.

## Seats

A seat belongs to the connection's **principal**: the server's `identify(conn)` result, or the
connection id when there is no `identify`. The player id your functions see is that principal.

- **A drop holds the seat.** When a seated connection drops, the seat is held for `seatGraceMs`. The
  character stays in the world, the world keeps ticking, and other players get a `seat` event with
  `dropped`. The game hears `onLeave` only when the grace period runs out; with `seatGraceMs: 0` it
  hears it at once.
- **A reconnect within the grace resumes the seat** without `authorize` or `onJoin`, and players get
  `resumed`. The client wrapper re-joins every world it holds on its own after a reconnect. If that
  re-join fails, the handle closes with `disconnected`.
- **The newest connection wins.** When the same principal joins from a second connection, such as a
  second tab, the second connection takes the seat. The first receives `mp.closed` with reason
  `replaced`, its handle closes for good, and it gets no more frames. Its socket stays **open**: closing
  it would make that client reconnect and take the seat back. To play there again, build a new wrapper
  on that client and join.
- **Without `identify`**, every connection is its own principal, so a reconnect is a new player and the
  old seat runs out after the grace period.
- **The server can remove a seat.** `mp.worlds.removeSeat(id, player)` ends a seat at once, held or away.
  See [Remove a seat](#remove-a-seat).

## Send commands

`world.send(command)` sends one command, typed from the `command` schema. It resolves with the result of
your `onCommand`:

```ts
const result = await world.send({ x: 1, y: 0 })
if (!result.applied) console.warn(result.code, result.reason)
```

| Result | When |
| --- | --- |
| `{ applied: true, tick }` | `onCommand` returned. `tick` is the world's tick when it ran. |
| `{ applied: false, code, reason? }` | `onCommand` called `reject(code, reason?)`. |
| `{ applied: false, code: 'INTERNAL' }` | `onCommand` threw anything else. The error is logged on the server. |
| `{ applied: false, code: 'SUPERSEDED' }` | Ticking worlds only: a newer `send` replaced this one before it left. |
| `{ handled: true, tick }` | With a [fast path](/how-to/multiplayer-fast-path#handle-command-results) only: a fast command that a frame confirmed. Whether it was applied or rejected is not reported. |
| `{ applied: false, code: 'UNCONFIRMED' }` | With a fast path only: the client left the fast path before a frame confirmed the command. |

Each result leaves the other key `undefined`, so narrow with `if (result.handled)` or `if (result.applied)`.
Without a fast path, `handled` never appears.

`onCommand` runs on a copy of the state. When it calls `reject`, or throws, the state stays as it was
before the command, and the messages it queued are dropped. Import `reject` from
`@super-line/plugin-multiplayer`; it throws, so code after it doesn't run.

```ts
onCommand(s, cmd, { player }) {
  if (s.turn !== player) reject('NOT_YOUR_TURN', 'Wait for your turn')
  // only reached on your turn
}
```

`send` rejects, rather than resolving, when the command never reaches `onCommand`:

- `NOT_SEATED` on a closed handle, or when this connection no longer holds the seat.
- `DISCONNECTED` while the connection is down. A command is never queued across a reconnect.
- `VALIDATION` when the command fails the `command` schema on the server.

In a ticking world, at most one command goes out per tick. Call `send` as often as you like, for example
on every render frame with the current input; a newer call before the next tick resolves the waiting one
with `SUPERSEDED`. Send absolute input (a stick position), not deltas, so a superseded command loses
nothing. A rejected command also fires the handle's `rejected` event with `{ seq, code, reason? }`.

A command counts as confirmed when a state frame shows the server handled it, not when its response
arrives, because the two can arrive in either order. Until then, the client keeps re-applying it to its
prediction.

## Read the world on the client

```ts
function onRenderFrame(input: { x: number; y: number }) {
  void world.send(input)
  for (const id of Object.keys(world.state.players)) draw(id, world.at(id))
}
```

| Member | Meaning |
| --- | --- |
| `id`, `seat` | The world id, and your player id. |
| `tickRate`, `sendRate`, `maxPlayers` | The world's settings, from the server. `0` rates for a world with no clock. |
| `tick`, `state` | The tick and the state of the latest frame from the server. |
| `predicted` | The latest server state with your unconfirmed commands applied through `onCommand` and, in a ticking world, `predict ?? onTick` run forward to the tick a command sent now would first reach. It is remade only when a frame, a command or the tick changes it, so it is cheap to read every frame. |
| `at(id)` | The entity to draw for `id` now, through `entity` and `lerp`. Your own seat comes from `predicted`, blended over one tick so a correction bends instead of jumping. Every other id is drawn a little in the past, between the states of the ticks around it. `undefined` without `entity`, or when the state has no such entity. |
| `serverTick(now?)` | The estimated fractional tick the server is on now. `undefined` until a clock reading arrives. |
| `stats()` | Network and prediction numbers, cheap enough for every render frame. See [Measure and tune](/how-to/multiplayer-measure-and-tune). |
| `closed` | The reason the handle closed, or `undefined` while it is open. |
| `on(type, listener)` | Subscribe to an event. Returns a function that unsubscribes. |
| `leave()` | Give up the seat. |

At 30 ticks and 10 frames a second, other players are drawn about 133 ms plus the network delay behind
the server. That delay is what lets the client blend between two real states instead of guessing.

### Events

```ts
world.on('frame', (frame) => updateScoreboard(frame.state))
world.on('seat', ({ player, change }) => showSeat(player, change))
world.on('message', (message) => playSound(message))
world.on('rejected', ({ code, reason }) => toast(reason ?? code))
world.on('closed', ({ reason, detail }) => showNotice(detail ?? reason))
```

| Event | Payload | When |
| --- | --- | --- |
| `frame` | `{ world, tick, acks, state, ms?, epoch?, n? }` | A state frame arrived, or the handle re-joined after a reconnect. `state` is always the whole state, also when the server sends [patch frames](#patch-frames). `n` is the frame counter, present in patch mode or when the server has a fast path. `acks` holds every seat's highest handled command seq, or only this seat's own when the frame came over the [fast path](./multiplayer-fast-path.md). |
| `seat` | `{ player, change }` | A seat changed: `joined`, `left`, `dropped` or `resumed`. |
| `message` | the message | Your game called `send` to this player or `broadcast`. Typed from the `message` schema. |
| `rejected` | `{ seq, code, reason? }` | One of your commands was rejected. |
| `closed` | `{ reason, detail? }` | The handle closed. It stays closed. `detail` is the text the server passed to `removeSeat`. |

| Close reason | Meaning |
| --- | --- |
| `left` | You called `world.leave()`. |
| `replaced` | Another connection of the same principal took the seat. |
| `removed` | The server removed the seat with `worlds.removeSeat`. `detail` carries its reason, if it gave one. |
| `deleted` | The server deleted the world. |
| `lost` | The server restarted or woke up and had nothing saved for this seat. |
| `disconnected` | You called `mp.close()`, or re-joining after a reconnect failed. |

### Messages

`ctx.send(player, message)` and `ctx.broadcast(message)` deliver side messages that aren't part of the
state, such as a sound cue or a chat line. Declare the `message` schema in `defineWorld`. Messages go out
after the function returns, and `send` to a player whose seat is held for a drop delivers nothing.

```ts
onCommand(s, cmd, ctx) {
  if (hitsBall(s, ctx.player)) ctx.broadcast({ type: 'kick', by: ctx.player })
}
```

State is what a late joiner must see; a message is what only the players present at that moment need.

### Leave

`world.leave()` closes the handle with `left` and gives up the seat at once: the game hears `onLeave`,
other players get `seat` with `left`, and the world is saved. If the connection is down, the handle still
closes, and the server lets the seat run out after the grace period.

## Patch frames

By default every frame carries the whole state. That is simple and costs bytes in proportion to the
state's size, whether or not anything in it moved. A world that holds a large part that rarely changes,
such as a 50 KB map beside a few moving players, sends that map in every frame.

Turn on patch frames on the server. Here `office` is a world whose state is `{ layout, players }`: a large
`layout` that changes a few times a session, and `players` that move every tick.

```ts
const mp = multiplayer({ world: office, onlyWorld: null, authorize, frames: 'patch' })
```

With `frames: 'patch'`, a frame carries a **patch**: only what changed in the state since the previous
frame of that world. It is still encoded once and sent to every seated player. Nothing changes in the
game or on the client:

- A player who joins, re-joins after a reconnect, or falls behind gets the whole state first, and patches
  after that.
- The client applies each patch for you. `world.state`, `world.predicted`, `world.at(id)` and the `frame`
  event all see the whole state, as before. A 0.2.0 client understands both modes with no option. Only a
  raw `client.on('mp.state', ...)` listener sees the wire: it receives a `StateFrame` or a `PatchFrame`
  (`{ world, tick, acks, n, patch, ms?, epoch? }`).
- Parts of the state that a patch did not touch keep their object identity, so you can skip work by
  comparing references:

```ts
let layout: unknown
world.on('frame', ({ state }) => {
  if (state.layout !== layout) {
    layout = state.layout
    rebuildMap(state.layout) // only when something under `layout` changed
  }
})
```

Each patch frame carries a frame counter, `n`. The client handles it for you:

- A patch whose counter is at or below the latest one it holds is dropped. That happens when a join's
  response and room broadcasts arrive out of order, for example through a broker adapter such as Redis.
- A patch whose counter skips ahead means a frame was lost on the way, for example one dropped by
  `webSocketServerTransport({ backpressure: { onExceed: 'drop' } })`. The client drops it, asks the server
  once for the whole state by joining again on the same connection (which seats nobody again and runs no
  `onJoin`), and ignores patches until it arrives.
- Patches are ignored while a join or such a resync is in flight.

A new clock epoch, and a wake, send a whole frame to the room.

### What a patch looks like

A patch is plain JSON, typed as `StatePatch`. It mirrors the shape of the state it changes: it holds
only the keys that changed, and for each one of these forms:

| Form | Meaning |
| --- | --- |
| an object | A nested patch: go into that key and apply it there. |
| `[value]` | Set the key to `value`. |
| `[changes, length]` | The key holds an array. `length` is its new length: drop what is past it. `changes` holds, by index, what to do with each element that changed, in these same forms. |
| `0` | Delete the key. |

For example, this patch moves unit `u7`, removes unit `u3`, sets `phase`, and makes `path` three long
with `9` as its last element:

```json
{ "units": { "u7": { "x": [12.5] }, "u3": 0 }, "phase": ["over"], "path": [{ "2": [9] }, 3] }
```

An array is patched element by element while its elements keep their places. When an element is inserted
or removed before the end, every element after it shifts, and the array is sent whole as `[value]`. So a
list of things that come and go, such as players, is cheaper as a record keyed by id than as an array:
a player who leaves then costs one `0`, not the whole list. A state whose root is not a plain object is
always sent whole. A frame where nothing changed still goes out with an empty patch, because it also
carries the tick and the acks.

The format and the diff that produces it are ported from [Tickflare](https://github.com/Giamme/tickflare)
(MIT), the same project the client's clock, prediction and interpolation come from.

### When to turn it on

Turn patch frames on when most of the state does not change between frames. Watch `frameBytes` in
[Measure and tune](/how-to/multiplayer-measure-and-tune#patch-frames): if it is close to the state's
whole size even with patches, most of the state moves every frame, and whole frames are as small and cost
the server less.

## One world per server (`onlyWorld`)

`onlyWorld` is required, so each host chooses on purpose.

- **On Node**, pass `null`. One process hosts any number of worlds, each with its own clock, created on
  the first join of an id.
- **On Cloudflare**, run one Durable Object per world and pass the object's name (`ctx.id.name`). A join
  for any other id rejects with `WRONG_WORLD` before `authorize` runs, so a socket routed to one world's
  object can only ever reach that world. See [Multiplayer on Cloudflare](/how-to/multiplayer-on-cloudflare).

## Persistence

Each world is one row in the server-only collection `mpWorlds`: its state, its tick, and its seats with
their profiles. Clients get `FORBIDDEN` if they try to read it. Any collections backend works:
`memoryCollections()` keeps rows for the life of the process, and a durable backend such as SQLite, or
Durable Object SQLite on Cloudflare, keeps them across restarts.

The row is written:

- when a player takes a new seat, before the join resolves;
- when a player leaves or a seat's grace period runs out;
- every `saveEveryMs` while a ticking world runs;
- after every applied command in a world with no clock.

A crash or restart can lose up to one save interval of a ticking world. A save that fails, for example
because the row is over the backend's size limit (2 MB on Durable Object SQLite), is logged on every
attempt, and the world keeps running from memory.

After a restart, the first join of a world loads it from its row with every seat held as dropped, so
returning players resume their seats within the grace period and the others run out. A row whose state
no longer fits the `state` schema fails the join with `STATE_INVALID` until you fix or delete it.

A world doesn't end when its last player leaves: its state stays, and the next join continues from it.
Deleting is the only way a world ends.

### Seed a new world

A world is created on the first join of an id that has no saved row and isn't in memory. By default its
state is `defineWorld`'s `initialState()`, which knows nothing about the id. To build a new world from
data outside the game, such as a room's layout in a database, pass `initialState` to the kit. It receives
the world id and may be async:

```ts
import { SuperLineError } from '@super-line/core'

const mp = multiplayer({
  world: office,
  onlyWorld: null,
  authorize,
  initialState: async (world) => {
    const room = await db.rooms.find(world)
    if (!room) throw new SuperLineError('NOT_FOUND', `No room ${world}`) // reaches the joiner
    return { layout: room.layout, players: {} }
  },
})
```

- It runs only when a world is created. A world loaded from its row, or already in memory, doesn't call
  it. After `worlds.delete(id)`, the next join of that id creates the world again and calls it again.
- Several players joining a new world at the same moment share one call.
- The result must be plain JSON and pass the `state` schema. When it doesn't, or the hook throws, the join
  fails, no world and no row are created, and the next join tries again. A throw reaches the joiner
  unchanged: a `SuperLineError` keeps its code, anything else is `INTERNAL`. A result that isn't plain JSON
  or fails the schema is `STATE_INVALID`.
- `defineWorld`'s `initialState()` stays required. The client and `defineWorld`'s own JSON check use it,
  so keep it returning a valid empty state.

On Cloudflare the hook can read D1 or any other binding; see
[Seed a world from D1](/how-to/multiplayer-on-cloudflare#seed-a-world-from-d1).

### Manage worlds from the server

The kit's `worlds` object reads, changes and deletes worlds from trusted server code, such as an admin
request.

```ts
const info = await mp.worlds.get('lobby')
// { id, tick, state, seats: [{ player, profile }], live, updatedAt, stats? } | undefined

const all = await mp.worlds.list()
// the same without `state`, for every saved or live world

await mp.worlds.delete('lobby') // true if there was a world to delete
```

- `get(id)` returns the live in-memory world when it holds a seat on this node (`live: true`), else its
  saved row (`live: false`), else `undefined`. `stats` is present on a live world when the kit runs with
  `stats: true`.
- `list()` returns every saved world, with live ones taken from memory.
- `delete(id)` stops the world's clock, deletes its row, and sends every seated connection `mp.closed`
  with `deleted`. It doesn't call `onLeave`.

### Change a world from the server

The game's functions only run when a player does something or the clock ticks. To change a world from
outside, for example when an editor saves a new layout, use `worlds.run(id, fn)`:

```ts
const changed = await mp.worlds.run('lobby', (s, ctx) => {
  s.layout = newLayout
  ctx.broadcast({ type: 'layout-changed' })
})
// false: there is no world 'lobby'
```

`fn` receives the state and the same context as the game's functions, with no player as the sender. It
has the same guarantees as a command:

- It runs on a copy of the state. If it throws, including through `reject()`, the state stays as it was,
  its messages are dropped, and `run` rejects with the thrown error.
- After it returns, the change reaches players and the row the way a command's result does. In a world
  whose clock is running, the loop sends it in the next frame and saves it at the next `saveEveryMs`. In a
  world with no clock running (no `tickRate`, or a ticking world with no seats, loaded from its row), the
  frame goes out and the row is saved at once, and `run` resolves after that save.
- The messages it queued go out after the frame.
- A world that isn't in memory is loaded from its row first. `run` never creates a world: it resolves
  `false` when there is none, and `true` after `fn` ran.

### Remove a seat

`worlds.removeSeat(id, player, { reason })` ends a seat now, whether its player is connected or away:

```ts
await mp.worlds.removeSeat('lobby', playerId, { reason: 'Kicked by a moderator' })
```

- The game hears `onLeave`, the player leaves the state, and the other players get `seat` with `left`.
- The seat's connection, if it has one, gets `mp.closed` with reason `removed`, and the `reason` you passed
  arrives as `detail`. Its handle closes for good and doesn't re-join. Its socket stays **open**, as with
  `replaced`: closing it would make the client reconnect and join again.
- A world that isn't in memory is loaded from its row first, so you can remove an away seat after a
  restart.
- It resolves `false` when the world or the seat doesn't exist.

A removed player can join again later, through `authorize` like any new seat. To keep them out, refuse
them in `authorize`.

## Errors

| Code | Where | When |
| --- | --- | --- |
| `FORBIDDEN` | `join` | `authorize` returned `false`, or there is no `authorize`. Also any client access to `mpWorlds`. |
| `WORLD_FULL` | `join` | Every seat is held, counting seats held for dropped players. |
| `WRONG_WORLD` | `join` | The server's `onlyWorld` is a different id. |
| `STATE_INVALID` | `join` | The saved row's state no longer fits the `state` schema. |
| `STATE_INVALID` | `join` | The kit's `initialState` hook returned a state that isn't plain JSON or fails the `state` schema. No world is created. |
| the thrown code, or `INTERNAL` | `join` | The kit's `initialState` hook threw: a `SuperLineError` keeps its code, anything else is `INTERNAL`. No world is created. |
| `INTERNAL` | `join` | `authorize` returned a profile that fails the `profile` schema. |
| `DISCONNECTED` | `join`, `send` | The connection is down, closed during `authorize`, or `mp.close()` was called. |
| `NOT_SEATED` | `send`, `leave`, clock requests | The handle is closed, or this connection doesn't hold the seat. `leave()` ignores it. |
| `VALIDATION` | `send` | The command fails the `command` schema. |
| `SUPERSEDED` | `send` result | A newer `send` replaced the command before it left. |
| `INTERNAL` | `send` result | `onCommand` threw something other than `reject`. |
| your code | `send` result | `onCommand` called `reject(code, reason?)`. |

`send` results are values (`{ applied: false, code }`), not rejections; the other codes reject the
promise with a `SuperLineError`.

## Limits

Know these before you design around the plugin.

- **One node owns a world.** There is no routing between nodes. In a Node cluster, every player of a
  world must reach the same process; on Cloudflare, the world's Durable Object is that node.
- **One game per server.** A kit takes one world definition, and a server mounts one kit. Different
  games need different servers, or different Durable Object classes.
- **One view for everyone.** Every frame, whole or a [patch](#patch-frames), carries the same state for
  every player. There are no per-player views, so don't put anything in the state that a player must not see.
  In the example arena, each player adds roughly 190 bytes to every whole frame. That suits tens of
  players per world, not hundreds.
- **Commands aren't carried across a reconnect.** A command sent while disconnected fails with
  `DISCONNECTED`; send it again after the reconnect if it still matters.
- **One row per world**, capped by the backend, with no splitting.
- **No engine.** No physics (collision is your code), matchmaking, lockstep, spectators or lag
  compensation. The client imports no renderer: your `entity` and `lerp` decide what an entity is and
  how to blend one.
- **TypeScript and Unity clients only.** The [Unity package](/how-to/unity-client#join-a-world) speaks the same wire; there is no written wire protocol for other languages yet.

## Next steps

- Follow the [Build a multiplayer game](/tutorials/build-a-multiplayer-game) tutorial.
- Read [Server-ticked worlds](/concepts/server-ticked-worlds) for why the server ticks, how prediction
  and the render delay work, and what the model gives up.
- Deploy one Durable Object per world with [Multiplayer on Cloudflare](/how-to/multiplayer-on-cloudflare).
- Send frames and movement over a lossy WebRTC route for fast games with
  [Send frames over a lossy fast path](/how-to/multiplayer-fast-path).
- Read the client and server numbers, simulate delay and run bots with
  [Measure and tune](/how-to/multiplayer-measure-and-tune).
- Run the [`game-arena`](https://github.com/mertdogar/super-line/tree/main/examples/game-arena) example:
  a PlayCanvas arena with a ball, plugin-auth sign-in, and one Durable Object per world.
