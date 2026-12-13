// End-to-end function test of the TTLock add-on against a real lock, through HA ingress.
//   node functest.mjs <ingress path> <lock address>     ($HA_TOKEN)
// Changes it makes are temporary and undone: auto-lock is restored, the test PIN is deleted.
import WebSocket from "ws";
import crypto from "crypto";
const [ingress, address] = process.argv.slice(2);
const HA = "192.168.2.7:8123";
const session = await new Promise((resolve, reject) => {
  const ws = new WebSocket(`ws://${HA}/api/websocket`);
  ws.on("message", (raw) => {
    const m = JSON.parse(raw);
    if (m.type === "auth_required") ws.send(JSON.stringify({ type: "auth", access_token: process.env.HA_TOKEN }));
    else if (m.type === "auth_ok") ws.send(JSON.stringify({ id: 1, type: "supervisor/api", endpoint: "/ingress/session", method: "post" }));
    else if (m.id === 1) { ws.close(); m.success ? resolve(m.result.session) : reject(new Error(JSON.stringify(m.error))); }
  });
});
const ws = new WebSocket(`ws://${HA}${ingress.replace(/\/frontend\/?$/, "")}/api`, { headers: { Cookie: `ingress_session=${session}` } });
await new Promise((r) => ws.on("open", r));
const waiters = [];
ws.on("message", (raw) => {
  const m = JSON.parse(raw);
  for (const w of [...waiters]) {
    if (m.type === "error" && (w.errType === undefined || String(m.data.originalMessage || "").includes(`"${w.errType}"`))) { waiters.splice(waiters.indexOf(w), 1); w.reject(new Error(m.data.message)); }
    else if (m.type === w.expect && (!w.match || w.match(m.data))) { waiters.splice(waiters.indexOf(w), 1); w.resolve(m.data); }
  }
});
function req(type, data, expect, match, timeout = 120000) {
  return new Promise((resolve, reject) => {
    const w = { expect, match, resolve, reject, errType: type };
    waiters.push(w);
    setTimeout(() => { const i = waiters.indexOf(w); if (i >= 0) { waiters.splice(i, 1); reject(new Error(`timed out waiting for ${expect}`)); } }, timeout);
    ws.send(JSON.stringify({ type, data }));
  });
}
const results = [];
async function test(name, fn) {
  const t0 = Date.now();
  try { const note = await fn(); results.push([name, "PASS", ((Date.now() - t0) / 1000).toFixed(1) + "s", note || ""]); }
  catch (e) { results.push([name, "FAIL", ((Date.now() - t0) / 1000).toFixed(1) + "s", e.message]); }
  const r = results[results.length - 1]; console.log(r.join("  |  "));
  // a timed-out request is still queued in the add-on: sending more would pile up behind it
  if (r[1] === "FAIL" && /timed out/.test(r[3])) { console.log("Stopping: the add-on is still busy with that request."); ws.close(); process.exit(2); }
}
const fmt = (d) => d.toISOString().replace(/[-:T]/g, "").slice(0, 12); // YYYYMMDDHHmm (lock compares in its own clock)
const local = (d) => { const p = (n) => String(n).padStart(2, "0"); return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}${p(d.getHours())}${p(d.getMinutes())}`; };
const lockOf = (s) => s.locks.find((l) => l.address === address);

const status = await req("status", undefined, "status");
const orig = lockOf(status);
console.log(`Lock ${orig.name}: battery ${orig.battery}%, ${orig.rssi} dBm, auto-lock ${orig.autoLockTime}s\n`);

await test("Activity log read", async () => {
  const ops = await req("operations", { address }, "operations", (d) => d.address === address);
  const list = ops.operations || ops;
  return `${Array.isArray(list) ? list.length : "?"} events${ops.complete === false ? " (older history still loading)" : ""}`;
});

if (!(orig.autoLockTime >= 0)) { console.log("Auto-lock time unknown: not changing it."); }
const newAuto = orig.autoLockTime === 10 ? 15 : 10;
if (orig.autoLockTime >= 0) {
await test(`Auto-lock ${orig.autoLockTime}s -> ${newAuto}s`, async () => {
  const r = await req("settings", { address, settings: { autolock: newAuto } }, "settings", (d) => d.address === address);
  if (!r.settings || r.settings.autolock !== true) throw new Error("not confirmed: " + JSON.stringify(r));
  const s = lockOf(await req("status", undefined, "status"));
  if (s.autoLockTime !== newAuto) throw new Error(`lock reports ${s.autoLockTime}s`);
  return `lock reports ${s.autoLockTime}s`;
});
await test(`Auto-lock restored to ${orig.autoLockTime}s`, async () => {
  const r = await req("settings", { address, settings: { autolock: orig.autoLockTime } }, "settings", (d) => d.address === address);
  if (!r.settings || r.settings.autolock !== true) throw new Error("not confirmed: " + JSON.stringify(r));
  const s = lockOf(await req("status", undefined, "status"));
  if (s.autoLockTime !== orig.autoLockTime) throw new Error(`lock reports ${s.autoLockTime}s`);
  return `lock reports ${s.autoLockTime}s`;
});
}

const pin = String(crypto.randomInt(100000, 1000000));
const pin2 = String(crypto.randomInt(100000, 1000000));
const start = new Date(Date.now() - 5 * 60000), end = new Date(Date.now() + 60 * 60000);
let current = null;
const hasPin = (d, p) => (d.passcodes || []).some((x) => String(x.passCode) === p);
await test("Add temporary PIN (valid 1 h)", async () => {
  const d = await req("passcode", { address, passcode: { type: 3, passCode: -1, newPassCode: pin, startDate: local(start), endDate: local(end) } }, "credentials", (d) => d.address === address && Array.isArray(d.passcodes));
  if (!hasPin(d, pin)) throw new Error("not in the lock's list afterwards: " + JSON.stringify(d.passcodes));
  current = pin;
  const x = d.passcodes.find((x) => String(x.passCode) === pin);
  return `in list, ${x.startDate} -> ${x.endDate}`;
});
await test("Change the PIN", async () => {
  if (!current) throw new Error("skipped: no PIN to change");
  const d = await req("passcode", { address, passcode: { type: 3, passCode: current, newPassCode: pin2, startDate: local(start), endDate: local(end) } }, "credentials", (d) => d.address === address && Array.isArray(d.passcodes));
  if (!hasPin(d, pin2) || hasPin(d, current)) throw new Error("list afterwards: " + JSON.stringify(d.passcodes));
  current = pin2;
  return "old code gone, new code listed";
});
await test("Delete the PIN", async () => {
  if (!current) throw new Error("skipped: nothing to delete");
  const d = await req("passcode", { address, passcode: { type: 3, passCode: current, newPassCode: -1 } }, "credentials", (d) => d.address === address && Array.isArray(d.passcodes));
  if (hasPin(d, current)) throw new Error("still listed");
  current = null;
  return `list now has ${(d.passcodes || []).length} codes`;
});
if (current) { // cleanup if a step failed half way
  console.log("Cleaning up the test PIN…");
  await req("passcode", { address, passcode: { type: 3, passCode: current, newPassCode: -1 } }, "credentials", (d) => d.address === address && Array.isArray(d.passcodes)).catch((e) => console.log("CLEANUP FAILED:", e.message));
}

await test("Read access list (PINs, cards, fingerprints)", async () => {
  const d = await req("credentials", { address }, "credentials", (d) => d.address === address);
  return `${(d.passcodes || []).length} PINs, ${(d.cards || []).length} cards, ${(d.fingers || []).length} fingerprints`;
});

await test("Unlock (auto-locks after it)", async () => {
  await req("unlock", { address }, "lockStatus", (d) => d.address === address && d.locked === 1, 60000);
  const t = Date.now();
  await new Promise((r) => { const w = { expect: "lockStatus", match: (d) => d.address === address && d.locked === 0, resolve: r, reject: r }; waiters.push(w); });
  return `re-locked by itself after ${((Date.now() - t) / 1000).toFixed(0)}s`;
});

console.log(`\n${results.filter((r) => r[1] === "PASS").length}/${results.length} passed`);
ws.close();
process.exit(results.some((r) => r[1] === "FAIL") ? 1 : 0);
