#pragma once

// A Client over a POSIX socket: what WiFiClient is on a board, for host tests.

#include <Client.h>

#include <cerrno>
#include <cstdio>
#include <fcntl.h>
#include <netdb.h>
#include <poll.h>
#include <sys/ioctl.h>
#include <sys/socket.h>
#include <unistd.h>

class SocketClient : public Client {
 public:
  ~SocketClient() { stop(); }

  int connect(IPAddress ip, uint16_t port) override {
    char host[16];
    snprintf(host, sizeof host, "%u.%u.%u.%u", ip[0], ip[1], ip[2], ip[3]);
    return connect(host, port);
  }

  int connect(const char* host, uint16_t port) override {
    stop();
    char service[6];
    snprintf(service, sizeof service, "%u", port);
    addrinfo hints{};
    hints.ai_socktype = SOCK_STREAM;
    addrinfo* found = nullptr;
    if (getaddrinfo(host, service, &hints, &found) != 0) return 0;
    for (addrinfo* a = found; a && fd < 0; a = a->ai_next) {
      int s = socket(a->ai_family, a->ai_socktype, a->ai_protocol);
      if (s < 0) continue;
      if (::connect(s, a->ai_addr, a->ai_addrlen) == 0) fd = s;
      else close(s);
    }
    freeaddrinfo(found);
    if (fd < 0) return 0;
#ifdef SO_NOSIGPIPE
    int on = 1;
    setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &on, sizeof on);
#endif
    fcntl(fd, F_SETFL, fcntl(fd, F_GETFL) | O_NONBLOCK);
    return 1;
  }

  size_t write(uint8_t b) override { return write(&b, 1); }

  size_t write(const uint8_t* buf, size_t size) override {
    size_t sent = 0;
    while (fd >= 0 && sent < size) {
      ssize_t n = send(fd, buf + sent, size - sent, 0);
      if (n > 0) {
        sent += (size_t)n;
      } else if (errno == EAGAIN || errno == EWOULDBLOCK) {
        pollfd p{fd, POLLOUT, 0};
        poll(&p, 1, 1000);
      } else {
        stop();
      }
    }
    return sent;
  }

  int available() override {
    if (fd < 0) return 0;
    int n = 0;
    if (ioctl(fd, FIONREAD, &n) < 0) return 0;
    if (n == 0) {
      uint8_t b;
      ssize_t r = recv(fd, &b, 1, MSG_PEEK);
      if (r == 0 || (r < 0 && errno != EAGAIN && errno != EWOULDBLOCK)) stop();
    }
    return n;
  }

  int read() override {
    uint8_t b;
    return read(&b, 1) == 1 ? b : -1;
  }

  int read(uint8_t* buf, size_t size) override {
    if (fd < 0) return -1;
    ssize_t n = recv(fd, buf, size, 0);
    if (n == 0) stop();
    return n > 0 ? (int)n : -1;
  }

  int peek() override {
    uint8_t b;
    return fd >= 0 && recv(fd, &b, 1, MSG_PEEK) == 1 ? b : -1;
  }

  void flush() override {}

  void stop() override {
    if (fd >= 0) close(fd);
    fd = -1;
  }

  uint8_t connected() override {
    available();
    return fd >= 0;
  }

  operator bool() override { return fd >= 0; }

 private:
  int fd = -1;
};
