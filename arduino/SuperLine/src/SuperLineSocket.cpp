#include "SuperLineSocket.h"

#include <stdlib.h>
#include <string.h>

namespace {

uint32_t random32() {
#if defined(ESP32)
  return esp_random();
#elif defined(ESP8266)
  return ESP.random();
#else
  return ((uint32_t)random(0x10000) << 16) ^ (uint32_t)random(0x10000);
#endif
}

uint32_t rotl(uint32_t v, uint8_t bits) { return (v << bits) | (v >> (32 - bits)); }

void sha1Block(uint32_t h[5], const uint8_t* block) {
  uint32_t w[80];
  for (uint8_t i = 0; i < 16; i++)
    w[i] = ((uint32_t)block[i * 4] << 24) | ((uint32_t)block[i * 4 + 1] << 16) | ((uint32_t)block[i * 4 + 2] << 8) | block[i * 4 + 3];
  for (uint8_t i = 16; i < 80; i++) w[i] = rotl(w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16], 1);
  uint32_t a = h[0], b = h[1], c = h[2], d = h[3], e = h[4];
  for (uint8_t i = 0; i < 80; i++) {
    uint32_t f, k;
    if (i < 20) { f = (b & c) | (~b & d); k = 0x5A827999; }
    else if (i < 40) { f = b ^ c ^ d; k = 0x6ED9EBA1; }
    else if (i < 60) { f = (b & c) | (b & d) | (c & d); k = 0x8F1BBCDC; }
    else { f = b ^ c ^ d; k = 0xCA62C1D6; }
    uint32_t t = rotl(a, 5) + f + e + k + w[i];
    e = d; d = c; c = rotl(b, 30); b = a; a = t;
  }
  h[0] += a; h[1] += b; h[2] += c; h[3] += d; h[4] += e;
}

// For inputs up to 119 bytes, which covers the 60-byte handshake string.
void sha1(const uint8_t* data, size_t length, uint8_t out[20]) {
  uint32_t h[5] = {0x67452301, 0xEFCDAB89, 0x98BADCFE, 0x10325476, 0xC3D2E1F0};
  uint8_t padded[128];
  memset(padded, 0, sizeof padded);
  memcpy(padded, data, length);
  padded[length] = 0x80;
  size_t total = length + 9 <= 64 ? 64 : 128;
  uint32_t bits = (uint32_t)length * 8;
  padded[total - 4] = (uint8_t)(bits >> 24);
  padded[total - 3] = (uint8_t)(bits >> 16);
  padded[total - 2] = (uint8_t)(bits >> 8);
  padded[total - 1] = (uint8_t)bits;
  for (size_t at = 0; at < total; at += 64) sha1Block(h, padded + at);
  for (uint8_t i = 0; i < 5; i++) {
    out[i * 4] = (uint8_t)(h[i] >> 24);
    out[i * 4 + 1] = (uint8_t)(h[i] >> 16);
    out[i * 4 + 2] = (uint8_t)(h[i] >> 8);
    out[i * 4 + 3] = (uint8_t)h[i];
  }
}

// out holds 4 * ceil(length / 3) characters and a NUL.
void base64(const uint8_t* data, size_t length, char* out) {
  static const char alphabet[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  size_t o = 0;
  for (size_t i = 0; i < length; i += 3) {
    uint32_t v = (uint32_t)data[i] << 16;
    if (i + 1 < length) v |= (uint32_t)data[i + 1] << 8;
    if (i + 2 < length) v |= data[i + 2];
    out[o++] = alphabet[(v >> 18) & 63];
    out[o++] = alphabet[(v >> 12) & 63];
    out[o++] = i + 1 < length ? alphabet[(v >> 6) & 63] : '=';
    out[o++] = i + 2 < length ? alphabet[v & 63] : '=';
  }
  out[o] = 0;
}

bool headerIs(const char* line, const char* name) {
  size_t n = strlen(name);
  for (size_t i = 0; i < n; i++) {
    char c = line[i];
    if (c >= 'A' && c <= 'Z') c = (char)(c + 32);
    if (c != name[i]) return false;
  }
  return line[n] == ':';
}

size_t put(Client& client, const char* text) { return client.write((const uint8_t*)text, strlen(text)); }

}  // namespace

SuperLineSocket::SuperLineSocket(Client& client, SuperLineClock clock) : client(client), clock(clock) {}

bool SuperLineSocket::connect(const char* host, uint16_t port, const char* target) {
  client.stop();
  inMessage = false;
  ended = false;
  phase = Phase::Closed;
  code = 0;
  status = 0;
  lineLength = 0;
  firstLine = true;
  accepted = false;
  headLength = 0;
  inPayload = false;
  outLeft = 0;
  if (!client.connect(host, port)) return false;

  uint8_t nonce[16];
  for (uint8_t i = 0; i < 16; i += 4) {
    uint32_t r = random32();
    memcpy(nonce + i, &r, 4);
  }
  char key[25];
  base64(nonce, sizeof nonce, key);

  char joined[61];
  memcpy(joined, key, 24);
  memcpy(joined + 24, "258EAFA5-E914-47DA-95CA-C5AB0DC85B11", 37);
  uint8_t digest[20];
  sha1((const uint8_t*)joined, 60, digest);
  base64(digest, sizeof digest, accept);

  char portText[6];
  utoa(port, portText, 10);
  put(client, "GET ");
  put(client, target);
  put(client, " HTTP/1.1\r\nHost: ");
  put(client, host);
  put(client, ":");
  put(client, portText);
  put(client, "\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: ");
  put(client, key);
  put(client, "\r\n\r\n");

  started = clock();
  phase = Phase::Handshake;
  return true;
}

SuperLineSocketEvent SuperLineSocket::end(uint16_t closeCode) {
  client.stop();
  inMessage = false;
  ended = true;
  outLeft = 0;
  phase = Phase::Closed;
  code = closeCode;
  return SuperLineSocketEvent::Closed;
}

// An end that happened inside read() or while passing over an unread message is reported here.
SuperLineSocketEvent SuperLineSocket::poll() {
  SuperLineSocketEvent event = step();
  if (!ended) return event;
  ended = false;
  return SuperLineSocketEvent::Closed;
}

SuperLineSocketEvent SuperLineSocket::step() {
  while (inMessage) {
    char unread[64];
    readBytes(unread, sizeof unread);
  }
  if (phase == Phase::Handshake) return readHandshake();
  if (phase == Phase::Open) return readFrames();
  return SuperLineSocketEvent::None;
}

SuperLineSocketEvent SuperLineSocket::readHandshake() {
  if (clock() - started >= SUPERLINE_HANDSHAKE_MS) return end(0);
  while (client.available() > 0) {
    int c = client.read();
    if (c < 0) break;
    if (c != '\n') {
      if (c != '\r' && lineLength < sizeof line - 1) line[lineLength++] = (char)c;
      continue;
    }
    line[lineLength] = 0;
    if (firstLine) {
      firstLine = false;
      status = strncmp(line, "HTTP/1.", 7) == 0 && lineLength >= 12 ? atoi(line + 9) : 0;
    } else if (lineLength == 0) {
      if (status != 101 || !accepted) return end(0);
      phase = Phase::Open;
      return SuperLineSocketEvent::Open;
    } else if (headerIs(line, "sec-websocket-accept")) {
      const char* value = line + 21;
      while (*value == ' ') value++;
      accepted = strncmp(value, accept, 28) == 0 && (value[28] == 0 || value[28] == ' ');
    }
    lineLength = 0;
  }
  if (!client.connected()) return end(0);
  return SuperLineSocketEvent::None;
}

// Reads the frame header in head[]. False on a protocol error.
bool SuperLineSocket::beginFrame() {
  opcode = head[0] & 0x0F;
  bool final = head[0] & 0x80;
  uint8_t short7 = head[1] & 0x7F;
  uint64_t length = short7;
  if (short7 == 126) length = ((uint16_t)head[2] << 8) | head[3];
  if (short7 == 127) {
    length = 0;
    for (uint8_t i = 2; i < 10; i++) length = (length << 8) | head[i];
  }
  if (head[1] & 0x80) return false;
  if (length > 0x7FFFFFFF) return false;
  remaining = (size_t)length;

  if (opcode >= 8) {
    controlLength = 0;
    return final && remaining <= sizeof control;
  }
  fin = final;
  if (opcode == 1 || opcode == 2) {
    if (inMessage) return false;
    inMessage = true;
    binaryMessage = opcode == 2;
    return true;
  }
  return opcode == 0 && inMessage;
}

// Acts on the control frame in control[]. False when it ended the connection.
bool SuperLineSocket::handleControl() {
  if (opcode == 8) {
    uint16_t closeCode = controlLength >= 2 ? (uint16_t)((control[0] << 8) | control[1]) : 1005;
    sendFrame(8, control, controlLength >= 2 ? 2 : 0);
    end(closeCode);
    return false;
  }
  if (opcode == 9 && !sendFrame(10, control, controlLength)) {
    end(1006);
    return false;
  }
  return true;
}

// Between messages nothing blocks: a header and a control frame are taken as their bytes arrive.
SuperLineSocketEvent SuperLineSocket::readFrames() {
  for (;;) {
    if (!inPayload) {
      uint8_t short7 = head[1] & 0x7F;
      if (headLength >= 2 && headLength == 2 + (short7 == 126 ? 2 : short7 == 127 ? 8 : 0)) {
        headLength = 0;
        if (!beginFrame()) return end(1002);
        if (opcode < 8) return binaryMessage ? SuperLineSocketEvent::Binary : SuperLineSocketEvent::Text;
        inPayload = true;
        continue;
      }
      if (client.available() <= 0) return client.connected() ? SuperLineSocketEvent::None : end(1006);
      int c = client.read();
      if (c < 0) return SuperLineSocketEvent::None;
      head[headLength++] = (uint8_t)c;
      continue;
    }

    if (remaining > 0) {
      int available = client.available();
      if (available <= 0) return client.connected() ? SuperLineSocketEvent::None : end(1006);
      size_t most = remaining < (size_t)available ? remaining : (size_t)available;
      int got = client.read(control + controlLength, most);
      if (got <= 0) return SuperLineSocketEvent::None;
      remaining -= (size_t)got;
      controlLength = (uint8_t)(controlLength + got);
      if (remaining > 0) continue;
    }
    inPayload = false;
    if (!handleControl()) return SuperLineSocketEvent::Closed;
  }
}

// Blocks until at least one byte is here, then reads up to `most`; a null `to` discards. 0 when the connection ended.
size_t SuperLineSocket::some(uint8_t* to, size_t most) {
  unsigned long waited = millis();
  for (;;) {
    int available = client.available();
    if (available > 0) {
      uint8_t discard[64];
      if (!to && most > sizeof discard) most = sizeof discard;
      if (most > (size_t)available) most = (size_t)available;
      int got = client.read(to ? to : discard, most);
      if (got > 0) return (size_t)got;
    }
    if (!client.connected() || millis() - waited >= SUPERLINE_STALL_MS) {
      end(1006);
      return 0;
    }
    delay(1);
  }
}

bool SuperLineSocket::fill(uint8_t* to, size_t length) {
  for (size_t at = 0; at < length;) {
    size_t got = some(to + at, length - at);
    if (!got) return false;
    at += got;
  }
  return true;
}

// Inside a message: reads on to its next data frame, answering the control frames in between.
bool SuperLineSocket::nextFragment() {
  for (;;) {
    if (!fill(head, 2)) return false;
    uint8_t short7 = head[1] & 0x7F;
    size_t more = short7 == 126 ? 2 : short7 == 127 ? 8 : 0;
    if (more && !fill(head + 2, more)) return false;
    if (!beginFrame() || opcode == 1 || opcode == 2) {
      end(1002);
      return false;
    }
    if (opcode == 0) return true;
    if (remaining && !fill(control, remaining)) return false;
    controlLength = (uint8_t)remaining;
    remaining = 0;
    if (!handleControl()) return false;
  }
}

int SuperLineSocket::read() {
  char c;
  return readBytes(&c, 1) == 1 ? (uint8_t)c : -1;
}

size_t SuperLineSocket::readBytes(char* to, size_t length) {
  size_t at = 0;
  while (at < length && inMessage) {
    if (remaining == 0) {
      if (fin) inMessage = false;
      else nextFragment();
      continue;
    }
    size_t most = length - at < remaining ? length - at : remaining;
    size_t got = some((uint8_t*)to + at, most);
    if (!got) break;
    at += got;
    remaining -= got;
  }
  if (inMessage && remaining == 0 && fin) inMessage = false;
  return at;
}

// Writes the frame header and a new mask to out, which holds 14 bytes. Returns the header's length.
size_t SuperLineSocket::header(uint8_t* out, uint8_t frameOpcode, size_t length, uint8_t mask[4]) {
  size_t n = 0;
  out[n++] = (uint8_t)(0x80 | frameOpcode);
  if (length < 126) {
    out[n++] = (uint8_t)(0x80 | length);
  } else if (length < 65536) {
    out[n++] = 0x80 | 126;
    out[n++] = (uint8_t)(length >> 8);
    out[n++] = (uint8_t)length;
  } else {
    out[n++] = 0x80 | 127;
    for (int8_t shift = 56; shift >= 0; shift -= 8) out[n++] = (uint8_t)((uint64_t)length >> shift);
  }
  uint32_t r = random32();
  memcpy(mask, &r, 4);
  memcpy(out + n, mask, 4);
  return n + 4;
}

bool SuperLineSocket::sendFrame(uint8_t frameOpcode, const uint8_t* payload, size_t length) {
  uint8_t out[256];
  uint8_t mask[4];
  size_t n = header(out, frameOpcode, length, mask);

  size_t at = 0;
  do {
    while (at < length && n < sizeof out) {
      out[n++] = payload[at] ^ mask[at & 3];
      at++;
    }
    if (client.write(out, n) != n) return false;
    n = 0;
  } while (at < length);
  return true;
}

bool SuperLineSocket::send(const char* data, size_t length, bool binary) {
  if (phase != Phase::Open || outLeft) return false;
  if (sendFrame(binary ? 2 : 1, (const uint8_t*)data, length)) return true;
  end(1006);
  return false;
}

bool SuperLineSocket::begin(size_t length, bool binary) {
  if (phase != Phase::Open || outLeft) return false;
  uint8_t out[14];
  size_t n = header(out, binary ? 2 : 1, length, outMask);
  if (client.write(out, n) != n) {
    end(1006);
    return false;
  }
  outAt = 0;
  outLeft = length;
  return true;
}

bool SuperLineSocket::write(const uint8_t* data, size_t length) {
  if (phase != Phase::Open || length > outLeft) return false;
  uint8_t out[256];
  for (size_t at = 0; at < length;) {
    size_t n = 0;
    while (at < length && n < sizeof out) out[n++] = data[at++] ^ outMask[outAt++ & 3];
    if (client.write(out, n) != n) {
      end(1006);
      return false;
    }
  }
  outLeft -= length;
  return true;
}

void SuperLineSocket::abort() {
  if (phase != Phase::Closed) end(1006);
}

void SuperLineSocket::close() {
  if (phase == Phase::Open) {
    const uint8_t normal[2] = {0x03, 0xE8};
    sendFrame(8, normal, 2);
  }
  if (phase != Phase::Closed) end(1000);
  ended = false;
}
