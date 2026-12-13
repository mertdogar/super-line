#pragma once

#include "support.h"

#include <SuperLine.h>

#include <string>
#include <vector>

typedef SuperLineState State;

inline unsigned long now = 0;
inline unsigned long fakeClock() { return now; }

struct CountingClient : SocketClient {
  int dials = 0;
  size_t sent = 0;      // bytes written and read since the last connect, the upgrade included
  size_t received = 0;
  int connect(const char* host, uint16_t port) override {
    dials++;
    sent = received = 0;
    return SocketClient::connect(host, port);
  }
  size_t write(const uint8_t* buf, size_t size) override {
    size_t n = SocketClient::write(buf, size);
    sent += n;
    return n;
  }
  int read(uint8_t* buf, size_t size) override {
    int n = SocketClient::read(buf, size);
    if (n > 0) received += (size_t)n;
    return n;
  }
  using SocketClient::read;
  using SocketClient::write;
};

inline std::vector<State> states;
inline void record(State state) { states.push_back(state); }

// Runs loop() for real milliseconds; the library's own time only moves when a test moves `now`.
inline void run(SuperLine& line, unsigned long ms = 60) {
  unsigned long start = millis();
  while (millis() - start < ms) {
    line.loop();
    delay(1);
  }
}

inline bool reaches(SuperLine& line, State state, unsigned long ms = 3000) {
  unsigned long start = millis();
  while (line.state() != state && millis() - start < ms) {
    line.loop();
    delay(1);
  }
  return line.state() == state;
}

inline std::string peerGet(const char* path) {
  SocketClient http;
  REQUIRE(http.connect("127.0.0.1", peerPort()) == 1);
  http.print("GET ");
  http.print(path);
  http.print(" HTTP/1.0\r\n\r\n");
  std::string answer;
  unsigned long start = millis();
  while (http.connected() && millis() - start < 2000) {
    while (http.available() > 0) answer += (char)http.read();
    delay(1);
  }
  size_t at = answer.find("\r\n\r\n");
  REQUIRE(at != std::string::npos);
  return answer.substr(at + 4);
}

inline int seen(const char* what) {
  std::string body = peerGet("/seen");
  size_t at = body.find(std::string("\"") + what + "\":");
  REQUIRE(at != std::string::npos);
  return atoi(body.c_str() + at + strlen(what) + 3);
}
