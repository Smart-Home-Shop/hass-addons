// SPDX-License-Identifier: GPL-3.0-or-later
#include "settings.h"
#include <Preferences.h>
#include <esp_random.h>
#include <esp_mac.h>

Settings settings;

static const char *NS = "ttgw";

String Settings::randomKey() {
  uint8_t k[16];
  esp_fill_random(k, sizeof k);
  char hex[33];
  for (int i = 0; i < 16; i++) sprintf(hex + i * 2, "%02x", k[i]);
  return String(hex);
}

void Settings::load() {
  Preferences p;
  p.begin(NS, false);
  uint8_t mac[6];
  esp_read_mac(mac, ESP_MAC_BASE);
  char defName[24];
  snprintf(defName, sizeof defName, "ttlock-gw-%02x%02x", mac[4], mac[5]);

  name = p.getString("name", defName);
  aesKey = p.getString("key", "");
  user = p.getString("user", "admin");
  pass = p.getString("pass", "admin");
  wifiSsid = p.getString("wssid", "");
  wifiPass = p.getString("wpass", "");
  otaPass = p.getString("ota", "");
  p.end();

  if (aesKey.length() != 32) {
    aesKey = randomKey();
    save();
  }
}

void Settings::save() {
  Preferences p;
  p.begin(NS, false);
  p.putString("name", name);
  p.putString("key", aesKey);
  p.putString("user", user);
  p.putString("pass", pass);
  p.putString("wssid", wifiSsid);
  p.putString("wpass", wifiPass);
  p.putString("ota", otaPass);
  p.end();
}
