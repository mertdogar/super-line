# Throw and handle errors

super-line carries errors end-to-end as a typed `SuperLineError`. Throw one from a handler and the client's promise rejects with the **same code** — no result-checking, no leaked internals.

```ts
import { SuperLineError } from '@super-line/core'

// server
send: async ({ room }, ctx) => {
  if (!ctx.canPost(room)) throw new SuperLineError('FORBIDDEN', 'not a member', { room })
  // ...
}

// client
try {
  await client.send({ room, text })
} catch (e) {
  if (e instanceof SuperLineError && e.code === 'UNAUTHORIZED') relogin()
}
```

A `SuperLineError` has a `code`, an optional human-readable `message`, and optional structured `data` (delivered to the client).

## Codes

| Code | Meaning |
| --- | --- |
| `BAD_REQUEST` | Malformed request; also used for an aborted call. |
| `UNAUTHORIZED` | Not authenticated. Thrown from `authenticate`, it refuses the credential for good: the connection closes `4401`, the client stops reconnecting and its calls and subscriptions, pending and later, reject `UNAUTHORIZED` with the message you threw — see [Refuse a credential for good](/how-to/roles-auth#refuse-a-credential-for-good). |
| `FORBIDDEN` | Authenticated but not allowed (e.g. a denied subscribe). |
| `NOT_FOUND` | Unknown method/topic, or one outside the connection's role surface. |
| `TIMEOUT` | The request exceeded its timeout. |
| `VALIDATION` | Inbound payload failed schema validation. |
| `DISCONNECTED` | The socket dropped (in-flight requests reject with this, except after a `4401` refusal). The message is the server's close reason when it gave one. |
| `INTERNAL` | An unexpected/unknown server error. |

You can also throw **custom string codes** — autocomplete keeps the built-in set while allowing your own:

```ts
throw new SuperLineError('RATE_LIMITED', 'slow down', { retryAfter: 5 })
```

## What the client sees

- **Expected failures** — `throw new SuperLineError(code, ...)` from a handler; the client gets that exact `code` (and `data`).
- **Unexpected throws** — any non-`SuperLineError` thrown becomes `INTERNAL`, so server internals (stack traces, messages) are never leaked. Use [`onError`](/how-to/middleware-lifecycle#hook-the-connection-lifecycle) to log the real error server-side.
- **Validation** — bad inbound input rejects with `VALIDATION` before your handler runs.

## Don't return error sentinels

Return values are for success; failures are thrown. This keeps the client's `await` ergonomic (`try/catch`, not result-checking) and the types clean.

```ts
// ❌ return { error: 'nope' }
// ✅ throw new SuperLineError('FORBIDDEN', 'nope')
```

## Next

- [Middleware & lifecycle](/how-to/middleware-lifecycle) — where to log the real error behind an `INTERNAL`.
- [Reconnection & delivery](/concepts/reconnection-delivery) — why in-flight requests reject with `DISCONNECTED`, and what survives a drop.
- [API reference](/reference/) — the `SuperLineError` signature and `ErrorCode` union.
