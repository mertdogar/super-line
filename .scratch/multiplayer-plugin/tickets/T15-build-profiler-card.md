---
id: T15
title: Build the profiling card in game-arena
labels: [wayfinder:task]
status: closed
closed: 2026-11-29
assignee: opus subagent 2026-11-29 (T15)
blocked-by: [T14,T16]
---

## Question

The example always renders a profiling card, modelled on the user's reference: a dark, semi-transparent rounded card pinned to a corner, small light text in two columns of `label: value` pairs, a dimmer indented sub-list for breakdowns, and under the numbers a **rolling bar chart for every time-series metric** (one bar per sample, newest at the right, a dashed reference line where a budget exists, a small colour legend). It must not steal keyboard focus or block the arena.

Numbers and series, from `world.stats()` and the render loop:
- frame rate and frame time (budget lines at 60 and 30 fps);
- round trip / ping;
- render delay behind the server clock, lateness and jitter;
- prediction lead and correction size;
- frames received per second and frame size;
- server tick duration against the tick budget, achieved tick rate, dropped catch-up ticks;
- seats, pending commands, applied / rejected / superseded counts;
- the simulated-network setting currently in force.

Draw the charts on a 2D canvas (no chart library), sized for device pixel ratio, updated without allocating per frame. The server must run with `stats` on and the client must ping about once a second. Verify by running under `wrangler dev` with screenshots at 0 ms and at a simulated 150 ms.

## Done when

The card renders from page load (before sign-in it shows frame rate only), every series scrolls, the numbers move sensibly when simulated delay is switched, and the example's typecheck passes.

## Resolution

**BUILT** inside `examples/game-arena` only (no plugin change).

- `src/profiler.ts` — `createProfiler(root, netSim)` → `{ frame(appStats), setWorld(world | undefined) }`. DOM numbers in
  two columns (`Label: value`, dimmer indented sub-lines, a `Phases:` heading as in the reference), one shared 2D
  canvas sized for devicePixelRatio, a one-line legend. Pure parts exported and tested: `Ring` (Float32Array ring,
  NaN = missing → plots nothing), `budgetLevel` (within ≤1.1×, over ≤2.2×, else far over; `higherIsBetter` flips the
  ratio), `niceCeil`, `chartMax`, `barHeight`. Per frame: push frame time + CPU, read `world.stats()`, push server
  series only when the `server` object changes (≈1/s), sample the rest and the text at 4 Hz, redraw only dirty strips.
  Collapse button (`tabIndex -1`, mousedown prevented) folds to numbers only, remembered in localStorage (try/catch).
- Charts: frame time (full width, budget lines 16.7 / 33.3, CPU overlay in blue); round trip, render delay, lateness,
  jitter, prediction lead, correction, frames in (budget = send rate), frame size, since last frame (budget = send
  interval), pending commands, server tick max (budget 1000/tickRate), tick rate (budget = tick rate).
- Engine numbers come from PlayCanvas `app.stats` (`frameTime`, `fps`, `cpuUpdateTime`, `cpuRenderTime`,
  `drawCallCount`, `gpuFrameTime`; GPU profiler enabled when present) via a new `rendered` callback on `startArena`
  fired on `frameend`.
- `main.ts`: `clockEveryMs: 1000`; `setWorld` on join, on `closed` and on every rebind. `worker.ts` already had
  `stats: true` (not edited). `index.html`: card top-left, HUD moved top-right. README section added.
- `test/profiler.test.ts`: 8 tests.

**Verified** (Node 24, `wrangler dev --port 8797`, Chrome, stopped afterwards): card renders before sign-in with
engine numbers and the frame chart only (`assets/profiler-before-signin.jpg`); after sign-up all 13 charts fill and
scroll (`assets/profiler-0ms.jpg`: round trip 12 ms, render delay 168 ms); switching to 150 ms — round trip 288 ms
and climbing to 300, render delay 291 ms, lateness 149 ms (`assets/profiler-150ms.jpg`); collapse and sign-out
return the card to frame-only. Server tick max shows real 20–50 ms spikes on workerd against the 33.3 ms budget
(yellow bars) and `dropped` rose to 15.

**Not verified:** a person playing; behaviour on a phone-width screen; real Cloudflare.

**Notes:** prediction lead stayed 2.0 ticks at 150 ms because it is learned from command acks and no commands were
sent after the switch — expected. The card covers the arena's spawn corner; fold it if it gets in the way.

Checks: `pnpm test:fast game-arena` 35/35, `pnpm typecheck` 0, example `typecheck` 0, `pnpm lint` 0/0.
