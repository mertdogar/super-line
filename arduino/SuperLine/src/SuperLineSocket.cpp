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

SuperLineSocket::~SuperLineSocket() { release(); }

void SuperLineSocket::release() {
  free(message);
  message = nullptr;
  messageLength = 0;
  inMessage = false;
  skipping = false;
  delivered = false;
}

bool SuperLineSocket::connect(const char* host, uint16_t port, const char* target) {
  client.stop();
  release();
  phase = Phase::Closed;
  code = 0;
  status = 0;
  lineLength = 0;
  firstLine = true;
  accepted = false;
  headLength = 0;
  inPayload = false;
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
  release();
  phase = Phase::Closed;
  code = closeCode;
  return SuperLineSocketEvent::Closed;
}

SuperLineSocketEvent SuperLineSocket::poll() {
  if (delivered) release();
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

bool SuperLineSocket::beginFrame() {
  opcode = head[0] & 0x0F;
  fin = head[0] & 0x80;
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
  inPayload = true;

  if (opcode >= 8) {
    controlLength = 0;
    return fin && remaining <= sizeof control;
  }
  if (opcode == 1 || opcode == 2) {
    if (inMessage) return false;
    inMessage = true;
    skipping = opcode == 2;
    messageLength = 0;
  } else if (opcode != 0 || !inMessage) {
    return false;
  }
  if (skipping) return true;
  char* grown = messageLength + remaining <= SUPERLINE_MAX_INBOUND ? (char*)realloc(message, messageLength + remaining + 1) : nullptr;
  if (grown) {
    message = grown;
  } else {
    free(message);
    message = nullptr;
    skipping = true;
  }
  return true;
}

SuperLineSocketEvent SuperLineSocket::readFrames() {
  for (;;) {
    if (!inPayload && headLength >= 2) {
      uint8_t short7 = head[1] & 0x7F;
      if (headLength == 2 + (short7 == 126 ? 2 : short7 == 127 ? 8 : 0)) {
        headLength = 0;
        if (!beginFrame()) return end(1002);
        continue;
      }
    }

    int available = client.available();
    if (available <= 0 && (!inPayload || remaining > 0)) return client.connected() ? SuperLineSocketEvent::None : end(1006);

    if (!inPayload) {
      int c = client.read();
      if (c < 0) return SuperLineSocketEvent::None;
      head[headLength++] = (uint8_t)c;
      continue;
    }

    if (remaining > 0) {
      uint8_t discard[64];
      uint8_t* to = opcode >= 8 ? control + controlLength : skipping ? discard : (uint8_t*)message + messageLength;
      size_t most = skipping && opcode < 8 ? sizeof discard : remaining;
      if (most > remaining) most = remaining;
      if (most > (size_t)available) most = (size_t)available;
      int got = client.read(to, most);
      if (got <= 0) return SuperLineSocketEvent::None;
      remaining -= (size_t)got;
      if (opcode >= 8) controlLength = (uint8_t)(controlLength + got);
      else if (!skipping) messageLength += (size_t)got;
      if (remaining > 0) continue;
    }

    inPayload = false;
    if (opcode == 8) {
      uint16_t closeCode = controlLength >= 2 ? (uint16_t)((control[0] << 8) | control[1]) : 1005;
      sendFrame(8, control, controlLength >= 2 ? 2 : 0);
      return end(closeCode);
    }
    if (opcode == 9) {
      if (!sendFrame(10, control, controlLength)) return end(1006);
      continue;
    }
    if (opcode == 10 || !fin) continue;
    inMessage = false;
    if (skipping) {
      skipping = false;
      continue;
    }
    if (!message) message = (char*)malloc(1);
    if (!message) continue;
    message[messageLength] = 0;
    delivered = true;
    return SuperLineSocketEvent::Text;
  }
}

bool SuperLineSocket::sendFrame(uint8_t frameOpcode, const uint8_t* payload, size_t length) {
  uint8_t out[256];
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
  uint8_t mask[4];
  memcpy(mask, &r, 4);
  memcpy(out + n, mask, 4);
  n += 4;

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

bool SuperLineSocket::send(const char* text, size_t length) {
  if (phase != Phase::Open) return false;
  if (sendFrame(1, (const uint8_t*)text, length)) return true;
  end(1006);
  return false;
}

void SuperLineSocket::close() {
  if (phase == Phase::Open) {
    const uint8_t normal[2] = {0x03, 0xE8};
    sendFrame(8, normal, 2);
  }
  if (phase != Phase::Closed) end(1000);
}
