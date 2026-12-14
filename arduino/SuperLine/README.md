# SuperLine

An Arduino client for [super-line](https://super-line.dogar.biz), the realtime backend for TypeScript apps.
A sketch connects to a super-line server over WebSocket, makes requests, receives events and topic
deliveries, and reconnects by itself. Your server stays TypeScript and doesn't change.

- Requests, events, and topics, named by string as in your contract.
- Answers requests the server makes to the board.
- `ws://` and `wss://`. TLS belongs to the `Client` you pass in.
- Connects as a [plugin-auth](https://super-line.dogar.biz/how-to/plugin-auth) identity with an API key
  or a token, or with a JWT.
- Receives the connection's `env`.
- Reads a row collection: the snapshot, then every live change, filtered and ordered by a query.
- Writes rows: insert, update, remove, and several at once as one batch.
- Nothing runs in the background: the sketch calls `line.loop()`, which returns at once when nothing has
  arrived.
- One dependency: [ArduinoJson](https://arduinojson.org) 7.

It doesn't cover CRDT documents, chat, game worlds, or peer rooms. Call your own requests for those.

## Boards

The library reaches the network only through Arduino's `Client` interface, so any board with a `Client`
can carry it. What has been checked differs by board.

| Board | State |
| --- | --- |
| ESP32 (arduino-esp32 core) | Runs on hardware over `ws://` and `wss://`. |
| ESP8266 | The `Basic` example compiles. It hasn't run on hardware. |
| Anything else with a `Client` | Not built and not run. |

## Install

The library isn't in the Arduino Library Manager or the PlatformIO registry yet. Install it from the
repository.

**Arduino IDE**

1. Copy the `arduino/SuperLine` folder from the
   [super-line repository](https://github.com/mertdogar/super-line) into your sketchbook's `libraries`
   folder.
2. In **Tools → Manage Libraries**, install **ArduinoJson** version 7.4.3 or newer.
3. Open **File → Examples → SuperLine → Basic**.

**PlatformIO**

Point `lib_deps` at your copy of the folder. PlatformIO installs ArduinoJson with it.

```ini
[env:esp32]
platform = espressif32
board = esp32dev
framework = arduino
lib_deps =
  SuperLine=symlink:///path/to/super-line/arduino/SuperLine
```

## Connect

This sketch connects over `ws://` as the `guest` role, makes a request each time the connection opens, and
prints every message published on a topic.

```cpp
#include <WiFi.h>
#include <SuperLine.h>

WiFiClient net;
SuperLine line(net);

void onTime(const SuperLineResult& result) {
  if (!result.ok) {
    Serial.printf("time failed: %s %s\n", result.error.code, result.error.message);
    return;
  }
  Serial.println(result.data["now"].as<double>());
}

void onTick(JsonVariantConst data) {
  Serial.println(data["n"].as<long>());
}

void onState(SuperLineState state) {
  if (state == SuperLineState::Open) line.request("time", onTime);
}

void setup() {
  Serial.begin(115200);
  WiFi.begin("your-network", "your-password");
  while (WiFi.status() != WL_CONNECTED) delay(250);

  net.setTimeout(10000);

  line.role("guest");
  line.onState(onState);
  line.subscribe("tick", onTick);
  line.begin("192.168.1.20", 8787);
}

void loop() {
  line.loop();
}
```

- `begin(host, port, path)` takes no URL. `path` defaults to `/`.
- `begin()` only records the address. The first dial happens on the next `line.loop()`.
- Two things block. The `Client`'s own `connect()` blocks for DNS, TCP, and the TLS handshake;
  `net.setTimeout(10000)` bounds it. And once a frame has started to arrive, `line.loop()` reads it to
  its end, which takes as long as its bytes take to arrive: usually a few milliseconds. If no byte comes
  for 5 seconds, the connection counts as dropped and the library reconnects.
- The role, credential, host, path, and every method, topic, and event name are kept by pointer. They must
  outlive the `SuperLine` object. String literals do.

### Connect over wss://

Pass a secure client instead. On ESP32 that's `NetworkClientSecure`:

```cpp
#include <WiFi.h>
#include <NetworkClientSecure.h>
#include <SuperLine.h>

NetworkClientSecure net;
SuperLine line(net);

void setup() {
  WiFi.begin("your-network", "your-password");
  while (WiFi.status() != WL_CONNECTED) delay(250);

  net.useBuiltinCACertBundle();
  net.setTimeout(10000);

  line.role("guest");
  line.begin("example.com", 443);
}

void loop() {
  line.loop();
}
```

The library holds no TLS code, so trust is whatever you set on the client:

| Call | Use it for |
| --- | --- |
| `net.useBuiltinCACertBundle()` | A server with a certificate from a public authority. |
| `net.setCACert(pem)` | A server behind your own certificate authority. |
| `net.setInsecure()` | Local testing only. It accepts any certificate. |

On ESP32 the built-in bundle needs no clock. On ESP8266 the secure client is `BearSSL::WiFiClientSecure`,
which needs the time set before it can check a certificate; that path is untested.

## Connect as an identity

Set the role and one credential before `begin()`:

```cpp
line.role("device");
line.apiKey("slp_your-key");
```

`line.token(...)` sends a plugin-auth access token instead of an API key, and `line.jwt(...)` sends a
JWT as the `jwt` parameter. The `ApiKey` example is a complete sketch.

**Your server must set `rejectUnauthenticated: true`.** By default plugin-auth accepts a connection that
presents a wrong key or token and gives it the `guest` role. The board would then look connected and get
`NOT_FOUND` for every request. With the option set, the server closes the connection with code 4401, and
the library moves to `Refused`.

```ts
const authKit = auth({ contract, collections, rejectUnauthenticated: true })
```

## States

`line.state()` returns one of four states, and `line.onState(fn)` calls `fn` at every change.

| State | Meaning |
| --- | --- |
| `Idle` | `begin()` hasn't been called, or `end()` was. |
| `Connecting` | Dialing, or waiting before the next dial. |
| `Open` | The server sent its first frame. Frames flow. |
| `Refused` | The server refused the credential. Nothing is retried until you call `begin()` again. |

`line.connected()` is true in `Open`. `line.end()` closes the connection and returns to `Idle`.

The library redials after a failed dial and after every close except 4401. The delay doubles from 500 ms
to 30 s, with jitter, and resets on a successful open. The jitter uses Arduino's `random()`, which the
library doesn't seed.

Every 25 s the library sends a keepalive. If no frame arrived since the previous one, it drops the
connection and redials.

## Requests

A request has two forms, with and without input. The callback runs once, from `line.loop()`, with the
answer or an error.

```cpp
void onReported(const SuperLineResult& result) {
  if (!result.ok) {
    Serial.printf("report failed: %s\n", result.error.code);
    return;
  }
  Serial.println(result.data["from"].as<const char*>());
}

void report() {
  JsonDocument input;
  input["celsius"] = 21.5;
  line.request("report", input, onReported);
  line.request("time", onTime, 5000);
}
```

- The last argument is a timeout in milliseconds. It defaults to 30000 and counts from the call. `0` waits
  forever.
- The input is serialized at the call, so the document can go out of scope right after.
- A request made while the connection isn't open waits and is sent on the next open.
- A request that was already sent when the connection dropped fails with `DISCONNECTED`. It's never sent
  again.
- `request()` returns `false`, and never calls the callback, when 8 requests are already waiting or memory
  is short.
- A request with no input sends no `d` field. Declare its input as `z.void()` in your contract.

`result.error.code` is the server's code (`NOT_FOUND`, `VALIDATION`, `FORBIDDEN`, and so on) or one the
library sets:

| Code | Meaning |
| --- | --- |
| `TIMEOUT` | No answer arrived in time. |
| `DISCONNECTED` | The connection dropped after the request was sent. |
| `UNAUTHORIZED` | The server closed the connection with 4401 after the request was sent. |
| `BAD_REQUEST` | The request is larger than the outbound limit. It wasn't sent. |

## Topics and events

`subscribe` listens to a topic, and `on` listens to an event the server sends to this connection.

```cpp
void onRefused(const SuperLineError& error) {
  Serial.printf("tick refused: %s\n", error.code);
}

void onNotice(JsonVariantConst data) {
  Serial.println(data["text"].as<const char*>());
}

void listen() {
  line.subscribe("tick", onTick, onRefused);
  line.on("notice", onNotice);
}
```

- There's one handler per name. A second call for the same name replaces the handler.
- A topic stays subscribed across reconnects until `unsubscribe(topic)`. Nothing published while the
  connection was down is delivered.
- `onRefused` is optional. It's called when the server refuses the topic, and the topic is then no longer
  subscribed.
- `off(event)` removes an event handler.
- `subscribe` and `on` return `false` when their table is full.

### Requests from the server

The server can make a request to the board (a request under `serverToClient` in your contract). Give it a
handler:

```cpp
line.handle("confirm", [](uint32_t call, JsonVariantConst input) {
  JsonDocument output;
  output["yes"] = digitalRead(BUTTON_PIN) == LOW;
  line.reply(call, output);
});
```

- A handler answers with `reply(call, output)`, `reply(call)` (the answer is `null`) or
  `fail(call, code, message)`.
- It doesn't have to answer inside the handler. Keep `call` and answer from a later pass of `loop()`,
  for example when a download has finished. The server stops waiting after its own timeout.
- `reply` and `fail` return `false` when the connection is not open, or has reopened since the request
  arrived. The server that asked is no longer waiting for that answer.
- A request with no handler is answered with `NOT_FOUND`.
- `handle` returns `false` when its table is full.

#### Large answers

`reply(call, output)` holds the answer in memory about three times: your document, the frame's copy and
the serialized frame. For bytes that don't fit, a file for example, `replyBase64` reads them from a source
and sends them as they come, as a base64 string:

```cpp
size_t readFile(uint8_t* to, size_t most, void* context) {
  return ((File*)context)->read(to, most);
}

line.handle("download", [](uint32_t call, JsonVariantConst input) {
  File file = LittleFS.open("/still.bin");
  if (!file) return (void)line.fail(call, "NOT_FOUND", "no such file");
  line.replyBase64(call, "value", file.size(), readFile, &file);  // answers { "value": "<base64>" }
  file.close();
});
```

- The answer is `{ key: "<base64>" }`, or the string itself when `key` is `nullptr`. The output schema in
  the contract is a string either way, also over MessagePack.
- `length` is the number of bytes before base64. It must be known up front: a WebSocket frame states its
  length before its first byte.
- The source is called from inside `replyBase64` until it has given `length` bytes. It may give fewer
  than asked per call. It must not call the `SuperLine` object.
- The library uses about 600 bytes of stack for this and no heap, whatever the length.
- A frame that has started can't be taken back. If the source returns 0 before `length` bytes, or the
  network refuses a write, the connection is dropped and dialed again, `replyBase64` returns `false`, and
  the server's request fails by its timeout.
- `replyBase64(call, key, stream, length)` reads from a `Stream` instead of a callback.
- The whole answer is written inside the call. `loop()` does not run until it returns.

### The connection's env

`line.onEnv(fn)` receives the values the server keeps for this connection (its
[`env`](https://super-line.dogar.biz/how-to/connection-env)). `fn` is called when the connection opens
and each time the server changes them. The data is `null` when the role declares no `env`.

```cpp
line.onEnv([](JsonVariantConst env) {
  strlcpy(base, env["base"] | "", sizeof(base));
});
```

## MessagePack

The library speaks JSON unless you call `line.msgpack()` before `begin`. It then sends and expects
MessagePack in binary messages. Nothing else in the sketch changes: payloads are still ArduinoJson
values.

```cpp
line.role("device");
line.msgpack();
line.begin("example.com", 443);
```

The server has to list a MessagePack serializer under the same name. Its default stays JSON for every
other client:

```ts
import { decode, encode } from '@msgpack/msgpack'
import type { Serializer } from '@super-line/core'

const msgpack: Serializer = {
  encode: (value) => encode(value, { ignoreUndefined: true }),
  decode: (data) => decode(typeof data === 'string' ? new TextEncoder().encode(data) : data),
}

const srv = createSuperLineServer(contract, { serializers: { msgpack } /* ... */ })
```

`line.msgpack("name")` asks for a serializer listed under another name. If the server doesn't list the
name, the connection never opens and the library keeps retrying.

MessagePack saves bytes on the wire and little memory. See [Memory](#memory).

## Row collections

`collection(name)` builds a subscription to a row collection. The library holds no rows: it hands each
one to your callback, and a sketch that needs them stores them.

```cpp
void onRow(const SuperLineRow& row) {
  switch (row.event) {
    case SuperLineRowEvent::Snapshot:  // one row of the snapshot: row.id, row.data
    case SuperLineRowEvent::Upsert:    // a row was added or changed: row.id, row.data
      serializeJson(row.data, Serial);
      Serial.println();
      break;
    case SuperLineRowEvent::Ready:     // the snapshot is complete
      break;
    case SuperLineRowEvent::Remove:    // a row was deleted or left the filter: row.id
      Serial.printf("gone: %s\n", row.id);
      break;
  }
}

void onRowsRefused(const SuperLineError& error) {
  Serial.printf("readings refused: %s\n", error.code);
}

line.collection("readings").where("room", "lab").limit(20).subscribe(onRow, onRowsRefused);
```

- `where(field, value)` keeps rows whose field equals the value: a string, a number or a bool. Several
  terms must all hold. A field can be a dot path such as `"meta.on"`.
- `whereIn(field, values)` keeps rows whose field equals one of the strings in an array. The array is
  kept by pointer, so make it `static`.
- `limit(n)` and `offset(n)` bound the snapshot only. Live changes aren't limited.
- `key(field)` names the field that holds a row's key. It's `"id"` unless you set it.
- There's one subscription per collection. A second `subscribe` for the same collection replaces the
  first. `line.collection("readings").unsubscribe()` ends it.
- A `Remove` can name a row you were never handed, because the library doesn't know which rows you hold.
  Ignore the ones you don't know.
- After a reconnect the snapshot arrives again, followed by `Ready`. Clear what you hold when the state
  becomes `Open`.
- The snapshot is read from the connection one row at a time, so it can be of any size. `line.loop()`
  doesn't return until the whole snapshot has been handed over. One row has to fit in
  `SUPERLINE_MAX_INBOUND`; a larger one ends the subscription with `BAD_RESPONSE`.
- A subscription with no answer in 30 seconds calls `onRefused` with `TIMEOUT` and ends.
- `onRefused` is also called when the server refuses the collection (`NOT_FOUND`, `FORBIDDEN`). The
  server decides what a board can read with the collection's `read` policy.

The collection name, the `where` and `orderBy` fields and string values are kept by pointer, as topic
names are.

### More query terms

```cpp
line.collection("readings")
    .where("room", "lab")
    .where("value", SuperLineOp::Gt, 20)
    .orElse()
    .where("room", SuperLineOp::Like, "roof%")
    .whereNotNull("value")
    .orderBy("value", true)
    .limit(10)
    .subscribe(onRow);
```

| Term | Keeps rows whose field |
| --- | --- |
| `where(field, SuperLineOp::Neq, value)` | doesn't equal the value. A row without the field matches. |
| `where(field, SuperLineOp::Lt, value)`, `Lte`, `Gt`, `Gte` | is below or above the value. A string is compared with a string, by code point, and a number with a number. Any other pair doesn't match. |
| `where(field, SuperLineOp::Like, pattern)` | is a string that matches the pattern: `%` is any run of characters and `_` is one. |
| `where(field, SuperLineOp::Ilike, pattern)` | matches the pattern whatever the case of its ASCII letters. |
| `where(field, SuperLineOp::Has, value)` | is an array that holds the value. |
| `whereNull(field)` | is null. A row without the field doesn't match. |
| `whereNot(...)`, `whereNotIn(...)`, `whereNotNull(field)` | fails the same term written without `Not`. |

- `orElse()` starts another set of terms. A row matches when every term of any one set holds, so the
  example reads "lab above 20, or a roof room with a value".
- `orderBy(field, descending)` orders the snapshot. A second call orders rows the first leaves equal.
  Live changes arrive as they happen, in no order.
- A term its operator can't take, such as `Like` with a number, makes `subscribe` return `false`.
- The server evaluates `Ilike` for every letter and the board only for ASCII letters. Use `Ilike`
  patterns with ASCII letters, or a live change can be reported as a `Remove` when the row still matches.
- The server counts a character outside the Basic Multilingual Plane, such as an emoji, as two for `_`.
  The board does the same.

### Write rows

```cpp
void onWritten(const SuperLineResult& result) {
  if (!result.ok) Serial.printf("write failed: %s\n", result.error.code);
}

JsonDocument reading;
reading["id"] = "desk";
reading["room"] = "lab";
reading["value"] = 21.5;

line.collection("readings").insert(reading, onWritten);
line.collection("readings").update(reading, onWritten);
line.collection("readings").remove("desk", onWritten);
```

- `insert` and `update` take the whole row. Its key has to be a string, in the field named `"id"`
  unless `key(field)` names another; without it the call returns `false` and nothing is sent.
- The callback is optional. It's called once with `ok`, or with the error: `FORBIDDEN` when the
  collection's `write` policy refuses, `VALIDATION` when the row doesn't fit the collection's schema.
- A write behaves like a request: made while the connection is down it waits for the next open, it
  times out after 30 seconds unless you pass another time, and it takes one place in the pending table.
- A write you subscribed to comes back as an `Upsert` or a `Remove`, like anyone else's.

A batch applies several writes together or not at all, across collections, in the order you add them:

```cpp
SuperLineBatch batch = line.batch();
batch.insert("readings", reading);
batch.remove("alerts", "desk-offline");
batch.send(onWritten);
```

Each row is copied into the batch, so it can change afterwards. `insert` and `update` take the key field
as a third argument when it isn't `"id"`. The whole batch has to fit in `SUPERLINE_MAX_OUTBOUND`, or it
fails with `BAD_REQUEST`.

## Payloads

Every payload is an ArduinoJson `JsonVariantConst` that points into a document the library owns. It's valid
until your callback returns. To keep a value, copy it:

```cpp
JsonDocument lastTick;

void keepTick(JsonVariantConst data) {
  lastTick.set(data);
}
```

## Limits

The limits are compile-time settings. Define a setting as a build flag to change it, for example
`-D SUPERLINE_MAX_INBOUND=4096`.

| Setting | Default | Limit |
| --- | --- | --- |
| `SUPERLINE_MAX_INBOUND` | 16384 | Largest frame the library accepts, and largest row of a snapshot, in bytes. |
| `SUPERLINE_MAX_OUTBOUND` | 16384 | Largest request or write frame the library sends, in bytes. |
| `SUPERLINE_MAX_PENDING` | 8 | Requests and writes waiting for an answer. |
| `SUPERLINE_MAX_TOPICS` | 16 | Subscribed topics. |
| `SUPERLINE_MAX_EVENTS` | 16 | Event names with a handler. |
| `SUPERLINE_MAX_HANDLERS` | 16 | Server requests with a handler. |
| `SUPERLINE_MAX_ROW_SUBS` | 4 | Subscribed row collections. |
| `SUPERLINE_MAX_TERMS` | 8 | `where` terms of every kind in one row subscription. |
| `SUPERLINE_MAX_ORDER` | 2 | `orderBy` fields in one row subscription. |
| `SUPERLINE_MAX_RACED` | 8 | Changes kept while a row subscription waits for its snapshot. One more reconnects. |
| `SUPERLINE_KEEPALIVE_MS` | 25000 | Time between keepalives, in milliseconds. |
| `SUPERLINE_STALL_MS` | 5000 | How long a frame that has started may bring no byte before the connection is dropped. |

A frame above the inbound limit is skipped and the connection stays open. If it was the answer to a
request, that request fails with `TIMEOUT`. A message of the other kind than the encoding's (binary under
JSON, text under MessagePack) is skipped too.

## Memory

These figures were measured on an ESP32-WROOM-32 with 4 MB of flash and no PSRAM, running the `Basic`
example.

| What | Cost |
| --- | --- |
| Wi-Fi, connected | About 53 KB of heap. |
| An open `ws://` connection | About 2.4 KB of heap. |
| An open `wss://` connection | About 37 KB of heap, and about 55 KB at the peak of the TLS handshake. |
| `Basic` over `ws://` | 74% of the default 1.31 MB app partition. |
| `Basic` over `wss://` | 86% of the default 1.31 MB app partition. |

An inbound frame is never held whole. It's parsed as it's read from the connection, so the heap in use
is the parsed ArduinoJson document, plus the bytes still waiting in the network stack. A snapshot is
parsed one row at a time. MessagePack makes frames smaller on the wire; it lowers the heap in use only
where those waiting bytes are most of it, as in a snapshot:

| Measured | JSON | MessagePack |
| --- | --- | --- |
| 20 requests with a three-field input, bytes sent | 1781 | 1290 |
| Their 20 answers, bytes received | 571 | 300 |
| A 20-row snapshot, bytes received | 918 | 769 |
| Heap in use while a 100-row snapshot is handled | 4.2 KB | 2.9 KB |
| Heap in use while an answer with an 8000-byte string is handled | 7.0 KB | 7.4 KB |

The byte counts include the WebSocket framing. Both encodings are always linked; MessagePack adds about
3 KB of flash.

## Examples

- `Basic`: `ws://`, a request, a topic, and an event, printed on serial. Define `SUPERLINE_SECURE` to
  connect over `wss://` on ESP32.
- `ApiKey`: `wss://` with an API key on ESP32, and a reading sent every minute.
- `Rows`: a row collection's snapshot and live changes, printed on serial.
- `Control`: an API key, MessagePack, a report every ten seconds, two topics, an event that switches the
  LED, and a row collection, over `wss://` on ESP32. It is the board half of the `arduino-control`
  example server in the super-line repository.
- `EPaper`: draws a topic's text on a 7.5" e-paper panel (800×480, GDEY075T7) on a Waveshare e-Paper
  ESP32 Driver Board. The sketch needs the GxEPD2 library, which is GPL-3.0; SuperLine doesn't depend
  on it.
- `ControlEPaper`: `Control` with that panel as its screen. The headline, the tick count, the LED, the
  rows and the board's last report each have their own part of the screen, only the part that changed
  is redrawn, and an event from the server picks one of three layouts. Needs GxEPD2 too.

## License

MIT.
