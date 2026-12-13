// SPDX-License-Identifier: GPL-3.0-or-later
// TTLock BLE gateway: ESP32-S3 + W5500 Ethernet (WiFi as fallback).
// Relays BLE for the TTLock Home Assistant add-on over the noble websocket
// protocol. See README.md.

#include <Arduino.h>
#include <ETH.h>
#include <SPI.h>
#include <WiFi.h>
#include <ESPmDNS.h>
#include <ArduinoOTA.h>
#include "settings.h"
#include "ble.h"
#include <esp_ota_ops.h>
#include "gateway.h"
#include "web.h"

#ifndef BOARD_ID
#define BOARD_ID "esp32-s3-w5500"
#endif
#ifndef FW_VERSION
#define FW_VERSION "0.3.2"
#endif

static bool ethLink = false;
static bool ethUp = false, wifiUp = false, wifiStarted = false, servicesStarted = false;
static uint32_t bootMs;
constexpr uint32_t WIFI_FALLBACK_AFTER_MS = 20000;

// ---------------------------------------------------------------- status LED
// red blink: no network | blue: network, no add-on | green: add-on connected
// cyan: talking to a lock | purple: OTA in progress
static bool otaActive = false;

static void led(uint8_t r, uint8_t g, uint8_t b) {
#ifdef PIN_LED
  rgbLedWrite(PIN_LED, r, g, b);
#endif
}

static void updateLed() {
  static uint32_t last = 0;
  uint32_t now = millis();
  if (now - last < 100) return;
  last = now;
  if (otaActive) return led(16, 0, 16);
  if (!ethUp && !wifiUp) return ((now / 500) % 2) ? led(20, 0, 0) : led(0, 0, 0);
  if (Ble::connectionCount() > 0) return led(0, 16, 16);
  if (Gateway::authedClients() > 0) return led(0, 12, 0);
  led(0, 0, 16);
}

// ---------------------------------------------------------------- network
static void onNetEvent(arduino_event_id_t event, arduino_event_info_t) {
  switch (event) {
    case ARDUINO_EVENT_ETH_START:
      ETH.setHostname(settings.name.c_str());
      break;
    case ARDUINO_EVENT_ETH_CONNECTED:
      ethLink = true;
      Serial.printf("eth link up, %u Mbps %s duplex\n", ETH.linkSpeed(), ETH.fullDuplex() ? "full" : "half");
      break;
    case ARDUINO_EVENT_ETH_GOT_IP:
      ethUp = true;
      Serial.printf("eth ip %s\n", ETH.localIP().toString().c_str());
      if (wifiStarted) {  // Ethernet is back: drop the fallback
        WiFi.disconnect(true);
        WiFi.mode(WIFI_OFF);
        wifiStarted = wifiUp = false;
      }
      break;
    case ARDUINO_EVENT_ETH_DISCONNECTED:
      ethLink = false;
      [[fallthrough]];
    case ARDUINO_EVENT_ETH_LOST_IP:
      if (ethUp) Serial.println("eth down");
      ethUp = false;
      break;
    case ARDUINO_EVENT_WIFI_STA_GOT_IP:
      wifiUp = true;
      Serial.printf("wifi ip %s\n", WiFi.localIP().toString().c_str());
      break;
    case ARDUINO_EVENT_WIFI_STA_DISCONNECTED:
      wifiUp = false;
      break;
    default:
      break;
  }
}

static void startEthernet() {
  // Default hostname for every interface, set before any of them starts, so
  // DHCP and the router show "ttlock-gw-xxxx" rather than "esp32-xxxxxx".
  Network.setHostname(settings.name.c_str());
  Network.onEvent(onNetEvent);
#if defined(PIN_ETH_CS)
  if (!ETH.begin(ETH_PHY_W5500, 1, PIN_ETH_CS, PIN_ETH_INT, PIN_ETH_RST, SPI2_HOST, PIN_ETH_SCK, PIN_ETH_MISO,
                 PIN_ETH_MOSI)) {
    Serial.println("eth: W5500 init FAILED (check pins)");
  }
#endif
}

static void maybeStartWifi() {
  if (ethUp || wifiStarted || settings.wifiSsid.isEmpty()) return;
  if (millis() - bootMs < WIFI_FALLBACK_AFTER_MS && bootMs != 0) return;
  Serial.printf("no ethernet; starting wifi fallback to '%s'\n", settings.wifiSsid.c_str());
  WiFi.mode(WIFI_STA);
  WiFi.setHostname(settings.name.c_str());
  WiFi.setSleep(false);
  WiFi.begin(settings.wifiSsid.c_str(), settings.wifiPass.c_str());
  wifiStarted = true;
}

static void fillStatus(JsonObject s);

static void startServices() {
  if (servicesStarted || (!ethUp && !wifiUp)) return;
  servicesStarted = true;
  // Reached the network: this image works. Where the bootloader has rollback
  // enabled this confirms a freshly updated image; elsewhere it is a no-op.
  esp_ota_mark_app_valid_cancel_rollback();
  Web::begin(fillStatus, [](bool active) {
    otaActive = active;
    if (active) Ble::stopScan();
  });
  if (MDNS.begin(settings.name.c_str())) {
    MDNS.addService("http", "tcp", 80);
    MDNS.addService("ws", "tcp", GATEWAY_PORT);
    MDNS.addServiceTxt("ws", "tcp", "path", "/noble");
  }
  if (!settings.otaPass.isEmpty()) {
    ArduinoOTA.setHostname(settings.name.c_str());
    ArduinoOTA.setPassword(settings.otaPass.c_str());
    ArduinoOTA.onStart([] {
      otaActive = true;
      Ble::stopScan();
    });
    ArduinoOTA.onEnd([] { otaActive = false; });
    ArduinoOTA.onError([](ota_error_t) { otaActive = false; });
    ArduinoOTA.begin();
    Serial.println("OTA enabled");
  }
}

// ---------------------------------------------------------------- status page
static void fillStatus(JsonObject s) {
  s["name"] = settings.name;
  s["version"] = FW_VERSION;
  s["uptime"] = millis() / 1000;
  s["heap"] = ESP.getFreeHeap();
  s["minHeap"] = ESP.getMinFreeHeap();
  s["port"] = GATEWAY_PORT;
  s["board"] = BOARD_ID;
  s["ota"] = true;  // firmware updates over HTTP, authenticated with the gateway login
  s["arduinoOta"] = !settings.otaPass.isEmpty();
  JsonObject net = s["net"].to<JsonObject>();
  net["active"] = ethUp ? "ethernet" : (wifiUp ? "wifi" : "none");
  JsonObject eth = net["eth"].to<JsonObject>();
  eth["link"] = ethLink;
  eth["mac"] = ETH.macAddress();
  if (ethUp) {
    eth["ip"] = ETH.localIP().toString();
    eth["speed"] = ETH.linkSpeed();
  }
  JsonObject wifi = net["wifi"].to<JsonObject>();
  wifi["ssid"] = settings.wifiSsid;
  wifi["mac"] = WiFi.macAddress();
  if (wifiUp) {
    wifi["ip"] = WiFi.localIP().toString();
    wifi["rssi"] = WiFi.RSSI();
  }
  s["ble"]["scanning"] = Ble::scanning();
  Gateway::status(s);
}

// ---------------------------------------------------------------- console
static void printStatus() {
  Serial.printf("\nTTLock BLE gateway %s  (%s)\n", FW_VERSION, settings.name.c_str());
  Serial.printf("  ethernet  %s %s\n", ethUp ? "up" : "down", ethUp ? ETH.localIP().toString().c_str() : "");
  Serial.printf("  wifi      %s %s\n", settings.wifiSsid.isEmpty() ? "not configured" : (wifiUp ? "up" : "down"),
                wifiUp ? WiFi.localIP().toString().c_str() : "");
  Serial.printf("  websocket ws://<ip>:%d/noble, %u add-on client(s)\n", GATEWAY_PORT, Gateway::authedClients());
  Serial.printf("  ble       %s, %u lock connection(s)\n", Ble::scanning() ? "scanning" : "idle",
                (unsigned)Ble::connectionCount());
  Serial.printf("  ota       %s\n", settings.otaPass.isEmpty() ? "disabled" : "enabled");
  Serial.printf("  heap      %lu free, %lu min\n", (unsigned long)ESP.getFreeHeap(), (unsigned long)ESP.getMinFreeHeap());
  Serial.println("\nAdd-on options:");
  Serial.printf("  gateway: noble\n  gateway_host: %s\n  gateway_port: %d\n  gateway_key: %s\n  gateway_user: %s\n  gateway_pass: %s\n\n",
                ethUp ? ETH.localIP().toString().c_str() : (wifiUp ? WiFi.localIP().toString().c_str() : "<ip>"),
                GATEWAY_PORT, settings.aesKey.c_str(), settings.user.c_str(), settings.pass.c_str());
}

static void printHelp() {
  Serial.println(
      "commands:\n"
      "  status                 network, clients and add-on options\n"
      "  name <hostname>        set hostname (reboots)\n"
      "  key <32 hex> | newkey  set or regenerate the AES key\n"
      "  login <user> <pass>    set the add-on's gateway_user / gateway_pass\n"
      "  wifi <ssid> [pass]     WiFi fallback when Ethernet is down; 'wifi -' clears\n"
      "  ota <password>         enable OTA; 'ota -' disables (reboots)\n"
      "  reboot");
}

static void handleLine(String line) {
  line.trim();
  if (line.isEmpty()) return;
  int sp = line.indexOf(' ');
  String cmd = sp < 0 ? line : line.substring(0, sp);
  String arg = sp < 0 ? "" : line.substring(sp + 1);
  arg.trim();

  if (cmd == "status") {
    printStatus();
  } else if (cmd == "name" && arg.length()) {
    settings.name = arg;
    settings.save();
    ESP.restart();
  } else if (cmd == "key" && arg.length() == 32) {
    settings.aesKey = arg;
    settings.aesKey.toLowerCase();
    settings.save();
    Serial.println("key saved");
  } else if (cmd == "newkey") {
    settings.aesKey = Settings::randomKey();
    settings.save();
    Serial.printf("new key %s\n", settings.aesKey.c_str());
  } else if (cmd == "login" && arg.indexOf(' ') > 0) {
    settings.user = arg.substring(0, arg.indexOf(' '));
    settings.pass = arg.substring(arg.indexOf(' ') + 1);
    settings.save();
    Serial.println("login saved");
  } else if (cmd == "wifi" && arg.length()) {
    if (arg == "-") {
      settings.wifiSsid = settings.wifiPass = "";
    } else {
      int s2 = arg.indexOf(' ');
      settings.wifiSsid = s2 < 0 ? arg : arg.substring(0, s2);
      settings.wifiPass = s2 < 0 ? "" : arg.substring(s2 + 1);
    }
    settings.save();
    Serial.println("wifi saved");
  } else if (cmd == "ota" && arg.length()) {
    settings.otaPass = arg == "-" ? "" : arg;
    settings.save();
    ESP.restart();
  } else if (cmd == "reboot") {
    ESP.restart();
  } else {
    printHelp();
  }
}

static void pollConsole() {
  static String buf;
  while (Serial.available()) {
    char c = Serial.read();
    if (c == '\r' || c == '\n') {
      handleLine(buf);
      buf = "";
    } else if (buf.length() < 160) {
      buf += c;
    }
  }
}

// ---------------------------------------------------------------- main
void setup() {
  Serial.begin(115200);
  led(16, 8, 0);
  delay(1500);  // give USB CDC a moment so the banner is seen
  settings.load();
  startEthernet();
  Ble::init(settings.name.c_str());
  Gateway::begin();
  bootMs = millis();
  printStatus();
  printHelp();
}

void loop() {
  maybeStartWifi();
  startServices();
  Gateway::loop();
  if (servicesStarted) Web::loop();
  if (servicesStarted && !settings.otaPass.isEmpty()) ArduinoOTA.handle();
  pollConsole();
  updateLed();
  delay(1);
}
