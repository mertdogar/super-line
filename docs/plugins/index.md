# Plugins

Plugins add a focused capability to a super-line application. This catalog
lists packages curated by the super-line project, including packages shipped in
this repository and independently maintained ecosystem integrations.

Each entry identifies its maintainer status and links to the package's setup
guide. To propose a listing, open a pull request against the
[super-line documentation repository](https://github.com/mertdogar/super-line).

## Available plugins

Choose a plugin by the capability you need. Entries marked first-party are
published from the super-line monorepo; Super Harness is an ecosystem plugin
maintained in its own repository.

### Authentication

**First-party · Authentication**

[`@super-line/plugin-auth`](/how-to/plugin-auth) adds email/password sign-up,
sessions, API keys, JWTs, and data-driven roles. Its contract fragment,
server plugin, and client helpers keep authentication on the same
server-authoritative connection as your application.

### Queues and workers

**First-party · Durable background work**

[`@super-line/plugin-queue`](/how-to/plugin-queue) adds typed, durable,
at-least-once jobs and cluster-wide cron schedules. Construct `queue()` once to
get a contract fragment plus a runtime worker plugin; declare concurrency in
the queue configuration and let durable slot rows enforce it across nodes.
Queue collections are server-only. A browser creates or observes work through
your narrow Super Line requests, never by reading job rows directly.

Guides: [wire it in](/how-to/plugin-queue) ·
[enqueue and observe jobs](/how-to/queue-jobs) ·
[schedule periodic work](/how-to/queue-schedules) ·
[run a queue cluster](/how-to/queue-clusters) ·
[how the model works](/concepts/queues-and-workers) ·
[tutorial: first durable job](/tutorials/first-queue).

Flagship example: [`queue-cluster`](https://github.com/mertdogar/super-line/tree/main/examples/queue-cluster), a two-node Postgres-backed queue with a browser dashboard and Control Center.

### Chat backbone

**First-party · Application backbone**

[`@super-line/plugin-chat`](/how-to/plugin-chat) adds channels (public and
private), owner/member membership control, and messages (send, edit, delete) as
typed collections. Every mutation is a server-authoritative, hookable request,
and it ships an imperative server API so agents and back-office code drive the
same model as clients. It also turns your own [CRDT documents](/collections/crdt-documents)
into [**channel resources**](/how-to/chat-resources) — shared canvases and docs a
human and an agent co-edit live. Builds on [`@super-line/plugin-auth`](/how-to/plugin-auth), or on your
own auth when the contract declares the `users` and `userPresence` collections itself.

Guides: [wire it in](/how-to/plugin-chat) ·
[stream an agent's turn](/how-to/chat-streaming) ·
[run an AI chat bot](/how-to/chat-bots) ·
[attach channel resources](/how-to/chat-resources) ·
[drive a channel from scripts](/how-to/chat-headless) ·
[tutorial: add auth + chat](/tutorials/add-auth-and-chat) ·
[tutorial: add a live AI agent](/tutorials/ai-agent-chat) ·
[tutorial: co-edit a canvas](/tutorials/collaborative-canvas-with-agent).

Flagship examples: [`chat-supervisor`](https://github.com/mertdogar/super-line/tree/main/examples/chat-supervisor) (a human + agent co-editing a canvas) · [`chat-resources`](https://github.com/mertdogar/super-line/tree/main/examples/chat-resources) (the resource mechanics headless) · [`collections-chat`](https://github.com/mertdogar/super-line/tree/main/examples/collections-chat) (a Slack-like app).

### Peer rooms

**First-party · Client-to-client data channels**

[`@super-line/plugin-peer`](/how-to/plugin-peer) lets clients exchange data
directly over WebRTC data channels. The server authorizes who may create a room
and who may ask to join, and relays the WebRTC handshake; after that, messages
travel from client to client, and each receiving client validates them against
the channel's schema. Use it when the server hop costs too much, such as phones
acting as game controllers for a desktop screen. The server never sees peer
messages, so read its trust model before you rely on it.

Guide: [wire it in](/how-to/plugin-peer).

Flagship example: [`peer-controller`](https://github.com/mertdogar/super-line/tree/main/examples/peer-controller), phones driving dots on a desktop screen over direct links.

### Game worlds

**First-party · Server-run multiplayer**

[`@super-line/plugin-multiplayer`](/how-to/plugin-multiplayer) runs game worlds
on the server. A world is one JSON state that only the game's own functions
change (join, leave, command, tick). The server ticks it on a fixed clock and
sends every seated player the state — whole, or as patches against the last
frame (`frames: 'patch'`); the client predicts its own
player and draws everyone else a moment behind. One node owns a world: one Node
process hosts many, and on Cloudflare each world is one Durable Object. Use it
when the server must referee a shared simulation; for data that needs no
referee, peer rooms skip the server hop. An optional lossy
[fast path](/how-to/multiplayer-fast-path) carries frames and marked commands
beside the connection; `@super-line/multiplayer-cloudflare` provides one over
Cloudflare Realtime.

Guides: [wire it in](/how-to/plugin-multiplayer) ·
[host worlds on Cloudflare](/how-to/multiplayer-on-cloudflare) ·
[measure and tune](/how-to/multiplayer-measure-and-tune) ·
[add the fast path](/how-to/multiplayer-fast-path) ·
[tutorial: build a small multiplayer game](/tutorials/build-a-multiplayer-game) ·
[how server-ticked worlds work](/concepts/server-ticked-worlds).

Flagship example: [`game-arena`](https://github.com/mertdogar/super-line/tree/main/examples/game-arena), a top-down arena with signed-in players, a ball, and a profiling card.

### DevTools panel

**First-party · Client-side observability**

[`@super-line/plugin-devtools`](/how-to/devtools-panel) taps one client — its
frames, requests, subscriptions and open documents — and feeds a Chrome
DevTools panel. Use it when the server looks healthy and one page still
misbehaves; the [Control Center](#control-center-inspector) is the cluster view.

### Control Center inspector

**First-party · Observability**

[`@super-line/plugin-inspector`](/how-to/control-center) exposes the Control
Center's live topology and traffic view through a plugin-owned connection. Add
it when you need to inspect a running cluster without custom instrumentation.

### Super Harness

**Ecosystem plugin · AI agent runtime**

[Super Harness](/plugins/super-harness) adds a persistent, streaming
supervisor and subagent runtime to an existing super-line server. It uses
typed collections for the durable session tree and preserves full-fidelity
streaming at every depth. For chat-shaped apps, `@super-line/plugin-chat`
covers channels, streaming agent messages, and shared channel resources
natively — see [when each fits](/plugins/super-harness#harness-or-plugin-chat).

## Next steps

Read [the plugin model](/concepts/plugins) to understand the contract-time and
runtime halves of a plugin, or follow [Build a plugin](/how-to/building-plugins)
to publish your own.
