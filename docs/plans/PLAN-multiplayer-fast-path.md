# PLAN: the multiplayer fast path — lossy frames and commands over Cloudflare Realtime SFU

Status: **locked 2026-12-06.** Decisions settled in a design interview; the spike (step 1) confirmed the
per-seat channel model the same day — see "Spike findings". Decision record: ADR-0033. Builds on `PLAN-plugin-multiplayer.md` and ADR-0031/0032.

## Goal

Fast games (first-person shooters, kart racing) on `@super-line/plugin-multiplayer`. A WebSocket is TCP:
one lost packet stalls every packet behind it. The **fast path** is a second, lossy route between a world
and its seats for the data that is worthless once late: the newest state and the newest movement.

## Facts this plan depends on

| Fact | Source |
| --- | --- |
| Only a WebRTC peer can publish or subscribe an SFU DataChannel. The backend makes API calls; "browser and native endpoints own the corresponding WebRTC channels". | Cloudflare docs, `realtime/sfu/features/datachannels` |
| The SFU WebSocket adapter carries media tracks only (PCM audio, JPEG video), not DataChannels. So a Durable Object cannot be a DataChannel endpoint. | Cloudflare docs, `realtime/sfu/features/media-transport-adapters` |
| A channel fans out one way, publisher to subscribers. At most one subscriber per channel holds `canReply`; a new grant replaces the previous holder. | Cloudflare docs, datachannels + changelog 2026-07-23 |
| Channels support `ordered: false` with `maxRetransmits` or `maxPacketLifeTime` (one of them). Publisher and subscribers must mirror the policy. | Cloudflare changelog 2026-08-13 |
| `waitForAck` closes the gated channel if the subscriber sends nothing within 30 seconds. | Cloudflare docs, datachannels |
| SFU API calls are limited to 50 per second per session. Each session has one SDP state machine, so mutations are serialized. | Cloudflare docs, limits; `cloud-gaming/ARCHITECTURE.md` |
| Browser setup is server-offer: `datachannels/establish` without browser SDP, apply the SFU offer, answer, `renegotiate`, then create subscriptions. | `realtime-examples/cloud-gaming/ARCHITECTURE.md` |
| Getting a Cloudflare Container can take up to ten minutes. | `realtime-examples/cloud-gaming/README.md` |

**Not documented, to be measured by the spike:** maximum DataChannel message size, DataChannels per
session, subscribers per channel, message rate limits, DataChannel pricing, latency.

**Not verified:** that Workers have no UDP sockets (which rules out a pure-JS WebRTC stack in a Durable
Object). The docs search returned nothing.

## Decisions

1. **Data only.** No voice, no video, no cloud-rendered gameplay.
2. **The world is the WebRTC peer.** The authoritative world runs where WebRTC exists and publishes to the
   SFU. Client-published state was rejected: the server could not validate it. A world in a Durable Object
   stays WebSocket-only.
3. **The connection stays mandatory.** Join, seats, messages, clock and resync stay on the existing
   connection. The fast path carries only frames and fast commands. A client whose WebRTC fails keeps
   playing over the connection.
4. **Lag compensation (server rewind) is out of scope.**
5. **One seam in plugin-multiplayer, one provider package.** The plugin knows "send these bytes lossily to
   a seat" and "bytes arrived from a seat". It imports no WebRTC and no Cloudflare code. The provider is
   `@super-line/multiplayer-cloudflare` (`.` server half, `/client` browser half).
6. **Target: Cloudflare Containers.** The world server is a Node server with `node-datachannel`, in an
   image. One Container hosts many worlds (`onlyWorld: null`); a small Durable Object records which
   Container holds which world. One Container per world was rejected for its cold start.
7. **Frames are patches against a per-seat acknowledged baseline** (the Quake/Source model). The world
   publishes one channel per seat. A frame is a `StatePatch` against the last frame that seat acknowledged;
   the ack rides in the seat's input packets. The "one encoding per room" rule now holds for WebSocket
   worlds only. Fallback if the spike shows one session cannot publish enough channels: a whole frame over
   the connection every K ticks, and one fanned-out channel of patches against the latest keyframe.
8. **Fast commands.** The world definition marks command kinds as fast. The client resends its
   unacknowledged fast commands in every packet; the server drops duplicates by sequence number; the only
   confirmation is the ack in the next frame; a rejection is never reported. Unmarked commands stay on the
   connection, answered `applied` or `rejected` as today.
9. **Signaling and credentials.** The SFU app id and token live only in the server. The client asks over
   its connection through one new request in the multiplayer fragment whose payload only the provider
   understands. The server creates the client's SFU session, so it knows which input channel belongs to
   which seat. Every input packet carries the epoch; a stale one is dropped. No channel name or session id
   grants anything.
10. **One path at a time per seat.** While a seat's fast path is up, the world sends it no frames over the
    connection. With no ack from the seat for a set time (working value 1 second), the world returns to
    connection frames for that seat, whole frame first.
11. **JSON in v1,** behind an internal encoder so a binary encoding can replace it with no API change.
12. **No per-player filtering and no packet budget in v1.** The per-seat channels leave room for both.
13. **Reconnect.** The fast path belongs to one connection. A dropped connection closes its SFU session
    and the seat's grace period runs as today. A returning connection opens a fresh session and starts
    from a whole frame. A new epoch resets every seat's baseline with a whole frame. If only WebRTC fails,
    the client retries the fast path with backoff.
14. **Public surface, three additions.** A `fastPath` option on `multiplayer({ ... })`, a `fastPath`
    option on `multiplayerClient(...)`, a per-command flag in the world definition. `world.stats()`
    reports whether the fast path is up, plus loss and fallback counts. A game that passes no `fastPath`
    behaves exactly as today: a minor release.
15. **Physics is the next effort, not this one.** The fast path assumes nothing about physics; a frame
    stays whatever the world definition says the state is. Candidate engine for later: Rapier (its
    determinism and snapshot claims are unchecked).

## `@super-line/multiplayer-cloudflare`

Server half (`.`), runs in the Container:

- SFU API client: session create, `datachannels/establish`, `renegotiate`, `datachannels/new`,
  `datachannels/update`, close. Holds the app id and token.
- The world server's own peer: one `node-datachannel` connection and one SFU session per process (several
  sessions if the spike shows a per-session channel cap).
- Per seat: publish one unreliable frame channel, subscribe to the seat's input channel; close both on
  leave.
- A call queue: serialized per session, batched under the 50 requests/second cap.
- Cleanup on leave and shutdown; "already gone" is success.

Client half (`/client`), runs in the browser:

- One `RTCPeerConnection`, server-offer flow.
- Two negotiated channels, `ordered: false, maxRetransmits: 0`: subscribe to the frame channel, publish
  the input channel.
- Retry with backoff.

Not in the package: game logic, patch encoding, seats, credentials in the browser half, the Container
image or Worker code (those belong to the example). `node-datachannel` is a peer dependency of the server
half only.

## Order of work

1. **Spike against the real SFU** (throwaway, about one day): one Node publisher, N input channels, the
   bot runner. Measures maximum message size, channels per session, and latency under packet loss against
   WebSocket. Reports how often a JSON patch exceeds one packet.
2. **The seam in plugin-multiplayer:** per-seat baselines, fast commands, fallback, and an in-memory lossy
   provider that drives fast-lane tests of drop, reorder, duplicate and fallback.
3. **`@super-line/multiplayer-cloudflare`,** with a manual test script (the real SFU needs credentials, so
   it stays out of the test lanes).
4. **A new Container example,** separate from `examples/game-arena`, which stays the Durable Object demo.
5. **Docs and all four `skills/super-line/` files.**

## Out of scope

Lag compensation, physics, binary encoding, per-player filtering, packet budgets and priority, voice and
video, a direct-WebRTC provider without the SFU.

## Spike findings (2026-12-06)

Run with node-datachannel 0.32.3 on Node 24, every peer on one busy laptop on one home network (12.6 ms
ping to the SFU). Scripts were throwaway. **Not measured:** behaviour under packet loss, any comparison with
WebSocket, JSON patch sizes, Container CPU.

### Results

| Question | Result |
| --- | --- |
| Channels one session can publish / subscribe | 100 and 200 worked in one request each. The SFU accepted 1,280. The cap is the endpoint: the SFU numbers published channels 2, 4, … and subscriptions 1, 3, …, and libdatachannel refuses ids above 1023 — about 511 each way, so about 500 seats per session. |
| Per-seat model at 100 seats | Viable. Frames 1 KB at 20/s and inputs 200 B at 30/s for 60 s: ≥ 99.95 % of frames and 100 % of inputs delivered, no SFU errors, no throttling. Server: about 40 % of one laptop core, 16 Mbps out. The keyframe fallback in decision 7 is not needed. |
| Latency, one player | Frames p50 13 ms, p99 22–25 ms; inputs the same. No loss, no reordering. |
| Latency, 100 players | Frames sent all at the tick boundary: p50 36 ms, p99 99 ms. Spread over the tick in 5 slices: p50 18 ms, p99 44 ms. |
| Message size | Every size to 256 KB delivered on a clean path. Hard ceiling 262,144 bytes (libdatachannel's advertised maximum; one byte more throws locally). Median latency rises with size: 14 ms at 1 KB, 34 ms at 16 KB, 57 ms at 64 KB. One packet holds about 1,100 bytes (from the 1,280-byte MTU default, not measured). |
| Setup | Session to connected 0.64–0.82 s; to first frame about 1.1 s. 100 joins at once: ready in 0.5 s batched, up to 17 s one call at a time. |
| API rate cap | The documented 50 requests/s per session was not enforced (217/s sustained). |
| Pricing | $0.05 per GB of egress after 1,000 GB free per month, shared with TURN. 16 Mbps is about 7.2 GB per hour. Whether Container-to-SFU traffic is also billed as Container egress is not stated. |
| UDP in Workers / Containers | Still unverified. Workers docs describe outbound TCP only. The only evidence a Container reaches the SFU over UDP is Cloudflare's cloud-gaming example. |

### Requirements the spike added

1. **Answer the SFU offer at once.** The offer is ice-lite with its one candidate inline. Apply it, read the
   local description immediately, send it to `renegotiate`. Waiting for ICE gathering costs about 10 s. This
   holds for the server peer and the browser.
2. **Every subscription uses `waitForAck: true`, and the subscriber sends the ack 2–3 times** about 30 ms
   apart once its channel opens. Without it the SFU forwards before the subscriber has created its channel
   and the subscription dies (10 of 20 in the test). The ack travels on the unreliable channel, so one copy
   can be lost. Both directions need it.
3. **Never send a message larger than the smallest maximum a subscriber advertised.** A larger one closes
   that subscriber's channel silently, with no error event. Frames above the link's limit go over the
   connection.
4. **Spread a tick's frame sends** over the tick instead of sending every seat's frame at the boundary.
5. **Batch and queue API calls per session.** One request is all-publish or all-subscribe; 256 publish
   entries, 200 subscribe entries and 100 close ids each worked in one request. Check `errorCode` on every
   item: per-item errors arrive with HTTP 200.
6. **Timeouts on every call.** Typical calls take 80–230 ms; a few took 13–17 s. One slow call must not
   hold up other joins.
7. **There is no session-close call.** A session ends with its PeerConnection. When a seat leaves, the
   server closes that seat's frame channel by id (it stays active otherwise); the seat's input subscription
   closes by itself within about 15 ms. `close_track_error` and HTTP 410 count as success.
8. **Sessions from one public IP connect one or two at a time.** Three or more at once lose their first
   connectivity checks and connect only on retries of 1.5–15 s, or fail. Whether the home router or the SFU
   drops them is unknown. This binds bot runners, players behind one shared address, and a server opening
   several sessions.
9. **node-datachannel spells unreliable delivery `unordered: true`,** not `ordered: false`.

### API shapes used

Base `https://rtc.live.cloudflare.com/v1/apps/{appId}`, `Authorization: Bearer <token>`.

| Step | Request | Response |
| --- | --- | --- |
| New session | `POST /sessions/new`, no body | `201 {"sessionId"}` |
| Establish (once per session) | `POST /sessions/{id}/datachannels/establish` `{"dataChannel":{"location":"remote","dataChannelName":"server-events"}}` | `200 {"requiresImmediateRenegotiation":true,"dataChannel":{"dataChannelName":"server-events","id":0},"sessionDescription":{"type":"offer","sdp"}}` |
| Answer | `PUT /sessions/{id}/renegotiate` `{"sessionDescription":{"type":"answer","sdp"}}` | `200 {}` — then wait for `connected` before creating channels |
| Publish | `POST /sessions/{id}/datachannels/new` `{"dataChannels":[{"location":"local","dataChannelName","ordered":false,"maxRetransmits":0}]}` | `200 {"dataChannels":[{"location":"local","dataChannelName","id"}]}` |
| Subscribe | same path, `{"dataChannels":[{"location":"remote","sessionId":"<publisher>","dataChannelName","ordered":false,"maxRetransmits":0,"waitForAck":true}]}` | `200 {"dataChannels":[{"location":"remote","sessionId","dataChannelName","id"}]}` — the publication must exist and its publisher be connected first |
| Close | `PUT /sessions/{id}/datachannels/close` `{"dataChannels":[{"id"}]}` | `200`; an unknown id returns an item with `errorCode: "close_track_error"` whose other fields are unreliable — match by id |

Each peer creates its channel `negotiated: true` with **its own** id from the response (the same channel
has different ids on publisher and subscriber) and the same delivery policy. Id 0 is the SFU's own
`server-events` channel. A call on a session whose PeerConnection is gone blocks about 5 s and returns
`410`; an unknown session id returns `425` after about 11 s.

## As built (2026-12-06)

Built as decided above, with ADR-0033 as the record. Where the build departs from the decisions, the package
outline, or the spike's requirements:

### The seam in plugin-multiplayer

1. **Public surface: more than three additions** (decision 14). Beside `multiplayer({ fastPath })`,
   `multiplayerClient(…, { fastPath })` and `defineWorld({ fast })`: `fastPathFallbackMs` (default 1 000); the
   `mpFast` request carries a plugin-owned `link` number beside the opaque `signal`, so the server can tell more
   setup for the current link from a new link; `mpCommand` gains an optional `before` (below); `CommandResult`
   gains a third shape; the provider interfaces (`FastPathServer`, `FastPathServerLink`, `FastPathClient`,
   `FastPathLink`) are exported; and the stats gain fields (below). `fastPath` is ignored in a world with no
   `tickRate`. A kit without `fastPath` is byte-identical on the wire.
2. **Fallback is driven by frames seen on the fast path, not by any ack** (decision 10). Packets carry `fast`,
   the newest frame number that arrived over the fast path, beside `ack`, the newest frame held from either
   route. Switching is make-before-break: a packet from a seat off the fast path starts a try (fast frames go
   out, connection frames continue); a packet whose `fast` reaches the try's first fast frame confirms it, and
   only then do connection frames stop. A confirmed seat whose `fast` stops advancing for `fastPathFallbackMs`
   falls back, whole frame first, and may try again on the next packet; an unconfirmed try ends silently and
   the next waits `fastPathFallbackMs × 2^tries`, at most 30 s. Using `ack` would let a frame that came over
   the connection confirm a dead fast path. The client also drops its link when no frame of any kind arrives
   for max(2 s, 3 000 / sendRate ms).
3. **"Whole first" is two whole frames in practice:** the ack of the first whole fast frame is still in flight
   when the next frame is cut. After that, each frame is a patch against the seat's acked frame, from a history
   of 64 baselines (whole when the acked frame has fallen out).
4. **With a fast path, the kit keeps `n`, the baseline and the history even in `frames: 'whole'`,** and
   connection frames carry `n`; every numbered state a client holds equals the server's history entry for
   that number. A fresh epoch sends a whole frame.
5. **Per-connection sends.** While any seat is confirmed on the fast path or coming back from it, connection
   frames go to each other seat with `toConn().emit` instead of one room broadcast (the room has no "all
   except"); the same frame object, encoded per connection. A fast frame's `acks` hold only the receiving seat's
   entry (added after the build, to save 45 bytes per other seat in game-kart): its body is encoded once per
   baseline and each seat's head is written in front of it.
6. **Fast command results** (decision 8 kept its meaning, the type changed). `CommandResult` is a three-way
   union: `{ applied: true, tick }`, `{ applied: false, code, reason? }`, and `{ handled: true, tick }`, each
   leaving the other key undefined; `CommandAnswer` is the connection-only pair. A fast command a frame acks
   resolves `handled` with an estimated tick; one given up when the client leaves the fast path, or the handle
   closes, resolves `{ applied: false, code: 'UNCONFIRMED' }` and is not resent over the connection. Client
   stats gain `commandsHandled`.
7. **Order across the two routes.** One sequence counter for both. A connection command carries the
   unconfirmed fast commands in `before` (at most 64), which the server runs first, in seq order, deduped like
   packets, so no fast command is dropped as stale behind it. A fast command numbered after a connection
   command still in flight is held out of packets until that command settles. With 64 fast commands
   unconfirmed, the next one goes over the connection.
8. **Retry and backoff live in the plugin's client, not the provider** (the package outline put them in the
   browser half): 1 s after a failure, doubling to 30 s, reset by the first fast frame; 10 s for a link to come
   up; `NO_FAST_PATH` from the server stops retries for that handle. The server refuses a new link while the
   seat's current one is younger than 500 ms (`CONFLICT`).
9. **Validation.** The server checks each packet's shape (epoch, optional `ack` and `fast`, at most 64
   `[seq, command]`), drops a packet from another epoch, and validates each command against the command schema
   and `fast`; a command that fails is not run, but its seq is acked so the client stops resending it. The
   client puts at most 32 commands in a packet. The client does not validate fast frames against the state
   schema.
10. **Prediction lead.** A fast command gets no `applied` reply, so the client feeds the predictor the same
    estimated tick when a frame acks it; without that, a game whose commands are all fast never learns its lead.
11. **A link's size limit** (spike requirement 3, generalized). `FastPathLink.maxBytes` is read on every send. A
    frame too large for a seat's link goes to that seat's connection whole, for that frame only, and is not a
    fallback (`fastFramesTooLarge`). A packet keeps the longest prefix of its oldest commands that fits
    (`fastPacketsTrimmed`); a fast command that would not fit a packet alone goes over the connection
    (`fastCommandsTooLarge`).
12. **Stats.** Server, with `stats: true` and a fast path: `fastSeats`, `fastFallbacks`, `fastFrameBytes`,
    `fastFramesSent`, `fastFramesTooLarge`; `frameBytes` and `framesSent` then count connection frames only, and
    `frameBytes` / `fastFrameBytes` read 0 when a send carried no frame on that route. Server stats ride only in
    the `mpClock` reply; no frame on either route carries them.
    Client: `fastPath`, `fastFramesLost`, `fastFallbacks`, `fastPacketsTrimmed`, `fastCommandsTooLarge`,
    `commandsHandled`; `frameBytes` covers the latest frame on either route.
13. **Decision 13's "a dropped connection closes its SFU session" is not what happens:** the SFU has no
    session-close call (spike requirement 7). On a drop the plugin closes the seat's link; the provider closes
    that seat's channels on the server's shared session, which stays up, and the player's own SFU session ends
    with the player's peer connection. The rest of decision 13 holds: a returning connection rejoins from a
    whole frame and opens a new link.
14. **Known limit, left unhandled:** a world in a Durable Object given a server `fastPath` could run fast
    commands twice after a wake, because the wake rebuild loses `acks`. No provider runs in a Durable Object.

### `@super-line/multiplayer-cloudflare`

1. **One live SFU session and one peer at a time per process,** made on first use and again if it dies or is
   retired; not "several sessions at once if the spike shows a per-session cap". The process takes at most 500 fast seats (`MAX_SEATS`); an open past
   that fails and the player stays on the connection. A call whose outcome is unknown (timeout, network) may still hold a channel id; those
   ids count against the session, which retires (takes no new seats, closes when its last seat leaves) once
   they could fill it or the peer refuses a channel id as too high, and a fresh session takes new seats.
2. **Signaling** is three steps through `mpFast`: `open` → the SFU's offer for the player's session (which the
   server created), `answer` → `answered`, `connected` → the client's two channel ids and the server's
   `maxBytes`.
3. **No explicit 50-requests-per-second limiter.** Calls are serialized per session and batched (256 publish,
   200 subscribe, 100 close entries per request); a batch the SFU refuses as a whole is retried one entry at a
   time (a guard only: per-item errors arrive with HTTP 200, and the real SFU did not fail a whole batch for one
   bad entry). Every call has a timeout (`timeoutMs`, default 10 s); a seat's setup has 15 s.
4. **Closing ids.** An id on a session is freed only by our own close (a subscription whose publisher died
   stays inactive and keeps its id), and ids are handed out lowest-free. So a seat's release closes its local
   channels and waits for their close events before closing the frame and input ids at the SFU, and never
   leaves an id unclosed; each one is a slot of the session's roughly 500-id budget. Closing the input
   subscription's id on the server session is therefore required. Spike requirement 7's "the seat's input
   subscription closes by itself within about 15 ms" was the local channel's close event, not the SFU freeing
   the id.
5. **Additions not in the outline:** frame pacing (a burst of n frames goes out in slices of max(20, n/5), at
   most 10 ms apart, so a burst of 20 or fewer leaves at once), and backpressure (a seat whose frame channel
   still holds more unsent data than the new frame's size skips it; `framesDropped` counts it). `maxBytes` is the smallest
   of 64 KiB (the SFU's real limit, measured: 65,536 bytes pass, 65,537 close the channel), both ends' SDP `max-message-size`, and the transport's SCTP maximum.
6. **Tests:** the package runs in the fast lane against an in-process fake SFU (`test/fake-sfu.ts`); the real
   SFU only through `scripts/e2e.ts` (`pnpm e2e`), which needs credentials and stays out of every lane.

### `examples/game-arena-fast`

1. **One Container for every world, no world → Container record** (decision 6 planned a small Durable Object
   recording which Container holds which world). The Worker always asks for the Durable Object named `arena`,
   which starts the one Container with internet access and the SFU secrets as environment variables and
   forwards the socket to it. The README describes what a multi-Container record would take.
2. **Never deployed.** Checked on one laptop against the real SFU: `pnpm dev` in Chrome, the bench at 2 and 10
   players with and without `--no-fast`, the image run locally, and `wrangler dev` with the Container. Not
   checked: a deployed Worker and Container, other browsers.
3. The world marks its only command fast (`fast: () => true`), runs `frames: 'patch'` and `stats: true`, and
   starts without SFU credentials with the fast path off. The bench joins bots two at a time (spike
   requirement 8) and fails a fast-path run on any fallback or any frame over the WebSocket while it measures.
