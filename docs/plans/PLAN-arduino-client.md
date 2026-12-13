# PLAN: `SuperLine` — a super-line client library for Arduino boards

Status: built 2026-12-13; see [As built](#as-built). Map: `.scratch/arduino-client/MAP.md` (local, untracked).

## Goal

A sketch on an Arduino board is a super-line client: it connects to a super-line server over
WebSocket, makes requests, receives events and topic deliveries, reconnects by itself, and connects as
a plugin-auth identity with an API key or token.

First board: ESP32 on the arduino-esp32 core 4.0.0, over `ws://` and `wss://`. ESP8266 must compile.
Any other board is reached later through one seam: the library talks to the network only through
Arduino's `Client` interface.

Test board: Waveshare Universal e-Paper Driver Board (ESP32-WROOM-32, 4 MB flash, no PSRAM, CH343 USB
bridge), built as `esp32dev`.

## Constraints

- The library's only dependency is **ArduinoJson `^7.4.3`**. No WebSocket library, no TLS code.
- **No FreeRTOS, no threads, no timers.** Everything runs inside `line.loop()`, called from the
  sketch's `loop()`. The one blocking call is the `Client`'s own `connect(host, port)`.
- **No `std::function`.** Callbacks are plain function pointers, so the library compiles on boards
  without `<functional>`.
- The library folder holds no symlinks and no build output, so it can later be split into its own
  repository (the Arduino Library Manager cannot list a library in a subdirectory).
- No change to any `@super-line/*` package.
- Nothing is published by this plan.

## Layout

```
arduino/
  platformio.ini            the development project (esp32, esp8266, native)
  .gitignore                .pio/, .env
  .env                      WIFI_SSID, WIFI_PASS (git-ignored, written by the developer)
  SuperLine/                the library
    library.properties      Arduino manifest
    library.json            PlatformIO manifest
    README.md
    src/SuperLine.h         the public header
    src/...                 implementation
    examples/Basic/         serial output; must pass the device check
    examples/ApiKey/        wss:// with an API key
    examples/EPaper/        draws a topic's text on the 7.5" panel
  test/                     host tests: Arduino shim, socket-backed Client, test cases
  test-server/              the super-line server the tests and the device check run against
  scripts/serial_read.py    reset the board and print its serial output
  scripts/device_check.py   flash Basic, read serial, assert
```

Host tests live beside the library, not inside it, so the published package carries none of them.

## Public surface

The accepted shape is `.scratch/arduino-client/assets/prototype-api/SuperLine.h`. In brief:

```cpp
SuperLine line(client);                 // any Client; WiFiClient for ws://, NetworkClientSecure for wss://

line.role("device");                    // before begin(); strings are kept by pointer
line.apiKey("slp_...");                 // or line.token("...")
line.begin(host, port, path);
line.loop();                            // every pass of loop()
line.end();

line.state();                           // Idle | Connecting | Open | Refused
line.connected();
line.onState(fn);

line.request(method, fn, timeoutMs);            // no input: sends no "d"
line.request(method, input, fn, timeoutMs);     // input is an ArduinoJson value
line.subscribe(topic, fn, onRefused);
line.unsubscribe(topic);
line.on(event, fn);
line.off(event);
```

- A request callback receives `SuperLineResult { ok, data, error }`; `error` is `{ code, message, data }`.
- A payload handed to a callback is a view into a document the library owns. It is valid until the
  callback returns; a sketch that keeps it makes a deep copy.
- Names, role and credentials are kept by pointer and must outlive the `SuperLine` object.
- One handler per topic and one per event name.
- `request`, `subscribe` and `on` return `false` when their table is full.
- There is no URL form. TLS is decided by the `Client` the sketch constructs, so the library accepts
  no scheme it could not check.

## Wire behaviour

Source for every rule: `.scratch/arduino-client/assets/research-wire-for-a-port.md`.

- **Dial**: `GET <path>?role=…&apiKey=…|token=…` with the WebSocket upgrade headers, no subprotocol.
  Query values are URL-encoded. A status other than 101 is a failed dial.
- **Frames**: JSON text. An unknown `t` and an undecodable frame are ignored. The first server frame,
  `env`, is ignored.
- **Requests**: `{"t":"req","i":N,"m":…,"d":…}`; `d` is omitted when there is no input. Ids count up and
  wrap below 2^30. `res` and `err` are matched by `i`, in any order. A request made while not `Open`
  waits and is sent on the next open. A request in flight when the connection drops fails with
  `DISCONNECTED` and is never re-sent. A request that outlives its timeout fails with `TIMEOUT`.
- **Events**: `evt` is dispatched by `e`; an event with no handler is dropped.
- **Topics**: `sub` on subscribe and again after every open; `pub` is dispatched by `c`; `unsub` on
  unsubscribe. An `err` answer to a `sub` calls `onRefused` and frees the slot. Nothing is replayed
  after a reconnect.
- **Server requests** (`sreq`): always answered with `serr NOT_FOUND`.
- **Keepalive**: a server `{"t":"ping"}` is answered with `{"t":"pong"}`. The library sends the literal
  string `{"t":"ping"}` every 25 s and drops the connection when no frame at all arrived since the
  previous ping. WebSocket-level ping frames are answered with pong frames.
- **Close**: code 4401 moves to `Refused` and stops retrying until `begin()` is called again. Every
  other close, and every failed dial, reconnects.
- **Reconnect**: delay is `raw/2 + random·raw/2` with `raw = min(30000, 500·2^attempt)` ms; `attempt`
  resets on a successful open.

### A refused credential

By default plugin-auth turns a bad API key or token into a working guest connection, and a role
mismatch into an HTTP 401 at the upgrade. The library does not call `whoami`, which would tie it to
plugin-auth. It relies on close code 4401, which the server sends only with
`rejectUnauthenticated: true`. The README says a server that takes devices sets that option. An HTTP
401 is an ordinary failed dial and is retried.

## WebSocket layer

Written in the library, over `Client&` (RFC 6455, client side only):

- Upgrade request with a random `Sec-WebSocket-Key`; the response's status line and
  `Sec-WebSocket-Accept` are checked. The handshake is read without blocking and abandoned after 10 s.
- Outgoing frames are masked text frames, never fragmented.
- Incoming: text frames, continuation frames reassembled, ping answered, close read for its code.
  Binary frames are skipped (As built: delivered, for MessagePack).
- Reads and writes use only `available()`, `read()`, `write()`, `connected()` and `stop()`.

`connect(host, port)` blocks for DNS, TCP and, on a secure client, the TLS handshake. The library
cannot bound it through the `Client` interface; the sketch bounds it on its own client, and both
examples set 10 s.

## Memory

All limits are compile-time settings with these defaults:

| Setting | Default |
| --- | --- |
| Largest inbound frame | 16 KB |
| Largest outbound frame | 16 KB |
| Pending requests | 8 |
| Topics | 16 |
| Events | 16 |

- An inbound frame is held whole in one buffer sized to that frame, parsed, dispatched and freed.
- A frame above the inbound limit is skipped byte by byte and the connection is kept. Closing would
  make the device reconnect and receive the same frame again. A request whose answer was skipped
  fails by its timeout.
- An outbound frame above the limit is not sent; the request fails at once with `BAD_REQUEST`.
- A parse that runs out of memory drops the frame.
- ArduinoJson's nesting limit stays at its default (10).

Measured on the board at boot, no Wi-Fi: 337 KB free, largest block 110 KB. A TLS session holds about
32–42 KB for its whole life (research; to be measured in the ESP32 ticket).

## TLS

Belongs to the sketch. For ESP32 the examples use `NetworkClientSecure` with
`useBuiltinCACertBundle()`; `setCACert` for a private CA and `setInsecure` for local use are
documented. Cloudflare certificates are not pinned. The ESP32 needs no clock; ESP8266 (BearSSL) does,
which the README states and nothing tests.

## Row collections (last, optional)

Read-only, and the library holds no rows:

```cpp
line.collection("messages").where("channelId", "c1").limit(20).subscribe(fn);
```

- `fn` is called per row with `Snapshot`, then once to end the snapshot, then `Upsert` / `Remove` per
  live change.
- Filters are equality terms joined by "and", evaluated on the device so that a row leaving the filter
  becomes a `Remove`.
- No ordering, no ranges, no writes. The row key field is a parameter, default `"id"`.
- Re-subscribed with the same subscription id after a reconnect; the sketch receives a fresh snapshot.

This is the last ticket. If it does not fit, it is dropped and the library ships without it.

## Tests

Neither level runs inside `pnpm test`.

- **Host** (`pnpm test:arduino`): the library's sources compiled on the Mac with PlatformIO's `native`
  platform, a small shim for `Client`, `String`, `millis` and `Print`, and a `Client` backed by a
  POSIX socket. The cases run against `arduino/test-server` started by the command. The same command
  builds `Basic` for ESP32 and ESP8266.
- **Device** (`arduino/scripts/device_check.py`): starts the test server and a `cloudflared` quick
  tunnel, builds `Basic` with the Wi-Fi credentials and server address as build flags, flashes it,
  reads serial, and asserts a request answer, a topic delivery and a reconnect, once over `ws://` on
  the LAN and once over `wss://` through the tunnel.

`arduino/test-server` is a pnpm workspace member: a guest role and a `device` role behind plugin-auth
with `rejectUnauthenticated: true`; one request with input and output, one request with no input, a
topic published once a second, an event the server sends on request, a request that closes the
caller's connection, and a request that answers with a payload of a requested size.

## Documentation

- `arduino/SuperLine/README.md`: install, the two connection forms, every call, limits, TLS, the
  `rejectUnauthenticated` note.
- `docs/how-to/arduino-client.md`: the guide on the site.
- No `skills/super-line/` section until the library is published.

## Tickets

1. Test server and host test harness.
2. WebSocket layer over `Client`.
3. Connection: dial, state, keepalive, reconnect, credentials, 4401.
4. Requests.
5. Topics and events.
6. ESP32: `Basic` over `ws://` on the board, with heap figures.
7. Device check script, `ws://` and `wss://`.
8. `ApiKey` example and ESP8266 compile.
9. README and guide.
10. `EPaper` example (nice to have).
11. Row collections (nice to have, last).

## As built

Built 2026-12-13, all eleven tickets. Where the
build differs from the plan above, this section is right.

- **Constructor**: `SuperLine(Client&, SuperLineClock clock = millis)`. Host tests pass a fake clock; a
  sketch never passes one.
- **`Open` is entered on the server's first frame**, not on the accepted upgrade, so a refused credential
  goes from `Connecting` straight to `Refused`. A server that accepts the upgrade and sends nothing for
  10 s is dropped and redialed.
- **Every callback runs from `loop()`.** A request above the outbound limit returns `true` and fails with
  `BAD_REQUEST` on the next pass, not "at once".
- **The request frame is serialized at the call** into a buffer of its exact size; `request()` also
  returns `false` when that buffer cannot be allocated. `timeoutMs` counts from the call; `0` waits forever.
- **A 4401 close fails sent requests with `UNAUTHORIZED`**; every other drop with `DISCONNECTED`. Requests
  never sent stay and wait through `Refused` and `Idle` until their timeout.
- **Topics**: a second `subscribe` or `on` for a name replaces its handlers. Topics share the request id
  counter and are subscribed again after every open with fresh ids, after the waiting requests. The `end`
  frame a Durable Object sends when it refuses a replayed subscription is ignored; `sub` frames are not
  checked against the outbound limit.
- **Limits** are the macros `SUPERLINE_MAX_INBOUND`, `SUPERLINE_MAX_OUTBOUND`, `SUPERLINE_MAX_PENDING`,
  `SUPERLINE_MAX_TOPICS`, `SUPERLINE_MAX_EVENTS` and `SUPERLINE_KEEPALIVE_MS`. `loop()` handles at most 8
  socket events per call.
- **Test server**: no-input requests take `z.void()` (a request with no input sends no `d`, which
  `z.null()` refuses). It prints `READY <port> <apiKey> <peerPort>`; the peer port is a bare WebSocket
  peer that misbehaves, one behaviour per path. The `device` role has `me` and `report`.
- **Tests**: `pnpm test:arduino` runs 68 host cases in seven suites, then builds `Basic` and `Rows` for ESP32 and
  ESP8266 and `ApiKey` and `EPaper` for ESP32 (`-f <suite>` runs one suite and skips the builds). `native` needs
  `lib_compat_mode = off`. `python3 arduino/scripts/device_check.py [ws|wss]` passes both runs on the board.
- **Examples** take their settings from macros with placeholder defaults, which
  `arduino/scripts/build_flags.py` fills from `arduino/.env` and the environment. `Basic` has two
  off-by-default switches, `SUPERLINE_SECURE` and `SUPERLINE_DROP_ONCE`. `ApiKey` is ESP32 only and is
  selected with `PLATFORMIO_SRC_DIR=SuperLine/examples/ApiKey`.
- **`EPaper`** uses GxEPD2 (GPL-3.0, chosen by the user; class `GxEPD2_750_GDEY075T7`), a dependency of
  the sketch only, declared in its own `[env:epaper]`: `PLATFORMIO_SRC_DIR=SuperLine/examples/EPaper pio
  run -e epaper`. A quarter of the frame is buffered (12 KB) and each full refresh blocks `loop()` for
  about 2 s, which the connection survives. The test server publishes `GET /say?text=…` on the
  `headline` topic. On the board: 76% of the app partition, both draws logged on serial; nothing
  automated checks the panel.
- **Row collections**: `line.collection(n).where(f, v).limit(n).key(f).subscribe(fn, onRefused)` and
  `.unsubscribe()`. One subscription per collection name (a second replaces the first, with a new `s`),
  `SUPERLINE_MAX_ROW_SUBS` 4, `SUPERLINE_MAX_TERMS` 4. Events are `Snapshot`, `Ready`, `Upsert`, `Remove`.
  The library holds no rows, so a `Remove` can name a row the sketch never saw. A `cchg` that arrives
  before the snapshot is kept as raw text (`SUPERLINE_MAX_RACED` 8) and delivered after `Ready`; one more
  closes the socket for a redial. A `csub` unanswered for 30 s (an oversized snapshot is skipped by the
  socket) sends `cuns` and calls `onRefused` with `TIMEOUT`. The `end` frame for a collection is ignored,
  as for topics. Test server: collection `readings` (`id`, `room`, `value`), read by anyone, written by
  the `setReading` and `removeReading` requests; peer paths `/line/rows` and `/line/flood`. Example
  `Rows` ran on the board: 74.5% of the app partition, 232 KB free heap when open.
- **MessagePack** (after the plan, for the server's `serializers` option): `line.msgpack(name = "msgpack")`
  adds `encoding=<name>` to the dial and speaks MessagePack in binary messages through ArduinoJson's
  `serializeMsgPack` / `deserializeMsgPack`. The socket delivers binary messages as a `Binary` event and
  sends either kind; a message of the other kind than the encoding's is not a frame. A request frame is
  still put together around the input without copying it. An unlisted name never opens (the server
  refuses the upgrade) and the library retries. Test server: `serializers: { msgpack }` with
  `@msgpack/msgpack`. Suite `test_msgpack`, 6 cases, one of which compares bytes with JSON. Measured:
  wire bytes down 16% to 47%; with the frame buffered whole (before the next entry) heap in use was the
  same in both (100-row snapshot 10.4 KB; an 8000-byte string answer 16.2 KB against 16.8 KB).
- **Frames are parsed from the socket** (after the plan; the user chose blocking over buffering). The
  socket's `Text` / `Binary` event now means a message has started; `read()` / `readBytes()` hand out its
  payload and block until it arrives, joining continuation frames and answering control frames in
  between. No byte for `SUPERLINE_STALL_MS` (5 s, real `millis()`, not the injected clock) drops the
  connection with 1006. The next `poll()` passes over whatever was left unread. `SuperLine` reads 32
  bytes; if they are the start of a row snapshot as the server writes it (`{"t":"res","i":N,"d":[` or
  the same MessagePack map) for a waiting subscription, rows are parsed and delivered one at a time;
  anything else is parsed whole through a reader capped at `SUPERLINE_MAX_INBOUND`, which is how an
  oversized frame is still passed over. A row above the cap refuses the subscription with
  `BAD_RESPONSE`. Early changes are kept as parsed documents. Measured on the board: 100-row snapshot
  4.2 KB (JSON) and 2.9 KB (MessagePack), down from 10.4 KB; 8000-byte answer 7.0 KB and 7.4 KB, down
  from 16.2 KB and 16.8 KB; those figures include bytes waiting in the network stack. Host: a 700-row
  snapshot above the cap arrives in both encodings; a stalled message drops the connection. Not
  covered: a row above the cap, a stall under TLS, how long a large frame blocks on a slow link.
- **Measured on the board**: Wi-Fi about 53 KB of heap; an open `ws://` connection about 2.4 KB; an open
  `wss://` connection about 37 KB, about 55 KB at the handshake peak; largest free block 110,580 B
  throughout. `Basic` is 74% of the default 1.31 MB app partition over `ws://` and 86% over `wss://`.
  The built-in root bundle accepted a `cloudflared` quick tunnel's certificate with no clock set.
- **Not covered**: the id wrap, allocation failures, a `FORBIDDEN` topic refusal, a rejected certificate
  on the board, and ESP8266 on hardware (it only compiles; its BearSSL client needs a clock).
- **Documentation**: `arduino/SuperLine/README.md` and `docs/how-to/arduino-client.md`. Their C++ samples
  were built for ESP32 and their TypeScript samples typechecked when written; nothing re-checks them.
