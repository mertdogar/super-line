# Examples

Runnable examples live in [`examples/`](https://github.com/mertdogar/super-line/tree/main/examples). Clone the repo and run `pnpm install` first.

## playground — every headline feature on one stack

Two server nodes behind one round-robin entry point, with `plugin-auth`, `plugin-chat` and `plugin-queue` on both, cluster presence over Redis, row collections on Postgres + Electric queried and joined with TanStack DB, and the Control Center watching it all. One page, five panels: poke a feature and watch the cluster react. A Cloudflare variant runs the same page on one Durable Object.

```bash
cd examples/playground && docker compose up --build   # page on :8200, Control Center on :8201
```

Demonstrates: [plugin-auth](/how-to/plugin-auth), [plugin-chat](/how-to/plugin-chat), [plugin-queue](/how-to/plugin-queue), [the Redis adapter](/how-to/adapter-redis), [TanStack DB](/collections/tanstack-db), [the Control Center](/how-to/control-center). See the [playground README](https://github.com/mertdogar/super-line/tree/main/examples/playground).

## queue-cluster — durable workers across two nodes

Two worker processes share a Postgres-backed `@super-line/plugin-queue`. They have one declarative concurrency limit, durable leases, and a UTC cron schedule; a libp2p mDNS adapter supplies topology, inspector connectivity, and low-latency wake hints. A browser dashboard enqueues report jobs through requests and polls sanitized job summaries — it cannot access queue collections directly. Docker brings up the dashboard, Control Center, both workers, and Postgres; host mode runs the two workers directly.

```bash
cd examples/queue-cluster && docker compose up --build
```

Open the dashboard at `http://localhost:8080` and Control Center at `http://localhost:8081`. See the [queue-cluster README](https://github.com/mertdogar/super-line/tree/main/examples/queue-cluster) and [run queues across a cluster](/how-to/queue-clusters).

## peer-controller — phones as game controllers over direct links

**[Try the live demo](https://super-line-peer-controller.dogar.workers.dev/)**: open it on a computer, scan the QR code with a phone.

Phones drive coloured dots on a desktop "TV" page through [`@super-line/plugin-peer`](/how-to/plugin-peer). The server admits each phone and relays the WebRTC handshake; after that, stick input (a lossy channel, every animation frame) and button presses (a reliable channel) travel directly from phone to screen. Scan the QR code on the screen with a phone on the same Wi-Fi, or open the join link in a second window. Stop the server while a controller is linked and the dot keeps moving; when the server returns, the screen re-claims its room and the controller re-joins on its own.

```bash
pnpm --filter @super-line/example-peer-controller build
pnpm --filter @super-line/example-peer-controller start   # http://localhost:3000
```

Open the screen at `localhost`: creating a room needs a secure context. The [peer-controller README](https://github.com/mertdogar/super-line/tree/main/examples/peer-controller) covers phones, HTTPS, TURN, and deploying it as a Cloudflare Worker (`pnpm cf:deploy`).

Demonstrates: [direct client-to-client rooms](/how-to/plugin-peer).

## game-arena — a server-run game with signed-in players

A top-down arena for up to ten players and a ball, built on [`@super-line/plugin-multiplayer`](/how-to/plugin-multiplayer), [`@super-line/plugin-auth`](/how-to/plugin-auth) and PlayCanvas. The server runs the game at 30 ticks a second inside one Durable Object per world; guests are refused, and a player's name comes from their account. Reload the page and you resume the same character; open a second tab and it takes the seat. A profiling card is always on screen, with numbers and rolling charts for round trip time, clock error, frame rate and server tick time, and the header can add simulated delay and jitter (`?delay=150&jitter=30`).

```bash
cd examples/game-arena && pnpm dev   # http://localhost:8787, in two windows
```

A bot runner loads a world with scripted players: `pnpm dev --var MAX_PLAYERS:100`, then `pnpm bench --players 50 --duration 30`. Its numbers measure your machine, not Cloudflare. See the [game-arena README](https://github.com/mertdogar/super-line/tree/main/examples/game-arena).

Demonstrates: [game worlds](/how-to/plugin-multiplayer) · [worlds on Cloudflare](/how-to/multiplayer-on-cloudflare) · [measuring a world](/how-to/multiplayer-measure-and-tune).

## game-arena-better-auth — the arena behind your own auth library

The `game-arena` game with [Better Auth](https://better-auth.com) instead of `plugin-auth`: email and password accounts in Cloudflare D1, served with Hono from one Worker, and the world's identity read in a hand-rolled `authenticate`. Each world also gets an in-game chat through `plugin-chat`, which runs here without `plugin-auth` because the contract declares `users` and `userPresence` itself.

```bash
cd examples/game-arena-better-auth
cp .dev.vars.example .dev.vars   # BETTER_AUTH_SECRET for wrangler dev
pnpm dev                         # vite build, local D1 migration, wrangler dev
```

Demonstrates: [bringing your own auth](/how-to/choose-an-auth-strategy), [game worlds on Cloudflare](/how-to/multiplayer-on-cloudflare), [plugin-chat](/how-to/plugin-chat).

## game-arena-fast — the arena with the lossy fast path

The same arena on a Node server, with each seated player's frames and movement commands on unordered WebRTC data channels through the Cloudflare Realtime SFU, beside the WebSocket. A player whose WebRTC fails keeps playing over the WebSocket. Includes a bot runner (`pnpm bench`) and Cloudflare Container packaging.

```bash
cd examples/game-arena-fast
cp .dev.vars.example .dev.vars   # REALTIME_SFU_APP_ID and REALTIME_SFU_BEARER_TOKEN
pnpm dev                         # server on :8080, page on http://localhost:5173
```

Demonstrates: [the multiplayer fast path](/how-to/multiplayer-fast-path), [measuring a world](/how-to/multiplayer-measure-and-tune). See the [game-arena-fast README](https://github.com/mertdogar/super-line/tree/main/examples/game-arena-fast).

## game-kart — a physics kart race with a Unity client

Up to 8 karts and 8 crates simulated with Jolt Physics (WebAssembly) inside a `plugin-multiplayer` world on a Node server. The client is the Unity project in `unity/kart`, signed in with a `plugin-auth` account, using the fast path when the server has SFU credentials. Container packaging included.

```bash
cd examples/game-kart
pnpm start   # world server on :8080, WebSocket on /ws
pnpm bench   # frame sizes and tick cost for a full race
```

Demonstrates: [plugin-multiplayer](/how-to/plugin-multiplayer), [the Unity client](/how-to/unity-client), [the fast path](/how-to/multiplayer-fast-path). See the [game-kart README](https://github.com/mertdogar/super-line/tree/main/examples/game-kart).

## arduino-control — boards and a web page on one account

A server for boards running the [Arduino library](/how-to/arduino-client), with a page that shows each feature the library has. Better Auth handles accounts and board keys in D1; the Worker checks every connection and forwards it to the account's Durable Object, which runs the super-line server. A board that dials with `?encoding=msgpack` speaks MessagePack; the page speaks JSON. The board half is the library's `Control` example, or `ControlEPaper` with a 7.5" e-paper panel.

```bash
cd examples/arduino-control
echo "BETTER_AUTH_SECRET=$(openssl rand -hex 32)" > .dev.vars
pnpm dev
```

Demonstrates: [the Arduino client](/how-to/arduino-client), [per-connection encodings](/how-to/serialization#let-a-connection-pick-its-encoding), [hosting on Cloudflare Durable Objects](/how-to/cloudflare-durable-objects). See the [arduino-control README](https://github.com/mertdogar/super-line/tree/main/examples/arduino-control).

## chat — roles in one room

A human (`user`) and an AI participant (`agent`) join the **same room** with different surfaces. Shows a `shared` `join` + `message` event, role-specific verbs (`say` vs `announce`), and `conn.role`.

```bash
pnpm --filter @super-line/example-chat start
```

Demonstrates: [roles](/how-to/roles-auth), [shared requests](/how-to/requests), [events & rooms](/how-to/events-rooms).

## react-chat — browser app

A live React chat (Vite + a WS server). Open two browser tabs to chat in real time; shows the [React hooks](/how-to/react), a presence [topic](/how-to/topics), and a room broadcast.

```bash
pnpm --filter @super-line/example-react-chat dev   # http://localhost:5173
```

## collections — rows synced into TanStack DB (CLI)

A runnable tracer in one file: typed rows on the contract, row-level security pushed into the query, a `messages ⋈ users` join in TanStack DB, and optimistic writes with rollback, against a real server.

```bash
pnpm --filter @super-line/example-collections start
```

Demonstrates: [row collections](/collections/row-collections), [policies](/collections/policies), [TanStack DB](/collections/tanstack-db).

## collections-chat — a Slack-like app on the chat plugin (+ a live AI agent)

The flagship showcase for [`@super-line/plugin-chat`](/how-to/plugin-chat): a Slack-like app whose **entire durable model** — public/private channels, owner/member roles, send/edit/delete — comes from the plugin, with identity from [`@super-line/plugin-auth`](/how-to/plugin-auth). Sign up with a real email + password, create channels, manage membership (try to remove the last owner and the server refuses), and edit or delete your own messages — every mutation is a [server-authoritative request](/how-to/plugin-chat), not an optimistic row-write. The server declares **no** channel/message policies or handlers of its own — only ephemeral presence/typing garnish, proving host-land signals still compose on a plugin backbone. Every new user lands in **#ask-ai**, where a bot — a *genuine user* the server provisions and runs as a headless `chatClient` — replies (canned offline by default; a [Vercel AI Gateway](https://vercel.com/ai-gateway) key gives it a real brain). The bot is a Vercel AI SDK `ToolLoopAgent` wired with the plugin's [`chatAgentTools`](/how-to/plugin-chat), so it can read the room over its own permission-checked connection before answering. Vite + React 19 + Tailwind v4 + shadcn/ui, durable to SQLite.

```bash
pnpm --filter @super-line/example-collections-chat dev   # web http://localhost:5173 · server ws://localhost:8791
```

Demonstrates: [the chat plugin](/how-to/plugin-chat), [plugin auth](/how-to/plugin-auth), [row-level policies](/collections/policies), the imperative `chatKit` + [AI agents](/how-to/ai-agents).

## chat-supervisor — a human and an AI agent co-edit a canvas

The flagship for [**channel resources**](/how-to/chat-resources): a shared sticky-note **canvas** and a block **doc** that a person and a server-side agent edit at the same time, inside a chat channel. Ask the supervisor *"add a note for each launch task"* and its notes land on the same board you're dragging notes around on — the collaboration surface is a [CRDT document](/collections/crdt-documents) the plugin attaches to the channel, the human edits it through the native [`useDoc`](/how-to/react) handle, and the agent — an **editor** subagent — writes the *same* doc through the acked `write_resource` tool path, both sides merging live (id-keyed maps). The agent is a plain Mastra **supervisor** that delegates canvas edits to the editor and weather look-ups to a **worker**, the whole delegation tree streaming into the channel as [one message](/how-to/chat-streaming); presence avatars in the pane header show who — human or bot — has the doc open. It's the [super-harness](https://github.com/mertdogar/super-harness) supervisor/worker flow rebuilt on super-line alone — no bespoke harness, no bespoke canvas store.

```bash
echo 'AI_GATEWAY_API_KEY=…' > examples/chat-supervisor/.env   # or reuse ../collections-chat/.env
pnpm --filter @super-line/example-chat-supervisor dev   # web http://localhost:5173 · server ws://localhost:8792
```

The example has **three faces on one server**: the web app, a full [**terminal cockpit**](/examples/chat-supervisor-tui) (the same react hooks under OpenTUI — mouse-draggable canvas notes included), and a [**headless line protocol**](/how-to/chat-headless) a script or another agent can drive (`pnpm tui --json | jq`).

Demonstrates: [channel resources](/how-to/chat-resources), [CRDT document collections](/collections/crdt-documents), [the chat plugin](/how-to/plugin-chat), [streamed messages](/how-to/chat-streaming), [chat bots](/how-to/chat-bots), [the terminal cockpit](/examples/chat-supervisor-tui), [headless scripting](/how-to/chat-headless).

## chat-resources — attach collaborative resources to a channel (CLI)

The channel-resources mechanics on their own, no UI: a headless script that declares an **owned** todo list and a **linked** canvas, creates/attaches them to a channel, and drives the same tools an agent would — `createResource`, the native `DocHandle`, the acked `writeResource` path (watch a bad write bounce with a `VALIDATION` error the model could read), the delete cascade, and who's-open presence. The quickest way to read exactly how [channel resources](/how-to/chat-resources) work end to end before wiring your own UI.

```bash
pnpm --filter @super-line/example-chat-resources start
```

Demonstrates: [channel resources](/how-to/chat-resources), [CRDT document collections](/collections/crdt-documents), the `owned`/`linked` lifecycle, the acked agent-write path.

## synced-canvas — roll-your-own CRDT (raw relay)

Two browser apps demonstrating **synced JSON state over super-line, backed by a CRDT** — a collaborative canvas where multiple tabs *and the server* co-edit one document, persisted server-side. super-line stays CRDT-agnostic: it relays opaque base64 update bytes per room and never parses the doc. A debug side panel mirrors the live state and logs each patch tagged by origin (`local` / `peer` / `server`), so you can watch the server's edits land. Built once with [Yjs](https://github.com/yjs/yjs) and once with [Automerge](https://automerge.org) — open either in two windows (run one at a time).

```bash
pnpm --filter @super-line/example-synced-canvas-yjs dev         # http://localhost:5173
pnpm --filter @super-line/example-synced-canvas-automerge dev   # http://localhost:5173
```

Demonstrates: [events & rooms](/how-to/events-rooms), [requests](/how-to/requests) — a hand-rolled CRDT relay; for the built-in version see [CRDT document collections](/collections/crdt-documents).

## ai-canvas — a server-side AI agent as a co-writer

The [synced-canvas](#synced-canvas-—-roll-your-own-crdt-raw-relay) board rebuilt on a [CRDT document collection](/collections/crdt-documents) (`@super-line/collections-crdt-memory` in `document` mode — typed and validated on every write), with a **server-side LLM agent that co-edits the same board**. Type a prompt ("add three blue squares in a row, then delete the red one") — a single `agentEdit` request opens a reactive co-writer (`srv.collection('scene').open(id)`), reads the live board (`getSnapshot`), and drives it with four tools mapped onto doc primitives — `update` to add/move/recolor, `delete(path)` to remove. The agent's edits fan out to every tab and **merge** with your concurrent drags (document-mode CRDT), so you can keep editing while it works. Built with the [AI SDK](https://ai-sdk.dev) over the [Vercel AI Gateway](https://vercel.com/docs/ai-gateway); the board itself is a fully working collaborative canvas even without a key. Open two windows (`?name=ada`, `?name=bob`) — server and web bind `0.0.0.0`, so a phone on the same network can join too.

```bash
cp examples/ai-canvas/.env.example examples/ai-canvas/.env   # set AI_GATEWAY_API_KEY
pnpm --filter @super-line/example-ai-canvas dev   # http://localhost:5373
```

Demonstrates: [CRDT document collections](/collections/crdt-documents), the reactive server-side co-writer, [React hooks](/how-to/react).

## ai-canvas-pglite — the AI canvas, re-clustered over Postgres + Electric

The [ai-canvas](#ai-canvas-—-a-server-side-ai-agent-as-a-co-writer) board re-clustered across **two nodes** on the self-clustering [`@super-line/collections-crdt-pglite`](/collections/crdt-documents) **CRDT document collection**. Same UX — drag shapes, ask a server-side AI agent ("add three blue circles in a row, then delete the red one") — but CRDT convergence rides **central Postgres + Electric**, not super-line's adapter. Every write is validated against the contract schema, then appended as an opaque Yjs delta to an append-only op-log in Postgres; Electric streams it to each node's in-memory PGlite replica, which folds the deltas and fans them to its local tabs. Concurrent edits to *different* shapes merge across nodes (`clustering: 'self'`). A separate broker-less libp2p mesh carries presence/inspector so the Control Center sees the whole cluster. Needs Docker; the board works without an AI Gateway key (only the agent request needs one).

```bash
cp examples/ai-canvas-pglite/.env.example examples/ai-canvas-pglite/.env   # set AI_GATEWAY_API_KEY
docker compose -f examples/ai-canvas-pglite/docker-compose.yml up --build
```

Open `http://localhost:8200` (node-1) and `http://localhost:8200/?node=2` (node-2); Control Center at `http://localhost:8201`.

Demonstrates: [CRDT document collections](/collections/crdt-documents), the reactive server-side co-writer, self-clustering (Postgres + Electric).

## hono — one server for HTTP + WebSockets

super-line attached to a [Hono](https://hono.dev) app (`@hono/node-server`) on **one process, one port**: Hono serves the built frontend and REST routes while super-line owns the WebSocket bus, both on the same Node `http.Server` (the `{ server }` option — no library changes). Three live cards — a server-uptime [topic](/how-to/topics), shared todos (req/res + a topic), and shared cursors whose identity is assigned server-side into `ctx` — plus a `POST /api/todos` **REST→WS bridge**: `curl` a todo in and watch it appear in every open tab. The bridge route and the WS upgrade share one auth rule. Open a few tabs and move your mouse.

```bash
pnpm --filter @super-line/example-hono build
pnpm --filter @super-line/example-hono start   # http://localhost:3000
```

Demonstrates: [topics](/how-to/topics), [requests](/how-to/requests), [middleware & lifecycle](/how-to/middleware-lifecycle), composing with an HTTP framework.

## transports — same app, any wire

The headline of pluggable transports: **one contract, one server, identical client code — over WebSocket, HTTP (SSE), and libp2p at once.** A single server mounts all three server transports; three clients call the exact same `echo` with only the transport line differing, and one server push fans out to every wire. Same handlers, same validation, same rooms/topics — the transport is just the pipe, swappable per deployment without touching application code.

```bash
pnpm --filter @super-line/example-transports start
```

Demonstrates: [transports](/how-to/choose-a-transport), [the HTTP transport](/how-to/transport-http), [the libp2p transport](/how-to/transport-libp2p).

## cloudflare — a node inside a Durable Object

Sign-up and sign-in ([`plugin-auth`](/how-to/plugin-auth)), a live `#general` channel ([`plugin-chat`](/how-to/plugin-chat)), and the Control Center channel, all in **one Cloudflare Durable Object**, with every row in the object's own SQLite. The page is plain TypeScript served by the same Worker as static assets. Stay idle for 15 seconds and send again: the node was evicted and woke as a new instance, and neither browser window reconnected.

```bash
pnpm build                                   # from the repo root, once
cd examples/cloudflare && pnpm dev           # vite build && wrangler dev → http://localhost:8787
pnpm run deploy                              # to your Cloudflare account
```

Demonstrates: [hosting on Cloudflare Durable Objects](/how-to/cloudflare-durable-objects), [backends](/collections/backends), [plugin-auth](/how-to/plugin-auth), [plugin-chat](/how-to/plugin-chat). See the [cloudflare README](https://github.com/mertdogar/super-line/tree/main/examples/cloudflare).

## react-chat-cloudflare — a multi-tenant chat, one Durable Object per organization

A Slack-shaped React chat where accounts and organizations live in one **Cloudflare D1** database ([Better Auth](https://better-auth.com) with its organization plugin) and each organization's channels, messages and documents live in **its own Durable Object**. The Worker checks the session and the membership before a socket reaches an organization, and removing someone closes the sockets they already have open. [`plugin-chat`](/how-to/plugin-chat) runs here without `plugin-auth`.

```bash
cd examples/react-chat-cloudflare
cp .dev.vars.example .dev.vars   # BETTER_AUTH_SECRET for wrangler dev
pnpm dev                         # vite build, local D1 migration, wrangler dev → http://localhost:8787
```

Demonstrates: [hosting on Cloudflare Durable Objects](/how-to/cloudflare-durable-objects), [bringing your own auth](/how-to/choose-an-auth-strategy), [plugin-chat](/how-to/plugin-chat), [channel documents](/how-to/chat-resources). See the [react-chat-cloudflare README](https://github.com/mertdogar/super-line/tree/main/examples/react-chat-cloudflare).

## cloudflare-remote-rows — another Durable Object's tables, live

A `Store` Durable Object is a plain SQLite database whose tables are whatever SQL you run against it; the super-line node serves every store's tables to subscribers as one read-only collection. Run SQL in one window and watch the rows change in another. Local only: it has no authentication.

```bash
pnpm build                                          # from the repo root, once
cd examples/cloudflare-remote-rows && pnpm dev      # vite build && wrangler dev → http://localhost:8787
```

Demonstrates: [remote rows](/how-to/cloudflare-remote-rows). See the [cloudflare-remote-rows README](https://github.com/mertdogar/super-line/tree/main/examples/cloudflare-remote-rows).

## react-chat-transports — the whole plugin stack, on any wire

A Slack-shaped React chat built almost entirely out of [`plugin-auth`](/how-to/plugin-auth) and [`plugin-chat`](/how-to/plugin-chat) — accounts, sessions, channels, membership control, row-level security, durable history — running over **WebSocket**, **HTTP (SSE)** or **libp2p**. This is the example that proves the plugins sit *above* the transport seam: the app's whole contract is `defineContract({ roles: { user: {} }, plugins: [authContract(), chatContract()] })`, and `srv.implement({})` asserts it added no surface of its own. Pick the wire per tab with `?transport=` (choosing one reloads; the access token persists, so you land back signed in on the new wire), and each message carries a badge showing which wire sent it. Single node by design: this is the *client*-transport axis, not server↔server fan-out (for that, see the `react-chat-cluster-*` examples). Needs Docker (or run the server + SPA locally).

```bash
cd examples/react-chat-transports && docker compose up --build
```

Chat at `http://localhost:8100` (seeded demo logins `ada@example.com` / `grace@example.com`, password `superline`), Control Center at `http://localhost:8101`.

It also carries the browser-side **JWT** demo: a bearer-token panel where the server issues a short-lived signed token over an authenticated route, has a third service verify it with the shared secret alone — no super-line, no database — and hands it to another tab on another wire, which connects with `params: { jwt }` and no stored access token.

Demonstrates: [transports](/how-to/choose-a-transport), [plugin-auth](/how-to/plugin-auth), [plugin-chat](/how-to/plugin-chat), [the HTTP transport](/how-to/transport-http).

## auth — identity, row security & bearer tokens (CLI)

The [`plugin-auth`](/how-to/plugin-auth) walkthrough, printed step by step: email/password sign-up, a private `notes` collection where row security keys on the logged-in user, roles granted as plain data (a co-write to a user row lets Alice's existing token open an `admin` connection), and **JWT** — minted from a live session, verified offline with `jose` and nothing else, then used to connect. It closes on the honest part: `revoke()` disconnects Bob everywhere, yet his outstanding JWT still connects until it expires, and only `users.deactivate()` shuts that door.

```bash
pnpm --filter @super-line/example-auth start
```

Demonstrates: [plugin-auth](/how-to/plugin-auth), [roles & auth](/how-to/roles-auth), [policies](/collections/policies).

## presence — introspection, targeted send & server→client requests

Boots **two nodes** sharing one in-memory bus (no Docker needed) and shows the server-side toolkit across nodes: `cluster.count`/`topology`/`isOnline`, a `toUser(...).emit` from the node that *doesn't* hold the socket, and a `toConn(id).request(...)` where one node asks a client a question and awaits the typed reply (the client answers via `client.implement`).

```bash
pnpm --filter @super-line/example-presence start
```

Demonstrates: [introspection & presence](/how-to/introspection-and-presence).

## event-bus — single-process cluster event bus

One process shows the [cluster event bus](/how-to/cluster-event-bus) on a shared topic: a `server.publish` fans out to several in-process `server.subscribe` listeners (showing local echo — your own publish fires in-process, no round-trip) plus one client subscriber over WS. No Redis needed.

```bash
pnpm --filter @super-line/example-event-bus start
```

Demonstrates: [the cluster event bus](/how-to/cluster-event-bus).

## bus-cluster — multi-node server.subscribe showcase

A cluster via Docker Compose: **Redis + Caddy + 3 server nodes + watcher clients**. Every node bumps a counter and `server.subscribe`s to every node's bumps, converging a shared tally — own bumps land in-process via local echo, peers' arrive over Redis. node-1 publishes a client-facing `total` snapshot. Needs Docker.

```bash
cd examples/bus-cluster && docker compose up
```

Demonstrates: [the cluster event bus](/how-to/cluster-event-bus), [scaling & adapters](/how-to/choose-an-adapter).

## scaling — a real multi-node cluster

A genuine cluster via Docker Compose: **Redis + a Caddy load balancer + 3 server nodes + 6 client containers**. Caddy round-robins each client onto a node; you watch room broadcasts, a topic, and `stats` gossip — migrated to a shared `stats` topic over the cluster event bus — fan out across separate processes. Needs Docker.

```bash
cd examples/scaling && docker compose up
```

See [`examples/scaling/README.md`](https://github.com/mertdogar/super-line/tree/main/examples/scaling) for what to watch, how to connect your own client to the load balancer, and `--scale`.

Demonstrates: [scaling & adapters](/how-to/choose-an-adapter), [the cluster event bus](/how-to/cluster-event-bus).

## scaling-rabbitmq — the same cluster over RabbitMQ

[`scaling`](#scaling-—-a-real-multi-node-cluster) with **RabbitMQ** as the substrate instead of Redis (via [`@super-line/adapter-rabbitmq`](/how-to/adapter-rabbitmq)): RabbitMQ + a Caddy load balancer + 3 nodes + 6 client containers. Channels become routing keys on a `direct` exchange, so the broker selectively routes each message only to the nodes that subscribed. Same room/topic/cluster-event-bus fan-out across processes; the only structural change is the (async) adapter factory. The RabbitMQ management UI is at `http://localhost:15672` (`superline` / `superline`). Needs Docker.

```bash
cd examples/scaling-rabbitmq && docker compose up
```

Demonstrates: [scaling & adapters](/how-to/choose-an-adapter), [the RabbitMQ adapter](/how-to/adapter-rabbitmq), [the cluster event bus](/how-to/cluster-event-bus).

## scaling-zeromq — the same cluster, brokerless over ZeroMQ

[`scaling`](#scaling-—-a-real-multi-node-cluster) with **no Redis** — the nodes peer directly over a [ZeroMQ](https://zeromq.org) mesh via [`@super-line/adapter-zeromq`](/how-to/adapter-zeromq). One shared mesh fans out all three flows (room broadcast, topic, and `stats` over the cluster event bus). Discovery is just **plain DNS names** on the compose network — no broker, no peer IDs, no registry; ZeroMQ's `connect` is lazy and auto-reconnecting, so nodes start in any order. Mesh mode suits a handful of nodes; for a larger fleet run a forwarder (`npx super-line-zeromq-proxy`). Needs Docker.

```bash
cd examples/scaling-zeromq && docker compose up
```

Demonstrates: [scaling & adapters](/how-to/choose-an-adapter), [the ZeroMQ adapter](/how-to/adapter-zeromq), [the cluster event bus](/how-to/cluster-event-bus).

## scaling-libp2p — the same cluster, no broker

The `scaling` cluster with no Redis: three nodes peer over libp2p gossipsub through `@super-line/adapter-libp2p`, and a Caddy load balancer spreads six clients across them. A room broadcast, a timed topic and the cluster event bus all cross nodes.

```bash
cd examples/scaling-libp2p && docker compose up
```

Demonstrates: [the libp2p adapter](/how-to/adapter-libp2p), [choosing an adapter](/how-to/choose-an-adapter). See the [scaling-libp2p README](https://github.com/mertdogar/super-line/tree/main/examples/scaling-libp2p) for Kubernetes.

## react-chat-cluster — the browser app, across two servers

[`react-chat`](#react-chat-—-browser-app) behind a real cluster via Docker Compose: **Redis + 2 server nodes + a Caddy** that serves the built SPA *and* round-robins `/ws` across the nodes. Open `http://localhost:8080` in several tabs — each lands on a different node (shown in the header), yet messages cross servers via a `room.broadcast` over the Redis adapter, and the online count is cluster-wide via `cluster.room(...)`. Needs Docker.

```bash
cd examples/react-chat-cluster && docker compose up
```

See [`examples/react-chat-cluster/README.md`](https://github.com/mertdogar/super-line/tree/main/examples/react-chat-cluster) for the topology and what each tab shows.

Demonstrates: [React hooks](/how-to/react), [scaling & adapters](/how-to/choose-an-adapter), [introspection & presence](/how-to/introspection-and-presence).

## react-chat-cluster-libp2p — the same cluster, no broker

The same browser app and Control Center as `react-chat-cluster` above, but with **no Redis** — the two nodes peer directly over libp2p gossipsub via [`@super-line/adapter-libp2p`](/how-to/adapter-libp2p). Same React SPA, same cross-node messages and cluster-wide (gossip-replicated) presence; the only structural change is the adapter line. Ports are offset (web `:8090`, Control Center `:8091`) so it runs alongside the Redis variant. Needs Docker.

```bash
cd examples/react-chat-cluster-libp2p && docker compose up --build
```

Demonstrates: [React hooks](/how-to/react), [scaling & adapters](/how-to/adapter-libp2p), [introspection & presence](/how-to/introspection-and-presence).

## react-chat-cluster-rabbitmq — the same cluster over RabbitMQ

[`react-chat-cluster`](#react-chat-cluster-—-the-browser-app-across-two-servers) with **RabbitMQ** as the broker (via [`@super-line/adapter-rabbitmq`](/how-to/adapter-rabbitmq)) instead of Redis — same React SPA, same Control Center. A single Caddy serves the SPA and `round_robin`s `/ws` across two nodes; messages cross process boundaries through the broker, and the cluster-wide online count comes from the adapter's **gossip-replicated** presence directory (eventually consistent — RabbitMQ has no shared key-value store). The only structural change from the Redis variant is the (async) adapter line. Ports are offset so all three cluster variants run at once. Needs Docker.

```bash
cd examples/react-chat-cluster-rabbitmq && docker compose up --build
```

App at `http://localhost:8100`, Control Center at `http://localhost:8101`; RabbitMQ management UI at `http://localhost:15673`.

Demonstrates: [React hooks](/how-to/react), [the RabbitMQ adapter](/how-to/adapter-rabbitmq), [introspection & presence](/how-to/introspection-and-presence).

## react-chat-cluster-zeromq — delete your broker

[`react-chat-cluster`](#react-chat-cluster-—-the-browser-app-across-two-servers) with **Redis deleted** — same React app, same Control Center, same behavior, but **no broker service** in the stack. Three nodes peer directly over a [ZeroMQ](https://zeromq.org) mesh (via [`@super-line/adapter-zeromq`](/how-to/adapter-zeromq)), so a message typed in a tab on node-1 still reaches a tab on node-3. The only code change is the adapter line; discovery is just DNS names on the compose network. The Control Center is the best way to *see* the brokerless mesh — no broker box in the topology, the three nodes peering directly. Needs Docker.

```bash
cd examples/react-chat-cluster-zeromq && docker compose up --build
```

App at `http://localhost:8080`, Control Center at `http://localhost:8081`.

Demonstrates: [React hooks](/how-to/react), [the ZeroMQ adapter](/how-to/adapter-zeromq), [introspection & presence](/how-to/introspection-and-presence).

## libp2p-nat — servers behind NAT, browsers over WebRTC

A chat cluster where the **servers aren't directly reachable** — their libp2p nodes advertise *only* a `/p2p-circuit` reservation and `/webrtc`. Browser clients, sitting outside the network entirely, reach them over **WebRTC**, signalled through one small public relay that also lets the servers discover and mesh with each other. One libp2p node per server feeds both the libp2p **transport** (browser↔server) and the libp2p **adapter** (server↔server); STUN (`src/ice.ts`) is what lets WebRTC cross real NATs (a phone on cellular reaching a server behind a home router). Reuses the [`react-chat-cluster-libp2p`](#react-chat-cluster-libp2p-—-the-same-cluster-no-broker) contract and UI nearly unchanged — only the connectivity differs. Needs Docker.

```bash
cd examples/libp2p-nat && docker compose up --build
```

Chat at `http://localhost:8080`, Control Center at `http://localhost:8091`.

Demonstrates: [the libp2p transport](/how-to/transport-libp2p), [the libp2p adapter](/how-to/adapter-libp2p), [scaling & adapters](/how-to/choose-an-adapter).
