# ADR-0031: Games run as server-ticked worlds, each owned by one node, sent whole and kept awake by their players

- Status: Accepted
- Date: 2026-11-29 — settled in the multiplayer-plugin wayfinder effort (T03 prototype, T04 lock), not yet built
- Plan: `docs/plans/PLAN-plugin-multiplayer.md`
- Builds on: [ADR-0005](0005-plugins-as-paired-runtime-bundles.md) and
  [ADR-0019](0019-plugins-grow-a-contract-time-half.md) (a paired plugin with a contract fragment),
  [ADR-0006](0006-collections-are-on-contract-typed-rows.md) (durable data is a contract collection; a
  server-only one has an empty policy), [ADR-0010](0010-plugin-domain-surfaces-are-requests-first-with-domain-hooks.md)
  (a reusable plugin's mutations are requests), [ADR-0021](0021-column-layout-is-derived-from-standard-json-schema.md)
  (host schemas are Standard Schema), [ADR-0027](0027-a-connection-is-reconstructible-from-its-snapshot.md)
  (room membership survives a wake), [ADR-0028](0028-liveness-belongs-to-the-transport.md) (no server
  heartbeat timer on a Durable Object)
- Contrasts with: [ADR-0030](0030-clients-exchange-data-directly-and-the-server-only-brokers.md) — there the
  server leaves the data path; here it is the only writer of the state
- Amended by: [ADR-0032](0032-a-world-may-send-patches-against-its-previous-broadcast.md) (a world may send
  patch frames against its previous broadcast; whole frames stay the default)

## Context

super-line carries requests, events, topics, row collections and CRDT documents, all server-authoritative,
but none of them is a game loop. A real-time game needs one place that owns the state, advances it on a
fixed clock, applies each player's input, and tells everyone the result often enough to look smooth, with
clients hiding the round trip by predicting their own player and drawing everyone else slightly in the past.

Tickflare (MIT, v0.3.0) is a Cloudflare-only library that does exactly this: a Durable Object room ticks a
state, patches go to clients, and its client predicts, interpolates and syncs a server clock. Its documented
numbers (one load machine, short runs, not reproduced) say a room holds 1 000 players at 10 ticks/s on a
third of a core and that tick rate is not billed.

What super-line already gives a game: one authenticated socket with typed, validated requests; rooms whose
broadcast encodes once; a Cloudflare transport where one Durable Object per name is a node and connections
survive hibernation; collections for durable rows; plugin-auth for identity. What it lacks: a timer that
can keep a Durable Object alive (a pending timer blocks hibernation but not eviction after roughly 70–140 s
without an incoming event, and there is no alarm hook), any per-connection plugin state across a wake
(`onConnection` reruns; in-memory state is gone), and a cheap way to send each player a different view.

The driving target is small: about ten signed-in players in a 2D arena, ticking 30/s, sending 10/s.

## Decision

**A game is a world: one JSON state with one writer, the game's own functions, running on the one node
that owns it.** `@super-line/plugin-multiplayer` ships `defineWorld` (state, command, message and profile
schemas, and `initialState` / `onJoin` / `onLeave` / `onCommand` / `onTick` as plain functions that change
the state in place), the contract fragment built from it, the server kit, and a client wrapper.

1. **The server runs the game.** A command is an ordinary request, applied on arrival on a copy of the state
   and answered applied or rejected; a rejection leaves the state untouched. When the game sets a tick rate,
   a fixed-clock loop calls `onTick` (bounded catch-up; the clock restarts with a fresh epoch, never one a
   client already holds). The client predicts its own player by re-running the same functions over the
   latest state and draws everyone else from a snapshot buffer. Clients never report their own positions.

2. **The whole state goes to everyone.** Each send interval the world room receives one frame — tick, clock
   stamp, epoch, the last command each seat had handled, and the state — encoded once. No per-player view,
   no patches in this version. *(Amended by ADR-0032: a kit may opt into patch frames against the previous
   broadcast, still one encoding per room; whole frames stay the default.)*

3. **A world is owned by one node and kept awake by its players.** On Node one process holds many worlds; on
   Cloudflare one Durable Object holds exactly one, named by the world, and the kit is pinned to that name
   (`onlyWorld`) so a join for any other world is refused. A ticking world stays in memory because its
   timer blocks hibernation, and it survives Cloudflare's idle eviction because every seated client sends a
   clock ping — a real request — every few seconds. No alarm, no change to core, server, client or any
   transport.

4. **A seat is held by identity, not by a connection.** It is keyed by the connection's principal, kept for a
   grace period after a drop, and taken by the newest connection for that principal. On a wake, seats are
   rebuilt from the saved row plus membership of the world room, which the connection snapshot already
   restores; the plugin stores nothing per connection.

5. **The world persists as one row** in a server-only collection the fragment declares: state, tick and seats,
   saved every few seconds while ticking and at once on join and leave. A restart may lose one save interval.

6. **Joining is the host's decision.** `authorize` is required, deny-by-default, and turns the joiner into the
   world's typed `profile`; the game sets the player limit.

## Considered and rejected

- **Clients report their own positions and the server only validates them.** Cheaper on the server and no
  prediction to write, but then the game's rules run on every client and the server can only check bounds
  after the fact: collisions between players, a shared ball and anything contested have no single owner,
  and a modified client moves where it likes inside whatever the checks allow. It also contradicts the
  repo's server-authoritative stance for exactly the data a game most needs to be authoritative about.
- **Adopting Tickflare.** It is Cloudflare-only, brings its own socket protocol, identity and resume model
  alongside super-line's, and would give a host two of everything (auth, reconnect, liveness, inspector
  blind spots). The design is borrowed instead — its clock, interpolator and prediction are ported with
  their MIT notice — so the netcode is proven while the wire, identity and storage stay super-line's.
- **Durable Object alarms for the tick or the keep-awake.** super-line has no alarm hook, adding one is a
  change to a published transport, and an alarm per tick is the per-interval wake cost hibernation exists to
  avoid. The client's ping does the same job with no platform change, because a seated player is already
  connected. It stays the documented fallback if pings prove unreliable.
- **Per-player views and patches in the first version.** What Tickflare needed for hundreds of players, and
  the right next step for hidden information or large states. At ten players a whole frame is small, one
  encoding serves everyone, and a client can rebuild from any single frame, which keeps prediction and
  wake recovery simple. Deferred until the whole-state version is measured. *(Patches arrived in ADR-0032,
  opt-in and against one per-world baseline; per-player views remain deferred.)*

## Consequences

- Every frame costs the full state times the number of players. State must stay small; a world whose row
  outgrows the backend's cap (2 MB on Durable Object SQLite) fails its save loudly rather than being split.
- Everyone sees the whole state, so a game with hidden information cannot be built on this version.
- A ticking world on Cloudflare is billed for the time it is in memory, which is the time anyone holds a
  seat; an empty world hibernates or is evicted with its state in the row. A world with no tick hibernates
  between commands.
- Keep-awake depends on clients. A world with only away seats has no pings; it ticks at most for the grace
  period, then empties. If a mid-game eviction is ever observed with pings flowing, the alarm fallback
  becomes a transport change and a new decision.
- A wake or restart rewinds a world by up to one save interval: clients see the tick go back and a new
  epoch, and clear their clocks and buffers. Commands inside the lost interval vanish; there is no
  exactly-once.
- One world lives in one place. A Node cluster that spreads one world's players across nodes is out of
  scope; on Cloudflare the name routing makes it impossible by construction.
- Ported code carries Tickflare's MIT copyright and permission notice in each adapted file and in the
  package's third-party notices.

## Amendment — 2026-11-29, as built

The keep-awake premise above is **unsettled, not established**. The decision assumed a pending timer blocks hibernation but not idle eviction, so client pings were what kept a ticking world in memory. Building it showed otherwise on local workerd: a ticking world's re-armed timer holds the object, and the test runtime refuses to evict it. Cloudflare's lifecycle documentation agrees (a pending timer prevents eviction, for up to 15 minutes per timer); `docs/concepts/hibernation.md` and the Cloudflare how-to say the opposite. Only a real deployment settles it.

The decision is unchanged either way: the ping stays because the client's clock needs it, and alarms stay rejected. What changes is the reason — the ping may be a safety margin rather than the mechanism. Also unknown: whether an object evicted while ticking keeps its hibernatable sockets; if it does not, clients reconnect and resume their seats inside the grace period.
