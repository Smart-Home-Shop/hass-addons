'use strict';

// TTLock wireless keypads (the WK-series that pair straight to a lock over Bluetooth).
//
// From TTLock's Android SDK 3.5.9 (com.ttlock.bl.sdk.keypad): the keypad advertises
// service 1810 and adds manufacturer data while it is in pairing ("setting") mode.
// Pairing connects to it, writes 0x6F (set lock) with the lock's MAC, then 0x01
// (read features) whose reply carries the battery level. The lock itself keeps no
// list of keypads: the keypad remembers which lock it talks to.
//
// Frame: 7F 5A 05 03 02 00 01 00 01 <cmd> 55 <len> <AES data> <crc8>, written in
// 20-byte chunks to characteristic 0002; replies arrive on 0003 and end in 0D 0A.
// Data is AES-128-CBC (iv = key, PKCS#7) with a key derived from the keypad's MAC.

const crypto = require('crypto');
const { CodecUtils } = require('ttlock-sdk-js/dist/util/CodecUtils');

const SERVICE = '1810';
const WRITE = '0002';
const NOTIFY = '0003';
const CMD_READ_FEATURE = 0x01;
const CMD_SET_LOCK = 0x6f;
const BASE_KEY = Buffer.from('179245cd452399a3df627e5f8709d249', 'hex');
const SET_LOCK_KEY = Buffer.from('4532ae449845e409d3627e5f5691e367', 'hex');

function aes(data, key) {
  const c = crypto.createCipheriv('aes-128-cbc', key, key);
  return Buffer.concat([c.update(data), c.final()]);
}

function unaes(data, key) {
  if (!data.length) return Buffer.alloc(0);
  const d = crypto.createDecipheriv('aes-128-cbc', key, key);
  return Buffer.concat([d.update(data), d.final()]);
}

/** "AA:BB:CC:DD:EE:FF" -> bytes FF EE DD CC BB AA, as the SDK sends MACs. */
function macBytes(mac) {
  return Buffer.from(mac.split(':').reverse().join(''), 'hex');
}

function keyFor(keypadMac) {
  return aes(macBytes(keypadMac), BASE_KEY);
}

function buildFrame(keypadMac, cmd, plain) {
  const data = plain && plain.length ? aes(plain, keyFor(keypadMac)) : Buffer.alloc(0);
  const head = Buffer.from([0x7f, 0x5a, 0x05, 0x03, 0x02, 0x00, 0x01, 0x00, 0x01, cmd, 0x55, data.length]);
  const body = Buffer.concat([head, data]);
  return Buffer.concat([body, Buffer.from([CodecUtils.crccompute(body)])]);
}

/** Parse a reply (without its trailing 0D 0A). Returns the decrypted data or throws. */
function parseFrame(keypadMac, frame) {
  if (frame.length < 13 || frame[0] !== 0x7f || frame[1] !== 0x5a) throw new Error('bad reply from the keypad');
  const len = frame[11];
  if (frame.length < 13 + len) throw new Error('short reply from the keypad');
  if (CodecUtils.crccompute(frame.subarray(0, 12 + len)) !== frame[12 + len]) throw new Error('reply checksum wrong');
  return { cmd: frame[9], data: unaes(frame.subarray(12, 12 + len), keyFor(keypadMac)) };
}

function setLockPayload(lockMac, keypadMac) {
  return Buffer.concat([macBytes(lockMac), aes(macBytes(keypadMac), SET_LOCK_KEY)]);
}

/** Feature bytes come in 4-byte groups, most significant group last (DigitUtil.convertToFeatureValue). */
function featureHex(bytes) {
  const groups = [];
  for (let i = 0; i + 4 <= bytes.length; i += 4) groups.unshift(bytes.subarray(i, i + 4).toString('hex'));
  return groups.join('').replace(/^0+/, '').toUpperCase() || '0';
}

/** Short (16-bit) form of a noble UUID, or the UUID unchanged. */
function shortUuid(u) {
  const s = String(u || '').toLowerCase().replace(/-/g, '').replace(/^0x/, '');
  return /^0000[0-9a-f]{4}00001000800000805f9b34fb$/.test(s) ? s.slice(4, 8) : s;
}

function describeAdvert(peripheral) {
  const adv = peripheral.advertisement || {};
  const mfr = adv.manufacturerData ? Buffer.from(adv.manufacturerData) : null;
  return {
    address: (peripheral.address || '').toUpperCase(),
    name: adv.localName || '',
    rssi: peripheral.rssi,
    // the SDK's WirelessKeypad.initial(): any manufacturer data = setting mode,
    // 10 15 ... = a multifunction keypad, which pairs through the lock instead
    pairing: !!(mfr && mfr.length),
    multifunction: !!(mfr && mfr.length >= 2 && mfr[0] === 0x10 && mfr[1] === 0x15),
  };
}

const withTimeout = (promise, ms, what) => Promise.race([
  promise,
  new Promise((_, reject) => setTimeout(() => reject(new Error(`${what} timed out`)), ms)),
]);

class KeypadService {
  /** @param {() => any} getNoble returns the gateway's noble instance, or null */
  constructor(getNoble) {
    this.getNoble = getNoble;
    this.busy = false;
    this.peripherals = new Map(); // address -> noble peripheral seen in the last scan
  }

  _noble() {
    const noble = this.getNoble();
    if (!noble) throw new Error('Wireless keypads need the ESP32 Bluetooth gateway.');
    return noble;
  }

  /**
   * Listen for keypads for `seconds`. The lock scan keeps running alongside.
   * @param {(k: object) => void} onFound called for each keypad as it is first heard (and when it changes mode)
   */
  async scan(seconds, lockUuids, onFound, isScanning = () => true) {
    if (this.busy) throw new Error('The keypad search is already running.');
    const noble = this._noble();
    this.busy = true;
    const wasScanning = isScanning();
    const found = new Map();
    const listener = (peripheral) => {
      const uuids = ((peripheral.advertisement || {}).serviceUuids || []).map(shortUuid);
      if (!uuids.includes(SERVICE)) return;
      const k = describeAdvert(peripheral);
      if (!k.address) return;
      this.peripherals.set(k.address, peripheral);
      const before = found.get(k.address);
      found.set(k.address, k);
      if (!before || before.pairing !== k.pairing) onFound && onFound(k);
    };
    noble.on('discover', listener);
    try {
      await noble.startScanningAsync([...lockUuids, SERVICE], true);
      await new Promise((r) => setTimeout(r, seconds * 1000));
    } finally {
      noble.removeListener('discover', listener);
      try {
        // put the radio back the way the lock scanner left it
        if (wasScanning) await noble.startScanningAsync(lockUuids, true);
        else await noble.stopScanningAsync();
      } catch (e) {
        console.error('Keypad scan: could not restore the lock scan', e);
      }
      this.busy = false;
    }
    return [...found.values()];
  }

  /** Bind keypad `keypadMac` (seen in the last scan, in pairing mode) to lock `lockMac`. */
  async pair(keypadMac, lockMac) {
    if (this.busy) throw new Error('Wait for the keypad search to finish.');
    const peripheral = this.peripherals.get(keypadMac.toUpperCase());
    if (!peripheral) throw new Error('That keypad has not been heard. Search again with it in pairing mode.');
    this.busy = true;
    try {
      await withTimeout(peripheral.connectAsync(), 15000, 'Connecting to the keypad');
      const { characteristics } = await withTimeout(
        peripheral.discoverAllServicesAndCharacteristicsAsync(), 15000, 'Reading the keypad');
      const write = characteristics.find((c) => shortUuid(c.uuid) === WRITE);
      const notify = characteristics.find((c) => shortUuid(c.uuid) === NOTIFY);
      if (!write || !notify) throw new Error("This doesn't look like a TTLock wireless keypad.");

      let buf = Buffer.alloc(0);
      let waiter = null;
      notify.on('data', (chunk) => {
        buf = Buffer.concat([buf, chunk]);
        if (buf.length >= 2 && buf[buf.length - 2] === 0x0d && buf[buf.length - 1] === 0x0a) {
          const frame = buf.subarray(0, buf.length - 2);
          buf = Buffer.alloc(0);
          if (waiter) waiter(frame);
        }
      });
      await notify.subscribeAsync();

      const send = async (cmd, plain) => {
        const frame = buildFrame(keypadMac, cmd, plain);
        const reply = new Promise((resolve) => { waiter = resolve; });
        for (let i = 0; i < frame.length; i += 20) await write.writeAsync(frame.subarray(i, i + 20), false);
        const { data } = parseFrame(keypadMac, await withTimeout(reply, 10000, 'The keypad reply'));
        if (data[0] !== cmd || data[1] !== 1) throw new Error('The keypad refused to pair.');
        return data;
      };

      await send(CMD_SET_LOCK, setLockPayload(lockMac, keypadMac));
      const info = await send(CMD_READ_FEATURE);
      return { address: keypadMac.toUpperCase(), battery: info[2], features: featureHex(info.subarray(3)) };
    } finally {
      try { await peripheral.disconnectAsync(); } catch (e) { /* already gone */ }
      this.busy = false;
    }
  }
}

module.exports = { KeypadService, buildFrame, parseFrame, setLockPayload, featureHex, keyFor, shortUuid, describeAdvert };
