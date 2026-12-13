// Connects to a super-line server over ws://, makes a request, subscribes to a topic and listens for an event.
// Define SUPERLINE_SECURE to connect over wss:// instead (ESP32, checked against the built-in root certificates).
#if defined(ESP8266)
#include <ESP8266WiFi.h>
#else
#include <WiFi.h>
#endif
#if defined(SUPERLINE_SECURE)
#include <NetworkClientSecure.h>
#endif
#include <SuperLine.h>

#ifndef WIFI_SSID
#define WIFI_SSID "your-network"
#define WIFI_PASS "your-password"
#endif

#ifndef SUPERLINE_HOST
#define SUPERLINE_HOST "192.168.1.20"
#define SUPERLINE_PORT 8787
#endif

#if defined(SUPERLINE_SECURE)
NetworkClientSecure net;
#else
WiFiClient net;
#endif
SuperLine line(net);

void printHeap(const char* when) {
  Serial.printf("heap %s: free=%u", when, (unsigned)ESP.getFreeHeap());
#if defined(ESP32)
  Serial.printf(" min=%u largest=%u\n", (unsigned)ESP.getMinFreeHeap(), (unsigned)ESP.getMaxAllocHeap());
#else
  Serial.printf(" largest=%u\n", (unsigned)ESP.getMaxFreeBlockSize());
#endif
}

void printJson(const char* label, JsonVariantConst data) {
  Serial.print(label);
  serializeJson(data, Serial);
  Serial.println();
}

void onTime(const SuperLineResult& result) {
  if (!result.ok) {
    Serial.printf("time failed: %s %s\n", result.error.code, result.error.message);
    return;
  }
  printJson("time: ", result.data);
}

void onNotified(const SuperLineResult& result) {
  if (!result.ok) Serial.printf("notify failed: %s %s\n", result.error.code, result.error.message);
}

void onState(SuperLineState state) {
  if (state == SuperLineState::Connecting) Serial.println("state: connecting");
  if (state == SuperLineState::Refused) Serial.println("state: refused");
  if (state != SuperLineState::Open) return;
  Serial.println("state: open");
  printHeap("open");
  line.request("time", onTime);
  JsonDocument input;
  input["text"] = "hello from the board";
  line.request("notify", input, onNotified);
#if defined(SUPERLINE_DROP_ONCE)
  // The device check: ask the server to close this connection once, to watch the reconnect.
  static bool dropped = false;
  if (!dropped) line.request("drop", [](const SuperLineResult&) {});
  dropped = true;
#endif
}

void setup() {
  Serial.begin(115200);
  delay(200);
  Serial.println();
  Serial.println("SuperLine " SUPERLINE_VERSION " Basic");
  printHeap("boot");

  WiFi.mode(WIFI_STA);
  WiFi.begin(WIFI_SSID, WIFI_PASS);
  while (WiFi.status() != WL_CONNECTED) {
    delay(250);
    Serial.print(".");
  }
  Serial.println();
  Serial.print("wifi: ");
  Serial.println(WiFi.localIP());
  printHeap("wifi");

#if defined(SUPERLINE_SECURE)
  net.useBuiltinCACertBundle();
#endif
  net.setTimeout(10000);  // bounds the one blocking call, the client's connect()

  line.role("guest");
  line.onState(onState);
  line.subscribe("tick", [](JsonVariantConst data) { printJson("tick: ", data); });
  line.on("notice", [](JsonVariantConst data) { printJson("notice: ", data); });
  line.begin(SUPERLINE_HOST, SUPERLINE_PORT);
}

void loop() {
  line.loop();
}
