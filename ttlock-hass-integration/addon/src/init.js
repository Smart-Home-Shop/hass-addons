'use strict';

const HomeAssistant = require('./ha');

/**
 * Handle the initialisation process
 * - load saved data
 * - create manager
 * - create express app
 * @param {Object} options
 * @param {string} options.settingsPath Path to the file in which lock data settings are saved
 * @param {string} options.mqttHost MQTT host
 * @param {string} options.mqttPort MQTT port
 * @param {string} options.mqttSSL MQTT ssl
 * @param {string} options.mqttUser MQTT username
 * @param {string} options.mqttPass MQTT password
 * @param {'none'|'noble'} options.gateway External BLE gateway type
 * @param {string} options.gateway_host Gateway hostname or IP
 * @param {number} options.gateway_port Gateway port
 * @param {string} options.gateway_key Gateway AES key
 * @param {string} options.gateway_user Gateway username
 * @param {string} options.gateway_pass  Gateway password
 */
module.exports = async (options) => {
  // console.log("Options:", JSON.stringify(options));
  if (typeof options == "undefined") {
    options = {};
  }

  // load saved data
  const store = require("./store");
  if (options.settingsPath) {
    store.setDataPath(options.settingsPath);
  }
  await store.loadData();

  // gateway settings: saved from the web UI, else the Supervisor options
  const gateway = require("./gateway");
  await gateway.init(options.settingsPath || "/data", {
    gateway: options.gateway,
    gateway_host: options.gateway_host,
    gateway_port: options.gateway_port,
    gateway_key: options.gateway_key,
    gateway_user: options.gateway_user,
    gateway_pass: options.gateway_pass
  });
  const gw = gateway.getSettings();
  console.log(`Gateway: ${gw.gateway === "noble" ? gw.gateway_host + ":" + gw.gateway_port : "local Bluetooth"} (settings from ${gw.source === "ui" ? "web UI" : "add-on options"})`);


  // initialize manager
  const manager = require("./manager");
  const gatewayUsable = gw.gateway == "noble" && !require("./gateway").constructor.validate(gw);
  if (gatewayUsable) {
    manager.setNobleGateway(gw.gateway_host, gw.gateway_port, gw.gateway_key, gw.gateway_user, gw.gateway_pass);
  } else if (gw.gateway == "noble") {
    console.log("Gateway settings incomplete; set them up in the web UI");
    manager.gatewayIncomplete = true;
  }
  var ha;
  if (options.mqttHost && options.mqttUser && options.mqttPass) {
    const haOptions = {
      mqttUrl: (options.mqttSSL == 'true' ? 'mqtts://' : 'mqtt://') + options.mqttHost + ':' + options.mqttPort,
      mqttUser: options.mqttUser,
      mqttPass: options.mqttPass
    }
    ha = new HomeAssistant(haOptions);
    await ha.connect();
  }

  if (gw.gateway == "noble" && !gatewayUsable) {
    // no usable gateway yet: don't fall back to a Bluetooth adapter the host may not have
    manager.startupStatus = 2;
  } else {
    await manager.init();
  }
  gateway.startHealthChecks(() => manager.emit("gatewayHealth"));

  // create express app
  const express = require("express");
  const app = express();
  let port = 55099;
  if (options.port) {
    port = options.port;
  }

  // Because we use host networking we need to filter out 
  // all requests except those coming from the HA proxy
  let localIP = [
    "172.30.32.2",
    "::ffff:172.30.32.2",
    "::1",
    "::ffff:127.0.0.1"
  ];
  if (options.localIP) {
    localIP = options.localIP;
  }
  app.use((req, res, next) => {
    if (!process.env.ALLOW_ANY_IP && !localIP.includes(req.ip)) {
      res.status(403).send("Denied");
    } else {
      next();
    }
  });

  app.use("/frontend", express.static("frontend", { maxAge: 0, etag: true }));
  app.get("/", (req, res) => res.redirect("frontend/"));
  // app.use("/api", require("../api/index_old"));

  const server = app.listen(port, () => {
    console.log("Server started");
  });

  const api = require("../api/index");
  api(server);
}