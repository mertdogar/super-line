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
#define SUPERLINE_MAX_TERMS 8
#endif

#ifndef SUPERLINE_MAX_ORDER
#define SUPERLINE_MAX_ORDER 2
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
// Where replyBase64() gets its bytes: writes up to `most` of the next ones to `to` and returns how many.
typedef size_t (*SuperLineSourceFn)(uint8_t* to, size_t most, void* context);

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

enum class SuperLineOp : uint8_t { Eq, Neq, Lt, Lte, Gt, Gte, Like, Ilike, Has, In };

struct SuperLineTerm {
  enum class Kind : uint8_t { Text, Whole, Real, Flag, Null, OneOf };
  const char* field;
  Kind kind;
  SuperLineOp op = SuperLineOp::Eq;
  bool negated = false;
  uint8_t set = 0;  // terms of one set must all hold; a row matches when any set does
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

struct SuperLineOrder {
  const char* field;
  bool descending;
};

// Built by SuperLine::collection(). The library holds no rows: a subscription hands each one to fn.
class SuperLineQuery {
 public:
  // Rows whose field equals the value; several terms must all hold. A field may be a dot path ("a.b").
  SuperLineQuery& where(const char* field, const char* value) { return where(field, SuperLineOp::Eq, value); }
  SuperLineQuery& where(const char* field, int value) { return where(field, SuperLineOp::Eq, (long)value); }
  SuperLineQuery& where(const char* field, long value) { return where(field, SuperLineOp::Eq, value); }
  SuperLineQuery& where(const char* field, double value) { return where(field, SuperLineOp::Eq, value); }
  SuperLineQuery& where(const char* field, bool value) { return where(field, SuperLineOp::Eq, value); }
  // The same with a comparison. Lt, Lte, Gt and Gte hold for a string against a string (by code point) and a
  // number against a number. Like and Ilike take a string pattern: % is any run of characters, _ is one, and
  // Ilike ignores the case of ASCII letters only. Has holds when the field is an array with that value in it.
  // A term the operator cannot take (Like with a number, Lt with a bool) makes subscribe() return false.
  SuperLineQuery& where(const char* field, SuperLineOp op, const char* value);
  SuperLineQuery& where(const char* field, SuperLineOp op, int value) { return where(field, op, (long)value); }
  SuperLineQuery& where(const char* field, SuperLineOp op, long value);
  SuperLineQuery& where(const char* field, SuperLineOp op, double value);
  SuperLineQuery& where(const char* field, SuperLineOp op, bool value);
  // Rows whose field is null. A row without the field does not match.
  SuperLineQuery& whereNull(const char* field);
  // Rows whose field equals one of the strings. The array is kept by pointer.
  SuperLineQuery& whereIn(const char* field, const char* const* values, uint8_t count);
  template <size_t N>
  SuperLineQuery& whereIn(const char* field, const char* const (&values)[N]) { return whereIn(field, values, (uint8_t)N); }
  // The opposite of where(), whereNull() and whereIn() with the same arguments.
  template <typename... Args>
  SuperLineQuery& whereNot(Args... args) { return where(args...).negate(); }
  SuperLineQuery& whereNotNull(const char* field) { return whereNull(field).negate(); }
  template <typename... Args>
  SuperLineQuery& whereNotIn(Args&&... args) { return whereIn(args...).negate(); }
  // Starts another set of terms. A row matches when every term of any one set holds:
  // where("room", "a").where("value", SuperLineOp::Gt, 5).orElse().where("room", "b")
  SuperLineQuery& orElse();
  // The order of the snapshot, by up to SUPERLINE_MAX_ORDER fields. Live changes come as they happen.
  SuperLineQuery& orderBy(const char* field, bool descending = false);
  // limit() and offset() bound the snapshot only: live changes are not limited.
  SuperLineQuery& limit(uint32_t rows) { rowLimit = rows; return *this; }
  SuperLineQuery& offset(uint32_t rows) { rowOffset = rows; return *this; }
  // The field that holds a row's key, "id" unless set.
  SuperLineQuery& key(const char* field) { keyField = field; return *this; }

  // One subscription per collection: a second call replaces the first. fn gets the snapshot row by
  // row, then Ready, then every live change; after a reconnect the snapshot comes again. Returns
  // false when the table is full, there are too many terms or a term is not valid. onRefused is called
  // when the server refuses the collection or does not answer in 30 s; the collection is then no longer
  // subscribed. The snapshot is read row by row, so it may be of any size; one row must fit in
  // SUPERLINE_MAX_INBOUND.
  bool subscribe(SuperLineRowFn fn, SuperLineErrorFn onRefused = nullptr);
  void unsubscribe();

  // Writes. The row is the whole row and holds its key as a string; the server checks it against the
  // collection's schema and write policy. fn, when given, is called once from loop() with ok or the
  // error. They wait, time out and fail like request(), and return false when the pending table is full
  // or the row has no string key.
  bool insert(JsonVariantConst row, SuperLineResultFn fn = nullptr, uint32_t timeoutMs = 30000);
  bool update(JsonVariantConst row, SuperLineResultFn fn = nullptr, uint32_t timeoutMs = 30000);
  bool remove(const char* id, SuperLineResultFn fn = nullptr, uint32_t timeoutMs = 30000);

 private:
  friend class SuperLine;
  SuperLineQuery(SuperLine& line, const char* name) : line(line), name(name) {}
  SuperLineQuery& add(SuperLineTerm term);
  SuperLineQuery& negate();

  SuperLine& line;
  const char* name;
  const char* keyField = "id";
  uint32_t rowLimit = 0;
  uint32_t rowOffset = 0;
  SuperLineTerm terms[SUPERLINE_MAX_TERMS];
  uint8_t termCount = 0;
  uint8_t set = 0;
  SuperLineOrder order[SUPERLINE_MAX_ORDER];
  uint8_t orderCount = 0;
  bool invalid = false;
};

// Several writes the server applies together or not at all, across collections, in the order added:
//   SuperLineBatch batch = line.batch();
//   batch.insert("readings", row); batch.remove("alerts", "a1");
//   batch.send(onDone);
// Each row is copied into the batch. An add returns false when the row has no string key.
class SuperLineBatch {
 public:
  bool insert(const char* collection, JsonVariantConst row, const char* key = "id") { return add("insert", collection, row, key); }
  bool update(const char* collection, JsonVariantConst row, const char* key = "id") { return add("update", collection, row, key); }
  bool remove(const char* collection, const char* id);
  // Like request(): fn, when given, is called once with ok or the error. False when the pending table is
  // full, the batch is empty or an add failed.
  bool send(SuperLineResultFn fn = nullptr, uint32_t timeoutMs = 30000);

 private:
  friend class SuperLine;
  friend class SuperLineQuery;
  explicit SuperLineBatch(SuperLine& line) : line(line) {}
  bool add(const char* op, const char* collection, JsonVariantConst row, const char* key);

  SuperLine& line;
  JsonDocument ops;
  bool invalid = false;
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
  // Answers with `length` bytes as a base64 string, read from `source` and sent as they come: the answer
  // is never held in memory, so it may be larger than the free heap. The answer is the string itself, or
  // { key: string } when key is given (at most 32 characters). The source is called from inside this call
  // until it has given `length` bytes in all, and must not use the SuperLine object. If it returns 0
  // before that, or a write fails, the frame cannot be finished: the connection is dropped and dialed
  // again, and this returns false. It also returns false, with the source never called, when the
  // connection is not open or has reopened since the request arrived.
  bool replyBase64(uint32_t call, const char* key, size_t length, SuperLineSourceFn source, void* context = nullptr);
  // The same from a Stream, a File for example.
  bool replyBase64(uint32_t call, const char* key, Stream& stream, size_t length);

  // Row collections: line.collection("readings").where("room", "a").limit(20).subscribe(fn), and
  // line.collection("readings").insert(row). The name and the where() fields and strings are kept by pointer.
  SuperLineQuery collection(const char* name) { return SuperLineQuery(*this, name); }
  SuperLineBatch batch() { return SuperLineBatch(*this); }

 private:
  friend class SuperLineQuery;
  friend class SuperLineBatch;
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

  bool enqueue(const char* type, const char* method, const char* inputKey, const JsonVariantConst* input, SuperLineResultFn fn, uint32_t timeoutMs);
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
    SuperLineOrder order[SUPERLINE_MAX_ORDER];
    uint8_t orderCount = 0;
    uint32_t limit = 0;
    uint32_t offset = 0;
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
