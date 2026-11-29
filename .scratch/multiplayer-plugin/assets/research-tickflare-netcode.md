# Research: Tickflare's prediction, interpolation and clock, adapted to plugin-multiplayer

Answers T02. Source: Tickflare v0.3.0, commit `2dc0fa0` (2026-11-26), shallow clone, read only, nothing run.
Citations are `tickflare/<path>:<line>` against that commit. super-line citations are repo paths.

Scope reminder (MAP decisions): whole state to everyone at the send rate (default 10/s, the arena ticks at 30/s); a
command is a super-line request answered applied/rejected; we add our own ping request; `onCommand`/`onTick` are
shared TypeScript that mutate state in place; no exactly-once across reconnect.

---

## 0. The one structural difference that drives the design

In Tickflare, while ticking, a command is **applied the moment it arrives** (`src/server/room.ts:1503`), but its
**ack is held back** until the patch that shows its effect has gone out (`room.ts:1443-1450` queue `#owed`;
`room.ts:2303-2321` `#broadcastTick` stamps each socket's patch with its latest owed id as `c`, then sends the
acks). The protocol spells this out: `c` = "the id of the latest command of this player's that the view now
reflects" (`src/protocol.ts:210-216`), and the ack "follows the state or patch frame that shows the command's
effect" (`protocol.ts:241-247`). The client drops ids `<= c` from `unconfirmed` *before* setting the new state
(`src/client/index.ts:719-723`, `#shown` at `:671-675`).

Our command response arrives **before** the state frame that shows it (the server answers when `onCommand`
returns; the state goes out at the next send). So "applied" (response) and "shown" (frame) are two different
moments, and the prediction must key off **shown**, not off the response. Over the HTTP-SSE transport responses and
events don't even share an ordered stream, so ordering can't be leaned on at all.

Because our state frame is one encoding for everyone (`room.broadcast` encodes once), a per-socket `c` doesn't fit.
**Use a per-seat map in the frame**: `acks: { [seatKey]: lastHandledCommandId }`. At ~10 players this is a few
dozen bytes. It's Tickflare's `c` turned into a map.

---

## 1. Wire fields

### State frame (event, broadcast, same bytes for everyone)

| field | type | meaning | Tickflare source |
|---|---|---|---|
| `tick` | int | ticks run so far (0 in a world with no tick rate). The state is "as of the end of tick `tick`". | `protocol.ts:188-189, 202-203` |
| `ms` | int ≥ 0 | how long before this frame was *sent* tick `tick` fell due on the fixed clock: `round(now - dueAt(tick))`. Absent when not ticking. | `room.ts:1884-1886`, `protocol.ts:276-281` |
| `epoch` | string/int | which run of the clock. Changes when the tick loop (re)starts and when ticks are let go after a stall. Readings are only averaged within one epoch. | `room.ts:1736-1738, 1780-1784`, `protocol.ts:282-287` |
| `acks` | `Record<seatKey, number>` | per seat, the highest command id the server has **handled** (applied *or* rejected). Store the max, never lower it. | adapts `c`, `protocol.ts:210-216` |
| `state` | JSON | whole state | `StateFrame.state`, `protocol.ts:192-193` |

`tickRate` and `sendRate` (Tickflare: `patchRate`) go in the join response, not every frame (`protocol.ts:90-100`).

**Make `epoch` never repeat across a wake.** Tickflare keeps `#epoch` in memory starting at 0 (`room.ts:554`);
after a Durable Object restart with sockets that survived hibernation, the new epoch can equal the one a client
already holds, and the client would average two unrelated clocks. We lose all in-memory state on every wake (MAP
Notes), so use something like `Date.now()` (or a random id) taken when the loop starts. This is a Tickflare edge
we should not inherit.

### Command request

Input: `{ world, id, command }` where `id` is client-chosen, starts at 1 and only goes up **for the lifetime of the
client wrapper** (never reset on reconnect; Tickflare: `#nextId`, `index.ts:257, 462`; ids "only go up, and none
is put back" `index.ts:258`). Response: `{ applied: true }` or `{ applied: false, reason }` (or a thrown
`SuperLineError` — T03's call). Server: on handling, `acks[seat] = max(acks[seat], id)` *whether applied or
rejected*. The map is in-memory; it does not need to be persisted (no exactly-once).

### Ping request (ours; Tickflare's `ping` is a platform-answered text frame with no payload, `protocol.ts:33-36`, `index.ts:540-543`)

Response: `{ tick, ms, epoch }` — the same clock reading as a frame, computed at response time (absent `ms`/`epoch`
while not ticking). The client times the round trip itself (`localNow()` before/after). One ping in flight at
most (`index.ts:816-826`).

Cadence: Tickflare takes a clock reading every **5 s** while ticking (`CLOCK_EVERY_MS`, `room.ts:209-210`), and
fires an RTT ping on every such reading (`index.ts:737-739` → `#measure`). Recommend the ping every **5 s** while
seated: it gives the RTT, gives a clean clock reading, and over-satisfies the ~20 s keep-awake ping from the MAP
(the same request does both jobs).

---

## 2. Clock (`ServerClock`, `src/client/clock.ts:12-81`) — port nearly verbatim

**Idea.** Server ticks keep a fixed schedule: tick `n` is due at `clockAt + (n - clockTick) * 1000 / tickRate`
(`room.ts:1758-1761`), whenever it actually ran. A reading `(tick, ms)` says "tick fell due `ms` before I sent
this". It arrived about half a round trip later, so locally tick fell due at `arrival - ms - rtt/2`, and the
server has advanced at `tickRate` since (`clock.ts:1-11`).

```
state: tickRate, epoch?, base, baseAt?, stopped?, rtt?
SMOOTHING = 0.25

roundTrip(ms):                     // clock.ts:30-34 — TCP-style EWMA, 1/8
  if !finite(ms) || ms < 0: return
  rtt = rtt === undefined ? ms : rtt + (ms - rtt) / 8

reading(tick, rate, ms?, epoch?, now = performance.now()):   // clock.ts:41-61
  if ms === undefined || rate <= 0:  stopped = tick; baseAt = epoch = undefined; return
  stopped = undefined
  at = now - ms
  if baseAt === undefined || epoch !== this.epoch || rate !== tickRate:
    tickRate = rate; this.epoch = epoch; base = tick; baseAt = at; return   // new epoch REPLACES
  expected = baseAt + (tick - base) * 1000 / tickRate
  base = tick; baseAt = expected + (at - expected) * SMOOTHING             // same epoch: smooth

reset(): baseAt = epoch = stopped = undefined      // keeps rtt — clock.ts:63-68

tick(now):                                          // clock.ts:75-80, fractional
  if stopped !== undefined: return stopped
  if baseAt === undefined: return undefined
  return base + (now - baseAt + (rtt ?? 0) / 2) * tickRate / 1000
```

Constants and why: `SMOOTHING = 0.25` — one held-up reading moves the estimate only a quarter of the way
(`clock.ts:22-23`). RTT EWMA 1/8 — as TCP (`clock.ts:30`). Use `performance.now()` (monotonic), not `Date.now()`
(`clock.ts:83-86`).

**Where readings come from.** Tickflare: `welcome` (`index.ts:696-697`) and `clock` frames every 5 s / on
start-stop-stall (`index.ts:737-739`). Ours: the join response, every ping response, and **any state frame whose
`epoch` differs from the clock's** (so a restart or stall is picked up within one frame instead of up to 5 s).
Feeding *every* 10/s frame into `reading()` is not what Tickflare does and would let frame jitter pull the
estimate around 50× more often; don't.

**Edge cases**
- *Tick goes backwards on the same epoch* (can't happen if epoch never repeats, but guard anyway): Tickflare does
  not check; `expected` would jump back and the 0.25 smoothing would converge slowly. Treat `tick < base` as a new
  epoch (reset base). Our addition.
- *Disconnect*: `reset()` and drop in-flight ping timestamps; keep `rtt` (`index.ts:560-564`).
- *Not ticking*: `ms` absent → `stopped = tick`; `tick()` returns that constant; the interpolator detects the
  standing clock and shows the latest state (§4).

---

## 3. Prediction (`Predictor`, `src/client/predict.ts:63-252`) — replace-and-reapply

**Algorithm (prose).** Keep the list of this player's commands the latest state frame does not yet show
(`pending`). `predicted state` = a copy of the latest server state, with the pending commands re-applied through
the game's `onCommand`, and — in a ticking world — the game's `onTick` run forward from the frame's tick to the tick
a command sent *now* would first appear at, applying each pending command at the tick it is expected to land
(`predict.ts:103-145`). Every new server frame throws the old guess away and rebuilds it (`predict.ts:41-50`), so a
wrong guess lasts at most until the next frame. Draw **only the player's own entity** from the prediction; draw
everyone else from the interpolator (`docs/guide/state-sync.md:214`, arena `public/index.html:226-231`).

**When a command leaves `pending`** (our version of `index.ts:671-675, 751-756`):
- frame arrives with `acks[me] >= id` → shown; drop it (before rebuilding from that frame);
- response says rejected → drop it at once and rebuild (the effect disappears);
- response says applied → **keep it** until a frame's `acks[me]` covers it (this is §0);
- the request fails (disconnect/timeout) → drop it, reject the caller's promise.

**Lead** — how many ticks ahead of the latest frame the prediction runs (`predict.ts:147-154, 240-247`):
- record `sentAt[id] = max(frame.tick, clockTick(now))` when sending (`predict.ts:167-168`);
- when a frame first shows the command, `sample = frame.tick - sentAt[id]`; clamp to `[1, 2 * tickRate]`; keep the
  last **7** (`LEADS_KEPT`, `predict.ts:39`); `lead = median` (`predict.ts:241-247`). Starts at **1**
  (`predict.ts:76`);
- **only learn from commands sent and shown on one unbroken connection** — Tickflare counts status changes and
  skips the sample if any happened between send and settle (`predict.ts:67-68, 169-177`). A command that waited
  through a reconnect says nothing about the network.

```
// on every render (memoised on (frame, pending, from, to, lead) identity — predict.ts:122-125)
predicted():
  base = latestFrame.state
  if !ticking: s = clone(base); for c in pending: try onCommand(s, me, c.command); return s
  now  = floor(clock.tick(performance.now()))                       // fractional → whole tick
  from = max(latestFrame.tick, now - mostBehind)                    // predict.ts:115-118
  to   = now + lead                                                  // predict.ts:119
  s = clone(base); next = 0
  for at in (from+1)..to:
    while next < pending.length && sentAt[pending[next].id] + lead <= at:   // predict.ts:130-135
      try onCommand(s, me, pending[next].command); next++
    try onTick(s, dt = 1/tickRate)                                   // predict.ts:136-139
  while next < pending.length: try onCommand(s, me, pending[next++].command)  // predict.ts:140
  return s

mostBehind = max(2, ceil(tickRate / 4))                              // predict.ts:236-238
```

`mostBehind`: if frames stop, the state is assumed to be at most a few ticks old — the prediction does not run the
player off for a second of missing frames. Tickflare's value doesn't account for a send rate below the tick rate;
at 30 ticks / 10 sends a frame is normally 3 ticks old before the next one, and `max(2, 8) = 8` covers it. If the
send rate is configurable, use `max(ticksPerSend + 2, ceil(tickRate / 4))` (our adjustment).

**Clock for prediction: use the one `ServerClock`.** Tickflare's `Predictor` has a *second* clock of its own — the
minimum over the last 20 frame-arrival times (`FRAMES_KEPT = 20`, `RESTART_MS = 1000` to detect a restart,
`predict.ts:34-37, 211-233`), because it predates `serverTick()`. Don't port it. The lead is self-consistent as long
as `sentAt` and `now` come from the same clock: with `ServerClock` (which already adds rtt/2) the measured lead is
"up-trip + wait for the next send", and `to - frame.tick` still totals the whole round trip.

**Copying state.** Tickflare uses `produce()` (`src/client/draft.ts`, an Immer-like proxy draft, 138 lines) so the
prediction shares unchanged objects with the server state (`predict.ts:59-61`). For a PlayCanvas client nothing
compares by reference: **`structuredClone(base)` per rebuild is enough** at ~10 players, with the memo above so it
runs at most once per render. Port `draft.ts` only if a profile says the clone matters.

**Shared game functions — things to get right.**
- `onTick` on the client runs the whole world (other players, the ball). That's fine — only the own player is read
  from the result — but it costs `to - from` (~4–10) full ticks per rebuild. Offer an optional `game.predict(state,
  me, dt)` and default to `onTick`.
- A throw from a predicted function is swallowed and the prediction goes on without it (`predict.ts:202-209`). But a
  rejected `onCommand` that half-mutated the copy before throwing leaves it half-changed. Whatever the server does to
  roll back a rejected command (MAP: "a rejected command leaves it untouched"), the client must do the same — e.g.
  clone before each `onCommand` or reuse the server's mechanism.
- Server-only side effects (randomness, `Date.now()`) in `onTick` just make the guess wrong until the next frame.

**Smoothing the own player.** The prediction steps once per tick and snaps on corrections, so the arena draws the own
dot through a plain glide `Interpolator` of one tick (`public/index.html:182, 226-231`; `src/client/interpolate.ts`,
61 lines: on each new target, glide from what's on screen to it over `durationMs`). Port that small class and use
`durationMs = 1000 / tickRate`.

---

## 4. Interpolation of everyone else (`BufferedInterpolator`, `src/client/buffered.ts:82-288`)

**Algorithm (prose).** Keep, per entity id, the last few snapshots keyed by the tick they're of. Each render, draw
the moment `clock.tick(now) - delay` and blend the two snapshots either side; past the newest, carry on at the last
speed for a few ticks, then hold. Motion then follows the server's pace whatever the network does to the frames
(`buffered.ts:54-81`).

```
update(entities: Record<id, Record<field, number>>, tick, now):        // buffered.ts:130-164
  if tick < newestTick: clear tracks, lateness, jitter, shown          // restore went back in time — :131-138
  if tick > newestTick: newestTick = tick; measure(tick, now)
  for id in entities:                                                  // ids missing are forgotten
    if last.tick === tick: overwrite last.values
    else push {tick, values, snap: dist(last, values) > snapDistance}
    drop snapshots older than the one before the drawn moment; cap at MAX_SNAPSHOTS = 64

measure(tick, now):                                                    // buffered.ts:241-255
  late = clock.tick(now) - tick          // ticks
  if lateness undefined: lateness = late; return
  jitter   += (|late - lateness| - jitter) / 4                         // EWMA 1/4
  lateness += (late - lateness) / 8                                    // EWMA 1/8

delay = lateness + (delayTicks ?? 1 + ticksPerSend) + 2 * jitter       // buffered.ts:114-116
ticksPerSend = sendRate < tickRate ? ceil(tickRate / sendRate) : 1     // buffered.ts:119-122

moment(now):                                                           // buffered.ts:258-268
  clock = clock.tick(now); if undefined or standing still: return undefined
  t = clock - delay
  if shown && now >= shown.now: t = max(t, shown.t)                    // NEVER BACKWARDS
  shown = {t, now}; return t

at(id, now):                                                           // buffered.ts:179-201
  t = moment(now); if undefined: return newest.values                  // not ticking: show latest
  if t >= newest.tick:
    ahead = min(t - newest.tick, maxExtrapolationTicks ?? 2 + ticksPerSend)
    if no previous || newest.snap || ahead <= 0: return newest.values
    return blend(prev, newest, 1 + ahead / (newest.tick - prev.tick))  // extrapolate
  find from/to around t; if no from: to.values; if to.snap: from.values
  return blend(from, to, (t - from.tick) / (to.tick - from.tick))
```

**Constants for the arena (30 ticks, 10 sends):** `ticksPerSend = 3`; base delay `1 + 3 = 4` ticks (133 ms) plus
measured lateness (≈ one-way latency) plus 2×jitter — there are then always two snapshots to draw between
(`buffered.ts:18-25`, `docs/guide/state-sync.md:175`). Extrapolation cap `2 + 3 = 5` ticks (`buffered.ts:27-32`).
`MAX_SNAPSHOTS = 64` (`buffered.ts:51-52`). `snapDistance` default off; the arena uses 100 (`index.html:151`) — set
it above the farthest anything moves in one send. `angles` option: blend the short way round through ±π
(`buffered.ts:270-293`).

**Edge cases**
- *Tick goes backwards after a restore* (`buffered.ts:131-138`): everything kept is from a timeline that no longer
  exists — clear tracks, lateness, jitter and the never-backwards floor. For us this happens on every wake that
  restores the saved row (up to 5 s old).
- *Late or missing frames*: the clock keeps running, the moment moves past the newest snapshot, the entity
  extrapolates for at most the cap, then holds (`buffered.ts:186-191`).
- *Bunched frames / a frame covering several ticks* (after the server caught up): spread over their ticks because
  snapshots are keyed by tick, not arrival (`state-sync.md:162`).
- *Delay grows* (jitter spike): the drawn moment waits for the clock instead of stepping back (`buffered.ts:264-266`).
- *Clock stands still* (`serverTick(now + 1000) === serverTick(now)`, i.e. not ticking): show the newest values
  (`buffered.ts:229-237`).
- *Jumps* (respawn, teleport): `snap(id)` after the `update` that brought it, or `snapDistance` (`buffered.ts:166-176`).
- *Reconnect*: the clock is reset; `moment` returns undefined until a new reading, so the latest state shows; the
  tick-backwards rule handles a restored world. Tickflare clears its interpolators only on a handover to another room
  (`index.html:122-126`) — for us, clear on joining a different world.
- *Fallback with no clock*: Tickflare times frames by arrival via a private `ServerClock` (`buffered.ts:90-91, 237,
  244`) for servers older than 0.2. We always send a clock; don't port that branch.

---

## 5. Server-side behaviour the client depends on

- **Fixed clock + catch-up.** Each wake runs every tick that has come due, each with the same `dt`, up to
  `maxCatchUpTicks = 5` (`room.ts:376, 1773-1800`). If more are due, run 5, move the clock on, **bump the epoch**
  (`room.ts:1780-1785`). Re-arm with `setTimeout(dueAt(tick + 1) - now)` (`room.ts:1764-1767`). `1e-6` slack against
  floating point when counting due ticks (`room.ts:1776-1777`; the client does the same, `predict.ts:230-231`).
- **Send counted in ticks, not wall time** (`room.ts:1845-1849`): `floor(tick * sendRate / tickRate) > floor(before *
  sendRate / tickRate)` → send. A server that catches up sends no more often; a rate that doesn't divide the tick rate
  alternates gaps (`state-sync.md:123`).
- **Clock restarts on every loop start**: time stopped isn't owed back (`room.ts:1733-1740`, `state-sync.md:97`).
- **On stop**, send the final state so the last change goes out, and the stopped reading (no `ms`) (`room.ts:1741-1755`).
- **Saves counted in ticks** (`room.ts:1813-1818`).

---

## 6. Reconnect and rejected commands, end to end (our rules)

- **Rejected**: drop from `pending` on the response; the next rebuild doesn't contain it; reject the caller's promise
  with the reason. The id still advances `acks[me]` on the server, so no gap is left.
- **Disconnect**: every in-flight command request fails → drop from `pending`, reject (`disconnected`); clock
  `reset()` (keep rtt); don't learn leads from anything that spanned it. Ids keep counting up. No resend (MAP: out of
  scope). In super-line the wrapper sees this as rejected request promises plus `client.onReconnect(cb)`
  (`packages/client/src/index.ts:133, 1348`); `onDisconnect` is only a constructor option there, so don't rely on it.
- **Restore (wake from the saved row)**: `tick` goes back and `epoch` is new → the clock replaces its estimate, the
  interpolator clears, and the prediction rebuilds from the restored frame. `acks` are lost on the server; with ids
  only going up, a lost entry just means nothing is confirmed until the next command is handled. Any commands of ours
  whose effect fell in the lost ≤5 s simply vanish (no exactly-once).
- **Out-of-order arrival** (HTTP transport): command 5 before 4 → `acks = 5`, 4 is dropped from `pending` before it
  lands; one frame of wrong prediction. Accept it.

---

## 7. Deliberately NOT ported

| Tickflare piece | where | why not |
|---|---|---|
| Patches / delta encoding / binary frames | `src/server/delta.ts`, `frames.ts`, `index.ts:525-535, 725-736` | we send whole state (MAP) |
| Per-player `view()` | `room.ts:2284-2299` | same state for everyone |
| Held acks (`#owed`) | `room.ts:1443-1450, 1551-1560` | our response is immediate; the `acks` map in the frame does the job |
| Resume: client name, `c`/`from`/`refused` in welcome, waiting queue, resend, `keepCommandsMs` (10 s) | `index.ts:417-486, 602-668`; `protocol.ts:105-137`; `room.ts:1452-1478` | exactly-once across reconnect is out of scope |
| Predictor's arrival-time clock (`FRAMES_KEPT`, `RESTART_MS`) | `predict.ts:34-37, 211-233` | one `ServerClock` serves both |
| Arrival-timed interpolation fallback | `buffered.ts:90-91, 237, 244` | we always send a clock |
| `produce` / `draft.ts` | `src/client/draft.ts` | `structuredClone` first; port only if profiled |
| Lockstep, `TurnPacer` | `src/client/lockstep.ts`, `pacer.ts` | out of scope |
| Spectators, lag compensation (`historyTicks`, `stateAt`, `drawnTick`) | `room.ts:360, 1864-1881`; `buffered.ts:203-217` | out of scope |
| Handovers between rooms (`moved`), matchmaking | `index.ts:566-577` | out of scope |
| Keepalive-timeout socket replacement | `index.ts:792-814` | the super-line transport owns liveness |

---

## 8. Licence and attribution

`LICENSE` is MIT, "Copyright (c) 2026 Giamme" (`tickflare/LICENSE:1-3`). Its one condition: "The above copyright
notice and this permission notice shall be included in all copies or substantial portions of the Software"
(`LICENSE:12-13`).

- **Ideas and algorithms only** (the median lead, the EWMAs, the delay formula — reimplemented in our own words):
  copyright doesn't cover them; nothing is owed. A credit line is courteous.
- **Code adapted** (a close port of `ServerClock` and `BufferedInterpolator` is likely; both are short and the
  pseudocode above is nearly line for line): include the copyright line and the MIT permission notice with the
  package — a header comment in each adapted file naming Tickflare, the source file and the notice, plus a
  "Third-party notices" section (or `THIRD_PARTY_LICENSES`) in the package that ships in the tarball once it's
  published. Crediting Tickflare in the README is fine under the repo's rules (they forbid citing internal
  ADRs/plans, not external projects).
- Where the line falls between "idea" and "substantial portion" is a legal judgement; including the notice for the
  clock and interpolator files costs nothing and removes the question.
