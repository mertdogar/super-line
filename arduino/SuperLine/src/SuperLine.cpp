#include "SuperLine.h"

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

JsonVariantConst fieldOf(JsonVariantConst row, const char* path) {
  for (;;) {
    const char* dot = strchr(path, '.');
    if (!dot) return row[path];
    row = row[JsonString(path, (size_t)(dot - path))];
    path = dot + 1;
  }
}

bool holds(const SuperLineTerm& term, JsonVariantConst row) {
  JsonVariantConst value = fieldOf(row, term.field);
  switch (term.kind) {
    case SuperLineTerm::Kind::Text:
      return value.is<const char*>() && strcmp(value.as<const char*>(), term.text) == 0;
    case SuperLineTerm::Kind::Whole:
      return value.is<double>() && value.as<double>() == (double)term.whole;
    case SuperLineTerm::Kind::Real:
      return value.is<double>() && value.as<double>() == term.real;
    case SuperLineTerm::Kind::Flag:
      return value.is<bool>() && value.as<bool>() == term.flag;
  }
  return false;
}

void writeTerm(JsonObject out, const SuperLineTerm& term) {
  out["op"] = "eq";
  out["field"] = term.field;
  switch (term.kind) {
    case SuperLineTerm::Kind::Text: out["value"] = term.text; break;
    case SuperLineTerm::Kind::Whole: out["value"] = term.whole; break;
    case SuperLineTerm::Kind::Real: out["value"] = term.real; break;
    case SuperLineTerm::Kind::Flag: out["value"] = term.flag; break;
  }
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
  char* target = (char*)malloc(length);
  if (!target) return retryLater();

  char* at = target + strlen(path);
  memcpy(target, path, at - target);
  char separator = strchr(path, '?') ? '&' : '?';
  if (roleName) {
    at = param(at, separator, "role", roleName);
    separator = '&';
  }
  if (credential) at = param(at, separator, credentialName, credential);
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
    if (event == SuperLineSocketEvent::Text) {
      heard = true;
      // Open only once the server has spoken: a refused credential is an accepted upgrade followed by a close.
      if (current != SuperLineState::Open) {
        attempt = 0;
        since = clock();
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
    if (!heard || !socket.send("{\"t\":\"ping\"}", 12)) {
      socket.close();
      return retryLater();
    }
    heard = false;
    since = clock();
  }
}

void SuperLine::handleFrame() {
  JsonDocument frame;
  if (deserializeJson(frame, socket.text(), socket.length())) return;
  const char* type = frame["t"];
  if (!type) return;
  if (strcmp(type, "ping") == 0) {
    socket.send("{\"t\":\"pong\"}", 12);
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
      if (slot.text) continue;
      slot.text = (char*)malloc(socket.length());
      if (!slot.text) break;
      memcpy(slot.text, socket.text(), socket.length());
      slot.length = socket.length();
      slot.s = sub->s;
      return;
    }
    socket.close();  // no room: redial, which subscribes again and gets a fresh snapshot
    return;
  }
  // The library answers no server requests; without this answer the server's call would wait for its timeout.
  if (strcmp(type, "sreq") == 0) {
    if (!frame["i"].is<uint32_t>()) return;
    char reply[64];
    int length = snprintf(reply, sizeof reply, "{\"t\":\"serr\",\"i\":%lu,\"code\":\"NOT_FOUND\",\"m\":\"No handler\"}",
                          (unsigned long)frame["i"].as<uint32_t>());
    socket.send(reply, (size_t)length);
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
    if (answer) return deliverSnapshot(sub, frame["d"]);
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

bool SuperLine::sendJson(const JsonDocument& frame) {
  size_t length = measureJson(frame);
  char* text = (char*)malloc(length + 1);
  if (!text) {
    socket.close();  // out of memory: redial, which subscribes again
    return false;
  }
  serializeJson(frame, text, length + 1);
  bool sent = socket.send(text, length);
  free(text);
  return sent;
}

void SuperLine::sendSub(Topic& topic) {
  topic.id = takeId();
  JsonDocument frame;
  frame["t"] = "sub";
  frame["i"] = topic.id;
  frame["c"] = topic.name;
  sendJson(frame);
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
  if (sub.termCount == 1) writeTerm(query["filter"].to<JsonObject>(), sub.terms[0]);
  if (sub.termCount > 1) {
    query["filter"]["op"] = "and";
    JsonArray args = query["filter"]["args"].to<JsonArray>();
    for (uint8_t i = 0; i < sub.termCount; i++) writeTerm(args.add<JsonObject>(), sub.terms[i]);
  }
  if (sub.limit) query["limit"] = sub.limit;
  sendJson(frame);
}

void SuperLine::sendCuns(const RowSub& sub) {
  if (current != SuperLineState::Open || !socket.open()) return;
  JsonDocument frame;
  frame["t"] = "cuns";
  frame["n"] = sub.name;
  frame["s"] = sub.s;
  sendJson(frame);
}

void SuperLine::dropRaced(uint32_t s) {
  for (Raced& slot : raced) {
    if (!slot.text || (s && slot.s != s)) continue;
    free(slot.text);
    slot = Raced();
  }
}

// The connection is gone: nothing is waiting, and every subscription is sent again on the next open.
void SuperLine::forgetRows() {
  dropRaced(0);
  for (RowSub& sub : rows) sub.waiting = false;
}

bool SuperLine::subscribeRows(const SuperLineQuery& query, SuperLineRowFn fn, SuperLineErrorFn onRefused) {
  if (query.tooMany) return false;
  unsubscribeRows(query.name);
  for (RowSub& sub : rows) {
    if (sub.name) continue;
    sub.name = query.name;
    sub.key = query.keyField;
    sub.fn = fn;
    sub.refused = onRefused;
    memcpy(sub.terms, query.terms, sizeof sub.terms);
    sub.termCount = query.termCount;
    sub.limit = query.rowLimit;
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
  bool matches = data.is<JsonObjectConst>();
  for (uint8_t i = 0; matches && i < sub.termCount; i++) matches = holds(sub.terms[i], data);
  row.event = matches ? SuperLineRowEvent::Upsert : SuperLineRowEvent::Remove;
  if (matches) row.data = data;
  sub.fn(row);
}

void SuperLine::deliverSnapshot(RowSub& sub, JsonVariantConst data) {
  // A callback may unsubscribe or subscribe again; the slot then holds another s and delivery stops.
  uint32_t s = sub.s;
  sub.waiting = false;
  for (JsonVariantConst item : data.as<JsonArrayConst>()) {
    SuperLineRow row;
    row.event = SuperLineRowEvent::Snapshot;
    row.id = item[sub.key];
    row.data = item;
    if (row.id && sub.fn) sub.fn(row);
    if (sub.s != s) return;
  }
  SuperLineRow ready;
  ready.event = SuperLineRowEvent::Ready;
  ready.id = nullptr;
  if (sub.fn) sub.fn(ready);

  for (Raced& slot : raced) {
    if (!slot.text || slot.s != s) continue;
    JsonDocument change;
    bool parsed = !deserializeJson(change, slot.text, slot.length);
    free(slot.text);
    slot = Raced();
    if (parsed && sub.s == s) deliverChange(sub, change.as<JsonVariantConst>());
  }
}

SuperLineQuery& SuperLineQuery::add(SuperLineTerm term) {
  if (termCount == SUPERLINE_MAX_TERMS) {
    tooMany = true;
    return *this;
  }
  terms[termCount++] = term;
  return *this;
}

SuperLineQuery& SuperLineQuery::where(const char* field, const char* value) {
  SuperLineTerm term;
  term.field = field;
  term.kind = SuperLineTerm::Kind::Text;
  term.text = value;
  return add(term);
}

SuperLineQuery& SuperLineQuery::where(const char* field, long value) {
  SuperLineTerm term;
  term.field = field;
  term.kind = SuperLineTerm::Kind::Whole;
  term.whole = value;
  return add(term);
}

SuperLineQuery& SuperLineQuery::where(const char* field, double value) {
  SuperLineTerm term;
  term.field = field;
  term.kind = SuperLineTerm::Kind::Real;
  term.real = value;
  return add(term);
}

SuperLineQuery& SuperLineQuery::where(const char* field, bool value) {
  SuperLineTerm term;
  term.field = field;
  term.kind = SuperLineTerm::Kind::Flag;
  term.flag = value;
  return add(term);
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
  sendJson(frame);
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

bool SuperLine::request(const char* method, SuperLineResultFn fn, uint32_t timeoutMs) {
  return enqueue(method, nullptr, fn, timeoutMs);
}

bool SuperLine::request(const char* method, JsonVariantConst input, SuperLineResultFn fn, uint32_t timeoutMs) {
  return enqueue(method, &input, fn, timeoutMs);
}

bool SuperLine::enqueue(const char* method, const JsonVariantConst* input, SuperLineResultFn fn, uint32_t timeoutMs) {
  Pending* slot = nullptr;
  for (Pending& request : pending) {
    if (!request.used) {
      slot = &request;
      break;
    }
  }
  if (!slot) return false;

  JsonDocument name;
  name.set(method);
  char head[40];
  size_t headLength = (size_t)snprintf(head, sizeof head, "{\"t\":\"req\",\"i\":%lu,\"m\":", (unsigned long)nextId);
  size_t nameLength = measureJson(name);
  size_t inputLength = input ? measureJson(*input) : 0;
  size_t length = headLength + nameLength + (input ? 5 + inputLength : 0) + 1;

  char* frame = nullptr;
  if (length <= SUPERLINE_MAX_OUTBOUND) {
    frame = (char*)malloc(length + 1);
    if (!frame) return false;
    char* at = frame;
    memcpy(at, head, headLength);
    at += headLength;
    at += serializeJson(name, at, nameLength + 1);
    if (input) {
      memcpy(at, ",\"d\":", 5);
      at += 5;
      at += serializeJson(*input, at, inputLength + 1);
    }
    *at++ = '}';
    *at = 0;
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
  socket.send(request.frame, request.length);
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
