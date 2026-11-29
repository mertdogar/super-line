# T03 sketch: the public API of `@super-line/plugin-multiplayer`

Throwaway, declarations only, no behaviour. It type-checks against the workspace sources:

```bash
pnpm exec tsc -p .scratch/multiplayer-plugin/assets/proto-api/tsconfig.json --noEmit          # from the repo root: passes, 0 errors
pnpm exec tsc -p .scratch/multiplayer-plugin/assets/proto-api/tsconfig.worker.json --noEmit   # arena.worker.ts against workers types: passes
```

| File | What it is |
| --- | --- |
| `plugin.ts` | The four surfaces as declarations: `defineWorld`, `multiplayerContract`, `multiplayer`, `multiplayerClient` |
| `arena.world.ts` | The example world definition: zod state/command/message/profile, join/leave/command/tick, walls, separation stub, a ball |
| `arena.contract.ts` | `defineContract({ plugins: [authContract(), multiplayerContract(arena)] })`, shared by both ends |
| `arena.server.ts` | Node host wiring with plugin-auth; `authorize` = signed-in only, user to `profile`; `worlds.get/list/delete` |
| `arena.worker.ts` | Cloudflare host: Worker forwards only `/ws` to the object named by `?world=`; the object reads `ctx.id.name`, throws if absent, and pins the kit with `onlyWorld` (checked by `tsconfig.worker.json`) |
| `arena.client.ts` | Vanilla `authClient` flow: sign up, sign in, state, rebind on session replacement, guest denial, sign out; join, send, `predicted` / `at(id)`, leave |

The contract file is split out of `arena.server.ts` so the browser never imports server code.

The host files contain no casts and no `any`. A throwaway negative check (since deleted) confirmed the types are real.
`send({ type: 'jump' })`, a wrong `profile` from `authorize`, `world.state.ball.pos` used as a number,
and the raw `client.mpCommand({ command: { type: 'nope' } })` all fail to compile. The world definition's
schemas reach the merged contract, the server kit and the client wrapper.

## 1 · The world definition (`defineWorld`), imported by server and client

```ts
export const arena = defineWorld({
  state, command, message, profile,        // zod (any Standard Schema)
  tickRate: 30, sendRate: 10, maxPlayers: 10,
  initialState: () => ({ players: {}, ball: { pos: { x: 480, y: 270 }, vel: { x: 0, y: 0 } }, walls: [] }),
  onJoin(state, { player, profile }) {
    state.players[player] = { name: profile.name, pos: spawn(state), vel: ZERO, input: ZERO, score: 0 }
  },
  onLeave(state, { player }) { delete state.players[player] },
  onCommand(state, command, { player, broadcast }) {
    const me = state.players[player]
    if (!me) reject('NOT_SEATED')                       // never-returning, so it narrows `me`
    if (command.type === 'move') me.input = { x: command.x, y: command.y }
    else if (me.score < 1) reject('LOCKED', 'emotes unlock after your first goal')
    else broadcast({ type: 'goal', by: player })        // typed by the `message` schema
  },
  onTick(state, { dt }) { /* move players, collide with walls and each other, roll the ball */ },
  entity: (state, id) => (id === 'ball' ? state.ball.pos : state.players[id]?.pos),
  lerp: (a, b, t) => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t }),
})
```

`entity` and `lerp` are new, and nothing decided so far covers them. `at(id)` can't interpolate
without them, because only the world definition knows where an entity lives in its state and which of its fields
are continuous.

## 2 · The contract fragment (`multiplayerContract`)

```ts
export const arenaContract = multiplayerContract(arena)   // keep it: the client reads `.world` from it
export const contract = defineContract({
  roles: { user: {} },
  plugins: [authContract(), arenaContract],
})
```

It adds to `shared`:

- requests `mpJoin {world} → {seat, tickRate, sendRate, frame}`, `mpLeave {world}`,
  `mpCommand {world, seq, command} → {applied:true, tick} | {applied:false, code, reason?}`, and
  `mpClock {world, sentAt} → {sentAt, serverTime}`. `mpClock` is the clock sync and also the ~20 s ping
  that keeps the world awake.
- events `mp.state` (`{world, tick, serverTime, acks: {player→seq}, state}`, the same payload for
  everyone, so `room.broadcast` encodes it once), `mp.message`, `mp.seat` (`joined|left|dropped|resumed`)
  and `mp.closed` (`deleted|replaced|kicked`).
- a server-only collection `mpWorlds` (`{id, state, tick, seats, updatedAt}`). The plugin gives it an
  empty policy, the same way plugin-queue does.

## 3 · The server kit (`multiplayer`)

```ts
const authKit = auth({ contract, collections, defaultRoles: ['user'] })
const mp = multiplayer({
  world: arena,
  onlyWorld: null,                                              // Node: one process hosts many worlds
  authorize: async ({ joiner, world, exists }) => {       // absent or false means denied
    if (!joiner.userId) return false                      // guests have no userId, so only signed-in users join
    const user = await authKit.users.get(joiner.userId)
    return user ? { profile: { name: user.displayName } } : false   // typed by the world's `profile` schema
  },
})
createSuperLineServer(contract, {
  nodeKey: 'game-arena', transports, collections,
  authenticate: authKit.authenticate, identify: authKit.identify,
  plugins: [authKit.plugin, mp.plugin],
})

await mp.worlds.list()            // [{ id, tick, seats, live, updatedAt }]
const lobby = await mp.worlds.get('lobby')   // lobby?.state is the world's State
await mp.worlds.delete('lobby')   // seated players get mp.closed { reason: 'deleted' }
```

## 4 · The client (`multiplayerClient`)

```ts
const mp = multiplayerClient(client, arenaContract)
const world = await mp.join('lobby')

world.on('seat', ({ player, change }) => {})     // joined | left | dropped | resumed
world.on('message', (m) => toast(`goal by ${m.by}`))
world.on('rejected', ({ code }) => {})
world.on('closed', ({ reason }) => {})           // deleted | replaced | kicked | left | disconnected

const r = await world.send({ type: 'move', x: 1, y: 0 })   // one per tick; resolves applied or rejected
if (!r.applied) console.warn(r.code)

function frame() {
  const me = world.predicted.players[world.seat]  // last server state with my unacked commands replayed
  const ball = world.at('ball')                   // interpolated through the world's entity() and lerp()
  const other = world.at(otherId)
  world.state                                     // the last authoritative state, untouched
  mp.serverTime()                                 // the estimated server clock
}
await world.leave()
```

## plugin-auth + plugin-multiplayer together

Every call below is plugin-auth's real API (`packages/plugin-auth/src/{index,server,client}.ts`); only the
`multiplayer*` calls are sketch.

**Server** (`arena.server.ts`):

```ts
export const contract = defineContract({ roles: { user: {} }, plugins: [authContract(), arenaContract] })

const collections = memoryCollections()                           // auth's users/credentials/sessions/… live here
const authKit = auth({ contract, collections, defaultRoles: ['user'] })

const mp = multiplayer({
  world: arena,
  onlyWorld: null,                                              // Node: one process hosts many worlds
  authorize: async ({ joiner }) => {
    if (!joiner.userId) return false                              // a guest: identify() gave no userId → FORBIDDEN
    const user = await authKit.users.get(joiner.userId)
    if (!user || user.deletedAt) return false
    return { profile: { name: user.displayName } }                // → onJoin's ctx.profile.name, shown above the character
  },
})

createSuperLineServer(contract, {
  nodeKey: 'game-arena',                                          // plugin-auth throws at the first sign-in without it
  transports: [webSocketServerTransport({ server: httpServer, path: '/ws' })],
  collections,                                                    // the SAME store handed to auth()
  authenticate: authKit.authenticate,
  identify: authKit.identify,                                     // principal := userId, so the seat is keyed by user
  plugins: [authKit.plugin, mp.plugin],
})
```

**Client** (`arena.client.ts`, vanilla, no React):

```ts
const auth = authClient({
  authedRole: 'user',
  connect: ({ role, params }) => createSuperLineClient(contract, {
    role: role === 'guest' ? 'guest' : 'user', params,            // params carries ?token=… once signed in
    transport: webSocketClientTransport({ url: `ws://localhost:8787/ws?world=lobby` }),
  }),
})

let bound: typeof auth.client | undefined
async function bind() {                                           // run on boot and after every session replacement
  const client = auth.client
  if (client === bound) return
  bound = client
  try { world = await multiplayerClient(client, arenaContract).join('lobby') }
  catch (err) { if (err instanceof SuperLineError && err.code === 'FORBIDDEN') showSignIn() else throw err }
}
auth.subscribe((s) => { if (!s.pending) void bind() })
void auth.ready.then(bind)

await auth.signUp({ email, password, displayName })               // or auth.signIn({ email, password })
async function signOut() { await world?.leave(); await auth.signOut() }   // leave first, or the seat lingers 30 s
```

Who owns what:

- **Identity is plugin-auth's.** It owns sign-up and sign-in, the token, the connection's role and `ctx`,
  and `principal = userId` (through `identify`). The multiplayer plugin never sees a password or token.
- **The seat is the multiplayer plugin's.** It is keyed by `conn.principal`, so with plugin-auth the
  seat belongs to the user, not the connection. Without plugin-auth it falls back to the connection id.
- **The profile is the host's.** `authorize` turns an auth user into the world's `profile` (the account
  name), and that is the only place the two plugins meet. The world definition stays auth-free.
- **Denying guests is the host's call in `authorize`.** plugin-auth makes a guest a real connection with
  role `guest` and no `userId`. The fragment sits in `shared`, so a guest *can* send `mpJoin`.
  `authorize` returns `false`, and the join rejects with `FORBIDDEN`.
- **A second tab for the same user** connects with the same token and gets the same principal. Newest
  connection wins: the second tab takes the seat, and the first gets `closed { reason: 'replaced' }`.
- **A session replacement** (sign-in, `reauthenticate()`) makes plugin-auth close the old client before
  it notifies listeners. The old world handle closes with `disconnected`, and the host rebuilds
  `multiplayerClient` on the new `auth.client`. For the same user that is a seat resume within the 30 s
  grace, so the player keeps their place.

## Decisions taken in review

- **Rejecting a command:** `reject(code, message?)` throws (it returns `never`); the plugin restores
  the state after a rejection.
- **What a function receives:** one context object: `tick`, `now`, `players`, `predicting`, typed
  `send`/`broadcast` (no-ops while predicting). `player` + `profile` on join/leave/command, and `dt` on tick.
- **Schemas live on the world definition.** `multiplayerContract(arena)` builds the fragment, and the
  client reads `arenaContract.world`.
- **Names:** `defineWorld` / `multiplayerContract` / `multiplayer({ world, authorize })` /
  `multiplayerClient`, with `mp.worlds.get/list/delete` for instances.
- **Smaller calls kept:** `at(id)` via the world's `entity` + `lerp`; a second `send` in one tick
  supersedes the first (`SUPERSEDED`); prediction runs the whole `onTick` locally.
- **World id on Cloudflare: the kit is pinned to its object's own name.** `multiplayer({ world, authorize,
  onlyWorld })`. Any `mpJoin` naming another world is refused with `WRONG_WORLD`. The name
  `onlyWorld` says what it does at the call site (this kit serves only that world), where `pin` or
  `only` would need a comment. It is **required** and typed `string | null`: Node passes `null` to host
  many worlds, and a Worker passes `ctx.id.name`. Because that is `string | undefined`, it does not
  compile until the host handles the missing name. `arena.worker.ts` throws if it's missing.
  `routeToNode` reaches the object with `getByName`, and Cloudflare documents `ctx.id.name` as set
  inside the object for `getByName`/`idFromName` (undefined for `idFromString`, `newUniqueId`, and names
  over 1,024 bytes). The Worker forwards only `/ws`, names the object from `?world=`, and answers 400
  without it.

  ```ts
  export class WorldNode extends createDurableNode((ctx, _env: Env, base) => {
    const name = ctx.id.name
    if (name === undefined) throw new Error('WorldNode must be reached by name (getByName / idFromName)')
    const collections = cloudflareCollections(ctx.storage, contract.collections)
    const authKit = auth({ contract, collections, defaultRoles: ['user'] })
    const mp = multiplayer({ world: arena, onlyWorld: name, authorize })
    return createSuperLineServer(contract, { ...base, collections,
      authenticate: authKit.authenticate, identify: authKit.identify, plugins: [authKit.plugin, mp.plugin] })
  }) {}
  ```

  On Cloudflare **one socket reaches one world**: `?world=` lives in the URL that plugin-auth's `connect`
  builds, so changing worlds means a new socket. Either `connect` reads a mutable world variable and
  the host calls `auth.reauthenticate()`, or the host builds one `authClient` per world.

## To verify in the build

- Whether `ctx.id.name` is still populated when the object is woken from hibernation by a WebSocket
  message rather than a `fetch`. If not, the name has to be persisted (for example in
  `ctx.storage`) on the first `fetch` and read back on wake, because `createDurableNode`'s factory
  reruns on every wake.

## What made the sketch awkward

1. **Standard Schemas don't compose.** `mpCommand.input` has to wrap the world's command schema in an
   envelope `{world, seq, command}`, and `mp.state` has to wrap its state schema. `z.object` can't embed
   an arbitrary Standard Schema, and core ships no combinator, so the real package needs a small envelope
   validator, like plugin-chat's `hostSchema()`. The declarations hide this behind `Schema<…>`.
2. **`mpWorlds.state` is `unknown`.** It lands in a JSON column whatever the world is, so the row schema
   doesn't validate the state's shape.
3. **A plugin's `ctx` is `unknown`.** A typed `ctx` in `authorize` is an unchecked type parameter, as
   in plugin-peer.
4. **`multiplayerClient` can't prove that the client's contract contains the fragment.** plugin-peer
   has the same gap.
5. **Nothing checks that state is plain JSON.** `defineWorld` should check at runtime that
   `initialState()` survives a JSON round trip.
6. **plugin-auth, for this pairing:**
   - `authClient`'s `connect` receives `role: string`, and `examples/cloudflare/src/web.ts:15` casts it
     (`role as 'user'`). The sketch narrows instead (`role === 'guest' ? 'guest' : 'user'`), which
     compiles because `authContract()` adds the `guest` role.
   - `AuthClient<C, R>` types the guest client with the signed-in role, so a guest's client type
     claims a surface it lacks. That's harmless here only because the multiplayer requests sit in
     `shared`.
   - plugin-auth has no "client replaced" signal. The host detects a replacement by comparing
     `auth.client` identity inside `subscribe`, and the old client is already closed by then.
   - `signOut()` doesn't know about the world. A host that forgets `world.leave()` first leaves a
     dropped seat for 30 s.
   - `AuthContext` has no slot for host data, so a host field in `ctx` takes the `authenticate.after`
     hook. The `onlyWorld` decision no longer needs one.
