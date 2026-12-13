// The Control example with a screen: a 7.5" e-paper panel (800x480, black and white, GDEY075T7) on a Waveshare
// e-Paper ESP32 Driver Board shows what the arduino-control example server (examples/arduino-control in the
// super-line repository) sends. Each part of the screen is one pattern: the `headline` and `tick` topics, the `led`
// and `screen` events, the rows of `readings`, and the answers to the board's own requests.
// A picture sent from the page's designer (the `frame` rows) takes the whole screen until the page clears it.
// Needs the GxEPD2 library, which is a dependency of this sketch only.
// Only the part that changed is redrawn (about 0.4 s, with a shortened waveform); line.loop() does not run during it.
// Define SUPERLINE_PLAIN to connect over ws:// (a server on your own network), SUPERLINE_JSON to speak JSON.
#include <WiFi.h>
#if !defined(SUPERLINE_PLAIN)
#include <NetworkClientSecure.h>
#endif
#include <SPI.h>
#include <GxEPD2_BW.h>
#include <Fonts/FreeSans9pt7b.h>
#include <Fonts/FreeSans12pt7b.h>
#include <Fonts/FreeSansBold12pt7b.h>
#include <Fonts/FreeSansBold24pt7b.h>
#include <mbedtls/base64.h>
#include <SuperLine.h>

#ifndef WIFI_SSID
#define WIFI_SSID "your-network"
#define WIFI_PASS "your-password"
#endif

#ifndef SUPERLINE_HOST
#define SUPERLINE_HOST "example.com"
#endif
#ifndef SUPERLINE_PORT
#define SUPERLINE_PORT 443
#endif
#ifndef SUPERLINE_API_KEY
#define SUPERLINE_API_KEY "ard_your-key"
#endif
#ifndef PANEL_IDLE_MS
#define PANEL_IDLE_MS 2000UL
#endif
#ifndef REPORT_EVERY_MS
#define REPORT_EVERY_MS 10000UL
#endif
#ifndef LED_PIN
#define LED_PIN 2
#endif

// The board's panel connector: SCK 13, DIN 14, CS 15, DC 27, RST 26, BUSY 25.
// A quarter of the frame is buffered (12 KB) and the panel is drawn in four passes.
// A quick draw drives the panel for this many frames of 20 ms, in place of the panel's own 15. Fewer is faster
// and leaves fainter blacks and more ghosting, which the full refresh clears. 0 keeps the panel's own waveform.
#ifndef PANEL_FAST_FRAMES
#define PANEL_FAST_FRAMES 8
#endif
// A full refresh follows this many quick draws once the screen is quiet, and QUICK_DRAWS_MAX of them at the latest.
#ifndef QUICK_DRAWS_BEFORE_CLEAN
#define QUICK_DRAWS_BEFORE_CLEAN 10
#endif
#ifndef QUICK_DRAWS_MAX
#define QUICK_DRAWS_MAX 60
#endif

// The driver keeps the waveform to itself, so a quick refresh loads this one first: one phase that drives a
// pixel going white or black, and holds the rest. A full refresh sets the panel back to its own.
class FastPanel : public GxEPD2_750_GDEY075T7 {
public:
  using GxEPD2_750_GDEY075T7::GxEPD2_750_GDEY075T7;
  using GxEPD2_750_GDEY075T7::refresh;

  void refresh(int16_t x, int16_t y, int16_t w, int16_t h) {
    if (PANEL_FAST_FRAMES && !_initial_refresh) {
      _writeCommand(0x00);
      _writeData(0x3f);
      _writeCommand(0x82);
      _writeData(0x30);
      _writeCommand(0x50);
      _writeData(0x39);
      _writeData(0x07);
      waveform(0x20, 0x00);
      waveform(0x21, 0x00);
      waveform(0x22, 0xAA);
      waveform(0x23, 0x55);
      waveform(0x24, 0x00);
      waveform(0x25, 0x00);
    }
    GxEPD2_750_GDEY075T7::refresh(x, y, w, h);
  }

private:
  void waveform(uint8_t command, uint8_t levels) {
    uint8_t table[42] = {levels, PANEL_FAST_FRAMES, 0, 0, 0, 1};
    _writeCommand(command);
    _writeData(table, sizeof(table));
  }
};

GxEPD2_BW<FastPanel, FastPanel::HEIGHT / 4> display(FastPanel(15, 27, 26, 25));
SPIClass panelSpi(HSPI);

#if defined(SUPERLINE_PLAIN)
WiFiClient net;
#else
NetworkClientSecure net;
#endif
SuperLine line(net);

struct Rect {
  int16_t x, y, w, h;
};
enum Part : uint8_t { BAR, HEADLINE, ROWS, TICK, LED, FOOT, PARTS };

// Where each part is on each layout; a part with no width is not on it.
const char* const layoutNames[] = {"dashboard", "headline", "rows"};
const Rect layouts[][PARTS] = {
  {{0, 0, 800, 48}, {0, 48, 800, 176}, {0, 224, 480, 208}, {480, 224, 160, 208}, {640, 224, 160, 208}, {0, 432, 800, 48}},
  {{0, 0, 800, 48}, {0, 48, 800, 384}, {}, {}, {}, {0, 432, 800, 48}},
  {{0, 0, 800, 48}, {}, {0, 48, 800, 384}, {}, {}, {0, 432, 800, 48}},
};
uint8_t layout = 0;

const size_t maxRows = 10;
struct Reading {
  char id[33];
  double value;
};
Reading readings[maxRows];
size_t readingCount = 0;
bool snapshotStarts = true;

// A picture is eight rows of `frame`, each a strip of 800x60 one-bit pixels as base64. A strip is held from its
// first arrival; `rev` says which picture it belongs to, 0 when the row is gone.
const uint8_t stripCount = 8;
const int16_t stripHeight = 60;
const size_t stripBytes = 800 / 8 * stripHeight;
uint8_t* strips[stripCount];
double stripRev[stripCount];
bool stripSeen[stripCount];
bool frameStarts = true;
double picture = 0;  // the picture the rows hold whole, 0 for none
double shown = 0;    // the picture on the panel, 0 while the parts are

char label[33] = "";
char headline[121] = "Waiting for a headline";
long tick = -1;
unsigned long ticks = 0;
bool ledOn = false;
unsigned long reports = 0;
uint32_t heap = 0;
int rssi = 0;
unsigned long uptime = 0;
long serverTime = -1;  // seconds into the day, UTC

uint8_t changed = 0xFF;
unsigned long changedAt = 0;
unsigned long drawnAt = 0;
bool panelOn = false;
bool flash = true;  // the next drawing is a full refresh, which blinks and clears ghosting
uint8_t quickDraws = 0;
unsigned long reportedAt = 0;
bool reported = false;

void mark(Part part) {
  changed |= 1 << part;
  changedAt = millis();
}

uint16_t widthOf(const char* text) {
  int16_t x1, y1;
  uint16_t width, height;
  display.getTextBounds(text, 0, 0, &x1, &y1, &width, &height);
  return width;
}

void print(int16_t x, int16_t y, const char* text) {
  display.setCursor(x, y);
  display.print(text);
}

void printRight(int16_t right, int16_t y, const char* text) { print(right - widthOf(text), y, text); }

void caption(const Rect& r, const char* text) {
  display.setFont(&FreeSans9pt7b);
  print(r.x + 16, r.y + 26, text);
}

// Draws `text` from `y` down, breaking lines at spaces, and stops after `maxLines`.
void printWrapped(const Rect& r, int16_t y, int16_t lineHeight, int maxLines, const char* text) {
  char row[121] = "";
  const char* word = text;
  while (*word && maxLines > 0) {
    const char* end = strchr(word, ' ');
    size_t length = end ? (size_t)(end - word) : strlen(word);
    char candidate[242];
    snprintf(candidate, sizeof(candidate), "%s%s%.*s", row, *row ? " " : "", (int)length, word);
    if (*row && widthOf(candidate) > r.w - 32) {
      print(r.x + 16, y, row);
      y += lineHeight;
      maxLines--;
      snprintf(row, sizeof(row), "%.*s", (int)length, word);
    } else {
      strlcpy(row, candidate, sizeof(row));
    }
    word += length;
    while (*word == ' ') word++;
  }
  if (maxLines > 0) print(r.x + 16, y, row);
}

void drawBar(const Rect& r) {
  display.fillRect(r.x, r.y, r.w, r.h, GxEPD_BLACK);
  display.setTextColor(GxEPD_WHITE);
  display.setFont(&FreeSansBold12pt7b);
  char left[64];
  snprintf(left, sizeof(left), "SuperLine %s", label);
  print(r.x + 16, r.y + 32, left);
  display.setFont(&FreeSans12pt7b);
#if defined(SUPERLINE_JSON)
  const char* open = "open / json";
#else
  const char* open = "open / msgpack";
#endif
  SuperLineState state = line.state();
  printRight(r.x + r.w - 16, r.y + 32, state == SuperLineState::Open ? open : state == SuperLineState::Refused ? "key refused" : "connecting");
  display.setTextColor(GxEPD_BLACK);
}

void drawHeadline(const Rect& r) {
  caption(r, "TOPIC  headline");
  display.setFont(&FreeSansBold24pt7b);
  printWrapped(r, r.y + 84, 56, (r.h - 40) / 56, headline);
}

void drawRows(const Rect& r) {
  char text[64];
  snprintf(text, sizeof(text), "COLLECTION  readings where room = lab  (%u)", (unsigned)readingCount);
  caption(r, text);
  size_t fit = (r.h - 48) / 32;
  for (size_t i = 0; i < readingCount && i < fit; i++) {
    int16_t y = r.y + 68 + 32 * i;
    display.setFont(&FreeSans12pt7b);
    print(r.x + 16, y, readings[i].id);
    display.setFont(&FreeSansBold12pt7b);
    snprintf(text, sizeof(text), "%.9g", readings[i].value);
    printRight(r.x + r.w - 16, y, text);
  }
}

void drawTick(const Rect& r) {
  display.drawFastVLine(r.x, r.y, r.h, GxEPD_BLACK);
  caption(r, "TOPIC  tick");
  char text[24];
  snprintf(text, sizeof(text), tick < 0 ? "-" : "%ld", tick);
  display.setFont(&FreeSansBold24pt7b);
  print(r.x + (r.w - widthOf(text)) / 2, r.y + 124, text);
  snprintf(text, sizeof(text), "%lu received", ticks);
  display.setFont(&FreeSans9pt7b);
  print(r.x + (r.w - widthOf(text)) / 2, r.y + 176, text);
}

void drawLed(const Rect& r) {
  display.drawFastVLine(r.x, r.y, r.h, GxEPD_BLACK);
  caption(r, "EVENT  led");
  int16_t cx = r.x + r.w / 2;
  if (ledOn) display.fillCircle(cx, r.y + 96, 36, GxEPD_BLACK);
  else display.drawCircle(cx, r.y + 96, 36, GxEPD_BLACK);
  const char* text = ledOn ? "ON" : "OFF";
  display.setFont(&FreeSansBold12pt7b);
  print(cx - widthOf(text) / 2, r.y + 176, text);
}

void drawFoot(const Rect& r) {
  display.drawFastHLine(r.x, r.y, r.w, GxEPD_BLACK);
  display.setFont(&FreeSans9pt7b);
  char text[96];
  snprintf(text, sizeof(text), "REQUEST  report #%lu   heap %u KB   rssi %d dBm   up %lu s", reports, (unsigned)(heap / 1024), rssi, uptime);
  print(r.x + 16, r.y + 30, text);
  if (serverTime < 0) return;
  snprintf(text, sizeof(text), "REQUEST  time  %02ld:%02ld:%02ld UTC", serverTime / 3600, serverTime / 60 % 60, serverTime % 60);
  printRight(r.x + r.w - 16, r.y + 30, text);
}

void (*const drawPart[PARTS])(const Rect&) = {drawBar, drawHeadline, drawRows, drawTick, drawLed, drawFoot};

// The window sent to the panel is the box around the changed parts, and only the parts inside it are drawn.
void paint() {
  bool full = flash || quickDraws >= QUICK_DRAWS_MAX;
  uint8_t todo = 0;
  int16_t left = display.width(), top = display.height(), right = 0, bottom = 0;
  for (int part = 0; part < PARTS; part++) {
    const Rect& r = layouts[layout][part];
    if (!(changed & (1 << part)) || r.w == 0) continue;
    todo |= 1 << part;
    left = min(left, r.x);
    top = min(top, r.y);
    right = max(right, (int16_t)(r.x + r.w));
    bottom = max(bottom, (int16_t)(r.y + r.h));
  }
  changed = 0;
  if (!todo && !full) return;

  unsigned long startedAt = millis();
  if (full) {
    left = top = 0;
    right = display.width();
    bottom = display.height();
    display.setFullWindow();
  } else {
    display.setPartialWindow(left, top, right - left, bottom - top);
  }
  quickDraws = full ? 0 : quickDraws + 1;
  flash = false;

  unsigned long rendering = 0;
  display.firstPage();
  do {
    unsigned long pageAt = millis();
    display.fillScreen(GxEPD_WHITE);
    for (int part = 0; part < PARTS; part++) {
      const Rect& r = layouts[layout][part];
      if (r.w && r.x < right && r.x + r.w > left && r.y < bottom && r.y + r.h > top) drawPart[part](r);
    }
    rendering += millis() - pageAt;
  } while (display.nextPage());
  unsigned long total = millis() - startedAt;
  Serial.printf("drawn in %lu ms (%s, parts %02x): render %lu, panel %lu, %s\n", total, full ? "full" : "quick", todo, rendering, total - rendering,
                panelOn ? "was on" : "was off");
  panelOn = !full;  // the driver powers the panel off after a full refresh
  drawnAt = millis();
}

// The panel stays powered while changes keep coming, so a draw does not pay for power-on again.
void rest() {
  if (!panelOn || millis() - drawnAt < PANEL_IDLE_MS) return;
  if (quickDraws >= QUICK_DRAWS_BEFORE_CLEAN) {
    flash = true;
    return;
  }
  unsigned long startedAt = millis();
  display.powerOff();
  panelOn = false;
  Serial.printf("panel off in %lu ms\n", millis() - startedAt);
}

void onRow(const SuperLineRow& row) {
  // The snapshot comes again after every reconnect, and replaces what the screen held.
  if (snapshotStarts && (row.event == SuperLineRowEvent::Snapshot || row.event == SuperLineRowEvent::Ready)) {
    snapshotStarts = false;
    readingCount = 0;
  }
  if (row.event != SuperLineRowEvent::Ready) {
    size_t at = 0;
    while (at < readingCount && strcmp(readings[at].id, row.id) != 0) at++;
    if (row.event == SuperLineRowEvent::Remove) {
      if (at == readingCount) return;
      for (size_t i = at + 1; i < readingCount; i++) readings[i - 1] = readings[i];
      readingCount--;
    } else {
      if (at == maxRows) return;
      if (at == readingCount) readingCount++;
      strlcpy(readings[at].id, row.id, sizeof(readings[at].id));
      readings[at].value = row.data["value"] | 0.0;
    }
  }
  mark(ROWS);
}

// The strips go to the panel as they are, with no drawing in between.
void paintPicture() {
  unsigned long startedAt = millis();
  for (uint8_t at = 0; at < stripCount; at++) display.epd2.writeImage(strips[at], 0, at * stripHeight, display.epd2.WIDTH, stripHeight);
  display.epd2.refresh(false);
  display.epd2.powerOff();
  panelOn = false;
  quickDraws = 0;
  drawnAt = millis();
  Serial.printf("picture drawn in %lu ms, heap %u\n", millis() - startedAt, (unsigned)ESP.getFreeHeap());
}

void onFrame(const SuperLineRow& row) {
  // The snapshot comes again after every reconnect: a strip it does not name was removed meanwhile.
  if (frameStarts && (row.event == SuperLineRowEvent::Snapshot || row.event == SuperLineRowEvent::Ready)) {
    frameStarts = false;
    memset(stripSeen, 0, sizeof(stripSeen));
  }
  if (row.event == SuperLineRowEvent::Ready) {
    for (uint8_t at = 0; at < stripCount; at++) {
      if (!stripSeen[at]) stripRev[at] = 0;
    }
  } else {
    uint8_t at = row.id[0] - '0';
    if (at >= stripCount || row.id[1]) return;
    stripSeen[at] = true;
    double rev = row.event == SuperLineRowEvent::Remove ? 0 : row.data["rev"] | 0.0;
    if (rev != 0 && rev != stripRev[at]) {
      const char* data = row.data["data"] | "";
      if (!strips[at]) strips[at] = (uint8_t*)malloc(stripBytes);
      size_t length = 0;
      if (!strips[at] || mbedtls_base64_decode(strips[at], stripBytes, &length, (const unsigned char*)data, strlen(data)) != 0 || length != stripBytes) {
        Serial.printf("strip %u could not be read\n", at);
        rev = 0;
      }
    }
    stripRev[at] = rev;
  }
  // A picture is whole once every strip carries its rev. Strips change one message at a time, so until
  // then the panel keeps what it shows.
  for (uint8_t at = 1; at < stripCount; at++) {
    if (stripRev[at] != stripRev[0]) return;
  }
  picture = stripRev[0];
  if (picture != 0) return;
  for (uint8_t at = 0; at < stripCount; at++) {
    free(strips[at]);
    strips[at] = nullptr;
  }
}

void onState(SuperLineState state) {
  mark(BAR);
  if (state == SuperLineState::Connecting) Serial.println("state: connecting");
  // Nothing is retried after a refusal. Fix the key, then restart the board.
  if (state == SuperLineState::Refused) Serial.println("state: refused, the server did not accept this API key");
  if (state != SuperLineState::Open) return;
  Serial.println("state: open");
  reported = false;
  snapshotStarts = true;
  frameStarts = true;
  line.request("me", [](const SuperLineResult& result) {
    if (!result.ok) return;
    strlcpy(label, result.data["label"] | "", sizeof(label));
    mark(BAR);
  });
}

JsonDocument reading;

void report() {
  heap = ESP.getFreeHeap();
  rssi = WiFi.RSSI();
  uptime = millis() / 1000;

  JsonDocument input;
  input["heap"] = heap;
  input["uptime"] = uptime;
  input["rssi"] = rssi;
  line.request("report", input, [](const SuperLineResult& result) {
    if (result.ok) reports++;
  });

  // A row of the board's own, written straight to the collection: the change comes back to this board as an
  // upsert. The first write finds no row to update, so it inserts.
  reading["id"] = "heap";
  reading["room"] = "lab";
  reading["value"] = heap;
  line.collection("readings").update(reading, [](const SuperLineResult& result) {
    if (!result.ok && strcmp(result.error.code, "NOT_FOUND") == 0) line.collection("readings").insert(reading);
  });

  line.request("time", [](const SuperLineResult& result) {
    if (result.ok) serverTime = (long)((uint64_t)(result.data["now"] | 0.0) / 1000 % 86400);
    mark(FOOT);
  });
}

void setup() {
  Serial.begin(115200);
  delay(200);
  Serial.println();
  Serial.println("SuperLine " SUPERLINE_VERSION " ControlEPaper");
  pinMode(LED_PIN, OUTPUT);

  panelSpi.begin(13, 12, 14, 15);
  display.epd2.selectSPI(panelSpi, SPISettings(4000000, MSBFIRST, SPI_MODE0));
  display.init(115200, true, 2, false);
  display.setRotation(0);
  display.setTextColor(GxEPD_BLACK);
  display.setTextWrap(false);

  WiFi.mode(WIFI_STA);
  WiFi.begin(WIFI_SSID, WIFI_PASS);
  while (WiFi.status() != WL_CONNECTED) {
    delay(250);
    Serial.print(".");
  }
  Serial.println();

#if !defined(SUPERLINE_PLAIN)
  net.useBuiltinCACertBundle();
#endif
  net.setTimeout(10000);  // bounds the one blocking call, the client's connect()

  line.role("device");
  line.apiKey(SUPERLINE_API_KEY);
#if !defined(SUPERLINE_JSON)
  line.msgpack();
#endif
  line.onState(onState);
  // A payload is only valid until its function returns, so what the screen needs is copied.
  line.subscribe("headline", [](JsonVariantConst data) {
    strlcpy(headline, data["text"] | "", sizeof(headline));
    mark(HEADLINE);
  });
  line.subscribe("tick", [](JsonVariantConst data) {
    tick = data["n"] | 0L;
    ticks++;
    mark(TICK);
  });
  line.on("led", [](JsonVariantConst data) {
    ledOn = data["on"] | false;
    digitalWrite(LED_PIN, ledOn ? HIGH : LOW);
    mark(LED);
  });
  line.on("screen", [](JsonVariantConst data) {
    const char* name = data["layout"] | "";
    for (uint8_t i = 0; i < sizeof(layoutNames) / sizeof(layoutNames[0]); i++) {
      if (strcmp(name, layoutNames[i]) != 0) continue;
      layout = i;
      flash = true;
    }
  });
  line.collection("readings").where("room", "lab").limit(maxRows).subscribe(onRow, [](const SuperLineError& error) {
    Serial.printf("readings refused: %s %s\n", error.code, error.message);
  });
  line.collection("frame").subscribe(onFrame, [](const SuperLineError& error) {
    Serial.printf("frame refused: %s %s\n", error.code, error.message);
  });
  line.begin(SUPERLINE_HOST, SUPERLINE_PORT, "/ws");
}

void loop() {
  line.loop();
  // A picture replaces the parts, with a full refresh each way; what changes under it is drawn when it goes.
  if (picture != shown) {
    shown = picture;
    if (shown != 0) paintPicture();
    else flash = true;
  }
  // Changes that arrive together are drawn together.
  if (shown == 0 && (flash || (changed && millis() - changedAt > 150))) paint();
  rest();
  if (!line.connected()) return;
  if (reported && millis() - reportedAt < REPORT_EVERY_MS) return;
  reported = true;
  reportedAt = millis();
  report();
}
