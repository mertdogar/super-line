---
id: T03
title: Prototype the public API: game definition, contract, server kit, client
labels: [wayfinder:prototype]
status: closed
assignee: opus subagent 2026-11-28 (T03)
closed: 2026-11-28
blocked-by: []
---

## Question

How should the API read? Build a throwaway, type-checked sketch (no behaviour) under `assets/proto-api/` of the four surfaces, written as the example would use them:

- the game definition (`initialState`, `onJoin`, `onLeave`, `onCommand`, `onTick`, tick and send rates, player limit) — one object the server and the client both import;
- the contract fragment (how command and state schemas get onto `defineContract({ plugins })`, which requests and events it adds, the server-only collection);
- the server kit (`authorize`, the imperative surface: delete a world, read a world, list worlds);
- the client (`join`, `send`, `state`, `predicted`, `at(id)`, lifecycle events, leave).

Open points the sketch must settle with the user: how a command is rejected (throw vs return), what a game function receives besides state (player id, dt, tick, a way to send a one-off message to a player?), how state types flow from the schema to both sides with no casts in host code, and the factory names (`multiplayerContract` / `multiplayer` / `multiplayerClient`).

HITL: show the sketch, take the user's reactions, revise.

## Done when

The user has approved a sketch that type-checks, and the names are fixed.

## Resolution

**Approved by the user 2026-11-28.** The sketch type-checks (two tsconfigs, host and worker) with no casts in host files: [proto-api](../assets/proto-api/README.md).

- Names: `defineWorld` / `multiplayerContract` / `multiplayer({ world, authorize, onlyWorld })` / `multiplayerClient`; `mp.worlds.get/list/delete` for instances; requests `mp*`, events `mp.*`.
- Schemas (state, command, message, profile) live on the world definition; the fragment is built from it and the client reads the definition from the fragment.
- A command is rejected by `reject(code, message?)`, which throws; the plugin runs each command on a copy so a rejection leaves state untouched.
- Every function gets one context (`tick`, `now`, `players`, `predicting`, typed `send`/`broadcast`); join, leave and command add `player` and `profile`; tick adds `dt`. `profile` is what `authorize` returns.
- Interpolation uses the definition's `entity` and `lerp`; a second `send` in one tick supersedes the first; prediction runs the whole `onTick` locally.
- **A join for another world is refused by the plugin**: `onlyWorld` is required, `string | null`; on Cloudflare the host passes the Durable Object's own name (`ctx.id.name`, populated for `getByName`), on Node `null`. Refusal code `WRONG_WORLD`. On Cloudflare one socket reaches one world.
- plugin-auth pairing approved: `authorize` refuses guests and returns the account name as `profile`; the page rebuilds the multiplayer client after every session replacement and calls `leave()` before sign-out.
- To verify in the build: whether `ctx.id.name` survives a wake caused by a WebSocket message.
