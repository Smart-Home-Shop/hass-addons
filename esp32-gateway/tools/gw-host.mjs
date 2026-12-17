// Point the TTLock add-on at a new gateway address, e.g. after the gateway moves to Ethernet.
//   HA_HOST=<ha ip:8123> HA_TOKEN=<long-lived token> node gw-host.mjs <add-on ingress path> <new gateway host>
// The ingress path is the add-on's ingress_url (Supervisor /addons/<slug>/info).
// Reads the saved gateway settings, swaps the host, tests the login, then saves (the add-on restarts).
// Never prints the key or password.
import WebSocket from "ws";
const [ingress, host] = process.argv.slice(2);
const HA = process.env.HA_HOST;
if (!HA || !ingress || !host) { console.error("usage: HA_HOST=<host:port> HA_TOKEN=... node gw-host.mjs <ingress path> <gateway host>"); process.exit(2); }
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
const waiters = new Map();
const ask = (type, data, expect) => new Promise((resolve) => { waiters.set(expect, resolve); ws.send(JSON.stringify({ type, data })); });
ws.on("message", (raw) => { const m = JSON.parse(raw); const w = waiters.get(m.type); if (w) { waiters.delete(m.type); w(m.data); } });
await new Promise((r) => ws.on("open", r));
const cur = await ask("gatewayGet", undefined, "gatewaySettings");
console.log("was", cur.gateway_host, "source", cur.source);
const next = { ...cur, gateway_host: host }; delete next.source;
const test = await ask("gatewayTest", next, "gatewayTest");
console.log("test", JSON.stringify(test));
if (!test.ok) process.exit(1);
console.log("save", JSON.stringify(await ask("gatewaySave", next, "gatewaySave")));
process.exit(0);
