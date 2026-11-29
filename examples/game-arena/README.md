# example: game-arena

A top-down 2D arena for up to ten signed-in players: round characters walk around, bump into walls and into each
other, and push one shared ball. The server runs the game; each browser predicts its own character and draws
everyone else smoothly a moment behind.

- **`@super-line/plugin-multiplayer`** runs the world: 30 ticks a second, the whole state sent 10 times a second.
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

## How it fits together

- **`src/world.ts`** — the game, imported by both the Worker and the page: the state and command schemas, the
  walls, and the plain collision code (circle against rectangle, circle against circle, the ball's kick, bounce and
  friction). It never reads who is connected, because the browser runs the same code to predict its own moves.
- **`src/contract.ts`** — one contract with plugin-auth's fragment and the game's fragment.
- **`src/worker.ts`** — the Worker answers only `/ws?world=<name>` and sends it to the Durable Object named after the
  world; everything else is a static file or a 404. The object runs plugin-auth (users and sessions in its own
  SQLite) and the multiplayer plugin, whose `authorize` lets only signed-in users in and hands the game their
  account name. `onlyWorld` is the object's own name, so one socket only ever reaches its own world.
- **`src/main.ts`** — `authClient` for the form; after every sign-in, sign-out or reload it builds a fresh
  `multiplayerClient` on the current connection and joins. Signing out leaves the world first, so the character
  disappears at once instead of after the 30-second grace. Each frame it reads `world.at(id)` for every character
  and the ball, sends the keyboard direction whenever it changes, and shows a notice when another tab took the seat.
- **`src/scene.ts`** — the PlayCanvas side: an orthographic camera looking straight down (screen up is the arena's
  smaller y), cylinders for characters, boxes for walls, a sphere for the ball.

## Things to know

- **Accounts belong to a world.** Users and sessions live in the world's Durable Object, so an account made in
  `lobby` does not exist in `cellar`.
- **A ticking world stays in memory** while anyone is seated: under `wrangler dev` its tick timer keeps the object
  running, and each browser's clock request every 5 seconds is a real message to it as well. It saves every 5
  seconds and when someone joins or leaves, so if it is ever evicted it comes back from that save. When the last
  seat empties it stops ticking and can sleep.
- The collision tests in `test/world.test.ts` run with the repo's fast lane (`pnpm test:fast` from the root).
