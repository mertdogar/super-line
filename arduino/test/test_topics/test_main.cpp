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

int main(int argc, char** argv) { return runTests(argc, argv); }
