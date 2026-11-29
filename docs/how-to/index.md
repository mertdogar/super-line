# How-to guides

Task-oriented recipes — each solves one problem and assumes you know the basics. If you don't, start with the [Tutorials](/tutorials/) for a guaranteed-success build, then come back here to get a specific thing done.

## Contract & interactions

The three wire patterns declared on one contract, plus the cross-node bus.

- [Requests](/how-to/requests) — typed request/response calls with validated inputs and results.
- [Events & rooms](/how-to/events-rooms) — push server events to a client, a room, or everyone.
- [Topics](/how-to/topics) — let clients subscribe to server-owned streams and authorize each subscribe.
- [Cluster event bus](/how-to/cluster-event-bus) — `server.publish`/`server.subscribe` across nodes with local echo.

## Transports

The pluggable client↔server wire. Pick one, then wire it on both ends.

- [Choose a transport](/how-to/choose-a-transport) — decide between WebSocket, HTTP, libp2p, Cloudflare, and loopback.
- [WebSocket transport](/how-to/transport-websocket) — the default duplex transport for server and client.
- [HTTP transport](/how-to/transport-http) — SSE plus long-poll where a socket won't do.
- [libp2p transport](/how-to/transport-libp2p) — bring your own libp2p node to reach the server over WebRTC or WebTransport. (For client-to-client data, see [Link clients directly](/how-to/plugin-peer).)
- [Cloudflare Durable Objects](/how-to/cloudflare-durable-objects) — host a node in a Durable Object whose sockets hibernate and resume transparently.
- [Loopback transport](/how-to/transport-loopback) — in-memory client↔server for fast tests.

## Authentication

Prove who's on a connection — the connect-time primitive, or the batteries-included plugin.

- [Choose an auth strategy](/how-to/choose-an-auth-strategy) — hand-rolled `authenticate` vs. `@super-line/plugin-auth`.
- [Authenticate & assign roles](/how-to/roles-auth) — freeze a role at connect with `authenticate(handshake)`.
- [Add authentication (plugin)](/how-to/plugin-auth) — first-party identity, sessions, roles, keys, and JWT in three touch-points.
- [Sessions, roles & API keys](/how-to/auth-sessions-roles-keys) — durable sessions, roles-as-data, and `slp_` service keys.
- [JWT & sealed tokens](/how-to/auth-jwt-sealed-tokens) — server-minted bearer assertions for stateless and cross-service connect.
- [Server-side hooks](/how-to/auth-hooks) — before/after connection admission, provisioning policy, and audit.
- [Provision an agent identity](/how-to/auth-agent-identity) — run an AI agent as an ordinary API-key user.
- [Reset a password](/how-to/auth-password-reset) — logged-out recovery through a host callback.

## Collections

Where typed collection state lives, and how it reaches other nodes.

- [Choose a collection backend](/how-to/choose-a-collection-backend) — match a row and CRDT backend to your durability and clustering needs.
- [Run pg_durable beside super-line](/how-to/pg-durable-beside-super-line) — share the `self` tier's Postgres with Microsoft's durable-execution extension and watch its workflows through Electric.
- [Serve another Durable Object's tables](/how-to/cloudflare-remote-rows) — stream the runtime-created SQLite tables of objects beside your Cloudflare node as one live, read-only collection.

## Queues & workers

- [Add a queue (plugin)](/how-to/plugin-queue) — wire `@super-line/plugin-queue` into one contract and one server.
- [Enqueue and observe jobs](/how-to/queue-jobs) — create jobs from a request handler and expose safe summaries to a browser.
- [Schedule periodic jobs](/how-to/queue-schedules) — run cron schedules with timezones, catch-up, and overlap policy.
- [Run queues across a cluster](/how-to/queue-clusters) — use durable cluster-wide concurrency, leases, and stable node keys.

## Server

Authorize, extend, and observe the server-authoritative core.

- [Connection env](/how-to/connection-env) — vend typed, server-owned per-connection state the client reads live.
- [Chat backbone](/how-to/plugin-chat) — add channels, membership control, and messages via `@super-line/plugin-chat`.
- [Plugin-chat 0.5 migration](/how-to/plugin-chat-0-5-migration) — move from assembled feeds and bot helpers to durable per-message parts and host-owned automation policy.
- [Run a game world (plugin)](/how-to/plugin-multiplayer) — a server-ticked world with seats, commands and whole-state frames via `@super-line/plugin-multiplayer`.
- [Game worlds on Cloudflare](/how-to/multiplayer-on-cloudflare) — one Durable Object per world, and what a wake does.
- [Measure and tune a game world](/how-to/multiplayer-measure-and-tune) — client and server stats, simulated delay, and a bot runner.
- [Migrate to the one React binding](/how-to/react-one-binding-migration) — `Register` moved to `@super-line/react`, plugin-auth/react shrank to the session owner, chat auto-builds its client, `useRequest` unified.
- [Chat streaming](/how-to/chat-streaming) — store an agent's whole turn as typed parts that stream live and survive reloads.
- [Chat bots](/how-to/chat-bots) — run an LLM as a regular authenticated user over its own connection.
- [Chat resources](/how-to/chat-resources) — attach your CRDT documents to channels with membership-gated access.
- [Chat headless](/how-to/chat-headless) — drive a channel from scripts over a stdin/stdout line protocol.
- [Middleware & lifecycle](/how-to/middleware-lifecycle) — hook connect, disconnect, and per-message handling.
- [Errors](/how-to/errors) — throw and handle `SuperLineError` across the wire.
- [Introspection & presence](/how-to/introspection-and-presence) — inspect topology, connections, and who's online.
- [Composition](/how-to/composition) — assemble a contract from surfaces with `defineSurface`/`mergeSurfaces`.
- [Building plugins](/how-to/building-plugins) — ship a paired contract-fragment plus runtime bundle.

## Client

Consume the contract from the browser or Node.

- [React](/how-to/react) — bind requests, events, topics, and collections with `createSuperLineHooks`.
- [Serialization](/how-to/serialization) — control how payloads cross the wire.
- [Link clients directly (plugin)](/how-to/plugin-peer) — rooms whose members exchange data over WebRTC data channels, with the server brokering admission and signaling.

## Scaling

Fan out across nodes with a pluggable server↔server adapter.

- [Choose an adapter](/how-to/choose-an-adapter) — match a fan-out backend to your deployment.
- [Redis adapter](/how-to/adapter-redis) — pub/sub fan-out over Redis.
- [libp2p adapter](/how-to/adapter-libp2p) — broker-less gossip fan-out.
- [RabbitMQ adapter](/how-to/adapter-rabbitmq) — fan-out over a RabbitMQ broker.
- [ZeroMQ adapter](/how-to/adapter-zeromq) — fan-out over ZeroMQ sockets.

## Tooling & workflow

Develop, test, and operate super-line.

- [Control Center](/how-to/control-center) — inspect topology and live message traffic in the browser.
- [DevTools panel](/how-to/devtools-panel) — debug one tab's client: in-flight requests, reconnect backoff, per-subscription routing, CRDT contents.
- [Testing](/how-to/testing) — drive contracts end to end with the loopback transport.
- [AI agents](/how-to/ai-agents) — wire agents as first-class server-authoritative writers.

Want the model behind these recipes rather than the steps? See [Concepts](/concepts/why-super-line). Every export is catalogued in the [API reference](/reference/).
