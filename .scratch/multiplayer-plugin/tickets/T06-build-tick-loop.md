---
id: T06
title: Build the tick loop and the send rate
labels: [wayfinder:task]
status: closed
closed: 2026-11-29
assignee: opus subagent 2026-11-29 (T06)
blocked-by: [T05]
---

## Question

Add the optional tick: a fixed-clock timer loop that calls `onTick` at the game's tick rate, runs only while someone is seated, catches up a bounded number of overdue ticks, and sends state at the send rate (which may be lower than the tick rate). A game with no tick rate must start no timer at all.

Test-first with fake timers.

## Done when

Tests pass for: ticks advance at the set rate, no timer exists with nobody seated or with no tick rate, sends happen at the send rate, a slow tick is caught up to the bound and no further, a throwing `onTick` does not kill the world.

## Resolution

Built in `packages/plugin-multiplayer/src/server.ts` (no `index.ts` change: `StateFrame` and `mpClock` already
typed `ms?`/`epoch?`). A `World` gains `clock?: { at, tick, epoch, timer }`. `startClock` on a join when the world
ticks and has no clock; `wake` runs `floor((now − at)/period + 1e-6) − (tick − clockTick)` due ticks, at most 5,
and on more resets `at`/`tick` and takes a new epoch (16 random bytes, base64url); it sends when
`floor(tick·sendRate/tickRate)` moved, then re-arms. `stopClock` (from `vacate` when the seats empty) clears the
timer and sends the final frame without `ms`/`epoch`. `frameOf` and `mpClock` share `reading(w)`. Join, leave and
applied commands send a frame only in a world with no tick. `onTick` throws are logged with `{ world, tick }`.

Tests: `test/tick.test.ts`, 12, covering the plan's T06 list 1–8 plus the no-tick gating and send-on-rate for
commands and joins. Each assertion was mutation-checked against the implementation. `pnpm test:fast
plugin-multiplayer` (tick + kernel: 32) green on Node 24; `pnpm lint` 0 errors; `pnpm typecheck` errors only in
T09's in-progress `test/client.test.ts`.

Deviations: the plan's "As built → T06".

For later tickets:
- T07: `vacate` stops the clock when `w.seats.size === 0`; away seats must stay in `seats` (or the check must
  count them) so an away-only world keeps ticking; stop it when the grace empties the world.
- T08: save on the tick count inside `wake`; flush on `stopClock`. A wake rebuild calls `startClock` from the
  saved tick and then `sendFrame` once.
- T10: the epoch changes on every loop start and every dropped catch-up; frames carry `ms` only while ticking.
