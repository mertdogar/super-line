# Kart (Unity)

The Unity client of [`examples/game-kart`](../../examples/game-kart): it signs in, joins a race, sends the kart's input,
predicts your own kart with Jolt Physics and draws every other kart and crate from the server's frames, interpolated a
little in the past.

Unity 6000.6 (the version in `ProjectSettings/ProjectVersion.txt`), macOS on Apple Silicon or the Web (the Jolt
library is built for those two only). The client package `com.superline.client` is installed from
`../com.superline.client`.

## Run against the local server

1. Start the server: `pnpm start` in `examples/game-kart` (port 8080; SFU credentials in its `.dev.vars` turn the
   fast path on).
2. Open this folder in Unity, open `Assets/Kart/Scenes/Oval.unity` and press Play.
3. Type a name and press Race. Each name is an account of its own, created the first time it is used.
4. Drive with WASD or the arrow keys; space brakes.

The `Game` object's `KartGame` sets the server URL and whether to use the fast path; with `Lobby` off it joins at once
as the account in its fields. A Web build races on the server that served its page. The top-left readout shows your lap, next checkpoint or finishing place, the round trip, frames per second,
frame size, whether frames arrive over the fast path, the corrections of your kart and what drawing it cost.

The client joins the world `oval@<SHA-256 of Assets/Kart/Tracks/oval.json>`. A server without that exact track file
refuses the join, and the readout shows `TRACK_MISMATCH`.

## Prediction

Your kart runs in a Jolt world of its own on the client: `Assets/Kart/Jolt` binds the few functions of
[joltc](https://github.com/amerkoleci/joltc) the kart needs, and `Native/` builds the library from the same Jolt
source as the server's (see `Native/README.md`). `KartSim` builds that world as the server builds its own, in the
server's right-handed frame: the track mesh, your kart as a dynamic body with the server's shape, mass, friction,
damping and motion quality, and every other kart as a kinematic body where the latest frame puts it. Crates are not
simulated, so pushing one is corrected by the server.

`KartWorld` is the prediction rules. From the latest frame, the client re-applies the commands the server has
not confirmed yet and steps forward to the tick a command sent now would reach; each step is one server tick: the
handling's forces and two Jolt steps, exactly as the server runs them. A run starts from the frame's body (rounded to
1 mm); within a run, the next tick keeps Jolt's own body rather than the rounded one written into the state, as the
server keeps full precision between its ticks. A correction moves the body at once; the drawn kart fades into it
over about 100 ms.

**The handling is mirrored.** `Assets/Kart/Model/KartHandling.cs` is `examples/game-kart/src/kart.ts` line by line:
same constants, same order of operations, same math functions. A change to one is a change to the other, followed by
`pnpm vectors` in `examples/game-kart`, which rewrites the vectors the tests below compare against.

Measured on an Apple M1 Max replaying the server's own drives through this client's Jolt: the kart ends 3 s of
throttle, braking or rest on exactly the server's millimetres; steering differs by at most 1 mm; against a wall by at
most 4.2 mm and 1.5 degrees when the run restarts from the server's body every 1, 3 or 6 ticks (9.1 mm and 2.8 degrees
over 3 s without restarting). One tick costs about 0.02 ms. In the browser (Chrome, the Web build's WebAssembly) the
same drives end on the server's own body on every tick, walls included, and one tick costs about 0.012 ms.

## Web build

The Web Player settings the Jolt archive is built for: **Target WebAssembly 2023** on, **Enable Exceptions** on
(explicitly thrown), **Enable Native C/C++ Multithreading** off. Change one and rebuild the archive
(`Native/build-web.sh`, see `Native/README.md`). Build from the command line with:

```bash
Unity -batchmode -nographics -projectPath unity/kart -buildTarget WebGL -executeMethod Kart.Editor.WebBuild.Build
```

It builds the scenes in the build settings into `Build/Web` (or the folder in `KART_WEB_OUT`). Unity rewrites a few
URP settings files during a Web build (`Assets/Settings/*.asset`, `ProjectSettings/GraphicsSettings.asset`); restore
them with `git checkout` unless you meant to change them.

### Run the Web player locally

1. Start the server: `pnpm start` in `examples/game-kart` (its `.dev.vars` turns the fast path on).
2. Serve `Build/Web` from `localhost` (browsers allow WebRTC, and so the fast path, only on `localhost` or HTTPS). The
   build is Brotli-compressed: the server must send `Content-Encoding: br` with each `.br` file.
3. Open `http://localhost:<port>/index.html`. The page's query sets what the Inspector sets in the Editor:

| Parameter | Effect |
| --- | --- |
| `server=ws://localhost:8080/ws` | the server |
| `player=alice` | signs in (or up) as `kart-alice@example.com`; give each tab its own name to race yourself |
| `fast=0` | WebSocket only |
| `stats=1` | logs one `[KartStats]` JSON line a second to the browser console: fast path, RTT, frames per second and bytes, lost frames, fallbacks, the per-frame corrections and the own kart's drawing cost |

The karts and crates are drawn with URP's `Lit` material, the same one as the track, set on `KartGame`'s
**Material**. The Editor gives `CreatePrimitive` that material by default; a player build has no default material for
URP, so without it they draw magenta.

### What has been run on the Web

In headless Chrome 158 on an Apple M1 Max with SwiftShader (software WebGL), from `localhost`, against a local
`examples/game-kart` with the Cloudflare SFU fast path:

- sign-up, join, and a 20 s drive with throttle and steering, over the fast path and over the WebSocket only. The fast
  path was up about 1.5 s after the join, with 30 frames/s, no lost frames and no fallbacks; drawing the own kart cost
  about 0.1 ms per rendered frame;
- two tabs as two players in one race: each draws the other's kart where the server puts it, and a kart driven into
  a standing one pushes it along, with corrections of 0.3 to 0.4 m a frame for both while they touch (the client
  treats other karts as unmoving obstacles);
- a reload: it signs back in with the stored token and rejoins on the same seat, fast path included.

The browser's measured RTT is about 16 ms higher than the Editor's against the same local server: a Web player has
no threads, so the client's timers and continuations run once per rendered frame.

Not yet run: a real GPU, Firefox, Safari, mobile browsers, a page served over HTTPS (`wss://`), a deployed server, a
hidden tab (frames, and with them the client's clocks, stop), and a person playing it.

## Edit a track

The scene is the single source of a track. Under the `Track` root (a `KartTrack` component naming the track):

- every `MeshCollider` is the collision mesh,
- `TrackSpawn` markers are the grid, in hierarchy order, each facing its +z,
- `TrackGate` markers are the checkpoints in driving order (the first is the start and finish line), each facing the
  driving direction, with its half width and half height,
- `TrackProp` markers are where the crates start.

**Kart > Export Track** writes `examples/game-kart/tracks/<name>.json` and its `.sha256`, and the copy this build
joins with into `Assets/Kart/Tracks`. It converts to the server's right-handed frame (x flips, triangle winding
reverses) and writes every number to 0.1 mm in a fixed order, so exporting an unchanged scene gives the same bytes and
the same hash. Restart the server after an export. **Kart > Import Track From Server File…** builds a new scene from
a track file.

## Tests

```bash
unity test unity/kart --mode EditMode
KART_SERVER_URL=ws://localhost:8080/ws unity test unity/kart --mode PlayMode   # with the server running
```

EditMode covers, against vectors the server wrote (`pnpm vectors` in `examples/game-kart`): the body codec, the
handling against a fake track, and the prediction against the server's simulation (open loop, and restarted from the
server's body every 1, 3 and 6 ticks), plus the track export, kinematic karts as obstacles, and creating and freeing
500 Jolt worlds without the process growing. PlayMode signs up, joins, drives at full throttle for three seconds and
checks the kart moved up the straight and was drawn there, that a track the server lacks is refused, and that the
predicted kart answers the throttle within a tick; it then drives round the oval for 10 s and logs the corrections and the cost
of drawing the own kart. `KART_FAST_PATH=1` runs the drives over the fast path. The client has no simulated network
delay, so against a local server the prediction runs only a tick or so ahead.
