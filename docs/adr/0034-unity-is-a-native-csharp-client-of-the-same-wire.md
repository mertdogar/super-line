# ADR-0034: Unity is a native C# client of the same wire, and a world's rules are mirrored for prediction

- Status: Accepted
- Date: 2026-12-06, for the Unity client package (`unity/com.superline.client`)

## Context

A game built in Unity needs to talk to a super-line server running `plugin-multiplayer`, `plugin-auth` and the
`multiplayer-cloudflare` fast path. The client halves of those packages are TypeScript, about 3,400 lines, and the
multiplayer client predicts by running the world's own `onCommand` and `predict ?? onTick` on the client. Unity
targets desktop and mobile through IL2CPP, where there is no JIT. The wire is text JSON frames over a plain WebSocket,
with the handshake params (`role` among them) in the URL query. The fast path needs WebRTC data channels; Unity's `com.unity.webrtc` 3.0 supports Windows
x64, macOS Apple Silicon, Linux, iOS and Android ARM64, not WebGL, and lists Unity 6000.3.

## Decision

**The Unity client is a native C# rewrite of the client halves, speaking the existing wire. The server stays
TypeScript, unchanged. A world's rules exist in C# only as optional [prediction rules].**

1. **Native C#, not an embedded JS engine.** Two assemblies: `SuperLine.Core` (.NET Standard 2.1, no `UnityEngine`
   reference: wire, client, multiplayer, auth, patches, fast-path logic) and `SuperLine.Unity` (main-thread
   dispatch, the `com.unity.webrtc` fast-path provider, `PlayerPrefs` token storage). Dependencies:
   `ClientWebSocket`, `com.unity.nuget.newtonsoft-json`, `com.unity.webrtc`. Minimum Unity 6000.3.
2. **Game-only scope.** Requests, events, topics, reconnect, heartbeat, typed errors; multiplayer (seats, commands,
   clock, prediction, interpolation, whole and patch frames, stats, fast path); auth (email/password, stored
   access token, guest, server-minted assertions via a `ResolveToken` callback). No collections, CRDT docs, chat,
   peer or client tap.
3. **State is a JSON DOM inside, typed outside.** The library applies patches to and acks against a JSON DOM; the
   game reads a typed `TState` deserialized once per received frame.
4. **Prediction rules are optional and never authoritative.** A world mirrored through `IWorldRules<TState,
   TCommand>` gets full prediction; without it the client shows its own player from frames. A helper generates
   test vectors from the TS world so the two can be checked against each other.
5. **Hand-written DTOs and a generic request API.** No codegen in v1; a misspelt method surfaces as `NOT_FOUND`.
6. **The TS server is the test oracle.** `pnpm test:unity` runs `dotnet test` against a real TS fixture server in
   `unity/test-server/`; it is outside `pnpm test` so the existing lanes never need the .NET SDK. The real-SFU check
   is a manual PlayMode e2e, like `pnpm e2e`.
7. **Released by git tag** `unity-v<x.y.z>`, installed as a UPM git URL with `?path=unity/com.superline.client`;
   outside `packages/`, so the npm manifest and changelog guards do not apply.

## Consequences

- The wire protocol now has a second implementation. A wire change in core, the multiplayer plugin, auth or the
  fast path is not done until the C# client follows; `pnpm test:unity` is what notices.
- A game's rules are written twice when it wants prediction. A mismatch costs a correction, not correctness.
- WebGL builds have no fast path and are not a target of this package.
- No end-to-end types: the C# side trusts hand-written DTOs to match the contract.

## Rejected alternatives

- **Embedding a JS engine** (Jint, PuerTS, ClearScript) to run the TS bundle. Less code, and the world's rules would
  run unchanged, but IL2CPP and iOS have no JIT, it needs shims for `structuredClone`, WebSocket and WebRTC, and it
  puts a second garbage-collected heap in the game loop.
- **A WebGL-only bridge** to the real TS client through a `.jslib`. Cheapest, but the game ships native.
- **Codegen from the contract's Standard JSON Schema.** Deferred, not refused: a game has few messages, and it can be
  added later without changing the runtime.
- **Typed state patched by reflection.** Faster, but fragile against patch shapes that replace whole arrays and
  delete keys.

## Amendment, 2026-12-06: Unity Web becomes a target

Decided for the kart example (`docs/plans/PLAN-game-kart.md`) and built in package version 0.2.0. The game ships on
macOS and in the browser from one Unity project, so `SuperLine.Unity` gains two Web-only implementations behind the
existing seams: a WebSocket transport and a fast-path provider, both over a `.jslib` bridge to the browser's own
`WebSocket` and `RTCPeerConnection`. The game's code does not change between targets.

Unity Web has no threads: `System.Threading` timers never fire and the thread pool hangs the player. So
`SuperLine.Core` takes every timer and continuation from one seam, `IScheduler` (`Scheduler.Default`, or
`SuperLineClientOptions.Scheduler` per client). The default keeps the thread-pool behaviour; on Web `SuperLine.Unity`
installs one that runs from the player loop. Core therefore never uses `new Timer`, `Task.Delay`, `Task.Run`,
`ConfigureAwait(false)` or `ContinueWith(TaskScheduler.Default)`; the .NET lane cannot notice a violation, only a Web
player can. Timeouts, reconnects and clocks move only while the player runs frames, so a hidden tab holds them.

This replaces the consequence "WebGL builds have no fast path and are not a target of this package"; the rejected
"WebGL-only bridge" stays rejected, because the bridge carries bytes for the C# client and does not run the
TypeScript client. Checked in headless Chromium only; no automated test covers the `.jslib`.

[prediction rules]: ../../CONTEXT.md
