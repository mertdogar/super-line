#define DOCTEST_CONFIG_IMPLEMENT
#include "../line_support.h"

static std::vector<std::string> answers;

static void answered(const SuperLineResult& result) {
  std::string data;
  if (result.ok) {
    serializeJson(result.data, data);
    answers.push_back("ok " + data);
    return;
  }
  serializeJson(result.error.data, data);
  answers.push_back(std::string("err ") + result.error.code + " [" + result.error.message + "] " + data);
}

// A callback of its own per request, so a test can tell whose answer went where.
template <int N>
static void answeredAs(const SuperLineResult& result) {
  answered(result);
  answers.back() = std::to_string(N) + ": " + answers.back();
}

static bool answersReach(SuperLine& line, size_t count, unsigned long ms = 3000) {
  unsigned long start = millis();
  while (answers.size() < count && millis() - start < ms) {
    line.loop();
    delay(1);
  }
  return answers.size() >= count;
}

struct Guest {
  CountingClient client;
  SuperLine line;
  Guest() : line(client, fakeClock) {
    answers.clear();
    line.role("guest");
    line.begin("127.0.0.1", serverPort());
    REQUIRE(reaches(line, State::Open));
  }
};

struct Peer {
  CountingClient client;
  SuperLine line;
  explicit Peer(const char* path) : line(client, fakeClock) {
    answers.clear();
    line.begin("127.0.0.1", peerPort(), path);
    REQUIRE(reaches(line, State::Open));
  }
};

TEST_CASE("a request with input gets its answer") {
  Guest guest;
  JsonDocument input;
  input["text"] = "hello \"board\"";
  input["n"] = 3;
  REQUIRE(guest.line.request("echo", input, answered));
  CHECK(answers.empty());
  REQUIRE(answersReach(guest.line, 1));
  CHECK(answers[0] == "ok {\"text\":\"hello \\\"board\\\"\",\"n\":3}");
}

TEST_CASE("a request with no input sends no d, and a null input sends null") {
  Peer peer("/line/echo");
  REQUIRE(peer.line.request("time", answered));
  run(peer.line);
  CHECK(peerGet("/last") == "{\"t\":\"req\",\"i\":1,\"m\":\"time\"}");

  REQUIRE(peer.line.request("na\"me", JsonVariantConst(), answered));
  run(peer.line);
  CHECK(peerGet("/last") == "{\"t\":\"req\",\"i\":2,\"m\":\"na\\\"me\",\"d\":null}");

  Guest guest;
  REQUIRE(guest.line.request("time", answered));
  REQUIRE(answersReach(guest.line, 1));
  CHECK(answers[0].rfind("ok {\"now\":", 0) == 0);
}

TEST_CASE("the server's error reaches the callback with its code, message and data") {
  Guest guest;
  REQUIRE(guest.line.request("nope", answered));
  REQUIRE(answersReach(guest.line, 1));
  CHECK(answers[0] == "err NOT_FOUND [Unknown message: nope] null");

  JsonDocument input;
  input["text"] = 5;
  REQUIRE(guest.line.request("notify", input, answered));
  REQUIRE(answersReach(guest.line, 2));
  CHECK(answers[1].rfind("err VALIDATION [", 0) == 0);
  CHECK(answers[1].find("\"path\":[\"text\"]") != std::string::npos);
}

TEST_CASE("answers are matched by id in any order") {
  Peer peer("/line/reverse");
  JsonDocument input;
  input.set(7);
  REQUIRE(peer.line.request("first", answeredAs<1>));
  REQUIRE(peer.line.request("fail", input, answeredAs<2>));
  REQUIRE(peer.line.request("third", input, answeredAs<3>));
  run(peer.line);
  CHECK(answers.empty());
  REQUIRE(peer.line.request("go", answeredAs<4>));
  REQUIRE(answersReach(peer.line, 4));
  CHECK(answers == std::vector<std::string>{
                       "4: ok {\"m\":\"go\",\"d\":null}",
                       "3: ok {\"m\":\"third\",\"d\":7}",
                       "2: err TEAPOT [short and stout] {\"why\":7}",
                       "1: ok {\"m\":\"first\",\"d\":null}",
                   });
}

TEST_CASE("a request that outlives its timeout fails with TIMEOUT and a late answer is ignored") {
  Peer peer("/line/reverse");
  REQUIRE(peer.line.request("slow", answered, 1000));
  REQUIRE(peer.line.request("patient", answered, 0));
  now += 999;
  run(peer.line);
  CHECK(answers.empty());
  now += 1;
  run(peer.line);
  REQUIRE(answers.size() == 1);
  CHECK(answers[0] == "err TIMEOUT [] null");

  now += 10000000;
  REQUIRE(peer.line.request("go", answered));
  REQUIRE(answersReach(peer.line, 3));
  run(peer.line);
  CHECK(answers == std::vector<std::string>{
                       "err TIMEOUT [] null",
                       "ok {\"m\":\"go\",\"d\":null}",
                       "ok {\"m\":\"patient\",\"d\":null}",
                   });
}

TEST_CASE("the pending table holds eight requests and refuses the ninth until one settles") {
  Peer peer("/line/quiet");
  for (int i = 0; i < 7; i++) REQUIRE(peer.line.request("wait", answered));
  REQUIRE(peer.line.request("short", answered, 100));
  CHECK_FALSE(peer.line.request("ninth", answered));
  run(peer.line);
  CHECK(answers.empty());

  now += 100;
  run(peer.line);
  CHECK(answers.size() == 1);
  CHECK(peer.line.request("ninth", answered));
  CHECK_FALSE(peer.line.request("tenth", answered));
}

TEST_CASE("requests made before the connection opens wait and go out in order on open") {
  SocketClient client;
  SuperLine line(client, fakeClock);
  answers.clear();
  JsonDocument input;
  input.set("early");
  REQUIRE(line.request("idle", input, answered));
  line.begin("127.0.0.1", peerPort(), "/line/reverse");
  REQUIRE(line.request("connecting", answered));
  REQUIRE(line.request("go", answered));
  input.set("changed after the call");
  REQUIRE(answersReach(line, 3));
  CHECK(answers == std::vector<std::string>{
                       "ok {\"m\":\"go\",\"d\":null}",
                       "ok {\"m\":\"connecting\",\"d\":null}",
                       "ok {\"m\":\"idle\",\"d\":\"early\"}",
                   });
}

TEST_CASE("a waiting request still times out") {
  SocketClient client;
  SuperLine line(client, fakeClock);
  answers.clear();
  REQUIRE(line.request("never", answered, 500));
  now += 500;
  line.loop();
  CHECK(answers == std::vector<std::string>{"err TIMEOUT [] null"});
}

TEST_CASE("a request in flight when the connection drops fails with DISCONNECTED and is never sent again") {
  int before = seen("reqs");
  Peer peer("/line/vanish");
  REQUIRE(peer.line.request("lost", answered));
  REQUIRE(reaches(peer.line, State::Connecting));
  REQUIRE(answersReach(peer.line, 1));
  CHECK(answers[0] == "err DISCONNECTED [] null");

  REQUIRE(peer.line.request("waiting", answered));
  now += 500;
  REQUIRE(reaches(peer.line, State::Open));
  run(peer.line, 100);
  CHECK(seen("reqs") == before + 2);
  CHECK(peerGet("/last") == "{\"t\":\"req\",\"i\":2,\"m\":\"waiting\"}");
}

TEST_CASE("end fails a request in flight and keeps one that was never sent") {
  Peer peer("/line/quiet");
  REQUIRE(peer.line.request("flying", answered));
  peer.line.end();
  CHECK(answers.empty());
  REQUIRE(peer.line.request("kept", answered));
  peer.line.loop();
  CHECK(answers == std::vector<std::string>{"err DISCONNECTED [] null"});
}

TEST_CASE("a request in flight when the server closes with 4401 fails with UNAUTHORIZED") {
  Peer peer("/line/revoke");
  REQUIRE(peer.line.request("anything", answered));
  REQUIRE(reaches(peer.line, State::Refused));
  peer.line.loop();
  CHECK(answers == std::vector<std::string>{"err UNAUTHORIZED [] null"});
}

TEST_CASE("a request made before a refused connection is never sent and fails by its timeout") {
  SocketClient client;
  SuperLine line(client, fakeClock);
  answers.clear();
  line.role("device");
  line.apiKey("slp_wrong");
  line.begin("127.0.0.1", serverPort());
  REQUIRE(line.request("time", answered, 1000));
  REQUIRE(reaches(line, State::Refused));
  run(line);
  CHECK(answers.empty());
  now += 1000;
  line.loop();
  CHECK(answers == std::vector<std::string>{"err TIMEOUT [] null"});
}

TEST_CASE("a request above the outbound limit fails with BAD_REQUEST and is not sent") {
  int before = seen("reqs");
  Peer peer("/line/echo");
  std::string big(SUPERLINE_MAX_OUTBOUND, 'x');
  JsonDocument input;
  input.set(big.c_str());
  REQUIRE(peer.line.request("echo", input, answered));
  CHECK(answers.empty());
  peer.line.loop();
  CHECK(answers == std::vector<std::string>{"err BAD_REQUEST [] null"});

  std::string over(SUPERLINE_MAX_OUTBOUND - 34, 'z');
  input.set(over.c_str());
  REQUIRE(peer.line.request("echo", input, answered));
  peer.line.loop();
  CHECK(answers.size() == 2);

  // {"t":"req","i":2,"m":"echo","d":"..."} is 35 bytes around the string.
  std::string fits(SUPERLINE_MAX_OUTBOUND - 35, 'y');
  input.set(fits.c_str());
  REQUIRE(peer.line.request("echo", input, answered));
  run(peer.line, 100);
  CHECK(seen("reqs") == before + 1);
  CHECK(peerGet("/last").size() == SUPERLINE_MAX_OUTBOUND);
  CHECK(peer.line.connected());
}

TEST_CASE("an answer above the inbound limit is skipped and its request times out on a kept connection") {
  Guest guest;
  JsonDocument input;
  input["bytes"] = 12000;
  REQUIRE(guest.line.request("blob", input, answered));
  REQUIRE(answersReach(guest.line, 1));
  CHECK(answers[0].size() == 12000 + 14);

  input["bytes"] = SUPERLINE_MAX_INBOUND;
  REQUIRE(guest.line.request("blob", input, answered, 2000));
  run(guest.line, 200);
  CHECK(answers.size() == 1);
  now += 2000;
  run(guest.line);
  REQUIRE(answers.size() == 2);
  CHECK(answers[1] == "err TIMEOUT [] null");
  CHECK(guest.line.connected());
  CHECK(guest.client.dials == 1);
}

static SuperLine* chained = nullptr;
static std::string kept;

static void second(const SuperLineResult& result) { kept += result.data["step"].as<const char*>(); }

static void first(const SuperLineResult& result) {
  // The payload is only valid here: copy what is kept, then ask again from inside the callback.
  kept = result.data["step"].as<const char*>();
  JsonDocument next;
  next["step"] = "+two";
  for (int i = 0; i < SUPERLINE_MAX_PENDING; i++) REQUIRE(chained->request("echo", next, second));
  CHECK_FALSE(chained->request("echo", next, second));
}

TEST_CASE("a callback can copy its payload and make new requests, its own slot included") {
  Guest guest;
  chained = &guest.line;
  kept.clear();
  JsonDocument input;
  input["step"] = "one";
  REQUIRE(guest.line.request("echo", input, first));
  unsigned long start = millis();
  while (kept.size() < 3 + 4 * SUPERLINE_MAX_PENDING && millis() - start < 3000) {
    guest.line.loop();
    delay(1);
  }
  CHECK(kept == "one+two+two+two+two+two+two+two+two");
}

TEST_CASE("an access token connects as the role it names") {
  Guest guest;
  JsonDocument input;
  input["email"] = "board@example.com";
  input["password"] = "correct horse";
  input["displayName"] = "Board";
  static std::string token;
  static std::string userId;
  REQUIRE(guest.line.request("signUp", input, [](const SuperLineResult& result) {
    REQUIRE(result.ok);
    token = result.data["token"].as<const char*>();
    userId = result.data["userId"].as<const char*>();
  }));
  run(guest.line, 300);
  REQUIRE_FALSE(token.empty());

  SocketClient client;
  SuperLine line(client, fakeClock);
  answers.clear();
  line.role("device");
  line.token(token.c_str());
  line.begin("127.0.0.1", serverPort());
  REQUIRE(line.request("me", answered));
  REQUIRE(answersReach(line, 1));
  CHECK(answers[0] == "ok {\"userId\":\"" + userId + "\"}");
}

int main(int argc, char** argv) { return runTests(argc, argv); }
