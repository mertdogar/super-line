// Connects over wss:// as a plugin-auth identity with an API key and sends a reading every minute. ESP32.
// A server that takes devices sets rejectUnauthenticated: without it a wrong key connects as a guest.
#include <WiFi.h>
#include <NetworkClientSecure.h>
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
#define SUPERLINE_API_KEY "slp_your-key"
#endif
#ifndef REPORT_EVERY_MS
#define REPORT_EVERY_MS 60000UL
#endif

NetworkClientSecure net;
SuperLine line(net);
unsigned long reportedAt = 0;
bool reported = false;

void onReported(const SuperLineResult& result) {
  if (!result.ok) {
    Serial.printf("report failed: %s %s\n", result.error.code, result.error.message);
    return;
  }
  Serial.print("report accepted: ");
  serializeJson(result.data, Serial);
  Serial.println();
}

void onState(SuperLineState state) {
  if (state == SuperLineState::Connecting) Serial.println("state: connecting");
  if (state == SuperLineState::Open) Serial.println("state: open");
  // Nothing is retried after a refusal. Fix the key, then call line.begin() again or restart the board.
  if (state == SuperLineState::Refused) Serial.println("state: refused, the server did not accept this API key");
}

void setup() {
  Serial.begin(115200);
  delay(200);
  Serial.println();
  Serial.println("SuperLine " SUPERLINE_VERSION " ApiKey");

  WiFi.mode(WIFI_STA);
  WiFi.begin(WIFI_SSID, WIFI_PASS);
  while (WiFi.status() != WL_CONNECTED) {
    delay(250);
    Serial.print(".");
  }
  Serial.println();

  net.useBuiltinCACertBundle();  // or net.setCACert(pem) for a private certificate authority
  net.setTimeout(10000);         // bounds the one blocking call, the client's connect()

  line.role("device");  // the role the key was created for
  line.apiKey(SUPERLINE_API_KEY);
  line.onState(onState);
  line.begin(SUPERLINE_HOST, SUPERLINE_PORT);
}

void loop() {
  line.loop();
  if (!line.connected()) return;
  if (reported && millis() - reportedAt < REPORT_EVERY_MS) return;
  reported = true;
  reportedAt = millis();
  JsonDocument input;
  input["celsius"] = 21.5;  // put a sensor reading here
  line.request("report", input, onReported);
}
