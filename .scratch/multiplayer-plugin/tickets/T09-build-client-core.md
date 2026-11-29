---
id: T09
title: Build the client: join, send, state and the clock ping
labels: [wayfinder:task]
status: closed
assignee: opus subagent 2026-11-29 (T09)
blocked-by: [T05]
closed: 2026-11-29
---

## Question

Build `@super-line/plugin-multiplayer/client` as a wrapper over one connected client: join a world, send typed commands that resolve applied or reject with the reason, expose the latest server state and lifecycle events, leave. Add the ping request that estimates the server clock and doubles as the keep-awake message (about every 20 s), and the server stamp it needs.

Test-first over loopback.

## Done when

Tests pass for: join returns the current state, a command resolves or rejects, state events arrive in order, the clock estimate converges under a simulated delay, the ping is sent on its interval and stops on leave. Host code needs no casts.

## Resolution

Built `@super-line/plugin-multiplayer/client`: `multiplayerClient(client, fragment, { clockEveryMs? })` → `join(world)`
(same handle on a repeat join) and `close()`. The `World` handle has `id`, `seat`, `tickRate`, `sendRate`,
`maxPlayers`, `tick`, `state`, `closed`, `serverTick()`, `send`, `on` (`frame`, `message`, `seat`, `rejected`,
`closed`) and `leave()`. A ticking world coalesces sends to one per tick (`SUPERSEDED`); a world with no tick sends
at once. It pings `mpClock` every 5 s only while seated in a ticking world and connected, one in flight at a time.
It re-joins on `client.onReconnect` and never after `mp.closed`. `src/client/clock.ts` is the Tickflare
`ServerClock` port (string epochs, `tick < base` restarts), with the MIT notice in its header and in
`THIRD_PARTY_NOTICES.md` (text checked against Tickflare's LICENSE at `2dc0fa0`). Packaging: `/client` export,
optional client peer `>=0.18.2 <1.0.0`, tsup entry, root aliases.

Results on Node 24: `pnpm test:fast plugin-multiplayer`: 5 files, 61 tests pass (client 14, clock 6, plus T05/T06/
T07 suites). `pnpm typecheck` exits 0, `pnpm lint` reports 0 warnings and 0 errors, `check-manifest` is clean, and
the package build emits `dist/client.*`. Deviations: see the plan's "As built → T09".

For T10: the handle closure in `open()` keeps `pending` (`{ seq, command }`). An entry leaves it on
`acks[seat] >= seq`, on `applied: false`, or when the request fails, and never on `applied: true`. `handle.frame(f)` is
the per-frame hook where the interpolator buffer goes. `clock` is the one `ServerClock` for prediction and
interpolation. Read `fragment.world` there for `onCommand`, `predict`/`onTick`, `entity` and `lerp`.
