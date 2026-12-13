// SPDX-License-Identifier: GPL-3.0-or-later
#pragma once
#include <Arduino.h>

// Persistent settings, kept in NVS. Changed from the serial console.
struct Settings {
  String name;      // hostname and mDNS name
  String aesKey;    // 32 hex chars; the add-on's gateway_key
  String user;      // the add-on's gateway_user
  String pass;      // the add-on's gateway_pass
  String wifiSsid;  // optional: WiFi fallback when Ethernet has no link
  String wifiPass;
  String otaPass;   // ArduinoOTA is only enabled when this is set

  void load();
  void save();
  static String randomKey();
};

extern Settings settings;
