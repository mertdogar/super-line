#pragma once

// The part of the Arduino core the library uses, for building it on a computer.

#include <chrono>
#include <cstdio>
#include <cstddef>
#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <string>
#include <thread>

inline unsigned long millis() {
  static const auto start = std::chrono::steady_clock::now();
  return (unsigned long)std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::steady_clock::now() - start).count();
}

inline void delay(unsigned long ms) { std::this_thread::sleep_for(std::chrono::milliseconds(ms)); }

inline long random(long max) { return max > 0 ? (long)(arc4random_uniform((uint32_t)max)) : 0; }

inline char* utoa(unsigned value, char* out, int) {
  snprintf(out, 11, "%u", value);
  return out;
}

class String {
 public:
  String() {}
  String(const char* s) : value(s ? s : "") {}
  const char* c_str() const { return value.c_str(); }
  unsigned int length() const { return (unsigned int)value.size(); }
  String& operator+=(const char* s) { value += s; return *this; }
  String& operator+=(char c) { value += c; return *this; }
  bool operator==(const char* s) const { return value == s; }
  bool startsWith(const char* s) const { return value.rfind(s, 0) == 0; }

 private:
  std::string value;
};

class Print {
 public:
  virtual ~Print() {}
  virtual size_t write(uint8_t b) = 0;
  virtual size_t write(const uint8_t* buf, size_t size) {
    size_t n = 0;
    while (n < size && write(buf[n])) n++;
    return n;
  }
  size_t print(const char* s) { return write((const uint8_t*)s, strlen(s)); }
  size_t println(const char* s) { return print(s) + print("\r\n"); }
};

class Stream : public Print {
 public:
  virtual int available() = 0;
  virtual int read() = 0;
  virtual int peek() = 0;
  virtual size_t readBytes(char* to, size_t length) {
    size_t n = 0;
    for (int c; n < length && (c = read()) >= 0;) to[n++] = (char)c;
    return n;
  }
};

class IPAddress {
 public:
  IPAddress(uint8_t a, uint8_t b, uint8_t c, uint8_t d) : bytes{a, b, c, d} {}
  uint8_t operator[](int i) const { return bytes[i]; }

 private:
  uint8_t bytes[4];
};
