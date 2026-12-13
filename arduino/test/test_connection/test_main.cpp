#define DOCTEST_CONFIG_IMPLEMENT
#include "../line_support.h"

TEST_CASE("a guest connects") {
  CountingClient client;
  SuperLine line(client, fakeClock);
  states.clear();
  line.onState(record);
  CHECK(line.state() == State::Idle);
  CHECK_FALSE(line.connected());

  line.role("guest");
  line.begin("127.0.0.1", serverPort());
  CHECK(line.state() == State::Connecting);
  REQUIRE(reaches(line, State::Open));
  CHECK(line.connected());
  CHECK(states == std::vector<State>{State::Connecting, State::Open});
  CHECK(client.dials == 1);

  line.end();
  CHECK(line.state() == State::Idle);
  CHECK_FALSE(client.connected());
  now += 120000;
  run(line);
  CHECK(client.dials == 1);
}

TEST_CASE("an API key connects as its role, with or without the role named") {
  SocketClient client;
  SuperLine line(client, fakeClock);
  line.apiKey(testEnv("SUPERLINE_TEST_API_KEY"));
  line.begin("127.0.0.1", serverPort());
  REQUIRE(reaches(line, State::Open));

  line.role("device");
  line.begin("127.0.0.1", serverPort());
  REQUIRE(reaches(line, State::Open));
}

TEST_CASE("a refused credential ends in Refused and is not retried until begin") {
  CountingClient client;
  SuperLine line(client, fakeClock);
  states.clear();
  line.onState(record);
  line.role("device");
  line.apiKey("slp_wrong");
  line.begin("127.0.0.1", serverPort());
  REQUIRE(reaches(line, State::Refused));
  CHECK(states == std::vector<State>{State::Connecting, State::Refused});
  CHECK_FALSE(line.connected());

  now += 120000;
  run(line);
  CHECK(client.dials == 1);

  line.begin("127.0.0.1", serverPort());
  REQUIRE(reaches(line, State::Refused));
  CHECK(client.dials == 2);
}

TEST_CASE("role and credential are URL-encoded into the query") {
  SocketClient client;
  SuperLine line(client, fakeClock);
  line.role("a b&c");
  line.token("x/y=z?");
  line.begin("127.0.0.1", peerPort(), "/line/query");
  REQUIRE(reaches(line, State::Open));

  line.begin("127.0.0.1", peerPort(), "/line/query?first=1");
  REQUIRE(reaches(line, State::Open));
}

TEST_CASE("a jwt is sent as the jwt parameter") {
  SocketClient client;
  SuperLine line(client, fakeClock);
  line.jwt("a.b.c");
  line.begin("127.0.0.1", peerPort(), "/line/jwt");
  REQUIRE(reaches(line, State::Open));
}

TEST_CASE("a dropped connection reopens") {
  CountingClient client;
  SuperLine line(client, fakeClock);
  states.clear();
  line.onState(record);
  line.begin("127.0.0.1", peerPort(), "/line/vanish");
  REQUIRE(reaches(line, State::Open));
  REQUIRE(reaches(line, State::Connecting));
  CHECK(client.dials == 1);

  now += 500;
  REQUIRE(reaches(line, State::Open));
  CHECK(client.dials == 2);
  CHECK(states == std::vector<State>{State::Connecting, State::Open, State::Connecting, State::Open});
}

TEST_CASE("a failed dial is retried with a growing, capped, jittered delay") {
  CountingClient client;
  SuperLine line(client, fakeClock);
  line.begin("127.0.0.1", peerPort(), "/status");
  run(line);
  REQUIRE(client.dials == 1);
  CHECK(line.state() == State::Connecting);

  unsigned long raw = 500;
  for (int dial = 2; dial <= 9; dial++) {
    now += raw / 2 - 1;
    run(line);
    CHECK(client.dials == dial - 1);
    now += raw / 2 + 1;
    run(line);
    REQUIRE(client.dials == dial);
    if (raw < 30000) raw *= 2;
    if (raw > 30000) raw = 30000;
  }
  CHECK(raw == 30000);
  CHECK(line.state() == State::Connecting);
}

TEST_CASE("a host that cannot be reached is retried") {
  CountingClient client;
  SuperLine line(client, fakeClock);
  line.begin("127.0.0.1", 1);
  run(line, 20);
  CHECK(client.dials == 1);
  now += 500;
  run(line, 20);
  CHECK(client.dials == 2);
  CHECK(line.state() == State::Connecting);
}

TEST_CASE("the delay starts over after a connection opened") {
  CountingClient client;
  SuperLine line(client, fakeClock);
  line.begin("127.0.0.1", peerPort(), "/line/vanish");
  for (int dial = 1; dial <= 4; dial++) {
    REQUIRE(reaches(line, State::Open));
    REQUIRE(reaches(line, State::Connecting));
    CHECK(client.dials == dial);
    now += 500;
  }
}

TEST_CASE("a server ping is answered with a pong") {
  SocketClient client;
  SuperLine line(client, fakeClock);
  int before = seen("pongs");
  line.begin("127.0.0.1", peerPort(), "/line/ping");
  REQUIRE(reaches(line, State::Open));
  run(line, 100);
  CHECK(seen("pongs") == before + 1);
}

TEST_CASE("the literal ping goes out every 25 seconds and an answering server stays connected") {
  CountingClient client;
  SuperLine line(client, fakeClock);
  line.role("guest");
  line.begin("127.0.0.1", serverPort());
  REQUIRE(reaches(line, State::Open));
  for (int i = 0; i < 4; i++) {
    now += 25000;
    run(line, 100);
    CHECK(line.state() == State::Open);
  }
  CHECK(client.dials == 1);

  SocketClient other;
  SuperLine echoed(other, fakeClock);
  int before = seen("pings");
  echoed.begin("127.0.0.1", peerPort(), "/line/echo");
  REQUIRE(reaches(echoed, State::Open));
  now += 24999;
  run(echoed);
  CHECK(seen("pings") == before);
  now += 1;
  run(echoed);
  CHECK(seen("pings") == before + 1);
  now += 25000;
  run(echoed);
  CHECK(seen("pings") == before + 2);
}

TEST_CASE("a server that went silent is dropped at the next ping and redialed") {
  CountingClient client;
  SuperLine line(client, fakeClock);
  line.begin("127.0.0.1", peerPort(), "/line/quiet");
  REQUIRE(reaches(line, State::Open));
  now += 25000;
  run(line);
  CHECK(line.state() == State::Open);
  now += 25000;
  run(line);
  CHECK(line.state() == State::Connecting);
  CHECK_FALSE(client.connected());
  now += 500;
  REQUIRE(reaches(line, State::Open));
  CHECK(client.dials == 2);
}

TEST_CASE("a server that accepts the upgrade and never speaks is abandoned after 10 seconds") {
  CountingClient client;
  SuperLine line(client, fakeClock);
  line.begin("127.0.0.1", peerPort(), "/echo");
  run(line);
  CHECK(line.state() == State::Connecting);
  CHECK(client.connected());
  now += 10000;
  run(line);
  CHECK_FALSE(client.connected());
  CHECK(line.state() == State::Connecting);
  CHECK(client.dials == 1);
}

int main(int argc, char** argv) { return runTests(argc, argv); }
