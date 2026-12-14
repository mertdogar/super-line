#include "SuperLine.h"

#include <new>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

namespace {

size_t encodedLength(const char* value) {
  size_t n = 0;
  for (; *value; value++) n += isalnum((unsigned char)*value) || strchr("-_.~", *value) ? 1 : 3;
  return n;
}

char* encode(char* out, const char* value) {
  static const char hex[] = "0123456789ABCDEF";
  for (; *value; value++) {
    unsigned char c = (unsigned char)*value;
    if (isalnum(c) || strchr("-_.~", c)) {
      *out++ = (char)c;
    } else {
      *out++ = '%';
      *out++ = hex[c >> 4];
      *out++ = hex[c & 15];
    }
  }
  return out;
}

char* param(char* out, char separator, const char* name, const char* value) {
  *out++ = separator;
  size_t n = strlen(name);
  memcpy(out, name, n);
  out += n;
  *out++ = '=';
  return encode(out, value);
}

// What ArduinoJson parses from: first the bytes already taken from the message, then the socket. It
// stops after `budget` bytes, which is how a frame or a row above the limit fails to parse.
struct FrameReader {
  SuperLineSocket& socket;
  const char* replay;
  size_t replayLeft;
  size_t budget;

  int read() {
    char c;
    return readBytes(&c, 1) == 1 ? (uint8_t)c : -1;
  }

  size_t readBytes(char* to, size_t length) {
    if (length > budget) length = budget;
    size_t at = 0;
    for (; at < length && replayLeft; replayLeft--) to[at++] = *replay++;
    if (at < length) at += socket.readBytes(to + at, length - at);
    budget -= at;
    return at;
  }
};

// The start of a row snapshot as the server writes it: {"t":"res","i":N,"d":[ in JSON, the same map in
// MessagePack. Returns how many bytes it takes, 0 for anything else. `count` is the number of rows in
// MessagePack; JSON does not say.
size_t snapshotStart(const char* data, size_t length, bool packed, uint32_t& id, uint32_t& count) {
  const uint8_t* p = (const uint8_t*)data;
  size_t at = 0;
  auto literal = [&](const char* text) {
    size_t n = strlen(text);
    if (at + n > length || memcmp(p + at, text, n) != 0) return false;
    at += n;
    return true;
  };
  auto bigEndian = [&](size_t bytes, uint32_t& out) {
    if (at + bytes > length) return false;
    out = 0;
    while (bytes--) out = (out << 8) | p[at++];
    return true;
  };
  if (!packed) {
    if (!literal("{\"t\":\"res\",\"i\":")) return 0;
    size_t digits = at;
    for (id = 0; at < length && p[at] >= '0' && p[at] <= '9' && at - digits < 10; at++) id = id * 10 + (p[at] - '0');
    return at > digits && literal(",\"d\":[") ? at : 0;
  }
  if (!literal("\x83\xA1t\xA3res\xA1i") || at >= length) return 0;
  uint8_t tag = p[at++];
  if (tag < 0x80) id = tag;
  else if (tag < 0xCC || tag > 0xCE || !bigEndian((size_t)1 << (tag - 0xCC), id)) return 0;
  if (!literal("\xA1" "d") || at >= length) return 0;
  tag = p[at++];
  if ((tag & 0xF0) == 0x90) count = tag & 0x0F;
  else if ((tag != 0xDC && tag != 0xDD) || !bigEndian(tag == 0xDC ? 2 : 4, count)) return 0;
  return at;
}

JsonVariantConst fieldOf(JsonVariantConst row, const char* path) {
  for (;;) {
    const char* dot = strchr(path, '.');
    if (!dot) return row[path];
    row = row[JsonString(path, (size_t)(dot - path))];
    path = dot + 1;
  }
}

bool isContinuation(char byte) { return ((uint8_t)byte & 0xC0) == 0x80; }

// SQL LIKE as the server evaluates it. `half` is set when the text stands in the middle of a four-byte
// character: the server counts such a character as two, so one _ takes half of it.
bool likeMatch(const char* pattern, const char* text, bool half, bool fold) {
  auto step = [&text, &half]() {
    if (!half && (uint8_t)*text >= 0xF0) {
      half = true;
      return;
    }
    half = false;
    text++;
    while (isContinuation(*text)) text++;
  };
  for (;;) {
    if (*pattern == '%') {
      while (*pattern == '%') pattern++;
      if (!*pattern) return true;
      for (;;) {
        if (likeMatch(pattern, text, half, fold)) return true;
        if (!*text) return false;
        step();
      }
    }
    if (!*pattern) return !*text;
    if (!*text) return false;
    if (*pattern == '_') {
      pattern++;
      step();
      continue;
    }
    if (half) return false;
    do {
      char a = *pattern++;
      char b = *text++;
      if (fold && a >= 'A' && a <= 'Z') a += 32;
      if (fold && b >= 'A' && b <= 'Z') b += 32;
      if (a != b) return false;
    } while (isContinuation(*pattern));
    if (isContinuation(*text)) return false;
  }
}

bool same(const SuperLineTerm& term, JsonVariantConst value) {
  switch (term.kind) {
    case SuperLineTerm::Kind::Text: return value.is<const char*>() && strcmp(value.as<const char*>(), term.text) == 0;
    case SuperLineTerm::Kind::Whole: return value.is<double>() && value.as<double>() == (double)term.whole;
    case SuperLineTerm::Kind::Real: return value.is<double>() && value.as<double>() == term.real;
    case SuperLineTerm::Kind::Flag: return value.is<bool>() && value.as<bool>() == term.flag;
    case SuperLineTerm::Kind::Null: return !value.isUnbound() && value.isNull();
    case SuperLineTerm::Kind::OneOf: break;
  }
  return false;
}

// Below zero, zero or above; false when the two are not both strings or both numbers.
bool compare(const SuperLineTerm& term, JsonVariantConst value, int& order) {
  if (term.kind == SuperLineTerm::Kind::Text && value.is<const char*>()) {
    order = strcmp(value.as<const char*>(), term.text);  // byte order of UTF-8 is code point order
    return true;
  }
  bool whole = term.kind == SuperLineTerm::Kind::Whole;
  if ((whole || term.kind == SuperLineTerm::Kind::Real) && value.is<double>()) {
    double a = value.as<double>();
    double b = whole ? (double)term.whole : term.real;
    order = a < b ? -1 : a > b ? 1 : 0;
    return true;
  }
  return false;
}

bool holdsPlain(const SuperLineTerm& term, JsonVariantConst value) {
  int order = 0;
  switch (term.op) {
    case SuperLineOp::Eq: return same(term, value);
    case SuperLineOp::Neq: return !same(term, value);
    case SuperLineOp::Lt: return compare(term, value, order) && order < 0;
    case SuperLineOp::Lte: return compare(term, value, order) && order <= 0;
    case SuperLineOp::Gt: return compare(term, value, order) && order > 0;
    case SuperLineOp::Gte: return compare(term, value, order) && order >= 0;
    case SuperLineOp::Like:
    case SuperLineOp::Ilike:
      return value.is<const char*>() && likeMatch(term.text, value.as<const char*>(), false, term.op == SuperLineOp::Ilike);
    case SuperLineOp::Has:
      for (JsonVariantConst item : value.as<JsonArrayConst>()) {
        if (same(term, item)) return true;
      }
      return false;
    case SuperLineOp::In:
      for (uint8_t i = 0; value.is<const char*>() && i < term.oneOf.count; i++) {
        if (strcmp(value.as<const char*>(), term.oneOf.texts[i]) == 0) return true;
      }
      return false;
  }
  return false;
}

bool holds(const SuperLineTerm& term, JsonVariantConst row) { return holdsPlain(term, fieldOf(row, term.field)) != term.negated; }

// A row matches when every term of any one set holds; no terms at all match every row.
bool matches(const SuperLineTerm* terms, uint8_t count, JsonVariantConst row) {
  if (!count) return true;
  for (uint8_t at = 0; at < count;) {
    uint8_t set = terms[at].set;
    bool all = true;
    for (; at < count && terms[at].set == set; at++) all = all && holds(terms[at], row);
    if (all) return true;
  }
  return false;
}

void writeTerm(JsonObject out, const SuperLineTerm& term) {
  static const char* const names[] = {"eq", "neq", "lt", "lte", "gt", "gte", "like", "ilike", "has", "in"};
  if (term.negated) {
    out["op"] = "not";
    out = out["arg"].to<JsonObject>();
  }
  out["op"] = names[(uint8_t)term.op];
  out["field"] = term.field;
  bool pattern = term.op == SuperLineOp::Like || term.op == SuperLineOp::Ilike;
  switch (term.kind) {
    case SuperLineTerm::Kind::OneOf: {
      JsonArray values = out["values"].to<JsonArray>();
      for (uint8_t i = 0; i < term.oneOf.count; i++) values.add(term.oneOf.texts[i]);
      break;
    }
    case SuperLineTerm::Kind::Text: out[pattern ? "pattern" : "value"] = term.text; break;
    case SuperLineTerm::Kind::Whole: out["value"] = term.whole; break;
    case SuperLineTerm::Kind::Real: out["value"] = term.real; break;
    case SuperLineTerm::Kind::Flag: out["value"] = term.flag; break;
    case SuperLineTerm::Kind::Null: out["value"] = nullptr; break;
  }
}

// The terms from `at` that share a set, as one term or an `and` of them. Returns the index after them.
uint8_t writeSet(JsonObject out, const SuperLineTerm* terms, uint8_t count, uint8_t at) {
  uint8_t end = at;
  while (end < count && terms[end].set == terms[at].set) end++;
  if (end - at == 1) {
    writeTerm(out, terms[at]);
    return end;
  }
  out["op"] = "and";
  JsonArray args = out["args"].to<JsonArray>();
  for (; at < end; at++) writeTerm(args.add<JsonObject>(), terms[at]);
  return end;
}

void writeFilter(JsonObject query, const SuperLineTerm* terms, uint8_t count) {
  if (!count) return;
  JsonObject filter = query["filter"].to<JsonObject>();
  if (terms[count - 1].set == terms[0].set) {
    writeSet(filter, terms, count, 0);
    return;
  }
  filter["op"] = "or";
  JsonArray args = filter["args"].to<JsonArray>();
  for (uint8_t at = 0; at < count;) at = writeSet(args.add<JsonObject>(), terms, count, at);
}

}  // namespace

SuperLine::SuperLine(Client& client, SuperLineClock clock) : socket(client, clock), clock(clock) {}

void SuperLine::setState(SuperLineState next) {
  if (next == current) return;
  current = next;
  if (stateFn) stateFn(next);
}

SuperLine::~SuperLine() {
  for (Pending& request : pending) release(request);
  forgetRows();
}

void SuperLine::begin(const char* dialHost, uint16_t dialPort, const char* dialPath) {
  socket.close();
  failSent("DISCONNECTED");
  forgetRows();
  host = dialHost;
  port = dialPort;
  path = dialPath;
  attempt = 0;
  dialing = false;
  since = clock();
  wait = 0;
  setState(SuperLineState::Connecting);
}

void SuperLine::end() {
  socket.close();
  failSent("DISCONNECTED");
  forgetRows();
  dialing = false;
  setState(SuperLineState::Idle);
}

void SuperLine::retryLater() {
  unsigned long raw = attempt >= 6 ? 30000UL : 500UL << attempt;
  if (attempt < 255) attempt++;
  wait = raw / 2 + (unsigned long)random((long)(raw / 2 + 1));
  since = clock();
  dialing = false;
  failSent("DISCONNECTED");
  forgetRows();
  setState(SuperLineState::Connecting);
}

void SuperLine::dial() {
  size_t length = strlen(path) + 1;
  if (roleName) length += 6 + encodedLength(roleName);
  if (credential) length += 2 + strlen(credentialName) + encodedLength(credential);
  if (encodingName) length += 10 + encodedLength(encodingName);
  char* target = (char*)malloc(length);
  if (!target) return retryLater();

  char* at = target + strlen(path);
  memcpy(target, path, at - target);
  char separator = strchr(path, '?') ? '&' : '?';
  if (roleName) {
    at = param(at, separator, "role", roleName);
    separator = '&';
  }
  if (credential) {
    at = param(at, separator, credentialName, credential);
    separator = '&';
  }
  if (encodingName) at = param(at, separator, "encoding", encodingName);
  *at = 0;

  bool reached = socket.connect(host, port, target);
  free(target);
  if (!reached) return retryLater();
  dialing = true;
  since = clock();
}

void SuperLine::loop() {
  pump();
  settle();
}

void SuperLine::pump() {
  if (current != SuperLineState::Connecting && current != SuperLineState::Open) return;

  if (!dialing) {
    if (clock() - since < wait) return;
    dial();
    return;
  }

  // A send made outside loop() can find the connection gone; the socket then reports nothing more.
  if (current == SuperLineState::Open && !socket.open()) return retryLater();

  for (uint8_t events = 0; events < 8; events++) {
    SuperLineSocketEvent event = socket.poll();
    if (event == SuperLineSocketEvent::None) break;
    if (event == SuperLineSocketEvent::Closed) {
      if (socket.closeCode() == 4401) {
        dialing = false;
        failSent("UNAUTHORIZED");
        forgetRows();
        return setState(SuperLineState::Refused);
      }
      return retryLater();
    }
    // A message of the other kind than the encoding's is not a frame.
    if (event == (encodingName ? SuperLineSocketEvent::Binary : SuperLineSocketEvent::Text)) {
      heard = true;
      // Open only once the server has spoken: a refused credential is an accepted upgrade followed by a close.
      if (current != SuperLineState::Open) {
        attempt = 0;
        since = clock();
        opened++;
        setState(SuperLineState::Open);
        sendWaiting();
        for (Topic& topic : topics) {
          if (topic.name && socket.open()) sendSub(topic);
        }
        for (RowSub& sub : rows) {
          if (sub.name && socket.open()) sendCsub(sub);
        }
        if (!socket.open()) return;
      }
      handleFrame();
      if (!dialing || !socket.open()) return;
    }
  }

  if (current == SuperLineState::Connecting) {
    if (socket.open() && clock() - since >= SUPERLINE_HANDSHAKE_MS) {
      socket.close();
      retryLater();
    }
    return;
  }

  if (clock() - since >= SUPERLINE_KEEPALIVE_MS) {
    if (!heard || !sendType("ping")) {
      socket.close();
      return retryLater();
    }
    heard = false;
    since = clock();
  }
}

void SuperLine::handleFrame() {
  // A row snapshot is recognized by its first bytes and handed over row by row, never held whole.
  char prefix[32];
  size_t have = socket.readBytes(prefix, sizeof prefix);
  uint32_t snapshotId = 0, count = 0;
  size_t start = snapshotStart(prefix, have, encodingName != nullptr, snapshotId, count);
  for (RowSub& sub : rows) {
    if (start && sub.name && sub.waiting && sub.id == snapshotId) return streamSnapshot(sub, prefix + start, have - start, count);
  }

  FrameReader reader{socket, prefix, have, SUPERLINE_MAX_INBOUND};
  JsonDocument frame;
  if (encodingName ? deserializeMsgPack(frame, reader) : deserializeJson(frame, reader)) return;
  const char* type = frame["t"];
  if (!type) return;
  if (strcmp(type, "ping") == 0) {
    sendType("pong");
    return;
  }

  if (strcmp(type, "env") == 0) {
    if (envFn) envFn(frame["d"]);
    return;
  }
  if (strcmp(type, "pub") == 0) {
    const char* name = frame["c"];
    Topic* topic = name ? findTopic(name) : nullptr;
    if (topic && topic->fn) topic->fn(frame["d"]);
    return;
  }
  if (strcmp(type, "evt") == 0) {
    const char* name = frame["e"];
    Event* event = name ? findEvent(name) : nullptr;
    if (event) event->fn(frame["d"]);
    return;
  }
  if (strcmp(type, "cchg") == 0) {
    const char* name = frame["n"];
    RowSub* sub = name ? findRows(name) : nullptr;
    if (!sub) return;
    if (!sub->waiting) return deliverChange(*sub, frame);
    // The snapshot is not here yet: keep the change and deliver it after the snapshot.
    for (Raced& slot : raced) {
      if (slot.change) continue;
      slot.change = new (std::nothrow) JsonDocument(std::move(frame));
      if (!slot.change) break;
      slot.s = sub->s;
      return;
    }
    socket.close();  // no room: redial, which subscribes again and gets a fresh snapshot
    return;
  }
  if (strcmp(type, "sreq") == 0) {
    // A call's number is the server's id with the connection it arrived on, so an answer kept across
    // a reconnect is not sent to a server that never asked.
    if (!frame["i"].is<uint32_t>() || frame["i"].as<uint32_t>() > 0x00FFFFFFUL) return;
    uint32_t call = (opened << 24) | frame["i"].as<uint32_t>();
    const char* name = frame["m"] | "";
    for (Handler& handler : handlers) {
      if (handler.name && strcmp(handler.name, name) == 0) return handler.fn(call, frame["d"]);
    }
    // Without this answer the server's call would wait for its timeout.
    fail(call, "NOT_FOUND", "No handler");
    return;
  }

  bool answer = strcmp(type, "res") == 0;
  if (!answer && strcmp(type, "err") != 0) return;
  if (!frame["i"].is<uint32_t>()) return;
  uint32_t id = frame["i"];
  for (Pending& request : pending) {
    if (!request.used || !request.sent || request.failure || request.id != id) continue;
    SuperLineResultFn fn = request.fn;
    release(request);
    if (!fn) return;
    SuperLineResult result;
    result.ok = answer;
    if (answer) {
      result.data = frame["d"];
      result.error.code = "";
      result.error.message = "";
    } else {
      result.error.code = frame["code"] | "INTERNAL";
      result.error.message = frame["m"] | "";
      result.error.data = frame["d"];
    }
    fn(result);
    return;
  }

  // Not a request's answer: a row subscription's or a topic's.
  for (RowSub& sub : rows) {
    if (!sub.name || !sub.waiting || sub.id != id) continue;
    if (answer) {
      // A snapshot that did not start the way the server writes it: taken from the parsed frame.
      uint32_t s = sub.s;
      sub.waiting = false;
      for (JsonVariantConst item : frame["d"].as<JsonArrayConst>()) {
        deliverRow(sub, item);
        if (sub.s != s) return;
      }
      return finishSnapshot(sub);
    }
    SuperLineError error;
    error.code = frame["code"] | "INTERNAL";
    error.message = frame["m"] | "";
    error.data = frame["d"];
    return refuseRows(sub, error);
  }
  // A topic's `res` needs nothing; `err` is the server refusing the topic.
  if (answer) return;
  for (Topic& topic : topics) {
    if (!topic.name || topic.id != id) continue;
    SuperLineErrorFn refused = topic.refused;
    topic = Topic();
    if (!refused) return;
    SuperLineError error;
    error.code = frame["code"] | "INTERNAL";
    error.message = frame["m"] | "";
    error.data = frame["d"];
    refused(error);
    return;
  }
}

uint32_t SuperLine::takeId() {
  uint32_t id = nextId;
  nextId = nextId >= 0x3FFFFFFFUL ? 1 : nextId + 1;
  return id;
}

size_t SuperLine::measure(JsonVariantConst value) const {
  return encodingName ? measureMsgPack(value) : measureJson(value);
}

// `room` has one byte more than measure() said: JSON ends its output with a NUL.
size_t SuperLine::write(JsonVariantConst value, char* to, size_t room) const {
  return encodingName ? serializeMsgPack(value, to, room) : serializeJson(value, to, room);
}

bool SuperLine::sendFrame(const JsonDocument& frame) {
  size_t length = measure(frame.as<JsonVariantConst>());
  char* data = (char*)malloc(length + 1);
  if (!data) {
    socket.close();  // out of memory: redial, which subscribes again
    return false;
  }
  write(frame.as<JsonVariantConst>(), data, length + 1);
  bool sent = socket.send(data, length, encodingName != nullptr);
  free(data);
  return sent;
}

bool SuperLine::sendType(const char* type) {
  JsonDocument frame;
  frame["t"] = type;
  return sendFrame(frame);
}

void SuperLine::sendSub(Topic& topic) {
  topic.id = takeId();
  JsonDocument frame;
  frame["t"] = "sub";
  frame["i"] = topic.id;
  frame["c"] = topic.name;
  sendFrame(frame);
}

SuperLine::RowSub* SuperLine::findRows(const char* name) {
  for (RowSub& sub : rows) {
    if (sub.name && strcmp(sub.name, name) == 0) return &sub;
  }
  return nullptr;
}

void SuperLine::sendCsub(RowSub& sub) {
  sub.id = takeId();
  sub.waiting = true;
  sub.started = clock();
  JsonDocument frame;
  frame["t"] = "csub";
  frame["i"] = sub.id;
  frame["n"] = sub.name;
  frame["s"] = sub.s;
  JsonObject query = frame["q"].to<JsonObject>();
  writeFilter(query, sub.terms, sub.termCount);
  for (uint8_t i = 0; i < sub.orderCount; i++) {
    JsonObject by = query["orderBy"].add<JsonObject>();
    by["field"] = sub.order[i].field;
    by["dir"] = sub.order[i].descending ? "desc" : "asc";
  }
  if (sub.limit) query["limit"] = sub.limit;
  if (sub.offset) query["offset"] = sub.offset;
  sendFrame(frame);
}

void SuperLine::sendCuns(const RowSub& sub) {
  if (current != SuperLineState::Open || !socket.open()) return;
  JsonDocument frame;
  frame["t"] = "cuns";
  frame["n"] = sub.name;
  frame["s"] = sub.s;
  sendFrame(frame);
}

void SuperLine::dropRaced(uint32_t s) {
  for (Raced& slot : raced) {
    if (!slot.change || (s && slot.s != s)) continue;
    delete slot.change;
    slot = Raced();
  }
}

// The connection is gone: nothing is waiting, and every subscription is sent again on the next open.
void SuperLine::forgetRows() {
  dropRaced(0);
  for (RowSub& sub : rows) sub.waiting = false;
}

bool SuperLine::subscribeRows(const SuperLineQuery& query, SuperLineRowFn fn, SuperLineErrorFn onRefused) {
  if (query.invalid) return false;
  unsubscribeRows(query.name);
  for (RowSub& sub : rows) {
    if (sub.name) continue;
    sub.name = query.name;
    sub.key = query.keyField;
    sub.fn = fn;
    sub.refused = onRefused;
    memcpy(sub.terms, query.terms, sizeof sub.terms);
    sub.termCount = query.termCount;
    memcpy(sub.order, query.order, sizeof sub.order);
    sub.orderCount = query.orderCount;
    sub.limit = query.rowLimit;
    sub.offset = query.rowOffset;
    sub.s = nextRows++;
    if (current == SuperLineState::Open && socket.open()) sendCsub(sub);
    return true;
  }
  return false;
}

void SuperLine::unsubscribeRows(const char* name) {
  RowSub* sub = findRows(name);
  if (!sub) return;
  sendCuns(*sub);
  dropRaced(sub->s);
  *sub = RowSub();
}

void SuperLine::refuseRows(RowSub& sub, const SuperLineError& error) {
  SuperLineErrorFn refused = sub.refused;
  dropRaced(sub.s);
  sub = RowSub();
  if (refused) refused(error);
}

void SuperLine::deliverChange(RowSub& sub, JsonVariantConst frame) {
  SuperLineRow row;
  row.id = frame["id"];
  if (!row.id || !sub.fn) return;
  JsonVariantConst data = frame["d"];
  bool kept = data.is<JsonObjectConst>() && matches(sub.terms, sub.termCount, data);
  row.event = kept ? SuperLineRowEvent::Upsert : SuperLineRowEvent::Remove;
  if (kept) row.data = data;
  sub.fn(row);
}

void SuperLine::deliverRow(RowSub& sub, JsonVariantConst item) {
  SuperLineRow row;
  row.event = SuperLineRowEvent::Snapshot;
  row.id = item[sub.key];
  row.data = item;
  if (row.id && sub.fn) sub.fn(row);
}

// Reads the rows of a snapshot from the socket one at a time. `rest` is what was already taken from the
// message after the start of the array. A callback may unsubscribe or subscribe again; the slot then
// holds another s and delivery stops.
void SuperLine::streamSnapshot(RowSub& sub, const char* rest, size_t restLength, uint32_t count) {
  FrameReader reader{socket, rest, restLength, 0};
  bool packed = encodingName != nullptr;
  uint32_t s = sub.s;
  sub.waiting = false;
  bool failed = !packed && restLength == 0;
  bool more = packed ? count > 0 : !failed && rest[0] != ']';
  for (uint32_t n = 0; more && !failed; n++) {
    reader.budget = SUPERLINE_MAX_INBOUND;
    JsonDocument row;
    failed = packed ? (bool)deserializeMsgPack(row, reader) : (bool)deserializeJson(row, reader);
    if (failed) break;
    deliverRow(sub, row.as<JsonVariantConst>());
    if (sub.s != s) return;
    if (packed) {
      more = n + 1 < count;
    } else {
      reader.budget = 1;
      int separator = reader.read();
      more = separator == ',';
      failed = !more && separator != ']';
    }
  }
  if (failed) {
    if (!socket.open()) return;  // the connection dropped mid-snapshot: the next open subscribes again
    sendCuns(sub);
    SuperLineError error;
    error.code = "BAD_RESPONSE";
    error.message = "A row could not be read";
    return refuseRows(sub, error);
  }
  finishSnapshot(sub);
}

void SuperLine::finishSnapshot(RowSub& sub) {
  uint32_t s = sub.s;
  SuperLineRow ready;
  ready.event = SuperLineRowEvent::Ready;
  ready.id = nullptr;
  if (sub.fn) sub.fn(ready);

  for (Raced& slot : raced) {
    if (!slot.change || slot.s != s) continue;
    JsonDocument* change = slot.change;
    slot = Raced();
    if (sub.s == s) deliverChange(sub, change->as<JsonVariantConst>());
    delete change;
  }
}

SuperLineQuery& SuperLineQuery::add(SuperLineTerm term) {
  bool text = term.kind == SuperLineTerm::Kind::Text;
  bool number = term.kind == SuperLineTerm::Kind::Whole || term.kind == SuperLineTerm::Kind::Real;
  bool ranged = term.op == SuperLineOp::Lt || term.op == SuperLineOp::Lte || term.op == SuperLineOp::Gt || term.op == SuperLineOp::Gte;
  bool pattern = term.op == SuperLineOp::Like || term.op == SuperLineOp::Ilike;
  bool listed = term.kind == SuperLineTerm::Kind::OneOf;
  if (termCount == SUPERLINE_MAX_TERMS || (ranged && !text && !number) || (pattern && !text) || listed != (term.op == SuperLineOp::In)) {
    invalid = true;
    return *this;
  }
  term.set = set;
  terms[termCount++] = term;
  return *this;
}

SuperLineQuery& SuperLineQuery::negate() {
  if (!invalid) terms[termCount - 1].negated = true;
  return *this;
}

SuperLineQuery& SuperLineQuery::orElse() {
  if (termCount && terms[termCount - 1].set == set) set++;
  return *this;
}

SuperLineQuery& SuperLineQuery::orderBy(const char* field, bool descending) {
  if (orderCount == SUPERLINE_MAX_ORDER) invalid = true;
  else order[orderCount++] = {field, descending};
  return *this;
}

SuperLineQuery& SuperLineQuery::where(const char* field, SuperLineOp op, const char* value) {
  SuperLineTerm term;
  term.field = field;
  term.kind = SuperLineTerm::Kind::Text;
  term.op = op;
  term.text = value;
  return add(term);
}

SuperLineQuery& SuperLineQuery::where(const char* field, SuperLineOp op, long value) {
  SuperLineTerm term;
  term.field = field;
  term.kind = SuperLineTerm::Kind::Whole;
  term.op = op;
  term.whole = value;
  return add(term);
}

SuperLineQuery& SuperLineQuery::where(const char* field, SuperLineOp op, double value) {
  SuperLineTerm term;
  term.field = field;
  term.kind = SuperLineTerm::Kind::Real;
  term.op = op;
  term.real = value;
  return add(term);
}

SuperLineQuery& SuperLineQuery::where(const char* field, SuperLineOp op, bool value) {
  SuperLineTerm term;
  term.field = field;
  term.kind = SuperLineTerm::Kind::Flag;
  term.op = op;
  term.flag = value;
  return add(term);
}

SuperLineQuery& SuperLineQuery::whereNull(const char* field) {
  SuperLineTerm term;
  term.field = field;
  term.kind = SuperLineTerm::Kind::Null;
  term.text = nullptr;
  return add(term);
}

SuperLineQuery& SuperLineQuery::whereIn(const char* field, const char* const* values, uint8_t count) {
  SuperLineTerm term;
  term.field = field;
  term.kind = SuperLineTerm::Kind::OneOf;
  term.op = SuperLineOp::In;
  term.oneOf.texts = values;
  term.oneOf.count = count;
  return add(term);
}

bool SuperLineQuery::insert(JsonVariantConst row, SuperLineResultFn fn, uint32_t timeoutMs) {
  SuperLineBatch batch(line);
  return batch.insert(name, row, keyField) && batch.send(fn, timeoutMs);
}

bool SuperLineQuery::update(JsonVariantConst row, SuperLineResultFn fn, uint32_t timeoutMs) {
  SuperLineBatch batch(line);
  return batch.update(name, row, keyField) && batch.send(fn, timeoutMs);
}

bool SuperLineQuery::remove(const char* id, SuperLineResultFn fn, uint32_t timeoutMs) {
  SuperLineBatch batch(line);
  return batch.remove(name, id) && batch.send(fn, timeoutMs);
}

bool SuperLineBatch::add(const char* op, const char* collection, JsonVariantConst row, const char* key) {
  const char* id = row[key];
  if (!id) {
    invalid = true;
    return false;
  }
  JsonObject entry = ops.add<JsonObject>();
  entry["op"] = op;
  entry["n"] = collection;
  entry["id"] = id;
  entry["d"] = row;
  return true;
}

bool SuperLineBatch::remove(const char* collection, const char* id) {
  JsonObject entry = ops.add<JsonObject>();
  entry["op"] = "delete";
  entry["n"] = collection;
  entry["id"] = id;
  return true;
}

bool SuperLineBatch::send(SuperLineResultFn fn, uint32_t timeoutMs) {
  if (invalid || ops.size() == 0 || ops.overflowed()) return false;
  JsonVariantConst list = ops.as<JsonVariantConst>();
  return line.enqueue("cbat", nullptr, "ops", &list, fn, timeoutMs);
}

bool SuperLineQuery::subscribe(SuperLineRowFn fn, SuperLineErrorFn onRefused) { return line.subscribeRows(*this, fn, onRefused); }

void SuperLineQuery::unsubscribe() { line.unsubscribeRows(name); }

SuperLine::Topic* SuperLine::findTopic(const char* name) {
  for (Topic& topic : topics) {
    if (topic.name && strcmp(topic.name, name) == 0) return &topic;
  }
  return nullptr;
}

SuperLine::Event* SuperLine::findEvent(const char* name) {
  for (Event& event : events) {
    if (event.name && strcmp(event.name, name) == 0) return &event;
  }
  return nullptr;
}

bool SuperLine::subscribe(const char* name, SuperLineDataFn fn, SuperLineErrorFn onRefused) {
  Topic* topic = findTopic(name);
  bool fresh = !topic;
  for (Topic& slot : topics) {
    if (topic) break;
    if (!slot.name) topic = &slot;
  }
  if (!topic) return false;
  topic->name = name;
  topic->fn = fn;
  topic->refused = onRefused;
  if (fresh && current == SuperLineState::Open && socket.open()) sendSub(*topic);
  return true;
}

void SuperLine::unsubscribe(const char* name) {
  Topic* topic = findTopic(name);
  if (!topic) return;
  *topic = Topic();
  if (current != SuperLineState::Open || !socket.open()) return;
  JsonDocument frame;
  frame["t"] = "unsub";
  frame["c"] = name;
  sendFrame(frame);
}

bool SuperLine::on(const char* name, SuperLineDataFn fn) {
  Event* event = findEvent(name);
  for (Event& slot : events) {
    if (event) break;
    if (!slot.name) event = &slot;
  }
  if (!event) return false;
  event->name = name;
  event->fn = fn;
  return true;
}

void SuperLine::off(const char* name) {
  Event* event = findEvent(name);
  if (event) *event = Event();
}

bool SuperLine::handle(const char* name, SuperLineCallFn fn) {
  Handler* handler = nullptr;
  for (Handler& slot : handlers) {
    if (slot.name && strcmp(slot.name, name) == 0) handler = &slot;
  }
  for (Handler& slot : handlers) {
    if (handler) break;
    if (!slot.name) handler = &slot;
  }
  if (!handler) return false;
  handler->name = name;
  handler->fn = fn;
  return true;
}

bool SuperLine::answer(uint32_t call, JsonDocument& frame) {
  if (current != SuperLineState::Open || !socket.open() || call >> 24 != (opened & 0xFF)) return false;
  frame["i"] = call & 0x00FFFFFFUL;
  return sendFrame(frame);
}

bool SuperLine::reply(uint32_t call) {
  JsonDocument frame;
  frame["t"] = "sres";
  frame["d"] = nullptr;
  return answer(call, frame);
}

bool SuperLine::reply(uint32_t call, JsonVariantConst output) {
  JsonDocument frame;
  frame["t"] = "sres";
  frame["d"] = output;
  return answer(call, frame);
}

bool SuperLine::fail(uint32_t call, const char* code, const char* message) {
  JsonDocument frame;
  frame["t"] = "serr";
  frame["code"] = code;
  frame["m"] = message;
  return answer(call, frame);
}

bool SuperLine::replyBase64(uint32_t call, const char* key, size_t length, SuperLineSourceFn source, void* context) {
  if (current != SuperLineState::Open || !socket.open() || call >> 24 != (opened & 0xFF)) return false;
  bool packed = encodingName != nullptr;
  size_t textLength = (length + 2) / 3 * 4;

  // Everything before the string's characters: t, i, then d as the string or as { key: string }.
  JsonDocument parts;
  parts.add(call & 0x00FFFFFFUL);
  parts.add(key);
  if (key && measure(parts[1]) > 40) return false;
  char head[112];
  size_t n = 0;
  auto bytes = [&](const char* text, size_t count) {
    memcpy(head + n, text, count);
    n += count;
  };
  auto value = [&](JsonVariantConst v) { n += write(v, head + n, sizeof head - n); };
  if (packed) {
    bytes("\x83\xA1t\xA4sres\xA1i", 10);
    value(parts[0]);
    bytes("\xA1" "d", 2);
    if (key) {
      bytes("\x81", 1);
      value(parts[1]);
    }
    head[n++] = (char)0xDB;
    for (int8_t shift = 24; shift >= 0; shift -= 8) head[n++] = (char)(textLength >> shift);
  } else {
    bytes("{\"t\":\"sres\",\"i\":", 16);
    value(parts[0]);
    bytes(",\"d\":", 5);
    if (key) {
      bytes("{", 1);
      value(parts[1]);
      bytes(":", 1);
    }
    bytes("\"", 1);
  }
  const char* tail = packed ? "" : key ? "\"}}" : "\"}";

  if (!socket.begin(n + textLength + strlen(tail), packed)) return false;
  bool sent = socket.write((const uint8_t*)head, n);
  static const char alphabet[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  for (size_t left = length; sent && left;) {
    uint8_t raw[192];
    size_t count = 0;
    size_t want = left < sizeof raw ? left : sizeof raw;
    while (count < want) {
      size_t got = source(raw + count, want - count, context);
      if (!got || got > want - count) break;
      count += got;
    }
    if (count < want) {
      socket.abort();
      return false;
    }
    left -= count;
    char text[256];
    size_t o = 0;
    for (size_t i = 0; i < count; i += 3) {
      uint32_t v = (uint32_t)raw[i] << 16;
      if (i + 1 < count) v |= (uint32_t)raw[i + 1] << 8;
      if (i + 2 < count) v |= raw[i + 2];
      text[o++] = alphabet[(v >> 18) & 63];
      text[o++] = alphabet[(v >> 12) & 63];
      text[o++] = i + 1 < count ? alphabet[(v >> 6) & 63] : '=';
      text[o++] = i + 2 < count ? alphabet[v & 63] : '=';
    }
    sent = socket.write((const uint8_t*)text, o);
  }
  return sent && socket.write((const uint8_t*)tail, strlen(tail));
}

bool SuperLine::replyBase64(uint32_t call, const char* key, Stream& stream, size_t length) {
  return replyBase64(call, key, length, [](uint8_t* to, size_t most, void* context) {
    return ((Stream*)context)->readBytes((char*)to, most);
  }, &stream);
}

bool SuperLine::request(const char* method, SuperLineResultFn fn, uint32_t timeoutMs) {
  return enqueue("req", method, "d", nullptr, fn, timeoutMs);
}

bool SuperLine::request(const char* method, JsonVariantConst input, SuperLineResultFn fn, uint32_t timeoutMs) {
  return enqueue("req", method, "d", &input, fn, timeoutMs);
}

bool SuperLine::enqueue(const char* type, const char* method, const char* inputKey, const JsonVariantConst* input, SuperLineResultFn fn, uint32_t timeoutMs) {
  Pending* slot = nullptr;
  for (Pending& request : pending) {
    if (!request.used) {
      slot = &request;
      break;
    }
  }
  if (!slot) return false;

  // The frame is put together around the input, which is serialized once and never copied into a document:
  // t, i, then m when there is a method, then the input under its key.
  bool packed = encodingName != nullptr;
  JsonDocument head;
  head.add(type);
  head.add(nextId);
  head.add(method);
  head.add(inputKey);
  const char* keys[] = {"t", "i", "m", inputKey};
  bool present[] = {true, true, method != nullptr, input != nullptr};
  uint8_t entries = 2 + present[2] + present[3];
  auto build = [&](char* to, size_t room) {
    size_t at = 0;
    auto put = [&](char byte) {
      if (to && at < room) to[at] = byte;
      at++;
    };
    auto value = [&](JsonVariantConst v) {
      size_t n = measure(v);
      if (to && at + n <= room) write(v, to + at, n + 1);
      at += n;
    };
    put(packed ? (char)(0x80 | entries) : '{');
    bool first = true;
    for (uint8_t i = 0; i < 4; i++) {
      if (!present[i]) continue;
      if (packed) {
        put((char)(0xA0 | strlen(keys[i])));
        for (const char* c = keys[i]; *c; c++) put(*c);
      } else {
        if (!first) put(',');
        put('"');
        for (const char* c = keys[i]; *c; c++) put(*c);
        put('"');
        put(':');
      }
      first = false;
      value(i == 3 ? *input : head[i].as<JsonVariantConst>());
    }
    if (!packed) put('}');
    return at;
  };
  size_t length = build(nullptr, 0);

  char* frame = nullptr;
  if (length <= SUPERLINE_MAX_OUTBOUND) {
    frame = (char*)malloc(length + 1);
    if (!frame) return false;
    build(frame, length);
  }

  slot->used = true;
  slot->sent = false;
  slot->id = nextId;
  slot->fn = fn;
  slot->started = clock();
  slot->timeout = timeoutMs;
  slot->frame = frame;
  slot->length = length;
  slot->failure = frame ? nullptr : "BAD_REQUEST";
  takeId();

  if (frame && current == SuperLineState::Open && socket.open()) send(*slot);
  return true;
}

void SuperLine::send(Pending& request) {
  socket.send(request.frame, request.length, encodingName != nullptr);
  free(request.frame);
  request.frame = nullptr;
  request.sent = true;
}

// Sends what waited for the connection, oldest first.
void SuperLine::sendWaiting() {
  for (;;) {
    Pending* next = nullptr;
    for (Pending& request : pending) {
      if (request.used && !request.sent && !request.failure && (!next || request.id < next->id)) next = &request;
    }
    if (!next || !socket.open()) return;
    send(*next);
  }
}

void SuperLine::failSent(const char* code) {
  for (Pending& request : pending) {
    if (request.used && request.sent && !request.failure) request.failure = code;
  }
}

// Hands out the failures and timeouts. Every request callback runs from loop().
void SuperLine::settle() {
  for (Pending& request : pending) {
    if (!request.used) continue;
    const char* code = request.failure;
    if (!code && request.timeout && clock() - request.started >= request.timeout) code = "TIMEOUT";
    if (!code) continue;
    SuperLineResultFn fn = request.fn;
    release(request);
    if (!fn) continue;
    SuperLineResult result;
    result.ok = false;
    result.error.code = code;
    result.error.message = "";
    fn(result);
  }
  for (RowSub& sub : rows) {
    if (!sub.name || !sub.waiting || clock() - sub.started < SUPERLINE_ROWS_TIMEOUT_MS) continue;
    sendCuns(sub);
    SuperLineError error;
    error.code = "TIMEOUT";
    error.message = "";
    refuseRows(sub, error);
  }
}

void SuperLine::release(Pending& request) {
  free(request.frame);
  request = Pending();
}
