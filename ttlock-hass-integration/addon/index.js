'use strict';

// Prefix every log line with the time (HH:MM:SS.mmm): Home Assistant shows an
// add-on's output without timestamps, and timing matters with Bluetooth.
for (const level of ['log', 'info', 'warn', 'error']) {
  const orig = console[level].bind(console);
  console[level] = (...args) => orig(new Date().toISOString().slice(11, 23), ...args);
}

// Catch errors from noble
process.on('uncaughtException', (error, promise) => {
  console.error('uncaughtException catch:', promise);
  console.error(error);
  const manager = require("./src/manager");
  // only a failure while starting means Bluetooth is down; later stray errors
  // (a lock dropping off mid-command, say) must not flag the whole add-on
  if (manager.startupStatus === -1) {
    manager.startupStatus = 1;
    manager.lastError = String(error && error.message || error);
  }
});

// noble picks its Bluetooth binding when first required, so decide it from the
// effective gateway settings (UI-saved settings win) before loading the SDK.
{
  let mode = process.env.GATEWAY || "none";
  try {
    const saved = JSON.parse(require("fs").readFileSync((process.env.DATA_PATH || "/data") + "/gateway.json", "utf8"));
    if (saved && saved.gateway) mode = saved.gateway;
  } catch (error) { /* not saved from the UI */ }
  if (mode === "noble") process.env.NOBLE_WEBSOCKET = "1";
  else delete process.env.NOBLE_WEBSOCKET;
  console.log("Bluetooth: " + (mode === "noble" ? "network gateway" : "this machine's adapter"));
}

const init = require("./src/init");
init({
 // options go here
  settingsPath: process.env.DATA_PATH || "/data",
  mqttHost: process.env.MQTT_HOST,
  mqttPort: process.env.MQTT_PORT,
  mqttSSL: process.env.MQTT_SSL,
  mqttUser: process.env.MQTT_USER,
  mqttPass: process.env.MQTT_PASS,
  gateway: process.env.GATEWAY || "none",
  gateway_host: process.env.GATEWAY_HOST,
  gateway_port: process.env.GATEWAY_PORT,
  gateway_key: process.env.GATEWAY_KEY,
  gateway_user: process.env.GATEWAY_USER,
  gateway_pass: process.env.GATEWAY_PASS
});
