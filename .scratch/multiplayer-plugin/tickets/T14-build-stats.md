---
id: T14
title: Build stats in the plugin: client numbers and server numbers
labels: [wayfinder:task]
status: closed
closed: 2026-11-29
assignee: opus subagent 2026-11-29 (T14)
blocked-by: []
---

## Question

Expose what the plugin already measures, and measure what it does not.

- **Client:** `world.stats()` on the world handle, cheap enough to call every render frame, returning plain numbers: round trip, server-clock offset quality, render delay behind the clock (ticks and ms), frame lateness and jitter, prediction lead, frames received per second, last frame size in bytes, time since the last frame, pending (unconfirmed) commands, commands sent / applied / rejected / superseded, and corrections (how far the predicted own entity moved when a server frame replaced the prediction, where the definition's `entity` makes that measurable). Most values already live in `src/client/clock.ts`, `buffered.ts` and `predict.ts`.
- **Server:** when the host turns on a `stats` option on `multiplayer(...)`, each world records tick duration (last, mean, max over a window), achieved tick rate, catch-up ticks dropped, frame size in bytes, frames sent, seats seated and away, and save duration; the numbers ride in the `mpClock` response (no new message, no new timer) and are also readable through `mp.worlds`. With the option off nothing is measured and the response is unchanged.
- **Ping interval:** the client's existing `clockEveryMs` option must allow a host to ping about once a second so server numbers refresh quickly.

Test-first in the fast lane. Keep the public shape small and typed; no casts in host code. Record deviations in the plan's "As built" under T14.

## Done when

Tests pass for both halves (stats off: no measuring and an unchanged ping response; stats on: numbers present and plausible under a scripted world), `pnpm typecheck` and `pnpm lint` are green, and the README documents `stats()` and the `stats` option.

## Resolution

**BUILT** (2026-11-29). `world.stats()` returns `WorldStats` (plain numbers: `rttMs`, `clockErrorMs`, `renderDelayTicks`/`renderDelayMs`, `latenessMs`, `jitterMs`, `predictionLeadTicks`, `framesPerSecond`, `frameBytes`, `msSinceFrame`, `pendingCommands`, `commandsSent`/`Applied`/`Rejected`/`Superseded`, `correction`, `server`). `multiplayer({ stats: true })` measures each world into `WorldServerStats` (`tickMsLast`/`Mean`/`Max`, `ticksPerSecond`, `ticksDropped`, `frameBytes`, `framesSent`, `seated`, `away`, `saveMs`), carried as `stats` on the `mpClock` reply (`ClockReading`) and on `worlds.get`/`list`; off by default, and off means nothing measured and the reply is `{ tick, ms, epoch }` (tested). `clockEveryMs: 1000` works unchanged.

Tests: `test/stats.test.ts` (6), `test/server-stats.test.ts` (5); package 117/117, workers-lane multiplayer 5/5, `pnpm typecheck` clean, lint 0 errors (the one warning is in the T16 agent's `examples/game-arena/src/netsim.ts`), manifest check clean.

Deviations (in the plan's As built under T14): the server's frame size is a second serializer encode of the `{ t: 'evt', e: 'mp.state', d }` envelope (matches the client tap's bytes, but copies the envelope shape); the client's is a lazy JSON re-encode (JSON size, not wire size, under a custom serializer); windows are the last completed second of `Date.now()`; tick duration excludes the frame send; `clockErrorMs` added as the clock-quality number. Deployed Workers read tick (and likely save) durations as 0 because timers advance only on I/O; `wrangler dev` measures normally. README documents both halves.
