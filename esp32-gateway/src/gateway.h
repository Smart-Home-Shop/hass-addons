// SPDX-License-Identifier: GPL-3.0-or-later
#pragma once
#include <Arduino.h>
#include <ArduinoJson.h>

#ifndef GATEWAY_PORT
#define GATEWAY_PORT 8080
#endif

// Websocket server speaking the noble-over-websocket protocol of
// kind3r/esp32-ble-gateway, as used by ttlock-sdk-js (NobleWebsocketBinding).
namespace Gateway {
void begin();
void loop();
uint8_t authedClients();
// Clients, lock connections and nearby TTLock devices, for the status page.
void status(JsonObject out);
// The add-on's login: AES-128-CBC of "user:pass" under the gateway key, with
// the challenge as IV and zero padding. Shared with the OTA endpoint.
bool verifyLogin(const uint8_t challenge[16], const char *responseHex);
}  // namespace Gateway
