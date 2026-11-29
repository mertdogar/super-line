# Start here

**super-line is a realtime backend for TypeScript apps.** You declare live data, auth, background jobs, chat and multiplayer in one typed contract. One server serves it all, and the same code runs on one node or a cluster.

| | |
| --- | --- |
| **[Live data](/collections/row-collections)** | Typed collections that sync to every client as rows change. [Shared documents](/collections/crdt-documents) merge concurrent edits. Row-level security runs on the server. |
| **[Scale out](/how-to/choose-an-adapter)** | Add nodes with one adapter line (Redis, libp2p, RabbitMQ, ZeroMQ), or run a node as a [Cloudflare Durable Object](/how-to/cloudflare-durable-objects). Handlers and clients don't change. |
| **[Auth](/how-to/plugin-auth)** | Email and password sign-up, sessions, data-driven roles, API keys, JWT. |
| **[Queues](/how-to/plugin-queue)** | Durable jobs with retries, concurrency limits and cron, stored in your collections. No Redis needed. |
| **[Chat](/how-to/plugin-chat)** | Channels, members and messages, with streaming AI replies and documents attached to a channel. |
| **[Peer](/how-to/plugin-peer) and [multiplayer](/how-to/plugin-multiplayer)** | Direct WebRTC links between clients, and game worlds the server runs on a fixed tick. |

Each plugin adds its own collections and requests to your contract, so everything it brings is typed end to end, like code you wrote yourself.

## The whole loop in three files

A contract declares a `messages` collection and a `send` request. The server stores each message, and every subscribed client sees it arrive.

::: code-group

```ts [src/contract.ts]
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

```ts [src/server.ts]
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

```ts [src/client.ts]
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

:::

The server validates the input of `send` and every row it writes against the contract's schemas. The client gets `client.send` and the row type of `messages` from the same contract, with no generated code.

## Rename a field and watch it break

Change `text` to `body` in the input of `send`, in `contract.ts` only:

```ts [src/contract.ts]
send: { input: z.object({ text: z.string().min(1) }), output: z.object({ id: z.string() }) }, // [!code --]
send: { input: z.object({ body: z.string().min(1) }), output: z.object({ id: z.string() }) }, // [!code ++]
```

`tsc` now fails on both sides before anything runs:

```
src/client.ts(16,21): error TS2353: Object literal may only specify known properties,
  and 'text' does not exist in type '{ body: string; }'.
src/server.ts(19,20): error TS2339: Property 'text' does not exist on type '{ body: string; }'.
```

The server and client can't drift apart, because both read their types from one contract.

## Run it

Needs Node 22 or newer.

```bash
mkdir my-line && cd my-line && npm init -y && npm pkg set type=module
npm install @super-line/core @super-line/server @super-line/client @super-line/transport-websocket @super-line/collections-memory zod
npm install -D tsx typescript @types/node
```

Put the three files in `src/`, then use three terminals:

```bash
npx tsx src/server.ts     # terminal 1
npx tsx src/client.ts ada # terminal 2
npx tsx src/client.ts bob # terminal 3
```

The terminal running ada prints its own message, then bob's the moment bob sends it:

```
[ 'ada: hi from ada' ]
[ 'ada: hi from ada', 'bob: hi from bob' ]
```

## Swap any part, or write your own

Each layer under the contract is a seam with a published interface. Swapping a transport or an adapter is a one-line change, and your handlers and client code stay the same.

| Part | Ships with | Write your own |
| --- | --- | --- |
| **[Transport](/how-to/choose-a-transport)**, the client ↔ server wire | WebSocket, HTTP (SSE and long-poll), libp2p/WebRTC, Cloudflare Durable Objects, in-memory loopback for tests | Implement [`ServerTransport`](/reference/@super-line/core/interfaces/ServerTransport) and [`ClientTransport`](/reference/@super-line/core/interfaces/ClientTransport) |
| **[Adapter](/how-to/choose-an-adapter)**, the server ↔ server fan-out | Redis, libp2p, RabbitMQ, ZeroMQ | Implement [`Adapter`](/reference/@super-line/core/interfaces/Adapter), four methods. [Tutorial 7](/tutorials/go-multi-node) reads a whole one |
| **[Storage backend](/collections/backends)**, where collections live | Memory, SQLite, PGlite / Postgres, Cloudflare Durable Object SQLite | Implement [`CollectionStore`](/reference/@super-line/core/type-aliases/CollectionStore) |
| **[Plugin](/concepts/plugins)**, a whole feature on the contract | Auth, queues, chat, peer, multiplayer, Control Center inspector | Add your own collections, roles and requests, plus a server half: [Build a plugin](/how-to/building-plugins) |

## Try it live

- **[peer-controller](https://super-line-peer-controller.dogar.workers.dev/)**: open it on a computer and scan the QR code with a phone. The phone becomes a controller for a dot on the screen, over a direct WebRTC link.
- **[Tutorial 1](/tutorials/run-a-server)** boots a real super-line server inside the page and streams its logs while you read.

## Pick your path

| You want to | Go to |
| --- | --- |
| Learn it properly, step by step | [The learning path](/tutorials/): seven tutorials, about 50 minutes |
| Get a specific task done | [How-to guides](/how-to/) |
| Understand the model and its trade-offs | [Concepts](/concepts/), starting with [the contract](/concepts/the-contract) |
| Look up an option or a type | [API reference](/reference/) |
| Read whole apps | [Examples](/examples/) |
