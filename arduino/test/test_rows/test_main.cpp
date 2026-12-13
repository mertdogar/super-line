#define DOCTEST_CONFIG_IMPLEMENT
#include "../line_support.h"

#include <algorithm>
#include <functional>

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

static std::vector<std::string> results;
static void result(const SuperLineResult& result) { results.push_back(result.ok ? "ok" : result.error.code); }

static bool resultsReach(SuperLine& line, size_t count) {
  unsigned long start = millis();
  while (results.size() < count && millis() - start < 3000) {
    line.loop();
    delay(1);
  }
  return results.size() >= count;
}

static JsonDocument note(const char* id, const char* group, const char* text, int score, const char* tag = nullptr) {
  JsonDocument row;
  row["id"] = id;
  row["group"] = group;
  row["text"] = text;
  if (score < 0) row["score"] = nullptr;
  else row["score"] = score;
  JsonArray tags = row["tags"].to<JsonArray>();
  if (tag) tags.add(tag);
  return row;
}

static void put(SuperLine& line, JsonDocument row) {
  int before = answers;
  REQUIRE(line.collection("notes").insert(row.as<JsonVariantConst>(), answered));
  wait(line, before + 1);
}

static std::vector<std::string> ids(const std::string& event = "snapshot ") {
  std::vector<std::string> out;
  for (const std::string& line : got) {
    if (line.rfind(event, 0) == 0) out.push_back(line.substr(event.size(), line.find(' ', event.size()) - event.size()));
  }
  return out;
}

TEST_CASE("insert, update and remove reach the server and come back as live changes") {
  Guest guest;
  results.clear();
  REQUIRE(guest.line.collection("notes").where("group", "w1").subscribe(row));
  REQUIRE(gotReach(guest.line, 1));
  CHECK(got[0] == "ready");

  REQUIRE(guest.line.collection("notes").insert(note("w1a", "w1", "first", 1).as<JsonVariantConst>(), result));
  REQUIRE(gotReach(guest.line, 2));
  CHECK(got[1] == "upsert w1a {\"id\":\"w1a\",\"group\":\"w1\",\"text\":\"first\",\"score\":1,\"tags\":[]}");
  REQUIRE(guest.line.collection("notes").update(note("w1a", "w1", "second", 2).as<JsonVariantConst>(), result));
  REQUIRE(gotReach(guest.line, 3));
  CHECK(got[2] == "upsert w1a {\"id\":\"w1a\",\"group\":\"w1\",\"text\":\"second\",\"score\":2,\"tags\":[]}");
  REQUIRE(guest.line.collection("notes").remove("w1a", result));
  REQUIRE(gotReach(guest.line, 4));
  CHECK(got[3] == "remove w1a");
  REQUIRE(resultsReach(guest.line, 3));
  CHECK(results == std::vector<std::string>{"ok", "ok", "ok"});
}

TEST_CASE("a write needs no callback, and a row without a string key is not sent") {
  Guest guest;
  REQUIRE(guest.line.collection("notes").where("group", "w2").subscribe(row));
  REQUIRE(gotReach(guest.line, 1));
  REQUIRE(guest.line.collection("notes").insert(note("w2a", "w2", "quiet", 1).as<JsonVariantConst>()));
  REQUIRE(gotReach(guest.line, 2));
  CHECK(got[1].rfind("upsert w2a", 0) == 0);

  JsonDocument keyless;
  keyless["text"] = "no id";
  CHECK_FALSE(guest.line.collection("notes").insert(keyless.as<JsonVariantConst>(), result));
  keyless["id"] = 7;
  CHECK_FALSE(guest.line.collection("notes").update(keyless.as<JsonVariantConst>(), result));
}

TEST_CASE("the server refuses a write its policy or schema does not allow") {
  Guest guest;
  results.clear();
  JsonDocument reading;
  reading["id"] = "w3";
  reading["room"] = "a";
  reading["value"] = 1;
  REQUIRE(guest.line.collection("readings").insert(reading.as<JsonVariantConst>(), result));
  JsonDocument wrong;
  wrong["id"] = "w3b";
  wrong["group"] = "w3";
  REQUIRE(guest.line.collection("notes").insert(wrong.as<JsonVariantConst>(), result));
  REQUIRE(resultsReach(guest.line, 2));
  CHECK(results == std::vector<std::string>{"FORBIDDEN", "VALIDATION"});
}

TEST_CASE("a batch is applied whole or not at all") {
  Guest guest;
  results.clear();
  REQUIRE(guest.line.collection("notes").where("group", "w4").subscribe(row));
  REQUIRE(gotReach(guest.line, 1));

  JsonDocument wrong;
  wrong["id"] = "w4x";
  wrong["group"] = "w4";
  SuperLineBatch bad = guest.line.batch();
  REQUIRE(bad.insert("notes", note("w4a", "w4", "kept out", 1).as<JsonVariantConst>()));
  REQUIRE(bad.insert("notes", wrong.as<JsonVariantConst>()));
  REQUIRE(bad.send(result));
  REQUIRE(resultsReach(guest.line, 1));
  CHECK(results[0] == "VALIDATION");

  SuperLineBatch good = guest.line.batch();
  REQUIRE(good.insert("notes", note("w4b", "w4", "one", 1).as<JsonVariantConst>()));
  REQUIRE(good.insert("notes", note("w4c", "w4", "two", 2).as<JsonVariantConst>()));
  REQUIRE(good.remove("notes", "w4b"));
  REQUIRE(good.send(result));
  REQUIRE(resultsReach(guest.line, 2));
  CHECK(results[1] == "ok");
  run(guest.line);
  guest.line.collection("notes").unsubscribe();
  got.clear();
  REQUIRE(guest.line.collection("notes").where("group", "w4").subscribe(row));
  REQUIRE(gotReach(guest.line, 2));
  CHECK(got[0].rfind("snapshot w4c", 0) == 0);
  CHECK(got[1] == "ready");

  CHECK_FALSE(guest.line.batch().send(result));
}

TEST_CASE("the frames: one cbat with its ops, sent on open when made before it") {
  CountingClient client;
  SuperLine line(client, fakeClock);
  peerGet("/log");
  JsonDocument item;
  item["key"] = "k1";
  item["n"] = 1;
  SuperLineBatch batch = line.batch();
  REQUIRE(batch.insert("items", item.as<JsonVariantConst>(), "key"));
  REQUIRE(batch.remove("other", "gone"));
  REQUIRE(batch.send());
  REQUIRE(line.collection("items").key("key").update(item.as<JsonVariantConst>()));
  line.begin("127.0.0.1", peerPort(), "/line/quiet");
  REQUIRE(reaches(line, State::Open));
  run(line);
  CHECK(peerGet("/log") ==
        "{\"t\":\"cbat\",\"i\":1,\"ops\":[{\"op\":\"insert\",\"n\":\"items\",\"id\":\"k1\",\"d\":{\"key\":\"k1\",\"n\":1}},"
        "{\"op\":\"delete\",\"n\":\"other\",\"id\":\"gone\"}]}\n"
        "{\"t\":\"cbat\",\"i\":2,\"ops\":[{\"op\":\"update\",\"n\":\"items\",\"id\":\"k1\",\"d\":{\"key\":\"k1\",\"n\":1}}]}");
}

TEST_CASE("every kind of term keeps the same rows on the server and on the board") {
  typedef std::vector<std::string> Ids;
  typedef SuperLineQuery Q;
  static const char* const texts[] = {"beta", "gamma"};
  struct Case {
    const char* name;
    std::function<Q(Q)> build;
    Ids expected;
  };
  std::vector<Case> cases = {
      {"gt", [](Q q) { return q.where("score", SuperLineOp::Gt, 1); }, {"q1b", "q1c"}},
      {"gte and lt", [](Q q) { return q.where("score", SuperLineOp::Gte, 5).where("score", SuperLineOp::Lt, 9); }, {"q1b"}},
      {"lte with a fraction", [](Q q) { return q.where("score", SuperLineOp::Lte, 1.5); }, {"q1a"}},
      {"neq", [](Q q) { return q.where("score", SuperLineOp::Neq, 5); }, {"q1a", "q1c", "q1d"}},
      {"a number against a string", [](Q q) { return q.where("text", SuperLineOp::Gt, 0); }, {}},
      {"lt on strings", [](Q q) { return q.where("text", SuperLineOp::Lt, "b"); }, {"q1a", "q1c"}},
      {"like", [](Q q) { return q.where("text", SuperLineOp::Like, "al%"); }, {"q1c"}},
      {"ilike", [](Q q) { return q.where("text", SuperLineOp::Ilike, "AL%"); }, {"q1a", "q1c"}},
      {"like with _", [](Q q) { return q.where("text", SuperLineOp::Like, "_et_"); }, {"q1b"}},
      {"like with % in the middle", [](Q q) { return q.where("text", SuperLineOp::Like, "%m%a"); }, {"q1d"}},
      {"like with no wildcard", [](Q q) { return q.where("text", SuperLineOp::Like, "bet"); }, {}},
      {"has", [](Q q) { return q.where("tags", SuperLineOp::Has, "red"); }, {"q1a", "q1d"}},
      {"has on a field that is no array", [](Q q) { return q.where("text", SuperLineOp::Has, "beta"); }, {}},
      {"null", [](Q q) { return q.whereNull("score"); }, {"q1d"}},
      {"not null", [](Q q) { return q.whereNotNull("score"); }, {"q1a", "q1b", "q1c"}},
      {"null on a field no row has", [](Q q) { return q.whereNull("nothere"); }, {}},
      {"neq on a field no row has", [](Q q) { return q.where("nothere", SuperLineOp::Neq, 1); }, {"q1a", "q1b", "q1c", "q1d"}},
      {"not like", [](Q q) { return q.whereNot("text", SuperLineOp::Like, "%a"); }, {"q1c"}},
      {"not in", [](Q q) { return q.whereNotIn("text", texts); }, {"q1a", "q1c"}},
      {"not eq", [](Q q) { return q.whereNot("score", 9); }, {"q1a", "q1b", "q1d"}},
      {"two sets", [](Q q) { return q.where("score", 1).orElse().where("group", "q1").where("score", SuperLineOp::Gt, 8); }, {"q1a", "q1c"}},
  };

  {
    Guest guest;
    put(guest.line, note("q1a", "q1", "Alpha", 1, "red"));
    put(guest.line, note("q1b", "q1", "beta", 5, "blue"));
    put(guest.line, note("q1c", "q1", "alto", 9));
    put(guest.line, note("q1d", "q1", "gamma", -1, "red"));
    for (const Case& c : cases) {
      CAPTURE(c.name);
      guest.line.collection("notes").unsubscribe();
      got.clear();
      REQUIRE(c.build(guest.line.collection("notes").where("group", "q1")).orderBy("id").subscribe(row));
      REQUIRE(gotReach(guest.line, c.expected.size() + 1));
      CHECK(ids("snapshot ") == c.expected);
    }
  }
  for (const Case& c : cases) {
    CAPTURE(c.name);
    Peer peer("/line/notes");
    REQUIRE(c.build(peer.line.collection("notes").where("group", "q1")).subscribe(row));
    REQUIRE(gotReach(peer.line, 5));
    CHECK(ids("upsert ") == c.expected);
  }
}

TEST_CASE("a character outside the basic plane counts as two for _, as on the server") {
  Guest guest;
  put(guest.line, note("q2a", "q2", "b\xF0\x9F\x98\x80", 1));
  put(guest.line, note("q2b", "q2", "bx", 1));
  REQUIRE(guest.line.collection("notes").where("group", "q2").where("text", SuperLineOp::Like, "b__").subscribe(row));
  REQUIRE(gotReach(guest.line, 2));
  CHECK(got[0].rfind("snapshot q2a", 0) == 0);
  guest.line.collection("notes").unsubscribe();
  got.clear();

  REQUIRE(guest.line.collection("notes").where("group", "q2").where("text", SuperLineOp::Like, "b_").subscribe(row));
  REQUIRE(gotReach(guest.line, 2));
  CHECK(got[0].rfind("snapshot q2b", 0) == 0);
  REQUIRE(guest.line.collection("notes").update(note("q2b", "q2", "b\xF0\x9F\x98\x80", 1).as<JsonVariantConst>()));
  REQUIRE(gotReach(guest.line, 3));
  CHECK(got[2] == "remove q2b");
}

TEST_CASE("orderBy and offset shape the snapshot") {
  Guest guest;
  put(guest.line, note("q3a", "q3", "x", 2));
  put(guest.line, note("q3b", "q3", "x", 7));
  put(guest.line, note("q3c", "q3", "y", 4));
  REQUIRE(guest.line.collection("notes").where("group", "q3").orderBy("text", true).orderBy("score", true).offset(1).limit(2).subscribe(row));
  REQUIRE(gotReach(guest.line, 3));
  CHECK(ids() == std::vector<std::string>{"q3b", "q3a"});
}

TEST_CASE("the frames: sets become an or, a negated term a not, and the order and offset ride along") {
  Peer peer("/line/quiet");
  REQUIRE(peer.line.collection("items")
              .where("kind", "a")
              .whereNot("name", SuperLineOp::Ilike, "x%")
              .orElse()
              .whereNull("kind")
              .orElse()
              .orElse()
              .where("tags", SuperLineOp::Has, 3)
              .orderBy("name")
              .orderBy("n", true)
              .offset(5)
              .subscribe(row));
  run(peer.line);
  CHECK(peerGet("/log") ==
        "{\"t\":\"csub\",\"i\":1,\"n\":\"items\",\"s\":1,\"q\":{\"filter\":{\"op\":\"or\",\"args\":["
        "{\"op\":\"and\",\"args\":[{\"op\":\"eq\",\"field\":\"kind\",\"value\":\"a\"},"
        "{\"op\":\"not\",\"arg\":{\"op\":\"ilike\",\"field\":\"name\",\"pattern\":\"x%\"}}]},"
        "{\"op\":\"eq\",\"field\":\"kind\",\"value\":null},{\"op\":\"has\",\"field\":\"tags\",\"value\":3}]},"
        "\"orderBy\":[{\"field\":\"name\",\"dir\":\"asc\"},{\"field\":\"n\",\"dir\":\"desc\"}],\"offset\":5}}");
}

TEST_CASE("a term its operator cannot take, or one order field too many, is refused at the call") {
  Guest guest;
  CHECK_FALSE(guest.line.collection("notes").where("text", SuperLineOp::Like, 3).subscribe(row));
  CHECK_FALSE(guest.line.collection("notes").where("score", SuperLineOp::Gt, true).subscribe(row));
  CHECK_FALSE(guest.line.collection("notes").where("text", SuperLineOp::In, "a").subscribe(row));
  SuperLineQuery query = guest.line.collection("notes");
  for (int i = 0; i < SUPERLINE_MAX_ORDER + 1; i++) query.orderBy("id");
  CHECK_FALSE(query.subscribe(row));
}

int main(int argc, char** argv) { return runTests(argc, argv); }
