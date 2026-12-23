# Reconnection & delivery

The client is resilient by default — it reconnects, re-subscribes, and queues calls across a drop without your help. But underneath that resilience the delivery model is deliberately **at-most-once**: a message sent while a client is offline is gone, not replayed. Understanding what survives a drop — and what doesn't — is the difference between a realtime app that self-heals and one that quietly loses state.

## What survives a drop

When the socket falls over, the client restores itself along a few axes automatically:

- **Auto-reconnect** with exponential backoff + full jitter. The schedule is governed by `reconnectBaseMs` (500), `reconnectMaxMs` (30000), and `reconnectFactor` (2); set `reconnect: false` to opt out entirely. The delay starts over once the server sends anything on the new connection, so a server that accepts a socket and closes it at once is retried less and less often.
- **Topics re-subscribe on their own.** A topic subscription is *client-controlled* state, so the client replays it after every reconnect — you never re-call `subscribe`.
- **Collection subscriptions and open documents re-subscribe too**, on the same principle. The re-subscribe is answered with a **full snapshot** from the durable store, which the client diffs against the rows it already held and emits as ordinary insert/update/delete events. So rows written *while you were offline* do arrive after reconnect — a collection is durable state, not a live feed you can miss. This is the one place the at-most-once rule below doesn't bite.
- **In-flight requests reject** with `DISCONNECTED` the moment the socket drops. They are not retried for you.
- **Calls made *while* reconnecting are queued** and flushed once the link is back, so application code doesn't have to gate every call on connection state.

```ts
import { webSocketClientTransport } from '@super-line/transport-websocket'

const client = createSuperLineClient(api, {
  transport: webSocketClientTransport({ url }), role: 'user',
  reconnect: true, reconnectBaseMs: 500, reconnectMaxMs: 30_000, reconnectFactor: 2,
})
```

The backoff math is exported as a pure function, `backoffDelay(attempt, opts)`, if you want to reuse or test the same schedule elsewhere.

### Detect a dead socket from the client

Reconnecting starts only once the client knows the socket is gone. Normally the server finds dead connections with its heartbeat; the client has no liveness check of its own. Set `keepalive` (milliseconds, off by default) to add one: the client pings every N ms, and when nothing has come back by the next ping it drops the socket and reconnects.

```ts
const client = createSuperLineClient(api, {
  transport: webSocketClientTransport({ url }), role: 'user',
  keepalive: 30_000,
})
```

Turn it on against a server that runs no heartbeat — a [node on Cloudflare Durable Objects](/how-to/cloudflare-durable-objects), where a heartbeat timer would stop the node from ever hibernating. Cloudflare answers these pings without waking the node.

## When a re-subscribe fails

A replayed subscription can be *rejected*, and this is the one reconnect failure you have to handle yourself. The read policy is re-evaluated on **every** (re)subscribe, so a principal who lost authorization during the outage gets `FORBIDDEN` on the way back; a slow server can produce `TIMEOUT`. Either way `ready` resolved long ago, on the first subscribe — it cannot reject twice — so the failure surfaces on the client's `onError` sink instead:

```ts
const client = createSuperLineClient(api, {
  transport: webSocketClientTransport({ url }), role: 'user',
  onError: (error, info) => {
    if (info.kind === 'resubscribe') {
      // info.collection (+ info.id for a CRDT doc) identifies what went dead.
      console.error(`lost ${info.collection}`, error)
    }
  },
})
```

Treat a `resubscribe` error as **that subscription being dead**: the failure itself triggers no retry, and nothing re-attempts it until the next transport reopen. The subscription stays registered, so a *later* drop-and-reconnect would replay it — but nothing forces one, and until then the handle looks healthy while receiving nothing. For a long-lived process this is the failure worth being loud about: `client.connected` is still `true` and the rows simply stop. Resubscribe explicitly, or fail the process and let it restart. (With no `onError` sink the client logs the failure rather than swallowing it.)

The same sink reports a subscription that ends **without** any drop. A server hosted on a [Durable Object](/how-to/cloudflare-durable-objects) rebuilds every connection when it wakes from hibernation and runs each subscription's policy again; one it now refuses ends while the socket stays open. `info` names the topic (`info.topic`), the collection (`info.collection`), or the document (`info.collection` + `info.id`). Handle it the same way.

## Client-controlled vs server-controlled state

The asymmetry above — topics restore, rooms don't — isn't an accident, it's the model. super-line is [server-authoritative](/concepts/server-authoritative), and live state falls into two camps:

- **Client-controlled** state (topic subscriptions) is something the client declared and can re-declare. The client remembers it and replays it on reconnect.
- **Server-controlled** state (room membership, presence, any join flow a handler ran) lives on the server and was decided by *server* logic — an authorization check, a side effect, a write. The client can't safely reconstruct it, so it doesn't try. After a reconnect you re-run the request that established it.

The rule of thumb: if *you* subscribed to it, it comes back for free; if a *handler* put you somewhere, you re-ask.

## At-most-once, and what it asks of you

Messages sent while a client is offline are **not replayed**. That is the right default for the traffic realtime systems actually carry — cursors, presence, live prices — where stale state is worse than missed state: replaying a minute of old cursor positions is noise, not recovery. The consequence is a small set of design obligations:

- **Make handlers idempotent.** A client may re-issue a request after reconnecting; the same request arriving twice must not double-charge, double-post, or double-increment.
- **Re-run join flows after reconnect.** Rooms and any server-side setup are not auto-restored — re-call the `join` request ([Events & rooms](/how-to/events-rooms)) when the connection returns. Topics, being client-controlled, come back on their own ([Topics](/how-to/topics)).
- **Decide retry per call.** In-flight requests reject `DISCONNECTED` rather than silently surviving the gap; whether to retry is a per-call judgement, not a global one.

## Ordering and the reconnect boundary

Over a single live connection, delivery is **ordered and reliable** — the underlying transport (a WebSocket over TCP by default) does not reorder or drop frames mid-stream. The only place the guarantee weakens is the reconnect boundary: a drop is a **gap** (messages published while you were away are missing), never a reorder and never a wire-level duplicate. Any duplicate you observe is an *application-level* retry — which is exactly why idempotency, not de-duplication, is the tool that makes this safe.

Session resume and server-push replay are **not built** — there is no log the client rejoins to fill the gap. See the project status in the README.

## A refused credential closes 4401

A browser `WebSocket` can't read the status of a refused upgrade: a `401` reaches it as a bare 1006, the same as a dead host. So when `authenticate` throws `new SuperLineError('UNAUTHORIZED', reason)`, the WebSocket and Cloudflare transports complete the upgrade and close it at once with **4401**, the reason riding the close. A client's credential is fixed when it's built, so a retry would be refused too: the client **stops reconnecting**, `onDisconnect` fires with `4401` and your `reason`, and every request, pending or made later, rejects with the error you threw: `UNAUTHORIZED` and the same message. So does every `ready` still waiting: topics, collections, documents and `env`. Build a new client with a fresh credential (plugin-auth's `reauthenticate()` does this):

```ts
const client = createSuperLineClient(api, {
  transport: webSocketClientTransport({ url }), role: 'user', params: { token },
  onDisconnect: (code, reason) => { if (code === 4401) signInAgain(reason) }, // e.g. 'token revoked'
})
```

Because the upgrade completes, `onConnect` (or `onReconnect`) fires just before the 4401 close.

The HTTP transport reports the same `4401` and reason in its own way: a long-poll handshake answers `401` with them in the body, and an SSE request answers `200` and sends them as the stream's only event, because an `EventSource` can't read an error response. No connection opens, so `onConnect` doesn't fire.

Any other close reports its reason the same way, so `conn.raw.close(4409, 'moved')` on the server, or a proxy that closes the socket itself, reaches `onDisconnect` as `(4409, 'moved')`. The reason is `''` when none was given. A WebSocket carries at most 123 bytes of it; the transports cut a longer refusal message to fit. The HTTP transport has no such limit. The libp2p transport carries no reason yet.

The same holds for a client that ends any other way. After `client.close()`, or a drop with `reconnect: false`, whatever is still waiting and whatever you open later rejects `DISCONNECTED`. While a client is still reconnecting, a `ready` just waits for the next connection.

Any other throw from `authenticate` may be transient — an auth store that is down — so it stays a `401`, which the client can't tell from a drop: it **keeps retrying** with backoff. To surface that at once (tests, a login screen), turn reconnect off and the first request rejects `DISCONNECTED`:

```ts
const client = createSuperLineClient(api, {
  transport: webSocketClientTransport({ url }), role: 'user', params: { token: 'bad' }, reconnect: false,
})
await client.whoami({}) // rejects DISCONNECTED right away instead of retrying
```

---

For catching and handling the `DISCONNECTED` rejection itself, see [Errors](/how-to/errors); for what actually crosses the wire, [Serialization](/how-to/serialization).
