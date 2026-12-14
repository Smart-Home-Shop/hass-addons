'use strict';

// WebSocket for the TTLock (local) Home Assistant integration, at /ha.
// Narrower than the web UI's /api: paired locks, their state, lock and unlock.
//
// Server -> integration
//   {type: "locks", data: {version, locks: [HaLock]}}  full list (on connect and when it changes)
//   {type: "lock", data: HaLock}                        one lock changed
//   {type: "result", data: {id, ok, error?}}            answer to a command
// Integration -> server
//   {type: "command", data: {id, address, action: "lock"|"unlock"}}
//   {type: "command", data: {id, address, action: "autolock", value: seconds}}

const WebSocket = require('ws');
const manager = require('../src/manager');
const hacore = require('../src/hacore');
const Message = require('./Message');
const VERSION = require('../package.json').version;

/** @param {import('ttlock-sdk-js').TTLock} lock */
function haLock(lock) {
  const status = typeof lock.lockedStatus == 'number' ? lock.lockedStatus : -1;
  return {
    address: lock.getAddress(),
    name: String(lock.getName() || '').replace(/[\0\s]+$/, ''),
    manufacturer: lock.getManufacturer(),
    model: lock.getModel(),
    firmware: lock.getFirmware(),
    battery: lock.getBattery(),
    rssi: lock.getRssi(),
    locked: status, // -1 unknown, 0 locked, 1 unlocked (cached: never query here)
    autolock: lock.hasAutolock() && typeof lock.autoLockTime == 'number' && lock.autoLockTime >= 0 ? lock.autoLockTime : null,
    has_autolock: lock.hasAutolock(),
    last_operation: manager.lastOperation(lock.getAddress()),
  };
}

function send(ws, type, data) {
  if (ws.readyState === WebSocket.OPEN) {
    const m = new Message();
    m.setType(type);
    m.setData(data);
    ws.send(m.toJSON());
  }
}

module.exports = () => {
  const wss = new WebSocket.Server({ noServer: true });

  function listData() {
    const locks = [];
    for (const [, lock] of manager.getPairedVisible()) {
      try {
        locks.push(haLock(lock));
      } catch (error) { /* not read yet */ }
    }
    return { version: VERSION, locks };
  }

  const broadcastList = () => {
    const data = listData();
    for (const ws of wss.clients) send(ws, 'locks', data);
  };
  const broadcastLock = (lock) => {
    if (!manager.getPairedVisible().has(lock.getAddress())) return;
    let data;
    try {
      data = haLock(lock);
    } catch (error) {
      return;
    }
    for (const ws of wss.clients) send(ws, 'lock', data);
  };

  manager.on('lockListChanged', broadcastList);
  manager.on('lockPaired', broadcastList);
  manager.on('lockConnected', broadcastLock);
  manager.on('lockLock', broadcastLock);
  manager.on('lockUnlock', broadcastLock);
  manager.on('lockUpdated', broadcastLock);
  manager.on('historyChanged', (address) => {
    const lock = manager.getPairedVisible().get(address);
    if (lock) broadcastLock(lock);
  });

  wss.on('connection', (ws) => {
    console.log('Home Assistant integration connected');
    ws.on('close', () => console.log('Home Assistant integration disconnected'));
    ws.on('message', async (raw) => {
      const msg = new Message(raw);
      if (!msg.isValid() || msg.type !== 'command' || !msg.data) return;
      const { id, address, action } = msg.data;
      let ok = false;
      let error;
      if (!manager.getPairedVisible().has(address)) {
        error = 'Unknown lock';
      } else if (action === 'lock' || action === 'unlock') {
        ok = !!(await (action === 'lock' ? manager.lockLock(address) : manager.unlockLock(address)));
        if (!ok) error = manager.commandFailure(address, action);
        // the lock's state may have changed or be unknown now: resend it either way
        const lock = manager.getPairedVisible().get(address);
        if (lock) broadcastLock(lock);
      } else if (action === 'autolock') {
        const value = Math.round(Number(msg.data.value));
        if (!(value >= 0 && value <= 900)) {
          error = 'Auto-lock must be 0 to 900 seconds';
        } else {
          ok = !!(await manager.setAutoLock(address, value));
          if (!ok) error = 'The auto-lock time was not saved; the lock may be out of range or asleep.';
        }
      } else {
        error = 'Unknown action';
      }
      send(ws, 'result', { id, ok, error });
    });
    send(ws, 'locks', listData());
  });

  /** Upgrade a request for /ha, when it carries the integration's token. */
  return (req, socket, head) => {
    const auth = req.headers['authorization'] || '';
    const presented = auth.startsWith('Bearer ') ? auth.slice(7) : null;
    if (!hacore.checkToken(presented)) {
      socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
  };
};
