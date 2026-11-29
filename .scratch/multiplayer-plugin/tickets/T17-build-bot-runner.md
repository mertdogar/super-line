---
id: T17
title: Build the bot runner: N players and a report
labels: [wayfinder:task]
status: closed
closed: 2026-11-29
assignee: opus subagent 2026-11-29 (T17)
blocked-by: [T14]
---

## Question

A script in `examples/game-arena` that benchmarks a running world: it signs up N bot users against a running `wrangler dev`, joins them to one world, has each send plausible movement input for a set duration, and prints a report — per-bot round trip (median, p95), frames received per second, frame size, command applied / rejected counts, and the server's own numbers (tick duration mean and max against the budget, achieved tick rate, dropped ticks). Parameters: players, duration, world name, simulated delay. Output as a table and as JSON, so runs can be compared.

Grow it from `.scratch/multiplayer-plugin/assets/game-arena-smoke.ts`. It must not need a browser. Local only: no deploy.

## Done when

`pnpm bench` (or the script the README names) runs at 10 players against `wrangler dev` and prints the report; a run at 50 and at 100 either completes or fails with a readable reason that is written into the resolution.

## Resolution

**BUILT** (2026-11-29). `examples/game-arena/bench/run.ts` (`pnpm bench`, run with tsx, type-checked by the example's
`tsconfig.json`). Against a running `wrangler dev` it signs N bots up through plugin-auth (emails carry the runner's
pid, so two runners can share one `--world`), joins them at `--ramp` per second, has each send a random direction
every 0.3–1.5 s (one command per change, so never more than one per tick), settles 2 s, measures `--duration` s,
prints a per-bot table plus totals, writes the whole report with `--json`, and exits 1 with readable reasons. Flags:
`--players --duration --world --url --delay --jitter --ramp --json --timestamp`. `--delay/--jitter` wrap each bot's
transport in T16's `delayedTransport` (verified: 50 ms one way → command round trip p50 124 ms at 10 bots).

Report: per bot, command round trip (send → applied, includes up to one tick of queueing) p50/p95, frames/s, frame
bytes, commands sent/applied/rejected/superseded in the window, pending at end, join failure stage + code; server
numbers from `stats().server` sampled each second (each bot pings with `clockEveryMs: 1000`): tick mean/max against
the budget, ticks/s mean/min against the configured rate, ticks dropped during the run, seats, last save ms; the
runner's own CPU and event-loop delay; Node version, cpu count, load average, parameters, timestamp. Fails on join
failures, a closed world, < 3 fresh server readings, < 90% of configured ticks or frames, dropped ticks, or a
saturated runner (CPU > 85% or event-loop p99 > 100 ms); high machine load is a warning.

**Example changes** (each minimal): `src/worker.ts` — `stats: true` (it was off), and `MAX_PLAYERS` read from env:
`world: env.MAX_PLAYERS ? defineWorld({ ...arena, maxPlayers: Number(env.MAX_PLAYERS) }) : arena` (default 10, set
with `pnpm dev --var MAX_PLAYERS:100`; nothing in `wrangler.jsonc`); `package.json` — the `bench` script;
`tsconfig.json` — `bench` added to `include`; `README.md` — a "Benchmark with bots" section saying a local run
measures the laptop, not Cloudflare. No change under `packages/`.

**Final runs** (Node 24.18.0, `wrangler dev` on :8811 with `MAX_PLAYERS:100`, 10-cpu laptop, ramp 10/s, 20 s measured,
machine load 28–36 from other work):

| players | delay | result | rtt p50 / p95 ms | frames/s (min) | frame B | cmds sent/applied/rej | tick mean / max ms (budget 33.3) | ticks/s mean / min | dropped | runner CPU |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 10 | 0 | OK | 18.4 / 33.5 | 10.0 (10.0) | 2 178 | 225 / 225 / 0 | 0.03 / 1 | 30.0 / 30.0 | 0 | 2% |
| 50 | 0 | OK | 18.4 / 33.7 | 10.0 (10.0) | 9 528 | 1 100 / 1 100 / 0 | 0.07 / 2 | 30.0 / 29.7 | 0 | 17% |
| 100 | 0 | FAIL | 24.2 / 285 | 9.2 (9.2) | 18 761 | 2 216 / 2 216 / 0 | 0.52 / 92 | 27.7 / 11.9 | 27 | 26% |
| 100 | 150 | FAIL | 324 / 383 | 9.9 (9.9) | 18 667 | 2 206 / 2 207 / 0 | 0.21 / 5 | 29.9 / 27.7 | 2 | 30% |

An earlier 100-player run (10 s, load 53) passed outright: rtt 20/44 ms, 10.0 fps, 30.0 ticks/s, 0 dropped. Superseded
is 0 everywhere (bots send far below one per tick); sent/applied differing by 1 is the window edge.

**What failed and why:**
1. **The 100-player failures are one-off stalls in the Durable Object, not sustained overload.** In one second the
   world ran 11.9 ticks and one tick took 92 ms against a 0.52 ms mean; saves took 1 ms. Tick work at 100 players is
   ~0.2 ms of a 33 ms budget, so the object has headroom; the pause is a GC or the process being descheduled on a
   machine at load ~30, which this run cannot tell apart. Frames at 100 players are 18.7 KB (×100 sockets ×10/s
   ≈ 19 MB/s out of one local workerd).
2. **First attempts were invalid because the machine was overloaded** (load average 126–246 on 10 cpus from an
   unrelated Android/Gradle build and other agents' servers): even 50 players then got 1.2 frames/s with workerd at
   ~20% CPU and the runner at 10% — every process starved. The runner now prints load and its own event-loop delay.
3. **The single Node runner was the bottleneck at 100 players until bots dropped `entity`.** With the arena's
   definition, the runner pegged one core (102%, event-loop p99 211 ms) and bots saw 1–2.7 frames/s and multi-second
   round trips while the server held 30 ticks/s. A CPU profile showed 31% of the runner in the client's per-frame
   `frame()` → `predictor.predicted()` → the arena's O(n²) `step`/`separate`: `client.ts:387` and `:392` run the
   prediction twice on **every frame** to measure `correction`, whether or not anyone reads it. Bots now pass
   `{ world: { ...arena, entity: undefined } }` to `multiplayerClient` (no prediction, no correction), and 100 bots
   cost 26–30% of a core. A real browser pays that per-frame cost too.
4. Player limit: without `MAX_PLAYERS`, bot 11+ fail `join WORLD_FULL` ("Every seat in this world is held") — verified.
5. Sign-ups get slow at 100: ramp 10/s took 10–11 s; with 150 ms delay the slowest join took 3.0 s.

**For the plugin, to make benchmarking (and browsers) cheaper:**
- Measure `correction` lazily or opt-in: today `entity` alone makes every frame run two full predictions
  (`client.ts:387/392`), which costs O(players² × lead ticks) per frame per client in this game.
- Per-sample round trip: `stats().rttMs` is smoothed, so the runner times command round trips itself (which include
  tick queueing); an `onClock({ rttMs, server })` event or raw last-ping RTT would give clean p50/p95.
- Export `WorldServerStats` from `/client` (it is only exported from `.`).
- Server stats as windows, not last-second snapshots: a stall between two pings is visible only via `tickMsMax` of
  that second; `ticksDropped` is cumulative. A per-world histogram or "worst second since last read" would help.
- Frame bytes in `stats()` are a JSON re-encode per call; fine once a second, costly per frame.

Not verified: real Cloudflare (no deploy, by rule); more than one runner process merged into one report (two runners
on one `--world` work but print two reports). Checks: root `pnpm typecheck` 0, `pnpm lint` 0/0, example `typecheck` 0.
Dev server stopped.

After T16 closed: at the end each bot `leave()`s its world (capped at 3 s), then the script closes clients and exits explicitly instead of waiting for close events (T16: a Node→workerd WebSocket close takes ~40 s); README says so. Rechecked: 3 bots × 3 s run OK, whole script 7 s, typecheck and lint clean.
