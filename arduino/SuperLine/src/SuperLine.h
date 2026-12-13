#pragma once

#include <Arduino.h>
#include <ArduinoJson.h>
#include <Client.h>

#include "SuperLineSocket.h"

#define SUPERLINE_VERSION "0.1.0"

#ifndef SUPERLINE_KEEPALIVE_MS
#define SUPERLINE_KEEPALIVE_MS 25000UL
#endif

// SUPERLINE_MAX_INBOUND (SuperLineSocket.h) is the largest frame the library reads, and the largest row
// of a snapshot. A larger one is passed over and the connection is kept.

// The largest frame the library sends. A request above it fails with BAD_REQUEST and is never sent.
#ifndef SUPERLINE_MAX_OUTBOUND
#define SUPERLINE_MAX_OUTBOUND 16384
#endif

// How many requests can wait for their answer at once.
#ifndef SUPERLINE_MAX_PENDING
#define SUPERLINE_MAX_PENDING 8
#endif

// How many topics can be subscribed at once, and how many event names can have a handler.
#ifndef SUPERLINE_MAX_TOPICS
#define SUPERLINE_MAX_TOPICS 16
#endif

#ifndef SUPERLINE_MAX_EVENTS
#define SUPERLINE_MAX_EVENTS 16
#endif

// How many requests from the server can have a handler.
#ifndef SUPERLINE_MAX_HANDLERS
#define SUPERLINE_MAX_HANDLERS 16
#endif

// How many row collections can be subscribed at once, and how many where() terms one subscription takes.
#ifndef SUPERLINE_MAX_ROW_SUBS
#define SUPERLINE_MAX_ROW_SUBS 4
#endif

#ifndef SUPERLINE_MAX_TERMS
#define SUPERLINE_MAX_TERMS 4
#endif

// How many changes are kept while a subscription waits for its snapshot. One more redials.
#ifndef SUPERLINE_MAX_RACED
#define SUPERLINE_MAX_RACED 8
#endif

#define SUPERLINE_ROWS_TIMEOUT_MS 30000UL

enum class SuperLineState : uint8_t {
  Idle,        // begin() not called, or end() called
  Connecting,  // dialing, or waiting before the next dial
  Open,        // frames flow
  Refused      // the server refused the credential; nothing is retried until begin() is called again
};

struct SuperLineError {
  const char* code;     // "TIMEOUT", "DISCONNECTED", "NOT_FOUND", "VALIDATION", ...; "" when the request succeeded
  const char* message;  // may be empty
  JsonVariantConst data;
};

// What a request callback receives. Valid only until the callback returns.
struct SuperLineResult {
  bool ok;
  JsonVariantConst data;  // the response when ok
  SuperLineError error;   // filled when !ok
};

typedef void (*SuperLineStateFn)(SuperLineState state);
typedef void (*SuperLineResultFn)(const SuperLineResult& result);
typedef void (*SuperLineDataFn)(JsonVariantConst data);  // data is valid only until the callback returns
typedef void (*SuperLineErrorFn)(const SuperLineError& error);
// A request from the server. `call` names it in reply() and fail(); input is valid only until the callback returns.
typedef void (*SuperLineCallFn)(uint32_t call, JsonVariantConst input);

enum class SuperLineRowEvent : uint8_t {
  Snapshot,  // one row of the snapshot
  Ready,     // the snapshot is complete; id and data are empty
  Upsert,    // a row was added or changed
  Remove     // a row was deleted or no longer matches the where() terms; data is empty
};

// What a row callback receives. Valid only until the callback returns.
struct SuperLineRow {
  SuperLineRowEvent event;
  const char* id;
  JsonVariantConst data;
};

typedef void (*SuperLineRowFn)(const SuperLineRow& row);

class SuperLine;

struct SuperLineTerm {
  enum class Kind : uint8_t { Text, Whole, Real, Flag, OneOf };
  const char* field;
  Kind kind;
  union {
    const char* text;
    struct {
      const char* const* texts;
      uint8_t count;
    } oneOf;
    long whole;
    double real;
    bool flag;
  };
};

// Built by SuperLine::collection(). Read-only: the library holds no rows, it hands each one to fn.
class SuperLineQuery {
 public:
  // Rows whose field equals the value; several terms must all hold. A field may be a dot path ("a.b").
  SuperLineQuery& where(const char* field, const char* value);
  SuperLineQuery& where(const char* field, int value) { return where(field, (long)value); }
  SuperLineQuery& where(const char* field, long value);
  SuperLineQuery& where(const char* field, double value);
  SuperLineQuery& where(const char* field, bool value);
  // Rows whose field equals one of the strings. The array is kept by pointer.
  SuperLineQuery& whereIn(const char* field, const char* const* values, uint8_t count);
  template <size_t N>
  SuperLineQuery& whereIn(const char* field, const char* const (&values)[N]) { return whereIn(field, values, (uint8_t)N); }
  // Bounds the snapshot only: live changes are not limited.
  SuperLineQuery& limit(uint32_t rows) { rowLimit = rows; return *this; }
  // The field that holds a row's key, "id" unless set.
  SuperLineQuery& key(const char* field) { keyField = field; return *this; }

  // One subscription per collection: a second call replaces the first. fn gets the snapshot row by
  // row, then Ready, then every live change; after a reconnect the snapshot comes again. Returns
  // false when the table is full or there are too many terms. onRefused is called when the server
  // refuses the collection or does not answer in 30 s; the collection is then no longer subscribed.
  // The snapshot is read row by row, so it may be of any size; one row must fit in SUPERLINE_MAX_INBOUND.
  bool subscribe(SuperLineRowFn fn, SuperLineErrorFn onRefused = nullptr);
  void unsubscribe();

 private:
  friend class SuperLine;
  SuperLineQuery(SuperLine& line, const char* name) : line(line), name(name) {}
  SuperLineQuery& add(SuperLineTerm term);

  SuperLine& line;
  const char* name;
  const char* keyField = "id";
  uint32_t rowLimit = 0;
  SuperLineTerm terms[SUPERLINE_MAX_TERMS];
  uint8_t termCount = 0;
  bool tooMany = false;
};

class SuperLine {
 public:
  // The library never owns the network: pass a WiFiClient for ws://, a NetworkClientSecure for wss://.
  explicit SuperLine(Client& client, SuperLineClock clock = millis);
  ~SuperLine();

  // Who to connect as. Call before begin(). Strings are kept by pointer: they must outlive the object.
  void role(const char* role) { roleName = role; }
  void apiKey(const char* key) { credentialName = "apiKey"; credential = key; }
  void token(const char* token) { credentialName = "token"; credential = token; }
  void jwt(const char* jwt) { credentialName = "jwt"; credential = jwt; }

  // Speak MessagePack instead of JSON. Call before begin(). The server must list a MessagePack
  // serializer under this name in its `serializers` option; the sketch's code does not change.
  void msgpack(const char* name = "msgpack") { encodingName = name; }

  void begin(const char* host, uint16_t port, const char* path = "/");
  void end();
  // Call every pass of loop(); everything happens in here. It returns at once when nothing has arrived.
  // A frame that has started is read to its end here, for as long as its bytes take to arrive.
  void loop();

  SuperLineState state() const { return current; }
  bool connected() const { return current == SuperLineState::Open; }
  void onState(SuperLineStateFn fn) { stateFn = fn; }
  // The values the server keeps for this connection (its `env`). fn is called from loop() when the
  // connection opens and whenever the server changes them; data is null when the role has none.
  void onEnv(SuperLineDataFn fn) { envFn = fn; }

  // Requests. fn is called once, from loop(), with the answer or an error. Returns false (and never
  // calls fn) when the pending table is full. Made while not Open, a request waits and is sent on the
  // next open. timeoutMs counts from this call; 0 waits forever.
  bool request(const char* method, SuperLineResultFn fn, uint32_t timeoutMs = 30000);
  bool request(const char* method, JsonVariantConst input, SuperLineResultFn fn, uint32_t timeoutMs = 30000);

  // Topics and events. One handler per name: a second call for a name replaces its handlers. Names are
  // kept by pointer. Both return false when their table is full. A topic stays subscribed across
  // reconnects until unsubscribe(); nothing published while the connection was down is delivered.
  // onRefused is called when the server refuses the topic (NOT_FOUND, FORBIDDEN); the topic is then
  // no longer subscribed.
  bool subscribe(const char* topic, SuperLineDataFn fn, SuperLineErrorFn onRefused = nullptr);
  void unsubscribe(const char* topic);
  bool on(const char* event, SuperLineDataFn fn);
  void off(const char* event);

  // Requests the server makes to this board. One handler per name; false when the table is full. The
  // handler answers with reply() or fail(), at once or from a later pass of loop(): keep `call` until
  // then. The server stops waiting after its own timeout. A request with no handler is answered
  // NOT_FOUND. reply() and fail() return false when the connection is not open or has reopened since
  // the request arrived.
  bool handle(const char* method, SuperLineCallFn fn);
  bool reply(uint32_t call);  // answers null
  bool reply(uint32_t call, JsonVariantConst output);
  bool fail(uint32_t call, const char* code, const char* message = "");

  // Row collections, read-only: line.collection("readings").where("room", "a").limit(20).subscribe(fn).
  // The name and the where() fields and strings are kept by pointer.
  SuperLineQuery collection(const char* name) { return SuperLineQuery(*this, name); }

 private:
  friend class SuperLineQuery;
  void setState(SuperLineState next);
  void dial();
  void retryLater();
  void handleFrame();
  void pump();

  struct Pending {
    bool used = false;
    bool sent = false;
    uint32_t id = 0;
    SuperLineResultFn fn = nullptr;
    unsigned long started = 0;
    uint32_t timeout = 0;
    char* frame = nullptr;          // the serialized request, kept until it is sent
    size_t length = 0;
    const char* failure = nullptr;  // an error code the next loop() hands to fn
  };

  bool enqueue(const char* method, const JsonVariantConst* input, SuperLineResultFn fn, uint32_t timeoutMs);
  void send(Pending& request);
  void sendWaiting();
  void failSent(const char* code);
  void settle();
  static void release(Pending& request);

  struct Topic {
    const char* name = nullptr;
    SuperLineDataFn fn = nullptr;
    SuperLineErrorFn refused = nullptr;
    uint32_t id = 0;  // the id of the last sub frame, which the server's answer carries
  };

  struct Event {
    const char* name = nullptr;
    SuperLineDataFn fn = nullptr;
  };

  struct Handler {
    const char* name = nullptr;
    SuperLineCallFn fn = nullptr;
  };

  struct RowSub {
    const char* name = nullptr;
    const char* key = nullptr;
    SuperLineRowFn fn = nullptr;
    SuperLineErrorFn refused = nullptr;
    SuperLineTerm terms[SUPERLINE_MAX_TERMS];
    uint8_t termCount = 0;
    uint32_t limit = 0;
    uint32_t s = 0;             // the subscription id, the same across reconnects
    uint32_t id = 0;            // the id of the last csub frame
    bool waiting = false;       // csub sent, snapshot not here yet
    unsigned long started = 0;  // when that csub was sent
  };

  // A change that arrived before its subscription's snapshot.
  struct Raced {
    JsonDocument* change = nullptr;
    uint32_t s = 0;
  };

  bool subscribeRows(const SuperLineQuery& query, SuperLineRowFn fn, SuperLineErrorFn onRefused);
  void unsubscribeRows(const char* name);
  RowSub* findRows(const char* name);
  void sendCsub(RowSub& sub);
  void sendCuns(const RowSub& sub);
  void deliverChange(RowSub& sub, JsonVariantConst frame);
  void streamSnapshot(RowSub& sub, const char* rest, size_t restLength, uint32_t count);
  void deliverRow(RowSub& sub, JsonVariantConst row);
  void finishSnapshot(RowSub& sub);
  void refuseRows(RowSub& sub, const SuperLineError& error);
  void dropRaced(uint32_t s);
  void forgetRows();

  uint32_t takeId();
  bool sendFrame(const JsonDocument& frame);
  bool sendType(const char* type);
  size_t measure(JsonVariantConst value) const;
  size_t write(JsonVariantConst value, char* to, size_t room) const;
  void sendSub(Topic& topic);
  Topic* findTopic(const char* name);
  Event* findEvent(const char* name);
  bool answer(uint32_t call, JsonDocument& frame);

  SuperLineSocket socket;
  SuperLineClock clock;
  SuperLineState current = SuperLineState::Idle;
  SuperLineStateFn stateFn = nullptr;
  SuperLineDataFn envFn = nullptr;

  const char* host = nullptr;
  uint16_t port = 0;
  const char* path = nullptr;
  const char* roleName = nullptr;
  const char* credentialName = nullptr;
  const char* credential = nullptr;
  const char* encodingName = nullptr;  // set: frames are MessagePack in binary messages

  bool dialing = false;      // a socket exists; false while waiting before the next dial
  uint8_t attempt = 0;
  unsigned long since = 0;   // when the wait, the dial or the last keepalive ping started
  unsigned long wait = 0;
  bool heard = false;        // a frame arrived since the last keepalive ping

  Pending pending[SUPERLINE_MAX_PENDING];
  uint32_t nextId = 1;
  Topic topics[SUPERLINE_MAX_TOPICS];
  Event events[SUPERLINE_MAX_EVENTS];
  Handler handlers[SUPERLINE_MAX_HANDLERS];
  uint32_t opened = 0;  // how many times the connection opened; a call's number carries its low bits
  RowSub rows[SUPERLINE_MAX_ROW_SUBS];
  Raced raced[SUPERLINE_MAX_RACED];
  uint32_t nextRows = 1;
};
