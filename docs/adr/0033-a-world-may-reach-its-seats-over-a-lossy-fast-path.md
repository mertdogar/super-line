# ADR-0033: A world may reach its seats over a lossy fast path, patched per seat, beside the connection

- Status: Accepted
- Date: 2026-12-06 — designed in an interview, spiked against the real SFU and built the same day; for
  `@super-line/plugin-multiplayer` (next minor) and the new `@super-line/multiplayer-cloudflare` 0.1.0
- Plan: `docs/plans/PLAN-multiplayer-fast-path.md` (with As built)
- Builds on: [ADR-0031](0031-games-run-as-server-ticked-worlds-owned-by-one-node.md) (the server runs the game;
  one node owns a world), [ADR-0032](0032-a-world-may-send-patches-against-its-previous-broadcast.md) (the patch
  format and the frame counter `n`), [ADR-0030](0030-clients-exchange-data-directly-and-the-server-only-brokers.md)
  (WebRTC data channels in this repo; node-datachannel's behaviour)
- Amends: ADR-0032's "one encoding per room" and its rejection of acknowledged per-client baselines, for seats on
  the fast path only

## Context

ADR-0031 sends every frame and every command over the player's connection. Every client↔server transport
super-line ships is ordered and reliable; a WebSocket is TCP, so one lost packet holds up every packet behind
it until it is resent. For a slow game that is invisible. For a fast one (a shooter, a racing game) it is the
wrong trade: the frame being resent is already stale, and the newer frames queue behind it. ADR-0032's patch
frames lean on the same property: one baseline per world is safe because the connection nearly always
delivers every frame.

What fast games need is a route for data that is worthless once late, the newest state and the newest
movement, where a lost packet costs one frame instead of a stall. Browsers have one lossy primitive:
WebRTC data channels with `ordered: false, maxRetransmits: 0`. Cloudflare Realtime SFU relays them, and since
2026-08-13 supports that policy. But only a WebRTC peer can publish or subscribe an SFU data channel, and the
SFU's WebSocket adapter carries media only, so a Durable Object can't be an endpoint.

## Decision

**A world may reach each seated player over a second, lossy route beside the connection. Frames on it are
patches against what that seat acknowledged; commands on it give up their answer; and the world must run
where WebRTC exists.**

1. **Beside, never instead of, the connection.** The fast path carries only state frames and commands the
   world marks `fast(command)`. Joining, seats, messages, the clock and resyncs stay on the connection. A
   player whose fast path fails, or never comes up, plays over the connection. A kit and a client without a
   `fastPath` behave and speak exactly as before.

2. **One route at a time per seat, switched make-before-break.** A seat's frames go over its connection
   until a packet from the seat shows a frame arrived over the fast path; only then do connection frames
   stop. When no newer fast frame is acknowledged for `fastPathFallbackMs` (default 1 s), frames return to the
   connection, whole first. A path that keeps failing to confirm backs off before the next try.

3. **Frames on the fast path are patches against a per-seat acknowledged baseline** (the Quake/Source
   model). Every packet from a seat carries the newest frame it holds; the next frame to that seat is a
   `StatePatch` against that frame, taken from a history of the last 64 baselines, and whole when the seat
   holds none of them. Seats that acknowledged the same frame share one encoding. "One encoding per room"
   from ADR-0032 now holds only for frames over connections, on purpose: on a lossy route a shared baseline
   would make every loss a resync.

4. **A fast command gives up its answer.** The client resends each unconfirmed fast command in every packet;
   the server validates it against the command schema and `fast`, drops duplicates by sequence number, and
   runs it once, in order. The only confirmation is the next frame's acks, which show the world consumed the
   command, not what it decided. `CommandResult` gains a third shape, `{ handled: true, tick }`; a rejection
   on the fast path is never reported. Commands not marked fast stay on the connection, answered as before.

5. **The world must run where WebRTC exists.** The authoritative world is itself the WebRTC peer: it
   publishes each seat's frame channel and subscribes to each seat's input channel. That means a Node server
   with node-datachannel, or one in a Cloudflare Container. A Durable Object world can't use the fast path
   and stays on its WebSocket.

6. **A provider seam, not the SFU inside the plugin.** The plugin knows "send these bytes lossily to a seat"
   and "bytes arrived from a seat" (`FastPathServer` / `FastPathClient`, with `maxBytes` and `down()`), plus
   one request, `mpFast`, that carries the provider's opaque signaling over the connection. It imports no
   WebRTC and no Cloudflare code. `@super-line/multiplayer-cloudflare` is the first provider. The SFU app
   token stays in the server: the server creates each player's SFU session on the player's behalf, so no
   channel name or session id the client holds grants anything.

## Considered and rejected

- **Clients publish their own state through the SFU.** It would have kept Durable Object worlds, since the
  server would only make API calls. But a client-published position can't be validated by the world before
  others see it, which undoes ADR-0031's first decision: the server referees. Rejected.
- **Shared keyframes on one fanned-out channel.** Whole frames over the connection every K ticks, and one SFU
  channel of patches against the latest keyframe, fanned out to every seat. One encoding per world and one
  publication, so it scales further per SFU session. It was the planned fallback if one session could not
  publish a channel per seat. The spike showed it can (about 500 seats per session, 100 seats sustained), so
  the simpler loss model won: with per-seat baselines a lost frame never invalidates later ones, and nothing
  reliable has to arrive every K ticks.
- **The SFU inside the plugin.** Fewer packages, but the plugin would carry WebRTC, a Cloudflare API client
  and credentials for every user, including Durable Object users who can never use it, and the frame model
  could only be tested against the real SFU. The seam keeps the plugin free of both and lets an in-memory
  lossy provider (`test/lossy-fast-path.ts`) drive drop, duplicate, reorder and fallback tests in the fast
  lane.

## Spike evidence (2026-12-06, one busy laptop on one home network, about 13 ms to the SFU)

- One session published and subscribed 100 and 200 channels in one request each; the cap is the endpoint:
  libdatachannel refuses ids above 1023, and the SFU numbers each direction's channels 2, 4, … and 1, 3, …,
  so about 511 each way, about 500 seats per session.
- 100 seats, 1 KB frames 20 times a second and 200 B inputs 30 times a second for 60 s: at least 99.95% of
  frames and all inputs delivered, no SFU errors, about 40% of one laptop core and 16 Mbps out on the server.
  Frames sent all at the tick boundary: p50 36 ms, p99 99 ms; spread over the tick in five slices: p50 18 ms,
  p99 44 ms. One player: p50 13 ms, p99 22–25 ms.
- Every message size up to 256 KB was delivered on a clean path; a message above the smallest maximum a
  subscriber advertised closes that subscriber's channel silently.
- Setup takes about 1.1 s to the first frame; answering the SFU's offer without waiting for ICE gathering is
  required, and each `waitForAck` subscription needs its ack sent more than once.
- Sessions from one public IP connect reliably one or two at a time.

## Consequences

- Fast games get frames without head-of-line blocking, as long as the world runs in Node or a Container.
  Durable Object worlds, the default Cloudflare deployment, can't have it; that split is now documented on
  both pages.
- On a clean network the fast path is not faster: frames detour through Cloudflare's edge.
- A kit with a fast path keeps a baseline, a frame counter `n` and a 64-frame history even with
  `frames: 'whole'`; connection frames then carry `n`. Per-seat patches cost one diff and one encoding per
  group of seats with the same acknowledged frame.
- Host code must handle three result shapes, and a game must only mark replaceable input fast. A rejection
  on the fast path is invisible to the player.
- The world server holds one live SFU session at a time per process, replaced when its channel-id budget is
  spent, and at most about 500 fast seats per process; SFU egress is
  billed ($0.05/GB after 1,000 GB a month).
- Frames above one network packet (about 1,100 bytes, from the 1,280-byte MTU default, not measured) are lost
  if any of their packets is, so large states lose more frames on lossy networks.
- **Unmeasured:** behaviour under real packet loss (the reason the feature exists), any gain over WebSocket,
  and a deployed Container, including whether one reaches the SFU over UDP. The example ran in a Container
  only under `wrangler dev`.
- Known limit: a Durable Object world given a server `fastPath` anyway could run fast commands twice after a
  wake, because the wake rebuild loses the acks. No provider runs in a Durable Object today, so it is left
  unhandled.
