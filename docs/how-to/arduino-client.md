# Connect an Arduino board

`SuperLine` is an Arduino library that makes a sketch a super-line client. It speaks the same wire as the
TypeScript client, so a board joins the same server as your browser clients: your server stays TypeScript
and doesn't change.

It covers what a device needs:

- requests, events and topics, named by string as in your contract
- answering requests the server makes to the board
- `ws://` and `wss://`
- an [`@super-line/plugin-auth`](/how-to/plugin-auth) identity, by API key or token, or a JWT
- the connection's [`env`](/how-to/connection-env)
- reconnecting with backoff, and a keepalive
- reading a row collection: the snapshot, then every live change, filtered and ordered by a query
- writing rows: insert, update, remove, and several at once as one batch

It does not cover CRDT documents, chat, game worlds or peer rooms. Call your own requests for those.

::: warning Boards
The library runs on ESP32 (arduino-esp32 core) over `ws://` and `wss://`. On ESP8266 the `Basic` and `Rows` examples
compile and have not run on hardware. Other boards are untested: the library reaches the network only
through Arduino's `Client` interface, so a board that has one can carry it.
:::

## Install

The library is not in the Arduino Library Manager or the PlatformIO registry yet. It lives in the
`arduino/SuperLine` folder of the [super-line repository](https://github.com/mertdogar/super-line).

In the Arduino IDE, follow these steps:

1. Copy `arduino/SuperLine` into your sketchbook's `libraries` folder.
2. In **Tools → Manage Libraries**, install **ArduinoJson** version 7.4.3 or newer.
3. Open **File → Examples → SuperLine → Basic**.

In PlatformIO, point `lib_deps` at your copy of the folder. PlatformIO installs ArduinoJson with it.

```ini [platformio.ini]
[env:esp32]
platform = espressif32
board = esp32dev
framework = arduino
lib_deps =
  SuperLine=symlink:///path/to/super-line/arduino/SuperLine
```

## Prepare the server

A board is an ordinary client, so it uses the roles and the surface your contract already has. This guide
uses a `device` role with one request, and a shared topic:

```ts [contract.ts]
import * as z from 'zod'
import { defineContract } from '@super-line/core'
import { authContract } from '@super-line/plugin-auth'

export const contract = defineContract({
  shared: {
    serverToClient: {
      tick: { payload: z.object({ n: z.number() }), subscribe: true },
    },
  },
  roles: {
    device: {
      clientToServer: {
        time: { input: z.void(), output: z.object({ now: z.number() }) },
        report: { input: z.object({ celsius: z.number() }), output: z.object({ from: z.string() }) },
      },
    },
  },
  plugins: [authContract()],
})
```

Two details matter for a board:

- **A request with no input is declared `z.void()`.** The library sends no `d` field for it, which
  `z.null()` refuses.
- **The server validates everything.** The library has no generated types: names are strings and payloads
  are JSON, so a wrong name or shape comes back as `NOT_FOUND` or `VALIDATION`.

### Give the board an identity

Create a user for the board and an API key for it, as you would for
[an agent](/how-to/auth-agent-identity):

```ts [server.ts]
const authKit = auth({ contract, collections, rejectUnauthenticated: true })

const board = await authKit.users.create({ displayName: 'greenhouse-1', roles: ['device'] })
const { key } = await authKit.apiKeys.create(board.id, { role: 'device', label: 'greenhouse-1' })
```

`apiKeys.create` returns the `slp_…` key once. Put it in the sketch.

::: warning Set `rejectUnauthenticated`
By default plugin-auth accepts a connection that presents a wrong key and gives it the `guest` role. The
board would look connected and get `NOT_FOUND` for every request. With `rejectUnauthenticated: true` the
server closes that connection with code 4401, and the library reports `Refused` and stops dialing.
:::

## Write the sketch

This sketch connects over `wss://` with the key, subscribes to `tick`, and sends a reading every minute.

```cpp [Greenhouse.ino]
#include <WiFi.h>
#include <NetworkClientSecure.h>
#include <SuperLine.h>

NetworkClientSecure net;
SuperLine line(net);
unsigned long reportedAt = 0;
bool reported = false;

void onReported(const SuperLineResult& result) {
  if (!result.ok) {
    Serial.printf("report failed: %s %s\n", result.error.code, result.error.message);
    return;
  }
  Serial.println(result.data["from"].as<const char*>());
}

void onTick(JsonVariantConst data) {
  Serial.println(data["n"].as<long>());
}

void onState(SuperLineState state) {
  if (state == SuperLineState::Open) Serial.println("open");
  if (state == SuperLineState::Refused) Serial.println("the server refused this key");
}

void setup() {
  Serial.begin(115200);
  WiFi.begin("your-network", "your-password");
  while (WiFi.status() != WL_CONNECTED) delay(250);

  net.useBuiltinCACertBundle();
  net.setTimeout(10000);

  line.role("device");
  line.apiKey("slp_your-key");
  line.onState(onState);
  line.subscribe("tick", onTick);
  line.begin("example.com", 443);
}

void loop() {
  line.loop();
  if (!line.connected()) return;
  if (reported && millis() - reportedAt < 60000) return;
  reported = true;
  reportedAt = millis();
  JsonDocument input;
  input["celsius"] = 21.5;
  line.request("report", input, onReported);
}
```

- **Everything happens in `line.loop()`.** The library starts no task and no timer, and every callback
  runs from that call. Keep your own `loop()` free of long `delay()` calls.
- **Two things block.** The `Client`'s own `connect()` blocks for DNS, TCP and the TLS handshake;
  `net.setTimeout(10000)` bounds it. And once a frame has started to arrive, `line.loop()` reads it to its
  end, usually within a few milliseconds. A frame that stops arriving for 5 seconds drops the connection.
- **Strings are kept by pointer.** The role, the key, the host, the path and every method, topic and event
  name must outlive the `SuperLine` object. String literals do.
- **`begin(host, port, path)` takes no URL.** `path` defaults to `/`; pass the path your WebSocket
  transport listens on.
- **A payload is valid until the callback returns.** It points into a document the library owns. To keep a
  value, copy it into your own `JsonDocument` with `set()`.

### Use plain ws:// on a local network

For a server on your own network, pass a `WiFiClient` and the server's address. Nothing else changes.

```cpp
#include <WiFi.h>
#include <SuperLine.h>

WiFiClient net;
SuperLine line(net);

void setup() {
  WiFi.begin("your-network", "your-password");
  while (WiFi.status() != WL_CONNECTED) delay(250);

  net.setTimeout(10000);
  line.role("device");
  line.apiKey("slp_your-key");
  line.begin("192.168.1.20", 8787);
}

void loop() {
  line.loop();
}
```

### Choose what the board trusts

The library holds no TLS code, so trust is whatever you set on the secure client:

| Call | Use it for |
| --- | --- |
| `net.useBuiltinCACertBundle()` | A server with a certificate from a public authority. |
| `net.setCACert(pem)` | A server behind your own certificate authority. |
| `net.setInsecure()` | Local testing only. It accepts any certificate. |

On ESP32 the built-in bundle needs no clock.

## Read and write a row collection

The board can subscribe to a [row collection](/collections/row-collections) the server lets it read. The
library holds no rows: it hands each one to your callback.

```cpp
void onRow(const SuperLineRow& row) {
  if (row.event == SuperLineRowEvent::Snapshot || row.event == SuperLineRowEvent::Upsert) {
    serializeJson(row.data, Serial);
    Serial.println();
  }
  if (row.event == SuperLineRowEvent::Remove) Serial.printf("gone: %s\n", row.id);
}

line.collection("readings").where("room", "lab").limit(20).subscribe(onRow);
```

The callback gets the snapshot row by row, then `Ready`, then an `Upsert` or a `Remove` for every live
change. The snapshot is read one row at a time, so its size isn't limited; `limit` keeps it short. After a
reconnect the snapshot arrives again.

A query can do more than equality:

```cpp
line.collection("readings")
    .where("room", "lab")
    .where("value", SuperLineOp::Gt, 20)
    .orElse()
    .where("room", SuperLineOp::Like, "roof%")
    .orderBy("value", true)
    .limit(10)
    .subscribe(onRow);
```

- `where(field, op, value)` compares with `Neq`, `Lt`, `Lte`, `Gt`, `Gte`, `Like`, `Ilike` or `Has`.
- `whereIn` takes an array of strings, `whereNull` matches null, and `whereNot`, `whereNotIn` and
  `whereNotNull` are their opposites.
- `orElse()` starts another set of terms. A row matches when every term of any one set holds.
- `orderBy`, `limit` and `offset` shape the snapshot only. Live changes aren't ordered or limited.

The board writes rows too:

```cpp
JsonDocument reading;
reading["id"] = "desk";
reading["room"] = "lab";
reading["value"] = 21.5;

line.collection("readings").insert(reading, onWritten);  // also update(row) and remove(id)

SuperLineBatch batch = line.batch();  // several writes, applied together or not at all
batch.insert("readings", reading);
batch.remove("alerts", "desk-offline");
batch.send(onWritten);
```

`insert` and `update` send the whole row, with its key as a string. The key is read from `id` unless you
name another field: `line.collection("devices").key("serial").insert(row)`, or
`batch.insert("devices", row, "serial")`. A row without a string key isn't sent, and the call returns
`false`. The callback gets `ok` or the server's error, and can be left out. A write made while the
connection is down waits for the next open.

On the server, the collection needs a [`read` policy](/collections/policies), or the subscription is
refused with `FORBIDDEN`, and a `write` policy, or every write is. The server checks each written row
against the collection's schema and answers `VALIDATION` when it doesn't fit.

To hear a refused subscription, pass a second callback. It is also called when the server doesn't answer
within 30 s; either way the collection is no longer subscribed. Topics take the same callback, for
`NOT_FOUND` and `FORBIDDEN`:

```cpp
void onRefused(const SuperLineError& error) {
  Serial.printf("refused: %s %s\n", error.code, error.message);
}

line.collection("readings").where("room", "lab").subscribe(onRow, onRefused);
line.subscribe("tick", onTick, onRefused);
```

## Answer the server's requests

The server can ask the board a question and wait for the answer. Declare the request in the contract's
`shared.serverToClient` with an `input` and an `output`, and call it with
[`srv.toConn(id).request`](/how-to/introspection-and-presence#ask-a-client-a-question-—-server-→-client-requests):

```ts
const answer = await srv.toConn(boardConnId).request('blink', { times: 3 }, { timeout: 5_000 })
```

On the board, register a handler and answer with `reply()` or `fail()`:

```cpp
void onBlink(uint32_t call, JsonVariantConst input) {
  int times = input["times"] | 1;
  if (times > 10) {
    line.fail(call, "BAD_REQUEST", "at most 10 blinks");
    return;
  }
  blink(times);
  JsonDocument output;
  output["ok"] = true;
  line.reply(call, output);
}

line.handle("blink", onBlink);
```

- **Answer now or later.** Keep `call` and answer from a later pass of `loop()` if the work takes time.
  The server stops waiting after its own timeout.
- **A request with no handler** is answered `NOT_FOUND`.
- **`reply()` and `fail()` return `false`** when the connection isn't open, or has reopened since the
  request arrived. The server has already given up on it.

### Answer with more bytes than fit in memory

`reply(call, output)` holds the answer in memory about three times. To answer with a file or another
large run of bytes, use `replyBase64`: it reads the bytes from a source and sends them as they come, as a
base64 string, so the answer can be larger than the free heap.

```cpp
size_t readFile(uint8_t* to, size_t most, void* context) {
  return ((File*)context)->read(to, most);
}

void onDownload(uint32_t call, JsonVariantConst input) {
  File file = LittleFS.open("/still.bin");
  if (!file) {
    line.fail(call, "NOT_FOUND", "no such file");
    return;
  }
  line.replyBase64(call, "value", file.size(), readFile, &file);  // answers { "value": "<base64>" }
  file.close();
}
```

- **The answer is `{ key: "<base64>" }`**, or the string itself when `key` is `nullptr`. Declare the
  output as a string in the contract. It's a string over MessagePack too.
- **State the length up front**, in bytes before base64. A WebSocket frame states its length before its
  first byte.
- **The source is called inside `replyBase64`** until it has given `length` bytes. It may give fewer than
  asked per call. It must not call the `SuperLine` object.
- **A started frame can't be taken back.** If the source returns 0 too early, or a write fails, the
  connection is dropped and dialed again and `replyBase64` returns `false`. The server's request then
  fails by its timeout.
- **`replyBase64(call, key, stream, length)`** reads from a `Stream` instead of a callback.

## Read the connection's env

The server can keep values for each connection, its [`env`](/how-to/connection-env), and change them while
the board is connected. `line.onEnv(fn)` calls `fn` when the connection opens and on every change; `data` is
null when the role declares no `env`.

```cpp
unsigned long reportEveryMs = 60000;

void onEnv(JsonVariantConst env) {
  if (!env.isNull()) reportEveryMs = env["reportEveryMs"] | 60000UL;
}

line.onEnv(onEnv);
```

## Handle the connection's states

`line.onState(fn)` calls `fn` at every change, and `line.state()` returns the current state.

| State | Meaning |
| --- | --- |
| `Idle` | `begin()` hasn't been called, or `end()` was. |
| `Connecting` | Dialing, or waiting before the next dial. |
| `Open` | The server sent its first frame. Frames flow. |
| `Refused` | The server refused the credential. Nothing is retried until you call `begin()` again. |

The library redials after a failed dial and after every close except 4401. The delay doubles from 500 ms
to 30 s, with jitter, and resets on a successful open. Every 25 s it sends a keepalive, and it drops and
redials a connection on which no frame arrived since the previous one.

What a drop does to your calls:

- **A topic stays subscribed.** The library subscribes again after every open. Nothing published while
  the connection was down is delivered.
- **A request that was already sent fails with `DISCONNECTED`** and is never sent again. Make it again if
  it's safe to repeat.
- **A request made while the connection is down waits** and is sent on the next open, unless its timeout
  ends first.

## Handle errors

A request callback receives `result.ok` and, when it's false, `result.error.code`. The code is the
server's (see [Handle errors](/how-to/errors)) or one of four the library sets:

| Code | Meaning |
| --- | --- |
| `TIMEOUT` | No answer arrived in time. The default is 30 s, counted from the call. |
| `DISCONNECTED` | The connection dropped after the request was sent. |
| `UNAUTHORIZED` | The server closed the connection with 4401 after the request was sent. |
| `BAD_REQUEST` | The request is larger than the outbound limit. It wasn't sent. |

`request()`, `subscribe()`, `on()` and `handle()` return `false` when their table is full. For `request()` that means
8 requests are already waiting, and the callback is never called.

## Fit it in memory

Every limit is a compile-time setting. Define one as a build flag to change it, for example
`-D SUPERLINE_MAX_INBOUND=4096`.

| Setting | Default | Limit |
| --- | --- | --- |
| `SUPERLINE_MAX_INBOUND` | 16384 | Largest frame the library accepts, in bytes. |
| `SUPERLINE_MAX_OUTBOUND` | 16384 | Largest request frame the library sends, in bytes. |
| `SUPERLINE_MAX_PENDING` | 8 | Requests and writes waiting for an answer. |
| `SUPERLINE_MAX_TOPICS` | 16 | Subscribed topics. |
| `SUPERLINE_MAX_EVENTS` | 16 | Event names with a handler. |
| `SUPERLINE_MAX_ROW_SUBS` | 4 | Subscribed row collections. |
| `SUPERLINE_MAX_TERMS` | 8 | `where` terms of every kind in one row subscription. |
| `SUPERLINE_MAX_ORDER` | 2 | `orderBy` fields in one row subscription. |
| `SUPERLINE_MAX_RACED` | 8 | Live changes kept while a subscription waits for its snapshot. One more redials. |
| `SUPERLINE_MAX_HANDLERS` | 16 | Server requests with a handler. |
| `SUPERLINE_KEEPALIVE_MS` | 25000 | Interval between keepalives, in milliseconds. |

A frame above the inbound limit is skipped and the connection stays open, so keep what you publish to a
board small. If the skipped frame was the answer to a request, that request fails with `TIMEOUT`.

These figures were measured on an ESP32-WROOM-32 with 4 MB of flash and no PSRAM:

| What | Cost |
| --- | --- |
| Wi-Fi, connected | About 53 KB of heap. |
| An open `ws://` connection | About 2.4 KB of heap. |
| An open `wss://` connection | About 37 KB of heap, and about 55 KB at the peak of the TLS handshake. |
| A small sketch over `ws://` | 74% of the default 1.31 MB app partition. |
| A small sketch over `wss://` | 86% of the default 1.31 MB app partition. |

`line.msgpack()`, called before `begin`, switches the connection to MessagePack, for a server that lists a
MessagePack serializer named `msgpack` in its `serializers` option (see
[Let a connection pick its encoding](/how-to/serialization#let-a-connection-pick-its-encoding)). It makes frames 15% to 45% smaller on
the wire. Frames are parsed as they are read and never held whole, so the heap in use is the parsed
ArduinoJson document, which is the same size in both encodings.

A sketch that links a display driver beside TLS can outgrow the default partition. Choose a larger app
partition for it.

## Next steps

- [Provision an agent identity](/how-to/auth-agent-identity) covers users and API keys in full.
- [Subscribe to topics](/how-to/topics) and [Implement requests](/how-to/requests) cover the server side of
  what the board calls.
- The library's `README.md` in `arduino/SuperLine` lists every call.
- The library's examples, in `arduino/SuperLine/examples`:
  - `Basic`: a request, a topic and an event.
  - `Rows`: a row subscription, its snapshot and then every live change.
  - `ApiKey`: connecting with an API key.
  - `Control`: the board half of
    [`examples/arduino-control`](https://github.com/mertdogar/super-line/tree/main/examples/arduino-control),
    a Worker and Durable Object server with API keys, MessagePack, topics, events and `readings` rows.
  - `EPaper`: a topic's text on a 7.5" e-paper panel.
  - `ControlEPaper`: `Control` with that panel as its screen.

  The two e-paper sketches need the GxEPD2 library (GPL-3.0), which only they depend on.
