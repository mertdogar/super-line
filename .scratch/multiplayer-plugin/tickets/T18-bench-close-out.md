---
id: T18
title: Close out benchmarking: baseline numbers, docs, full checks
labels: [wayfinder:task]
status: closed
closed: 2026-11-29
assignee: opus subagent 2026-11-29 (T18)
blocked-by: [T15,T17]
---

## Question

Run the bot runner locally at 10, 50 and 100 players (and at 10 with 150 ms simulated delay), record the numbers as the local baseline in the plan's "As built" and in this ticket, say plainly what a local run does and does not show about real Cloudflare, update both READMEs and CLAUDE.md, and run every check (`pnpm typecheck`, `pnpm lint`, `pnpm build`, all three test lanes on Node 24). Then ask the user whether to commit.

## Done when

The baseline table exists, all checks are green, and the commit breakdown is proposed.

## Resolution

**DONE, except the baseline**, which could not be taken on a quiet machine (2026-11-29).

**`correction` fix** (`packages/plugin-multiplayer/src/client.ts`, `src/client/predict.ts`): a frame arriving no longer
runs prediction. It keeps the predictor's last prediction if it was made from the previous frame (`Predictor.made`
getter, no work); the first `stats()` read after the frame compares it with the prediction from the new frame, which
the render path reuses. No predictor read between frames → nothing computed, `correction` keeps its last value.
Red-first test in `test/stats.test.ts`: `onTick`/`onCommand` runs while 5 frames arrive and nothing reads → 0 (was
45). `WorldServerStats` exported from `/client`; game-arena imports it from there. Bench dropped its
`entity: undefined` workaround — 100 bots on the real arena definition now cost 27% of a core.

**Checks** (Node 24.18.0): `pnpm typecheck` 0 · `pnpm lint` 0/0 · `pnpm build` ok · `pnpm test:fast` 1162/1162
(load 44→36) · `pnpm test:workers` 108/108 (load 35) · `pnpm test:integration` 172 passed / 6 skipped (load 33→26,
Docker up) · `check-manifest` clean · example `typecheck` 0. After a later type-only refactor, typecheck, lint,
example typecheck and the package + example fast-lane tests (153) re-ran green.

**Numbers — under load, not a baseline** (load 73–94 during the runs; never under 11.6 in a 10-minute wait).
Reports in `assets/bench-{10,50,100,10-delay150}.json`.

| players | delay | load | result | rtt p50/p95 ms | fps (min) | frame B | tick mean/max ms | ticks/s mean/min | dropped | runner CPU |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 10 | 0 | 94.3 | FAIL | 24.1 / 83.3 | 10.0 (10.0) | 2 170 | 0.14 / 35 | 30.0 / 28.7 | 1 | 3% |
| 50 | 0 | 89.0 | FAIL | 25.1 / 145.9 | 9.7 (9.6) | 9 535 | 0.35 / 55 | 29.6 / 27.5 | 10 | 13% |
| 100 | 0 | 91.6 | FAIL | 23.4 / 111.7 | 9.9 (9.9) | 18 722 | 0.36 / 10 | 29.9 / 27.9 | 2 | 27% |
| 10 | 150 | 73.5 | OK | 324.3 / 345.4 | 10.0 (10.0) | 2 205 | 0.07 / 7 | 30.0 / 29.3 | 0 | 3% |

Failures are single stalled ticks only (dropped catch-up ticks), indistinguishable from descheduling at load ~90.
Commands for the real baseline are in the plan's As built under T18.

**Docs**: plugin README (Stats: what `correction` costs, its row, `/client` exports), game-arena README (bench: bots
no longer skip `entity`; read the load; Workers tick 0), CLAUDE.md (Layout note + multiplayer paragraph: `stats`,
`clockEveryMs`, card, netsim, bench, the laptop/load, 40 s close and Workers-0 gotchas), plan As built T18.

**Review**: no debug code (bench's `console.log` is its output); `Meter` in `server.ts` now derives from
`WorldServerStats` instead of repeating its fields. Left as is: the server's frame-size second encode copying the event
envelope (recorded under T14). Untracked scratch assets kept: `bench-*.json`, `profiler-*.jpg`,
`game-arena-netsim-check.ts`, `game-arena-*.jpg`, `game-arena-smoke.ts`.
