# Kart (Unity)

The Unity client of [`examples/game-kart`](../../examples/game-kart): it signs in, joins a race, sends the kart's input
and draws every kart and crate from the server's frames, interpolated a little in the past. Your own kart is drawn
from frames too, so it answers the keys about one round trip plus the render delay late; there is no prediction yet.

Unity 6000.6 (the version in `ProjectSettings/ProjectVersion.txt`), macOS. The client package
`com.superline.client` is installed from `../com.superline.client`.

## Run against the local server

1. Start the server: `pnpm start` in `examples/game-kart` (port 8080; SFU credentials in its `.dev.vars` turn the
   fast path on).
2. Open this folder in Unity, open `Assets/Kart/Scenes/Oval.unity` and press Play.
3. Drive with WASD or the arrow keys; space brakes.

The `Game` object's `KartGame` sets the server URL, the account (it signs up the first time) and whether to use the
fast path. The top-left readout shows your lap, next checkpoint or finishing place, the round trip, frames per second,
frame size and whether frames arrive over the fast path.

The client joins the world `oval@<SHA-256 of Assets/Kart/Tracks/oval.json>`. A server without that exact track file
refuses the join, and the readout shows `TRACK_MISMATCH`.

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

EditMode covers the body decoder, against vectors the server's encoder wrote (`pnpm vectors` in
`examples/game-kart`), and the track export. PlayMode signs up, joins, drives at full throttle for three seconds and
checks the kart moved up the straight and was drawn there, and that a track the server lacks is refused.
`KART_FAST_PATH=1` runs the drive over the fast path.
