---
id: T08
title: Build saving and loading a world
labels: [wayfinder:task]
status: closed
closed: 2026-11-29
assignee: opus subagent 2026-11-29 (T08)
blocked-by: [T06,T07]
---

## Question

Persist a world as one row in the plugin's server-only collection: save every 5 s while ticking and at once on join, leave and seat changes; load on first use; flush when the world empties; delete through the server kit. Decide the behaviour locked in the plan for a host with no collections backend.

Test-first against `collections-memory` and `collections-sqlite`.

## Done when

Tests pass for: a rebuilt server resumes a world from its row with seats intact, at most one write per save interval while ticking, an immediate write on join and leave, delete removes the row and closes seated connections, clients can neither read nor write the collection.

## Resolution

Built in `packages/plugin-multiplayer/src/server.ts`; 21 tests in `test/persistence.test.ts` run against
`collections-memory` and `collections-sqlite` (new devDependency `@super-line/collections-sqlite: workspace:*`).

- One `mpWorlds` row per world: `{ id, state, tick, seats: { player, profile }[], updatedAt }`. Writes: join (awaited,
  before the room add; a failure is logged and the join succeeds), leave, grace expiry, every `saveEveryMs` (default
  5 000) counted in ticks, every applied command in a world with no tick, and the last seat leaving (the flush). One
  save in flight per world; requests meanwhile collapse into one follow-up with the then-current state.
- Load is lazy and single-flight on `mpJoin`. Seats return away with grace restarted; the loop restarts from the saved
  tick with a fresh epoch. A state failing the schema rejects `STATE_INVALID`. A save over the row limit is logged on
  every attempt and the world keeps running from memory.
- No collections backend: `setup` throws "plugin-multiplayer saves each world as a row: pass `collections` to
  createSuperLineServer, e.g. `memoryCollections()`", out of `createSuperLineServer`.
- Kit: `worlds.get / list / delete`. Delete stops timers, sends `mp.closed deleted` to seated connections, waits for
  any in-flight save, deletes the row.
- Clients get `FORBIDDEN` on subscribe and insert (deny-by-default; no explicit empty policy, see the plan's As built).

For T11: after `ctx.ready`, for each `mp:` room call `load(id)` and then `joinAgain` per surviving connection
(it clears the grace and broadcasts `resumed`; the room add is a repeat). A member with no saved seat gets
`mp.closed lost`. Plan test 5 belongs to T11.
