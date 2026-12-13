// Time a TTLock-style connect through the gateway, step by step, as the SDK does it.
//   node conntime.mjs <host> <key> <address> [runs]
import WebSocket from "ws";
import CryptoJS from "crypto-js";
const [host, key, address, runs = "2"] = process.argv.slice(2);
const id = address.replace(/:/g, "").toLowerCase();
const ws = new WebSocket(`ws://${host}:8080/noble`);
const send = (o) => ws.send(JSON.stringify(o));
let waiters = [];
const wait = (pred, ms = 15000) => new Promise((res, rej) => {
  const w = { pred, res }; waiters.push(w);
  setTimeout(() => { waiters = waiters.filter((x) => x !== w); rej(new Error("timeout")); }, ms);
});
ws.on("message", (raw) => {
  const m = JSON.parse(raw.toString());
  if (m.type === "auth") {
    const r = CryptoJS.AES.encrypt("admin:admin", CryptoJS.enc.Hex.parse(key), { iv: CryptoJS.enc.Hex.parse(m.challenge), mode: CryptoJS.mode.CBC, padding: CryptoJS.pad.ZeroPadding });
    send({ action: "auth", response: r.toString(CryptoJS.format.Hex) });
  }
  for (const w of [...waiters]) if (w.pred(m)) { waiters = waiters.filter((x) => x !== w); w.res(m); }
});
const P = { peripheralUuid: id };
async function run(n) {
  const t0 = Date.now(); let tl = t0;
  const lap = (s) => { const now = Date.now(); console.log(`  ${((now - t0) / 1000).toFixed(2).padStart(5)}  +${((now - tl) / 1000).toFixed(2)}  ${s}`); tl = now; };
  console.log(`run ${n}`);
  send({ action: "startScanning", serviceUuids: ["1910"], allowDuplicates: true });
  await wait((m) => m.type === "discover" && m.peripheralUuid === id, 30000); lap("advert heard");
  send({ action: "stopScanning" });
  send({ action: "connect", ...P });
  const c = await wait((m) => (m.type === "connect" || m.type === "disconnect") && m.peripheralUuid === id, 20000);
  lap(`link ${c.type}${c.reason ? " " + c.reason : ""}`); if (c.type !== "connect") return;
  send({ action: "discoverServices", ...P, uuids: [] });
  const s = await wait((m) => m.type === "servicesDiscover"); lap(`services ${s.serviceUuids.join(",")}`);
  for (const svc of ["1800", "180a"]) {
    send({ action: "discoverCharacteristics", ...P, serviceUuid: svc, characteristicUuids: [] });
    const ch = await wait((m) => m.type === "characteristicsDiscover" && m.serviceUuid === svc); lap(`chars ${svc}: ${ch.characteristics.length}`);
    for (const x of ch.characteristics.filter((x) => x.properties.includes("read"))) {
      send({ action: "read", ...P, serviceUuid: svc, characteristicUuid: x.uuid });
      await wait((m) => m.type === "read" && m.characteristicUuid === x.uuid);
    }
    lap(`read ${svc}`);
  }
  send({ action: "discoverCharacteristics", ...P, serviceUuid: "1910", characteristicUuids: [] });
  const ch = await wait((m) => m.type === "characteristicsDiscover" && m.serviceUuid === "1910"); lap(`chars 1910: ${ch.characteristics.map((x) => x.uuid).join(",")}`);
  const nc = ch.characteristics.find((x) => x.properties.includes("notify") || x.properties.includes("indicate"));
  send({ action: "notify", ...P, serviceUuid: "1910", characteristicUuid: nc.uuid, notify: true });
  await wait((m) => m.type === "notify"); lap("subscribed");
  send({ action: "disconnect", ...P });
  await wait((m) => m.type === "disconnect" && m.peripheralUuid === id).catch(() => {}); lap("disconnected");
}
ws.on("open", async () => {
  await wait((m) => m.type === "stateChange");
  for (let i = 1; i <= +runs; i++) { try { await run(i); } catch (e) { console.log("  failed:", e.message); } }
  send({ action: "startScanning", serviceUuids: ["1910"], allowDuplicates: true });  // leave the add-on's scan running
  setTimeout(() => process.exit(0), 300);
});
