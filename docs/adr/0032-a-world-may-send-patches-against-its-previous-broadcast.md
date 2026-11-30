# ADR-0032: A world may send patches against its previous broadcast, and still holds one state

- Status: Accepted
- Date: 2026-11-30, for `@super-line/plugin-multiplayer` 0.2.0
- Amends: [ADR-0031](0031-games-run-as-server-ticked-worlds-owned-by-one-node.md) decision 2 ("the whole
  state goes to everyone") and its rejected alternative "per-player views and patches in the first version"

## Context

ADR-0031 chose whole-state frames, one encoding per room: each send interval every seated player gets the
full state. It deferred patches until the whole-state version was measured. Its consequence was stated
plainly: every frame costs the full state times the number of players, so the state must stay small.

The first real consumer does not have a small state. Its world holds a 54 KB layout beside avatars that
change every tick. The layout changes a few times a session; the avatars change every frame. A whole frame
is about 55 KB, so at 10 frames a second each client receives about 540 KB/s, almost all of it a layout
that did not change. The bytes scale with the state's size, not with how much of it moves.

Splitting the world does not suit this consumer either (see the last alternative below). What it needs is
for a frame to cost what changed.

## Decision

**A world may send patch frames: what changed since the previous broadcast frame of that world. The world
still holds one state, and whole frames stay the default.**

1. **Opt-in per kit.** `multiplayer({ frames: 'patch' })`; the default is `'whole'`. A 0.1.0 host that
   changes nothing behaves and speaks the wire exactly as before. A 0.2.0 client understands both modes
   with no option.

2. **One baseline per world, not per client.** The server keeps a copy of the state as of its last
   broadcast, diffs the current state against it, broadcasts the patch encoded once to the room, then
   applies the patch to the baseline (cloning only the values the patch sets). Every frame carries a
   per-world counter `n`. A client that sees `n` skip ahead drops the patch, asks once for a whole frame (by
   calling `mpJoin` again on the connection that holds the seat, which seats nobody and fires no `onJoin`)
   and ignores patches until it lands. A patch at or below the latest `n` is dropped without a resync,
   because a join's response and room broadcasts can arrive out of order through a broker adapter such as
   Redis. Patches are ignored while a join or resync is in flight.

   The counter is needed because a broadcast can be lost on a connection that stays open. Verified:
   `webSocketServerTransport({ backpressure: { onExceed: 'drop' } })` drops frames silently. Possible in
   principle, not reproduced: HTTP long-poll can lose a batch if a poll response fails in flight.

3. **The patch format and the diff are ported from Tickflare** (MIT), the same project the client's
   clock, prediction and interpolation buffer were ported from (ADR-0031). A patch is plain JSON that
   mirrors the state's shape and holds only changed keys, each as a nested patch object, `[value]` to set
   the key, `[changes, length]` for an array whose elements kept their places (new length plus by-index
   element changes), or `0` to delete the key. An array whose elements shifted is sent whole as `[value]`.
   A state whose root is not a plain object always goes whole. An empty patch is still sent, because the
   frame also carries the tick, clock stamp and acks. Porting a format already proven in a game library,
   rather than inventing one, keeps the client-side apply small and dependency-free.

4. **Every whole frame equals the baseline at its `n`.** A join, a rejoin and a resync first cut a broadcast
   synchronously, then return the whole state at that same `n` with no await between. Otherwise a value that
   changed and changed back between the last broadcast and the join would be missing from the next patch.
   A wake rebuild and a new clock epoch broadcast a whole frame to the room.

5. **The client applies a patch with structural sharing.** Subtrees the patch does not touch keep their
   object identity, so a renderer can skip the 54 KB layout by an identity check. `world.state`, the `frame`
   event, prediction and interpolation still see whole states; there is no new client API. Applying a patch
   needs nothing beyond ECMAScript built-ins, because one consumer runs the client in a bare V8.

6. **The format does not assume diffing.** A later release may build the patch from write tracking instead
   of a diff, with no wire change.

## Considered and rejected

- **Acknowledged per-client baselines, as in Quake 3 and Unity Netcode for Entities.** Each client acks
  the last snapshot it received and the server diffs against that, per client. That machinery exists
  because those games run over lossy UDP, where a client can miss any snapshot. super-line's transports
  deliver in order, and lose a frame on an open connection only in rare, configured or failure cases (see
  decision 2), so the previous broadcast is nearly always every connected client's baseline. A per-client
  baseline would cost one diff and one encoding per client, and memory per client, on every frame to
  guard against a loss that is rare. The frame counter and a resync cover it: a lost frame, a join racing
  a broadcast, or a bug.
- **Write tracking through proxies, as in Colyseus and Immer.** Cost proportional to the changes, not to
  the state, which is better than diffing for large states that change a little. But world functions would
  receive proxies instead of plain objects, which changes what game code can do with the state, and it
  touches the copy-and-restore that makes `reject()` safe and the predict code shared with the client. It
  stays a later option: write tracking can produce the same Tickflare-format patch, so it can replace the
  diff without a wire change.
- **Schema-driven binary encoding, as in Colyseus.** The smallest frames, but a much larger change: an
  encoder per schema library, a decoder on every client, and a wire that is no longer JSON. Patch frames
  remove the bytes that did not change; encoding what did change more tightly is a separate step if it is
  ever needed.
- **Putting the slow part in a CRDT document collection beside the world.** The layout would live in a
  document, the avatars in the world. A world has one writer, so the merging a CRDT pays for is unused. The
  Yjs client engine may not run where the consumer's client runs (a bare V8 with only ECMAScript
  built-ins). The state and the document save separately, so after a crash they can disagree. And it splits
  "one state holds everything" into two models with two lifecycles, two subscriptions and two failure
  modes, which every game function that reads both would have to reconcile.

## Consequences

- Bandwidth follows what changes. In the consumer's world a frame drops from about 55 KB to the size of
  the avatars. A world where most of the state changes every frame gains little and pays a diff per frame,
  so whole frames stay the default.
- The server keeps one extra copy of each world's state (the baseline) and walks it every frame. The walk
  is proportional to the state's size, not to the change; write tracking is the known fix if that walk ever
  shows in a profile. Measured on one machine, a heavily loaded laptop: on a ~51 KB state (50 players, 247
  objects, 60 walls) where only the players change, one diff plus baseline update took 0.35 to 0.39 ms on
  average and about 1 ms at p99.
- Client and server `frameBytes` report the frame as sent on the wire, so under patch mode they measure the
  patch, not the state.
- The ported patch code carries Tickflare's MIT notice in its file and in the package's third-party notices,
  as the client's ported files already do.
- Hidden information is still impossible: a patch frame is still one encoding for the whole room.

## Related additions in the same release

Three smaller additions ship with this, each opt-in:

- **A seed hook.** `multiplayer({ initialState: (world) => state })` builds a new world's state from
  outside, for example from a database, given the world id. It runs only when a world is created (no row,
  not in memory), may be async, must return state that passes the schema, and a throw fails the join
  without creating a world. Concurrent first joins share one call. `defineWorld`'s `initialState()` stays
  required, because the client and the JSON check use it.
- **`worlds.run(id, fn)`.** Trusted server code changes a live or saved world with the same guarantees as a
  command (runs on a copy, a throw leaves the state untouched, then the world is saved and framed). It
  never creates a world.
- **`worlds.removeSeat(id, player, { reason })`.** Ends a seat now: `onLeave` runs, the connection gets
  `mp.closed` with reason `removed` and the host's `detail`, and its socket stays open for the same reason
  as `replaced`.

Deferred: migrating a saved row whose state no longer fits the schema. A load still fails with
`STATE_INVALID` until the host fixes or deletes the row.
