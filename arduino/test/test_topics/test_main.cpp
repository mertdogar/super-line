#define DOCTEST_CONFIG_IMPLEMENT
#include "../line_support.h"

static std::vector<std::string> got;

static void delivered(JsonVariantConst data) {
  std::string text;
  serializeJson(data, text);
  got.push_back(text);
}

static void refused(const SuperLineError& error) {
  std::string data;
  serializeJson(error.data, data);
  got.push_back(std::string("refused ") + error.code + " [" + error.message + "] " + data);
}

static bool gotReach(SuperLine& line, size_t count, unsigned long ms = 3000) {
  unsigned long start = millis();
  while (got.size() < count && millis() - start < ms) {
    line.loop();
    delay(1);
  }
  return got.size() >= count;
}

struct Guest {
  CountingClient client;
  SuperLine line;
  Guest() : line(client, fakeClock) {
    got.clear();
    line.role("guest");
    line.begin("127.0.0.1", serverPort());
    REQUIRE(reaches(line, State::Open));
  }
};

struct Peer {
  CountingClient client;
  SuperLine line;
  explicit Peer(const char* path) : line(client, fakeClock) {
    got.clear();
    peerGet("/log");
    line.begin("127.0.0.1", peerPort(), path);
    REQUIRE(reaches(line, State::Open));
  }
};

TEST_CASE("a subscribed topic delivers what the server publishes") {
  Guest guest;
  REQUIRE(guest.line.subscribe("tick", delivered));
  REQUIRE(gotReach(guest.line, 2));
  CHECK(got[0].rfind("{\"n\":", 0) == 0);
  CHECK(atoi(got[1].c_str() + 5) == atoi(got[0].c_str() + 5) + 1);
}

TEST_CASE("a topic subscribed before the connection opens delivers, and again after a reconnect") {
  CountingClient client;
  SuperLine line(client, fakeClock);
  got.clear();
  line.role("guest");
  REQUIRE(line.subscribe("tick", delivered));
  line.begin("127.0.0.1", serverPort());
  REQUIRE(gotReach(line, 1));

  REQUIRE(line.request("drop", nullptr));
  REQUIRE(reaches(line, State::Connecting));
  size_t before = got.size();
  now += 500;
  REQUIRE(reaches(line, State::Open));
  REQUIRE(gotReach(line, before + 1));
  CHECK(client.dials == 2);
}

static void forceReconnect(SuperLine& line) {
  REQUIRE(line.request("drop", nullptr));
  REQUIRE(reaches(line, State::Connecting));
  now += 500;
  REQUIRE(reaches(line, State::Open));
}

TEST_CASE("a refused topic calls onRefused once and is not subscribed again") {
  Guest guest;
  REQUIRE(guest.line.subscribe("nope", delivered, refused));
  REQUIRE(gotReach(guest.line, 1));
  CHECK(got[0] == "refused NOT_FOUND [Unknown topic: nope] null");

  forceReconnect(guest.line);
  run(guest.line, 200);
  CHECK(got.size() == 1);
}

static SuperLine* self = nullptr;

static void once(JsonVariantConst) {
  got.push_back("once");
  self->unsubscribe("tick");
}

TEST_CASE("a second subscribe replaces the handler, and a handler can unsubscribe its own topic") {
  Guest guest;
  self = &guest.line;
  REQUIRE(guest.line.subscribe("tick", delivered));
  REQUIRE(gotReach(guest.line, 1));
  REQUIRE(guest.line.subscribe("tick", once));
  REQUIRE(gotReach(guest.line, 2));
  CHECK(got[1] == "once");
  run(guest.line, 1300);
  CHECK(got.size() == 2);
}

TEST_CASE("an event reaches its handler until off") {
  Guest guest;
  REQUIRE(guest.line.on("notice", delivered));
  JsonDocument input;
  input["text"] = "hi";
  REQUIRE(guest.line.request("notify", input, [](const SuperLineResult& result) { got.push_back(result.ok ? "answered" : "failed"); }));
  REQUIRE(gotReach(guest.line, 2));
  CHECK(got == std::vector<std::string>{"{\"text\":\"hi\"}", "answered"});

  guest.line.off("notice");
  REQUIRE(guest.line.request("notify", input, [](const SuperLineResult&) { got.push_back("answered"); }));
  REQUIRE(gotReach(guest.line, 3));
  run(guest.line, 100);
  CHECK(got.size() == 3);
}

TEST_CASE("sub and unsub frames, one sub per topic, and fresh ids after a reconnect") {
  Peer peer("/line/quiet");
  REQUIRE(peer.line.subscribe("a", delivered));
  REQUIRE(peer.line.subscribe("bo\"ard", delivered));
  REQUIRE(peer.line.subscribe("a", delivered));
  peer.line.unsubscribe("a");
  peer.line.unsubscribe("never");
  run(peer.line);
  CHECK(peerGet("/log") == "{\"t\":\"sub\",\"i\":1,\"c\":\"a\"}\n{\"t\":\"sub\",\"i\":2,\"c\":\"bo\\\"ard\"}\n{\"t\":\"unsub\",\"c\":\"a\"}");

  // The peer says nothing, so the second keepalive drops the connection.
  now += SUPERLINE_KEEPALIVE_MS;
  run(peer.line);
  now += SUPERLINE_KEEPALIVE_MS;
  REQUIRE(reaches(peer.line, State::Connecting));
  now += 500;
  REQUIRE(reaches(peer.line, State::Open));
  run(peer.line);
  CHECK(peerGet("/log") == "{\"t\":\"sub\",\"i\":3,\"c\":\"bo\\\"ard\"}");
  CHECK(peer.client.dials == 2);
}

TEST_CASE("a server request with no handler is answered with NOT_FOUND") {
  Peer peer("/line/sreq");
  run(peer.line);
  CHECK(peerGet("/log") == "{\"t\":\"serr\",\"code\":\"NOT_FOUND\",\"m\":\"No handler\",\"i\":3}");
}

static uint32_t asked = 0;
static SuperLine* asker = nullptr;

TEST_CASE("a handler answers a server request at once, with a value or with an error") {
  SocketClient client;
  SuperLine line(client, fakeClock);
  asker = &line;
  got.clear();
  peerGet("/log");
  REQUIRE(line.handle("confirm", [](uint32_t call, JsonVariantConst input) {
    delivered(input);
    JsonDocument output;
    output["yes"] = true;
    CHECK(asker->reply(call, output));
  }));
  line.begin("127.0.0.1", peerPort(), "/line/sreq");
  REQUIRE(gotReach(line, 1));
  CHECK(got[0] == "{\"question\":\"ok?\"}");
  run(line);
  CHECK(peerGet("/log") == "{\"t\":\"sres\",\"d\":{\"yes\":true},\"i\":3}");

  REQUIRE(line.handle("confirm", [](uint32_t call, JsonVariantConst) {
    got.push_back("again");
    CHECK(asker->fail(call, "BUSY", "later"));
  }));
  line.begin("127.0.0.1", peerPort(), "/line/sreq");
  REQUIRE(gotReach(line, 2));
  run(line);
  CHECK(peerGet("/log") == "{\"t\":\"serr\",\"code\":\"BUSY\",\"m\":\"later\",\"i\":3}");
}

TEST_CASE("a handler can answer later, and an answer kept across a reconnect is not sent") {
  CountingClient client;
  SuperLine line(client, fakeClock);
  got.clear();
  peerGet("/log");
  asked = 0;
  REQUIRE(line.handle("confirm", [](uint32_t call, JsonVariantConst) {
    if (!asked) asked = call;
  }));
  line.begin("127.0.0.1", peerPort(), "/line/sreq");
  REQUIRE(reaches(line, State::Open));
  run(line);
  REQUIRE(asked != 0);
  CHECK(peerGet("/log") == "");
  CHECK(line.reply(asked));
  run(line);
  CHECK(peerGet("/log") == "{\"t\":\"sres\",\"d\":null,\"i\":3}");

  client.stop();
  REQUIRE(reaches(line, State::Connecting));
  CHECK_FALSE(line.reply(asked));
  now += 500;
  REQUIRE(reaches(line, State::Open));
  run(line);
  CHECK_FALSE(line.reply(asked));
  CHECK_FALSE(line.fail(asked, "LATE"));
  CHECK(peerGet("/log") == "");
}

TEST_CASE("the env arrives on open and again when the server changes it") {
  SocketClient client;
  SuperLine line(client, fakeClock);
  got.clear();
  line.onEnv(delivered);
  line.begin("127.0.0.1", peerPort(), "/line/env");
  REQUIRE(gotReach(line, 1));
  CHECK(got[0] == "{\"base\":\"https://cdn.example\"}");
  line.subscribe("anything", delivered);
  REQUIRE(gotReach(line, 2));
  CHECK(got[1] == "{\"base\":\"https://other.example\"}");

  Guest guest;
  got.clear();
  guest.line.onEnv(delivered);
  guest.client.stop();
  REQUIRE(reaches(guest.line, State::Connecting));
  now += 500;
  REQUIRE(gotReach(guest.line, 1));
  CHECK(got[0] == "null");
}

TEST_CASE("the topic and event tables are fixed, one slot per name") {
  SocketClient client;
  SuperLine line(client, fakeClock);
  std::vector<std::string> names;
  for (int i = 0; i <= SUPERLINE_MAX_TOPICS || i <= SUPERLINE_MAX_EVENTS; i++) names.push_back("name" + std::to_string(i));

  for (int i = 0; i < SUPERLINE_MAX_TOPICS; i++) REQUIRE(line.subscribe(names[i].c_str(), delivered));
  CHECK_FALSE(line.subscribe(names[SUPERLINE_MAX_TOPICS].c_str(), delivered));
  CHECK(line.subscribe(std::string("name3").c_str(), delivered));
  line.unsubscribe("name3");
  CHECK(line.subscribe(names[SUPERLINE_MAX_TOPICS].c_str(), delivered));

  for (int i = 0; i < SUPERLINE_MAX_EVENTS; i++) REQUIRE(line.on(names[i].c_str(), delivered));
  CHECK_FALSE(line.on(names[SUPERLINE_MAX_EVENTS].c_str(), delivered));
  line.off("name3");
  CHECK(line.on(names[SUPERLINE_MAX_EVENTS].c_str(), delivered));
}


// Byte i of the test's source is i * 7 + 3; `step` is the most it gives per call and `stopAt` where it runs dry.
struct Bytes {
  size_t at = 0;
  size_t step = 5;
  size_t stopAt = SIZE_MAX;
  size_t calls = 0;
};

static size_t nextBytes(uint8_t* to, size_t most, void* context) {
  Bytes& bytes = *(Bytes*)context;
  bytes.calls++;
  size_t n = most < bytes.step ? most : bytes.step;
  if (bytes.at + n > bytes.stopAt) n = bytes.stopAt - bytes.at;
  for (size_t i = 0; i < n; i++) to[i] = (uint8_t)((bytes.at + i) * 7 + 3);
  bytes.at += n;
  return n;
}

static std::string base64Of(size_t length) {
  static const char alphabet[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  std::string out;
  for (size_t i = 0; i < length; i += 3) {
    auto byte = [&](size_t at) { return at < length ? (uint32_t)(uint8_t)(at * 7 + 3) : 0; };
    uint32_t v = byte(i) << 16 | byte(i + 1) << 8 | byte(i + 2);
    out += alphabet[v >> 18];
    out += alphabet[v >> 12 & 63];
    out += i + 1 < length ? alphabet[v >> 6 & 63] : '=';
    out += i + 2 < length ? alphabet[v & 63] : '=';
  }
  return out;
}

static size_t replyLength = 0;
static const char* replyKey = nullptr;
static Bytes replyBytes;
static bool replied = false;

static void answerWithBytes(SuperLine& line, bool packed, const char* key, size_t length, Bytes bytes = Bytes()) {
  asker = &line;
  got.clear();
  peerGet("/log");
  replyLength = length;
  replyKey = key;
  replyBytes = bytes;
  if (packed) line.msgpack();
  REQUIRE(line.handle("confirm", [](uint32_t call, JsonVariantConst) {
    replied = asker->replyBase64(call, replyKey, replyLength, nextBytes, &replyBytes);
    got.push_back("asked");
  }));
  line.begin("127.0.0.1", peerPort(), "/line/sreq");
  REQUIRE(gotReach(*asker, 1));
  run(line);
}

TEST_CASE("replyBase64 sends an answer larger than a frame buffer, read from its source in small pieces") {
  for (bool packed : {false, true}) {
    SocketClient client;
    SuperLine line(client, fakeClock);
    answerWithBytes(line, packed, "value", 100000);
    CHECK(replied);
    CHECK(replyBytes.at == 100000);
    CHECK(peerGet("/log") == "{\"t\":\"sres\",\"i\":3,\"d\":{\"value\":\"" + base64Of(100000) + "\"}}");
    CHECK(line.connected());
  }
}

TEST_CASE("replyBase64 without a key answers the string itself, padded when the length asks for it") {
  for (bool packed : {false, true}) {
    for (size_t length : {0, 1, 2, 3, 191, 192, 193, 385}) {
      SocketClient client;
      SuperLine line(client, fakeClock);
      Bytes bytes;
      bytes.step = 1000;
      answerWithBytes(line, packed, nullptr, length, bytes);
      CHECK(replied);
      CHECK(peerGet("/log") == "{\"t\":\"sres\",\"i\":3,\"d\":\"" + base64Of(length) + "\"}");
    }
  }
}

TEST_CASE("replyBase64 from a Stream") {
  struct Text : Stream {
    const char* at = "hello, board";
    size_t write(uint8_t) override { return 0; }
    int available() override { return (int)strlen(at); }
    int read() override { return *at ? *at++ : -1; }
    int peek() override { return *at ? *at : -1; }
  };
  static Text text;
  SocketClient client;
  SuperLine line(client, fakeClock);
  asker = &line;
  got.clear();
  peerGet("/log");
  REQUIRE(line.handle("confirm", [](uint32_t call, JsonVariantConst) {
    CHECK(asker->replyBase64(call, nullptr, text, 12));
    got.push_back("asked");
  }));
  line.begin("127.0.0.1", peerPort(), "/line/sreq");
  REQUIRE(gotReach(line, 1));
  run(line);
  CHECK(peerGet("/log") == "{\"t\":\"sres\",\"i\":3,\"d\":\"aGVsbG8sIGJvYXJk\"}");
}

TEST_CASE("a source that runs dry drops the connection, which is dialed again") {
  CountingClient client;
  SuperLine line(client, fakeClock);
  Bytes bytes;
  bytes.stopAt = 500;
  answerWithBytes(line, false, "value", 1000, bytes);
  CHECK_FALSE(replied);
  CHECK(peerGet("/log") == "");
  REQUIRE(reaches(line, State::Connecting));
  now += 500;
  REQUIRE(reaches(line, State::Open));
  CHECK(client.dials == 2);
}

TEST_CASE("replyBase64 for a call of an earlier connection sends nothing and never calls the source") {
  CountingClient client;
  SuperLine line(client, fakeClock);
  got.clear();
  peerGet("/log");
  asked = 0;
  REQUIRE(line.handle("confirm", [](uint32_t call, JsonVariantConst) {
    if (!asked) asked = call;
  }));
  line.begin("127.0.0.1", peerPort(), "/line/sreq");
  REQUIRE(reaches(line, State::Open));
  run(line);
  REQUIRE(asked != 0);
  client.stop();
  REQUIRE(reaches(line, State::Connecting));
  now += 500;
  REQUIRE(reaches(line, State::Open));
  run(line);
  Bytes bytes;
  CHECK_FALSE(line.replyBase64(asked, nullptr, 10, nextBytes, &bytes));
  CHECK(bytes.calls == 0);
  CHECK(peerGet("/log") == "");
}

TEST_CASE("a write that fails partway through replyBase64 drops the connection, which is dialed again") {
  // What a TLS client does when a write makes no progress for its timeout: it writes nothing and returns 0.
  struct Stalling : CountingClient {
    size_t write(const uint8_t* buf, size_t size) override { return dials == 1 && sent > 20000 ? 0 : CountingClient::write(buf, size); }
    using CountingClient::write;
  };
  Stalling client;
  SuperLine line(client, fakeClock);
  answerWithBytes(line, false, "value", 100000);
  CHECK_FALSE(replied);
  CHECK(replyBytes.at < 100000);
  REQUIRE(reaches(line, State::Connecting));
  now += 500;
  REQUIRE(reaches(line, State::Open));
  CHECK(client.dials == 2);
}

int main(int argc, char** argv) { return runTests(argc, argv); }
