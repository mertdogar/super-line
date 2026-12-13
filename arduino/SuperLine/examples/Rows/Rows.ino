// Subscribes to the rows of a collection: prints the snapshot, then every live change. The library keeps
// no rows; a sketch that needs them stores what it is handed. ESP32 and ESP8266, over ws://.
#if defined(ESP8266)
#include <ESP8266WiFi.h>
#else
#include <WiFi.h>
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

WiFiClient net;
SuperLine line(net);

void onWritten(const SuperLineResult& result) {
  if (!result.ok) Serial.printf("setReading failed: %s %s\n", result.error.code, result.error.message);
}

void onRow(const SuperLineRow& row) {
  switch (row.event) {
    case SuperLineRowEvent::Snapshot: Serial.print("snapshot "); break;
    case SuperLineRowEvent::Upsert: Serial.print("upsert "); break;
    case SuperLineRowEvent::Remove: Serial.printf("remove %s\n", row.id); return;
    case SuperLineRowEvent::Ready: {
      Serial.println("ready");
      // Write a row through a request of the server's own; the change comes back as an upsert.
      JsonDocument reading;
      reading["id"] = "board";
      reading["room"] = "lab";
      reading["value"] = millis();
      line.request("setReading", reading, onWritten);
      return;
    }
  }
  Serial.print(row.id);
  Serial.print(" ");
  serializeJson(row.data, Serial);
  Serial.println();
}

void onRefused(const SuperLineError& error) {
  Serial.printf("readings refused: %s %s\n", error.code, error.message);
}

void setup() {
  Serial.begin(115200);
  delay(200);
  Serial.println();
  Serial.println("SuperLine " SUPERLINE_VERSION " Rows");

  WiFi.mode(WIFI_STA);
  WiFi.begin(WIFI_SSID, WIFI_PASS);
  while (WiFi.status() != WL_CONNECTED) {
    delay(250);
    Serial.print(".");
  }
  Serial.println();

  net.setTimeout(10000);  // bounds the one blocking call, the client's connect()

  line.role("guest");
  line.onState([](SuperLineState state) {
    if (state == SuperLineState::Open) Serial.printf("state: open, free heap %u\n", (unsigned)ESP.getFreeHeap());
  });
  line.collection("readings").where("room", "lab").limit(20).subscribe(onRow, onRefused);
  line.begin(SUPERLINE_HOST, SUPERLINE_PORT);
}

void loop() {
  line.loop();
}
