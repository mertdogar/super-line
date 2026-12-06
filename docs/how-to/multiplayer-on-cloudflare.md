# Run game worlds on Cloudflare Durable Objects

This page covers worlds that run **inside a Durable Object**, one object per world, with every player on a WebSocket. Such a world can't use the [fast path](/how-to/multiplayer-fast-path): only a WebRTC peer can publish or subscribe a Realtime SFU data channel, and a Durable Object can't be one. To run a world with the fast path on Cloudflare, run the Node world server in a Cloudflare Container instead; see [Run it in a Cloudflare Container](/how-to/multiplayer-fast-path#run-it-in-a-cloudflare-container).

Host each [`@super-line/plugin-multiplayer`](/how-to/plugin-multiplayer) world in its own Cloudflare Durable Object. The object is the node: it holds the sockets of everyone in that world, runs the tick, and saves the world as a row in its own SQLite. Clients connect with the ordinary WebSocket client, so nothing on the client side is specific to Cloudflare.

This page assumes you have a working game (`defineWorld`, `multiplayerContract`, `multiplayerClient`) and know how [a super-line node runs in a Durable Object](/how-to/cloudflare-durable-objects). It covers what changes when the node is a world.

```bash
pnpm add @super-line/plugin-multiplayer @super-line/server @super-line/transport-cloudflare @super-line/collections-cloudflare
pnpm add -D wrangler @cloudflare/workers-types
```

::: tip A complete example
[`examples/game-arena`](https://github.com/mertdogar/super-line/tree/main/examples/game-arena) is a PlayCanvas arena for signed-in players with one Durable Object per world, run under `wrangler dev`. Every snippet below comes from it or from the plugin's own source.
:::

## One object per world

A world is owned by exactly one node: the plugin does no cluster routing, and Durable Objects never talk to each other. So give every world its own object, and use the world id as the object's name. Two players who name the same world reach the same object; a different name is a different object with separate state.

### Configure wrangler

The object must be **SQLite-backed**, because the transport keeps its connection snapshots there and the world's row lives there too:

```jsonc
// wrangler.jsonc
{
  "name": "my-game",
  "main": "./src/worker.ts",
  "compatibility_date": "2026-10-01",
  // plugin-auth uses node:crypto; drop this if you don't run it
  "compatibility_flags": ["nodejs_compat"],
  "assets": { "directory": "./dist" },
  "durable_objects": {
    "bindings": [{ "name": "WORLDS", "class_name": "WorldNode" }]
  },
  "migrations": [{ "tag": "v1", "new_sqlite_classes": ["WorldNode"] }]
}
```

### Define the world's node

`createDurableNode` turns your server factory into the object's class. Inside it, the object's name is the world id, and you pass it to the kit as `onlyWorld`:

```ts
// src/worker.ts
import { cloudflareCollections } from '@super-line/collections-cloudflare'
import { multiplayer } from '@super-line/plugin-multiplayer/server'
import { createSuperLineServer } from '@super-line/server'
import { createDurableNode, routeToNode } from '@super-line/transport-cloudflare'
import { contract } from './contract.js'
import { arena } from './world.js'

interface Env {
  WORLDS: DurableObjectNamespace
}

export class WorldNode extends createDurableNode((ctx, _env: Env, base) => {
  const name = ctx.id.name
  if (name === undefined) throw new Error('WorldNode must be reached by name')
  const collections = cloudflareCollections(ctx.storage, contract.collections)
  const mp = multiplayer({
    world: arena,
    onlyWorld: name,
    authorize: () => ({ profile: { name: 'guest' } }),
  })
  return createSuperLineServer(contract, {
    ...base,
    collections,
    authenticate: () => ({ role: 'user', ctx: {} }),
    plugins: [mp.plugin],
  })
}) {}
```

- **`onlyWorld: ctx.id.name`** makes the object refuse any other world id. A client that joins a different world over this socket gets `WRONG_WORLD` before `authorize` runs, so one socket can only ever reach its own world. On Node you pass `null` instead, and one process hosts any number of worlds.
- **`ctx.id.name` is set on a wake too.** A wake caused by a WebSocket message carries the name, so you don't need to store it yourself.
- **A backend is required.** The plugin saves each world as a row in the server-only `mpWorlds` collection, and a server with no `collections` refuses to start. Use `cloudflareCollections`: a memory backend starts empty on every wake.
- **One kit per server.** The kit keeps its worlds in a map of its own, so build it once inside the factory.

Since any name a client sends creates an object, decide who may start a world. `authorize` receives `exists`, which is `false` for a world that has not been created yet; return `false` there to admit players only into worlds that already exist:

```ts
authorize: ({ exists, joiner }) => (exists || joiner.role === 'host') && { profile: { name: 'guest' } },
```

Here only a connection with a `host` role can start a world; everyone else can join one that exists.

## Seed a world from D1

A new world's object starts with an empty SQLite, so its state comes from `defineWorld`'s `initialState()`, which knows nothing about the world. When a world's starting state lives elsewhere, such as a room's layout in a [D1](https://developers.cloudflare.com/d1/) database, pass the kit an `initialState` hook. It receives the world id and may be async. Bind the database in `wrangler.jsonc`:

```jsonc
"d1_databases": [{ "binding": "DB", "database_name": "my-game", "database_id": "<id>" }]
```

and read it in the hook:

```ts
import { SuperLineError } from '@super-line/core'

interface Env {
  WORLDS: DurableObjectNamespace
  DB: D1Database
}

export class WorldNode extends createDurableNode((ctx, env: Env, base) => {
  const name = ctx.id.name
  if (name === undefined) throw new Error('WorldNode must be reached by name')
  const collections = cloudflareCollections(ctx.storage, contract.collections)
  const mp = multiplayer({
    world: office,
    onlyWorld: name,
    authorize: () => ({ profile: { name: 'guest' } }),
    initialState: async (world) => {
      const room = await env.DB.prepare('SELECT layout FROM rooms WHERE id = ?').bind(world).first<{ layout: string }>()
      if (!room) throw new SuperLineError('NOT_FOUND', `No room ${world}`) // reaches the joiner
      return { layout: JSON.parse(room.layout), players: {} }
    },
  })
  return createSuperLineServer(contract, {
    ...base,
    collections,
    authenticate: () => ({ role: 'user', ctx: {} }),
    plugins: [mp.plugin],
  })
}) {}
```

- **It runs once per world.** Only when the world is created: the object has no saved row and no world in memory. A wake loads the row and doesn't call it. After `worlds.delete(id)`, the next join seeds again.
- **A failed seed creates nothing.** If the hook throws, the joiner gets that error (a `SuperLineError` keeps its code, anything else is `INTERNAL`); if it returns a state that fails the `state` schema, the join fails with `STATE_INVALID`. Either way no row is written, and the next join tries again. Players who join at the same moment share one call.
- **Change the world later with `worlds.run`.** When the layout in D1 changes while the world is live, apply it from server code with [`mp.worlds.run(id, fn)`](/how-to/plugin-multiplayer#change-a-world-from-the-server). The kit lives in the world's own object, so call it from code that runs there, such as an RPC method you add to the class (see [Write the Durable Object class yourself](/how-to/cloudflare-durable-objects#write-the-durable-object-class-yourself)) or one of your game's own request handlers.

A large layout that rarely changes is also the case for [patch frames](/how-to/plugin-multiplayer#patch-frames): pass `frames: 'patch'` and each frame carries only what moved.

## Route only the socket path

The Worker in front of the objects reads the world name from the request and forwards only the WebSocket path. Everything else is answered by the Worker or by static assets:

```ts
export default {
  fetch: (request, env) => {
    const url = new URL(request.url)
    if (url.pathname !== '/ws') return new Response('Not found', { status: 404 })
    const world = url.searchParams.get('world')
    if (!world) return new Response('Missing ?world=', { status: 400 })
    return routeToNode(request, env.WORLDS, { name: () => world })
  },
} satisfies ExportedHandler<Env>
```

Every request a Durable Object receives wakes it. A stray `/favicon.ico` or a crawler that reached the object would construct the whole world for nothing, so keep the object behind the socket path alone. Files under `assets.directory` are served before the Worker's `fetch` runs and never reach an object.

The client dials that path with the world in the query, and joins the same world by id:

```ts
const client = createSuperLineClient(contract, {
  transport: webSocketClientTransport({ url: `wss://my-game.example.workers.dev/ws?world=${encodeURIComponent(id)}` }),
  role: 'user',
  keepalive: 30_000,
})
const world = await multiplayerClient(client, arenaContract).join(id)
```

Turn on `keepalive` as on any [Cloudflare node](/how-to/cloudflare-durable-objects#connect-a-client): the server runs no heartbeat here. Cloudflare answers those pings without waking the object.

## What is saved, and how often

Each world is one row: its state, its tick, and its seats with their profiles. The row is written:

| When | |
| --- | --- |
| A player joins | before the join returns |
| A player leaves, or a dropped player's seat expires | including when the last seat empties |
| Every `saveEveryMs` while the world ticks | default 5 000 ms |
| After every applied command | only in a world with no `tickRate` |

A seat that drops is **not** a save: the row keeps the seat as it was at the last write. A row is capped at 2 MB on Durable Object SQLite. A save that fails is logged and the world keeps running from memory, so a state that outgrows the cap keeps playing until the object leaves memory, then comes back from the last row that fit.

## What a wake does

When an object that left memory receives the next message, Cloudflare constructs a fresh instance and super-line resumes every surviving socket before it handles anything ([Hibernation & resumption](/concepts/hibernation) explains how). Then the plugin rebuilds each world those sockets were in:

1. **The world's row is loaded.** State and tick come from the last save. In a ticking world that can be up to `saveEveryMs` behind what players last saw: the ticks after the last save are lost and replayed from the saved state.
2. **Surviving connections keep their seats.** Each socket still in the world is seated again under its principal. `authorize` and `onJoin` do not run; the profile comes from the row.
3. **Seats with no surviving connection are held away.** They wait `seatGraceMs` for a reconnect, as after any drop, and the game hears `onLeave` when the grace runs out.
4. **The clock restarts with a new epoch.** A ticking world starts its loop again from the saved tick. The epoch is random, so clients can tell the clock restarted and re-sync their estimate.
5. **Everyone gets one whole frame.** It carries the rebuilt state, so every client draws from the save point. With [patch frames](/how-to/plugin-multiplayer#patch-frames) on, patches continue from it.

A socket that was in a world with no row to go back to, for example one deleted while the object slept, gets `closed` with reason `lost` and leaves the world. The socket itself stays open.

In a ticking world, players see a wake as a world that jumps back to the last save. A world with no tick saves after every command, so it comes back where it was. No socket drops; each player who stayed connected is announced with a `seat` event whose change is `resumed`.

### Deploys

A deploy restarts the code of every object. Cloudflare's [code update strategy](https://developers.cloudflare.com/durable-objects/deployments/durable-objects-code-updates/) lets an active object keep running old code for a while (300 seconds by default) while it waits to hibernate; an object still active when that delay ends resets and its sockets close. A ticking world with seats never hibernates, so expect the reset. Clients reconnect through their ordinary reconnect path, the wrapper re-joins on its own, and a player who comes back within `seatGraceMs` keeps their seat without `authorize` or `onJoin`.

## Ticking and hibernation

An object hibernates only when nothing is pending, and the plugin's own timers are pending work:

| World | What is pending | Can it hibernate? |
| --- | --- | --- |
| Ticks (`tickRate` set), any seat held | the tick timer, re-armed every tick; away seats count | No, by design: the server runs the loop |
| Ticks, no seats | nothing: the loop stops when the last seat empties | Yes |
| No `tickRate` | nothing between commands | Yes, between commands |
| Any world with a dropped player | that seat's grace timer | Not until the grace ends |

A client in a ticking world also sends a clock request every `clockEveryMs` (default 5 000 ms). It is a real message to the object, so it wakes an object that left memory. A world with no tick is never pinged, and the keepalive ping is answered by Cloudflare without reaching the object, so such a world sleeps between commands and the next command wakes it.

### Open question: does a ticking world stay in memory?

**This has not been verified on deployed Cloudflare.** Under local workerd (`wrangler dev` and the test suite) an object whose timer is re-armed every tick is never evicted: workerd refuses to evict it while the timer is pending. On Cloudflare itself the documentation does not settle it. The [Durable Object lifecycle](https://developers.cloudflare.com/durable-objects/concepts/durable-object-lifecycle/) page says an object that cannot hibernate is evicted after 70–140 seconds with no incoming request or event, and also that each pending `setTimeout` prevents eviction for up to 15 minutes from when it starts, with a later one extending the time in memory. How those combine for a timer re-armed every tick, with no incoming event between clock requests, is not stated, and other descriptions of the platform give only the 70–140 second figure.

So the plugin does not rely on staying awake. It tolerates eviction instead: the world is saved every `saveEveryMs`, seats survive in the row, and the next message (at the latest the next clock request) rebuilds the world as described above. What an eviction costs is the play since the last save. If that cost matters for your game, lower `saveEveryMs`; every save is a write to the object's SQLite.

A world that stays in memory is billed for its duration the whole time anyone holds a seat. Nothing on this page has been measured on deployed Cloudflare, including how often a ticking world is evicted, what it costs, and how many players one object can tick.

### Durations read 0 on deployed Workers

With [`stats: true`](/how-to/multiplayer-measure-and-tune#server-stats), the server measures tick and save durations with `performance.now()`. On deployed Workers, `performance.now()` and `Date.now()` [advance only after I/O](https://developers.cloudflare.com/workers/runtime-apis/performance/), so a tick that does no I/O measures `0`, and a save can too. `wrangler dev` advances the clock normally. For production tick cost, use Cloudflare's CPU profiling.

## Accounts with plugin-auth

[plugin-auth](/how-to/plugin-auth) runs inside the world's object like any other plugin, and its principal (the user id) is what owns a seat, so a seat follows an account across reloads and tabs:

```ts
export class WorldNode extends createDurableNode((ctx, _env: Env, base) => {
  const name = ctx.id.name
  if (name === undefined) throw new Error('WorldNode must be reached by name')
  const collections = cloudflareCollections(ctx.storage, contract.collections)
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
  return createSuperLineServer(contract, {
    ...base,
    collections,
    authenticate: authKit.authenticate,
    identify: authKit.identify,
    plugins: [authKit.plugin, mp.plugin],
  })
}) {}
```

Put `authContract()` beside the game's fragment in `defineContract({ plugins })`. `base` already carries the stable `nodeKey` plugin-auth requires.

::: warning Accounts belong to one world
plugin-auth stores users and sessions in the collections it is given, and here those live in the world's own SQLite. An account made in `lobby` does not exist in `cellar`, and signing up in a second world makes a second, unrelated account. super-line does not provide an identity store shared across worlds. If players need one account everywhere, keep identity outside the world objects and have each world verify it in `authenticate`, returning a stable user id from `identify` so seats still follow the account.
:::

A sign-in or sign-out replaces the super-line client, so build a new `multiplayerClient` on each new client. Leave the world before signing out if the character should disappear at once rather than after the grace.

## Develop locally

```bash
pnpm exec wrangler dev        # http://localhost:8787
```

Open the page in two tabs and join the same world; a second `?world=` name reaches a separate object. Under `wrangler dev` a ticking world is never evicted (see the open question above), so a local session does not show what a wake looks like. The plugin's wake path is covered by tests that evict the object explicitly; to watch one yourself, use a world with no `tickRate`, which hibernates between commands.

To simulate a slower network than localhost, see [Simulate delay and jitter](/how-to/multiplayer-measure-and-tune#simulate-delay-and-jitter). To debug a deployed world, `wrangler tail` streams the Worker's and the object's logs; the plugin logs under `['super-line', 'plugin-multiplayer']` through [LogTape](/how-to/debugging-with-logs).

## Next

- [Multiplayer game worlds](/how-to/plugin-multiplayer): the main guide to `defineWorld`, seats, commands and the client.
- [Measure and tune a game world](/how-to/multiplayer-measure-and-tune): stats, rates, and load runs with bots.
- [Send frames over a lossy fast path](/how-to/multiplayer-fast-path): WebRTC frames for fast games, in a Node server or a Container, not a Durable Object.
- [Server-ticked worlds](/concepts/server-ticked-worlds): why a world is owned by one node and how frames are sent.
- [Build a multiplayer game](/tutorials/build-a-multiplayer-game): the tutorial.
- [Host a node on Cloudflare Durable Objects](/how-to/cloudflare-durable-objects) and [Hibernation & resumption](/concepts/hibernation): the node underneath.
