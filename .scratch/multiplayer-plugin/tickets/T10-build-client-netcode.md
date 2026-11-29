---
id: T10
title: Build client prediction and interpolation
labels: [wayfinder:task]
status: closed
closed: 2026-11-29
assignee: opus subagent 2026-11-29 (T10)
blocked-by: [T02,T06,T09]
---

## Question

Add the two hard client parts, from the netcode findings: `predicted` — the latest server state with the player's unconfirmed commands and the game's own functions re-applied — and `at(id)` — other entities drawn slightly in the past from a snapshot buffer, never moving backwards, with capped extrapolation. Neither may import a rendering engine.

Test-first with a scripted server and fake time.

## Done when

Tests pass for: own input visible before the server confirms it, a server correction replaces the prediction without a visible jump beyond the error, a rejected command disappears from the prediction, interpolated positions are continuous across late and missing frames, the buffer resets when the tick goes backwards.

## Resolution

Built `world.predicted` and `world.at(id)` in `packages/plugin-multiplayer/src/client.ts`, from two engine-free
units: `src/client/predict.ts` (`Predictor`: replace-and-reapply on `structuredClone`, each pending `onCommand` on
its own copy, `predict ?? onTick` run from `max(frame.tick, now − mostBehind)` to `now + lead`, lead = median of the
last 7 samples clamped `[1, 2·tickRate]` from commands sent and shown on one link, memoised) and
`src/client/buffered.ts` (`BufferedInterpolator` over whole states by tick through `entity` + `lerp`; `Glide` for the
own entity). Both carry Tickflare's MIT header; `THIRD_PARTY_NOTICES.md` lists them.

Tests: `test/predict.test.ts` (14) and `test/interpolate.test.ts` (7) cover every done-when item and the plan's
T10 list 1–9. Deviations are under "As built → T10" in the plan.

For drawing at 30 ticks / 10 sends, each render frame: read `world.at(world.seat)` for yourself and `world.at(id)`
for every other entity (ball, other players); read `world.predicted` only for non-entity UI. `ticksPerSend = 3`;
others are drawn `lateness + 4 + 2·jitter` ticks behind (≈ 133 ms + one-way latency); extrapolation cap 5 ticks; own
glide 33 ms; `mostBehind = 8` ticks.
