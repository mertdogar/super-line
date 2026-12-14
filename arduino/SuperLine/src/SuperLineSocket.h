#pragma once

// Internal: the WebSocket client the library runs over any Arduino Client. Sketches use SuperLine.h.

#include <Arduino.h>
#include <Client.h>

#ifndef SUPERLINE_MAX_INBOUND
#define SUPERLINE_MAX_INBOUND 16384
#endif

#define SUPERLINE_HANDSHAKE_MS 10000UL

// How long a message that has started may bring no byte before the connection counts as dropped.
#ifndef SUPERLINE_STALL_MS
#define SUPERLINE_STALL_MS 5000UL
#endif

typedef unsigned long (*SuperLineClock)();

enum class SuperLineSocketEvent : uint8_t {
  None,
  Open,    // the upgrade was accepted
  Text,    // a text message has started; read() and readBytes() hand out its payload
  Binary,  // the same for a binary message
  Closed   // the connection ended; see closeCode()
};

class SuperLineSocket {
 public:
  explicit SuperLineSocket(Client& client, SuperLineClock clock = millis);

  // Blocks for as long as the Client's own connect() does, then sends the upgrade request.
  // target is the path with its query. False when the Client could not connect.
  bool connect(const char* host, uint16_t port, const char* target);

  // Returns at most one event; call again for the next. Blocks only to pass over what the caller
  // left unread of the last message.
  SuperLineSocketEvent poll();

  // The payload of the message the last Text or Binary event announced. Both block until the bytes
  // arrive, for SUPERLINE_STALL_MS without a byte at most, after which the connection is dropped.
  // read() returns -1, and readBytes() fewer bytes than asked, at the end of the message.
  int read();
  size_t readBytes(char* to, size_t length);

  bool send(const char* data, size_t length, bool binary = false);
  // One message sent in pieces: begin() states its whole length, write() adds bytes until they add up to
  // it. Nothing else can be sent in between. A write that fails drops the connection, as abort() does
  // for a message that cannot be finished.
  bool begin(size_t length, bool binary = false);
  bool write(const uint8_t* data, size_t length);
  void abort();
  void close();

  bool open() const { return phase == Phase::Open; }

  // After Closed: the peer's close code; 1005 when it sent none; 1006 when the connection dropped;
  // 0 when the upgrade was not accepted (httpStatus() has the answer's status, 0 if none came).
  uint16_t closeCode() const { return code; }
  int httpStatus() const { return status; }

 private:
  enum class Phase : uint8_t { Closed, Handshake, Open };

  SuperLineSocketEvent step();
  SuperLineSocketEvent readHandshake();
  SuperLineSocketEvent readFrames();
  SuperLineSocketEvent end(uint16_t closeCode);
  bool beginFrame();
  bool handleControl();
  bool nextFragment();
  size_t some(uint8_t* to, size_t most);
  bool fill(uint8_t* to, size_t length);
  bool sendFrame(uint8_t opcode, const uint8_t* payload, size_t length);
  size_t header(uint8_t* out, uint8_t opcode, size_t length, uint8_t mask[4]);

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

  bool inMessage = false;      // a message has started and is not read to its end
  bool binaryMessage = false;
  bool ended = false;          // the connection ended and poll() has not said so yet

  uint8_t outMask[4];          // of the message begin() started
  size_t outAt = 0;
  size_t outLeft = 0;          // bytes that message still needs
};
