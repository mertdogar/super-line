# Inspect a cluster with Control Center

One screen for your entire cluster: which node owns which socket, who's in which room, the live contract, and every message crossing the bus in real time. No `console.log`s, no extra instrumentation — mount one plugin and point the **Control Center** at any node.

It ships as `@super-line/control-center` and runs with `npx` — no install.

<img src="/control-center/topology.png" alt="Control Center topology view: two nodes joined by a Bus, each with its connections labeled by user and transport, and a lens on the right listing roles, transports, users and rooms" class="sl-shot" />

## Enable the inspector

The inspector ships as the [plugin](/concepts/plugins) `@super-line/plugin-inspector`. Mount it with `plugins: [inspector()]` on any node — it contributes a node-local tap (the `msg.*` telemetry) and a plugin-owned connection class the Control Center attaches to over the reserved `superline.inspector.v1` subprotocol. The server is the single authority: the WS transport advertises that subprotocol **only** because the plugin declared it. It is **off by default**:

```ts
import { createSuperLineServer } from '@super-line/server'
import { webSocketServerTransport } from '@super-line/transport-websocket'
import { inspector } from '@super-line/plugin-inspector'

const srv = createSuperLineServer(contract, {
  transports: [webSocketServerTransport({ server })],
  authenticate,
  plugins: [inspector()],
})
```

Inspector connections **bypass `authenticate`**, are **read-only**, and are kept out of presence, the heartbeat, and `local`/`cluster` results — so the observer never shows up in what it observes.

::: details Migrating from `inspector: true`
Earlier versions enabled the inspector with an `inspector: true` server option (and a matching transport option). Both are gone — the inspector is now a [plugin](/concepts/plugins). Add the dependency and mount it:

```ts
// before
const srv = createSuperLineServer(contract, { transports, authenticate, inspector: true })

// after — pnpm add @super-line/plugin-inspector
import { inspector } from '@super-line/plugin-inspector'
const srv = createSuperLineServer(contract, { transports, authenticate, plugins: [inspector()] })
```

The old `inspector.redact` option becomes `inspector({ redact: ['token'] })`. The wire, the `superline.inspector.v1` subprotocol, and the Control Center are unchanged — only the mount point moved.
:::

::: warning Unlocked by default
Mounted bare, `inspector()` serves **anyone who can reach the port** — the whole contract, cluster topology, every connection's `ctx`, the live message feed, and every collection's rows with row policies deliberately bypassed. The plugin warns about this at boot on the `['super-line','plugin-inspector','auth']` log category. [Lock it](#locking-the-inspector) before the port is reachable by anything you don't trust, and never mount it on an internet-facing production node. (`inspector({ redact: ['token'] })` masks the fields you name; see [Masked secrets](#masked-secrets).)
:::

## Run it

```sh
npx @super-line/control-center --url ws://localhost:3000
```

This serves the app on a local port and opens your browser. Change the endpoint from the Settings page at any time, or pass `--port` to pick the local port.

To host it yourself instead, serve the package's `dist/` as static files under any path, such as `/control-center/` (its asset URLs are relative), and open it with `?url=` naming the node: `/control-center/?url=wss://example.com/ws`. Keep the trailing slash, or the relative asset URLs resolve against the parent path.

## Locking the inspector

Set a password and the Control Center must present it to connect:

```sh
SUPER_LINE_INSPECTOR_PASSWORD=s3cret node server.js
```

The username defaults to `admin`; override it with `SUPER_LINE_INSPECTOR_USER`. Or configure it in code, which takes precedence over the environment:

```ts
plugins: [inspector({ auth: { username: 'admin', password: process.env.CC_PASSWORD! } })]
```

Enter the two values under **Settings** in the Control Center. They're kept separate from the URL — so the URL stays safe to display, copy, and share as a `?url=` link — and travel as handshake parameters on each dial. By default they're forgotten when you reload the page or change the endpoint. **Remember password** saves them in your browser, unencrypted, for one endpoint at a time, and only that endpoint ever receives them. Rejected credentials show as a distinct **unauthorized** state rather than a generic disconnect, and auto-retry stops (replaying a wrong password only earns another refusal).

Every node needs the credential configured, since the Control Center attaches to one node at a time.

For a host that already runs [`plugin-auth`](/how-to/plugin-auth), `auth` also takes a predicate over the raw handshake — reject by throwing, and the message reaches the browser as the reason:

```ts
plugins: [
  inspector({
    auth: async (handshake) => {
      const verified = await authKit.tokens.verify(handshake.query.jwt ?? '')
      if (!verified?.roles.includes('admin')) throw new Error('admin role required')
      return { userId: verified.userId }
    },
  }),
]
```

Whatever the check returns becomes the connection's `ctx`.

::: warning The password rides the query string
Credentials travel as handshake parameters, so a reverse proxy in front of your node will log them, and the Control Center re-dials every second while disconnected. Use `wss://` and treat this as a lock on a dev tool, not an admin console.
:::

## Find your way around

The sidebar lists the views. **Queues** appears only when the server runs [`plugin-queue`](/how-to/plugin-queue). The header names the endpoint, its connection state, and how many nodes and connections the cluster has. If the connection drops, a banner says so, the views keep the data they had, and the Control Center retries every second.

### Links

The address bar holds the view, what is selected in it, and its filters, so a reload or the Back button returns you to the same place. Copy the address to point a teammate at one connection, row, job or contract entry.

A link does not name the server: it opens against the endpoint of whoever follows it. To include the endpoint, put `?url=` in front of the `#`:

```
http://localhost:7777/?url=ws://localhost:3000#/queues?states=failed
```

A link never holds the inspector password. It does hold the text you typed into a filter.

### Keyboard

| Key | What it does |
| --- | --- |
| `1` to `9` | Switch view, in sidebar order |
| `/` | Focus the filter |
| `Esc` | Close a menu or a panel, or clear a highlight |
| `?` | Show the shortcuts |
| `p` | Live feed: pause or resume |
| `e` | Live feed: show only errors, or all |
| `j` / `k` | Live feed: next or previous event |
| `Space` | Live feed: unfold or fold the focused event |

### Panel width

Drag the left edge of a details panel to make it wider or narrower. Double-click the edge to reset it. From the keyboard, focus the edge and press the left and right arrow keys, or `Home` and `End` for the narrowest and widest. This browser remembers the width for every page. In Contract, the panel already fills the space beside the list.

### Masked secrets

The Control Center masks a value when its field name looks like a secret, such as `password`, `apiKey` or `accessToken`. It also masks super-line API keys (`slp_…`) and JWTs under any name, and inside longer text. This applies in Collections, in Live feed, in the input and result of a job, and in a connection's details. Open the row, event, job or connection and press **Reveal** to see it. **Reveal** applies only to the one you opened. This protects you when you share your screen, and has three limits:

- **Any other secret goes by name.** An opaque token in a field called `value` or `note` is shown.
- **It happens in the browser.** The value has already left the server. To keep it there, name the field in `inspector({ redact: ['token'] })`: the server then sends `[Redacted]` in payloads, rows, `ctx` and `conn.data`.
- **Free text is masked only in part.** If an error message or a cancel reason repeats a value that is masked beside it, that value is masked there too, unless it is very short or a common word. Any other secret in the text is shown, except an API key or a JWT, and `redact` does not change such text.

`conn.env` works the other way round: the server masks every value unless you list its key in `revealEnvKeys`.

## The views

### Topology

The nodes of the cluster, each with the connections it holds. With two or more nodes, a **Bus** sits between them: it is the Adapter that carries messages from one node to another. A single node has no bus.

- **A node** shows its connections, its events per second over the last 10 seconds, and its errors in the last 60. *Inspected* marks the node you are connected to; it is always listed, while another node appears only when it holds a connection.
- **A connection** shows its role and id. With [`plugin-auth`](/how-to/plugin-auth) on the server it leads with the user's display name, so one person with six connections reads as one person six times. The dot is its transport.
- **A bright line** carried an event in the last 3 seconds. A topic publish names no subscriber and a row change names no receiver, so neither lights up a connection.

The **lens** on the right lists the roles, transports, users and rooms in use. Pick one to highlight its connections on every node; `Esc` or **Clear highlight** ends it. The topics in the lens are those of the inspected node only. In a narrower window the lens folds behind a **Lens** button.

Click a node for its details, or a connection for the same panel the Connections view opens. The graph draws the first 500 connections; the Connections view lists them all.

### Contract

Every request, event and topic, grouped by role and direction. Entries under `shared` belong to every role. Filter by name, kind, role, or the [plugin](/concepts/plugins) that added the entry.

Select an entry to read its types as **TypeScript** or as **JSON Schema**, and follow **Show in Live feed** to see its traffic. The types are read from JSON Schema, so custom checks such as refinements are left out, and a part JSON Schema cannot describe, such as a `Date`, shows as `unknown`.

<img src="/control-center/contract.png" alt="Control Center contract view: the list of shared requests on the left, and the sendMessage request open on the right with its input and output as TypeScript types" class="sl-shot" />

### Collections

The rows and documents the server stores, read straight from the backend. [Row policies](/collections/policies) do not apply here, so you see rows that a client cannot. Your own collections come first, then each plugin's.

The table has one column per field; **Columns** picks which ones, remembered per collection. The line above it holds the schema, the primary key, and links to the collections it references. Click a row to read all of it. CRDT documents show up as `{ id, ...snapshot }` rows.

- **The table is a snapshot.** It says when it was read and how many rows changed since; **Reload** reads it again. An open row stays current on its own.
- **Filters run on the server**, over the whole collection. The operators depend on the field's type, and all conditions must match. CRDT documents can only be filtered by a part of their id.
- **Find in loaded rows** searches only the rows already loaded.
- **Sorting runs on the server** too. Click the header of a text, number or time column; CRDT documents sort by id, created and updated.
- **Row created** and **row updated** are times the backend keeps. They are not fields of your row. Sorting or filtering by them makes the node read every matching row, so expect it to be slow on a large collection.

A field whose name looks like a secret is masked, and you cannot filter or sort by it. See [Masked secrets](#masked-secrets).

### Queues

The jobs and schedules of [`plugin-queue`](/how-to/plugin-queue), kept current as they change. The view holds the newest 500 jobs. Filter them by text, queue, status, or how recently they were created. The line above the table counts the running jobs and the share that failed, and shows how many of each queue's slots are in use.

- **Attempts** reads as the attempt the job is on, of the most it may take. A queued job that already failed once shows as *Retrying*.
- **Duration** runs from the first start to the finish, so it includes the waits between attempts.
- Finished jobs are deleted after the time in the queue's `retention` setting, so an old job can be missing.

Click a job for its input, result and last error. The list of **schedules** below shows each cron expression with its next and last run. The view is read-only: to cancel or retry a job, call the queue kit from your server.

### Connections

Every client connection in the cluster, with its user, role, node, wire (the transport it came in over), rooms and age. Filter by text, role, node or wire, and click a header to sort.

<img src="/control-center/connections.png" alt="Control Center connections view: a table of seven connections with their user, role, node, wire, rooms, connected time and id, below filters for role, node and wire" class="sl-shot" />

Click a row for its details. When the connection is on the inspected node, that includes its `ctx`, `conn.data` and [`conn.env`](/how-to/connection-env), as they were when the panel read them; **Read again** refreshes them. For a connection on another node, enter that node's address in Settings to read them.

With [`plugin-auth`](/how-to/plugin-auth), the panel starts with the user from the auth directory: display name, roles, when the account was created, and its `metadata`. That part is there for connections on any node.

If the connection drops while the panel is open, the panel stays, says when it disconnected, and keeps what was last known.

### Live feed

Everything the cluster does, as it happens: an inspector on one node sees the events of every node.

<img src="/control-center/live-feed.png" alt="Control Center live feed, paused: requests, responses, events and collection changes from both nodes, with who sent each one, its size, latency and wire" class="sl-shot" />

| Group | Events |
| --- | --- |
| **Lifecycle** | `connect`, `disconnect`, `room.add`, `room.remove`, `topic.sub`, `topic.unsub` |
| **Requests** | `msg.request`, `msg.response`, and `msg.serverRequest`, `msg.serverReply` for requests the server sends |
| **Events** | `msg.event`, `msg.broadcast`, `msg.publish` |
| **Collections** | `collection.sub`, `collection.unsub`, `collection.write`, `collection.change`, `crdt.open`, `crdt.write`, `crdt.close`, `crdt.change`, `crdt.delete` |
| **Env** | `env.set`, when a connection's [`env`](/how-to/connection-env) is set |

**What it keeps.** The feed starts when the page connects; nothing from before is there. It holds the newest 5,000 events, and up to 1,000 older errors together with their requests. The line above the table says from when on it is complete. That line and the time window go by when this page received an event, because the clocks of your nodes can differ; the time column shows the clock of the node. It goes on collecting while you are in another view.

**Finding an event.** Filter by text, type, node, wire, time window, latency or size, or press **Errors** to see only failures. From a connection's details, **Show in feed** limits the feed to that connection. **Pause** holds the rows still while new events are counted. Sorting by time, size or latency pauses too. **Export** saves the listed events as JSON, JSONL or CSV, with likely secrets masked.

**Reading a row.** Click it for the payload, with links to the connection, the contract entry or the row it is about.

- A request and its response are two rows. A failed response shows its [error code](/how-to/errors#codes) in red.
- Requests that never reach a handler are here too. A validation error, a middleware rejection and an unknown method each show a `msg.request` with the input the client sent, then a `msg.response` with the error. That input is raw: a password sent under a misspelled field name gets past both `redact` and the masking.
- A row change appears once, from the node that wrote it. With a backend where every node follows a shared database, such as [PGlite](/collections/backends), it appears once per node.
- A `crdt.write` or `crdt.open` row shows the document as it was after the edit, because the delta itself is binary. A `crdt.change` row shows only who made the change (`origin`) and its size.

<img src="/control-center/live-feed-payload.png" alt="Control Center live feed filtered to sendMessage, with one request expanded to show links to its connection, contract entry and node, and its input as JSON" class="sl-shot" />

### Plugins

The plugins the server runs, and the collections and contract entries each one adds, as links.

- **Runtime only** is normal: the plugin adds behavior and nothing to the contract. The inspector itself is one.
- **Contract only** is a mistake: the contract includes the plugin, so its calls type-check, but its server half is not registered. Its requests fail with `NOT_FOUND`.

### Settings

**Inspector connection** sets which node you inspect, and the [credentials](#locking-the-inspector) for it. The URL is saved to your browser and reused next time. **Recent endpoints** lists the last five that answered, so you can switch between nodes in one click. A URL with a query string is left out of that list, because it can carry a token.

**Appearance** sets the theme: Dark (the default), Light, or System, which follows your operating system. The choice is saved to your browser.

<img src="/control-center/settings.png" alt="Control Center settings: the inspector connection with its URL, optional username and password, a Reconnect button and the status, and below it the Dark, Light and System themes" class="sl-shot" />

### Resources

How to read each view, starting with the one you came from, with links to the matching docs, the source and the packages on npm.

## How it works

The Control Center is itself a client: it connects over the WebSocket transport to a reserved connection class that the inspector plugin adds. Contract structure comes from the contract object in the server process. Schemas are described as JSON Schema by the optional [`@standard-community/standard-json`](https://github.com/standard-community/standard-json) converter, or else by the JSON Schema support of your validation library; when neither can, the entry shows without types. The list of nodes and connections comes from the [presence registry](/how-to/introspection-and-presence). Live events use the same Adapter as rooms and topics, and nodes publish them only while a Control Center is connected somewhere in the cluster.
