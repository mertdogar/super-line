# Arena sample

Plays [examples/game-arena-fast](https://github.com/mertdogar/super-line/tree/main/examples/game-arena-fast) from Unity:
sign-in through plugin-auth, a seat in a server-ticked world, prediction of your own player, interpolation of everyone
else, and the Cloudflare Realtime fast path when the server has one.

1. Start the server: `pnpm start` in `examples/game-arena-fast` (SFU credentials in its `.dev.vars` turn the fast path on).
2. Add `ArenaGame` to an empty GameObject in an empty scene and press Play.
3. Walk with WASD or the arrow keys. Open the browser client (`pnpm dev` there) to play against yourself.

`ArenaWorld.cs` mirrors the server world's `onCommand` and `onTick` in C#. Those are prediction rules: the server stays
authoritative, and a mismatch shows only as a correction.
