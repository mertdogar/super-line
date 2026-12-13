#define DOCTEST_CONFIG_IMPLEMENT
#include <doctest.h>

#include <SocketClient.h>
#include <SuperLine.h>

static uint16_t serverPort() {
  const char* port = getenv("SUPERLINE_TEST_PORT");
  REQUIRE_MESSAGE(port, "SUPERLINE_TEST_PORT is not set; run `pnpm test:arduino` from the repo root");
  return (uint16_t)atoi(port);
}

TEST_CASE("a Client reaches the test server") {
  SocketClient client;
  REQUIRE(client.connect("127.0.0.1", serverPort()) == 1);
  CHECK(client.connected());

  client.print("GET /health HTTP/1.0\r\n\r\n");

  String response;
  unsigned long start = millis();
  while (client.connected() && millis() - start < 2000) {
    while (client.available() > 0) response += (char)client.read();
    delay(1);
  }

  CHECK((response.startsWith("HTTP/1.0 200") || response.startsWith("HTTP/1.1 200")));
  CHECK_FALSE(client.connected());
}

TEST_CASE("the library is on the include path") { CHECK(String(SUPERLINE_VERSION) == "0.1.0"); }

int main(int argc, char** argv) {
  doctest::Context context;
  context.setOption("success", true);
  context.setOption("no-exitcode", true);
  context.applyCommandLine(argc, argv);
  return context.run();
}
