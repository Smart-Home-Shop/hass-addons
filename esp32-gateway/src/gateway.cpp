// SPDX-License-Identifier: GPL-3.0-or-later
#include "gateway.h"
#include "ble.h"
#include "settings.h"
#include <WebSocketsServer.h>
#include <ArduinoJson.h>
#include "aes/esp_aes.h"
#include <esp_random.h>
#include <map>
#include <algorithm>

// Protocol summary (all messages are JSON text frames):
//   gw -> client  {"type":"auth","challenge":<32 hex>}       on connect
//   client -> gw  {"action":"auth","response":<hex>}         AES-128-CBC of "user:pass",
//                                                            key = gateway_key, IV = challenge,
//                                                            zero padding
//   gw -> client  {"type":"stateChange","state":"poweredOn"} once authenticated
// After that, client actions mirror noble's binding API (startScanning, connect,
// discoverServices, discoverCharacteristics, read, write, notify, disconnect, ...)
// and the gateway answers with the matching noble events.

namespace {

struct ClientState {
  bool connected = false;
  bool authed = false;
  uint8_t challenge[16];
  uint32_t connectedAt = 0;
  IPAddress ip;
  std::vector<std::string> filter;  // service filter from startScanning
};

// TTLock devices heard recently, for the status page.
struct Seen {
  std::string address, name;
  int rssi = 0;
  int battery = -1;
  bool unlocked = false, pairable = false;
  uint32_t lastMs = 0;
};
std::map<std::string, Seen> seen;
constexpr size_t MAX_SEEN = 24;
constexpr uint32_t IDLE_SCAN_RETRY_MS = 5000;
const std::string TTLOCK_SERVICE = "00001910-0000-1000-8000-00805f9b34fb";

// Advert layout from ttlock-sdk-js TTBluetoothDevice.parseManufacturerData.
void recordSeen(const BleAdvert &a) {
  if (std::find(a.serviceUuids.begin(), a.serviceUuids.end(), TTLOCK_SERVICE) == a.serviceUuids.end()) return;
  if (seen.size() >= MAX_SEEN && !seen.count(a.id)) {
    auto oldest = seen.begin();
    for (auto it = seen.begin(); it != seen.end(); ++it)
      if (it->second.lastMs < oldest->second.lastMs) oldest = it;
    seen.erase(oldest);
  }
  Seen &e = seen[a.id];
  e.address = a.address;
  if (!a.name.empty()) e.name = a.name;
  e.rssi = a.rssi;
  e.lastMs = millis();
  const std::string &m = a.mfrData;
  if (m.size() >= 15) {
    size_t off = ((uint8_t)m[0] == 5 && (uint8_t)m[1] == 3) ? 3 : 8;
    uint8_t params = (uint8_t)m[off];
    e.unlocked = params & 0x01;
    e.pairable = params & 0x04;
    int b = (int8_t)m[off + 1];
    e.battery = (b >= 0 && b <= 100) ? b : -1;
  }
}

constexpr uint32_t AUTH_TIMEOUT_MS = 10000;

WebSocketsServer ws(GATEWAY_PORT);
ClientState cs[WEBSOCKETS_SERVER_CLIENT_MAX];
std::map<std::string, uint8_t> owner;  // peripheral id -> websocket client

String toHex(const uint8_t *d, size_t n) {
  String s;
  s.reserve(n * 2);
  char b[3];
  for (size_t i = 0; i < n; i++) {
    sprintf(b, "%02x", d[i]);
    s += b;
  }
  return s;
}

size_t fromHex(const char *hex, uint8_t *out, size_t max) {
  size_t n = strlen(hex) / 2;
  if (n > max) n = max;
  for (size_t i = 0; i < n; i++) {
    char b[3] = {hex[i * 2], hex[i * 2 + 1], 0};
    out[i] = (uint8_t)strtoul(b, nullptr, 16);
  }
  return n;
}

void send(uint8_t num, JsonDocument &doc) {
  String out;
  serializeJson(doc, out);
  ws.sendTXT(num, out);
}

void sendAuthChallenge(uint8_t num) {
  esp_fill_random(cs[num].challenge, 16);
  JsonDocument d;
  d["type"] = "auth";
  d["challenge"] = toHex(cs[num].challenge, 16);
  send(num, d);
}

bool checkAuth(uint8_t num, const char *responseHex) { return Gateway::verifyLogin(cs[num].challenge, responseHex); }

}  // namespace

bool Gateway::verifyLogin(const uint8_t challenge[16], const char *responseHex) {
  size_t hexLen = strlen(responseHex);
  if (hexLen == 0 || hexLen % 32 != 0 || hexLen > 256) return false;
  uint8_t enc[128], dec[129];
  size_t n = fromHex(responseHex, enc, sizeof enc);

  uint8_t key[16];
  fromHex(settings.aesKey.c_str(), key, 16);
  uint8_t iv[16];
  memcpy(iv, challenge, 16);

  esp_aes_context ctx;
  esp_aes_init(&ctx);
  esp_aes_setkey(&ctx, key, 128);
  int rc = esp_aes_crypt_cbc(&ctx, ESP_AES_DECRYPT, n, iv, enc, dec);
  esp_aes_free(&ctx);
  if (rc != 0) return false;
  dec[n] = 0;  // zero padding: the string ends at the first NUL

  String expected = settings.user + ":" + settings.pass;
  return expected == (const char *)dec;
}

namespace {

void sendState(uint8_t num) {
  JsonDocument d;
  d["type"] = "stateChange";
  d["state"] = "poweredOn";
  send(num, d);
}

void sendPeripheral(uint8_t num, const char *type, const std::string &id, const char *reason = nullptr) {
  JsonDocument d;
  d["type"] = type;
  d["peripheralUuid"] = id;
  if (reason) d["reason"] = reason;
  send(num, d);
}

void releasePeripheral(const std::string &id) { owner.erase(id); }

void clientGone(uint8_t num) {
  for (auto it = owner.begin(); it != owner.end();) {
    if (it->second == num) {
      Ble::disconnect(it->first);
      it = owner.erase(it);
    } else {
      ++it;
    }
  }
  cs[num] = ClientState();
  if (Gateway::authedClients() == 0) Ble::stopScan();
}

void handleAction(uint8_t num, JsonDocument &cmd) {
  const char *action = cmd["action"] | "";

  if (!cs[num].authed) {
    if (strcmp(action, "auth") == 0 && checkAuth(num, cmd["response"] | "")) {
      cs[num].authed = true;
      Serial.printf("[ws %u] authenticated\n", num);
      sendState(num);
    } else {
      Serial.printf("[ws %u] authentication failed\n", num);
      sendAuthChallenge(num);
    }
    return;
  }

  if (strcmp(action, "startScanning") == 0) {
    std::vector<std::string> f;
    for (JsonVariant v : cmd["serviceUuids"].as<JsonArray>()) f.push_back(v.as<std::string>());
    cs[num].filter = f;
    Ble::startScan(cmd["allowDuplicates"] | false, f);
    return;
  }
  if (strcmp(action, "stopScanning") == 0) {
    Ble::stopScan();
    return;
  }

  const char *pid = cmd["peripheralUuid"] | "";
  if (!*pid) return;
  std::string id(pid);

  if (strcmp(action, "connect") == 0) {
    auto it = owner.find(id);
    if (it != owner.end() && it->second != num) {
      sendPeripheral(num, "disconnect", id, "denied");
      return;
    }
    owner[id] = num;
    Serial.printf("[ws %u] connect %s\n", num, pid);
    if (Ble::connect(id)) {
      sendPeripheral(num, "connect", id);
    } else {
      releasePeripheral(id);
      sendPeripheral(num, "disconnect", id, "failed");
    }
    return;
  }

  auto it = owner.find(id);
  if (it == owner.end() || it->second != num || !Ble::isConnected(id)) {
    if (it != owner.end() && it->second == num) releasePeripheral(id);
    sendPeripheral(num, "disconnect", id, "not connected");
    return;
  }

  if (strcmp(action, "disconnect") == 0) {
    Ble::disconnect(id);  // the BLE callback sends the disconnect event
  } else if (strcmp(action, "updateRssi") == 0) {
    JsonDocument d;
    d["type"] = "rssiUpdate";
    d["peripheralUuid"] = id;
    d["rssi"] = Ble::rssi(id);
    send(num, d);
  } else if (strcmp(action, "discoverServices") == 0) {
    auto *svcs = Ble::services(id);
    if (!svcs) return;
    JsonDocument d;
    d["type"] = "servicesDiscover";
    d["peripheralUuid"] = id;
    JsonArray a = d["serviceUuids"].to<JsonArray>();
    for (auto *s : *svcs) a.add(Ble::uuid128(s->getUUID()));
    send(num, d);
  } else if (strcmp(action, "discoverCharacteristics") == 0) {
    std::string svc = cmd["serviceUuid"] | "";
    auto *chrs = Ble::characteristics(id, svc);
    if (!chrs) {
      sendPeripheral(num, "disconnect", id, "aborted");
      releasePeripheral(id);
      Ble::disconnect(id);
      return;
    }
    JsonDocument d;
    d["type"] = "characteristicsDiscover";
    d["peripheralUuid"] = id;
    d["serviceUuid"] = svc;
    JsonArray a = d["characteristics"].to<JsonArray>();
    for (auto *c : *chrs) {
      JsonObject o = a.add<JsonObject>();
      o["uuid"] = Ble::uuid128(c->getUUID());
      JsonArray p = o["properties"].to<JsonArray>();
      if (c->canRead()) p.add("read");
      if (c->canWrite()) p.add("write");
      if (c->canWriteNoResponse()) p.add("writeWithoutResponse");
      if (c->canNotify()) p.add("notify");
      if (c->canIndicate()) p.add("indicate");
      if (c->canBroadcast()) p.add("broadcast");
    }
    send(num, d);
  } else if (strcmp(action, "read") == 0) {
    std::string svc = cmd["serviceUuid"] | "", chr = cmd["characteristicUuid"] | "";
    std::string value;
    Ble::read(id, svc, chr, value);
    JsonDocument d;
    d["type"] = "read";
    d["peripheralUuid"] = id;
    d["serviceUuid"] = svc;
    d["characteristicUuid"] = chr;
    // The original gateway sends "00" for an empty value; keep that.
    d["data"] = value.empty() ? String("00") : toHex((const uint8_t *)value.data(), value.size());
    d["isNotification"] = false;
    send(num, d);
  } else if (strcmp(action, "write") == 0) {
    std::string svc = cmd["serviceUuid"] | "", chr = cmd["characteristicUuid"] | "";
    const char *hex = cmd["data"] | "";
    uint8_t buf[512];
    size_t n = fromHex(hex, buf, sizeof buf);
    if (!Ble::write(id, svc, chr, buf, n, cmd["withoutResponse"] | false))
      Serial.printf("[ws %u] write to %s failed\n", num, chr.c_str());
    JsonDocument d;
    d["type"] = "write";
    d["peripheralUuid"] = id;
    d["serviceUuid"] = svc;
    d["characteristicUuid"] = chr;
    send(num, d);
  } else if (strcmp(action, "notify") == 0) {
    std::string svc = cmd["serviceUuid"] | "", chr = cmd["characteristicUuid"] | "";
    bool on = cmd["notify"] | false;
    bool ok = Ble::subscribe(id, svc, chr, on);
    JsonDocument d;
    d["type"] = "notify";
    d["peripheralUuid"] = id;
    d["serviceUuid"] = svc;
    d["characteristicUuid"] = chr;
    d["state"] = ok ? on : false;
    send(num, d);
  } else {
    Serial.printf("[ws %u] unsupported action %s\n", num, action);
  }
}

void onWs(uint8_t num, WStype_t type, uint8_t *payload, size_t len) {
  switch (type) {
    case WStype_CONNECTED: {
      IPAddress ip = ws.remoteIP(num);
      Serial.printf("[ws %u] connected from %s\n", num, ip.toString().c_str());
      cs[num] = ClientState();
      cs[num].connected = true;
      cs[num].connectedAt = millis();
      cs[num].ip = ip;
      sendAuthChallenge(num);
      break;
    }
    case WStype_DISCONNECTED:
      Serial.printf("[ws %u] disconnected\n", num);
      clientGone(num);
      break;
    case WStype_TEXT: {
      JsonDocument cmd;
      if (deserializeJson(cmd, payload, len)) {
        Serial.printf("[ws %u] bad JSON\n", num);
        return;
      }
      handleAction(num, cmd);
      break;
    }
    default:
      break;
  }
}

bool filterMatches(const ClientState &c, const BleAdvert &a) {
  if (c.filter.empty()) return true;
  for (auto &f : c.filter) {
    std::string want = f;
    if (want.rfind("0x", 0) == 0) want = want.substr(2);
    for (auto &u : a.serviceUuids) {
      if (u == want) return true;
      if (want.size() == 4 && u.compare(4, 4, want) == 0 && u.compare(8, 28, "-0000-1000-8000-00805f9b34fb") == 0)
        return true;
    }
  }
  return false;
}

void dispatch(const BleEvent &ev) {
  switch (ev.type) {
    case BleEventType::Advert: {
      const BleAdvert &a = ev.advert;
      recordSeen(a);
      if (Gateway::authedClients() == 0) break;
      JsonDocument d;
      d["type"] = "discover";
      d["peripheralUuid"] = a.id;
      d["address"] = a.address;
      d["addressType"] = a.addressType;
      d["connectable"] = a.connectable ? "true" : "false";
      d["rssi"] = a.rssi;
      JsonObject adv = d["advertisement"].to<JsonObject>();
      adv["localName"] = a.name;
      if (a.hasTx) adv["txPowerLevel"] = a.txPower;
      JsonArray su = adv["serviceUuids"].to<JsonArray>();
      for (auto &u : a.serviceUuids) su.add(u);
      if (!a.mfrData.empty()) adv["manufacturerData"] = toHex((const uint8_t *)a.mfrData.data(), a.mfrData.size());
      String out;
      serializeJson(d, out);
      for (uint8_t i = 0; i < WEBSOCKETS_SERVER_CLIENT_MAX; i++)
        if (cs[i].authed && filterMatches(cs[i], a)) ws.sendTXT(i, out);
      break;
    }
    case BleEventType::Notify: {
      auto it = owner.find(ev.id);
      if (it == owner.end()) return;
      JsonDocument d;
      d["type"] = "read";
      d["peripheralUuid"] = ev.id;
      d["serviceUuid"] = ev.service;
      d["characteristicUuid"] = ev.characteristic;
      d["data"] = toHex((const uint8_t *)ev.data.data(), ev.data.size());
      d["isNotification"] = true;
      send(it->second, d);
      break;
    }
    case BleEventType::Disconnected: {
      auto it = owner.find(ev.id);
      if (it != owner.end()) {
        sendPeripheral(it->second, "disconnect", ev.id);
        owner.erase(it);
      }
      break;
    }
  }
}

}  // namespace

namespace Gateway {

void begin() {
  ws.begin();
  ws.onEvent(onWs);
  ws.enableHeartbeat(15000, 5000, 3);
}

void loop() {
  ws.loop();

  BleEvent ev;
  int budget = 16;  // keep the loop responsive under a flood of adverts
  while (budget-- > 0 && Ble::poll(ev)) dispatch(ev);
  Ble::reap();

  // With no add-on connected, keep a TTLock-only scan running so the status
  // page can show nearby locks. The add-on's own startScanning replaces it.
  static uint32_t lastIdleScan = 0;
  if (authedClients() == 0 && !Ble::scanning() && Ble::connectionCount() == 0 &&
      millis() - lastIdleScan > IDLE_SCAN_RETRY_MS) {
    lastIdleScan = millis();
    Ble::startScan(true, {TTLOCK_SERVICE});
  }

  uint32_t now = millis();
  for (uint8_t i = 0; i < WEBSOCKETS_SERVER_CLIENT_MAX; i++) {
    if (cs[i].connected && !cs[i].authed && now - cs[i].connectedAt > AUTH_TIMEOUT_MS) {
      Serial.printf("[ws %u] no auth in time, dropping\n", i);
      ws.disconnect(i);
      cs[i].connectedAt = now;  // avoid repeating before the disconnect event lands
    }
  }
}

void status(JsonObject out) {
  JsonArray clients = out["clients"].to<JsonArray>();
  for (uint8_t i = 0; i < WEBSOCKETS_SERVER_CLIENT_MAX; i++) {
    if (!cs[i].connected) continue;
    JsonObject c = clients.add<JsonObject>();
    c["ip"] = cs[i].ip.toString();
    c["authenticated"] = cs[i].authed;
    c["connectedSecs"] = (millis() - cs[i].connectedAt) / 1000;
  }
  JsonArray conns = out["connections"].to<JsonArray>();
  for (auto &kv : owner) {
    if (!Ble::isConnected(kv.first)) continue;
    JsonObject c = conns.add<JsonObject>();
    c["id"] = kv.first;
    auto s = seen.find(kv.first);
    if (s != seen.end()) c["name"] = s->second.name;
  }
  uint32_t now = millis();
  Ble::ConnectStat st[Ble::MAX_STATS];
  size_t n = Ble::recentConnects(st, Ble::MAX_STATS);
  JsonArray rc = out["recentConnects"].to<JsonArray>();
  for (size_t i = 0; i < n; i++) {
    JsonObject c = rc.add<JsonObject>();
    auto s = seen.find(st[i].id);
    c["name"] = s != seen.end() ? s->second.name : st[i].id;
    c["agoSecs"] = (now - st[i].at) / 1000;
    c["ok"] = st[i].ok;
    c["connectMs"] = st[i].connectMs;
    c["attempts"] = st[i].attempts;
    if (st[i].error) c["error"] = st[i].error;
    if (!st[i].failures.empty()) c["failures"] = st[i].failures;
    c["cachedLayout"] = st[i].cachedLayout;
    c["gattOps"] = st[i].gattOps;
    c["gattMs"] = st[i].gattMs;
    if (st[i].itvl) c["intervalMs"] = st[i].itvl * 1.25;
    if (st[i].peerItvlMax) {
      c["peerIntervalMs"] = String(st[i].peerItvlMin * 1.25, 1) + "-" + String(st[i].peerItvlMax * 1.25, 1);
      c["peerLatency"] = st[i].peerLatency;
    }
    if (st[i].disconnectedAt) {
      c["linkSecs"] = (st[i].disconnectedAt - st[i].at) / 1000.0;
      c["disconnectReason"] = st[i].disconnectReason;
    }
  }
  JsonArray locks = out["locks"].to<JsonArray>();
  for (auto &kv : seen) {
    const Seen &e = kv.second;
    JsonObject l = locks.add<JsonObject>();
    l["address"] = e.address;
    l["name"] = e.name;
    l["rssi"] = e.rssi;
    if (e.battery >= 0) l["battery"] = e.battery;
    l["unlocked"] = e.unlocked;
    l["pairable"] = e.pairable;
    l["connected"] = Ble::isConnected(kv.first);
    l["ageSecs"] = (now - e.lastMs) / 1000;
  }
}

uint8_t authedClients() {
  uint8_t n = 0;
  for (auto &c : cs)
    if (c.authed) n++;
  return n;
}

}  // namespace Gateway
