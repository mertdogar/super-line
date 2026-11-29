---
id: T11
title: Prove sleep and wake on a Durable Object
labels: [wayfinder:task]
status: closed
assignee: opus subagent 2026-11-29 (T11)
blocked-by: [T08,T09]
closed: 2026-11-29
---

## Question

Add a workers-lane test (`*.workers.test.ts`, a new Durable Object class in `test-workers/`) that runs a ticking world on `collections-cloudflare`, evicts the object mid-game and shows the world reloading from its row with seats rebuilt from the connections that survived — no player lost, no duplicate `onJoin`. Show that the client's ping is a real message that wakes or keeps the object, and that one object is reached per world name through `routeToNode`.

Record what is lost across an eviction (up to one save interval) and whether any mid-game eviction happened with pings flowing; if it did, graduate the alarm fog into a ticket.

## Done when

`pnpm test:workers` is green with the new file, and the findings are written into this ticket's resolution.

## Resolution

**Built.** `rebuild` in `packages/plugin-multiplayer/src/server.ts`: after `ctx.ready`, for each `mp:` room it loads the
row (seats come back away, the clock restarts from the saved tick with a fresh epoch), binds each surviving member in
`connectedAt` order through the resume path (no `authorize`, no `onJoin`), sends `mp.closed lost` to a member with no
saved seat or no loadable row, and sends one frame. Every handler awaits it first. Tests: `test/wake.test.ts` (3, fast
lane, hibernating loopback gated so `ready` waits for adoption like the DO transport) and
`test-workers/multiplayer.workers.test.ts` (5, workers lane, `WorldNode` in `test-workers/worker.ts` on
`cloudflareCollections`, routed at `/mp/<world>` by `routeToNode`).

Results on Node 24: `pnpm test:workers` 10 files / 108 tests green (the new file alone: 5); `pnpm test:fast` 105 files /
1115 green (`plugin-multiplayer`: 9 files / 106); `pnpm typecheck` exit 0; `pnpm lint` 0 warnings, 0 errors.

Findings:

- **No mid-game eviction was observed, with or without pings: local workerd will not evict a ticking world.**
  `evictDurableObject` on a ticking world fails after ~30 s with "still has active references" (a test asserts it). The
  sources disagree on what production does. Cloudflare's lifecycle page (2026-10-30) lists pending `setTimeout()`/
  `setInterval()` among the operations that prevent eviction, each for up to 15 min from its start, and a later one
  extends the window. Since the loop re-arms every tick, that reading never evicts a ticking world. The same page gives
  70–140 s eviction for an idle non-hibernatable object. super-line's own `docs/concepts/hibernation.md` and
  `docs/how-to/cloudflare-durable-objects.md` say a held object with no incoming event is still evicted after 70–140 s.
  Not settled against the real platform (no deploy). Consequence: by the platform page and local workerd, the 5 s ping
  is a **safety margin**, not a necessity. By super-line's note, it is what keeps the world alive. Either way it's
  cheap, so keep it. The alarm fog does **not** graduate: no eviction was seen. Settling it belongs to the "measure on
  real Cloudflare" fog. Also unknown: whether an object evicted from the non-hibernatable state keeps its hibernatable
  sockets. The page says only that sockets are terminated on shutdown. If it doesn't keep them, clients reconnect and
  resume within the seat grace. That is the T07 path, not the rebuild.
- **What is lost across an eviction:** the ticks since the last save. In the test (20 ticks/s, `saveEveryMs: 1000`)
  the world came back at tick 20 with the last frame at 32: **12 ticks lost**, bound ≤ one save interval. Also lost:
  `acks` and the epoch (new one), as planned. Seats, profiles, state as of the save: intact; `onJoin` count unchanged;
  no disconnect, no `mp.closed`.
- **The ping is a real message:** after an eviction, `{"t":"ping"}` gets `{"t":"pong"}` from the platform and the
  object stays asleep (`evictDurableObject` then rejects: not running); `mpClock` wakes it (constructor runs again).
- **`ctx.id.name` is populated after a wake caused by a WebSocket message** (recorded per construction in the object's
  SQLite). The host needs no persisted name.
- **One object per world name** through `routeToNode`; a join naming another world gets `WRONG_WORLD`.
- Surprises: (1) the timer rule above, which puts the plan's keep-awake premise in doubt. (2) To test a ticking wake at all,
  the test object tracks its own timers (`AsyncLocalStorage`) and an RPC `freeze()` clears them before
  `evictDurableObject`. That stands in for a deploy, crash or host move. (3) `ctx.abort()` and `abortAllDurableObjects()`
  close the sockets (1006), so they can't stand in for an eviction. (4) The hibernating loopback keeps a socket the client
  closed and adopts it on `wake()`. (5) A world with no tick does hibernate between commands for real, and wakes with
  one frame.
