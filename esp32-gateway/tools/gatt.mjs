// SPDX-License-Identifier: GPL-3.0-or-later
// Connect to one lock through the gateway and walk GATT like ttlock-sdk-js:
// services, characteristics, device info reads, fff4 notify.
//   node gatt.mjs <host> <key> <address>
import WebSocket from "ws";
import CryptoJS from "crypto-js";
const [host, key, address] = process.argv.slice(2);
const want = address.toLowerCase();
const ws = new WebSocket(`ws://${host}:8080/noble`);
const send = (o) => { console.log(">>", JSON.stringify(o)); ws.send(JSON.stringify(o)); };
const t0 = Date.now(), ts = () => ((Date.now() - t0) / 1000).toFixed(1).padStart(5);
let pid, svcs = [], pending = [];
ws.on("message", (raw) => {
  const m = JSON.parse(raw.toString());
  if (m.type !== "discover") console.log(ts(), "<<", JSON.stringify(m).slice(0, 300));
  if (m.type === "auth") {
    const r = CryptoJS.AES.encrypt("admin:admin", CryptoJS.enc.Hex.parse(key), { iv: CryptoJS.enc.Hex.parse(m.challenge), mode: CryptoJS.mode.CBC, padding: CryptoJS.pad.ZeroPadding });
    send({ action: "auth", response: r.toString(CryptoJS.format.Hex) });
  } else if (m.type === "stateChange") {
    send({ action: "startScanning", serviceUuids: ["1910"], allowDuplicates: true });
  } else if (m.type === "discover" && m.address.toLowerCase() === want && !pid) {
    pid = m.peripheralUuid; console.log(ts(), "found", m.address, m.rssi);
    send({ action: "stopScanning" }); send({ action: "connect", peripheralUuid: pid });
  } else if (m.type === "connect") {
    send({ action: "discoverServices", peripheralUuid: pid, uuids: [] });
  } else if (m.type === "servicesDiscover") {
    svcs = m.serviceUuids; pending = [...svcs];
    for (const s of svcs) send({ action: "discoverCharacteristics", peripheralUuid: pid, serviceUuid: s, characteristicUuids: [] });
  } else if (m.type === "characteristicsDiscover") {
    for (const c of m.characteristics) {
      if (m.serviceUuid.startsWith("0000180a") && c.properties.includes("read")) send({ action: "read", peripheralUuid: pid, serviceUuid: m.serviceUuid, characteristicUuid: c.uuid });
      if (c.uuid.startsWith("0000fff4")) send({ action: "notify", peripheralUuid: pid, serviceUuid: m.serviceUuid, characteristicUuid: c.uuid, notify: true });
    }
  } else if (m.type === "notify") {
    setTimeout(() => { send({ action: "disconnect", peripheralUuid: pid }); }, 1500);
  } else if (m.type === "disconnect") {
    console.log(ts(), "done"); process.exit(0);
  }
});
setTimeout(() => { console.log("timeout"); process.exit(1); }, 60000);
