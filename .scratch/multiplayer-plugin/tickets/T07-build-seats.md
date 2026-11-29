---
id: T07
title: Build seats: grace period, newest connection wins, resume
labels: [wayfinder:task]
status: closed
closed: 2026-11-29
assignee: opus subagent 2026-11-29 (T07)
blocked-by: [T05]
---

## Question

Make a seat belong to the principal: a dropped connection starts the grace period (default 30 s) and the game hears `onLeave` only when it expires; a reconnect inside it resumes the same player and receives the current state; a second connection for the same principal takes the seat; the older one is told `mp.closed { reason: 'replaced' }` and its socket stays open (closing it would make the client reconnect and re-join, so two tabs would trade the seat forever), and the client wrapper does not re-join after `replaced`. A host without `identify` gets per-connection seats, with no resume.

Test-first with fake timers.

## Done when

Tests pass for each of those cases, including the replaced connection staying open and not re-joining.

## Resolution

Built in `packages/plugin-multiplayer/src/server.ts` (no `index.ts` change). Kit option `seatGraceMs` (default
30 000, `0` leaves at once). A `Seat` is `{ profile, conn?, grace? }`; away = `conn` undefined, still in
`w.seats`, so it counts toward `maxPlayers` and keeps the clock running (`vacate` stops it only when the map
empties). `dropConn` (on `onDisconnect`, current connection only) puts the seat away, starts the grace timer
that calls `vacate()`, and emits `mp.seat dropped`. `joinAgain` (formerly the `CONFLICT` branch) handles
resume and takeover alike: `mp.closed replaced` to the previous connection + room remove (socket untouched),
clear the timer, bind and add the new connection, `mp.seat resumed`, return the current frame; no `authorize`,
no `onJoin`. Without `identify` the principal is the connection id, so a reconnect is a fresh seat.

Tests: `test/seats.test.ts`, 9 (plan T07 list 1–4, 6–9, plus "closing the replaced connection does not put the
seat away"); kernel test "frees the seat…" now passes `seatGraceMs: 0`. `pnpm test:fast plugin-multiplayer`
61/61 green on Node 24 (includes T09's client tests); `pnpm typecheck` clean; `pnpm lint` 0 warnings/errors.

Deviations: the plan's "As built → T07".

For later tickets:
- T08: save the seat table as `[...w.seats].map(([player, s]) => ({ player, profile: s.profile }))`; grace expiry
  goes through `vacate`, so saving there covers it. A wake rebuild sets `conn` for seats with a connection in
  the room and starts `grace` (`setTimeout(() => vacate(...), graceMs)`) for the rest.
- T09: the server sends `mp.closed { reason: 'replaced' }` and leaves the socket open; the wrapper must not
  re-join after it (plan test 5 is the client half).
- T11: the grace timer is in memory, like the clock; it is lost on hibernation and restarted by the rebuild.
