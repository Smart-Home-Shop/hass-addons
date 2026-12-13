// SPDX-License-Identifier: GPL-3.0-or-later
// Talks to the gateway exactly as ttlock-sdk-js's NobleWebsocketBinding does:
// AES-128-CBC login, then a scan for TTLock adverts (service 1910).
//   node probe.mjs <host> <key> [user] [pass] [seconds]
import WebSocket from "ws";
import CryptoJS from "crypto-js";

const [host, key, user = "admin", pass = "admin", secs = "15"] = process.argv.slice(2);
if (!host || !key) { console.error("usage: node probe.mjs <host> <key> [user] [pass] [seconds]"); process.exit(2); }

const ws = new WebSocket(`ws://${host}:8080/noble`);
const seen = new Map();
const send = (o) => ws.send(JSON.stringify(o));

ws.on("message", (raw) => {
  const m = JSON.parse(raw.toString());
  if (m.type === "auth") {
    const r = CryptoJS.AES.encrypt(`${user}:${pass}`, CryptoJS.enc.Hex.parse(key), {
      iv: CryptoJS.enc.Hex.parse(m.challenge), mode: CryptoJS.mode.CBC, padding: CryptoJS.pad.ZeroPadding });
    if (seen.has("authTried")) { console.error("FAIL: authentication rejected (key/user/pass)"); process.exit(1); }
    seen.set("authTried", true);
    send({ action: "auth", response: r.toString(CryptoJS.format.Hex) });
  } else if (m.type === "stateChange") {
    console.log(`authenticated, BLE ${m.state}; scanning ${secs}s for TTLock adverts...`);
    send({ action: "startScanning", serviceUuids: ["1910", "00001910-0000-1000-8000-00805f9b34fb"], allowDuplicates: true });
    setTimeout(() => { send({ action: "stopScanning" }); report(); }, Number(secs) * 1000);
  } else if (m.type === "discover") {
    const prev = seen.get(m.peripheralUuid);
    seen.set(m.peripheralUuid, { ...m, count: (prev?.count ?? 0) + 1 });
    if (!prev) console.log(`  found ${m.address}  ${m.advertisement.localName || "(no name)"}  rssi ${m.rssi}`);
  }
});
ws.on("error", (e) => { console.error("FAIL:", e.message); process.exit(1); });

function report() {
  const locks = [...seen.entries()].filter(([k]) => k !== "authTried");
  console.log(`\n${locks.length} TTLock device(s):`);
  for (const [, d] of locks) {
    // byte layout from ttlock-sdk-js parseManufacturerData: bytes 0/1 protocol, then flags
    console.log(`  ${d.address}  ${d.advertisement.localName}  rssi ${d.rssi}  adverts ${d.count}  mfr ${d.advertisement.manufacturerData ?? "-"}`);
  }
  ws.close();
  process.exit(0);
}
