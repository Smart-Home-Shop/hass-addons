// SPDX-License-Identifier: GPL-3.0-or-later
#pragma once
#include <ArduinoJson.h>
#include <functional>

// Port 80: the read-only status page "/" (HTML) and "/api/status" (JSON),
// which never show the AES key or the login, and firmware updates:
//   GET  /api/ota/challenge   -> {"challenge": "<32 hex>"}   (single use, 60 s)
//   POST /api/ota             raw firmware image as the body, headers
//        X-Auth: <hex>        the add-on's login (see Gateway::verifyLogin)
//                             with the challenge as IV
//        X-MD5:  <32 hex>     MD5 of the image (optional, checked if given)
//   -> 200 {"ok":true} and a reboot into the new image, or 4xx/5xx {"error":...}
// The image is written to the inactive OTA slot; the running one is kept
// until the new image has been written and verified.
namespace Web {
void begin(std::function<void(JsonObject)> fillStatus, std::function<void(bool)> onOtaActive);
void loop();
}  // namespace Web
