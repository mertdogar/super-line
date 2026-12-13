# Server-ticked worlds

`@super-line/plugin-multiplayer` runs real-time games on a super-line server. This page explains the model behind it and the reasons for its shape, so you can decide whether it fits your game before you wire it up. For the steps, see [Multiplayer worlds](/how-to/plugin-multiplayer), [Run a world on Cloudflare](/how-to/multiplayer-on-cloudflare), and [Measure and tune a world](/how-to/multiplayer-measure-and-tune). To build one from scratch, follow [Build a multiplayer game](/tutorials/build-a-multiplayer-game).

## A world is one state and the game's functions

A **world** is one JSON state. Only the game's own functions change it: `onJoin`, `onLeave`, `onCommand`, and `onTick`, declared together with `defineWorld`. The game also declares the schemas for its state, its commands, and the profile a player joins with. Both the server and the browser import that one definition.

Three roles fall out of that:

- **Players hold seats.** A seat is a place in one world, held by one principal. A world has at most `maxPlayers` of them.
- **Clients send commands.** A command is a small input, such as "move left" or "fire", validated against the command schema and handed to `onCommand`. A client never writes the state.
- **The server sends frames.** A frame is the world's state at a tick, sent to every seated player at the send rate: the whole state, or a patch of what changed (see [Frames: whole or patched](#frames-whole-or-patched)).

The functions change the state in place. A command runs on a copy of the state, so when `onCommand` calls `reject()`, the copy is thrown away and the world is exactly as it was before the command.

Trusted server code has one way in: `worlds.run(id, fn)` runs a function over the state with no player as the sender and the same guarantees as a command. It is how an admin action or a change from outside the game, such as a new map from a database, reaches a live world without breaking the rule that the world's functions are the only writers.

## The server runs the tick

A ticking world advances on a fixed clock: `tickRate` times a second, the server calls `onTick` with a constant `dt` of `1 / tickRate` seconds. The tick is where the game moves things: velocity, cooldowns, collisions.

The server runs it, not the clients, for the same reason super-line is [server-authoritative](/concepts/server-authoritative) everywhere else: there must be one truth. If each client simulated its own copy and reported the results, a modified client could report whatever it liked, and two honest clients with slightly different timing would disagree about who reached the ball first. With the server running the only simulation, a client can only ask for things through commands, the game decides what they mean, and every player sees the same outcome because there is only one.

The cost is latency. A command has to reach the server before it changes anything, and the result has to come back in a frame. Without help, your own character would respond a full round trip after you pressed the key, and everyone else would move in steps at the send rate. The client hides both, as described under [How the client hides latency](#how-the-client-hides-latency).

### A fixed clock with bounded catch-up

The clock is fixed: tick *n* is due at a set time after the clock started, and the server schedules each tick against that time rather than "one period after the last one ran". A late timer doesn't push every later tick back, so the world keeps its rate over minutes of play.

When the process stalls, for example during a long garbage collection pause or a busy event loop, several ticks can fall due at once. The server runs up to five of them back to back to catch up. If more than five are due, it runs five, gives up on the rest, and starts a fresh clock from the current tick. Running every missed tick would make a stalled world run in a burst that players would see as a fast-forward, and a long enough stall would never catch up at all. Skipping is the smaller harm.

### What an epoch is

Each clock has an **epoch**, a random identifier. Frames and clock replies carry it next to the tick. Clients estimate the server's tick from these readings, and the estimate is only valid while the clock it measured keeps running. A new epoch tells the client that the timeline it was tracking has ended and its estimate must start over instead of being averaged with readings from the old clock.

A new epoch begins when a world's clock starts, when catch-up gives up, and when a world is reloaded after a wake. Epochs are random so they never repeat, even across a wake, when the new instance has no memory of the old one's.

A world with no `tickRate` has no clock and no epoch. It changes only when a command arrives, which suits games where nothing moves on its own.

## One node owns a world

A world lives on exactly one node, with no cluster routing between nodes. That is a choice, not a gap waiting to be filled. A tick has to read and write the whole state many times a second, and a state split across nodes would need those nodes to agree on every tick, which costs more round trips than the game has time for. Keeping the state, the clock, and every seat in one process makes a tick a plain function call over memory.

That maps directly onto both hosts:

- **On Cloudflare**, one Durable Object is one world. The object is reached by the world's name, and `onlyWorld` is set to that name, so a socket that reached the object can only ever join its own world. The Worker in front routes only the socket path to the object, because any request wakes it.
- **On Node**, one process hosts many worlds (`onlyWorld: null`). In a cluster of Node processes, every player of a world must reach the same process; super-line does not do that routing for you.

The world map lives in the server kit, so one server runs one world definition. A different game is a different server, or on Cloudflare a different Durable Object class.

## Frames: whole or patched

By default every frame is the full state, encoded once and sent to everyone in the world. A frame that goes missing or arrives late costs nothing, because the next one replaces it entirely, and a player who reconnects or joins late needs nothing special.

The cost is that a frame's size follows the state's size, not how much of it moved. Each frame grows with the state, and the number of frames sent grows with the number of players, so the bytes a world sends grow roughly with the square of its player count. That suits tens of players, not hundreds. It also means a world that keeps a large, mostly still part in its state, such as a map or a layout beside a few moving players, sends that part in every frame.

For such worlds the server can send **patch frames** instead (`frames: 'patch'`): each frame carries only what changed since the previous frame of that world. The design keeps what made whole frames simple:

- **One baseline per world, not per player.** The server remembers the state as of its last frame and diffs against that, so a patch is still encoded once and sent to everyone. The usual alternative, used by games over lossy UDP, remembers what each player has acknowledged and computes a different diff for each one. super-line's transports deliver frames in order, and almost always either deliver every frame or drop the connection, so a connected player nearly always holds the previous frame. A per-player baseline would cost a diff and an encoding per player for a loss that is rare.
- **A counter guards the rest.** A frame can still be lost on a connection that stays open: a WebSocket server configured to drop frames under backpressure (`backpressure: { onExceed: 'drop' }`) does exactly that, silently. So each patch frame is numbered. A client that sees the counter skip ahead asks for the whole state once and ignores patches until it arrives. A counter at or below the one it holds is dropped without a resync, because a join's response and room broadcasts can arrive out of order through a broker adapter such as Redis. Joining, re-joining, a new clock epoch and a wake all start from a whole frame.
- **A patch mirrors the state.** It holds only the keys that changed: a nested patch for an object, `[value]` to set a key, `0` to delete one, and an index-by-index form for an array whose elements kept their places. The format and the diff are ported from Tickflare, like the client pieces below.
- **Clients still see whole states.** The client applies each patch and keeps the parts it didn't touch as the same objects, so a renderer can skip an unchanged map by comparing references, and prediction and interpolation work as before.

The world is still one state. Patches change only how it travels. Whole frames stay the default, because a world where most of the state moves every frame gains little from patches and pays a diff per frame. [Measure and tune a world](/how-to/multiplayer-measure-and-tune#patch-frames) has the numbers to decide with.

### A command is confirmed by a frame, not by its response

Each frame also carries `acks`: for every seat, the highest command sequence number the server has handled (a frame that comes over the fast path carries only the receiving seat's own). That is how a client knows its command has made it into the state it is looking at.

`send()` returns a response too, `{ applied: true, tick }` or a rejection, and it would be natural to treat the response as the confirmation. It can't be. The response and the next frame travel separately, and they can arrive in either order. If the client dropped a command from its pending list when the response arrived, but the frame that includes the command was still on its way, the client would briefly predict from a state that has neither the command nor its replay, and your character would snap back and then forward again. So a command leaves the pending list only when a frame's `acks` cover it, or when it is rejected, or when the request fails. The response is for your code to react to; the frame is what keeps prediction honest.

## The fast path

Every route above runs over the player's connection, and a WebSocket is TCP: one lost packet holds up everything behind it until it is resent. For most of what a world sends, that is right. For a fast game it is not, because some of what a world sends is worthless once late. A frame that arrives after a newer one has nothing to say, and neither does a stick position after the player has moved the stick again.

The [fast path](/how-to/multiplayer-fast-path) is a second, lossy route between the world and each seated player, beside the connection, for exactly that data: state frames and the commands the game marks as fast. It never resends. A lost frame is answered by the next frame, and a fast command rides along in every packet until a frame confirms it. Everything that must arrive stays on the connection: joining, seats, messages, the clock, resyncs. A player whose fast path fails keeps playing over the connection, so the fast path is an addition, never a requirement.

Two things change on that route:

- **A frame is patched against what each seat acknowledged.** The one-baseline-per-world design above rests on the connection delivering every frame in order. A lossy route breaks that assumption on purpose, so on the fast path the world does what games over UDP do: each seat reports the newest frame it holds, and its next frame is a patch against that one. A patch can never depend on a frame the seat doesn't have, however many were lost. The cost is one diff and one encoding per group of seats that acknowledged the same frame, instead of one per world, so "one encoding per room" holds only for frames that go over connections.
- **A fast command gives up its answer.** On the connection, a command is answered applied or rejected. On the fast path, the only news is the next frame's acks, which show that the world consumed the command, not what it decided. The world is still the only authority, and every fast command is validated and run by the same `onCommand`; the player just never hears of a rejection.

The fast path is WebRTC, through the Cloudflare Realtime SFU in the first provider, and only a WebRTC peer can send on it. So the world must run where WebRTC exists: a Node server or a Cloudflare Container. A Durable Object can't be a WebRTC peer, so a world in one stays on its WebSocket. The alternative that would have kept Durable Objects, clients publishing their own state through the SFU, was rejected because the server could no longer referee it.

## How the client hides latency

The client side has three pieces, and together they make a server-run game feel local.

**A server clock estimate.** From the tick and timing in every clock reply and frame, the client keeps a smoothed estimate of which tick the server is on right now. Readings within one epoch are averaged, so a single delayed reading moves the estimate only a little. While seated in a ticking world, the client asks for a reading every few seconds.

**Prediction.** Your own character is drawn from a prediction: the latest frame's state, with every command the server hasn't acknowledged yet replayed through the game's own `onCommand`, and the tick run forward to where a command sent now would land. Every frame throws the previous guess away and makes a new one, so a wrong guess lasts at most until the next frame. Because the browser runs the same functions as the server, prediction is right whenever those functions don't depend on something only the server knows. When the tick does work the client can't repeat, the game passes a separate `predict` function. A correction is glided over one tick, so it bends rather than jumps.

**Interpolation in the past.** Everyone else is drawn a little in the past, blended between two frames the client already holds, using the game's `entity` and `lerp` functions. With a frame every few ticks, drawing at the latest frame would make other players move in steps. Drawing slightly behind means there is almost always a frame on each side of the moment being drawn. At 30 ticks and 10 frames a second, that is about 133 ms plus the network delay. You see your own character in the predicted present and everyone else in the recent past, which is the usual trade in server-run games.

These three pieces are ports of [Tickflare](https://github.com/Giamme/tickflare), an MIT-licensed project by Giamme: its server clock, predictor, and buffered interpolator. The package keeps the license with the ported files and lists them in its third-party notices.

## Seats belong to a principal

A seat is held by the connection's principal, the server's `identify(conn)`, falling back to the connection id when there is no `identify`. With [plugin-auth](/how-to/plugin-auth), the principal is the user id, so a seat follows the account across reloads and tabs.

Tying the seat to the principal rather than the socket gives three behaviors:

- **A short drop doesn't cost the seat.** When a connection drops, its seat is held away for `seatGraceMs` (30 seconds by default). The character stays in the world and other players are told it dropped. The game hears `onLeave` only when the grace runs out. A reconnect within the grace takes the seat back without running `authorize` or `onJoin` again.
- **The newest connection wins.** If the same principal joins from a second connection, the second one takes the seat. That is what a player who opens a new tab expects.
- **The replaced connection is told, and left open.** The first connection gets `closed` with `replaced`, and its handle is closed for good. Its socket is not. Closing the socket would look like a network drop to that client, which would reconnect on its own and join again, and as the newest connection it would take the seat back. Two tabs would then trade the seat forever. Telling the old connection and leaving its socket alone ends the contest after one move.

An away seat still counts toward `maxPlayers` and keeps the clock running.

## Sleep and wake

A world is created on the first join of an id with no saved row. Its state comes from the game's `initialState()`, or from an `initialState(world)` hook on the server kit when the starting state lives outside the game, such as a room's layout in a database. Each world is one row in a server-only collection the plugin declares, holding the state, the tick, and the seats with their profiles. Clients can't read it. The row is written when a player joins or leaves, when a grace runs out, after every applied command in a world without a tick, and every `saveEveryMs` (5 seconds by default) while a world ticks. A crash or restart can lose up to one save interval of a ticking world, because writing every tick would cost far more than the state is worth.

After a restart, the first join loads the world from its row with every seat away, so returning players resume their seats within the grace.

A world with no tick has nothing to do between commands, so on Cloudflare its object can [hibernate](/concepts/hibernation) while its players stay connected. When the object wakes, the plugin reloads each world from its row and binds the surviving connections back to their seats. It does not run `onJoin` again, because those players never left. It starts a new epoch, so clients restart their clock estimates, and sends everyone one fresh frame. A connection whose seat isn't in the row gets `closed` with `lost`.

A ticking world runs a timer for every tick, and a pending timer keeps an object awake. Whether Cloudflare keeps a ticking world's object in memory for as long as it ticks, on a deployed Worker rather than in local development, has not been verified. The periodic save and the wake rebuild are what limit the damage if it doesn't.

## What it deliberately does not do

- **No per-player views.** Every player receives the same frames, whole or patched, so there is no hidden information per player. A card game where each player sees only their own hand doesn't fit; anything in the state is visible to every seated client, including player ids.
- **No world spanning nodes.** A world's player count is bounded by what one node can tick and send.
- **One world definition per server.** One server hosts many worlds of one game, never two games.
- **TypeScript and Unity clients only.** The [Unity package](/how-to/unity-client#join-a-world) speaks the same wire; there is no written wire protocol for other languages yet.
- **No command rate limiting.** A ticking world keeps at most one queued command per tick on the client, but the server doesn't limit how often a client sends. Guard against abusive clients in `onCommand` or in front of the server.

It also has no physics engine, matchmaking, lockstep, spectators, or lag compensation. Collision and game rules are the game's own code.

### When a different tool fits better

- **Latency-critical data that needs no referee.** When two clients only need to pass data to each other, such as a phone acting as a controller for a screen, and neither side needs protecting from the other, [`@super-line/plugin-peer`](/how-to/plugin-peer) sends it directly over WebRTC without a server round trip.
- **Turn-based or low-rate state.** A board game, a lobby, or a shared score changes a few times a minute and gains nothing from a clock, prediction, or interpolation. Plain [collections](/collections/row-collections) or [topics](/how-to/topics) carry it with less machinery, and collection policies can give each player a different view of the rows.

## Next steps

- [Multiplayer worlds](/how-to/plugin-multiplayer): define a world, wire the server and client, and draw it.
- [Run a world on Cloudflare](/how-to/multiplayer-on-cloudflare): one Durable Object per world.
- [Measure and tune a world](/how-to/multiplayer-measure-and-tune): client and server stats, frame sizes, and send rates.
- [Send frames over a lossy fast path](/how-to/multiplayer-fast-path): wire the fast path, and what it costs.
- [Build a multiplayer game](/tutorials/build-a-multiplayer-game): a tutorial from an empty project to a playable arena.
- [Hibernation and resumption](/concepts/hibernation): how a node in a Durable Object sleeps and wakes.
