#define DOCTEST_CONFIG_IMPLEMENT
#include "../support.h"

#include <SuperLineSocket.h>

#include <string>

typedef SuperLineSocketEvent Event;

static Event next(SuperLineSocket& socket, unsigned long waitMs = 3000) {
  unsigned long start = millis();
  while (millis() - start < waitMs) {
    Event event = socket.poll();
    if (event != Event::None) return event;
    delay(1);
  }
  return Event::None;
}

static bool has(SuperLineSocket& socket, const char* part) { return strstr(socket.text(), part) != nullptr; }

static bool send(SuperLineSocket& socket, const std::string& text) { return socket.send(text.c_str(), text.size()); }

static std::string deviceTarget() { return std::string("/?role=device&apiKey=") + testEnv("SUPERLINE_TEST_API_KEY"); }

TEST_CASE("the upgrade is accepted and the server's first frame arrives") {
  SocketClient client;
  SuperLineSocket socket(client);
  REQUIRE(socket.connect("127.0.0.1", serverPort(), "/?role=guest"));
  CHECK_FALSE(socket.open());
  REQUIRE(next(socket) == Event::Open);
  CHECK(socket.open());
  REQUIRE(next(socket) == Event::Text);
  CHECK(has(socket, "\"t\":\"env\""));
  CHECK(socket.length() == strlen(socket.text()));
}

TEST_CASE("a text frame sent is answered") {
  SocketClient client;
  SuperLineSocket socket(client);
  REQUIRE(socket.connect("127.0.0.1", serverPort(), deviceTarget().c_str()));
  REQUIRE(next(socket) == Event::Open);
  REQUIRE(next(socket) == Event::Text);

  REQUIRE(send(socket, "{\"t\":\"req\",\"i\":1,\"m\":\"echo\",\"d\":{\"hello\":\"board\"}}"));
  REQUIRE(next(socket) == Event::Text);
  CHECK(has(socket, "\"t\":\"res\""));
  CHECK(has(socket, "\"i\":1"));
  CHECK(has(socket, "\"hello\":\"board\""));

  REQUIRE(send(socket, "{\"t\":\"req\",\"i\":2,\"m\":\"me\"}"));
  REQUIRE(next(socket) == Event::Text);
  CHECK(has(socket, "\"userId\""));
}

TEST_CASE("frames of every length form go out and come in") {
  SocketClient client;
  SuperLineSocket socket(client);
  REQUIRE(socket.connect("127.0.0.1", peerPort(), "/echo"));
  REQUIRE(next(socket) == Event::Open);

  for (size_t size : {0u, 1u, 125u, 126u, 300u, 15000u}) {
    std::string text(size, 'a');
    REQUIRE(send(socket, text));
    REQUIRE(next(socket) == Event::Text);
    CHECK(socket.length() == size);
    CHECK(text == socket.text());
  }

  REQUIRE(send(socket, std::string(70000, 'b')));
  REQUIRE(send(socket, "still framed"));
  REQUIRE(next(socket) == Event::Text);
  CHECK(std::string("still framed") == socket.text());
}

TEST_CASE("a refused credential shows as close code 4401") {
  SocketClient client;
  SuperLineSocket socket(client);
  REQUIRE(socket.connect("127.0.0.1", serverPort(), "/?role=device&apiKey=slp_wrong"));
  REQUIRE(next(socket) == Event::Open);
  REQUIRE(next(socket) == Event::Closed);
  CHECK(socket.closeCode() == 4401);
  CHECK_FALSE(socket.open());
  CHECK_FALSE(client.connected());
}

TEST_CASE("an inbound message above the limit is skipped and the connection is kept") {
  SocketClient client;
  SuperLineSocket socket(client);
  REQUIRE(socket.connect("127.0.0.1", serverPort(), "/?role=guest"));
  REQUIRE(next(socket) == Event::Open);
  REQUIRE(next(socket) == Event::Text);

  REQUIRE(send(socket, "{\"t\":\"req\",\"i\":1,\"m\":\"blob\",\"d\":{\"bytes\":20000}}"));
  REQUIRE(send(socket, "{\"t\":\"req\",\"i\":2,\"m\":\"echo\",\"d\":\"after\"}"));
  REQUIRE(next(socket) == Event::Text);
  CHECK(has(socket, "\"i\":2"));
  CHECK(socket.open());

  REQUIRE(send(socket, "{\"t\":\"req\",\"i\":3,\"m\":\"blob\",\"d\":{\"bytes\":16000}}"));
  REQUIRE(next(socket) == Event::Text);
  CHECK(has(socket, "\"i\":3"));
  CHECK(socket.length() > 16000);
  CHECK(socket.length() <= SUPERLINE_MAX_INBOUND);
}

TEST_CASE("continuation frames are joined and a ping between them is answered") {
  SocketClient client;
  SuperLineSocket socket(client);
  REQUIRE(socket.connect("127.0.0.1", peerPort(), "/fragments"));
  REQUIRE(next(socket) == Event::Open);
  REQUIRE(next(socket) == Event::Text);
  CHECK(std::string("one two three") == socket.text());
  REQUIRE(next(socket) == Event::Text);
  CHECK(std::string("pong:between") == socket.text());
}

TEST_CASE("a binary message is skipped") {
  SocketClient client;
  SuperLineSocket socket(client);
  REQUIRE(socket.connect("127.0.0.1", peerPort(), "/binary"));
  REQUIRE(next(socket) == Event::Open);
  REQUIRE(next(socket) == Event::Text);
  CHECK(std::string("after") == socket.text());
}

TEST_CASE("a close without a code reads as 1005, a dropped connection as 1006") {
  SocketClient client;
  SuperLineSocket socket(client);
  REQUIRE(socket.connect("127.0.0.1", peerPort(), "/close"));
  REQUIRE(next(socket) == Event::Open);
  REQUIRE(next(socket) == Event::Closed);
  CHECK(socket.closeCode() == 1005);

  REQUIRE(socket.connect("127.0.0.1", peerPort(), "/vanish"));
  REQUIRE(next(socket) == Event::Open);
  REQUIRE(next(socket) == Event::Closed);
  CHECK(socket.closeCode() == 1006);
  CHECK(next(socket, 20) == Event::None);
}

TEST_CASE("an upgrade that is not accepted fails the dial") {
  SocketClient client;
  SuperLineSocket socket(client);

  REQUIRE(socket.connect("127.0.0.1", peerPort(), "/status"));
  REQUIRE(next(socket) == Event::Closed);
  CHECK(socket.closeCode() == 0);
  CHECK(socket.httpStatus() == 401);

  REQUIRE(socket.connect("127.0.0.1", peerPort(), "/bad-accept"));
  REQUIRE(next(socket) == Event::Closed);
  CHECK(socket.closeCode() == 0);
  CHECK(socket.httpStatus() == 101);
  CHECK_FALSE(client.connected());

  CHECK_FALSE(socket.connect("127.0.0.1", 1, "/"));
  CHECK(socket.poll() == Event::None);
}

static unsigned long fakeNow = 0;
static unsigned long fakeClock() { return fakeNow; }

TEST_CASE("an upgrade with no answer is abandoned after 10 seconds") {
  SocketClient client;
  SuperLineSocket socket(client, fakeClock);
  fakeNow = 5000;
  REQUIRE(socket.connect("127.0.0.1", peerPort(), "/silent"));
  CHECK(next(socket, 50) == Event::None);
  fakeNow += 9999;
  CHECK(next(socket, 50) == Event::None);
  fakeNow += 1;
  CHECK(socket.poll() == Event::Closed);
  CHECK(socket.closeCode() == 0);
  CHECK(socket.httpStatus() == 0);
  CHECK_FALSE(client.connected());
}

TEST_CASE("poll returns at once when nothing has arrived") {
  SocketClient client;
  SuperLineSocket socket(client);
  REQUIRE(socket.connect("127.0.0.1", peerPort(), "/echo"));
  REQUIRE(next(socket) == Event::Open);
  unsigned long start = millis();
  for (int i = 0; i < 1000; i++) CHECK(socket.poll() == Event::None);
  CHECK(millis() - start < 200);
}

TEST_CASE("close ends the connection and send then fails") {
  SocketClient client;
  SuperLineSocket socket(client);
  REQUIRE(socket.connect("127.0.0.1", peerPort(), "/echo"));
  REQUIRE(next(socket) == Event::Open);
  socket.close();
  CHECK_FALSE(socket.open());
  CHECK_FALSE(client.connected());
  CHECK_FALSE(send(socket, "late"));
  CHECK(socket.poll() == Event::None);
}

int main(int argc, char** argv) { return runTests(argc, argv); }
