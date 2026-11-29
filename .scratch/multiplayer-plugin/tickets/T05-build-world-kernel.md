---
id: T05
title: Build the world kernel on loopback: join, command, reject, send
labels: [wayfinder:task]
status: closed
closed: 2026-11-29
assignee: opus subagent 2026-11-29 (T05)
blocked-by: [T04]
---

## Question

Create `packages/plugin-multiplayer` (private; peers on core/server with hand-written ranges; `.` contract and `/server`) and build the kernel without a tick: the contract fragment, `authorize` with deny-by-default, the player limit, `onJoin` / `onLeave` / `onCommand`, a rejected command leaving state untouched, and the whole-state send to everyone seated after each applied command.

Test-first in the fast lane over the loopback transport. Seats here are connection-bound; the grace period is the seats ticket.

## Done when

Fast-lane tests pass for: join denied without `authorize`, join refused when full, command applied and broadcast, command rejected with state unchanged and the reason returned, leave. `pnpm typecheck` and `pnpm lint` are green.

## Resolution

Built `packages/plugin-multiplayer` (private, ESM, tsup; peers core `>=0.24.0 <1.0.0` + server `>=0.25.0 <1.0.0`
optional, `workspace:^` dev mirrors; deps zod + @logtape/logtape). Files: `src/index.ts` (`defineWorld` with its
TypeError checks, `reject`/`CommandRejected`, `multiplayerContract`, the fragment's four requests, four events and
server-only `mpWorlds`, types), `src/schema.ts` (local `hostSchema` copy), `src/server.ts` (`multiplayer`),
`test/kernel.test.ts`. Aliases added to `tsconfig.base.json` and `vitest.config.ts`; `pnpm-lock.yaml` updated.

Tests (20, fast lane, loopback + `memoryCollections()`): contract merge; orphan-handler guard; `FORBIDDEN` on
`false` and on a missing `authorize`; `INTERNAL` when it throws; `exists` false→true and profile reaching `onJoin`;
join response shape (rates 0, no `ms`/`epoch`); `WORLD_FULL` vs a seated re-join; `WRONG_WORLD` before `authorize`;
two independent worlds on `onlyWorld: null`; applied command → one frame per seated client with the ack; `reject`
restores state, advances the ack, drops its broadcast; plain throw → `INTERNAL`; `VALIDATION`; `NOT_SEATED`;
`send` vs `broadcast`; leave; unseated leave; drop frees the seat; `mpClock` `{ tick }` / `NOT_SEATED`;
`defineWorld` throws; no plugin timer. `pnpm typecheck`, `pnpm lint`, `check-manifest`, the package build and the
whole fast lane (97 files, 1029 tests) pass on Node 24.

Deviations: see the plan's "As built → T05".

For later tickets:
- T06: `sendFrame(w)` runs after every join/leave/applied command; gate it on "no tick" and add the loop. The
  timer assertion must use the idle-baseline technique (see As built). `contextFor` sets `tick`/`now`; add `dt`.
- T07: replace `dropConn` (in `handlers`, wired to `onDisconnect`) with away + grace, the `CONFLICT` branch in
  `joinAgain` with takeover, and rewrite the test "frees the seat when its connection closes". `vacate()` is the
  one leave path (onLeave, seat + ack removed, room remove, `mp.seat left`, frame, flush).
- T08: the world map is per kit (`worlds` in `multiplayer()`'s closure), so one kit per server. `World` holds
  `id/state/tick/seats/acks`; seats hold `{ conn, profile }`. Worlds are created in memory on the first
  authorized join (`exists` = in the map).
- T09: add `/client` to `exports`, tsup `entry`, and `@super-line/client` to the peers (optional).

