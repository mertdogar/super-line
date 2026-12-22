<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/logo-dark.svg">
  <img alt="super-line" src="assets/logo-light.svg" width="340">
</picture>

### The realtime backend for TypeScript apps

[![License: MIT](https://img.shields.io/badge/license-MIT-22d3ee?style=flat-square&labelColor=1a1d24)](LICENSE)
[![Built with TypeScript](https://img.shields.io/badge/TypeScript-strict-22d3ee?style=flat-square&labelColor=1a1d24)](https://www.typescriptlang.org/)
[![Standard Schema](https://img.shields.io/badge/Standard%20Schema-ready-22d3ee?style=flat-square&labelColor=1a1d24)](https://standardschema.dev)
[![Docs](https://img.shields.io/badge/docs-super--line.dogar.biz-22d3ee?style=flat-square&labelColor=1a1d24)](https://super-line.dogar.biz/)

<br />

<img alt="super-line chat example" src="assets/chat.png" width="520">

</div>

<br />

**super-line** is the realtime backend for TypeScript apps. You declare live data, auth, background jobs, chat and multiplayer in **one typed contract** that both the server and the client import, so types flow end to end with no codegen. One server serves it all, and the same code runs on one node or a cluster.

> 🚀 **New here? [Start here](https://super-line.dogar.biz/start)**: what it is, the whole loop in three files, and where to go next.
>
> 📖 **Full documentation: [super-line.dogar.biz](https://super-line.dogar.biz/)** — guides, the complete API reference, and runnable examples.

## Contents

- [Features](#features)
- [Install](#install)
- [Quickstart](#quickstart)
- [Documentation](#documentation)
- [Examples](#examples)
- [Use with your AI agent](#use-with-your-ai-agent)
- [Comparison & FAQ](#comparison--faq)
- [Development](#development)
- [Packages](#packages)
- [Status](#status)

## Features

| | |
| --- | --- |
| 🧩 **Live data** | Typed [collections](https://super-line.dogar.biz/collections/row-collections) that sync to every client as rows change, with row-level security on the server. [Shared documents](https://super-line.dogar.biz/collections/crdt-documents) merge concurrent edits. Storage: memory, SQLite, Postgres, or Cloudflare Durable Object SQLite. |
| 📈 **Scale out** | Same code on one node or a cluster. Add nodes with one [adapter](https://super-line.dogar.biz/how-to/choose-an-adapter) line (Redis, libp2p, RabbitMQ, ZeroMQ), or run a node as a [Cloudflare Durable Object](https://super-line.dogar.biz/how-to/cloudflare-durable-objects). |
| 🔐 **Auth** | [Email and password sign-up, sessions, data-driven roles, API keys, JWT](https://super-line.dogar.biz/how-to/plugin-auth). |
| ⏱️ **Queues** | [Durable jobs](https://super-line.dogar.biz/how-to/plugin-queue) with retries, concurrency limits and cron, stored in your collections. No Redis needed. |
| 💬 **Chat** | [Channels, members and messages](https://super-line.dogar.biz/how-to/plugin-chat), with streaming AI replies and documents attached to a channel. |
| 🎮 **Peer and multiplayer** | [Direct WebRTC links between clients](https://super-line.dogar.biz/how-to/plugin-peer), and [game worlds](https://super-line.dogar.biz/how-to/plugin-multiplayer) the server runs on a fixed tick. |

Every layer is replaceable: the client ↔ server **transport** (WebSocket, HTTP, libp2p/WebRTC, Cloudflare, loopback), the server ↔ server **adapter**, the **storage backend**, and **plugins**. Write your own against the published interfaces, or [build a plugin](https://super-line.dogar.biz/how-to/building-plugins). For debugging there's a [Control Center](https://super-line.dogar.biz/how-to/control-center) for the cluster and a [DevTools panel](https://super-line.dogar.biz/how-to/devtools-panel) for one tab.

<br />

<img alt="The super-line DevTools panel in Activity mode — one row per operation, showing a sendMessage request at 16ms, the row insert it produced, and a resubscribe that returned zero rows then seven, with the selected operation's wire frame in the inspector alongside" src="docs/public/devtools/activity.png">

<sub>The [DevTools panel](https://super-line.dogar.biz/how-to/devtools-panel) — what one tab's client did and knows. A request that never left the socket, the exact reconnect backoff, per-subscription row routing, and deliveries with zero listeners: none of it reaches the server, so none of it shows up in a server-side tool.</sub>

## Install

```bash
pnpm add @super-line/core @super-line/server @super-line/client @super-line/transport-websocket zod

# other client↔server transports (WebSocket is the default above)
pnpm add @super-line/transport-http      # HTTP/SSE + long-poll
pnpm add @super-line/transport-libp2p    # libp2p / WebRTC (bring-your-own node)
pnpm add @super-line/transport-loopback  # in-memory, for tests
pnpm add @super-line/transport-cloudflare  # the server inside a Cloudflare Durable Object (clients use WebSocket)

# server↔server fan-out adapters (only needed for >1 node)
pnpm add @super-line/adapter-redis     # central broker
pnpm add @super-line/adapter-rabbitmq  # AMQP broker
pnpm add @super-line/adapter-zeromq    # brokerless mesh / forwarder
pnpm add @super-line/adapter-libp2p    # decentralized gossip, broker-less

# collections — typed relational rows (pick a backend; client-side joins via TanStack DB)
pnpm add @super-line/collections-memory  # in-memory · relay
pnpm add @super-line/collections-sqlite  # durable (better-sqlite3) · relay
pnpm add @super-line/collections-pglite  # self-clustering (Postgres + Electric)
pnpm add @super-line/collections-cloudflare  # durable, inside a Cloudflare Durable Object
pnpm add @super-line/tanstack-db         # the TanStack DB adapter (joins, live queries)

# durable server-side jobs and cron schedules (runs on a collections backend above —
# memory/sqlite for one node, pglite for a cluster)
pnpm add @super-line/plugin-queue

# direct client-to-client rooms over WebRTC data channels (the server only brokers)
pnpm add @super-line/plugin-peer

# server-run game worlds: fixed tick, seats, client prediction and interpolation
pnpm add @super-line/plugin-multiplayer

pnpm add @super-line/react             # React hooks
```

Every `@super-line/*` package declares `@super-line/core` as a **peer**, so install it once — the first line above does. pnpm and npm 7+ add missing peers for you; Yarn does not.

Requirements: **Node 18+** (server), or a Cloudflare Durable Object with `nodejs_compat`. The WebSocket client uses the global `WebSocket` (browsers, and Node 22+); on older Node, pass `webSocketClientTransport({ url, WebSocket })`.

## Quickstart

The same three files as [Start here](https://super-line.dogar.biz/start): a contract with a `messages` collection and a `send` request, a server that stores each message, and a client that sees every message live.

### 1. Contract (imported by both sides)

```ts
// src/contract.ts
import * as z from 'zod'
import { defineContract } from '@super-line/core'

export const app = defineContract({
  collections: {
    messages: {
      schema: z.object({ id: z.string(), from: z.string(), text: z.string(), at: z.number() }),
      key: 'id',
    },
  },
  roles: {
    user: {
      clientToServer: {
        send: { input: z.object({ text: z.string().min(1) }), output: z.object({ id: z.string() }) },
      },
    },
  },
})
```

### 2. Server

```ts
// src/server.ts
import http from 'node:http'
import { randomUUID } from 'node:crypto'
import { createSuperLineServer } from '@super-line/server'
import { webSocketServerTransport } from '@super-line/transport-websocket'
import { memoryCollections } from '@super-line/collections-memory'
import { app } from './contract'

const server = http.createServer()

const srv = createSuperLineServer(app, {
  transports: [webSocketServerTransport({ server })],
  authenticate: (h) => ({ role: 'user' as const, ctx: { name: h.query.name ?? 'anon' } }),
  collections: memoryCollections(),
  // Clients may read every message. Only the server writes them.
  policies: { messages: { read: () => undefined, write: () => false } },
})

srv.implement({
  user: {
    send: async ({ text }, ctx) => {
      const id = randomUUID()
      await srv.collection('messages').insert({ id, from: ctx.name, text, at: Date.now() })
      return { id }
    },
  },
})

server.listen(3000, () => console.log('listening on ws://localhost:3000'))
```

### 3. Client

```ts
// src/client.ts
import { createSuperLineClient } from '@super-line/client'
import { webSocketClientTransport } from '@super-line/transport-websocket'
import { app } from './contract'

const name = process.argv[2] ?? 'ada'
const client = createSuperLineClient(app, {
  transport: webSocketClientTransport({ url: 'ws://localhost:3000' }),
  role: 'user',
  params: { name },
})

const messages = client.collection('messages').subscribe({ orderBy: [{ field: 'at', dir: 'asc' }] })
messages.subscribe(() => console.log(messages.rows().map((m) => `${m.from}: ${m.text}`)))
await messages.ready

await client.send({ text: `hi from ${name}` })
```

### Run it

```bash
npm install @super-line/core @super-line/server @super-line/client @super-line/transport-websocket @super-line/collections-memory zod
npm install -D tsx typescript @types/node
npm pkg set type=module
npx tsx src/server.ts      # terminal 1
npx tsx src/client.ts ada  # terminal 2
npx tsx src/client.ts bob  # terminal 3: ada's terminal prints bob's message the moment he sends it
```

### Presence & cross-node reach (optional)

```ts
// server: identify connections so the cluster view + toUser can find them
createSuperLineServer(app, {
  transports: [webSocketServerTransport({ server })],
  authenticate,
  identify: (conn) => conn.ctx.userId,
})

await srv.cluster.count()                 // total connections cluster-wide
await srv.isOnline('u42')                 // connected on any node?
srv.toUser('u42').emit('message', { ... }) // reach every device, any node

// ask a specific client and await its typed reply (across nodes):
const { ok } = await srv.toConn(connId).request('confirm', { q: 'Deploy now?' })
// client side: client.implement({ confirm: async ({ q }) => ({ ok: true }) })
```

See [Introspection & presence](https://super-line.dogar.biz/how-to/introspection-and-presence) for the full surface.

## Documentation

The full docs live at **[super-line.dogar.biz](https://super-line.dogar.biz/)**:

- **Learn** — [Start here](https://super-line.dogar.biz/start), then the seven-step path: [Run a server](https://super-line.dogar.biz/tutorials/run-a-server) · [Connect a typed client](https://super-line.dogar.biz/tutorials/connect-a-client) · [Make it React](https://super-line.dogar.biz/tutorials/react-hooks) · [Store your data](https://super-line.dogar.biz/tutorials/store-your-data) · [Add auth + chat](https://super-line.dogar.biz/tutorials/add-auth-and-chat) · [Collaborate on one document](https://super-line.dogar.biz/tutorials/collaborate-with-crdt) · [Go multi-node](https://super-line.dogar.biz/tutorials/go-multi-node). Going deeper: [Put a live AI agent in the chat](https://super-line.dogar.biz/tutorials/ai-agent-chat) · [Co-edit a canvas with an agent](https://super-line.dogar.biz/tutorials/collaborative-canvas-with-agent) · [Run your first durable job](https://super-line.dogar.biz/tutorials/first-queue) · [Build a small multiplayer game](https://super-line.dogar.biz/tutorials/build-a-multiplayer-game)
- **How-to** — [Requests](https://super-line.dogar.biz/how-to/requests) · [Events & rooms](https://super-line.dogar.biz/how-to/events-rooms) · [Topics](https://super-line.dogar.biz/how-to/topics) · [Roles & auth](https://super-line.dogar.biz/how-to/roles-auth) · [Connection env](https://super-line.dogar.biz/how-to/connection-env) · [Middleware & lifecycle](https://super-line.dogar.biz/how-to/middleware-lifecycle) · [Errors](https://super-line.dogar.biz/how-to/errors) · [Serialization](https://super-line.dogar.biz/how-to/serialization) · [React](https://super-line.dogar.biz/how-to/react) · [Choose an adapter](https://super-line.dogar.biz/how-to/choose-an-adapter) · [Host on Cloudflare Durable Objects](https://super-line.dogar.biz/how-to/cloudflare-durable-objects) · [Testing](https://super-line.dogar.biz/how-to/testing) · [Debug one tab with the DevTools panel](https://super-line.dogar.biz/how-to/devtools-panel)
- **Plugins** — [Authentication](https://super-line.dogar.biz/how-to/plugin-auth) · [Queues & workers](https://super-line.dogar.biz/how-to/plugin-queue) · [Enqueue & observe jobs](https://super-line.dogar.biz/how-to/queue-jobs) · [Schedule periodic work](https://super-line.dogar.biz/how-to/queue-schedules) · [Run queues across a cluster](https://super-line.dogar.biz/how-to/queue-clusters) · [Chat backbone](https://super-line.dogar.biz/how-to/plugin-chat) · [Stream an agent's turn](https://super-line.dogar.biz/how-to/chat-streaming) · [Run an AI chat bot](https://super-line.dogar.biz/how-to/chat-bots) · [Channel resources](https://super-line.dogar.biz/how-to/chat-resources) · [Drive a channel from scripts](https://super-line.dogar.biz/how-to/chat-headless) · [Peer rooms](https://super-line.dogar.biz/how-to/plugin-peer) · [Game worlds](https://super-line.dogar.biz/how-to/plugin-multiplayer) · [Game worlds on Cloudflare](https://super-line.dogar.biz/how-to/multiplayer-on-cloudflare) · [Measure and tune a game world](https://super-line.dogar.biz/how-to/multiplayer-measure-and-tune)
- **Collections** — [Overview](https://super-line.dogar.biz/collections/) · [Row collections](https://super-line.dogar.biz/collections/row-collections) · [CRDT documents](https://super-line.dogar.biz/collections/crdt-documents) · [Policies](https://super-line.dogar.biz/collections/policies) · [TanStack DB](https://super-line.dogar.biz/collections/tanstack-db) · [Backends](https://super-line.dogar.biz/collections/backends)
- **Concepts** — [Why super-line](https://super-line.dogar.biz/concepts/why-super-line) · [The contract](https://super-line.dogar.biz/concepts/the-contract) (roles, direction & the four flavors) · [Server-authoritative](https://super-line.dogar.biz/concepts/server-authoritative) · [Transports vs. adapters](https://super-line.dogar.biz/concepts/transports-and-adapters) · [Reconnection & delivery](https://super-line.dogar.biz/concepts/reconnection-delivery) · [Queues and workers](https://super-line.dogar.biz/concepts/queues-and-workers) · [Server-ticked worlds](https://super-line.dogar.biz/concepts/server-ticked-worlds)
- **[API reference](https://super-line.dogar.biz/reference/)** — generated from source: every export, option, and type.

## Examples

```bash
pnpm install

# Node end-to-end — a human (user) and an AI (agent) in one room:
pnpm --filter @super-line/example-chat start

# Browser React chat (Vite + WS server; open two tabs to chat live):
pnpm --filter @super-line/example-react-chat dev   # http://localhost:5173

# Typed row collections end-to-end — RLS policies, live queries, TanStack DB on the client (one Node script):
pnpm --filter @super-line/example-collections start

# Slack-like chat (Vite + React 19 + shadcn) built on the plugin pair — real login via plugin-auth,
# channels/membership/messages from plugin-chat, plus a live LLM agent to talk to; persisted to SQLite:
pnpm --filter @super-line/example-collections-chat dev   # http://localhost:5173

# FLAGSHIP — a human and a Mastra agent co-edit a CRDT canvas from inside a chat channel
# (plugin-chat channel resources + streamed delegation cards), with three faces: web UI,
# terminal cockpit (TUI), and headless JSONL. Needs an AI Gateway key:
pnpm --filter @super-line/example-chat-supervisor dev   # http://localhost:5173 (set AI_GATEWAY_API_KEY)

# Channel-resource mechanics, headless: owned vs linked CRDT docs attached to a chat channel,
# acked writes, who's-open presence — one Node script, no UI, no LLM:
pnpm --filter @super-line/example-chat-resources start

# Collaborative canvas — synced JSON state over super-line, backed by a CRDT (open two tabs;
# server is a co-writer, with a live state + patch debug panel). Run one at a time:
pnpm --filter @super-line/example-synced-canvas-yjs dev         # Yjs        · http://localhost:5173
pnpm --filter @super-line/example-synced-canvas-automerge dev   # Automerge  · http://localhost:5173

# AI co-writer canvas — a server-side LLM agent co-edits the same CRDT board as you, via
# srv.collection('scene').open(id) (reactive read + update + surgical delete). Needs an AI Gateway key:
pnpm --filter @super-line/example-ai-canvas dev   # http://localhost:5373 (set AI_GATEWAY_API_KEY)

# Hono (HTTP) + super-line (WS) on ONE port — uptime topic, shared todos, live cursors + a curl→WS bridge:
pnpm --filter @super-line/example-hono build && pnpm --filter @super-line/example-hono start   # http://localhost:3000

# One contract over THREE transports at once — WS + HTTP + libp2p, three clients, identical results:
pnpm --filter @super-line/example-transports start

# A node inside a Cloudflare Durable Object — auth + chat + inspector, rows in the object's SQLite;
# idle 15 s, send again: the node woke as a new instance and no browser reconnected:
cd examples/cloudflare && pnpm dev   # http://localhost:8787 (after `pnpm build` at the root)

# Multi-tenant React chat on Cloudflare — accounts + orgs in D1 (Better Auth), one Durable Object per org:
cd examples/react-chat-cloudflare && cp .dev.vars.example .dev.vars && pnpm dev   # http://localhost:8787

# Token auth with roles (admin-only `secret`; user gets NOT_FOUND):
pnpm --filter @super-line/example-auth start

# Presence + targeted send + server→client requests across 2 nodes (no Docker):
pnpm --filter @super-line/example-presence start

# Cluster event bus in one process — server.publish + several server.subscribe listeners (local echo) + a client subscriber (no Redis):
pnpm --filter @super-line/example-event-bus start

# Real cluster: Redis + Caddy LB + 3 nodes + 6 clients, fan-out across processes (needs Docker):
cd examples/scaling && docker compose up

# Same cluster, decentralized: 3 nodes peer over libp2p — NO broker (needs Docker):
cd examples/scaling-libp2p && docker compose up

# Chat servers behind NAT: browsers reach them over WebRTC via one public circuit-relay-v2 relay (needs Docker):
cd examples/libp2p-nat && docker compose up

# Brokerless cluster: 3 nodes peer over a ZeroMQ mesh, NO broker (needs Docker):
cd examples/scaling-zeromq && docker compose up

# Cluster over a RabbitMQ broker: 3 nodes fan out via adapter-rabbitmq (needs Docker):
cd examples/scaling-rabbitmq && docker compose up

# The react-chat-cluster: Redis + 2 nodes + web + the Control Center in Docker (needs Docker):
cd examples/react-chat-cluster && docker compose up --build

# Same react-chat-cluster, decentralized: nodes peer over libp2p gossipsub — NO broker (needs Docker):
cd examples/react-chat-cluster-libp2p && docker compose up --build

# "Delete your broker": the react-chat-cluster with Redis removed, on a ZeroMQ mesh (needs Docker):
cd examples/react-chat-cluster-zeromq && docker compose up --build

# Same react-chat-cluster on a RabbitMQ (AMQP) broker via adapter-rabbitmq (needs Docker):
cd examples/react-chat-cluster-rabbitmq && docker compose up --build

# The auth + chat plugin stack over any wire — pick WebSocket / HTTP / libp2p per tab (needs Docker):
cd examples/react-chat-transports && docker compose up --build

# AI co-writer canvas on a self-clustering CRDT document collection (Postgres + Electric, NO adapter).
# Needs an AI Gateway key:
cd examples/ai-canvas-pglite && docker compose up   # set AI_GATEWAY_API_KEY

# Bus across a cluster: Redis + Caddy + 3 nodes converge a shared tally over the event bus (needs Docker):
cd examples/bus-cluster && docker compose up

# Durable queues across a cluster: 2 nodes share one Postgres, cluster-wide concurrency 2 + a
# every-minute cron, with a browser dashboard and the Control Center (needs Docker):
cd examples/queue-cluster && docker compose up --build   # dashboard :8080 · Control Center :8081

# Phones as game controllers: input travels phone → screen over WebRTC, not through the server
# (scan the QR code on the screen, or open the join link in a second window):
pnpm --filter @super-line/example-peer-controller build
pnpm --filter @super-line/example-peer-controller start   # screen at http://localhost:3000

# A server-run game: signed-in players and a ball in one Durable Object per world, with a profiling card
# (open it in two windows):
cd examples/game-arena && pnpm dev   # http://localhost:8787
```

More on each: [examples on the docs site](https://super-line.dogar.biz/examples/).

## Use with your AI agent

super-line ships an **agent guide** — the role + direction model, the interaction flavors, auth, scaling, testing, and common pitfalls — so your AI coding agent writes correct super-line code instead of guessing. It lives in [`skills/super-line`](skills/super-line): Claude Code gets the full skill (`SKILL.md` + `REFERENCE.md` + `RECIPES.md`, progressive disclosure); other agents get a condensed `AGENTS.md`.

```bash
# Claude Code (project-local; or ~/.claude/skills for all projects)
npx degit mertdogar/super-line/skills/super-line .claude/skills/super-line
```

For **Cursor, GitHub Copilot, and other agents** (one condensed file + where to put it), see the guide: **[Use with your AI agent](https://super-line.dogar.biz/how-to/ai-agents)**.

## Comparison & FAQ

| | super-line | Socket.IO | tRPC | raw `ws` |
| --- | :---: | :---: | :---: | :---: |
| Typesafe contract | ✅ | ⚠️ types-only | ✅ | ❌ |
| Runtime validation | ✅ | ❌ | ✅ | ❌ |
| Per-role contracts | ✅ | ❌ | ❌ | ❌ |
| Req/res | ✅ | ack callbacks | ✅ | ❌ |
| Rooms | ✅ | ✅ | ❌ | ❌ |
| Topics (pub/sub) | ✅ | ⚠️ via rooms | subscriptions | ❌ |
| Cluster event bus | ✅ | ✅ | ❌ | ❌ |
| Server→client req/res | ✅ | ⚠️ ack-less | ❌ | ❌ |
| Presence / introspection | ✅ cluster-wide | ⚠️ rooms only | ❌ | ❌ |
| Durable jobs & cron | ✅ | ❌ | ❌ | ❌ |
| Multi-node | ✅ adapter | ✅ adapter | ❌ | ❌ |
| Zero codegen | ✅ | ✅ | ✅ | n/a |

**Why not Socket.IO?** Socket.IO splits its types into `ClientToServerEvents` / `ServerToClientEvents` / `InterServerEvents` interfaces you maintain by hand as **positional generics** (easy to swap), with no runtime validation. super-line keeps the same directional split but in **one shared object** (can't misorder, can't drift), validates inbound automatically, and adds something Socket.IO doesn't have: **per-role contracts**. More in the [comparison & FAQ](https://super-line.dogar.biz/concepts/comparison-faq).

**Do I need Redis?** No — a single node uses the in-memory adapter. Add Redis only when you run more than one process. Background jobs don't need it either: queues live in collections, so memory/SQLite covers one node and a shared Postgres backend makes claims, cancellation and cron cluster-wide.

**Why not BullMQ or pg-boss?** Use one when background work is the whole job. `plugin-queue` is for the app that already has a contract: `input`/`result` are validated schema entries, jobs share the transaction domain and the Control Center with the rest of your state, and there's no second datastore or worker deployment. It ships retries, leases, concurrency, retention and cron — not priorities, rate limiters or flows. More in the [comparison & FAQ](https://super-line.dogar.biz/concepts/comparison-faq).

**Does the client work in the browser?** Yes (and Node 22+). It uses the global `WebSocket`; pass `{ WebSocket }` on older runtimes.

## Development

```bash
pnpm test        # vitest (integration over real loopback; redis test auto-skips without Docker)
pnpm typecheck   # tsc across all packages
pnpm lint        # oxlint
pnpm build       # tsup, dual ESM + CJS + d.ts
pnpm docs:dev    # run the docs site locally (VitePress + TypeDoc)
```

## Packages

| Package | Purpose |
| --- | --- |
| [`@super-line/core`](packages/core) | `defineContract` (roles + direction), validation, wire protocol, the `Serializer` / `Adapter` / transport (`RawConn`·`ServerTransport`·`ClientTransport`·`Handshake`) / collection (`CollectionStore`·`CrdtCollectionStore`) interfaces, `SuperLineError` |
| [`@super-line/server`](packages/server) | `createSuperLineServer` over any transport: role-keyed `implement`, rooms, topics, `forRole`, the cluster event bus (`publish`/`subscribe`), server→client requests (`toConn`/`toUser`), the in-process collection co-writer (`srv.collection(ns).open(id)`), local + cluster introspection, heartbeat, middleware, in-memory adapter |
| [`@super-line/client`](packages/client) | `createSuperLineClient` (role-scoped surface, reconnect, typed calls, `on` / `subscribe`, the collection handles — `collection(n).subscribe(query)` rows, `collection(n).open(id)` CRDT docs) |
| [`@super-line/react`](packages/react) | declare `Register` once → module-level `useRequest` / `useEvent` / `useSubscription` / `useCollection` / `useDoc` / `useSuperLineClient` (factory escape hatch: `createSuperLineHooks<C, Role>`) |
| [`@super-line/control-center`](packages/control-center) | Debugging webapp (`npx`): live topology, contract, roles & per-conn ctx/state, transport/wire, `msg.*` live feed |
| **Transports** — client↔server wire ||
| [`@super-line/transport-websocket`](packages/transport-websocket) | Default WebSocket transport: HTTP upgrade, 4401/401 rejection, inspector subprotocol, backpressure (`webSocketServerTransport`/`webSocketClientTransport`) |
| [`@super-line/transport-http`](packages/transport-http) | HTTP transport — SSE or long-poll downstream + POST upstream (`httpServerTransport`/`httpClientTransport`) |
| [`@super-line/transport-libp2p`](packages/transport-libp2p) | libp2p / WebRTC transport over a libp2p stream, bring-your-own node (`libp2pServerTransport`/`libp2pClientTransport`) |
| [`@super-line/transport-loopback`](packages/transport-loopback) | In-memory transport (no socket) — for tests (`createLoopbackTransport`) |
| [`@super-line/transport-cloudflare`](packages/transport-cloudflare) | The server inside a Cloudflare Durable Object — hibernatable WebSockets that resume on wake (`createDurableNode`/`routeToNode`) |
| **Adapters** — server↔server fan-out ||
| [`@super-line/adapter-redis`](packages/adapter-redis) | Redis Pub/Sub adapter for multi-node fan-out (central broker) |
| [`@super-line/adapter-rabbitmq`](packages/adapter-rabbitmq) | RabbitMQ (AMQP) adapter for multi-node fan-out |
| [`@super-line/adapter-zeromq`](packages/adapter-zeromq) | ZeroMQ adapter for multi-node fan-out — brokerless mesh or a lightweight forwarder, with gossip presence |
| [`@super-line/adapter-libp2p`](packages/adapter-libp2p) | Decentralized, broker-less libp2p (gossipsub) adapter — fan-out + presence, no broker |
| **Collections** — typed persisted state backends ||
| [`@super-line/collections-memory`](packages/collections-memory) | In-memory row-collection backend (`CollectionStore`) — the zero-dependency default |
| [`@super-line/collections-sqlite`](packages/collections-sqlite) | Durable SQLite row-collection backend — rows survive a restart, IR→SQL snapshot pushdown |
| [`@super-line/collections-pglite`](packages/collections-pglite) | Self-clustering row-collection backend — central Postgres + per-node Electric-synced PGlite replica, no adapter |
| [`@super-line/collections-cloudflare`](packages/collections-cloudflare) | Row-collection backend in a Cloudflare Durable Object's SQLite — the same typed tables as SQLite |
| [`@super-line/collections-crdt-memory`](packages/collections-crdt-memory) | In-memory CRDT document-collection backend (Yjs) — plus `crdtCollectionsClient`, the universal client engine |
| [`@super-line/collections-crdt-libsql`](packages/collections-crdt-libsql) | Durable CRDT document-collection backend — snapshot-per-doc to libSQL/Turso |
| [`@super-line/collections-crdt-pglite`](packages/collections-crdt-pglite) | Self-clustering CRDT document-collection backend — Yjs op-log in central Postgres, Electric→PGlite replica, validate-before-commit at ingress |
| [`@super-line/collections-crdt-cloudflare`](packages/collections-crdt-cloudflare) | CRDT document-collection backend in a Cloudflare Durable Object's SQLite — snapshot-per-doc, loaded on first touch |
| [`@super-line/tanstack-db`](packages/tanstack-db) | [TanStack DB](https://tanstack.com/db) adapter — super-line collections as a sync source, with client-side live queries, joins & optimistic mutations |
| **Plugins** — paired contract + runtime bundles ||
| [`@super-line/plugin-inspector`](packages/plugin-inspector) | The Control Center inspector as a plugin — taps + a plugin-owned CC connection |
| [`@super-line/plugin-devtools`](packages/plugin-devtools) | Client-side tap for the Chrome DevTools panel — one tab's frames, routing decisions, pending requests & held state. Needs no server |
| [`@super-line/plugin-auth`](packages/plugin-auth) | First-party authentication — email/password, sessions, API keys, JWT, data-driven roles, all in typed collections |
| [`@super-line/plugin-queue`](packages/plugin-queue) | Durable, at-least-once server jobs and cluster-wide cron schedules — typed inputs/results, declarative concurrency, leases, retries, and server-only collections |
| [`@super-line/plugin-chat`](packages/plugin-chat) | Chat backbone — channels, membership, messages, streamed AI turns & channel-linked CRDT resources (6 collections, 20 server-authoritative requests, hookable server-side); Mastra bridge on `/mastra`. Requires plugin-auth |
| [`@super-line/plugin-peer`](packages/plugin-peer) | Direct client-to-client rooms — members exchange typed messages over WebRTC data channels; the server authorizes and relays signaling, holds no state, and never sees the data |
| [`@super-line/plugin-multiplayer`](packages/plugin-multiplayer) | Server-run game worlds — one JSON state per world on a fixed server tick, seats held by principal, whole-state frames, client prediction and interpolation; one node (or one Durable Object) owns a world |

## Status

Pre-1.0. **Implemented:** role-scoped contracts, req/res, events, rooms, topics, Collections (typed rows with row-level security + CRDT document collections, across in-memory, durable SQLite/libSQL, Durable Object SQLite, and self-clustering Postgres+Electric backends — with the TanStack DB client engine, a server-side co-writer, and cluster-wide deletion fan-out), contract-fragment plugins (inspector · auth · queue · chat · peer), direct client-to-client rooms over WebRTC data channels, durable server-side queues and cluster-wide cron schedules, connection env (server-vended, client-visible per-connection state), the cluster event bus (`server.publish`/`server.subscribe`), pluggable client↔server transports (WebSocket · HTTP/SSE · libp2p · loopback), a node inside a Cloudflare Durable Object with hibernation-transparent connections, auth, reconnect, middleware, heartbeat + WebSocket backpressure policies, in-memory + Redis + RabbitMQ + ZeroMQ + libp2p adapters, React hooks. **Not yet:** fire-and-forget client→server signals (every client→server is req/res today), NATS adapter, wildcard/retained topics, session resume/replay, parameterized-topic type inference (topics are typed by exact contract key for now).

## License

[MIT](LICENSE) © Mert
