// The board half of the arduino-control example server (examples/arduino-control in the super-line repository).
// Connects with an API key, speaks MessagePack, reports its heap every ten seconds, prints the `headline` and
// `tick` topics, switches its LED on the `led` event and watches the rows of `readings`. ESP32.
// Define SUPERLINE_PLAIN to connect over ws:// (a server on your own network), SUPERLINE_JSON to speak JSON.
#include <WiFi.h>
#if !defined(SUPERLINE_PLAIN)
#include <NetworkClientSecure.h>
#endif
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
#ifndef REPORT_EVERY_MS
#define REPORT_EVERY_MS 10000UL
#endif
#ifndef LED_PIN
#define LED_PIN 2
#endif

#if defined(SUPERLINE_PLAIN)
WiFiClient net;
#else
NetworkClientSecure net;
#endif
SuperLine line(net);
unsigned long reportedAt = 0;
bool reported = false;

void printJson(const char* label, JsonVariantConst data) {
  Serial.print(label);
  serializeJson(data, Serial);
  Serial.println();
}

void onAnswer(const SuperLineResult& result) {
  if (!result.ok) {
    Serial.printf("request failed: %s %s\n", result.error.code, result.error.message);
    return;
  }
  printJson("answer: ", result.data);
}

void onRow(const SuperLineRow& row) {
  switch (row.event) {
    case SuperLineRowEvent::Snapshot: Serial.print("row snapshot "); break;
    case SuperLineRowEvent::Upsert: Serial.print("row upsert "); break;
    case SuperLineRowEvent::Remove: Serial.printf("row remove %s\n", row.id); return;
    case SuperLineRowEvent::Ready: Serial.println("rows ready"); return;
  }
  Serial.print(row.id);
  printJson(" ", row.data);
}

void onState(SuperLineState state) {
  if (state == SuperLineState::Connecting) Serial.println("state: connecting");
  // Nothing is retried after a refusal. Fix the key, then restart the board.
  if (state == SuperLineState::Refused) Serial.println("state: refused, the server did not accept this API key");
  if (state != SuperLineState::Open) return;
  Serial.println("state: open");
  reported = false;
  line.request("me", onAnswer);
}

JsonDocument reading;

void report() {
  JsonDocument input;
  input["heap"] = ESP.getFreeHeap();
  input["uptime"] = millis() / 1000;
  input["rssi"] = WiFi.RSSI();
  line.request("report", input, onAnswer);

  // A row of the board's own, written straight to the collection: the change comes back to this board as an
  // upsert. The first write finds no row to update, so it inserts.
  reading["id"] = "heap";
  reading["room"] = "lab";
  reading["value"] = ESP.getFreeHeap();
  line.collection("readings").update(reading, [](const SuperLineResult& result) {
    if (!result.ok && strcmp(result.error.code, "NOT_FOUND") == 0) line.collection("readings").insert(reading);
  });
}

void setup() {
  Serial.begin(115200);
  delay(200);
  Serial.println();
  Serial.println("SuperLine " SUPERLINE_VERSION " Control");
  pinMode(LED_PIN, OUTPUT);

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
  line.subscribe("headline", [](JsonVariantConst data) { printJson("headline: ", data); });
  line.subscribe("tick", [](JsonVariantConst data) { printJson("tick: ", data); });
  line.on("led", [](JsonVariantConst data) {
    digitalWrite(LED_PIN, data["on"].as<bool>() ? HIGH : LOW);
    printJson("led: ", data);
  });
  line.collection("readings").where("room", "lab").limit(20).subscribe(onRow, [](const SuperLineError& error) {
    Serial.printf("readings refused: %s %s\n", error.code, error.message);
  });
  line.begin(SUPERLINE_HOST, SUPERLINE_PORT, "/ws");
}

void loop() {
  line.loop();
  if (!line.connected()) return;
  if (reported && millis() - reportedAt < REPORT_EVERY_MS) return;
  reported = true;
  reportedAt = millis();
  report();
}
