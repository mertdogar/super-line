All points resolved 2026-11-29: recommendation taken for each.

# T04 — open points for the plan lock

Each point is something the map, T01–T03 and the code do **not** settle. The draft plan
(`docs/plans/PLAN-plugin-multiplayer.md`) is written as if every recommendation is taken; each point says
what changes if it is not. Points 7 and 8 come from contradictions between the approved sketch or a ticket
and the code.

## 1. How often does the client ping?

The ping (`mpClock`) does two jobs: it keeps a ticking Durable Object from being evicted, and it gives the
client a clean clock reading. Charting said about every 20 s. The netcode research wants 5 s.

- **A. Every 5 s while seated in a ticking world (recommended).** It is what Tickflare uses for its clock
  readings, it gives the RTT the clock needs, and it leaves a 14× margin under the 70–140 s eviction window
  instead of 3.5×. A ticking world is in memory anyway (its timer blocks hibernation), so the extra pings
  add requests but no awake time. At 10 players that is 2 requests/s per world.
- B. Every 20 s. A quarter of the requests; the clock relies more on frames with a new epoch and drifts more
  between readings; 3.5× eviction margin.
- C. Configurable, default 5 s (`clockEveryMs`, already in the sketch's client options). Costs nothing
  extra; can be combined with A.

Either way: no ping in a world with no tick rate (it may hibernate between commands, and its clock stands
still), one in flight at most, stop on leave and close.

Changes in the plan: the ping interval in "The ping", "Keep-awake", T09 test 4.

## 2. Port Tickflare's code with attribution, or reimplement from the ideas?

`ServerClock` and `BufferedInterpolator` are short and the research's pseudocode is nearly line for line,
so a "reimplementation" would come out close to a copy anyway.

- **A. Port, with attribution (recommended).** Header comment in each adapted file (Tickflare, source file,
  commit `2dc0fa0`, MIT copyright line and permission notice) plus `THIRD_PARTY_NOTICES.md` in the package.
  Proven code, and the legal question of where "idea" ends and "substantial portion" begins never comes up.
- B. Reimplement from the ideas in our own words. Nothing owed (a credit line is courteous), but slower,
  and the result may still be close enough to raise the question.

Changes: the "Ported from Tickflare" section and the package file list.

## 3. What if the host configured no collections backend?

A server without `collections` starts fine and only fails at the first collection call
(`NOT_FOUND 'No collection backend configured'`, `packages/server/src/collections/rows.ts:283`). The
plugin can tell at `setup`: `ctx.collectionCoordination` is `undefined` exactly then.

- **A. Refuse to start (recommended).** `setup` throws a named error ("pass `collections`, e.g.
  `memoryCollections()`"), which propagates out of `createSuperLineServer`. An honest error at boot instead
  of a world that silently forgets everything on restart, and `memoryCollections()` is one line on Node.
- B. Run in memory: worlds work, nothing is saved, a warning is logged. Friendlier for a quick demo, but
  on Cloudflare every wake would lose every world, and the plugin grows a second code path.
- C. Fail each join with `INTERNAL` (what happens today with no check). Late and confusing.

Changes: "No collections backend" in the server half; T08 test 8.

## 4. Is `mp.state` validated on the client?

Nothing validates outbound events on the server; the client validates inbound only with
`validate: 'inbound'` (`packages/client/src/index.ts:496`). The frame's schema is in the fragment.

- **A. Treat it like every other event (recommended).** The wrapper does nothing special; a host that sets
  `validate: 'inbound'` gets the frame validated against the world's state schema. The server is the only
  writer of the state, so the default trusts it, as for every server event.
- B. The wrapper always validates. Catches a server/client definition mismatch after a deploy, at the cost
  of a full schema parse at the send rate (10/s) on every client.
- C. Never validate, and leave the state out of the frame's schema (`unknown`). Lighter contract, but the
  frame's type would no longer come from the schema.

Changes: the last client-half bullet; nothing in the tests unless B.

## 5. The seat grace period — and is it configurable per world?

The map fixes 30 s. The sketch already has `seatGraceMs` on the server kit. One kit serves one world
definition, so a kit option is per game, not per world instance.

- **A. `seatGraceMs` on the kit, default 30 000, `0` allowed (recommended).** Per game, which is the level
  at which the right value differs (a lobby versus a match). Nothing per instance.
- B. On the world definition (`defineWorld({ seatGraceMs })`). Same granularity, but puts a server-only
  setting into the object the client imports.
- C. Per world instance (passed at creation). No caller needs it and creation has no options today.

Changes: the seats section; T07 test 6.

## 6. What happens when a world's state outgrows one row?

A row is capped at 2 MB on Durable Object SQLite (the platform's error is masked to `INTERNAL`). Memory and
better-sqlite3 have no comparable cap. The map leaves this in the fog.

- **A. Let the save fail loudly; no splitting (recommended).** Each failed save is logged with the world id;
  the world keeps running from memory; a restart loses whatever was not saved. No machinery until a real
  game needs more. The README states the ceiling.
- B. Measure the encoded size at every save, warn above a threshold (say 1 MB) and refuse the save above
  2 MB with a named error. Clearer messages, a size check at every save, and a number to keep in step with
  the platform.
- C. Split the state across rows. A design of its own (atomicity across rows, reassembly on load); out of
  proportion for v1.

Changes: "Size" under the saved row.

## 7. The clock belongs to a world, not to the wrapper (contradiction in the sketch)

The approved sketch has `mp.serverTime()` on `MultiplayerClient`. But each world has its own tick, tick rate
and epoch, and on Node one client can join several worlds. A single wrapper-level clock cannot serve them.

- **A. `world.serverTick()` on the world handle, returning the estimated fractional tick (recommended).**
  It is what prediction and interpolation consume, and it says what the number is.
- B. Keep `mp.serverTime()` and allow one world per wrapper. Simpler, but forbids two worlds on one Node
  client, which the server supports.
- C. `world.serverTime()` returning estimated server milliseconds. Needs a server wall-clock stamp the frame
  no longer carries (the research replaced `serverTime` with `ms` + `epoch`).

Changes: the client half's clock bullet; T09 test 7. Related: the sketch's frame field `serverTime` and
`mpClock { sentAt } → { sentAt, serverTime }` are replaced by the research's `ms`/`epoch` and
`mpClock → { tick, ms, epoch }` in the plan; the user approved the sketch before the research's fields were
known, so this is flagged for confirmation, not decided silently.

## 8. A replaced connection: close the socket, or only take the seat away? (contradiction between T07 and the code)

T07 says the older connection "is closed with a code". But the client reconnects after any close except
4401 (`packages/client/src/index.ts:704-735`), and its wrapper re-joins on reconnect, so the old tab would
take the seat back and the two tabs would trade it forever. Closing also ends everything else on that
socket (auth session, other worlds on Node).

- **A. Take the seat, not the socket (recommended).** The old connection gets `mp.closed { reason:
  'replaced' }` and is removed from the world room; its socket stays open; the wrapper closes that world
  handle and does not re-join. The sketch already promised `closed { reason: 'replaced' }`.
- B. Close the socket with a new code (e.g. 4409-style, chosen in T07) after the `mp.closed` event, and teach
  the wrapper not to re-join a world it was replaced in. Matches T07's wording, but the socket's other
  users die with it and the client still reconnects.
- C. Close with 4401 so the client stops reconnecting. Wrong meaning (the credential was not refused) and it
  kills the whole client.

Changes: the seats table, T07 test 4, T12's second-tab check. The same choice applies to `worlds.delete`.

## 9. A saved state that no longer matches the schema

On load the row's `state` is JSON of unknown shape (the column is untyped). After a game update the schema
may reject an old row.

- **A. Refuse: `mpJoin` rejects `STATE_INVALID` and the error is logged; the host deletes or migrates the
  world (recommended).** An honest error; no silent data loss.
- B. Reset to `initialState()` and log a warning. Self-healing, but silently discards a persistent world.
- C. Load without validating. The game's functions then run on a shape they do not expect.

Changes: the error-code table, "The saved row", T08 test 9.

## 10. When does a world with no tick save?

The map fixes the cadence only for ticking worlds (every 5 s, and at once on join and leave). A turn-based
world changes only on commands.

- **A. At once after every applied command (recommended).** No timer, nothing to lose on hibernation;
  turn-based traffic is low, so the write count is fine.
- B. A trailing save at most every 5 s after a command. Fewer writes for chatty no-tick worlds, but a
  pending timer that holds off hibernation and a window in which a crash loses the last moves.

Changes: "Save cadence"; T08 test 10.

## 11. Rate limiting of commands in v1?

The map says the client sends at most one command per tick. Nothing says whether the server enforces it.

- **A. No server limit in v1 (recommended).** The client wrapper coalesces (a newer `send` supersedes the
  queued one); the server validates the command's shape and the game decides what it means. A host that
  needs a limit adds `use:` middleware, the advice plugin-peer gives. Ten trusted players do not need it.
- B. The server answers a second command from one seat within one tick with `{ applied: false, code:
  'RATE_LIMITED' }`. Cheap per seat, but a client on a jittery link legitimately bunches commands, and
  rejecting them makes its prediction wrong.
- C. A token bucket per seat, configurable. Machinery with no caller yet.

Changes: none in the plan if A (it already says client-side only).
