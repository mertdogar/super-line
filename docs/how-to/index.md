# How-to guides

Each guide solves one task and assumes you know the basics. New to super-line? Read [Start here](/start), or walk the [tutorials](/tutorials/) first.

## Contract & wire

The three wire patterns on one contract, and how payloads and per-connection state cross it.

- [Implement requests](/how-to/requests) — typed request/response calls with validated inputs and results.
- [Push events & broadcast to rooms](/how-to/events-rooms) — push server events to a client, a room, or everyone.
- [Subscribe to topics](/how-to/topics) — let clients subscribe to server-owned streams and authorize each subscribe.
- [Use the cluster event bus](/how-to/cluster-event-bus) — `server.publish`/`server.subscribe` across nodes with local echo.
- [Configure serialization](/how-to/serialization) — control how payloads cross the wire.
- [Hand a connection its credentials (env)](/how-to/connection-env) — typed, server-owned per-connection state the client reads live.

## Data

Typed collections on the contract: rows you query, documents you co-edit, and where they are stored.

- [Overview: rows vs. documents](/collections/) — the two consistency models and when to use each.
- [Row collections](/collections/row-collections) — declare, write, and subscribe to live row-sets.
- [CRDT document collections](/collections/crdt-documents) — documents whose concurrent edits merge, validated before commit.
- [Row-level security & policies](/collections/policies) — deny-by-default `read` filters and `write` guards.
- [Query with TanStack DB](/collections/tanstack-db) — joins and optimistic writes over the live sync.
- [Backends & clustering](/collections/backends) — memory, SQLite, Postgres, Cloudflare, and how each reaches other nodes.
- [Choose a collection backend](/how-to/choose-a-collection-backend) — match a backend to your durability and clustering needs.
- [Run pg_durable beside super-line](/how-to/pg-durable-beside-super-line) — share the Postgres tier with Microsoft's durable-execution extension.
- [Serve another Durable Object's tables](/how-to/cloudflare-remote-rows) — stream SQLite tables of objects beside your Cloudflare node as one live, read-only collection.

## Auth

Prove who is on a connection: the connect-time primitive, or the first-party plugin.

- [Choose an auth strategy](/how-to/choose-an-auth-strategy) — hand-rolled `authenticate` vs. `@super-line/plugin-auth`.
- [Authenticate & assign roles](/how-to/roles-auth) — fix a role at connect with `authenticate(handshake)`.
- [Add authentication (plugin)](/how-to/plugin-auth) — sign-up, sessions, roles, keys, and JWT in three touch-points.
- [Sessions, roles & API keys](/how-to/auth-sessions-roles-keys) — durable sessions, roles as data, and `slp_` service keys.
- [JWT & sealed tokens](/how-to/auth-jwt-sealed-tokens) — server-minted bearer assertions for stateless and cross-service connect.
- [Server-side hooks](/how-to/auth-hooks) — before/after connection admission, provisioning policy, and audit.
- [Provision an agent identity](/how-to/auth-agent-identity) — run an AI agent as an ordinary API-key user.
- [Reset a password](/how-to/auth-password-reset) — logged-out recovery through a host callback.

## React

- [Use the React hooks](/how-to/react) — declare `Register` once, wrap the app in `SuperLineProvider`, and use typed `useRequest`, `useEvent`, `useCollection` and `useDoc`.

## Devices

- [Connect an Arduino board](/how-to/arduino-client) — an ESP32 sketch makes requests, receives events and topics, reads and writes rows and answers the server's requests over `ws://` or `wss://`, with an API key.
- [Connect a Unity game](/how-to/unity-client) — a C# client for requests, live rows, sign-in, chat and game worlds with the fast path, on desktop, mobile and Unity Web.

## Plugins

Whole features that merge into your contract. The [plugin catalog](/plugins/) compares them.

- **Queues & workers:** [add a queue](/how-to/plugin-queue) · [enqueue and observe jobs](/how-to/queue-jobs) · [schedule periodic jobs](/how-to/queue-schedules) · [run queues across a cluster](/how-to/queue-clusters)
- **Chat:** [add a chat backbone](/how-to/plugin-chat) · [stream an agent's turn](/how-to/chat-streaming) · [run an AI chat bot](/how-to/chat-bots) · [attach channel resources](/how-to/chat-resources) · [drive a channel from scripts](/how-to/chat-headless)
- **Peer:** [link clients directly](/how-to/plugin-peer) — rooms whose members exchange data over WebRTC, with the server brokering admission.
- **Game worlds:** [add game worlds](/how-to/plugin-multiplayer) · [run them on Cloudflare](/how-to/multiplayer-on-cloudflare) · [add a lossy fast path](/how-to/multiplayer-fast-path) · [measure and tune](/how-to/multiplayer-measure-and-tune) · [connect a Unity game](/how-to/unity-client)
- **Super Harness:** [a supervisor and subagent runtime](/plugins/super-harness), maintained in its own repository.

## Transports & scaling

The client ↔ server wire, and the server ↔ server fan-out that lets you add nodes.

- [Choose a transport](/how-to/choose-a-transport) — WebSocket, HTTP, libp2p, Cloudflare, or loopback.
- [WebSocket](/how-to/transport-websocket) · [HTTP — SSE & long-poll](/how-to/transport-http) · [libp2p & WebRTC](/how-to/transport-libp2p) · [Cloudflare Durable Objects](/how-to/cloudflare-durable-objects) · [Loopback (for tests)](/how-to/transport-loopback)
- [Choose an adapter](/how-to/choose-an-adapter) — match a fan-out backend to your deployment.
- [Redis](/how-to/adapter-redis) · [libp2p](/how-to/adapter-libp2p) · [RabbitMQ](/how-to/adapter-rabbitmq) · [ZeroMQ](/how-to/adapter-zeromq)

## Debug & operate

- [Handle errors](/how-to/errors) — throw and handle `SuperLineError` across the wire.
- [Debug with logs](/how-to/debugging-with-logs) — turn on super-line's internal diagnostics.
- [Query presence & topology](/how-to/introspection-and-presence) — inspect nodes, connections, and who is online.
- [Hook the connection lifecycle](/how-to/middleware-lifecycle) — connect, disconnect, and per-message middleware.
- [Inspect with Control Center](/how-to/control-center) — topology and live traffic in the browser.
- [Debug a tab with DevTools](/how-to/devtools-panel) — one client's requests, reconnects, subscriptions, and documents.
- [Test your app](/how-to/testing) — drive contracts end to end over the loopback transport.
- [Use with your AI agent](/how-to/ai-agents) — give a coding agent the super-line skill.

## Extend

- [Build a plugin](/how-to/building-plugins) — ship a contract fragment with its server and client halves.
- [Compose / embed a library](/how-to/composition) — assemble a contract from surfaces with `defineSurface`/`mergeSurfaces`.

## Upgrading

- [Auth to 0.8 (React)](/how-to/plugin-auth-0-8-migration)
- [Chat from 0.4 to 0.5](/how-to/plugin-chat-0-5-migration)
- [To the one React binding](/how-to/react-one-binding-migration)

Want the model behind these guides? See [Concepts](/concepts/). Every export is in the [API reference](/reference/).
