---
id: T12
title: Build examples/game-arena with plugin-auth and PlayCanvas
labels: [wayfinder:task]
status: closed
assignee: opus subagent 2026-11-29 (T12)
blocked-by: [T01,T10,T11]
closed: 2026-11-29
---

## Question

Build the example: a Worker that forwards only the socket path to one Durable Object per world; the node runs plugin-auth (stable `nodeKey`, its collections) and the multiplayer plugin with `authorize` = signed-in users only; the game is shared TypeScript — round characters, walls, character-to-character collision and one pushable ball, ticking 30/s and sending 10/s. The browser half is Vite + PlayCanvas: a sign-up/sign-in form (the auth plugin's plain client), then the arena with the account name above each character, own player from `predicted`, everyone else and the ball from `at(id)`.

Check by running it: `wrangler dev`, two browser windows signed in as different users, then the same user in a second tab taking over the seat. No deploy.

## Done when

Two players see each other move smoothly and push the ball, a guest cannot join, a reload resumes the same character inside the grace period, and the example's own `typecheck` passes.

## Resolution

**Built** `examples/game-arena` (private, not committed): `src/world.ts` (shared game: 32×18 m arena, 7 rectangular
walls, round characters r 0.6, ball r 0.45; circle–rect push-out, circle–circle separation, a kick along the contact
normal, wall bounce 0.8, friction 0.97/tick; 30 ticks/s, 10 sends/s, 10 players; movement never reads `ctx.players`
or `ctx.profile`), `src/contract.ts`, `src/worker.ts` (routes only `/ws?world=` via `routeToNode`; `WorldNode` =
plugin-auth + multiplayer on `cloudflareCollections`, `onlyWorld: ctx.id.name`, `authorize` = signed-in, not deleted,
profile = account `displayName`; no alarm, no stored name), `src/main.ts` (plain `authClient` with per-tab
`sessionStorage` token, a fresh `multiplayerClient` on every `auth.client` change, `leave()` before `signOut()`,
"replaced" notice), `src/scene.ts` (PlayCanvas 2.24.3, `AppBase` bootstrap from T01, DOM name tags), `index.html`,
`README.md`, `test/world.test.ts` (18 tests), configs mirroring `examples/cloudflare` + `peer-controller` (Vite aliases
to package sources, `tsconfig.json` browser + `tsconfig.worker.json`).

Root config: `tsconfig.json` excludes `examples/game-arena/src/worker.ts`; root `typecheck` runs
`examples/game-arena/tsconfig.worker.json`; `vitest.config.ts` fast-lane `include` adds
`examples/game-arena/test/**/*.test.ts` (no other example's tests run in a lane; this was the smallest way to run them).

**Plugin changes: none.** Nothing blocked the example.

**Verified (Node 24, `wrangler dev` on :8799, stopped afterwards):**
- Headless (`assets/game-arena-smoke.ts`, copy into `examples/game-arena/` to rerun): guest `mpJoin` → `FORBIDDEN`;
  two signed-up users see each other by account name; 30+ frames of the other moving; ball moved after both walked
  into it; same ball on both; reload (same token, new connection) after 1.5 s resumed the same seat at the same spot;
  a third connection of the same user took the seat and the second heard `closed: replaced`. All PASS.
- Browser (Chrome, three tabs, keys as synthetic `KeyboardEvent`s): **screen up is world −Z** — the wall at game y 4–9
  renders in the upper half and S moves the character down; both Ada and Bo pushed the ball; Ada stopped against Bo
  (character collision); reload resumed Ada at the identical pixel; a guest tab shows the form and joins nothing; the
  same user signing in from a third tab made the first show the replaced notice; sign-out removed Ada for Bo at once.
  Smoothness of a remote player (headless "Cy" walking up/down, sampled every rAF in Ada's tab): 120 fps, median
  3.06 px/frame vs 3.5 px expected, p95 3.46, max 3.94 — no jumps. Screenshots: `assets/game-arena-*.jpg`.
- `pnpm typecheck` exit 0; `pnpm lint` 0/0; `pnpm test:fast` 106 files / 1133 tests; example `pnpm typecheck` clean.

**Not verified:** real key presses by a person; own-player feel under latency (local only; own-player smoothness not
measured numerically); grace expiry (30 s) in the browser; two windows side by side (background tabs throttle rAF, so
a hidden tab sends no input); real Cloudflare; `pnpm test:integration` / `test:workers` not rerun (no package change).

**What the example showed about the API that should change before publishing:**
1. **Accounts are per world** when plugin-auth lives in the world's Durable Object: an account made in `lobby` does
   not exist in `cellar`. A real game wants one identity store and worlds that accept a server-minted assertion
   (`?jwt=`); the guide should show that pattern, or the example should.
2. **No list of entities to draw.** The host walks `world.state.players` for ids and names, then asks `world.at(id)`;
   `at` is a few ticks behind `state`, so a joiner shows up a little late and a leaver vanishes a little early. A
   `world.entities()` (ids present in the interpolated moment) would make that exact.
3. **Entity ids share one namespace** with player ids (`'ball'` vs user ids); fine with UUIDs, worth one line in the docs.
4. **After `replaced`, recovering needs a reload** (or a fresh wrapper): the handle is closed for good; a
   `world.reclaim()` or documenting `mp.join(id)` again as the takeover-back would help.
5. **The host tracks "last input sent"** to avoid a command per frame; the one-per-tick coalescing is right, but a
   send-on-change helper (or a doc recipe) is what every game will write.
6. `authorize` needs `authKit.users.get` for a display name because plugin-auth's `AuthContext` carries none; fine,
   but the pairing recipe should show it.
7. Host code needed no casts for the multiplayer types (only `role as 'user'` from the auth pattern) — the typing held.
