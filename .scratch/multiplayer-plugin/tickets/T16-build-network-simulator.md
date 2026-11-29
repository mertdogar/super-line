---
id: T16
title: Build simulated network delay in game-arena
labels: [wayfinder:task]
status: closed
closed: 2026-11-29
assignee: opus subagent 2026-11-29 (T16)
blocked-by: []
---

## Question

Give the example a way to add artificial delay and jitter to its own connection, so the netcode and the profiling numbers can be judged on localhost: a wrapper around the client transport that delays frames in both directions while keeping their order, with presets (0, 50, 150, 300 ms one way) and a jitter amount, switchable at runtime from a small control and from a URL parameter (so the bot runner and screenshots can set it). It lives in the example, not in the plugin.

Unit-test the wrapper's ordering and delay with fake timers. Check against the real client transport interface in `@super-line/core` before writing it.

## Done when

Switching the preset visibly changes the round trip the client measures, frames never reorder, a reconnect still works with delay on, and the tests pass.

## Resolution

**Built** in `examples/game-arena` only (no package change):
- `src/netsim.ts` (no DOM): `delayedTransport(inner, { setting, random? })` wraps any `ClientTransport`; one ordered
  queue per direction, each frame due at `max(previous due, now + delayMs + random()·jitterMs)`, so frames never
  overtake; `setting()` is read per frame, so a change applies from the next frame without reordering those in flight;
  0 delay with an empty queue passes through synchronously. Open, messages and a server close travel the inbound
  queue in order; `writable` is false until the delayed open is delivered; client `close()`/`terminate()` drop both
  queues and ignore later inbound frames; each `connect` (a reconnect) gets fresh queues. Also `PRESETS`
  (0/50/150/300), `netSimFromQuery(search)` (`?delay=<ms>&jitter=<ms>`, junk → 0), and the page's setting:
  `getNetSim()`, `setNetSim(s)`, `onNetSim(cb) → unsubscribe`.
- `src/main.ts` + `index.html`: initial setting from the URL, the WS transport wrapped with `setting: getNetSim`, a
  small "network delay" `<select>` bottom-right (blurs after a change so arrow keys stay with the game; jitter shown
  in its tooltip; keeps `?delay=` in the URL via `replaceState`). README section added.
- `test/netsim.test.ts`: 9 tests with fake timers and an injected random source (delay both ways, jitter bounds +
  no overtaking with worked expected times, runtime change, writable-after-open, close drops in-flight, server close
  after earlier frames, reconnect, query parse, subscribe/unsubscribe).

**Verified by running** (Node 24, `wrangler dev` on :8787, stopped afterwards; script kept at
`assets/game-arena-netsim-check.ts`, timing the plugin's own `mpClock` request, 8 samples each): median round trip
1.3 ms at 0, 107.6 at 50, 308.7 at 150, 605.1 at 300; at 150 + 50 jitter median 393 (340–434), 0 frames out of tick
order over 186 ticks. Reconnect with 150 ms on: the client re-joined, frames resumed, round trip 309 ms. In Chrome:
`?delay=150&jitter=20` preselects 150, sign-up and join work under delay, switching to 300 updates the URL and
releases focus.

**Found:** the WebSocket client transport's `terminate()` is a graceful `ws.close()`; under Node against workerd the
close event takes about 40 s, at delay 0 too, so a keepalive-reaped connection reconnects slowly. Not the wrapper's
doing; worth knowing for T17.

**Not verified:** a person playing under delay (feel); the browser round trip numerically (the client handle
exposes no round trip — T15 reads it from `world.stats()`).

Checks: `pnpm test:fast game-arena` 27/27, `pnpm typecheck` 0, example `typecheck` 0, `pnpm lint` 0/0.
