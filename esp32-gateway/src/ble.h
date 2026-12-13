// SPDX-License-Identifier: GPL-3.0-or-later
#pragma once
#include <Arduino.h>
#include <NimBLEDevice.h>
#include <string>
#include <vector>

// Thin wrapper over NimBLE for the gateway. Peripherals are identified the
// way noble does it: the MAC address in lowercase hex without separators.
//
// NimBLE calls back from its own task, so scan results, notifications and
// disconnects are queued here and handed to the main loop by poll().

struct BleAdvert {
  std::string id, address, addressType, name, mfrData;
  std::vector<std::string> serviceUuids;  // 128-bit, lowercase, dashed
  int rssi = 0;
  bool connectable = true;
  bool hasTx = false;
  int txPower = 0;
};

enum class BleEventType { Advert, Notify, Disconnected };

struct BleEvent {
  BleEventType type;
  BleAdvert advert;                       // Advert
  std::string id, service, characteristic, data;  // Notify / Disconnected
};

namespace Ble {
void init(const char *name);
bool scanning();
void startScan(bool allowDuplicates, const std::vector<std::string> &serviceFilter);
void stopScan();

bool connect(const std::string &id);
void disconnect(const std::string &id);
bool isConnected(const std::string &id);
size_t connectionCount();
int rssi(const std::string &id);

// nullptr if not connected or the service is missing.
const std::vector<NimBLERemoteService *> *services(const std::string &id);
const std::vector<NimBLERemoteCharacteristic *> *characteristics(const std::string &id, const std::string &service);
bool read(const std::string &id, const std::string &service, const std::string &chr, std::string &out);
bool write(const std::string &id, const std::string &service, const std::string &chr,
           const uint8_t *data, size_t len, bool withoutResponse);
bool subscribe(const std::string &id, const std::string &service, const std::string &chr, bool on);

// Pops one queued event; false when the queue is empty.
bool poll(BleEvent &ev);
// Deletes clients whose link has dropped. Call from the main loop.
void reap();

std::string uuid128(const NimBLEUUID &u);
}  // namespace Ble
