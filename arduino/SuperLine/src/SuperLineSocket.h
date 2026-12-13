#pragma once

// Internal: the WebSocket client the library runs over any Arduino Client. Sketches use SuperLine.h.

#include <Arduino.h>
#include <Client.h>

#ifndef SUPERLINE_MAX_INBOUND
#define SUPERLINE_MAX_INBOUND 16384
#endif

#define SUPERLINE_HANDSHAKE_MS 10000UL

typedef unsigned long (*SuperLineClock)();

enum class SuperLineSocketEvent : uint8_t {
  None,
  Open,    // the upgrade was accepted
  Text,    // a whole text message is in text()
  Closed   // the connection ended; see closeCode()
};

class SuperLineSocket {
 public:
  explicit SuperLineSocket(Client& client, SuperLineClock clock = millis);
  ~SuperLineSocket();

  // Blocks for as long as the Client's own connect() does, then sends the upgrade request.
  // target is the path with its query. False when the Client could not connect.
  bool connect(const char* host, uint16_t port, const char* target);

  // Never blocks. Returns at most one event; call again for the next.
  SuperLineSocketEvent poll();

  // The message of the last Text event, NUL-terminated. Valid until the next poll().
  const char* text() const { return message; }
  size_t length() const { return messageLength; }

  bool send(const char* text, size_t length);
  void close();

  bool open() const { return phase == Phase::Open; }

  // After Closed: the peer's close code; 1005 when it sent none; 1006 when the connection dropped;
  // 0 when the upgrade was not accepted (httpStatus() has the answer's status, 0 if none came).
  uint16_t closeCode() const { return code; }
  int httpStatus() const { return status; }

 private:
  enum class Phase : uint8_t { Closed, Handshake, Open };

  SuperLineSocketEvent readHandshake();
  SuperLineSocketEvent readFrames();
  SuperLineSocketEvent end(uint16_t closeCode);
  bool beginFrame();
  bool sendFrame(uint8_t opcode, const uint8_t* payload, size_t length);
  void release();

  Client& client;
  SuperLineClock clock;
  Phase phase = Phase::Closed;
  uint16_t code = 0;
  int status = 0;

  unsigned long started = 0;
  char accept[29];
  char line[96];
  uint8_t lineLength = 0;
  bool firstLine = true;
  bool accepted = false;

  uint8_t head[10];
  uint8_t headLength = 0;
  uint8_t opcode = 0;
  bool fin = false;
  bool inPayload = false;
  size_t remaining = 0;
  uint8_t control[125];
  uint8_t controlLength = 0;

  char* message = nullptr;
  size_t messageLength = 0;
  bool inMessage = false;
  bool skipping = false;
  bool delivered = false;
};
