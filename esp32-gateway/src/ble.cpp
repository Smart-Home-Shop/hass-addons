// SPDX-License-Identifier: GPL-3.0-or-later
#include "ble.h"
#include <map>
#include <deque>
#include <mutex>
#include <algorithm>

namespace {

constexpr size_t MAX_QUEUE = 64;
// ttlock-sdk-js gives up on a connect after 10 s, so every attempt must end
// inside that: retry within an 8.5 s budget, at most 4 s per attempt.
constexpr uint32_t CONNECT_BUDGET_MS = 8500;
// Clients are kept after their link drops so the lock's GATT layout (services,
// characteristics, handles) is reused on the next connect instead of being
// rediscovered: that saved about 2-3 s per connect.
constexpr size_t MAX_CLIENTS = CONFIG_BT_NIMBLE_MAX_CONNECTIONS;

std::mutex mtx;                                  // guards queue and known
std::deque<BleEvent> queue;
std::map<std::string, NimBLEAddress> known;      // id -> address (with type) from adverts
std::map<std::string, NimBLEClient *> clients;   // main loop only
std::map<std::string, uint32_t> lastUsed;        // id -> millis(), for evicting cached clients
Ble::ConnectStat stats[Ble::MAX_STATS];          // ring buffer of recent connects
size_t statNext = 0;
Ble::ConnectStat *current = nullptr;             // the most recent connect's record
std::mutex statMtx;
std::vector<std::string> filter;                 // normalised service UUIDs
bool wantDuplicates = false;
bool isScanning = false;

std::string idOf(const NimBLEAddress &a) {
  std::string s = a.toString();
  s.erase(std::remove(s.begin(), s.end(), ':'), s.end());
  std::transform(s.begin(), s.end(), s.begin(), ::tolower);
  return s;
}

// "1910", "0x1910" or the full 128-bit form all compare as the 128-bit form.
std::string normalise(const std::string &in) {
  std::string s = in;
  if (s.rfind("0x", 0) == 0) s = s.substr(2);
  std::transform(s.begin(), s.end(), s.begin(), ::tolower);
  if (s.size() == 4) return "0000" + s + "-0000-1000-8000-00805f9b34fb";
  if (s.size() == 8) return s + "-0000-1000-8000-00805f9b34fb";
  if (s.size() == 32) {  // undashed 128-bit
    return s.substr(0, 8) + "-" + s.substr(8, 4) + "-" + s.substr(12, 4) + "-" + s.substr(16, 4) + "-" + s.substr(20);
  }
  return s;
}

void push(BleEvent &&ev) {
  std::lock_guard<std::mutex> l(mtx);
  if (queue.size() >= MAX_QUEUE) {
    // Drop the oldest advert rather than a notification or disconnect.
    auto it = std::find_if(queue.begin(), queue.end(), [](const BleEvent &e) { return e.type == BleEventType::Advert; });
    if (it == queue.end()) {
      if (ev.type == BleEventType::Advert) return;
      it = queue.begin();
    }
    queue.erase(it);
  }
  queue.push_back(std::move(ev));
}

class ScanCb : public NimBLEScanCallbacks {
  void onResult(const NimBLEAdvertisedDevice *d) override {
    BleAdvert a;
    for (int i = 0; i < d->getServiceUUIDCount(); i++) a.serviceUuids.push_back(Ble::uuid128(d->getServiceUUID(i)));
    if (!filter.empty()) {
      bool match = false;
      for (auto &u : a.serviceUuids)
        if (std::find(filter.begin(), filter.end(), u) != filter.end()) match = true;
      if (!match) return;
    }
    const NimBLEAddress &addr = d->getAddress();
    a.id = idOf(addr);
    a.address = addr.toString();
    uint8_t t = addr.getType();
    a.addressType = (t == BLE_ADDR_PUBLIC || t == BLE_ADDR_PUBLIC_ID) ? "public" : "random";
    a.name = d->getName();
    a.rssi = d->getRSSI();
    a.connectable = d->isConnectable();
    if (d->haveTXPower()) { a.hasTx = true; a.txPower = d->getTXPower(); }
    if (d->haveManufacturerData()) a.mfrData = d->getManufacturerData();
    {
      std::lock_guard<std::mutex> l(mtx);
      known.insert_or_assign(a.id, addr);
    }
    BleEvent ev{BleEventType::Advert};
    ev.advert = std::move(a);
    push(std::move(ev));
  }
  void onScanEnd(const NimBLEScanResults &, int) override { isScanning = false; }
} scanCb;

class ClientCb : public NimBLEClientCallbacks {
  bool onConnParamsUpdateRequest(NimBLEClient *c, const ble_gap_upd_params *p) override {
    std::lock_guard<std::mutex> l(statMtx);
    if (current && current->id == idOf(c->getPeerAddress())) {
      current->peerItvlMin = p->itvl_min;
      current->peerItvlMax = p->itvl_max;
      current->peerLatency = p->latency;
    }
    return true;
  }
  void onDisconnect(NimBLEClient *c, int reason) override {
    log_i("BLE disconnected %s reason %d", c->getPeerAddress().toString().c_str(), reason);
    {
      std::lock_guard<std::mutex> l(statMtx);
      if (current && current->id == idOf(c->getPeerAddress()) && !current->disconnectedAt) {
        current->disconnectedAt = millis();
        current->disconnectReason = reason;
      }
    }
    BleEvent ev{BleEventType::Disconnected};
    ev.id = idOf(c->getPeerAddress());
    push(std::move(ev));
  }
} clientCb;

void onNotify(NimBLERemoteCharacteristic *chr, uint8_t *data, size_t len, bool) {
  BleEvent ev{BleEventType::Notify};
  ev.id = idOf(chr->getClient()->getPeerAddress());
  ev.service = Ble::uuid128(chr->getRemoteService()->getUUID());
  ev.characteristic = Ble::uuid128(chr->getUUID());
  ev.data.assign((const char *)data, len);
  push(std::move(ev));
}

NimBLEClient *liveClient(const std::string &id) {
  auto it = clients.find(id);
  if (it == clients.end() || !it->second->isConnected()) return nullptr;
  return it->second;
}

NimBLERemoteCharacteristic *findChr(const std::string &id, const std::string &service, const std::string &chr) {
  NimBLEClient *c = liveClient(id);
  if (!c) return nullptr;
  NimBLERemoteService *s = c->getService(NimBLEUUID(service));
  if (!s) return nullptr;
  return s->getCharacteristic(NimBLEUUID(chr));
}

// A GATT operation failed on a cached layout: forget the layout so the next
// request discovers it afresh (the lock's firmware may have changed).
void invalidate(const std::string &id) {
  auto it = clients.find(id);
  if (it != clients.end()) it->second->deleteServices();
}

// Times GATT work for the status page's connect history.
struct OpTimer {
  uint32_t start = millis();
  ~OpTimer() {
    std::lock_guard<std::mutex> l(statMtx);
    if (current && !current->disconnectedAt) {
      current->gattOps++;
      current->gattMs += millis() - start;
    }
  }
};

// Makes room for a new client by deleting the least recently used idle one.
void evictIdleClient() {
  std::string oldest;
  uint32_t oldestAt = 0;
  for (auto &kv : clients) {
    if (kv.second->isConnected()) continue;
    uint32_t at = lastUsed[kv.first];
    if (oldest.empty() || (int32_t)(at - oldestAt) < 0) { oldest = kv.first; oldestAt = at; }
  }
  if (oldest.empty()) return;
  NimBLEDevice::deleteClient(clients[oldest]);
  clients.erase(oldest);
  lastUsed.erase(oldest);
}

}  // namespace

namespace Ble {

std::string uuid128(const NimBLEUUID &u) {
  NimBLEUUID copy = u;
  std::string s = copy.to128().toString();
  std::transform(s.begin(), s.end(), s.begin(), ::tolower);
  return s;
}

void init(const char *name) {
  NimBLEDevice::init(name);
  NimBLEDevice::setPower(9);  // dBm, the S3 maximum
  NimBLEScan *scan = NimBLEDevice::getScan();
  scan->setActiveScan(true);  // TTLock puts the name in the scan response
  scan->setInterval(100);
  scan->setWindow(80);        // leave the radio some time for WiFi coexistence
  scan->setMaxResults(0);     // report through callbacks only; store nothing
}

bool scanning() { return isScanning; }

void startScan(bool allowDuplicates, const std::vector<std::string> &serviceFilter) {
  NimBLEScan *scan = NimBLEDevice::getScan();
  if (scan->isScanning()) scan->stop();
  filter.clear();
  for (auto &u : serviceFilter) filter.push_back(normalise(u));
  wantDuplicates = allowDuplicates;
  scan->setScanCallbacks(&scanCb, wantDuplicates);
  scan->setDuplicateFilter(!wantDuplicates);
  isScanning = scan->start(0, false, true);
  log_i("BLE scan %s (duplicates %d, %u filters)", isScanning ? "started" : "FAILED", wantDuplicates, (unsigned)filter.size());
}

void stopScan() {
  NimBLEScan *scan = NimBLEDevice::getScan();
  if (scan->isScanning()) scan->stop();
  isScanning = false;
}

bool connect(const std::string &id) {
  if (liveClient(id)) return true;
  NimBLEAddress addr;
  {
    std::lock_guard<std::mutex> l(mtx);
    auto it = known.find(id);
    if (it == known.end()) {
      log_w("connect: %s was never seen in a scan", id.c_str());
      return false;
    }
    addr = it->second;
  }
  // Scanning while connecting makes connects much less reliable.
  stopScan();

  NimBLEClient *c = nullptr;
  auto it = clients.find(id);
  if (it != clients.end()) c = it->second;
  if (!c) {
    if (clients.size() >= MAX_CLIENTS) evictIdleClient();
    c = NimBLEDevice::createClient(addr);
    if (!c) {
      log_e("connect: no free client slot");
      return false;
    }
    c->setClientCallbacks(&clientCb, false);
    // 15-30 ms intervals: each GATT round trip costs a couple of intervals.
    c->setConnectionParams(12, 24, 0, 400);
    // Retry 0x3e (link not established) here instead of inside NimBLE, so
    // the status page can show how often it happens.
    NimBLEClient::Config cfg = c->getConfig();
    cfg.connectFailRetries = 0;
    c->setConfig(cfg);
    clients[id] = c;
  }
  lastUsed[id] = millis();

  ConnectStat st;
  st.id = id;
  st.at = millis();
  st.cachedLayout = !c->getServices(false).empty();
  {
    std::lock_guard<std::mutex> l(statMtx);
    stats[statNext] = st;
    current = &stats[statNext];
    statNext = (statNext + 1) % MAX_STATS;
  }

  bool ok = false;
  int attempts = 0, lastErr = 0;
  const uint32_t start = millis();
  while (!ok) {
    uint32_t left = CONNECT_BUDGET_MS - (millis() - start);
    if ((int32_t)left < 1000) break;  // not worth another attempt
    attempts++;
    // One attempt may use the whole budget: a timeout means the lock was not
    // advertising, and restarting the attempt does not help with that. Quick
    // failures (0x3e, connection not established) are retried.
    c->setConnectTimeout(left);
    // Keep the cached layout; no MTU exchange (TTLock frames are 20 bytes).
    ok = c->connect(addr, false, false, false);
    if (!ok) {
      lastErr = c->getLastError();
      log_w("connect %s attempt %d failed (%d) after %u ms", id.c_str(), attempts, lastErr, (unsigned)(millis() - start));
      {
        std::lock_guard<std::mutex> l(statMtx);
        if (current->failures.size() < 40) current->failures += (current->failures.empty() ? "" : ",") + std::to_string(lastErr) + "@" + std::to_string(millis() - start);
      }
      delay(50);
    }
  }
  {
    std::lock_guard<std::mutex> l(statMtx);
    current->connectMs = millis() - start;
    current->attempts = attempts;
    current->ok = ok;
    current->error = ok ? 0 : lastErr;
    if (ok) {
      NimBLEConnInfo ci = c->getConnInfo();
      current->itvl = ci.getConnInterval();
    }
  }
  if (!ok) {
    // Keep the client (and any cached layout) for the next try.
    return false;
  }
  return true;
}

void disconnect(const std::string &id) {
  auto it = clients.find(id);
  if (it != clients.end() && it->second->isConnected()) it->second->disconnect();
}

bool isConnected(const std::string &id) { return liveClient(id) != nullptr; }

size_t connectionCount() {
  size_t n = 0;
  for (auto &kv : clients)
    if (kv.second->isConnected()) n++;
  return n;
}

int rssi(const std::string &id) {
  NimBLEClient *c = liveClient(id);
  return c ? c->getRssi() : 0;
}

const std::vector<NimBLERemoteService *> *services(const std::string &id) {
  NimBLEClient *c = liveClient(id);
  if (!c) return nullptr;
  OpTimer t;
  const auto &cached = c->getServices(false);
  if (!cached.empty()) return &cached;
  return &c->getServices(true);
}

const std::vector<NimBLERemoteCharacteristic *> *characteristics(const std::string &id, const std::string &service) {
  NimBLEClient *c = liveClient(id);
  if (!c) return nullptr;
  OpTimer t;
  NimBLERemoteService *s = c->getService(NimBLEUUID(service));
  if (!s) return nullptr;
  const auto &cached = s->getCharacteristics(false);
  if (!cached.empty()) return &cached;
  return &s->getCharacteristics(true);
}

bool read(const std::string &id, const std::string &service, const std::string &chr, std::string &out) {
  OpTimer t;
  NimBLERemoteCharacteristic *ch = findChr(id, service, chr);
  if (!ch || !ch->canRead()) return false;
  NimBLEAttValue v = ch->readValue();
  if (ch->getClient()->getLastError() != 0 && v.length() == 0) {
    invalidate(id);
    return false;
  }
  out.assign((const char *)v.data(), v.length());
  return true;
}

bool write(const std::string &id, const std::string &service, const std::string &chr,
           const uint8_t *data, size_t len, bool withoutResponse) {
  OpTimer t;
  NimBLERemoteCharacteristic *ch = findChr(id, service, chr);
  if (!ch) return false;
  bool response = !withoutResponse || !ch->canWriteNoResponse();
  bool ok = ch->writeValue(data, len, response);
  if (!ok && liveClient(id)) invalidate(id);
  return ok;
}

bool subscribe(const std::string &id, const std::string &service, const std::string &chr, bool on) {
  OpTimer t;
  NimBLERemoteCharacteristic *ch = findChr(id, service, chr);
  if (!ch) return false;
  if (!on) return ch->unsubscribe();
  bool ok = false;
  if (ch->canNotify()) ok = ch->subscribe(true, onNotify, true);
  else if (ch->canIndicate()) ok = ch->subscribe(false, onNotify, true);
  if (!ok && liveClient(id)) invalidate(id);
  return ok;
}

bool poll(BleEvent &ev) {
  std::lock_guard<std::mutex> l(mtx);
  if (queue.empty()) return false;
  ev = std::move(queue.front());
  queue.pop_front();
  return true;
}

void reap() {
  // Idle clients are kept as a GATT cache; only drop ones for locks not used
  // for a day, so the table cannot grow stale forever.
  for (auto it = clients.begin(); it != clients.end();) {
    if (!it->second->isConnected() && millis() - lastUsed[it->first] > 24UL * 3600 * 1000) {
      NimBLEDevice::deleteClient(it->second);
      lastUsed.erase(it->first);
      it = clients.erase(it);
    } else {
      ++it;
    }
  }
}

size_t recentConnects(ConnectStat *out, size_t max) {
  std::lock_guard<std::mutex> l(statMtx);
  size_t n = 0;
  for (size_t i = 0; i < MAX_STATS && n < max; i++) {
    const ConnectStat &st = stats[(statNext + MAX_STATS - 1 - i) % MAX_STATS];
    if (st.id.empty()) break;
    out[n++] = st;
  }
  return n;
}

}  // namespace Ble
