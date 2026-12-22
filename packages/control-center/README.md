# @super-line/control-center

A zero-install debugging webapp for inspecting a running [super-line](https://github.com/mertdogar/super-line) platform — live topology and traffic, the contract, connections, collections, and queues.

## Use

**1. Mount the inspector plugin** on each server node you want to reach (off by default):

```ts
import { webSocketServerTransport } from '@super-line/transport-websocket'
import { inspector } from '@super-line/plugin-inspector'

const srv = createSuperLineServer(contract, {
  transports: [webSocketServerTransport({ server })],
  authenticate,
  plugins: [inspector()], // taps telemetry + gates the reserved `superline.inspector.v1` channel
})
```

The inspector ships as [`@super-line/plugin-inspector`](https://www.npmjs.com/package/@super-line/plugin-inspector): mounting the plugin both taps every event and declares the reserved connection class the Control Center attaches to. (Earlier versions used an `inspector: true` server/transport option — that's gone; `inspector.redact` is now `inspector({ redact: ['token'] })`.)

**2. Run the Control Center** and point it at any node:

```sh
npx @super-line/control-center --url ws://localhost:3000
```

It serves the app locally and opens your browser. Change the endpoint under **Settings**, or pass `--port` to change the local port. To host it yourself, serve the package's `dist/` under any path (its asset URLs are relative) and open `<path>/?url=wss://…`, keeping the trailing slash.

## What you get

- **Topology**: the nodes of the cluster with their connections, events per second and recent errors. A bright line just carried an event. Pick a role, transport, user or room to highlight its connections on every node.
- **Contract**: every request, event and topic by role and direction, with its types as TypeScript or JSON Schema.
- **Collections**: the rows and CRDT documents the server stores. Filter and sort the whole collection on the server, and follow references from row to row.
- **Queues**: the jobs, schedules and slots of `@super-line/plugin-queue`. Hidden when the server does not run it.
- **Connections**: every connection with its user, role, node, transport and rooms. Open one for its descriptor, and for its `ctx`, `conn.data` and `conn.env` when it is on the node you inspect.
- **Live feed**: requests, events, connections and collection changes from every node, as they happen. It keeps the newest 5,000 events and holds on to older errors. Filter, pause, sort and export it.
- **Plugins**: what each plugin adds to the contract, and any plugin whose server half is missing.
- **Settings**: the endpoint, its credentials, recent endpoints, and a dark or light theme.

Views, selections and filters are in the address bar, so you can link to them. Press `?` for the keyboard shortcuts.

## Security

The inspector channel is **read-only**, but it bypasses row policies, and while a Control Center is connected every node publishes each message payload to it over the bus (an extra publish per message). Keep it to **local development or a trusted network** — never mount it on an internet-facing production node. Mounted bare it admits anyone who can reach the port; lock it with `SUPER_LINE_INSPECTOR_PASSWORD` on the server (username defaults to `admin`) and enter the pair under **Settings** here. Mask sensitive fields with `inspector({ redact: [...] })` (applies to `ctx`, `conn.data`, collection rows, and message payloads). The Control Center also masks fields whose name looks like a secret, and super-line API keys and JWTs under any name, in collection rows, the Live feed, jobs and connection details, but only in the browser, after the value has left the server.

See the [Control Center guide](https://super-line.dogar.biz/how-to/control-center) for details.

---

- 📦 npm: [`@super-line/control-center`](https://www.npmjs.com/package/@super-line/control-center)
- 📖 Docs: <https://super-line.dogar.biz/>
- 🧩 Source: <https://github.com/mertdogar/super-line>

MIT © Mert
