#define DOCTEST_CONFIG_IMPLEMENT
#include "../line_support.h"

#include <algorithm>

static std::vector<std::string> got;

static void row(const SuperLineRow& row) {
  static const char* names[] = {"snapshot", "ready", "upsert", "remove"};
  std::string text = names[(int)row.event];
  if (row.id) text += std::string(" ") + row.id;
  if (!row.data.isNull()) {
    std::string data;
    serializeJson(row.data, data);
    text += " " + data;
  }
  got.push_back(text);
}

static void refused(const SuperLineError& error) { got.push_back(std::string("refused ") + error.code); }

static bool gotReach(SuperLine& line, size_t count, unsigned long ms = 3000) {
  unsigned long start = millis();
  while (got.size() < count && millis() - start < ms) {
    line.loop();
    delay(1);
  }
  return got.size() >= count;
}

static int answers = 0;
static void answered(const SuperLineResult& result) {
  REQUIRE(result.ok);
  answers++;
}

static void wait(SuperLine& line, int count) {
  unsigned long start = millis();
  while (answers < count && millis() - start < 3000) {
    line.loop();
    delay(1);
  }
  REQUIRE(answers >= count);
}

static void set(SuperLine& line, const char* id, const char* room, int value) {
  JsonDocument input;
  input["id"] = id;
  input["room"] = room;
  input["value"] = value;
  int before = answers;
  REQUIRE(line.request("setReading", input, answered));
  wait(line, before + 1);
}

static void remove(SuperLine& line, const char* id) {
  JsonDocument input;
  input["id"] = id;
  int before = answers;
  REQUIRE(line.request("removeReading", input, answered));
  wait(line, before + 1);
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

TEST_CASE("the snapshot arrives row by row, filtered and limited, then ready") {
  Guest guest;
  set(guest.line, "s1", "snap", 1);
  set(guest.line, "s2", "snap", 2);
  set(guest.line, "s3", "elsewhere", 3);
  REQUIRE(guest.line.collection("readings").where("room", "snap").subscribe(row));
  REQUIRE(gotReach(guest.line, 3));
  std::sort(got.begin(), got.begin() + 2);
  CHECK(got[0] == "snapshot s1 {\"id\":\"s1\",\"room\":\"snap\",\"value\":1}");
  CHECK(got[1] == "snapshot s2 {\"id\":\"s2\",\"room\":\"snap\",\"value\":2}");
  CHECK(got[2] == "ready");

  guest.line.collection("readings").unsubscribe();
  got.clear();
  REQUIRE(guest.line.collection("readings").where("room", "snap").limit(1).subscribe(row));
  REQUIRE(gotReach(guest.line, 2));
  CHECK(got[0].rfind("snapshot s", 0) == 0);
  CHECK(got[1] == "ready");
}

TEST_CASE("live changes are upserts, and a row that leaves the filter or is deleted is a remove") {
  Guest guest;
  REQUIRE(guest.line.collection("readings").where("room", "live").where("value", 7).subscribe(row));
  REQUIRE(gotReach(guest.line, 1));
  CHECK(got[0] == "ready");

  set(guest.line, "l1", "live", 7);
  REQUIRE(gotReach(guest.line, 2));
  CHECK(got[1] == "upsert l1 {\"id\":\"l1\",\"room\":\"live\",\"value\":7}");

  set(guest.line, "l1", "live", 8);
  REQUIRE(gotReach(guest.line, 3));
  CHECK(got[2] == "remove l1");

  set(guest.line, "l1", "live", 7);
  REQUIRE(gotReach(guest.line, 4));
  remove(guest.line, "l1");
  REQUIRE(gotReach(guest.line, 5));
  CHECK(got[4] == "remove l1");
}

TEST_CASE("after unsubscribe nothing is delivered") {
  Guest guest;
  REQUIRE(guest.line.collection("readings").where("room", "gone").subscribe(row));
  REQUIRE(gotReach(guest.line, 1));
  guest.line.collection("readings").unsubscribe();
  set(guest.line, "g1", "gone", 1);
  run(guest.line, 150);
  CHECK(got.size() == 1);
}

TEST_CASE("a reconnect delivers a fresh snapshot") {
  Guest guest;
  set(guest.line, "c1", "again", 1);
  REQUIRE(guest.line.collection("readings").where("room", "again").subscribe(row));
  REQUIRE(gotReach(guest.line, 2));

  REQUIRE(guest.line.request("drop", nullptr));
  REQUIRE(reaches(guest.line, State::Connecting));
  now += 500;
  REQUIRE(reaches(guest.line, State::Open));
  REQUIRE(gotReach(guest.line, 4));
  CHECK(got[2] == got[0]);
  CHECK(got[3] == "ready");
  set(guest.line, "c2", "again", 2);
  REQUIRE(gotReach(guest.line, 5));
  CHECK(got[4].rfind("upsert c2", 0) == 0);
}

TEST_CASE("an unknown collection is refused and its slot is free again") {
  Guest guest;
  REQUIRE(guest.line.collection("nothing").subscribe(row, refused));
  REQUIRE(gotReach(guest.line, 1));
  CHECK(got[0] == "refused NOT_FOUND");
  for (int i = 0; i < SUPERLINE_MAX_ROW_SUBS; i++) {
    static std::string names[SUPERLINE_MAX_ROW_SUBS];
    names[i] = "name" + std::to_string(i);
    CHECK(guest.line.collection(names[i].c_str()).subscribe(row));
  }
  CHECK_FALSE(guest.line.collection("one-too-many").subscribe(row));
}

TEST_CASE("the frames: one csub with its query, the same s after a reconnect, and a cuns") {
  CountingClient client;
  SuperLine line(client, fakeClock);
  got.clear();
  peerGet("/log");
  REQUIRE(line.collection("readings").where("room", "a").where("meta.on", true).where("value", 2.5).limit(20).subscribe(row));
  line.begin("127.0.0.1", peerPort(), "/line/quiet");
  REQUIRE(reaches(line, State::Open));
  run(line);
  CHECK(peerGet("/log") ==
        "{\"t\":\"csub\",\"i\":1,\"n\":\"readings\",\"s\":1,\"q\":{\"filter\":{\"op\":\"and\",\"args\":["
        "{\"op\":\"eq\",\"field\":\"room\",\"value\":\"a\"},{\"op\":\"eq\",\"field\":\"meta.on\",\"value\":true},"
        "{\"op\":\"eq\",\"field\":\"value\",\"value\":2.5}]},\"limit\":20}}");

  client.stop();
  REQUIRE(reaches(line, State::Connecting));
  now += 500;
  REQUIRE(reaches(line, State::Open));
  line.collection("readings").unsubscribe();
  REQUIRE(line.collection("all").subscribe(row));
  run(line);
  std::string log = peerGet("/log");
  CHECK(log.rfind("{\"t\":\"csub\",\"i\":2,\"n\":\"readings\",\"s\":1,", 0) == 0);
  CHECK(log.find("\n{\"t\":\"cuns\",\"n\":\"readings\",\"s\":1}\n{\"t\":\"csub\",\"i\":3,\"n\":\"all\",\"s\":2,\"q\":{}}") != std::string::npos);
}

TEST_CASE("a change that arrives before the snapshot is delivered after it") {
  Peer peer("/line/rows");
  REQUIRE(peer.line.collection("readings").where("room", "a").subscribe(row));
  REQUIRE(gotReach(peer.line, 4));
  CHECK(got[0] == "snapshot r1 {\"id\":\"r1\",\"room\":\"a\",\"value\":1}");
  CHECK(got[1] == "snapshot r2 {\"id\":\"r2\",\"room\":\"a\",\"value\":5}");
  CHECK(got[2] == "ready");
  CHECK(got[3] == "upsert r1 {\"id\":\"r1\",\"room\":\"a\",\"value\":2}");
  run(peer.line);
  CHECK(got.size() == 4);
}

TEST_CASE("more early changes than the buffer holds redial for a fresh snapshot") {
  Peer peer("/line/flood");
  REQUIRE(peer.line.collection("readings").subscribe(row));
  REQUIRE(reaches(peer.line, State::Connecting));
  CHECK(peer.client.dials == 1);
  CHECK(got.empty());
}

TEST_CASE("a subscription with no answer is refused with TIMEOUT") {
  Peer peer("/line/quiet");
  REQUIRE(peer.line.collection("readings").subscribe(row, refused));
  run(peer.line);
  now += 29999;
  run(peer.line);
  CHECK(got.empty());
  now += 1;
  REQUIRE(gotReach(peer.line, 1));
  CHECK(got[0] == "refused TIMEOUT");
  run(peer.line);
  CHECK(peerGet("/log").find("{\"t\":\"cuns\",\"n\":\"readings\",\"s\":") != std::string::npos);
}

TEST_CASE("whereIn keeps rows whose field is one of the strings, in the snapshot and live") {
  Guest guest;
  set(guest.line, "i1", "north", 1);
  set(guest.line, "i2", "south", 2);
  set(guest.line, "i3", "west", 3);
  static const char* const rooms[] = {"north", "south"};
  REQUIRE(guest.line.collection("readings").whereIn("room", rooms).subscribe(row));
  REQUIRE(gotReach(guest.line, 3));
  std::sort(got.begin(), got.begin() + 2);
  CHECK(got[0] == "snapshot i1 {\"id\":\"i1\",\"room\":\"north\",\"value\":1}");
  CHECK(got[1] == "snapshot i2 {\"id\":\"i2\",\"room\":\"south\",\"value\":2}");
  CHECK(got[2] == "ready");

  set(guest.line, "i3", "south", 3);
  REQUIRE(gotReach(guest.line, 4));
  CHECK(got[3] == "upsert i3 {\"id\":\"i3\",\"room\":\"south\",\"value\":3}");
  set(guest.line, "i1", "west", 1);
  REQUIRE(gotReach(guest.line, 5));
  CHECK(got[4] == "remove i1");
}

TEST_CASE("whereIn is sent as an in filter") {
  Peer peer("/line/quiet");
  static const char* const ids[] = {"a", "b"};
  REQUIRE(peer.line.collection("items").whereIn("id", ids).subscribe(row));
  run(peer.line);
  CHECK(peerGet("/log") == "{\"t\":\"csub\",\"i\":1,\"n\":\"items\",\"s\":1,\"q\":{\"filter\":{\"op\":\"in\",\"field\":\"id\",\"values\":[\"a\",\"b\"]}}}");
}

TEST_CASE("more filter terms than the table holds is refused at the call") {
  Guest guest;
  SuperLineQuery query = guest.line.collection("readings");
  for (int i = 0; i < SUPERLINE_MAX_TERMS + 1; i++) query.where("room", "a");
  CHECK_FALSE(query.subscribe(row));
}

int main(int argc, char** argv) { return runTests(argc, argv); }
