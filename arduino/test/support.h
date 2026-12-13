#pragma once

#include <doctest.h>

#include <SocketClient.h>

inline const char* testEnv(const char* name) {
  const char* value = getenv(name);
  REQUIRE_MESSAGE(value, name << " is not set; run `pnpm test:arduino` from the repo root");
  return value;
}

inline uint16_t serverPort() { return (uint16_t)atoi(testEnv("SUPERLINE_TEST_PORT")); }
inline uint16_t peerPort() { return (uint16_t)atoi(testEnv("SUPERLINE_TEST_PEER_PORT")); }

inline int runTests(int argc, char** argv) {
  doctest::Context context;
  context.setOption("success", true);
  context.setOption("no-exitcode", true);
  context.applyCommandLine(argc, argv);
  return context.run();
}
