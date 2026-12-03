# example: game-arena-better-auth

The [`game-arena`](../game-arena) game with a different login. The arena signs players in with super-line's own
auth plugin. This copy uses [Better Auth](https://better-auth.com) instead, so it shows how to put a world behind an
auth library you already use. The game, the netcode, the profiling card and the simulated delay are unchanged.

- **Better Auth** handles accounts: email and password only, stored in Cloudflare D1 (Cloudflare's SQLite
  database, bound to the Worker as `DB`).
- **Hono** (a small web framework) serves Better Auth's routes and the socket route from one Worker.
- **`@super-line/plugin-multiplayer`** runs the world, one Durable Object per world, as in the arena.
- **`@super-line/plugin-chat`** gives each world a chat channel, stored in the same Durable Object.
- **PlayCanvas** draws it.

## Run it locally

From the repo root, once:

```bash
pnpm install
```

Then, from this directory:

```bash
cp .dev.vars.example .dev.vars   # holds BETTER_AUTH_SECRET for wrangler dev
pnpm dev                         # vite build, apply the D1 migration locally, wrangler dev
```

`pnpm dev` builds the page, runs `wrangler d1 migrations apply DB --local` and starts `wrangler dev`. Open the URL it
prints, sign up, and move with WASD or the arrow keys. `?world=<name>` picks a world (the default is `lobby`).
`?delay=150&jitter=20` simulates network delay, as in the arena.

For a second player, use a private window or another browser. Tabs of one browser share the session cookie, so a
second tab is the same player and takes the first tab's seat.

## In-game chat

Press **Enter** to open the chat box at the bottom left, type, and press **Enter** to send. **Esc** goes back to the
game; while the box has focus, the movement keys type letters instead of moving you. Everyone in the same world sees
the same chat, and it is kept with the world, so a reload shows the last 50 messages.

plugin-chat normally sits beside plugin-auth, which provides the `users` and `userPresence` collections it reads.
This example has no plugin-auth, so:

- **`src/contract.ts`** declares `users` and `userPresence` itself, with the schemas plugin-auth exports, next to
  `chatContract()`. Messages are 1 to 280 characters.
- **`src/worker.ts`** writes the player's `users` row (Better Auth's user id and name) when the socket connects, and
  adds the player to the world's one channel. Chat lets only members read and send, so this happens before the
  connection opens. The world creates its channel the first time someone connects.
- The world opens `users` and `userPresence` for reading, so names show in the chat. Nothing writes presence: the
  game already shows who is in the world.



- **Patch frames** (`frames: 'patch'`): each frame carries only what changed since the last one. The walls are part
  of the state but never move, so they cost nothing after the join. Compare the profiling card's frame size with
  `pnpm dev --var FRAMES:whole`, which sends the whole state every frame. Cloudflare compresses frames for clients
  that offer `permessage-deflate`; the card's frame size is measured before compression.
- **Seeding a world** (`initialState: (world) => …`): a new world gets its own walls, placed from its name. Open
  `?world=other` to see a different arena; the same name always gives the same one.
- **Trusted changes** (`worlds.run`): open the page with `?operator=dev` and press **New layout**. The server swaps
  the walls with no player as the sender, and the next tick pushes anyone caught inside a wall out of it.
- **Removing a seat** (`worlds.removeSeat`): with a second player in the same world (a private window) and
  `?operator=dev` on your page, press **Remove** next to them. Their page shows the operator's reason and keeps its
  connection.

The operator key is the `OPERATOR_KEY` var in `wrangler.jsonc` (`dev` locally); a wrong key is `FORBIDDEN`. Change
it before deploying.

## Deploy

Deploying is not scripted. From this directory:

```bash
wrangler d1 create game-arena-better-auth   # prints the database id
# paste that id into wrangler.jsonc; it ships with a placeholder
wrangler secret put BETTER_AUTH_SECRET
wrangler d1 migrations apply DB --remote
wrangler deploy
```

## How it fits together

One Worker serves one origin, so the session cookie set by `/api/auth/*` is sent with the socket request too.

- **`/api/auth/*`** goes to Better Auth.
- **`/ws?world=<name>`** goes to the Durable Object named after the world, after a session check.
- **Everything else** is the built page, served from `./dist` as static assets.

The session is checked once, when the socket connects. The Worker calls `auth.api.getSession` with the request's
cookie:

- **With a session**, the Worker removes any `x-arena-user-id` and `x-arena-user-name` headers the client sent,
  sets them itself from the session, and forwards the request to the world. The world trusts these headers because
  only the Worker can reach a Durable Object.
- **Without a session**, the Worker accepts the upgrade and closes the socket with code 4401. The world never wakes,
  and the super-line client treats 4401 as a refusal and stops retrying.

The world has no auth code and no database access. `authenticate` reads the two headers. `identify` returns the user
id, which becomes the principal (the identity a seat belongs to). The multiplayer plugin's `authorize` takes the
display name from the connection.

The page uses Better Auth's browser client (`createAuthClient` from `better-auth/client`) for the form. It creates
the super-line client only while a session exists, and drops it on sign-out.

## What changed from game-arena

Three files are rewritten. The rest of `src/` is copied as is.

- **`src/contract.ts`** has the game's fragment, the chat fragment, the two collections chat reads and the two
  operator requests. Without plugin-auth there is no auth fragment and no guest role.
- **`src/worker.ts`** gains the Hono app, Better Auth on D1 and the session check on `/ws`. The world loses
  plugin-auth and its collections: it reads identity from the two headers. It also mounts plugin-chat.
- **`src/main.ts`** signs in with Better Auth's client instead of plugin-auth's, connects only after sign-in, and
  draws the chat box.

New files: `migrations/0001_better_auth.sql` (Better Auth's tables), `.dev.vars.example` and the D1 binding in
`wrangler.jsonc`.

Left out compared with the arena: the bot runner (`bench/`) and the tests.

## Things to know

- **Accounts are global.** One account in D1 works in every world. The arena keeps accounts per world, in each
  world's Durable Object.
- **The session is checked only at connect.** A session revoked elsewhere, or one that expires, keeps its open
  socket. The next reconnect is refused with 4401.
- **Worlds saved before the walls joined the state** fail to load: the join fails with `STATE_INVALID` because the
  saved row no longer fits the state schema. Delete the local state with `rm -rf .wrangler/state` (this also
  deletes the local D1 accounts; `pnpm dev` re-applies the migration) and sign up again.
- **The schema is a committed SQL migration.** Better Auth's D1 docs show an endpoint that migrates the schema on
  request. An unprotected schema endpoint is a poor thing to copy from an example, so this one applies the migration
  with `wrangler d1 migrations apply`.
