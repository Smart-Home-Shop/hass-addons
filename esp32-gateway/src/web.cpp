// SPDX-License-Identifier: GPL-3.0-or-later
#include "web.h"
#include <Update.h>
#include <WebServer.h>
#include <esp_random.h>
#include "gateway.h"

namespace {

WebServer server(80);
std::function<void(JsonObject)> fill;
std::function<void(bool)> otaHook;

// ---- firmware update state
uint8_t otaChallenge[16];
uint32_t otaChallengeAt = 0;  // 0 = none outstanding
bool otaAuthed = false;
String otaError;
uint32_t rebootAt = 0;

void otaFail(const String &why) {
  if (otaError.isEmpty()) otaError = why;
  if (Update.isRunning()) Update.abort();
  if (otaHook) otaHook(false);
}

void sendJson(int code, const String &key, const String &value) {
  JsonDocument d;
  d[key] = value;
  String out;
  serializeJson(d, out);
  server.sendHeader("Cache-Control", "no-store");
  server.send(code, "application/json", out);
}

void otaChunk() {
  HTTPRaw &raw = server.raw();
  if (raw.status == RAW_START) {
    otaError = "";
    otaAuthed = false;
    // a challenge is single use and expires after 60 s
    bool fresh = otaChallengeAt && millis() - otaChallengeAt < 60000;
    otaChallengeAt = 0;
    if (!fresh) return otaFail("no valid challenge: GET /api/ota/challenge first");
    if (!Gateway::verifyLogin(otaChallenge, server.header("X-Auth").c_str())) return otaFail("login rejected");
    otaAuthed = true;
    size_t size = server.clientContentLength() > 0 ? (size_t)server.clientContentLength() : UPDATE_SIZE_UNKNOWN;
    if (!Update.begin(size, U_FLASH)) return otaFail(String("cannot start update: ") + Update.errorString());
    String md5 = server.header("X-MD5");
    if (md5.length() == 32) Update.setMD5(md5.c_str());
    if (otaHook) otaHook(true);
    Serial.printf("OTA: receiving %u bytes\n", (unsigned)size);
  } else if (raw.status == RAW_WRITE) {
    if (!otaAuthed || !otaError.isEmpty()) return;
    if (Update.write(raw.buf, raw.currentSize) != raw.currentSize) otaFail(String("write failed: ") + Update.errorString());
  } else if (raw.status == RAW_END) {
    if (!otaAuthed || !otaError.isEmpty()) return;
    if (!Update.end(true)) return otaFail(String("image rejected: ") + Update.errorString());
    Serial.printf("OTA: %u bytes written and verified, rebooting\n", (unsigned)raw.totalSize);
  } else if (raw.status == RAW_ABORTED) {
    otaFail("upload interrupted");
  }
}

void otaDone() {
  if (!otaError.isEmpty()) {
    Serial.printf("OTA failed: %s\n", otaError.c_str());
    return sendJson(otaAuthed ? 500 : 401, "error", otaError);
  }
  if (!otaAuthed) return sendJson(400, "error", "empty upload");
  sendJson(200, "ok", "rebooting");
  rebootAt = millis() + 1000;  // let the response go out first
}

const char PAGE[] PROGMEM = R"HTML(<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>TTLock gateway</title>
<style>
:root{color-scheme:light dark;--bg:#f6f7f9;--card:#fff;--fg:#1b1f24;--mut:#667085;--line:#e4e7ec;--ok:#12805c;--warn:#b54708;--bad:#c01048}
@media(prefers-color-scheme:dark){:root{--bg:#0f1115;--card:#171a21;--fg:#e6e8eb;--mut:#98a2b3;--line:#2a2f3a;--ok:#3ccf91;--warn:#f5a524;--bad:#f45b7a}}
*{box-sizing:border-box}body{margin:0;font:15px/1.45 system-ui,sans-serif;background:var(--bg);color:var(--fg)}
main{max-width:860px;margin:0 auto;padding:20px}
h1{font-size:20px;margin:0 0 2px}.sub{color:var(--mut);margin-bottom:18px}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:12px;margin-bottom:12px}
section{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:14px 16px}
h2{font-size:13px;text-transform:uppercase;letter-spacing:.04em;color:var(--mut);margin:0 0 8px}
dl{display:grid;grid-template-columns:auto 1fr;gap:3px 12px;margin:0}dt{color:var(--mut)}dd{margin:0;font-variant-numeric:tabular-nums;word-break:break-all}
table{width:100%;border-collapse:collapse}th,td{text-align:left;padding:6px 8px;border-top:1px solid var(--line);font-variant-numeric:tabular-nums}
th{border-top:0;color:var(--mut);font-weight:500;font-size:13px}
.dot{display:inline-block;width:9px;height:9px;border-radius:50%;margin-right:6px;vertical-align:middle}
.ok{color:var(--ok)}.warn{color:var(--warn)}.bad{color:var(--bad)}.mut{color:var(--mut)}
.bar{display:inline-block;width:46px;height:6px;border-radius:3px;background:var(--line);vertical-align:middle;margin-right:6px;overflow:hidden}.bar i{display:block;height:100%}
footer{color:var(--mut);font-size:13px;margin-top:10px}
</style></head><body><main>
<h1 id="name">TTLock gateway</h1><div class="sub" id="sub">loading…</div>
<div class="grid">
<section><h2>Network</h2><dl id="net"></dl></section>
<section><h2>Home Assistant add-on</h2><div id="clients"></div></section>
<section><h2>Device</h2><dl id="dev"></dl></section>
</div>
<section><h2>Nearby TTLock locks</h2><div id="locks"></div></section>
<section><h2>Recent lock connections</h2><div id="conns"></div></section>
<footer id="foot"></footer>
</main><script>
const $=id=>document.getElementById(id);
const el=(t,txt,cls)=>{const e=document.createElement(t);if(txt!=null)e.textContent=txt;if(cls)e.className=cls;return e};
function dl(target,rows){const d=$(target);d.replaceChildren();for(const[k,v,c]of rows){d.append(el('dt',k));d.append(el('dd',v,c))}}
function dur(s){const d=Math.floor(s/86400),h=Math.floor(s%86400/3600),m=Math.floor(s%3600/60);return(d?d+'d ':'')+(d||h?h+'h ':'')+m+'m'}
function sig(r){const q=Math.max(0,Math.min(100,(r+100)*2));const c=r>=-70?'var(--ok)':r>=-82?'var(--warn)':'var(--bad)';
 const s=el('span');const b=el('span',null,'bar');const i=el('i');i.style.width=q+'%';i.style.background=c;b.append(i);s.append(b,r+' dBm');return s}
function table(target,head,rows,empty){const t=$(target);t.replaceChildren();if(!rows.length){t.append(el('div',empty,'mut'));return}
 const tb=el('table'),tr=el('tr');head.forEach(h=>tr.append(el('th',h)));tb.append(tr);
 rows.forEach(r=>{const x=el('tr');r.forEach(c=>{const td=el('td');if(c instanceof Node)td.append(c);else if(Array.isArray(c)){td.textContent=c[0];if(c[1])td.className=c[1]}else td.textContent=c;x.append(td)});tb.append(x)});t.append(tb)}
async function tick(){
 try{const s=await(await fetch('/api/status',{cache:'no-store'})).json();
  document.title=s.name+' · TTLock gateway';$('name').textContent=s.name;
  const n=s.net;const via=n.active==='ethernet'?['Ethernet','ok']:n.active==='wifi'?['WiFi (fallback)','warn']:['offline','bad'];
  $('sub').replaceChildren(el('span','● '+via[0],via[1]),el('span','  ·  up '+dur(s.uptime)+'  ·  firmware '+s.version,'mut'));
  dl('net',[['Ethernet',n.eth.ip?n.eth.ip+' ('+n.eth.speed+' Mbps)':(n.eth.link?'link, no IP':'no link'),n.eth.ip?'ok':'mut'],
   ['Eth MAC',n.eth.mac],['WiFi',n.wifi.ip?n.wifi.ip+' · '+n.wifi.ssid+' · '+n.wifi.rssi+' dBm':(n.wifi.ssid?'standby ('+n.wifi.ssid+')':'not configured'),n.wifi.ip?'warn':'mut'],
   ['WiFi MAC',n.wifi.mac],['Websocket','ws://'+(n.eth.ip||n.wifi.ip||'—')+':'+s.port+'/noble']]);
  table('clients',['From','State','For'],s.clients.map(c=>[c.ip,c.authenticated?['connected','ok']:['logging in','warn'],dur(c.connectedSecs)]),'Not connected');
  dl('dev',[['BLE',s.ble.scanning?'scanning':'idle'],['Lock links',String(s.connections.length)],['Free heap',Math.round(s.heap/1024)+' KB (min '+Math.round(s.minHeap/1024)+')'],['Board',s.board||'—'],['Updates',s.ota?'from the add-on':'USB only']]);
  const locks=s.locks.sort((a,b)=>b.rssi-a.rssi);
  table('locks',['Name','Address','Signal','Battery','State','Seen'],locks.map(l=>[l.name||'—',l.address,sig(l.rssi),
   l.battery!=null?l.battery+'%':'—',l.connected?['in use','ok']:l.pairable?['ready to pair','warn']:[l.unlocked?'paired · unlocked':'paired · locked'],
   l.ageSecs<5?'now':dur(l.ageSecs)+' ago']),'None heard yet. Locks advertise every few seconds; touch the keypad to wake one.');
  table('conns',['Lock','When','Link','Tries','Layout','GATT','Interval'],(s.recentConnects||[]).map(c=>[c.name,c.agoSecs<5?'now':dur(c.agoSecs)+' ago',
   c.ok?[(c.connectMs/1000).toFixed(1)+' s',c.connectMs<2500?'ok':'warn']:['failed ('+(c.error||'?')+')','bad'],String(c.attempts),c.cachedLayout?'cached':'read',
   c.gattOps+' ops · '+(c.gattMs/1000).toFixed(1)+' s',(c.intervalMs?c.intervalMs+' ms':'—')+(c.peerIntervalMs?' (lock asked '+c.peerIntervalMs+')':'')]),'None yet.');
  $('foot').textContent='Updated '+new Date().toLocaleTimeString()+'. Signal better than about -80 dBm is needed for reliable control.';
 }catch(e){$('sub').textContent='gateway not responding'}
}
tick();setInterval(tick,3000);
</script></body></html>)HTML";

}  // namespace

namespace Web {

void begin(std::function<void(JsonObject)> fillStatus, std::function<void(bool)> onOtaActive) {
  fill = fillStatus;
  otaHook = onOtaActive;
  static const char *headers[] = {"X-Auth", "X-MD5"};
  server.collectHeaders(headers, 2);
  server.on("/api/ota/challenge", HTTP_GET, [] {
    esp_fill_random(otaChallenge, sizeof otaChallenge);
    otaChallengeAt = millis() | 1;
    char hex[33];
    for (int i = 0; i < 16; i++) sprintf(hex + 2 * i, "%02x", otaChallenge[i]);
    sendJson(200, "challenge", hex);
  });
  server.on("/api/ota", HTTP_POST, otaDone, otaChunk);
  server.on("/", HTTP_GET, [] { server.send_P(200, "text/html; charset=utf-8", PAGE); });
  server.on("/api/status", HTTP_GET, [] {
    JsonDocument d;
    fill(d.to<JsonObject>());
    String out;
    serializeJson(d, out);
    server.sendHeader("Cache-Control", "no-store");
    server.send(200, "application/json", out);
  });
  server.onNotFound([] { server.send(404, "text/plain", "not found\n"); });
  server.begin();
}

void loop() {
  server.handleClient();
  if (rebootAt && (int32_t)(millis() - rebootAt) >= 0) ESP.restart();
}

}  // namespace Web
