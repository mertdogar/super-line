# PLAN: `@super-line/plugin-multiplayer` — server-run game worlds

Status: **locked 2026-11-29** (T04), **built 2026-11-29** (T05–T12, closed out in T13; private, uncommitted at
close-out). See "As built" at the end for where the build departs from this text. The eleven points the inputs left open were decided with
the user the same day; the options weighed are in `.scratch/multiplayer-plugin/assets/plan-open-points.md`.
Decision record: ADR-0031. Wayfinder map: `.scratch/multiplayer-plugin/MAP.md`.

Inputs: the map's "Decisions so far" (settled, not relitigated here), the approved API sketch
(`.scratch/multiplayer-plugin/assets/proto-api/`), and the two research files in the same `assets/` folder.
Where the sketch and the netcode research disagree on a field, the research wins, because it was written
against the netcode that consumes the field; each such change is called out.

## Goal

A game runs **on the server**, as a **world**: one authoritative JSON state, changed only by the game's own
functions (join, leave, command, tick), sent whole to every seated player at the send rate. Players hold
**seats** by identity. Clients predict their own player and interpolate everyone else. It runs in one Node
process (many worlds) and on Cloudflare (one Durable Object per world).

The acceptance test is `examples/game-arena`: about 10 signed-in players in a 2D PlayCanvas arena, ticking
30/s and sending 10/s, under `wrangler dev`.

## Constraints

- **No change to `@super-line/core`, `@super-line/server`, `@super-line/client` or any transport.** If a
  ticket finds one is required, it stops and reports. (The fallback for unreliable keep-awake, alarm support
  in the Cloudflare transport, is fog on the map, not part of this plan.)
- The package is **private and unpublished**. It still follows the repo's packaging rules (peer ranges,
  ESM, tsup), so graduation is a release and docs effort, not a rewrite.
- Durable data goes through a contract-declared collection only. A plugin has no raw storage handle.
- No wire-protocol change: commands are ordinary requests, frames are ordinary events.

## Facts this plan depends on (verified in the code)

| Fact | Where |
| --- | --- |
| A plugin's `onConnection` is synchronous; `onDisconnect` may be async. Both are multiplexed after the host's. | `packages/server/src/index.ts:332-334`, `:757-783` |
| `onConnection` runs inside accept, before the connection's descriptor and snapshot are built. | `packages/server/src/index.ts:1257` |
| `conn.principal = identify(conn) ?? conn.id`, set at accept, always defined. | `packages/server/src/index.ts:1206`, `packages/server/src/conn.ts:120-122` |
| A room joined from server code is part of the connection snapshot. On a wake the server re-adds every snapshot room **after** `onConnection` and before `ready` resolves. | `packages/server/src/index.ts:1053-1056` (room join → `snapshotChanged`), `:1326-1334` (`adoptConn`) |
| `PluginContext.ready` resolves once every surviving connection is adopted; `createDurableNode` holds events until then. | `packages/server/src/index.ts:466`, `packages/transport-cloudflare/src/node.ts:40`, `transport.ts:91-112` |
| `ctx.room(name)` gives `add` (may return a promise), `remove`, `broadcast`, `size`, `connections` (node-local). `broadcast` encodes once and fans out through the adapter. | `packages/server/src/index.ts:496-502`, `:1534-1554` |
| `ctx.local.rooms` lists rooms with a member on this node. | `packages/server/src/index.ts:482`, `:1103` |
| No outbound validation on events. Client inbound validation is off unless the client sets `validate: 'inbound'`. | `packages/client/src/index.ts:496` |
| Closing with a code: `conn.raw.close(code, reason)`. The client reconnects after any close **except 4401**. | `packages/core/src/transport.ts:23`, `packages/client/src/index.ts:704-735` |
| A wrapper can re-establish connection-scoped state with `client.onReconnect(cb)`. There is no post-hoc disconnect listener; in-flight requests reject with `DISCONNECTED`. | `packages/client/src/index.ts:133`, `:711-719` |
| Error codes are open strings; a thrown `SuperLineError` keeps its code on the wire, anything else becomes `INTERNAL`. | `packages/core/src/errors.ts:13`, `packages/server/src/index.ts:980` |
| A server with **no collections backend starts fine**; the first collection call throws `NOT_FOUND 'No collection backend configured'`. `ctx.collectionCoordination` is `undefined` exactly then (every backend and `composeCollections` sets it). | `packages/server/src/collections/rows.ts:283`, `:368`, `:418`; `collections-memory/src/index.ts:67`, `collections-cloudflare/src/index.ts:138`, `server/src/collections/compose.ts:92,102` |
| Server collection writes: `insert` (throws `CONFLICT` if present), `update` (throws `NOT_FOUND` if absent), `delete`, `read`. | `packages/server/src/collections/types.ts:130-138` |
| A fragment collection given an empty policy (`{}`) is server-only. | `packages/plugin-queue/src/index.ts:943-947`, `packages/server/src/index.ts:347-356` |
| A host Standard Schema can be embedded in a zod tree through a sync bridge (plugin-chat's `hostSchema`). | `packages/plugin-chat/src/index.ts:15-37` |
| Cloudflare: only the exact text `{"t":"ping"}` is answered by the platform; every other frame reaches the server. A pending timer blocks hibernation but not eviction after roughly 70–140 s without an incoming event. | `packages/transport-cloudflare/src/transport.ts:39`, `:128-129`; `docs/concepts/hibernation.md:41,70-79` |
| `routeToNode` reaches the object with `getByName`; `createDurableNode` passes `nodeKey: ctx.id.toString()`. | `packages/transport-cloudflare/src/node.ts:39`, `:67` |
| A fast-lane loopback whose sockets outlive the server instance exists for wake tests. | `packages/server/test/hibernating-loopback.ts` |

**A sharpening of a map fact.** The map says a resumed connection "arrives through `onConnection` again with
no way to tell a resume from a fresh connect". That is true *at `onConnection` time*. But the world room the
plugin added the seated connection to is in the connection snapshot and is re-added before `ready`
resolves, so **after `ctx.ready`, membership of the world room says which surviving connections were
seated**. Seats are rebuilt from that plus the saved row (§6). This is ADR-0027's rule that per-connection
plugin state must be frame-derived, applied: the plugin stores nothing per connection that the snapshot
does not already carry.

## Differs from the approved sketch

The T03 sketch (`.scratch/multiplayer-plugin/assets/proto-api/`) stays as approved; the plan supersedes it here:

- **Frame and ping fields follow the netcode research.** The frame carries `tick`, `ms`, `epoch`, `acks`,
  `state` instead of `serverTime`; `mpClock { world }` answers `{ tick, ms?, epoch? }` instead of
  `{ sentAt } → { sentAt, serverTime }` (the client times the round trip itself).
- **The clock is per world**: `world.serverTick()` replaces the wrapper's `mp.serverTime()`.
- **A replaced connection stays open**: it loses the seat and gets `mp.closed { reason: 'replaced' }`; its
  socket is not closed, and its wrapper does not re-join.
- `mp.closed` reasons are `deleted | replaced | lost` (`lost` for the wake case; no `kicked`, there is no kick in
  v1). The join response adds `maxPlayers`; `tickRate`/`sendRate` are `0` in a world with no tick.
- `defineWorld` gains an optional `predict` (defaults to `onTick`); the client option `clockEveryMs` defaults
  to 5 000.

## Package

`packages/plugin-multiplayer`, private:

| Subpath | Exports |
| --- | --- |
| `.` | `defineWorld`, `reject`, `CommandRejected`, `multiplayerContract`, types (`StateOf`, `CommandOf`, `StateFrame`, `CommandResult`, …) |
| `/server` | `multiplayer({ world, authorize, onlyWorld, seatGraceMs?, saveEveryMs? })` → `{ plugin, worlds }` |
| `/client` | `multiplayerClient(client, fragment, opts?)` |

Layout: `src/index.ts`, `src/schema.ts` (the envelope bridge), `src/server.ts`, `src/client.ts`,
`src/client/clock.ts`, `src/client/interpolate.ts`, `src/client/predict.ts`, `test/*.test.ts`,
`test/*.workers.test.ts`, `THIRD_PARTY_NOTICES.md`, `README.md`, `tsup.config.ts` (three entries, externals as
plugin-peer's).

`package.json`: `"private": true`, no `publishConfig`. Peers hand-written, never `workspace:^`, matching
plugin-peer's: `@super-line/core: ">=0.24.0 <1.0.0"`, `@super-line/server: ">=0.25.0 <1.0.0"`,
`@super-line/client: ">=0.18.2 <1.0.0"`, server and client marked optional in `peerDependenciesMeta`.
`devDependencies` mirror them with `workspace:^`, plus `@super-line/transport-loopback`,
`@super-line/collections-memory`, `@super-line/collections-sqlite`, `@super-line/collections-cloudflare`
(`workspace:*`). Regular dependencies: `zod ^4.2.0` (the plugin's own envelopes), `@logtape/logtape`
(logging under `['super-line', 'plugin-multiplayer', <subsystem>]`, ADR-0018). The root typecheck already
spans `packages/*/{src,test}`; nothing to add for the package. (`examples/game-arena` needs adding to the
root typecheck exclusions/own script per T01's note — T12.)

**Envelope schemas.** A host's state, command, message and profile schemas are Standard Schemas and cannot
be nested in `z.object` directly. `src/schema.ts` holds a local copy of plugin-chat's `hostSchema` bridge
(about 20 lines; a dependency on plugin-chat is not allowed, and moving it into core is a change to a
published package). Sync validators only, as in plugin-chat.

## The world definition (`defineWorld`)

As approved in the sketch (`proto-api/plugin.ts`): `state`, `command`, optional `message` and `profile`
schemas; `tickRate?`, `sendRate?` (default 10, never above `tickRate`), `maxPlayers`; `initialState()`,
`onJoin?`, `onLeave?`, `onCommand`, `onTick?`, `entity?`, `lerp?`, plus `predict?` (optional, defaults to
`onTick`; research §3). Every function receives the one context object (`tick`, `now`, `players`,
`predicting`, typed `send`/`broadcast`; `player` + `profile` on join/leave/command; `dt` on tick).

`defineWorld` checks at call time and throws a `TypeError`: positive finite `maxPlayers`; `tickRate` in
`(0, 60]` when set; `sendRate` positive and `<= tickRate` when ticking; `initialState()` survives a JSON
round trip unchanged (sketch, awkward point 5). `dt` is always `1 / tickRate` seconds.

**Player id = the seat's principal.** With plugin-auth that is the user id; without `identify` it is the
connection id (as plugin-peer, members see each other's ids). The id is a key in the game's state, so it is
visible to every player.

## Wire surface (contract fragment, `shared` block)

`multiplayerContract(world)` returns `defineContractPlugin('multiplayer', fragment)` with `.world` attached.
Requests camelCase `mp*`, events `mp.*`, as plugin-chat and plugin-peer. Every envelope is strict and
bounded: `world` is 1–128 characters; `seq` a positive safe integer; `sentAt` a finite number.

| Request | Input | Output |
| --- | --- | --- |
| `mpJoin` | `{ world }` | `{ seat, tickRate, sendRate, maxPlayers, frame }` (`tickRate`/`sendRate` are `0` in a world with no tick) |
| `mpLeave` | `{ world }` | `{}` |
| `mpCommand` | `{ world, seq, command }` | `{ applied: true, tick } \| { applied: false, code, reason? }` |
| `mpClock` | `{ world }` | `{ tick, ms?, epoch? }` |

| Event | Payload | Emitted |
| --- | --- | --- |
| `mp.state` | `StateFrame` (below) | `ctx.room('mp:' + world).broadcast` — one encoding for everyone |
| `mp.message` | `{ world, message }` | `toConn(seat's connection)` for `send`, the world room for `broadcast` |
| `mp.seat` | `{ world, player, change: 'joined' \| 'left' \| 'dropped' \| 'resumed' }` | the world room |
| `mp.closed` | `{ world, reason: 'deleted' \| 'replaced' \| 'lost' }` | `toConn(the connection losing its place)` |

Where this differs from the approved sketch, see "Differs from the approved sketch" below.

### The state frame

| Field | Type | Meaning |
| --- | --- | --- |
| `world` | string | which world |
| `tick` | int ≥ 0 | ticks run so far (0 forever in a world with no tick). The state is "as of the end of tick `tick`". |
| `ms` | int ≥ 0, optional | how long before this frame was sent tick `tick` fell due on the fixed clock, `round(now − dueAt(tick))`. Absent when the world is not ticking. |
| `epoch` | string, optional | which run of the clock. A fresh random id (16 bytes from `crypto.getRandomValues`, base64url) each time the loop starts and each time overdue ticks are dropped. **Never repeats, including across a wake** (Tickflare's in-memory counter can; research §1). Absent when not ticking. |
| `acks` | `Record<player, seq>` | per seat, the highest command `seq` the server has **handled** (applied or rejected). Only goes up. In memory only; lost on a wake. |
| `state` | the world's state | the whole state |

A frame is sent: at the send rate while ticking (§5); after every applied command, join, leave or seat
change in a world with no tick; once when the loop stops (the final state, without `ms`/`epoch`); once right
after a wake rebuild (§6). The joiner receives its first frame in the `mpJoin` response, not as an event.

### The ping

`mpClock` is the clock reading and the keep-awake message in one: it is a `req` frame, so on Cloudflare it
reaches the server and counts as an incoming event (only the exact `{"t":"ping"}` text is answered by the
platform, `transport-cloudflare/src/transport.ts:39`). The client sends it only **while seated in a ticking
world** (a world with no tick may hibernate freely: its state is in the row and its clock stands still), one
in flight at most, every **5 s** (charting said about 20 s; 5 s gives the clock its readings and a wide
margin under eviction). The interval is the client's `clockEveryMs` option. It answers `NOT_SEATED` from a connection with no seat in that world.

### Error codes

Thrown as `SuperLineError` (the request rejects):

| Code | When |
| --- | --- |
| `FORBIDDEN` | `authorize` returned `false`, or no `authorize` (types require it; a runtime absence also denies) |
| `WORLD_FULL` | seats held (seated + away) = `maxPlayers` and the joiner holds none |
| `WRONG_WORLD` | `onlyWorld` is a string and the request names another world |
| `NOT_SEATED` | `mpCommand` / `mpLeave` / `mpClock` from a connection that is not the current connection of a seat in that world (includes a replaced connection and an away seat) |
| `VALIDATION` | the envelope or the command fails its schema (the server's inbound validation) |
| `STATE_INVALID` | the saved row's state no longer parses under the world's state schema; the host deletes or migrates the world |
| `INTERNAL` | anything else (`authorize` threw, a save failed during join) |

Returned, not thrown (`mpCommand` resolves `{ applied: false, code, reason? }`):

- the game's `reject(code, message?)` → `code` and `reason` as given;
- `onCommand` threw anything else → `code: 'INTERNAL'`, no reason; the error is logged.

Client-only: `SUPERSEDED` — `world.send()` resolves `{ applied: false, code: 'SUPERSEDED' }` when a newer
`send` replaced it before it left the client (§8). `DISCONNECTED` is the client's own code for a request cut
off by a drop.

## Server half

### Worlds in memory

The kit keeps `Map<worldId, World>`; a `World` holds `state`, `tick`, `seats: Map<player, Seat>`, `acks`,
the clock (`clockAt`, `clockTick`, `epoch`, timer), `persisted` (whether the row exists), and a load promise.
A world is loaded **lazily and single-flight** on its first `mpJoin` (or `worlds.get`) on this node: read the
row; absent → the world does not exist yet (`exists: false` to `authorize`) and is created from
`initialState()` by the join that is authorized. Every world on Node lives in the same map, so one process
hosts many; nothing on Node is different from Cloudflare except `onlyWorld`.

**`onlyWorld`** (required, `string | null`): `null` accepts any world id. A string refuses every other id
with `WRONG_WORLD` before `authorize` runs. On Cloudflare the host passes `ctx.id.name` (sketch
`arena.worker.ts`), so one object hosts exactly one world and one socket reaches one world.

**No collections backend.** `setup` throws when `ctx.collectionCoordination === undefined`, naming the fix
("plugin-multiplayer saves each world as a row: pass `collections` to createSuperLineServer, e.g.
`memoryCollections()`"). The throw propagates out of `createSuperLineServer`, so the host learns at boot, not
at the first join. The cost of this check today is nothing: it reads one field.

### Join (`mpJoin`)

1. `WRONG_WORLD` check.
2. Load the world (single-flight).
3. If the principal already holds a seat: this is a **resume** or a **takeover** (§ seats) — no
   `authorize`, no `onJoin`; return the current frame.
4. `authorize({ joiner: ctx.describe(conn), player: principal, world, exists, ctx: conn.ctx })`; `false` →
   `FORBIDDEN`; `true` or `{ profile }` continues. (`profile` is validated against the world's profile
   schema; a host returning the wrong shape is an `INTERNAL` with a logged validation error.)
5. Re-check capacity after the await: `WORLD_FULL`.
6. Run `onJoin` on the state in place (a join cannot be rejected), add the seat, `acks[player] = 0`.
7. Save the row at once (insert when `!persisted`, else update) and await it. A failed save is logged; the
   join still succeeds (§6 covers the wake consequence).
8. `await ctx.room('mp:' + world).add(conn)`; emit `mp.seat joined` to the room; start the loop if this is
   the first seat of a ticking world.
9. Return `{ seat, tickRate, sendRate, maxPlayers, frame }`.

### Commands (`mpCommand`)

Applied **on arrival**, not queued to the next tick (as Tickflare). `NOT_SEATED` unless `conn` is the seat's
current connection. Then: `copy = structuredClone(state)`; run `onCommand(copy, command, ctx)`; on success
`state = copy`, flush the messages it queued, answer `{ applied: true, tick }`; on `CommandRejected` (or any
throw) discard the copy and its queued messages and answer `{ applied: false, … }`. Either way
`acks[player] = max(acks[player], seq)`. A world with no tick sends a frame after an applied command.
The server does not rate-limit commands in v1; the client coalesces, and a host that needs a limit adds
`use:` middleware.

### Messages

`send(to, msg)` / `broadcast(msg)` inside a game function queue into the call's buffer; the buffer is flushed
after the function returns successfully and dropped on rejection. `send` to a player whose seat is away is
dropped. While `predicting` (client) they are no-ops.

### Leave (`mpLeave`)

`NOT_SEATED` unless seated. Run `onLeave` in place, delete the seat and its ack, save at once, remove the
connection from the room, emit `mp.seat left`. The last seat leaving stops the loop (§5).

### Seats — the lifecycle

A seat is keyed by `conn.principal`. States: **seated** (has a live connection in the world room),
**away** (its connection is gone; grace timer running), **gone** (no seat; the game has heard `onLeave`).
The grace period is the kit's `seatGraceMs` (default 30 000; `0` = no grace). Per kit, i.e. per game, not
per world instance.

| From | Event | To | What happens |
| --- | --- | --- | --- |
| — | `mpJoin`, authorized, room for it | seated | `onJoin`, save, room add, `mp.seat joined` |
| — | `mpJoin`, full / denied / wrong world | — | `WORLD_FULL` / `FORBIDDEN` / `WRONG_WORLD` |
| seated | `mpLeave` | gone | `onLeave`, save, room remove, `mp.seat left` |
| seated | its connection closes (`onDisconnect`) | away | grace timer starts, `mp.seat dropped`; no `onLeave`; state untouched |
| seated | `mpJoin` from a **different** connection of the same principal | seated (new connection) | old connection: `mp.closed replaced` + removed from the room, its socket left **open** (no close code: the client reconnects after any close but 4401 and would re-take the seat); new connection added; `mp.seat resumed`; no `onJoin` |
| seated | `mpJoin` from the same connection | seated | idempotent: current frame returned |
| away | `mpJoin` from the same principal within grace | seated | timer cleared, room add, `mp.seat resumed`, current frame returned; no `onJoin` |
| away | grace expires | gone | `onLeave`, save, `mp.seat left` |
| any | `worlds.delete(id)` | gone | no `onLeave`; every seated connection gets `mp.closed deleted` and leaves the room; timers stop; row deleted |
| *(wake)* saved seat, its principal has a connection in the world room | — | seated | bound to that connection; no `onJoin` |
| *(wake)* saved seat, no connection in the room | — | away | grace starts at the wake |
| *(wake)* connection in the world room, no saved seat | — | — | removed from the room, `mp.closed lost` (only possible if the join's save failed) |

Away seats count toward `maxPlayers`. A world **ticks while it holds any seat**, seated or away: the glossary
says a world advances "while someone is seated", and a seat exists during its grace period (the away
player's character is still in the world, and the others are still playing). An away-only world therefore
ticks for at most the grace period, then empties and stops.

Without `identify`, the principal is the connection id, so a reconnect is a new principal: the old seat goes
away, expires after the grace period, and the reconnect is a fresh join. Documented; no resume.

### Wake (Cloudflare) — rebuilding from the row

On every wake the server factory and `setup` rerun and all in-memory state is gone. In `setup`, the plugin
waits for `ctx.ready`, then for each room in `ctx.local.rooms` with the `mp:` prefix: load that world's row
and rebuild the seats from it and the room's `connections`, as the last three table rows say. Two
connections in the room for one principal (cannot happen while takeover removes the old one, but a snapshot
is not a lock): the newest `connectedAt` is bound, the others get `mp.closed replaced`. Then, for a ticking
world, start the loop **from the saved tick with a fresh epoch**, and send one frame at once. The clients see
the tick go back by up to one save interval and a new epoch: the clock replaces its estimate, the
interpolator clears, the prediction rebuilds (research §6). `acks` restart empty, which only means nothing is
confirmed until each player's next command is handled. Commands whose effect fell inside the lost interval
are gone (no exactly-once; out of scope).

On Node the same code runs and finds no `mp:` rooms (a process restart drops every socket), so nothing
special is needed. Run in `setup`, not `onConnection`: `onConnection` runs before the rooms are re-added
(`index.ts:1257` vs `:1329-1332`).

To verify in T11: that `ctx.id.name` is set when the object is woken by a WebSocket message rather than a
`fetch` (if not, the worker persists the name on first `fetch`); whether hibernatable sockets survive an
**eviction** of a non-hibernated (ticking) object — the wake path above assumes they do, as the map's facts
state for a wake.

### The saved row

Collection `mpWorlds`, declared by the fragment with `key: 'id'`, policy `{}` (server-only, deny-all to
clients, like plugin-queue's).

```ts
{
  id: string                                    // the world id
  state: unknown                                // JSON column; validated against the world's state schema on load
  tick: number                                  // the tick the state is as of
  seats: { player: string; profile: unknown }[] // JSON column; who holds a seat (seated and away alike)
  updatedAt: number                             // Date.now() at save
}
```

Rebuilt from it: the state, the tick, the seats and their profiles. Not saved: `acks`, `epoch`, the clock,
which seats are away, grace deadlines, connections, queued messages. On load the state is validated
(`STATE_INVALID` on failure); seats are trusted (the plugin wrote them).

**Size.** A row is capped at 2 MB on Durable Object SQLite (`PLAN-cloudflare.md` As built T09). v1 does not
split or pre-check: an oversized save fails with the backend's own error, which is logged on every attempt,
and the world keeps running from memory. The README states the ceiling.

### Save cadence

- **While ticking**: every `saveEveryMs` (default 5 000), counted in ticks (`floor(tick · 1000 / (saveEveryMs ·
  tickRate))` changes), so a catch-up burst saves no more often. At most one write per interval.
- **At once**: on join, leave, grace expiry, and when the loop stops because the world emptied (the flush).
- **A world with no tick**: at once after every applied command (no timer, so nothing holds off hibernation).
- **Delete**: `worlds.delete` deletes the row.
- One save in flight per world; a save requested meanwhile runs once after it with the then-current state.
- A restart may lose up to one save interval of a ticking world.

### Tick loop

Ported from Tickflare's room loop (research §5):

- **Fixed clock.** Tick `n` is due at `clockAt + (n − clockTick) · 1000 / tickRate`. The loop re-arms with
  `setTimeout(dueAt(tick + 1) − now)`. On each wake of the timer it runs every tick that has come due (with
  `1e-6` slack), each with the same `dt`.
- **Catch-up bound**: at most 5 overdue ticks per wake. If more are due: run 5, set `clockAt = now`,
  `clockTick = tick`, and take a new epoch. Time spent stopped or stalled is not owed back.
- **Runs only while the world holds a seat.** First seat → start (`clockAt = now`, `clockTick = tick`, new
  epoch). Last seat gone → stop, flush the save, send the final frame without `ms`/`epoch`. A world with no
  `tickRate` never starts a timer.
- **Sends counted in ticks**: send after the tick where `floor(tick · sendRate / tickRate)` changes. At 30/10
  every third tick; a rate that does not divide alternates gaps.
- `onTick` runs on the state in place. A throw is logged and the tick counts as run (whatever it changed
  stays): only commands are rejected, so only commands are copied.
- The pending timer is what keeps a ticking object from hibernating; no `ctx.hold()` is needed. It does not
  stop eviction, which is what the client's ping is for.

### Keep-awake

A ticking world on Cloudflare stays alive only while incoming events arrive at least every 70–140 s. Every
seated client sends `mpClock` every 5 s, and commands are events too. No alarm, no core or transport
change. If T11 sees a mid-game eviction with pings flowing, the alarm fog graduates into a ticket; this plan
does not pre-build it.

### Server kit

```ts
mp.worlds.get(id)     // { id, tick, state, seats, live, updatedAt } | undefined — live = loaded and holding a seat on this node
mp.worlds.list()      // summaries from the collection snapshot, merged with live in-memory ticks
mp.worlds.delete(id)  // true if a row or a live world existed
```

`get` returns the in-memory state when live, else the row. `delete` is the only way a world ends.

## Client half (`multiplayerClient(client, fragment, opts?)`)

One wrapper per connected `SuperLineClient`, like `peerClient` / `chatClient`. A plugin-auth session
replacement builds a new client; the host builds a new wrapper (documented in the sketch).

- `join(world)` → `World` handle once `mpJoin` answers; the handle holds `seat`, `state`, `tick`, events.
  Joining a world already joined returns the same handle.
- `world.send(command)`: coalesces to **at most one command per tick** (a newer `send` before the next tick
  boundary resolves the queued one `SUPERSEDED` and takes its place); in a world with no tick, sends at once.
  `seq` starts at 1 and only goes up for the wrapper's lifetime, never reset on reconnect. Resolves
  `CommandResult`; rejects on `NOT_SEATED` / `DISCONNECTED`.
- Events: `frame`, `message`, `seat`, `rejected`, `closed` (`deleted | replaced | lost | left | disconnected`).
- **Reconnect**: on `client.onReconnect`, re-send `mpJoin` for every world still held (a resume inside the
  grace period, or a fresh join after it). Not after `mp.closed` — a replaced, deleted or lost world handle
  is closed and stays closed.
- `world.leave()` sends `mpLeave`, stops the ping, closes the handle with `left`.
- **Clock**: per world, `world.serverTick()` (the estimated fractional tick), because each world has its own
  tick, tick rate and epoch, and on Node one client can join several worlds. Readings come from the join response, every `mpClock`
  answer, and any frame whose `epoch` differs from the clock's; not from every frame (research §2).
  `ServerClock` ported nearly verbatim: SMOOTHING 0.25, RTT EWMA 1/8, `+ rtt/2`, `performance.now()`, a new
  epoch replaces the estimate, `tick < base` treated as a new epoch.
- **Prediction** (`world.predicted`): replace-and-reapply over the latest frame with `structuredClone`, the
  pending list, the lead (median of the last 7, clamped `[1, 2·tickRate]`, from commands sent and shown on
  one unbroken connection), `mostBehind = max(ticksPerSend + 2, ceil(tickRate / 4))`, `predict ?? onTick`
  run forward, each pending `onCommand` on its own copy so a predicted rejection leaves nothing behind
  (research §3). A command leaves `pending` when a frame's `acks[me] >= seq`, when rejected, or when its
  request fails — **not** when the `applied` response arrives. Own entity drawn through a one-tick glide.
- **Interpolation** (`world.at(id)`): `BufferedInterpolator` over `entity(state, id)` snapshots keyed by tick,
  blended with `lerp`; `delay = lateness + (1 + ticksPerSend) + 2·jitter`; extrapolation cap
  `2 + ticksPerSend`; 64 snapshots; the drawn moment never goes backwards; a tick going backwards clears
  everything (research §4). Entities are whatever `entity` returns and `lerp` blends — the client imports no
  rendering engine.
- `mp.state` is not validated by the wrapper; a host that wants it validated sets the client's
  `validate: 'inbound'`, which applies the fragment's frame schema like any event.

## Ported from Tickflare, and what it owes

Tickflare (`github.com/Giamme/tickflare`, v0.3.0, commit `2dc0fa0`, MIT, "Copyright (c) 2026 Giamme").
The code below is ported with attribution, not reimplemented from the ideas.

| Ours | From | How |
| --- | --- | --- |
| `src/client/clock.ts` | `src/client/clock.ts` (`ServerClock`) | near-verbatim port + our `tick < base` guard |
| `src/client/interpolate.ts` | `src/client/buffered.ts` (`BufferedInterpolator`), `src/client/interpolate.ts` (glide) | port minus the arrival-time fallback and lag compensation |
| `src/client/predict.ts` | `src/client/predict.ts` (`Predictor`) | adapted: one clock, `acks` map, `structuredClone`, no arrival clock |
| `src/server.ts` tick loop | `src/server/room.ts` (fixed clock, catch-up, send-in-ticks) | ideas only, rewritten around our world record |

Owed for each ported file: a header comment naming Tickflare, the source file and commit, with the MIT
copyright line and permission notice; and `THIRD_PARTY_NOTICES.md` in the package listing the files, shipped
in `files` when the package graduates. Crediting Tickflare by name in the README is allowed (the repo's rule
forbids citing internal ADRs and plans, not external projects).

Not ported (research §7): patches and binary frames, per-player views, held acks, resume/resend, the
predictor's arrival clock, `draft.ts`, lockstep, spectators, lag compensation, room handovers, keepalive
socket replacement.

## Tests, per build ticket

All fast-lane tests run over `@super-line/transport-loopback` with `vi.useFakeTimers()` unless stated, from the
repo root (`pnpm test:fast`). File names are suggestions.

### T05 — kernel: join, command, reject, send (`test/kernel.test.ts`)

1. `multiplayerContract(world)` merges into `defineContract({ plugins })`; the merged contract has the four
   requests, four events and `mpWorlds`; a host contract without it makes `multiplayer()`'s handlers throw at
   construction (the server's orphan-handler guard).
2. `authorize` returning `false` → `mpJoin` rejects `FORBIDDEN`; `authorize` throwing → `INTERNAL`.
3. `authorize` receives `{ joiner, player, world, exists: false }` for a new world, `exists: true` once it has
   a seat; the returned `profile` reaches `onJoin`'s `ctx.profile`.
4. Join returns `{ seat, tickRate: 0, sendRate: 0, maxPlayers, frame }` with the joiner in `frame.state` and
   `frame.tick === 0`, no `ms`/`epoch`.
5. Full: with `maxPlayers` seats held, a new principal gets `WORLD_FULL`; a seated principal re-joining does not.
6. `onlyWorld: 'a'` refuses `mpJoin { world: 'b' }` with `WRONG_WORLD` before `authorize` is called;
   `onlyWorld: null` hosts two worlds whose states stay independent.
7. Applied command → `{ applied: true, tick }`; every seated client gets one `mp.state` with the new state and
   `acks[player] === seq`.
8. `reject('LOCKED', 'why')` after mutating → `{ applied: false, code: 'LOCKED', reason: 'why' }`; state deep-
   equals the state before; `acks` still advances; a `broadcast` made before the reject is not delivered.
9. `onCommand` throwing a plain `Error` → `{ applied: false, code: 'INTERNAL' }`, state unchanged.
10. Command with an invalid shape → `VALIDATION`; from an unseated connection → `NOT_SEATED`.
11. `send(to)` reaches only `to`; `broadcast` reaches every seated client (`mp.message`).
12. Leave → `onLeave` ran, others get `mp.seat left`, the leaver gets no further frames; leave unseated →
    `NOT_SEATED`.
13. `defineWorld` throws for a non-JSON `initialState()`, `sendRate > tickRate`, and `maxPlayers <= 0`.
14. A world with no tick rate leaves `vi.getTimerCount() === 0` after joins and commands.

(Seats are connection-bound in T05; the persistence calls go to `memoryCollections()` but are only asserted
in T08.)

### T06 — tick loop and send rate (`test/tick.test.ts`)

1. At `tickRate: 30`, advancing fake time 1 s runs `onTick` 30 times with `dt === 1/30`.
2. No timer exists before the first join, after the last leave, or ever with no `tickRate`.
3. At 30/10, frames are sent on ticks 3, 6, 9…; at 30/7 the gaps alternate and total 7 per second.
4. Stall the clock by 10 ticks: exactly 5 run in the next wake, the epoch changes, and the following ticks
   run on the new schedule.
5. A frame's `ms` equals `now − dueAt(tick)`, rounded; `epoch` is stable within a run and differs after a stop
   and restart (and never repeats over 1 000 restarts).
6. `onTick` throwing on one tick is logged, and the next tick runs.
7. Stopping (last seat gone) sends one final frame without `ms`/`epoch`.
8. `mpClock` answers `{ tick, ms, epoch }` while ticking and `{ tick }` when stopped; unseated → `NOT_SEATED`.

### T07 — seats (`test/seats.test.ts`)

1. Drop the seated connection → others get `mp.seat dropped`; `onLeave` has not run; the player is still in
   the state.
2. After `seatGraceMs` → `onLeave` runs once, `mp.seat left`.
3. Reconnect within grace (same principal through `identify`) and `mpJoin` → `mp.seat resumed`, current frame
   returned, `onJoin` not called again.
4. A second connection for the same principal joins while the first is seated → the first gets `mp.closed
   replaced`, is out of the room (no more frames), its `mpCommand` → `NOT_SEATED`, and its socket stays
   **open** (no close event, no close code; it can still make other requests).
5. The replaced client's wrapper closes that world handle with `replaced` and does not re-send `mpJoin`,
   including after a later reconnect; the new connection keeps the seat. (The wrapper is built in T09, so
   T07 asserts the server half with plain clients and T09 test 6 asserts the wrapper half.)
6. Without `identify`: a reconnect is a new seat; the old seat expires after grace.
7. `seatGraceMs: 0` → `onLeave` on the drop itself.
8. Away seats count toward `maxPlayers`.
9. An away-only ticking world keeps ticking until the grace expires, then stops (`vi.getTimerCount() === 0`).

### T08 — saving and loading (`test/persistence.test.ts`, run against `memoryCollections()` and `sqliteCollections()`)

1. Join writes the row at once (`insert`), with the seat and profile; leave and grace expiry write at once.
2. While ticking, at most one write per `saveEveryMs` (count writes over 20 s of fake time), including through a
   catch-up burst.
3. The last seat leaving flushes the row with the final tick.
4. A server rebuilt on the same backend resumes a world from its row: state, tick and seats intact; a
   returning principal resumes without `onJoin`.
5. **Wake rebuild** over `packages/server/test/hibernating-loopback.ts`: evict mid-game, start a new server on
   the same transport and backend; after `ready`, each surviving seated connection is seated again without
   `onJoin`, a saved seat with no surviving connection is away and expires after grace, the first frame after
   the wake has a new epoch and the saved tick.
6. `worlds.delete` removes the row, every seated client gets `mp.closed deleted`, and the world's timers stop.
7. A client can neither subscribe to nor write `mpWorlds` (`FORBIDDEN`).
8. No collections backend → `createSuperLineServer` throws the named error.
9. A row whose state fails the schema → `mpJoin` rejects `STATE_INVALID`.
10. A world with no tick writes after each applied command.

### T09 — client core and the clock ping (`test/client.test.ts`)

1. `join` resolves with the current state and seat; `world.state` updates from `mp.state` in order.
2. `send` resolves applied or `{ applied: false, code, reason }`; rejects `NOT_SEATED`.
3. Two `send`s inside one tick: the first resolves `SUPERSEDED` without reaching the server.
4. The ping is sent every 5 s while seated in a ticking world, never in a world with no tick, and stops on
   `leave()` and on `mp.closed`.
5. The clock estimate converges to the server's tick under a simulated symmetric delay; a new epoch replaces
   it; a lower tick on the same epoch is treated as new.
6. A dropped and restored connection re-sends `mpJoin` and resumes; after `mp.closed replaced` it does not.
7. One client in two worlds (Node, `onlyWorld: null`) keeps two independent clocks.
8. Host code in the test uses no casts (the typecheck is the assertion).

### T10 — prediction and interpolation (`test/predict.test.ts`, `test/interpolate.test.ts`, scripted server + fake time)

1. Own input appears in `predicted` before any frame shows it.
2. An `applied` response alone does not drop the command from pending; a frame with `acks[me] >= seq` does.
3. A server correction replaces the prediction; the drawn own position moves by no more than the error,
   through the one-tick glide.
4. A rejected command disappears from the prediction at once, including a half-mutation before the reject.
5. `ctx.predicting` is true and `send`/`broadcast` are no-ops during prediction.
6. Lead: starts at 1, is the median of the last 7 samples, ignores samples spanning a reconnect.
7. `at(id)` is continuous across a late frame and a missing frame; extrapolates at most `2 + ticksPerSend`
   ticks, then holds; the drawn moment never goes backwards.
8. A frame with a lower tick (a restore) clears the buffer; a new epoch resets the clock.
9. The client bundle imports nothing outside core/client (a test greps the built entry's imports, or the
   package has no rendering-engine dependency).

### T11 — sleep and wake on a Durable Object (`test/multiplayer.workers.test.ts`, workers lane)

1. A new Durable Object class in `test-workers/worker.ts` + `wrangler.jsonc` hosts a ticking world on
   `cloudflareCollections` with `onlyWorld: ctx.id.name`; fresh `idFromName`s per test (no storage reset
   between files).
2. Two clients join through `routeToNode`; one object per world name (a second name reaches another object).
3. Evict mid-game; the world reloads from its row; the surviving connections are seated again; no player is
   lost; `onJoin` count unchanged.
4. `mpClock` reaches the server (it is not answered by the platform) and counts as an event.
5. `ctx.id.name` is set after a wake caused by a WebSocket message.
6. Record in the ticket: what was lost across the eviction (ticks since the last save), and whether any
   mid-game eviction happened with pings flowing.

### T12 — `examples/game-arena`

Manual, under `wrangler dev`, as the ticket's done-when: two signed-in users see each other move smoothly and
push the ball; a guest's join is refused (`FORBIDDEN`); a reload inside the grace period resumes the same
character; the same user in a second tab takes over the seat and the first tab shows "replaced". The
example's own `typecheck` passes.

### T13 — close-out

`pnpm typecheck`, `pnpm lint`, `pnpm test` (all three lanes), `pnpm build` green; README matches the code;
"As built" below filled in.

## Out of scope

As on the map:

- A Node cluster where one world's players reach different nodes — a world lives in one place.
- Exactly-once commands across a reconnect — a command sent while disconnected fails.
- A physics engine — collision code belongs to the game.
- Matchmaking, lockstep, spectators, lag compensation.
- Sending only changes, and a private view per player (fog).
- State larger than one row (fog; v1 lets the save fail loudly).
- Alarm support in the Cloudflare transport (fog; only if T11 observes evictions with pings flowing).
- A written protocol and a non-TypeScript client (fog).
- Publishing, pushing, deploying — only on the user's go. A load test.

## As built

### T05 — kernel (2026-11-29)

`packages/plugin-multiplayer` (`.` + `/server`), 20 fast-lane tests in `test/kernel.test.ts`. Small deviations:

- `CommandRejected` carries `reason?` beside `code`; `{ applied: false }` has `reason` only when `reject()` was given one.
- `@super-line/client` is a devDependency only; the `/client` subpath, its peer entry and tsup entry come with T09.
- The kit is `{ plugin }` only: no `worlds` (T08), no `seatGraceMs`/`saveEveryMs` (T07/T08), no row writes and no
  missing-backend boot check (T08). `mpClock` answers `{ tick }` (T06 adds `ms`/`epoch`).
- Seats are connection-bound: a closing connection runs `onLeave` at once. A join by a seated principal from a
  **different** connection throws `CONFLICT` as a placeholder for T07's takeover.
- Capacity is checked before `authorize` as well as after it; a connection that closed during `authorize` gets
  `DISCONNECTED` instead of a seat.
- Frames go out after every join, leave and applied command, unconditionally (there is no tick yet); T06 makes that
  the no-tick-world rule. The joiner's first frame is in the response, the frame on join goes out before it is
  added to the room. `mp.seat joined` reaches the joiner too.
- A world without a `message` schema types `mp.message`'s `message` as `z.never()`.
- "No timer" is asserted as "after `vi.runOnlyPendingTimersAsync()` the count equals an idle baseline": each
  request leaves a client/server timer in fake time, so `getTimerCount() === 0` is never true over loopback.

### T06 — tick loop and send rate (2026-11-29)

12 fast-lane tests in `test/tick.test.ts` (fake `setTimeout`/`clearTimeout`/`setInterval`/`clearInterval`/`Date`). Small deviations:

- The final frame on the last seat leaving goes out **before** the leaver is removed from the room, so the leaving
  client receives it; otherwise nobody would.
- A wake sends at most one frame, even when a catch-up burst crosses two send boundaries.
- In `onTick`, `ctx.tick` is the tick being run (already incremented); `ctx.now` is `Date.now()`. The clock reads
  `Date.now()` too, not `performance.now()`.
- The re-arm delay is `max(1, ceil(dueAt(tick + 1) − now))`; the `1e-6` slack is only in the due-tick count.
- `setup` returns a dispose that clears every world's timer on `server.close()`.
- "Stop → flush the save" is T08's; stopping only clears the timer and sends the final frame.
- `mpClock`'s stopped `{ tick }` is reachable only in a world with no tick until T07's away seats exist.

### T07 — seats (2026-11-29)

9 fast-lane tests in `test/seats.test.ts` (fake timers over loopback); the kernel's drop test now runs with
`seatGraceMs: 0`. Small deviations:

- `seatGraceMs` is the kit's option, as in §Package (per game, not on `defineWorld`).
- A `Seat` is `{ profile, conn?, grace? }`: away = no `conn`. `onDisconnect` acts only on the connection that is
  the seat's current one, so a replaced connection closing later changes nothing.
- A takeover and a resume share one path: the old connection (if any) gets `mp.closed replaced` and leaves the
  room, the grace timer clears, the new connection is added, `mp.seat resumed`. The player's `ack` is kept.
- In a world with no tick, `dropped` and `resumed` each send a frame (the "seat change" rule).
- Grace expiry runs `vacate()`, so the save on expiry lands with T08's save in `vacate`. The server's dispose
  clears grace timers too.
- "No timer" after an away-only world empties is the idle baseline, not `getTimerCount() === 0` (T05's note).

### T09 — client core and the clock ping (2026-11-29)

`src/client.ts` (`multiplayerClient`) + `src/client/clock.ts` (the `ServerClock` port, MIT header) +
`THIRD_PARTY_NOTICES.md`; `/client` subpath, optional `@super-line/client` peer `>=0.18.2 <1.0.0`, tsup entry, and
root aliases in `tsconfig.base.json` / `vitest.config.ts`. 14 tests in `test/client.test.ts`, 6 in `test/clock.test.ts`.
Small deviations:

- The handle also exposes `tickRate`, `sendRate`, `maxPlayers` and `closed`; the wrapper has `close()` (as
  `peerClient`), which closes every handle with `disconnected`. `fragment` is read for its type only so far.
- "One command per tick": a `send` in a ticking world waits for the next whole tick of the world's clock (one tick
  interval when there is no reading yet). A send while disconnected rejects `DISCONNECTED` at once instead of
  queuing in the client; a command still queued when the handle closes rejects `NOT_SEATED`. `seq` is one counter
  per wrapper, shared by its worlds.
- `rejected` fires for a server `{ applied: false }` only, not for `SUPERSEDED`.
- A re-join that fails with `DISCONNECTED` waits for the next reconnect; any other failure closes the handle with
  `disconnected`. The clock is reset at the re-join (the client has no drop listener) and when a ping fails
  `DISCONNECTED`. The ping is skipped while the client is disconnected, so no queued ping measures a reconnect.
- Ticking-world tests run against a host-written server (`srv.implement({ shared })`) that scripts `mpClock`
  answers, so they do not depend on the tick loop. Fake timers must fake `clearTimeout` along with `setTimeout`.

### T08 — saving and loading (2026-11-29)

21 fast-lane tests in `test/persistence.test.ts` (10 per backend over `memoryCollections()` and `sqliteCollections()`, plus the
no-backend boot check). Small deviations:

- Test 5 (the wake rebuild over the hibernating loopback) moves to T11, with the rest of the wake. T08 shapes the
  load path for it: `load(id)` brings every saved seat back **away** with its grace timer running, and starts the loop
  from the saved tick with a fresh epoch; `joinAgain(w, player, seat, conn)` binds a connection to a loaded seat.
- No explicit `policies: { mpWorlds: {} }`. Deny-by-default already makes the collection server-only, and an explicit
  entry makes a host contract without the fragment fail on "policy references a collection no fragment declared"
  before the orphan-handler guard, which breaks T05 test 1.
- `dropped`, `resumed` and a takeover do not write: the row holds no away flag and no connection, so its content is
  unchanged. Join, leave, grace expiry, the save interval, every applied command in a world with no tick, and the
  last seat leaving write.
- A world is loaded only by `mpJoin`. `worlds.get` / `worlds.list` read rows without loading, so they start no timer.
  `get` returns `{ id, tick, state, seats, live, updatedAt }`; `list` returns the same without `state`.
- `STATE_INVALID` is not cached: every join re-reads the row, so a host that fixes or deletes the row needs no restart.
- The server's dispose sets a flag: a closing server's late drops, grace expiries and saves write nothing, so a server
  rebuilt on the same backend is not overwritten by the one it replaces.
- A save over the row limit is tested with a wrapping store that throws past a size (memory and SQLite enforce none).

### T10 — prediction and interpolation (2026-11-29)

`src/client/predict.ts` (`Predictor`) and `src/client/buffered.ts` (`BufferedInterpolator` + `Glide`), both MIT-headed
ports listed in `THIRD_PARTY_NOTICES.md`, wired into the handle as `world.predicted` and `world.at(id)`. 14 tests in
`test/predict.test.ts` (pure units + a scripted server under fake `setTimeout`/`performance`), 7 in
`test/interpolate.test.ts`. Small deviations:

- The pending list moved out of `open()` into the `Predictor`, which also keeps each command's `sentAt`, the link
  counter (bumped on every re-join) and the leads. The handle calls `sent` / `settle` / `shown` / `reconnected`.
- `at(world.seat)` is the own entity: `entity(predicted, seat)` through a one-tick `Glide`, retargeted whenever the
  prediction is remade. Every other id is drawn from the buffer. A world with no tick or no `lerp` skips the glide.
- The buffer keeps whole states by tick (not per-entity values), because `entity(state, id)` cannot list the ids;
  an entity missing from the newest state is `undefined`, missing on one side of a blend shows the other side.
  No `snapDistance`, `angles` or `snap(id)`: `lerp` is the game's, so a game that wants a jump returns `to`.
- While predicting, `ctx.players` is `[seat]` and `ctx.profile` is `undefined`: the client knows neither the seat
  list nor its own profile. `ctx.now` is `Date.now()`, `ctx.tick` the tick being predicted.
- A command queued for the next tick (one command per tick) enters the prediction when it goes out, not when
  `send` is called: at most one tick later.
- A command lands in the prediction before that tick's `onTick` (Tickflare's order), so `onTick` sees it.
- A frame with a lower tick clears the buffer whatever its epoch, as in Tickflare: an out-of-order frame (HTTP)
  would clear it too, and the next frame rebuilds it.

### T11 — sleep and wake on a Durable Object (2026-11-29)

`rebuild` in `src/server.ts` (runs from `setup`, after `ctx.ready`); 3 fast-lane tests in `test/wake.test.ts` over the
hibernating loopback; 5 workers-lane tests in `test-workers/multiplayer.workers.test.ts` with a `WorldNode` class in
`test-workers/worker.ts` (binding `WORLDS`, routed at `/mp/<world>` through `routeToNode`). Deviations and findings:

- **Local workerd will not evict a ticking world.** `evictDurableObject` fails after about 30 s with "it still has
  active references" (a test asserts it). Production is unsettled: Cloudflare's lifecycle page lists pending
  `setTimeout`/`setInterval` among the operations that prevent eviction (each for up to 15 minutes from its start, a
  later one extending the window), and the loop re-arms every tick. By that reading a ticking world is never evicted,
  and the `mpClock` ping is a safety margin. `docs/concepts/hibernation.md` and `docs/how-to/cloudflare-durable-objects.md`
  say a held object is still evicted after 70–140 s without an incoming event, which makes the ping necessary. The ping
  stays; no alarm. Settling it needs a deploy.
- What does sleep: a world with **no tick** (hibernates between commands, as planned), and any world on a deploy,
  crash or host move. The rebuild serves those.
- To evict a ticking world mid-game in the test anyway, the test object tracks the timers started inside it
  (`AsyncLocalStorage` around its server and events) and an RPC `freeze()` clears them, which is what an eviction does
  to them; then `evictDurableObject` succeeds. Test-only, in `test-workers/`.
- Every handler awaits the rebuild before touching a world, so a request that arrives while the rows are still loading
  (the event that woke the object, or a client's re-join) never sees an empty world map. On Node the rebuild finds no
  `mp:` rooms and resolves at once.
- The rebuild binds through the same path as a resume (`mp.seat resumed` per player) but sends **one** frame per world,
  also in a world with no tick. Members are bound in `connectedAt` order, so with two connections for one principal the
  newest wins and the older gets `mp.closed replaced`. A row that cannot be loaded (missing, or `STATE_INVALID`) sends
  `mp.closed lost` to every member and removes them from the room.
- `ctx.id.name` **is** set on a wake caused by a WebSocket message (local workerd); the host needs no persisted name.
- The test file lives in `test-workers/` rather than the package's `test/`, so it typechecks under the workers
  tsconfig.
- The hibernating loopback keeps a socket the **client** closed in its registry (only a server-side close removes it),
  so a later `wake()` adopts a closed connection. The fast-lane test drops its player from the server side.

### T12 — `examples/game-arena` (2026-11-29)

`examples/game-arena`: a Worker routing only `/ws?world=<name>` through `routeToNode` to a `WorldNode` Durable Object
(plugin-auth + multiplayer on `cloudflareCollections`, `onlyWorld: ctx.id.name`, `authorize` = signed-in and not
deleted, profile = the account's `displayName` read through `authKit.users.get`); shared game code in `src/world.ts`
(30 ticks, 10 sends, 10 players, walls, character separation, a kicked ball with bounce and friction); a Vite +
PlayCanvas 2.24.3 page with a plugin-auth form and DOM name tags; 18 tests in `test/world.test.ts`. **No plugin change
was needed.** Deviations and findings:

- Root wiring: `tsconfig.json` excludes `src/worker.ts`, root `typecheck` runs `tsconfig.worker.json`, and the fast lane's
  `include` gains `examples/game-arena/test/**/*.test.ts` (the first example whose tests run in a lane).
- Verified under `wrangler dev` (headless script and Chrome with synthetic keys): guests refused, two players see and
  push the ball, a reload resumes the seat in place, a second tab takes the seat and the first shows the notice, remote
  motion sampled smooth. Screen up is world −Z, as T01 derived. Not verified: a person pressing keys, feel under
  latency, grace expiry in the browser, real Cloudflare.
- **Accounts are per world**: plugin-auth runs inside each world's object, so an account made in one world does not
  exist in another.
- The host draws by walking `state.players` and asking `world.at(id)`; because `at` lags `state`, a joiner appears and a
  leaver vanishes a few ticks early or late. The host also tracks the last input it sent so it does not send a command
  per render frame.
- After `replaced` the page asks for a reload: a closed handle stays closed, and the example builds no second wrapper.

### Closing summary — where the built package differs from the locked plan (T13, 2026-11-29)

The API shape (`defineWorld` / `multiplayerContract` / `multiplayer` / `multiplayerClient`), the wire surface, the seat
lifecycle, the row and its save points, and the wake rebuild are as planned. The differences:

- **Keep-awake premise is in doubt, not disproven.** Local workerd never evicts a ticking world (its re-armed timer
  holds it), so the 5 s `mpClock` ping is at least a clock reading and at most the thing that keeps a world alive on
  production; it stays as planned. Settling it needs a deploy.
- **Files**: interpolation lives in `src/client/buffered.ts` (with `Glide`), not `interpolate.ts`; the workers test lives
  in `test-workers/`, not the package's `test/`. The interpolation buffer keeps whole states, not per-entity values, and
  has no `snapDistance`/`angles`/`snap(id)`.
- **Persistence**: no explicit `{}` policy on `mpWorlds` (deny-by-default does it, and an explicit one breaks the
  orphan-handler guard); `worlds.get`/`list` read rows without loading a world; `STATE_INVALID` is re-checked on every
  join; drop, resume and takeover do not write.
- **Clock**: the server clock reads `Date.now()`, not `performance.now()`; the client's `seq` is one counter per
  wrapper, shared across its worlds; a send while disconnected rejects at once rather than queuing.
- **Frames**: the final frame on the last leave goes out before the leaver leaves the room; a catch-up wake sends at most
  one frame; the wake rebuild sends one frame also in a world with no tick.
- **Prediction context**: `ctx.players` is `[seat]` and `ctx.profile` is `undefined` while predicting — the plan said
  only that `send`/`broadcast` are no-ops.
- **Additions**: the handle exposes `tickRate`, `sendRate`, `maxPlayers`, `closed`; the wrapper has `close()`; the kit's
  dispose stops every timer and blocks late writes; a connection that closes during `authorize` gets `DISCONNECTED`.
- **No change** to core, server, client or any transport was needed, as the constraints required.

### T14 — stats in the plugin (2026-11-29)

Built as the benchmarking round decided: `world.stats()` on the handle and a `stats` option on the server kit whose
numbers ride in the `mpClock` reply (`ClockReading.stats?: WorldServerStats`) and in `worlds.get`/`list`. Tests:
`test/stats.test.ts` (6) and `test/server-stats.test.ts` (5). Where it departs from the ticket or needs saying:

- **Frame size on the server** is a second `ctx.serializer.encode({ t: 'evt', e: 'mp.state', d: frame })` per send,
  because `room.broadcast` encodes inside the server and returns nothing. It matches the bytes the client's tap
  reports, but it copies the server's event envelope shape: a change to that envelope makes the number drift, not
  fail. A string counts as its UTF-8 length.
- **Frame size on the client** re-encodes the latest frame as JSON, lazily on the first `stats()` read after it
  arrives. The wrapper cannot see the bytes (a client tap needs a plugin registered when the client is built) nor
  the client's serializer, so with a non-JSON serializer it is the JSON size, not the wire size.
- **Windows**: the server's mean, max and tick rate cover the last completed one-second window of the tick
  clock's own `Date.now()` time, closed on a tick wake; durations use `performance.now()`. A world that stops keeps
  its last window; a restart of the clock starts a new one.
- **Tick duration** covers `onTick` and flushing its messages, not the frame send.
- **Correction** is the straight-line distance over the numeric top-level fields `entity` returns (or the
  difference of two numbers), measured by predicting once before and once after the frame is taken; the second
  prediction is the one the next render reads, so it costs one extra prediction per frame, only with `entity`.
- **Additions not in the ticket**: `clockErrorMs` (the smoothed miss of clock readings against the estimate, the
  "offset quality"), kept by a new `ServerClock.error`; `BufferedInterpolator.lateness`/`jitter` and
  `Predictor.pendingCount` getters. The Tickflare headers note the changes.
- **Unmeasured on Cloudflare**: deployed Workers only advance timers after I/O, so tick (and likely save)
  durations read 0 there; the README says so. `wrangler dev` advances them.
- `clockEveryMs` needed no change: any value works, and a test pings at 1000.

### T18 — benchmarking close-out (2026-11-29)

**`correction` no longer costs a prediction per frame.** T14 measured it by predicting once before and once after
taking each frame, on every client, read or not; T17's profile put a third of a 100-bot runner in it. Now a frame
arriving computes nothing: it keeps a reference to the predictor's last prediction if that was made from the previous
frame (`Predictor.made`, a getter, no work), and the first `stats()` read afterwards compares it with the prediction
from the new frame — the one the render reads anyway, so a page that draws its own player pays nothing extra and a
client that never predicts never pays. When nothing predicted between two frames, `correction` keeps its last value.
The two predictions may be at different `now`s (the render's and the read's), so the number can include up to one
tick of the player's own motion when a tick boundary falls between them; before, both sides ran at one `now` but
straddled the lead update, so neither version was exact. Test: `test/stats.test.ts` counts `onTick`/`onCommand` runs
while frames arrive and nothing reads (0; it was 45 over five frames). The bot runner dropped its `entity: undefined`
workaround: 100 bots on the arena's own definition cost 27% of a core (T17: 102% before the workaround).
`WorldServerStats` is also exported from `/client`.

**Local numbers — taken under heavy unrelated load, NOT a baseline.** Node 24.18.0, `wrangler dev --var
MAX_PLAYERS:100`, 10-cpu laptop, ramp 10/s, 30 s measured. The machine never settled (load 11.6–33.5 over a 10-minute
wait, 73–94 during the runs, from unrelated workerd, emulator and desktop processes). Reports:
`.scratch/multiplayer-plugin/assets/bench-{10,50,100,10-delay150}.json`.

| players | delay | load (1m) | result | rtt p50 / p95 ms | frames/s (min) | frame B | tick mean / max ms (budget 33.3) | ticks/s mean / min | dropped | runner CPU |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 10 | 0 | 94.3 | FAIL | 24.1 / 83.3 | 10.0 (10.0) | 2 170 | 0.14 / 35 | 30.0 / 28.7 | 1 | 3% |
| 50 | 0 | 89.0 | FAIL | 25.1 / 145.9 | 9.7 (9.6) | 9 535 | 0.35 / 55 | 29.6 / 27.5 | 10 | 13% |
| 100 | 0 | 91.6 | FAIL | 23.4 / 111.7 | 9.9 (9.9) | 18 722 | 0.36 / 10 | 29.9 / 27.9 | 2 | 27% |
| 10 | 150 | 73.5 | OK | 324.3 / 345.4 | 10.0 (10.0) | 2 205 | 0.07 / 7 | 30.0 / 29.3 | 0 | 3% |

Every failure is the same shape as T17's: a few single stalled ticks (max 10–55 ms against a 0.07–0.36 ms mean) that
the runner cannot tell apart from the process being descheduled at load ~90. Tick work stays under 0.4 ms at 100
players; frames grow ~190 bytes per player. **What a local run does not show:** anything about Cloudflare — under
`wrangler dev` the object, the Worker and the bots share cores, and deployed Workers read tick durations as 0. The
real baseline needs a quiet machine (load well under 10):

```bash
cd examples/game-arena && pnpm dev --var MAX_PLAYERS:100   # terminal 1
for p in 10 50 100; do pnpm bench --players $p --duration 30 --ramp 10 --json bench-$p.json; done   # terminal 2
pnpm bench --players 10 --duration 30 --ramp 10 --delay 150 --json bench-10-delay150.json
```

## Graduation — 2026-11-29

The package is no longer private: version 0.1.0, with a LICENSE and publish fields. Statements above that call it
private describe the build phase. Public docs: `docs/how-to/plugin-multiplayer.md`,
`docs/how-to/multiplayer-on-cloudflare.md`, `docs/how-to/multiplayer-measure-and-tune.md`,
`docs/tutorials/build-a-multiplayer-game.md`, `docs/concepts/server-ticked-worlds.md`, and the section in each of
the four `skills/super-line/` files.
