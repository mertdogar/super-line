// Draws the text of a topic on a 7.5" e-paper panel (800x480, black and white, GDEY075T7) wired to a
// Waveshare e-Paper ESP32 Driver Board. Needs the GxEPD2 library, which is a dependency of this sketch only.
// A refresh takes a few seconds and line.loop() does not run during it; the connection survives that.
#include <WiFi.h>
#include <SPI.h>
#include <GxEPD2_BW.h>
#include <Fonts/FreeSansBold24pt7b.h>
#include <SuperLine.h>

#ifndef WIFI_SSID
#define WIFI_SSID "your-network"
#define WIFI_PASS "your-password"
#endif

#ifndef SUPERLINE_HOST
#define SUPERLINE_HOST "192.168.1.20"
#define SUPERLINE_PORT 8787
#endif

// The board's panel connector: SCK 13, DIN 14, CS 15, DC 27, RST 26, BUSY 25.
// A quarter of the frame is buffered (12 KB) and the panel is drawn in four passes.
GxEPD2_BW<GxEPD2_750_GDEY075T7, GxEPD2_750_GDEY075T7::HEIGHT / 4> display(GxEPD2_750_GDEY075T7(15, 27, 26, 25));
SPIClass panelSpi(HSPI);

WiFiClient net;
SuperLine line(net);

char text[160] = "Waiting for a headline";
bool changed = true;

const int16_t margin = 40;
const int16_t lineHeight = 56;

// Draws `text` from the top left, breaking lines at spaces.
void drawText() {
  int16_t y = margin + lineHeight;
  char row[sizeof(text)] = "";
  const char* word = text;
  while (*word) {
    const char* end = strchr(word, ' ');
    size_t length = end ? (size_t)(end - word) : strlen(word);
    char candidate[2 * sizeof(text)];
    snprintf(candidate, sizeof(candidate), "%s%s%.*s", row, *row ? " " : "", (int)length, word);
    int16_t x1, y1;
    uint16_t width, height;
    display.getTextBounds(candidate, 0, 0, &x1, &y1, &width, &height);
    if (*row && width > display.width() - 2 * margin) {
      display.setCursor(margin, y);
      display.print(row);
      y += lineHeight;
      snprintf(row, sizeof(row), "%.*s", (int)length, word);
    } else {
      strlcpy(row, candidate, sizeof(row));
    }
    word += length;
    while (*word == ' ') word++;
  }
  display.setCursor(margin, y);
  display.print(row);
}

void refresh() {
  unsigned long startedAt = millis();
  display.setFullWindow();
  display.firstPage();
  do {
    display.fillScreen(GxEPD_WHITE);
    drawText();
  } while (display.nextPage());
  display.hibernate();
  Serial.printf("drawn in %lu ms: %s\n", millis() - startedAt, text);
}

// The payload is only valid until this function returns, so the text is copied.
void onHeadline(JsonVariantConst data) {
  const char* next = data["text"] | "";
  if (strcmp(next, text) == 0) return;
  strlcpy(text, next, sizeof(text));
  changed = true;
}

void setup() {
  Serial.begin(115200);
  delay(200);
  Serial.println();
  Serial.println("SuperLine " SUPERLINE_VERSION " EPaper");

  panelSpi.begin(13, 12, 14, 15);
  display.epd2.selectSPI(panelSpi, SPISettings(4000000, MSBFIRST, SPI_MODE0));
  display.init(0, true, 2, false);
  display.setRotation(0);
  display.setFont(&FreeSansBold24pt7b);
  display.setTextColor(GxEPD_BLACK);
  display.setTextWrap(false);

  WiFi.mode(WIFI_STA);
  WiFi.begin(WIFI_SSID, WIFI_PASS);
  while (WiFi.status() != WL_CONNECTED) {
    delay(250);
    Serial.print(".");
  }
  Serial.println();
  Serial.print("wifi: ");
  Serial.println(WiFi.localIP());

  net.setTimeout(10000);  // bounds the one blocking call, the client's connect()

  line.role("guest");
  line.onState([](SuperLineState state) {
    if (state == SuperLineState::Open) Serial.println("state: open");
  });
  line.subscribe("headline", onHeadline);
  line.begin(SUPERLINE_HOST, SUPERLINE_PORT);
}

void loop() {
  line.loop();
  if (!changed) return;
  changed = false;
  refresh();
}
