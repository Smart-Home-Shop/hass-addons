'use strict';

const { sleep } = require('ttlock-sdk-js');
const WebSocket = require('ws');
const manager = require("../src/manager");
const store = require('../src/store');
const Message = require("./Message");
const WsApi = require("./WsApi");
const gateway = require("../src/gateway");
const notify = require("../src/notify");

module.exports = async (server, localIP = []) => {
  // the web UI's /api and the Home Assistant integration's /ha share the server
  const wss = new WebSocket.Server({ noServer: true });
  const haUpgrade = require("./ha")();
  server.on("upgrade", (req, socket, head) => {
    const path = (req.url || "").split("?")[0];
    if (path === "/api") {
      // the web UI's API is for the ingress proxy only (express' IP filter doesn't see upgrades)
      if (!process.env.ALLOW_ANY_IP && !localIP.includes(req.socket.remoteAddress)) {
        socket.write("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
        socket.destroy();
        return;
      }
      wss.handleUpgrade(req, socket, head, (ws) => wss.emit("connection", ws, req));
    } else if (path === "/ha") {
      haUpgrade(req, socket, head);
    } else {
      socket.destroy();
    }
  });

  async function sendStatusUpdate() {
    WsApi.sendStatus(wss);
  }

  async function sendLockStatusUpdate(lock) {
    WsApi.sendLockStatus(wss, lock);
  }

  manager.on("lockListChanged", sendStatusUpdate);
  manager.on("lockPaired", sendStatusUpdate);
  manager.on("lockConnected", sendLockStatusUpdate);
  manager.on("lockLock", sendLockStatusUpdate);
  manager.on("lockUnlock", sendLockStatusUpdate);
  manager.on("lockUpdated", sendLockStatusUpdate);
  manager.on("scanStart", sendStatusUpdate);
  manager.on("scanStop", sendStatusUpdate);
  manager.on("gatewayHealth", sendStatusUpdate);
  manager.on("lockActivity", (address, activity) => WsApi.sendLockActivity(wss, address, activity));
  // saved data changed in the background: open pages re-ask (they get the saved copy, no Bluetooth)
  manager.on("historyChanged", (address) => WsApi.sendChanged(wss, "historyChanged", address));
  manager.on("credentialsChanged", (address) => WsApi.sendChanged(wss, "credentialsChanged", address));
  manager.on("keypadsChanged", (address) => WsApi.sendChanged(wss, "keypadsChanged", address));

  // events newly read from a lock go to the notification target, when one is set
  manager.on("lockEvents", (lock, events) => {
    notify.lockEvents(String(lock.getName() || "").replace(/[\0\s]+$/, ""), events);
  });

  wss.on('connection', (ws) => {

    const api = new WsApi(ws);

    ws.on('message', async (message) => {
      const msg = new Message(message);
      if (msg.isValid()) {
        switch (msg.type) {

          case "status": // send status
            sendStatusUpdate();
            break;

          case "scan": // start scanning
            manager.startScan();
            break;

          case "pair": // pair a lock
            if (msg.data && msg.data.address) {
              manager.pairError = undefined;
              const paired = await manager.initLock(msg.data.address);
              if (!paired) {
                api.sendError(manager.pairError || "Pairing failed", msg);
                const locks = manager.getNewVisible();
                const lock = locks.get(msg.data.address);
                if (lock) {
                  WsApi.sendLockStatus(wss, lock);
                }
              }
              sendStatusUpdate();
            }
            break;

          case "gatewayGet":
            api.sendGatewaySettings();
            break;

          case "gatewayTest":
            try {
              api.sendGatewayResult("gatewayTest", await gateway.test(msg.data || {}));
            } catch (error) {
              api.sendGatewayResult("gatewayTest", { ok: false, error: String(error && error.message || error) });
            }
            break;

          case "notifyGet": // where lock events are sent, and what Home Assistant offers
            api.sendResult("notifyGet", { settings: notify.getSettings(), targets: await notify.listTargets() });
            break;

          case "notifySave":
            try {
              api.sendResult("notifySave", { settings: notify.saveSettings(msg.data || {}) });
            } catch (error) {
              api.sendError(error.message, msg);
            }
            break;

          case "notifyTest": // send a test message to the target given (saved or not)
            try {
              await notify.send(String((msg.data && msg.data.target) || "").trim().toLowerCase(), "TTLock",
                "Test message: lock events will be sent here.");
              api.sendResult("notifyTest", { ok: true });
            } catch (error) {
              api.sendError(error.message, msg);
            }
            break;

          case "hideLock": // not ours (e.g. a neighbour's): stop listing it
            if (msg.data && msg.data.address) {
              const f = manager.getForeignVisible().get(msg.data.address);
              store.hideLock(msg.data.address, msg.data.name || (f && f.name) || "");
              sendStatusUpdate();
            }
            break;

          case "unhideLock":
            if (msg.data && msg.data.address) {
              store.unhideLock(msg.data.address);
              sendStatusUpdate();
            }
            break;

          case "gatewayFirmware":
            api.sendGatewayResult("gatewayFirmware", await gateway.firmwareStatus());
            break;

          case "gatewayUpdate":
            if (manager.firmwareUpdating) {
              api.sendGatewayResult("gatewayUpdate", { ok: false, error: "An update is already running" });
              break;
            }
            manager.firmwareUpdating = true;
            try {
              const result = await gateway.updateFirmware((p) => api.sendGatewayResult("gatewayUpdateProgress", p));
              api.sendGatewayResult("gatewayUpdate", result);
            } catch (error) {
              api.sendGatewayResult("gatewayUpdate", { ok: false, error: String(error && error.message || error) });
            } finally {
              manager.firmwareUpdating = false;
            }
            break;

          case "gatewayDiscover":
            try {
              api.sendGatewayResult("gatewayDiscover", { gateways: await gateway.discover() });
            } catch (error) {
              api.sendGatewayResult("gatewayDiscover", { gateways: [], error: String(error && error.message || error) });
            }
            break;

          case "gatewaySave": // save, then restart the add-on to apply
            try {
              await gateway.saveSettings(msg.data || {});
              api.sendGatewayResult("gatewaySave", { ok: true, restarting: true });
              setTimeout(() => {
                gateway.restartAddon().catch((error) => {
                  console.error(error);
                  api.sendError("Saved, but the restart failed: " + error.message + ". Restart the add-on from its Info tab.", msg);
                });
              }, 500);
            } catch (error) {
              api.sendGatewayResult("gatewaySave", { ok: false, error: error.message });
            }
            break;

          case "lock": // lock a lock
            if (msg.data && msg.data.address) {
              const result = await manager.lockLock(msg.data.address);
              if (!result) {
                api.sendError(manager.commandFailure(msg.data.address, "lock"), msg);
                const locks = manager.getPairedVisible();
                const lock = locks.get(msg.data.address);
                if (lock) {
                  WsApi.sendLockStatus(wss, lock);
                }
              }
            }
            break;

          case "unlock": // unlock a lock
            if (msg.data && msg.data.address) {
              const result = await manager.unlockLock(msg.data.address);
              if (!result) {
                api.sendError(manager.commandFailure(msg.data.address, "unlock"), msg);
                const locks = manager.getPairedVisible();
                const lock = locks.get(msg.data.address);
                if (lock) {
                  WsApi.sendLockStatus(wss, lock);
                }
              }
            }
            break;

          case "credentials": // read all credentials from lock
            if (msg.data && msg.data.address) {
              if (process.env.DEV_MODE) {
                WsApi._devSendCredentials(ws);
                break;
              }

              const credentials = await manager.getCredentials(msg.data.address, !!msg.data.refresh);
              if (credentials !== false) {
                api.sendCredentials(msg.data.address, credentials);
              } else { // notify failure
                api.sendError("Failed fetching credentials", msg);
              }
            }
            break;

          case "passcode":
            if (msg.data && msg.data.address && msg.data.passcode) {
              if (process.env.DEV_MODE) {
                WsApi._devSendCredentials(ws);
                break;
              }

              const passcode = msg.data.passcode;
              const op = passcode.passCode == -1 ? "add" : passcode.newPassCode == -1 ? "delete" : "update";
              try {
                const passcodes = await manager.changePasscode(msg.data.address, op, passcode);
                api.sendPasscodes(msg.data.address, passcodes);
              } catch (error) {
                api.sendError(error.message, msg);
              }
            }
            break;

          case "card":
            if (msg.data && msg.data.address && msg.data.card) {
              if (process.env.DEV_MODE) {
                WsApi._devSendCredentials(ws);
                break;
              }

              const card = msg.data.card;
              let res = false;
              if (card.cardNumber == -1) { // add new card
                res = await manager.addCard(msg.data.address, card.startDate, card.endDate, card.alias);
              } else if (card.startDate == -1) { // delete
                res = await manager.deleteCard(msg.data.address, card.cardNumber);
              } else { // update
                res = await manager.updateCard(msg.data.address, card.cardNumber, card.startDate, card.endDate, card.alias);
              }
              if (res === false || res == "") { // notify failure
                api.sendError("Card operation failed", msg);
              } else {
                // send updated cards list
                const cards = await manager.getCards(msg.data.address);
                if (cards !== false) {
                  api.sendCards(msg.data.address, cards);
                } else { // notify failure
                  api.sendError("Failed fetching cards", msg);
                }
              }
            }
            break;

          case "finger":
            if (msg.data && msg.data.address && msg.data.finger) {
              if (process.env.DEV_MODE) {
                WsApi._devSendCredentials(ws);
                break;
              }

              const finger = msg.data.finger;
              let res = false;
              if (finger.fpNumber == -1) { // add new finger
                res = await manager.addFinger(msg.data.address, finger.startDate, finger.endDate, finger.alias);
              } else if (finger.startDate == -1) { // delete
                res = await manager.deleteFinger(msg.data.address, finger.fpNumber);
              } else { // update
                res = await manager.updateFinger(msg.data.address, finger.fpNumber, finger.startDate, finger.endDate, finger.alias);
              }
              if (res === false || res == "") { // notify failure
                api.sendError("Fingerprint operation failed", msg);
              } else {
                // send updated fingerprints list
                const fingers = await manager.getFingers(msg.data.address);
                if (fingers !== false) {
                  api.sendFingers(msg.data.address, fingers);
                } else { // notify failure
                  api.sendError("Failed fetching fingerprints", msg);
                }
              }
            }
            break;

          case "lockConfig": // passage mode, keypad display, super PIN
            if (msg.data && msg.data.address) {
              const config = await manager.getLockConfig(msg.data.address);
              if (config) api.sendResult("lockConfig", { address: msg.data.address, config });
              else api.sendError("Couldn't read the lock's settings. It may be out of range or asleep; try again.", msg);
            }
            break;

          case "passage": // replace the passage mode windows
            if (msg.data && msg.data.address && Array.isArray(msg.data.windows)) {
              try {
                const passage = await manager.setPassageModes(msg.data.address, msg.data.windows);
                if (passage) api.sendResult("passage", { address: msg.data.address, passage });
                else api.sendError("Passage mode was not saved. The lock may be out of range or asleep; try again.", msg);
              } catch (error) {
                api.sendError(error.message, msg);
              }
            }
            break;

          case "showPin":
            if (msg.data && msg.data.address && typeof msg.data.show == "boolean") {
              if (await manager.setShowPin(msg.data.address, msg.data.show)) {
                api.sendResult("showPin", { address: msg.data.address, show: msg.data.show });
              } else {
                api.sendError("The keypad setting was not saved; try again.", msg);
              }
            }
            break;

          case "adminPasscode":
            if (msg.data && msg.data.address) {
              try {
                if (await manager.setAdminPasscode(msg.data.address, String(msg.data.code || ""))) {
                  api.sendResult("adminPasscode", { address: msg.data.address, code: String(msg.data.code) });
                } else {
                  api.sendError("The super PIN was not changed; try again.", msg);
                }
              } catch (error) {
                api.sendError(error.message, msg);
              }
            }
            break;

          case "keypads": // wireless keypads paired here
            if (msg.data && msg.data.address) {
              api.sendResult("keypads", { address: msg.data.address, keypads: manager.getKeypads(msg.data.address) });
            }
            break;

          case "keypadScan": // listen for keypads in pairing mode; each one arrives as keypadFound
            try {
              const seconds = Math.min(Math.max(parseInt(msg.data && msg.data.seconds) || 30, 5), 120);
              const keypads = await manager.scanKeypads(seconds, (k) => api.sendResult("keypadFound", k));
              api.sendResult("keypadScan", { keypads });
            } catch (error) {
              api.sendError(error.message, msg);
            }
            break;

          case "keypadPair":
            if (msg.data && msg.data.address && msg.data.keypad) {
              try {
                const keypad = await manager.pairKeypad(msg.data.address, String(msg.data.keypad));
                api.sendResult("keypadPair", { address: msg.data.address, keypad });
              } catch (error) {
                api.sendError("The keypad was not paired: " + error.message, msg);
              }
            }
            break;

          case "keypadForget":
            if (msg.data && msg.data.address && msg.data.keypad) {
              manager.forgetKeypad(msg.data.address, String(msg.data.keypad));
              api.sendResult("keypads", { address: msg.data.address, keypads: manager.getKeypads(msg.data.address) });
            }
            break;

          case "clearAccess": // delete every PIN, card or fingerprint
            if (msg.data && msg.data.address && msg.data.kind) {
              if (await manager.clearAccess(msg.data.address, msg.data.kind)) {
                api.sendResult("clearAccess", { address: msg.data.address, kind: msg.data.kind });
              } else {
                api.sendError("They were not all deleted. The lock may be out of range or asleep; try again.", msg);
              }
            }
            break;

          case "settings":
            if (msg.data && msg.data.address && msg.data.settings) {
              const settings = msg.data.settings;
              let confirmedSettings = {};

              if (typeof settings.autolock != "undefined") {
                confirmedSettings.autolock = await manager.setAutoLock(msg.data.address, parseInt(settings.autolock));
                if (confirmedSettings.autolock !== true) {
                  api.sendError("Unable to set auto-lock time", msg);
                }
              }

              if (typeof settings.audio != "undefined") {
                confirmedSettings.audio = await manager.setAudio(msg.data.address, settings.audio);
                if (confirmedSettings.audio !== true) {
                  api.sendError("Failed to set audio mode", msg);
                }
              }

              if (confirmedSettings.autolock || confirmedSettings.audio) {
                // allow lock status update to be sent before sending configuration confirmation
                await sleep(10);
              }

              api.sendSettingsConfirmation(msg.data.address, confirmedSettings);
            }
            break;
            
          case "config":
            if (msg.data) {
              if (msg.data.get) {
                api.sendConfig();
              } else if (msg.data.set) {
                try {
                  const lockData = JSON.parse(msg.data.set);
                  store.setLockData(lockData);
                  manager.updateClientLockDataFromStore();
                  manager.startScan();
                  api.sendConfigConfirm();
                } catch (error) {
                  api.sendConfigConfirm("Failed to set config");
                }
              }
            }
            break;

          case "operations":
            if (msg.data && msg.data.address) {
              const log = await manager.getOperationLog(msg.data.address, !!msg.data.refresh, !!msg.data.reload);
              if (!log) {
                api.sendError("Couldn't read the activity log from the lock", msg);
              } else {
                api.sendOperationLog(msg.data.address, log.operations, log.complete, log.syncedAt);
              }
            }
            break;

          case "unpair":
            if (msg.data && msg.data.address) {
              const res = await manager.resetLock(msg.data.address);
              if (res) {
                // list update will handle the update
              } else {
                api.sendError("Failed to unpair lock", msg);
              }
            }
        }
      }
    });

    async function sendLockCardScan(lock) {
      api.sendCardScan(lock.getAddress());
    }
  
    async function sendLockFingerScan(lock) {
      api.sendFingerScan(lock.getAddress());
    }
  
    async function sendLockFingerScanProgress(lock) {
      api.sendFingerScanProgress(lock.getAddress());
    }
    
    manager.on("lockCardScan", sendLockCardScan);
    manager.on("lockFingerScan", sendLockFingerScan);
    manager.on("lockFingerScanProgress", sendLockFingerScanProgress);
  
    ws.on("close", async () => {
      manager.off("lockCardScan", sendLockCardScan);
      manager.off("lockFingerScan", sendLockFingerScan);
      manager.off("lockFingerScanProgress", sendLockFingerScanProgress);
    });

    WsApi.sendStatus(wss);
  });
}