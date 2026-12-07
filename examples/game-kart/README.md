# example: game-kart

A kart race for up to 8 karts and 8 crates, simulated with [Jolt Physics](https://github.com/jrouwe/JoltPhysics.js)
(`jolt-physics`, WebAssembly, one thread) inside a `@super-line/plugin-multiplayer` world on a Node server. This is
the server; the Unity client is [`unity/kart`](../../unity/kart). Clients join over WebSocket with a `plugin-auth` account, and use the
multiplayer fast path when the server has Cloudflare Realtime SFU credentials.

## Run it

From the repo root, once: `pnpm install`. Then, from this directory:

```bash
pnpm start          # world server on :8080, WebSocket on /ws, GET /health
pnpm bench          # frame sizes and tick cost for 8 karts and 8 crates over 20 simulated seconds
pnpm vectors        # write the vectors the Unity client's tests compare against (bodies, handling, drives)
```

For the fast path, copy `.dev.vars.example` to `.dev.vars` and fill in `REALTIME_SFU_APP_ID` and
`REALTIME_SFU_BEARER_TOKEN` (or set them in the environment). Without them the server says so and runs on the
WebSocket alone.

The tests run in the repo's fast lane: `pnpm test:fast examples/game-kart` from the root.

## Run it in a Container

The same server, bundled, runs in a Cloudflare Container. A small Worker (`src/worker.ts`) serves the Unity Web build
from `./web` and forwards `/ws` to a Durable Object that starts the Container with the two SFU values from **Worker
secrets**, waits for `/health`, and forwards the socket to port 8080. Every race lives in that one Container.

```bash
pnpm build           # the server into dist-server/server.mjs (Jolt inside, node-datachannel stays outside)
# the Web player into ./web, from the repo root:
KART_WEB_OUT="$PWD/web" Unity -batchmode -nographics -projectPath ../../unity/kart -buildTarget WebGL -executeMethod Kart.Editor.WebBuild.Build
pnpm container:dev   # pnpm build && wrangler dev: Worker + Container on http://localhost:8787 (needs Docker)
npx wrangler deploy --secrets-file .dev.vars
```

The Web player races on the server that served its page, so the deployed address needs no parameters. Unity writes
`Build/*.br` already Brotli-compressed; the Worker answers those itself, as stored, with `Content-Encoding: br` and
their length, because the asset server would compress them a second time. They are sent whole on every load.

Checked once, deployed: the page loads in Chrome, a typed name joins a race on the fast path (round trip 36 to 44 ms,
0 frames lost), three players see each other. The Container stops 10 minutes after its Durable Object goes inactive;
accounts and races are in memory, so a new Container starts empty; anyone who can open the page can race.

## How the world works

The world's JSON state is the truth. It holds, per kart, its input (`steer`, `throttle`, `brake`), its race progress
(`next` checkpoint, `lap`, finishing `place`) and its body; per crate, its body. A command writes only the kart's input
(rounded to hundredths), so a rejected command changes nothing.

Each world keeps a Jolt simulation beside its JSON, with its own Jolt module (a module's heap is a fixed 128 MB). The
world ticks 30 times a second and runs 2 Jolt steps per tick. Before stepping, every body in the JSON that differs
from what the simulation last wrote (changed by `worlds.run`, loaded from a saved row, restored after a rejected
command) is copied into the simulation; after stepping, every body is written back into the JSON. A world rebuilt from
its JSON loses only what the JSON does not hold (contacts, sleep state), so it can differ from the original by a tick
or two.

A kart is one rigid body. `src/kart.ts` casts four rays down from the wheel points and turns the hits into suspension,
drive, braking, rolling resistance and sideways grip forces; Jolt integrates the body and resolves the collisions. The
file uses plain numbers and names every tuning constant.

**The handling has a mirror.** The Unity client predicts its own kart with `unity/kart/Assets/Kart/Model/KartHandling.cs`,
a line-by-line C# copy of `src/kart.ts`, and with a Jolt world built as `src/sim.ts` builds this one. A change to
`src/kart.ts` (or to a kart's shape, mass, friction, damping or the steps per tick in `src/sim.ts`) must be made there
too, then `pnpm vectors` run: `scripts/handling-vectors.ts` records `kartForces` against a fake track and
`scripts/parity-vectors.ts` records five 3-second drives of one kart through this simulation (rest, throttle, steering,
braking, into a wall; no crates, which the client does not simulate). The client's EditMode tests replay both.

The simulation is freed when the last seat leaves. The first join of a world, or the first join after it was freed,
loads a Jolt module in `authorize`, so the world's first tick can build the simulation synchronously.

### State

`seats` maps each player's user id to a seat number, 0–7, which is also their grid spot; it changes only when a
player joins or leaves. `karts` is keyed by seat number, so a per-tick patch names a kart with one character. A
leaving player frees their seat for the next joiner; a player who drops and comes back within the seat grace period
never left, so they keep their seat and kart. `props` is an array, keyed by index the same way.

### Bodies

A body is one string: 27 bytes, base64 (36 characters, never padded), every number little-endian. Because it is one
string, a body that changed is replaced whole in a patch and a body that did not change (a crate at rest) costs
nothing.

| bytes | value | encoding | unit | range |
| --- | --- | --- | --- | --- |
| 0–8 | position x, y, z | int24 each | millimetres | ±8388.607 m |
| 9–14 | rotation quaternion x, y, z | int16 each | × 32767 | w is dropped |
| 15–20 | linear velocity x, y, z | int16 each | mm/s | ±32.767 m/s, saturating |
| 21–26 | angular velocity x, y, z, world space | int16 each | mrad/s | ±32.767 rad/s, saturating |

An int24 is stored as its high 16 bits (an int16) followed by its low 8 bits (a uint8): value = int16 × 256 + uint8.
The quaternion is stored with w ≥ 0 (negated whole otherwise); a reader rebuilds w = sqrt(max(0, 1 − x² − y² − z²))
and normalises. Out-of-range velocities are clamped to the range's end.

Why these ranges are enough: the oval spans ±31 m by ±61 m, and an exported track has room for ±8 km. A kart's top
speed on the flat is about 17.9 m/s (drive force against air drag and rolling resistance), well inside ±32.767 m/s;
a 20 kg crate hit head-on by a kart at top speed gets roughly 20 m/s (a momentum estimate, not measured). Spin past 32.767 rad/s (Jolt's own cap is about 47 rad/s) is clamped.
Resolution: position 1 mm, velocity 1 mm/s and angular velocity 1 mrad/s; the rotation's x, y and z are kept to
1/32767.

### Coordinates

Right-handed, +y up, metres. A kart's forward is +z and its right is −x; `steer: 1` turns right. Unity is
left-handed with +z forward and +x right, so a Unity client converts by negating x: positions `(x, y, z) → (−x, y,
z)`, quaternions `(x, y, z, w) → (x, −y, −z, w)`, angular velocities `(x, y, z) → (x, −y, −z)`, and every triangle's
winding is reversed.

## The track file

`tracks/oval.json` is a stadium oval (two 60 m straights, 25 m bends, a 12 m road between 1.2 m walls). Tracks are
authored in Unity: **Kart > Export Track** in [`unity/kart`](../../unity/kart) writes the open scene's track here, with
`tracks/<name>.json.sha256` holding the SHA-256 of its bytes. The export writes every number to 0.1 mm in a fixed key
order, so an unchanged scene exports the same bytes and the same hash. `src/oval.ts` only describes the oval's centre
line, for the bench's drivers. A world id is `<name>@<sha256>`, so every join carries the
hash of the file the client drives; the server refuses a join to a track it does not have with `TRACK_MISMATCH`. The
hash is of the exact bytes, so a client must hash the file as shipped, not a re-serialised copy.

```jsonc
{
  "format": "super-line-kart-track",
  "version": 1,
  "name": "oval",
  // the static collision mesh: x, y, z per vertex, three vertex indices per triangle,
  // wound counter-clockwise seen from the side a kart drives on
  "mesh": { "vertices": [19, 0, -30, 31, 0, -30, /* … */], "indices": [0, 5, 1, 0, 4, 5, /* … */] },
  // grid spots in order: the nth kart to join takes the first free one
  "spawns": [{ "position": [22.5, 0.6, -22], "rotation": [0, 0, 0, 1] }],
  // gates, in driving order; the first is the start and finish line. A kart passes a gate when its centre of mass
  // crosses the gate's plane in the direction of `forward`, within `halfWidth` to either side and `halfHeight` above
  // or below `position`.
  "checkpoints": [{ "position": [25, 0, -18], "forward": [0, 0, 1], "halfWidth": 6, "halfHeight": 3 }],
  // where each crate starts (crates are 0.8 m cubes of 20 kg)
  "props": [{ "position": [16.0243, 0.4, 46.4992], "rotation": [0, -0.3894, 0, 0.9211] }]
}
```

Gates count only in order: crossing a gate other than the next one does nothing. A kart is on lap 0 until it first
crosses the start line, then on lap 1; crossing the start line on the last lap (3) finishes it, takes its place, and
holds its brake. A finished kart's commands are rejected with `FINISHED`.

## What the bench measures

`bench/frames.ts` drives 8 karts, each following the centre line in its own lane, through the crates for 600 ticks, and
calls the world's `onTick` directly: no plugin, no network, no fast path. It reports the cost of `onTick` (Jolt steps,
handling, write-back, race progress), the whole state's JSON size, and the JSON size of the plugin's own patch of each
tick against the previous tick and against a state 3 ticks old, plus the fast-path frame the plugin builds around that patch for one seat (its `acks` hold only that seat's own
entry). Record the machine's load (printed first) with any numbers you keep: the bench measures the machine it runs
on.

One run on an Apple M1 Max at load average 9.77 / 10.68 / 10.78, in bytes (mean / p95 / max):

| | mean | p95 | max |
| --- | --- | --- | --- |
| whole state | 2077 | | 2090 |
| patch against the previous tick | 848 | 972 | 1104 |
| patch against a state 3 ticks old | 857 | 1004 | 1121 |
| fast-path frame around that patch | 990 | 1137 | 1254 |

`onTick` cost p50 0.329 ms, p99 1.154 ms, max 11.040 ms. Not measured: the plugin's own sends, the network, the fast
path itself.
