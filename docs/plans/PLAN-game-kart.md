# PLAN: game-kart — a kart racer with Jolt physics on the server and in Unity

Status: **built 2026-12-07**, all five steps; see "As built". Decisions settled in a design interview on 2026-12-06. Builds on
`PLAN-multiplayer-fast-path.md`, ADR-0031, ADR-0033 and ADR-0034 (amended for WebGL by this plan).

## Goal

Prove that a physics game runs on `@super-line/plugin-multiplayer` with the Unity client: a kart racer whose
authoritative simulation is Jolt Physics in a Node server, and whose Unity client predicts its own kart with
Jolt too. It is an example. No package gains physics, and `plugin-multiplayer` does not change.

## Facts this plan depends on

Measured on one laptop (Apple M1 Max, Node 24, load average 8–12, so pessimistic) unless a source is given.

| Fact | Source |
| --- | --- |
| `jolt-physics` 1.1.2 (Jolt 5.7.0) loads in Node 24 in every flavour; `Step` is synchronous; init about 53 ms. | Jolt spike |
| Tick cost on one thread at 1/30 s: 100 bodies 0.10 ms p50, 500 bodies 3.2 ms p50 / 7.2 ms p99, 2000 bodies 23.7 ms p50. | Jolt spike |
| Reading all transforms out costs 0.16 ms at 500 bodies; as JSON rounded to 3 decimals they are 29 KB. | Jolt spike |
| One module instance has a fixed 128 MB heap: 6 worlds with default settings. One `initJolt()` per world works: 20 instances, 225 MB. | Jolt spike |
| `ContactListenerJS` throws in the multithreaded build. | Jolt spike |
| A deployed Cloudflare Container reaches the SFU over UDP. Fast path up for 2 of 2 and 10 of 10 bots, 0 frames lost in 20 s, frame latency p50 7–10 ms against 18–20 ms over WebSocket only. Cold start: join 9.3 s, fast path 11.5 s. One location, clock estimate. | `game-arena-fast` deployed once and deleted, 2026-12-06 |
| At 10 players the arena's fast frame is about 1.3 KB, past the one-packet target of about 1.1 KB. | fast-path bench |
| Unity Web builds link native C/C++ plugins as `.a` archives through `[DllImport("__Internal")]`; the plugin must be compiled with Unity's own Emscripten version and with flags matching the Player settings. | Unity manual 6000.3, "Native plug-ins with Emscripten" |
| `joltc` (amerkoleci, MIT) fetches Jolt 5.7.0 and exposes the physics system, bodies, ray casts and vehicles. It has no `SaveState`/`RestoreState`. Jolt ships no C API of its own. | `joltc` source and Jolt README |
| `PhysicsSystem::SaveState` covers a vehicle only through its constraint state (wheel speeds, engine, gearbox). | Jolt source |
| With `CROSS_PLATFORM_DETERMINISTIC` Jolt claims identical results between WebAssembly in Node and macOS ARM64. The published `jolt-physics` build almost certainly lacks the flag. | Jolt docs; spike |
| `seep/JoltPhysicsUnity` covers x64 desktop only and pins Jolt 5.3.0. | its repository |

**Not confirmed:** the exact Emscripten version of Unity 6000.3 (3.1.38-unity is implied by Unity's table);
that Jolt's build flags match Unity's Web flags; passing byte arrays from JavaScript to C# (standard
Emscripten, not shown in Unity's manual); the fast path under real packet loss and from other regions.

## Decisions

1. **The game.** Kart racing, up to 8 karts and 8 moving props. Driving, checkpoints, lap count, finish
   order. No items, boost pads or drift bonus.
2. **Authority.** Jolt runs only in the Node server (`jolt-physics`, one thread, one `initJolt()` per world),
   stepped inside the world's `onTick`. The server runs in a Cloudflare Container, packaged as
   `game-arena-fast` is. No Unity headless server.
3. **The world's JSON stays the truth.** It holds each kart's input and, per body, position, rotation, linear
   and angular velocity (13 numbers). The Jolt world is a side object per world: built from the JSON, stepped,
   written back after each step. Commands write only inputs, so `reject()` restores everything. Contacts and
   sleep state are not in the JSON; a world rebuilt from a save may differ by a tick or two.
4. **Rates.** 30 ticks per second, 2 Jolt steps per tick.
5. **The kart is one rigid body.** Game code casts 4 rays down and applies suspension, drive and grip forces;
   Jolt integrates the body and resolves collisions. Jolt's wheeled-vehicle controller is not used, because
   its state lives outside the body and would not survive a reset from a frame. The handling code is written
   in TypeScript and mirrored in C# as the client's prediction rules.
6. **The client runs Jolt too.** Jolt 5.7.0 through our own thin C# binding over `joltc`, about 20 functions.
   Its world holds the static track, the player's own kart as a dynamic body and the other karts as kinematic
   bodies at their latest frame position. On every server frame it resets its own kart from the frame and
   re-steps the unconfirmed inputs. Other karts and props are drawn from frames, interpolated.
7. **No bit-exact match.** Stock `jolt-physics` on the server, `joltc` on the client. Frames carry rounded
   values, so identical builds would buy nothing. Kart-to-kart contact is approximate on the client; the
   server decides and the client is corrected. The drawn kart blends toward a correction over about 100 ms;
   the body snaps at once.
8. **Frame budget.** Each body is one array of rounded integers in the state. The estimate for 8 karts and 8
   props is about 1 KB; the example measures it. A binary encoding in the plugin is a separate decision,
   taken only if the measured frames do not fit one packet.
9. **The track is authored in Unity.** An editor script exports the collision mesh and spawn points to one
   file the server loads. The client sends the file's hash at join; a mismatch is refused.
10. **Targets.** macOS Apple Silicon first, then Unity Web. `com.superline.client` gains a Web WebSocket
    transport and a Web fast-path provider through a JavaScript bridge (ADR-0034, amendment). The Jolt binding
    stays in the kart project; the client package stays free of physics.
11. **Where it lives.** Server: `examples/game-kart`. Unity: a full project at `unity/kart/` (track, binding,
    prediction rules), installing `com.superline.client` as a local package.

## Rejected

- **Unity headless server as the world.** Unity's own physics on the server, but the server stops being
  TypeScript and the fast path and the plugin go unused.
- **Unity's built-in physics as the client's stand-in.** Free, but two engines disagree every tick.
- **Jolt's wheeled-vehicle controller.** See decision 5.
- **Deterministic builds on both sides.** See decision 7.
- **`JoltPhysicsUnity`.** Covers neither target.
- **A separate TypeScript browser client.** The game's rendering would exist twice.

## Build order

1. **Server world.** `examples/game-kart`: the kart world with Jolt, a test track, tests in Node, frame size
   measured for 8 karts and 8 props.
2. **Unity on macOS, no prediction.** `unity/kart/` draws every kart from frames; track export and hash check.
3. **Binding and prediction on macOS.** `joltc` built for macOS ARM64, the C# binding, the mirrored handling
   code, correction size measured through the client's `Correction` stat.
4. **Web networking in `com.superline.client`.** WebSocket transport and fast-path provider over a `.jslib`.
5. **Jolt for Unity Web.** `joltc` compiled with Unity's Emscripten, the same binding through `__Internal`.

Each step ends with something that runs. Steps 4 and 5 do not start before step 3's correction is acceptable.

## Risks, measured before trusted

- Frame size (decision 8).
- Correction size between two different Jolt builds (step 3). If it is too large: deterministic builds on
  both sides, or prediction without physics.
- Unity's Emscripten version and flags against Jolt's build (step 5).
- Re-stepping 3 to 6 ticks of Jolt on every frame on the client: cost unmeasured.

## As built

Measured on one laptop (Apple M1 Max, load average 7–18), local server, unless stated.

1. **Server world** (`examples/game-kart`). 8 karts and 8 crates tick in 0.37 ms p50, about 1 ms p99. Jolt is freed
   only when the last player leaves; a world restored without a join skips physics until Jolt has loaded. The track
   hash travels in the world id (`<name>@<sha256>`), because `mpJoin` accepts only a world. World callbacks do not
   receive the world id, so the state carries it.
2. **Frame size.** First build 1753 B mean. Karts keyed by seat number and each body packed into one 36-character
   string (27 bytes: int24 position in mm, int16 rotation with `w` dropped, int16 velocities in mm/s and mrad/s):
   1298 B. `plugin-multiplayer` then changed so a fast frame carries only the receiving seat's ack: 990 B mean,
   1137 p95, 1254 max, in a worst case where every kart steers every tick and every crate is hit. Decision 8's
   "array of integers" became a string, because the plugin's patch writes an index per changed array element.
   Velocities saturate at 32.767 m/s and rad/s.
3. **Unity on macOS** (`unity/kart`). The track export reproduces the generated oval byte for byte, so Unity is the
   track's source and the TypeScript generator is gone. The server loads only tracks listed in `world.ts`.
4. **Prediction.** `joltc` at `add2fadd57f0` and Jolt at `1a14e5e68d25` (v5.7.0 plus 18 commits, the source
   `jolt-physics` 1.1.2 is built from), `USE_FMADD=OFF`. Against the server's bodies over 3 s: rest, throttle and
   brake bit-identical; steering within 1.0 mm open loop; a wall contact 9.1 mm open loop and 4.2 mm with resets.
   A predicted tick costs 0.02 ms. In the browser's WebAssembly build every tick of every drive was identical to the
   server (0 of 90 ticks differ). So decision 7's "no bit-exact match" was pessimistic: the same Jolt source with
   contraction off agrees to the encoding's resolution, without `CROSS_PLATFORM_DETERMINISTIC`.
5. **Unity Web.** `com.superline.client` 0.2.0 runs in a Web player (ADR-0034 amendment). `joltc` is compiled with
   Unity's bundled Emscripten 4.0.20-git into a 3.5 MB archive, about 1 MB of wasm (283 KB brotli), scalar, with
   Jolt's single-threaded job system. The kart game built for Web, joined a local server over the browser WebSocket
   and drove through a checkpoint in headless Chrome.

6. **Web end to end** (headless Chrome with a software renderer, localhost, local server with SFU credentials).
   Fast path up 1.6–1.7 s after join, 30 frames per second, 169–195 B frames, 0 lost, 0 fallbacks, RTT 21–45 ms
   (about 16 ms above the Editor's, because Web timers run once per rendered frame). Two tabs see each other, and a
   reload rejoins the same seat. Correction settles near 1 mm, but a 2–5 s burst of up to 1.16 m appears at the start
   of a drive over the fast path while the kart accelerates and the RTT estimate settles; macOS shows the same shape
   (max 0.54 m), so it is in the package's tick alignment, not in Web or Jolt. While two karts touch, both players
   see 0.3–0.4 m corrections every frame, because the client holds other karts still.

**Not measured or not done:** correction under real latency (the Unity side has no delay facility); any browser
other than headless Chromium; a real GPU; packet loss; the kart server in a deployed Container; more than one human
player. Other karts are held still at their latest frame position on the client and crates are not simulated there,
so contact with either is corrected by the server. The package's `Correction` stat counts a tick of motion when a
tick boundary falls between two rendered frames (up to 0.58 m at top speed); the kart project measures its own.
