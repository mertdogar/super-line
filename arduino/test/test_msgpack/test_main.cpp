#define DOCTEST_CONFIG_IMPLEMENT
#include "../line_support.h"

#include <algorithm>

static std::vector<std::string> got;

static std::string text(JsonVariantConst data) {
  std::string out;
  serializeJson(data, out);
  return out;
}

static void answered(const SuperLineResult& result) {
  got.push_back(result.ok ? "ok " + text(result.data) : std::string("error ") + result.error.code);
}
static void delivered(JsonVariantConst data) { got.push_back("data " + text(data)); }
static void row(const SuperLineRow& row) {
  static const char* names[] = {"snapshot", "ready", "upsert", "remove"};
  got.push_back(std::string(names[(int)row.event]) + (row.id ? std::string(" ") + row.id : "") +
                (row.data.isNull() ? "" : " " + text(row.data)));
}

static bool gotReach(SuperLine& line, size_t count, unsigned long ms = 3000) {
  unsigned long start = millis();
  while (got.size() < count && millis() - start < ms) {
    line.loop();
    delay(1);
  }
  return got.size() >= count;
}

struct Packed {
  CountingClient client;
  SuperLine line;
  explicit Packed(bool packed = true) : line(client, fakeClock) {
    got.clear();
    line.role("guest");
    if (packed) line.msgpack();
    line.begin("127.0.0.1", serverPort());
    REQUIRE(reaches(line, State::Open));
  }
};

TEST_CASE("requests answer over MessagePack: no input, an input, an error") {
  Packed packed;
  REQUIRE(packed.line.request("time", answered));
  REQUIRE(gotReach(packed.line, 1));
  CHECK(got[0].rfind("ok {\"now\":17", 0) == 0);  // a 64-bit integer survives

  JsonDocument input;
  input["text"] = "héllo";
  input["real"] = 2.5;
  input["negative"] = -3;
  input["flag"] = true;
  input["nothing"] = nullptr;
  input["list"][0] = 1;
  input["list"][1]["deep"] = "x";
  REQUIRE(packed.line.request("echo", input, answered));
  REQUIRE(gotReach(packed.line, 2));
  CHECK(got[1] == "ok " + text(input));

  JsonDocument wrong;
  wrong["text"] = 5;
  REQUIRE(packed.line.request("notify", wrong, answered));
  REQUIRE(gotReach(packed.line, 3));
  CHECK(got[2] == "error VALIDATION");
}

TEST_CASE("events, topics and rows arrive over MessagePack") {
  Packed packed;
  REQUIRE(packed.line.on("notice", delivered));
  JsonDocument input;
  input["text"] = "hi";
  REQUIRE(packed.line.request("notify", input, nullptr));
  REQUIRE(gotReach(packed.line, 1));
  CHECK(got[0] == "data {\"text\":\"hi\"}");

  REQUIRE(packed.line.subscribe("tick", delivered));
  REQUIRE(gotReach(packed.line, 2));
  CHECK(got[1].rfind("data {\"n\":", 0) == 0);
  packed.line.unsubscribe("tick");
  run(packed.line);
  got.clear();

  REQUIRE(packed.line.collection("readings").where("room", "packed").where("value", 4).subscribe(row));
  REQUIRE(gotReach(packed.line, 1));
  CHECK(got[0] == "ready");
  JsonDocument reading;
  reading["id"] = "p1";
  reading["room"] = "packed";
  reading["value"] = 4;
  REQUIRE(packed.line.request("setReading", reading, nullptr));
  REQUIRE(gotReach(packed.line, 2));
  CHECK(got[1] == "upsert p1 {\"id\":\"p1\",\"room\":\"packed\",\"value\":4}");
  reading["value"] = 5;
  REQUIRE(packed.line.request("setReading", reading, nullptr));
  REQUIRE(gotReach(packed.line, 3));
  CHECK(got[2] == "remove p1");
}

TEST_CASE("writes and a richer query work over MessagePack") {
  Packed packed;
  REQUIRE(packed.line.collection("notes").where("group", "packed").where("score", SuperLineOp::Gt, 2).orElse().where("group", "packed").whereNull("score").subscribe(row));
  REQUIRE(gotReach(packed.line, 1));
  CHECK(got[0] == "ready");
  JsonDocument note;
  note["id"] = "pn1";
  note["group"] = "packed";
  note["text"] = "hi";
  note["score"] = 3;
  note["tags"].to<JsonArray>();
  REQUIRE(packed.line.collection("notes").insert(note.as<JsonVariantConst>(), answered));
  REQUIRE(gotReach(packed.line, 3));
  std::sort(got.begin() + 1, got.end());
  CHECK(got[1] == "ok null");
  CHECK(got[2] == "upsert pn1 {\"id\":\"pn1\",\"group\":\"packed\",\"text\":\"hi\",\"score\":3,\"tags\":[]}");
  REQUIRE(packed.line.collection("notes").remove("pn1"));
  REQUIRE(gotReach(packed.line, 4));
  CHECK(got[3] == "remove pn1");
}

TEST_CASE("the keepalive and a reconnect work over MessagePack") {
  Packed packed;
  for (int i = 0; i < 3; i++) {
    now += SUPERLINE_KEEPALIVE_MS;
    run(packed.line, 150);
    CHECK(packed.line.state() == State::Open);
  }
  CHECK(packed.client.dials == 1);

  REQUIRE(packed.line.request("drop", nullptr));
  REQUIRE(reaches(packed.line, State::Connecting));
  now += 500;
  REQUIRE(reaches(packed.line, State::Open));
  REQUIRE(packed.line.request("time", answered));
  REQUIRE(gotReach(packed.line, 1));
}

TEST_CASE("an API key identity connects over MessagePack") {
  CountingClient client;
  SuperLine line(client, fakeClock);
  got.clear();
  line.role("device");
  line.apiKey(testEnv("SUPERLINE_TEST_API_KEY"));
  line.msgpack();
  line.begin("127.0.0.1", serverPort());
  REQUIRE(reaches(line, State::Open));
  REQUIRE(line.request("me", answered));
  REQUIRE(gotReach(line, 1));
  CHECK(got[0].rfind("ok {\"userId\":\"", 0) == 0);
}

TEST_CASE("an encoding the server does not list never opens") {
  CountingClient client;
  SuperLine line(client, fakeClock);
  line.role("guest");
  line.msgpack("cbor");
  line.begin("127.0.0.1", serverPort());
  run(line, 300);
  CHECK(line.state() == State::Connecting);
}

// The bytes of one exchange after the upgrade: a request with a small reading, and a 20-row snapshot.
struct Cost {
  size_t sent, received;
};

static Cost exchange(bool packed, const char* room) {
  Packed peer(packed);
  size_t sent = peer.client.sent, received = peer.client.received;
  for (int i = 0; i < 20; i++) {
    JsonDocument reading;
    std::string id = std::string(room) + std::to_string(i);
    reading["id"] = id;
    reading["room"] = room;
    reading["value"] = 20.5 + i;
    REQUIRE(peer.line.request("setReading", reading, answered));
    REQUIRE(gotReach(peer.line, (size_t)i + 1));
  }
  Cost writes = {peer.client.sent - sent, peer.client.received - received};
  sent = peer.client.sent;
  received = peer.client.received;
  got.clear();
  REQUIRE(peer.line.collection("readings").where("room", room).subscribe(row));
  REQUIRE(gotReach(peer.line, 21));
  MESSAGE(std::string(packed ? "MessagePack" : "JSON") << ": 20 setReading requests sent " << writes.sent << " B, answers " << writes.received
                                            << " B; csub sent " << peer.client.sent - sent << " B, 20-row snapshot "
                                            << peer.client.received - received << " B");
  return {writes.sent + peer.client.sent - sent, writes.received + peer.client.received - received};
}

TEST_CASE("the same exchange takes fewer bytes in MessagePack than in JSON") {
  Cost json = exchange(false, "costj");
  Cost packed = exchange(true, "costp");
  CHECK(packed.sent < json.sent);
  CHECK(packed.received < json.received);
}

TEST_CASE("a snapshot larger than the inbound limit arrives row by row, in JSON and in MessagePack") {
  {
    Packed seeder(false);
    for (int i = 0; i < 700; i++) {
      JsonDocument reading;
      reading["id"] = "big" + std::to_string(i);
      reading["room"] = "big";
      reading["value"] = i;
      REQUIRE(seeder.line.request("setReading", reading, answered));
      REQUIRE(gotReach(seeder.line, (size_t)i + 1));
    }
  }
  for (bool packed : {false, true}) {
    Packed peer(packed);
    size_t before = peer.client.received;
    REQUIRE(peer.line.collection("readings").where("room", "big").subscribe(row));
    REQUIRE(gotReach(peer.line, 701));
    CHECK(peer.client.received - before > SUPERLINE_MAX_INBOUND);
    CHECK(got[700] == "ready");
    std::sort(got.begin(), got.begin() + 700);
    CHECK(got[0] == "snapshot big0 {\"id\":\"big0\",\"room\":\"big\",\"value\":0}");
    CHECK(std::unique(got.begin(), got.begin() + 700) == got.begin() + 700);

    // the connection is in step after the snapshot
    got.clear();
    REQUIRE(peer.line.request("time", answered));
    REQUIRE(gotReach(peer.line, 1));
    CHECK(got[0].rfind("ok {", 0) == 0);
  }
}

int main(int argc, char** argv) { return runTests(argc, argv); }
