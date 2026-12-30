'use strict';

const EventEmitter = require('events');
const store = require("./store");
const { TTLockClient, AudioManage, LockedStatus, LogOperateCategory, LogOperateNames, FeatureValue } = require("ttlock-sdk-js");
const describeOperation = require("./logtext");
const { KeypadService } = require("./keypad");

const ScanType = Object.freeze({
  NONE: 0,
  AUTOMATIC: 1,
  MANUAL: 2
});

const SCAN_MAX = 3;
const UPKEEP_EVERY_MS = 3 * 60 * 1000;
const CREDENTIALS_MAX_AGE_MS = 24 * 3600 * 1000;
/** a read of new events that failed is tried again this many times, this far apart */
const EVENT_READ_TRIES = 3;
const EVENT_READ_RETRY_MS = 5000;
/** after that, the background upkeep tries again once this much time has passed */
const EVENT_READ_PENDING_MS = 5 * 60 * 1000;
/** safety net: a lock still advertising unread events is asked this often at most */
const EVENT_POLL_MS = 2 * 3600 * 1000;

/**
 * Sleep for
 * @param ms miliseconds
 */
async function sleep(ms) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}
/**
 * Events:
 * - lockListChanged - when a lock was found during scanning
 * - lockPaired - a lock was paired
 * - lockConnected - a connetion to a lock was estabilisehed
 * - lockLock - a lock was locked
 * - lockUnlock - a lock was unlocked
 * - scanStart - scanning has started
 * - scanStop - scanning has stopped
 */
// Why a lock refused lock/unlock: its error codes (as in the TTLock Android SDK's LockError)
const LOCK_REFUSALS = {
  2: "The add-on is not this lock's administrator any more (was it reset or paired elsewhere?)",
  3: "The lock rejected the add-on's admin key (was it reset or paired elsewhere?)",
  10: "The lock's battery is too low to move the bolt",
  14: "The lock says the add-on's key has expired; check the lock's clock",
  17: "The lock says the add-on's key isn't valid yet; check the lock's clock",
  28: "The lock is frozen (locked out); unfreeze it first",
  30: "The lock is double-locked (privacy mode) from inside; it can only be opened from inside or with the mechanical key",
  49: "The lock no longer accepts the add-on's key; it may have been reset",
};
// Why a lock refused a PIN change
const PIN_REFUSALS = {
  15: "The lock doesn't accept a PIN of that length",
  16: "That PIN is the same as the lock's super PIN or delete PIN; choose another",
  20: "That PIN is already on the lock",
  21: "The lock has no such PIN (it may have been deleted already); press Refresh",
  22: "The lock's PIN memory is full; delete one first",
  32: "The lock rejected the PIN or its dates as invalid",
};
function pinRefusal(code) {
  return PIN_REFUSALS[code] || LOCK_REFUSALS[code] || `The lock refused the PIN change (error ${code})`;
}

// The lock's PIN types: 1 permanent, 2 limited uses, 3 period, 4 recurring
const PIN_TYPE_PERIOD = 3;

// "Permanent" as the TTLock app writes it: 1 Feb 2000 to 1 Dec 2099
const PIN_ALWAYS_START = "200002010000";
const PIN_ALWAYS_END = "209912010000";
/** Start and end ("YYYYMMDDHHmm") to send for a new PIN; no or open-ended dates mean always. */
function pinValidity(start, end) {
  const ok = (v) => /^\d{12}$/.test(String(v || ""));
  const s = ok(start) && String(start) > "200101010000" ? String(start) : PIN_ALWAYS_START;
  const e = ok(end) && String(end) < "209901010000" ? String(end) : PIN_ALWAYS_END;
  if (s >= e) throw new Error("The PIN's end must be after its start.");
  return [s, e];
}

/**
 * A PIN as the lock lists it has two codes: the one that works now and the
 * one it was created with (they differ only after a change). passCode is the
 * working one; originalPassCode is kept only when it differs.
 */
function normalisePasscode(p) {
  const current = String(p.newPassCode || p.passCode || "");
  const original = String(p.originalPassCode || p.passCode || "");
  const out = { type: p.type, passCode: current, startDate: p.startDate, endDate: p.endDate };
  if (original && original != current) out.originalPassCode = original;
  return out;
}

function lockRefusal(code) {
  return LOCK_REFUSALS[code] || `The lock refused the command (error ${code})`;
}

class Manager extends EventEmitter {
  constructor() {
    super();
    /** @type {Map<string, string>} why the lock last refused lock/unlock */
    this.commandErrors = new Map();
    /** @type {Map<string, number>} when each lock's clock was last set */
    this.clockSynced = new Map();
    this.startupStatus = -1;
    this.client = undefined;
    this.scanning = false;
    /** @type {NodeJS.Timeout} */
    this.scanTimer = undefined;
    this.scanCounter = 0;
    /** @type {Map<string, import('ttlock-sdk-js').TTLock>} Locks that are paired and were seen during the BLE scan */
    this.pairedLocks = new Map();
    /** @type {Map<string, import('ttlock-sdk-js').TTLock>} Locks that are pairable and were seen during the BLE scan */
    this.newLocks = new Map();
    /** @type {Map<string, {address: string, name: string, rssi: number, battery: number, lastSeen: number}>} Locks seen that are paired to another account (e.g. the TTLock app) */
    this.foreignLocks = new Map();
    /** @type {string|undefined} last pairing failure, for the UI */
    this.lastError = undefined;
    this.gatewayIncomplete = false;
    /** @type {Set<string>} Locks found during scan that we need to connect to at least once to get their information */
    this.connectQueue = new Set();
    /** per-lock tail of the operation queue, and how many operations wait on it */
    this.lockQueues = new Map();
    this.lockQueueDepth = new Map();
    /** locks with a background refresh (activity log, status) queued or running */
    this.refreshing = new Set();
    /** locks whose state changed again while their events were being read */
    this.readAgain = new Set();
    /** @type {Map<string, number>} locks whose new events could not be read, and since when */
    this.eventsPending = new Map();
    /** @type {Map<string, number>} when each lock's new events were last read */
    this.eventsReadAt = new Map();
    /** what each lock is doing right now, for the UI: {label, step, since, queued} */
    this.activity = new Map();
    /** when each paired lock was last heard advertising (ms) */
    this.lastAdvert = new Map();
    /** background upkeep: finish reading old history, re-check the access list daily */
    this.upkeepTimer = setInterval(() => this._upkeep(), UPKEEP_EVERY_MS);
    /** @type {'none'|'noble'} */
    this.gateway = 'none';
    this.gateway_host = "";
    this.gateway_port = 0;
    this.gateway_key = "";
    this.gateway_user = "";
    this.gateway_pass = "";
  }

  async init() {
    if (typeof this.client == "undefined") {
      try {
        let clientOptions = {}

        if (this.gateway == "noble") {
          clientOptions.scannerType = "noble-websocket";
          clientOptions.scannerOptions = {
            websocketHost: this.gateway_host,
            websocketPort: this.gateway_port,
            websocketAesKey: this.gateway_key,
            websocketUsername: this.gateway_user,
            websocketPassword: this.gateway_pass
          }
        }

        this.client = new TTLockClient(clientOptions);
        this.updateClientLockDataFromStore();

        this.client.on("ready", () => {
          // should not trigger if prepareBTService emits it
          // but useful for when websocket reconnects
          // disable it for now as the reconnection won't re-trigger ready
          // this.startScan(ScanType.AUTOMATIC);
          this.client.startMonitor();
        });
        this.client.on("foundLock", this._onFoundLock.bind(this));
        this.client.on("scanStart", this._onScanStarted.bind(this));
        this.client.on("scanStop", this._onScanStopped.bind(this));
        this.client.on("monitorStart", () => console.log("Monitor started"));
        this.client.on("monitorStop", () => console.log("Monitor stopped"));
        this.client.on("updatedLockData", this._onUpdatedLockData.bind(this));
        const adapterReady = await this.client.prepareBTService();
        if (adapterReady) {
          this.startupStatus = 0;
        } else {
          this.startupStatus = 1;
        }
      } catch (error) {
        console.log(error);
        this.startupStatus = 1;
      }
    }
  }

  /**
   * Run fn after every earlier operation on the same lock has finished. A lock
   * takes one command at a time, so overlapping commands (an unlock arriving
   * while the activity log downloads, say) used to fail with "Command already
   * in progress", and a background disconnect could cut a command off.
   */
  _queue(address, fn, label = "Working") {
    const prev = this.lockQueues.get(address) || Promise.resolve();
    this.lockQueueDepth.set(address, (this.lockQueueDepth.get(address) || 0) + 1);
    this._publishActivity(address); // "N waiting" changes
    const run = prev.then(() => {
      this.activity.set(address, { label, step: null, since: Date.now() });
      this._publishActivity(address);
      return fn();
    });
    const tail = run.catch(() => { }).finally(() => {
      const left = this.lockQueueDepth.get(address) - 1;
      if (left > 0) this.lockQueueDepth.set(address, left);
      else {
        this.lockQueueDepth.delete(address);
        this.activity.delete(address);
      }
      this._publishActivity(address);
    });
    this.lockQueues.set(address, tail);
    return run;
  }

  /** Name the current step of a lock's operation ("Connecting to the lock", ...). */
  _step(address, step) {
    const a = this.activity.get(address);
    if (!a) return;
    a.step = step;
    a.stepSince = Date.now();
    this._publishActivity(address);
  }

  /** @returns {{label, step, ageMs, stepAgeMs, queued}|null} */
  getActivity(address) {
    const a = this.activity.get(address);
    const depth = this.lockQueueDepth.get(address) || 0;
    if (!a && !depth) return null;
    const now = Date.now();
    return {
      label: a ? a.label : "Waiting",
      step: a ? a.step : null,
      ageMs: a ? now - a.since : 0,              // ages, not timestamps: the browser's clock may differ
      stepAgeMs: a && a.stepSince ? now - a.stepSince : null,
      queued: Math.max(0, depth - (a ? 1 : 0)),  // operations waiting behind this one
    };
  }

  /** Message for a failed lock/unlock: the lock's own reason when it gave one. */
  commandFailure(address, action) {
    return this.commandErrors.get(address)
      || `Could not ${action}. The lock may be out of range or asleep; try again.`;
  }

  getAllActivity() {
    const out = {};
    for (const address of new Set([...this.activity.keys(), ...this.lockQueueDepth.keys()])) {
      const a = this.getActivity(address);
      if (a) out[address] = a;
    }
    return out;
  }

  _publishActivity(address) {
    this.emit("lockActivity", address, this.getActivity(address));
  }

  /** True when no other operation is waiting for this lock. */
  _queueIdle(address) {
    return (this.lockQueueDepth.get(address) || 0) <= 1;
  }

  /** Disconnect unless another operation is queued for the lock. */
  async _releaseLock(lock) {
    if (this._queueIdle(lock.getAddress()) && lock.isConnected()) {
      await lock.disconnect();
    }
  }

  updateClientLockDataFromStore() {
    if (!this.client) return;
    const lockData = store.getLockData();
    this.client.setLockData(lockData);
  }

  setNobleGateway(gateway_host, gateway_port, gateway_key, gateway_user, gateway_pass) {
    this.gateway = "noble";
    this.gateway_host = gateway_host;
    this.gateway_port = gateway_port;
    this.gateway_key = gateway_key;
    this.gateway_user = gateway_user;
    this.gateway_pass = gateway_pass;
  }

  getStartupStatus() {
    return this.startupStatus;
  }

  async startScan() {
    if (!this.client) return false;
    if (!this.scanning) {
      await this.client.stopMonitor();
      const res = await this.client.startScanLock();
      if (res == true) {
        this._scanTimer();
      }
      return res;
    }
    return false;
  }

  async stopScan() {
    if (!this.client) return false;
    if (this.scanning) {
      if (typeof this.scanTimer != "undefined") {
        clearTimeout(this.scanTimer);
        this.scanTimer = undefined;
      }
      return await this.client.stopScanLock();
    }
    return false;
  }

  getIsScanning() {
    return this.scanning;
  }

  getPairedVisible() {
    return this.pairedLocks;
  }

  getNewVisible() {
    return this.newLocks;
  }

  /**
   * Locks paired to another account. The SDK reports a lock only once, so
   * re-read each one: when it has been reset in the meantime, it moves to the
   * locks ready to pair.
   */
  getForeignVisible() {
    const out = new Map();
    for (const [address, lock] of this.foreignLocks) {
      if (!lock.isInitialized()) {
        console.log("Lock reset since it was found, ready to pair:", address);
        this.foreignLocks.delete(address);
        this.newLocks.set(address, lock);
        continue;
      }
      out.set(address, {
        address: address,
        name: lock.getName(),
        rssi: lock.getRssi(),
        battery: lock.getBattery(),
        lastSeen: lock.lastSeen || Date.now()
      });
    }
    return out;
  }

  /**
   * Init a new lock
   * @param {string} address MAC address
   */
  initLock(address) {
    return this._queue(address, () => this._initLock(address), "Pairing");
  }

  async _initLock(address) {
    const lock = this.newLocks.get(address);
    if (typeof lock == "undefined") {
      this.pairError = "That lock is no longer in pairing mode. Wake it by touching the keypad, then scan again.";
      return false;
    }
    this._instrumentLock(lock);
    if (this.scanning) {
      this._step(address, "Stopping the scan");
      await this.stopScan();
    }
    if (!(await this._connectLock(lock))) {
      this.pairError = "Could not connect to the lock. Touch the keypad to keep it awake, move the gateway closer, then try again.";
      return false;
    }
    try {
      let res = await lock.initLock();
      if (res != false) {
        this.pairedLocks.set(lock.getAddress(), lock);
        this.newLocks.delete(lock.getAddress());
        this._bindLockEvents(lock);
        this.emit("lockPaired", lock);
        return true;
      }
      this.pairError = "The lock refused pairing. Make sure it is reset (not paired in the TTLock app) and try again.";
      return false;
    } catch (error) {
      console.error(error);
      this.pairError = "Pairing failed part-way: " + (error && error.message ? error.message : error) + ". If the lock no longer responds, factory-reset it and pair again.";
      return false;
    }
  }

  unlockLock(address) {
    return this._queue(address, () => this._unlockLock(address), "Unlocking");
  }

  async _unlockLock(address) {
    this.commandErrors.delete(address);
    const lock = this.pairedLocks.get(address);
    if (typeof lock != "undefined") {
      if (!(await this._connectLock(lock))) {
        return false;
      }
      try {
        lock.lastCommandError = undefined;
        const res = await lock.unlock();
        if (!res && typeof lock.lastCommandError == "number") {
          this.commandErrors.set(address, lockRefusal(lock.lastCommandError));
        }
        return res;
      } catch (error) {
        console.error(error);
      }
    }
    return false;
  }

  lockLock(address) {
    return this._queue(address, () => this._lockLock(address), "Locking");
  }

  async _lockLock(address) {
    this.commandErrors.delete(address);
    const lock = this.pairedLocks.get(address);
    if (typeof lock != "undefined") {
      if (!(await this._connectLock(lock))) {
        return false;
      }
      try {
        lock.lastCommandError = undefined;
        const res = await lock.lock();
        if (!res && typeof lock.lastCommandError == "number") {
          this.commandErrors.set(address, lockRefusal(lock.lastCommandError));
        }
        return res;
      } catch (error) {
        console.error(error);
      }
    }
    return false;
  }

  setAutoLock(address, value) {
    return this._queue(address, () => this._setAutoLock(address, value), "Saving auto-lock");
  }

  async _setAutoLock(address, value) {
    const lock = this.pairedLocks.get(address);
    if (typeof lock != "undefined") {
      if (!(await this._connectLock(lock))) {
        return false;
      }
      try {
        const res = await lock.setAutoLockTime(value);
        this.emit("lockUpdated", lock);
        return res;
      } catch (error) {
        console.error(error);
      }
    }
    return false;
  }

  /**
   * PIN codes, cards and fingerprints. Served from the saved copy unless
   * `refresh` is set or nothing is saved yet; then read from the lock in one
   * connection. checkedAt says when the lock was last asked.
   */
  async getCredentials(address, refresh = false) {
    const lock = this.pairedLocks.get(address);
    if (!refresh) {
      const cached = this._cachedCredentials(address, lock);
      if (cached) return cached;
    }
    return this._queue(address, () => this._readCredentials(address), "Reading the access list");
  }

  /** The saved access list, or undefined if a supported list was never read. */
  _cachedCredentials(address, lock) {
    const c = store.getCredentials(address);
    if (!c) return undefined;
    const need = [];
    if (!lock || lock.hasPassCode()) need.push("passcodes");
    if (!lock || lock.hasICCard()) need.push("cards");
    if (!lock || lock.hasFingerprint()) need.push("fingers");
    if (need.some((k) => !c.checkedAt[k])) return undefined;
    // names are kept by the add-on, not the lock: apply the current ones
    const cards = (c.cards || []).map((x) => ({ ...x, alias: store.getCardAlias(x.cardNumber) }));
    const fingers = (c.fingers || []).map((x) => ({ ...x, alias: store.getFingerAlias(x.fpNumber) }));
    return {
      passcodes: lock && !lock.hasPassCode() ? false : (c.passcodes || []).map(normalisePasscode),
      cards: lock && !lock.hasICCard() ? false : cards,
      fingers: lock && !lock.hasFingerprint() ? false : fingers,
      checkedAt: Math.min(...need.map((k) => c.checkedAt[k])),
      cached: true,
    };
  }

  async _readCredentials(address) {
    const lock = this.pairedLocks.get(address);
    if (!lock) return false;
    try {
      const passcodes = await this._getPasscodes(address);
      const cards = await this._getCards(address);
      const fingers = await this._getFingers(address);
      if (passcodes === false && cards === false && fingers === false) return false;
      return { passcodes, cards, fingers, checkedAt: Date.now(), cached: false };
    } finally {
      await this._releaseLock(lock);
    }
  }

  /**
   * Add, change or delete a PIN, then read the lock's PIN list back in the same
   * connection. Resolves to the list. Rejects with a message for the user when
   * the lock refused, the list could not be read, or the list doesn't show the
   * change (the lock's reply alone is not trusted).
   * @param {"add"|"update"|"delete"} op
   * @param {{passCode?: string, newPassCode?: string, originalPassCode?: string, type?: number, startDate?: string, endDate?: string}} pin
   */
  changePasscode(address, op, pin) {
    const labels = { add: "Adding a PIN code", update: "Changing a PIN code", delete: "Deleting a PIN code" };
    return this._queue(address, () => this._changePasscode(address, op, pin), labels[op]);
  }

  async _changePasscode(address, op, pin) {
    const lock = this.pairedLocks.get(address);
    if (!lock || !lock.hasPassCode()) throw new Error("This lock has no keypad PINs.");
    const code = String(op == "add" ? pin.newPassCode : pin.passCode);
    const newCode = op == "delete" ? "" : String(pin.newPassCode);
    for (const c of op == "delete" ? [code] : op == "add" ? [newCode] : [code, newCode]) {
      if (!/^\d{4,9}$/.test(c)) throw new Error("A PIN is 4 to 9 digits.");
    }
    if (!(await this._connectLock(lock))) {
      throw new Error("Could not connect to the lock. It may be out of range or asleep; try again.");
    }
    try {
      // one attempt with the code as listed; a changed PIN is also known to the
      // lock by its first value, so that is tried if the lock says "no such PIN"
      const attempt = async (c) => {
        lock.lastCommandError = undefined;
        if (op == "add") {
          const [start, end] = pinValidity(pin.startDate, pin.endDate);
          // as the TTLock app does: a custom PIN is always the "period" type
          return lock.addPassCode(PIN_TYPE_PERIOD, newCode, start, end);
        }
        if (op == "update") {
          return lock.updatePassCode(pin.type || PIN_TYPE_PERIOD, c, newCode, pin.startDate, pin.endDate);
        }
        return lock.deletePassCode(pin.type || PIN_TYPE_PERIOD, c);
      };
      let res = await attempt(code);
      const alt = pin.originalPassCode && String(pin.originalPassCode);
      if (!res && op != "add" && lock.lastCommandError == 21 && alt && alt != code && /^\d{4,9}$/.test(alt)) {
        res = await attempt(alt);
      }
      if (!res) {
        const e = lock.lastCommandError;
        throw new Error(typeof e == "number" ? pinRefusal(e)
          : "The lock didn't answer. It may be out of range or asleep; try again.");
      }
      const list = await this._getPasscodes(address);
      if (list === false) {
        throw new Error("The lock accepted the change, but its PIN list could not be read back to confirm it. Press Refresh to check.");
      }
      const has = (c) => list.some((x) => String(x.passCode) === c);
      if (op != "delete" && !has(newCode)) {
        throw new Error("The lock said yes, but the PIN is not in its list, so it will not work. Try again.");
      }
      if (op == "delete" && has(code)) {
        throw new Error("The lock said yes, but the PIN is still in its list, so it still works. Try again.");
      }
      return list;
    } finally {
      this.emit("credentialsChanged", address);
      await this._releaseLock(lock);
    }
  }

  getPasscodes(address) {
    return this._queue(address, () => this._getPasscodes(address), "Reading PIN codes");
  }

  async _getPasscodes(address) {
    const lock = this.pairedLocks.get(address);
    if (typeof lock != "undefined") {
      if (!lock.hasPassCode()) {
        return false;
      }
      if (!(await this._connectLock(lock))) {
        return false;
      }
      try {
        const passcodes = (await lock.getPassCodes()).map(normalisePasscode);
        store.setCredentialList(address, "passcodes", passcodes);
        return passcodes;
      } catch (error) {
        console.error("Reading the PIN list failed:", error && error.message || error);
      }
    }
    return false;
  }

  addCard(address, startDate, endDate, alias) {
    return this._queue(address, () => this._addCard(address, startDate, endDate, alias), "Adding a card");
  }

  async _addCard(address, startDate, endDate, alias) {
    const lock = this.pairedLocks.get(address);
    if (typeof lock != "undefined") {
      if (!lock.hasICCard()) {
        return false;
      }
      if (!(await this._connectLock(lock))) {
        return false;
      }
      try {
        const card = await lock.addICCard(startDate, endDate);
        store.setCardAlias(card, alias);
        return card;
      } catch (error) {
        console.error(error);
      }
    }
    return false;
  }

  updateCard(address, card, startDate, endDate, alias) {
    return this._queue(address, () => this._updateCard(address, card, startDate, endDate, alias), "Updating a card");
  }

  async _updateCard(address, card, startDate, endDate, alias) {
    const lock = this.pairedLocks.get(address);
    if (typeof lock != "undefined") {
      if (!lock.hasICCard()) {
        return false;
      }
      if (!(await this._connectLock(lock))) {
        return false;
      }
      try {
        const result = await lock.updateICCard(card, startDate, endDate);
        store.setCardAlias(card, alias);
        return result;
      } catch (error) {
        console.error(error);
      }
    }
    return false;
  }

  deleteCard(address, card) {
    return this._queue(address, () => this._deleteCard(address, card), "Deleting a card");
  }

  async _deleteCard(address, card) {
    const lock = this.pairedLocks.get(address);
    if (typeof lock != "undefined") {
      if (!lock.hasICCard()) {
        return false;
      }
      if (!(await this._connectLock(lock))) {
        return false;
      }
      try {
        const result = await lock.deleteICCard(card);
        store.deleteCardAlias(card);
        return result;
      } catch (error) {
        console.error(error);
      }
    }
    return false;
  }

  getCards(address) {
    return this._queue(address, () => this._getCards(address), "Reading cards");
  }

  async _getCards(address) {
    const lock = this.pairedLocks.get(address);
    if (typeof lock != "undefined") {
      if (!lock.hasICCard()) {
        return false;
      }
      if (!(await this._connectLock(lock))) {
        return false;
      }
      try {
        let cards = await lock.getICCards();
        if (cards.length > 0) {
          for (let card of cards) {
            card.alias = store.getCardAlias(card.cardNumber);
          }
        }
        store.setCredentialList(address, "cards", cards);
        return cards;
      } catch (error) {
        console.error(error);
      }
    }
    return false;
  }

  addFinger(address, startDate, endDate, alias) {
    return this._queue(address, () => this._addFinger(address, startDate, endDate, alias), "Adding a fingerprint");
  }

  async _addFinger(address, startDate, endDate, alias) {
    const lock = this.pairedLocks.get(address);
    if (typeof lock != "undefined") {
      if (!lock.hasFingerprint()) {
        return false;
      }
      if (!(await this._connectLock(lock))) {
        return false;
      }
      try {
        const finger = await lock.addFingerprint(startDate, endDate);
        store.setFingerAlias(finger, alias);
        return finger;
      } catch (error) {
        console.error(error);
      }
    }
    return false;
  }

  updateFinger(address, finger, startDate, endDate, alias) {
    return this._queue(address, () => this._updateFinger(address, finger, startDate, endDate, alias), "Updating a fingerprint");
  }

  async _updateFinger(address, finger, startDate, endDate, alias) {
    const lock = this.pairedLocks.get(address);
    if (typeof lock != "undefined") {
      if (!lock.hasFingerprint()) {
        return false;
      }
      if (!(await this._connectLock(lock))) {
        return false;
      }
      try {
        const result = await lock.updateFingerprint(finger, startDate, endDate);
        store.setFingerAlias(finger, alias);
        return result;
      } catch (error) {
        console.error(error);
      }
    }
    return false;
  }

  deleteFinger(address, finger) {
    return this._queue(address, () => this._deleteFinger(address, finger), "Deleting a fingerprint");
  }

  async _deleteFinger(address, finger) {
    const lock = this.pairedLocks.get(address);
    if (typeof lock != "undefined") {
      if (!lock.hasFingerprint()) {
        return false;
      }
      if (!(await this._connectLock(lock))) {
        return false;
      }
      try {
        const result = await lock.deleteFingerprint(finger);
        store.deleteFingerAlias(finger);
        return result;
      } catch (error) {
        console.error(error);
      }
    }
    return false;
  }

  getFingers(address) {
    return this._queue(address, () => this._getFingers(address), "Reading fingerprints");
  }

  async _getFingers(address) {
    const lock = this.pairedLocks.get(address);
    if (typeof lock != "undefined") {
      if (!lock.hasFingerprint()) {
        return false;
      }
      if (!(await this._connectLock(lock))) {
        return false;
      }
      try {
        let fingers = await lock.getFingerprints();
        if (fingers.length > 0) {
          for (let finger of fingers) {
            finger.alias = store.getFingerAlias(finger.fpNumber);
          }
        }
        store.setCredentialList(address, "fingers", fingers);
        return fingers;
      } catch (error) {
        console.error(error);
      }
    }
    return false;
  }

  setAudio(address, audio) {
    return this._queue(address, () => this._setAudio(address, audio), "Saving the sound setting");
  }

  async _setAudio(address, audio) {
    const lock = this.pairedLocks.get(address);
    if (typeof lock != "undefined") {
      if (!lock.hasLockSound()) {
        return false;
      }
      if (!(await this._connectLock(lock))) {
        return false;
      }
      try {
        const sound = audio == true ? AudioManage.TURN_ON : AudioManage.TURN_OFF;
        const res = await lock.setLockSound(sound);
        this.emit("lockUpdated", lock);
        return res;
      } catch (error) {
        console.error(error);
      }
    }
    return false;
  }

  /**
   * The activity log. By default it comes from the saved history, which the
   * add-on keeps up to date by itself (new events are read when the lock's
   * advert says it has some, older history in the background), so no
   * Bluetooth connection is needed. `refresh` asks the lock for new events
   * now; `reload` reads the whole history again.
   */
  getOperationLog(address, refresh = false, reload = false) {
    if (!refresh && !reload) return this._savedOperationLog(address);
    return this._queue(address, () => this._getOperationLog(address, reload), "Reading the activity log");
  }

  _savedOperationLog(address) {
    const h = store.getHistory(address);
    const records = Object.values(h.records).sort((a, b) => a.recordNumber - b.recordNumber);
    return { operations: records.map((op) => this._describeOperation({ ...op })), complete: h.complete, syncedAt: h.syncedAt || 0 };
  }

  async _getOperationLog(address, reload) {
    const lock = this.pairedLocks.get(address);
    if (typeof lock == "undefined") return false;
    if (!(await this._connectLock(lock))) return false;
    try {
      if (reload) {
        const h = store.getHistory(address);
        h.next = null;
        h.complete = false;
      }
      // new events first (also updates the locked state), then a short look at
      // older history; the rest is read in the background
      await this._processOperationLog(lock);
      await this._readHistory(lock, reload ? 45000 : 10000);
      await this._releaseLock(lock);
      return this._savedOperationLog(address);
    } catch (error) {
      console.error(error);
      return false;
    }
  }

  /** Other operations are queued behind the current one on this lock. */
  _othersWaiting(address) {
    return (this.lockQueueDepth.get(address) || 0) > 1;
  }

  /**
   * Read the lock's older history in order, following the lock's own "next
   * record" pointer, and save it as it goes. (The SDK's own full read asks for
   * every record number it hasn't seen, three times each; most don't exist on
   * the lock, so it took many minutes and blocked every other command.)
   * Stops after a time budget, or as soon as another command is waiting, and
   * carries on from where it stopped next time.
   */
  async _readHistory(lock, budgetMs = 45000) {
    const address = lock.getAddress();
    const h = store.getHistory(address);
    if (h.complete) return;
    const a = this.activity.get(address);
    if (a) a.pageLabel = "Reading older history";
    const deadline = Date.now() + budgetMs;
    let sequence = h.next === null ? 0 : h.next;
    let failures = 0;
    try {
      while (Date.now() < deadline && !this._othersWaiting(address)) {
        let response;
        try {
          response = await lock.getOperationLogCommand(sequence);
        } catch (error) {
          // some records can't be read; skip one after a second failure
          if (++failures < 2) continue;
          console.log("History: skipping unreadable record", sequence);
          failures = 0;
          sequence++;
          h.next = sequence;
          continue;
        }
        failures = 0;
        store.addHistory(address, (response.data || []).filter(Boolean));
        const next = response.sequence;
        if (!(next > 0) || next === 0xffff || next <= sequence) { // no more records
          h.complete = true;
          h.next = null;
          break;
        }
        sequence = next;
        h.next = sequence;
      }
    } finally {
      if (a) delete a.pageLabel;
      await store.saveHistory();
    }
    console.log(`History for ${address}: ${Object.keys(h.records).length} records, ${h.complete ? "complete" : "more to read"}`);
  }

  resetLock(address) {
    return this._queue(address, () => this._resetLock(address), "Unpairing and resetting");
  }

  async _resetLock(address) {
    const lock = this.pairedLocks.get(address);
    if (typeof lock != "undefined") {
      if (!(await this._connectLock(lock))) {
        return false;
      }
      try {
        const res = await lock.resetLock();
        if (res) {
          lock.removeAllListeners();
          this.pairedLocks.delete(address);
          store.clearHistory(address);
          store.clearCredentials(address);
          this.emit("lockListChanged");
        }
        return res;
      } catch (error) {
        console.error(error);
      }
    }
    return false;
  }

  /** Names of the lock's features (FeatureValue), as read from it this session. */
  getFeatures(lock) {
    return lock && lock.featureList ? [...lock.featureList].map((f) => FeatureValue[f]).filter(Boolean) : [];
  }

  _has(lock, feature) {
    return !!(lock && lock.featureList && lock.featureList.has(feature));
  }

  /**
   * Keep the lock's clock right: timed PINs and cards, the activity log's
   * times and "key expired" refusals all depend on it. Set once a day, inside
   * a connection that is open anyway.
   */
  async _syncClock(lock) {
    const address = lock.getAddress();
    if (!lock.isPaired() || Date.now() - (this.clockSynced.get(address) || 0) < 24 * 3600 * 1000) return;
    try {
      if (await lock.macro_adminLogin()) {
        await lock.calibrateTimeCommand();
        this.clockSynced.set(address, Date.now());
        console.log("Lock clock set:", address);
      }
    } catch (error) {
      console.log("Couldn't set the lock's clock:", error && error.message || error);
    }
  }

  /** Read the lock's less common settings for the Settings page, in one connection. */
  getLockConfig(address) {
    return this._queue(address, () => this._getLockConfig(address), "Reading settings");
  }

  async _getLockConfig(address) {
    const lock = this.pairedLocks.get(address);
    if (!lock || !(await this._connectLock(lock))) return false;
    const config = { features: this.getFeatures(lock) };
    try {
      if (!(await lock.macro_adminLogin())) return false;
      if (this._has(lock, FeatureValue.PASSAGE_MODE)) {
        config.passage = this._groupPassage(await lock.getPassageMode());
      }
      if (this._has(lock, FeatureValue.PASSWORD_DISPLAY_OR_HIDE)) {
        try {
          config.showPin = (await lock.screenPasscodeManageCommand()) == 1;
        } catch (error) {
          console.log("Couldn't read the PIN display setting:", error.message);
        }
      }
      if (this._has(lock, FeatureValue.PASSCODE)) {
        config.adminPasscode = (lock.privateData && lock.privateData.adminPasscode) || null;
      }
      return config;
    } catch (error) {
      console.error(error);
      return false;
    } finally {
      await this._releaseLock(lock);
    }
  }

  /** Lock entries (one per weekday) -> [{days: [1..7], start: "HHMM", end: "HHMM"}], Monday = 1. */
  _groupPassage(entries) {
    const groups = new Map();
    for (const e of entries || []) {
      if (e.type != 1) continue; // monthly entries aren't offered
      const key = e.startHour + "-" + e.endHour;
      if (!groups.has(key)) groups.set(key, { days: [], start: e.startHour, end: e.endHour });
      if (e.weekOrDay >= 1 && e.weekOrDay <= 7) groups.get(key).days.push(e.weekOrDay);
    }
    return [...groups.values()].map((g) => ({ ...g, days: g.days.sort() }));
  }

  /** Replace every passage mode window with `windows` ([{days, start, end}]). */
  setPassageModes(address, windows) {
    return this._queue(address, () => this._setPassageModes(address, windows), "Saving passage mode");
  }

  async _setPassageModes(address, windows) {
    const lock = this.pairedLocks.get(address);
    if (!lock || !this._has(lock, FeatureValue.PASSAGE_MODE)) return false;
    const hhmm = (v) => typeof v == "string" && /^([01]\d|2[0-3])[0-5]\d$/.test(v);
    for (const w of windows) {
      if (!Array.isArray(w.days) || !w.days.length || !w.days.every((d) => d >= 1 && d <= 7) || !hhmm(w.start) || !hhmm(w.end) || w.start >= w.end) {
        throw new Error("Each passage mode window needs at least one day and a start before its end");
      }
    }
    if (!(await this._connectLock(lock))) return false;
    try {
      if (!(await lock.macro_adminLogin())) return false;
      await lock.clearPassageModeCommand();
      for (const w of windows) {
        for (const day of [...new Set(w.days)]) {
          await lock.setPassageModeCommand({ type: 1, weekOrDay: day, month: 0, startHour: w.start, endHour: w.end });
        }
      }
      return this._groupPassage(await lock.getPassageMode());
    } catch (error) {
      console.error(error);
      return false;
    } finally {
      await this._releaseLock(lock);
    }
  }

  /** Show or hide the digits on the keypad's screen while typing. */
  setShowPin(address, show) {
    return this._queue(address, () => this._setShowPin(address, show), "Saving the keypad setting");
  }

  async _setShowPin(address, show) {
    const lock = this.pairedLocks.get(address);
    if (!lock || !this._has(lock, FeatureValue.PASSWORD_DISPLAY_OR_HIDE)) return false;
    if (!(await this._connectLock(lock))) return false;
    try {
      if (!(await lock.macro_adminLogin())) return false;
      await lock.screenPasscodeManageCommand(show ? 1 : 0);
      return true;
    } catch (error) {
      console.error(error);
      return false;
    } finally {
      await this._releaseLock(lock);
    }
  }

  /** Change the lock's super PIN (the keypad's admin code), 4 to 9 digits. */
  setAdminPasscode(address, code) {
    return this._queue(address, () => this._setAdminPasscode(address, code), "Changing the super PIN");
  }

  async _setAdminPasscode(address, code) {
    const lock = this.pairedLocks.get(address);
    if (!lock || !this._has(lock, FeatureValue.PASSCODE)) return false;
    if (typeof code != "string" || !/^\d{4,9}$/.test(code)) throw new Error("The super PIN must be 4 to 9 digits");
    if (!(await this._connectLock(lock))) return false;
    try {
      if (!(await lock.macro_adminLogin())) return false;
      const set = await lock.setAdminKeyboardPwdCommand(code);
      lock.privateData.adminPasscode = set;
      await this._onUpdatedLockData(); // save the new super PIN
      return true;
    } catch (error) {
      console.error(error);
      return false;
    } finally {
      await this._releaseLock(lock);
    }
  }

  /** Delete every PIN ("passcodes"), card ("cards") or fingerprint ("fingers") on the lock. */
  clearAccess(address, kind) {
    const labels = { passcodes: "Deleting all PINs", cards: "Deleting all cards", fingers: "Deleting all fingerprints" };
    if (!labels[kind]) return Promise.resolve(false);
    return this._queue(address, () => this._clearAccess(address, kind), labels[kind]);
  }

  async _clearAccess(address, kind) {
    const lock = this.pairedLocks.get(address);
    if (!lock || !(await this._connectLock(lock))) return false;
    try {
      const res = kind == "passcodes" ? await lock.clearPassCodes()
        : kind == "cards" ? await lock.clearICCards()
          : await lock.clearFingerprints();
      if (res === false) return false;
      // re-read that list so the saved copy matches the lock
      if (kind == "passcodes") await this._getPasscodes(address);
      else if (kind == "cards") await this._getCards(address);
      else await this._getFingers(address);
      this.emit("credentialsChanged", address);
      return true;
    } catch (error) {
      console.error(error);
      return false;
    } finally {
      await this._releaseLock(lock);
    }
  }

  _keypads() {
    if (!this.keypadService) {
      this.keypadService = new KeypadService(() => {
        const scanner = this.client && this.client.bleService && this.client.bleService.scanner;
        return this.gateway == "noble" && scanner && scanner.noble ? scanner.noble : null;
      });
    }
    return this.keypadService;
  }

  /** Listen for wireless keypads; onFound gets each one as it is heard. */
  async scanKeypads(seconds, onFound) {
    const scanner = this.client && this.client.bleService && this.client.bleService.scanner;
    const uuids = (scanner && scanner.uuids) || ["1910"];
    return this._keypads().scan(seconds, uuids, onFound, () => !!(scanner && scanner.scannerState == "scanning"));
  }

  /** Pair a keypad (in pairing mode, heard by scanKeypads) to a paired lock. */
  async pairKeypad(lockAddress, keypadAddress) {
    const lock = this.pairedLocks.get(lockAddress);
    if (!lock) throw new Error("That lock is not paired.");
    if (!this._has(lock, FeatureValue.WIRELESS_KEYBOARD)) throw new Error("This lock doesn't support wireless keypads.");
    // the keypad and the lock share one radio: wait for the lock to be idle
    const result = await this._queue(lockAddress, () => this._keypads().pair(keypadAddress, lockAddress), "Pairing a keypad");
    store.addKeypad(lockAddress, { ...result, pairedAt: Date.now() });
    this.emit("keypadsChanged", lockAddress);
    return result;
  }

  getKeypads(lockAddress) {
    return store.getKeypads(lockAddress);
  }

  /** Forget a keypad here. The keypad itself keeps working until it is reset. */
  forgetKeypad(lockAddress, keypadAddress) {
    store.removeKeypad(lockAddress, keypadAddress);
    this.emit("keypadsChanged", lockAddress);
  }

  /** The newest entry of the saved activity log, described, or null. */
  lastOperation(address) {
    const h = store.getHistory(address);
    const keys = Object.keys(h.records).map(Number);
    if (!keys.length) return null;
    const op = this._describeOperation({ ...h.records[Math.max(...keys)] });
    return describeOperation(op);
  }

  _describeOperation(operation) {
    operation.recordTypeName = LogOperateNames[operation.recordType];
    if (LogOperateCategory.LOCK.includes(operation.recordType)) {
      operation.recordTypeCategory = "LOCK";
    } else if (LogOperateCategory.UNLOCK.includes(operation.recordType)) {
      operation.recordTypeCategory = "UNLOCK";
    } else if (LogOperateCategory.FAILED.includes(operation.recordType)) {
      operation.recordTypeCategory = "FAILED";
    } else {
      operation.recordTypeCategory = "OTHER";
    }
    if (typeof operation.password != "undefined") {
      if (LogOperateCategory.IC.includes(operation.recordType)) {
        operation.passwordName = store.getCardAlias(operation.password);
      } else if (LogOperateCategory.FR.includes(operation.recordType)) {
        operation.passwordName = store.getFingerAlias(operation.password);
      }
    }
    return operation;
  }

  /**
   * 
   * @param {import('ttlock-sdk-js').TTLock} lock 
   * @param {boolean} readData 
   */
  async _connectLock(lock, readData = true) {
    if (this.scanning) return false;
    if (!lock.isConnected()) {
      this._step(lock.getAddress(), "Connecting to the lock");
      try {
        const res = await lock.connect(!readData);
        if (!res) {
          console.log("Connect to lock failed", lock.getAddress());
          this._step(lock.getAddress(), "Could not connect to the lock");
          return false;
        }
      } catch (error) {
        console.error(error);
        return false;
      }
      this._step(lock.getAddress(), null);
      await this._readMissingSettings(lock);
      if (readData) await this._syncClock(lock);
      return true;
    }
    return true;
  }

  /**
   * After a restart the SDK knows the auto-lock time only once it has asked
   * the lock. Ask once, inside the connection that is already open (the UI
   * showed -1, and a settings change could not be undone to the real value).
   */
  async _readMissingSettings(lock) {
    try {
      if (lock.isPaired() && lock.hasAutolock() && !(lock.autoLockTime >= 0)) {
        this._step(lock.getAddress(), "Reading settings");
        await lock.getAutolockTime();
      }
    } catch (error) {
      console.log("Couldn't read the auto-lock time:", error && error.message || error);
    }
  }

  async _onScanStarted() {
    this.scanning = true;
    console.log("BLE Scan started");
    this.emit("scanStart");
  }

  async _onScanStopped() {
    this.scanning = false;
    console.log("BLE Scan stopped");
    console.log("Refreshing paired locks");
    for (let address of this.connectQueue) {
      if (this.pairedLocks.has(address)) {
        let lock = this.pairedLocks.get(address);
        console.log("Auto connect to", address);
        const result = await this._queue(address, async () => {
          this._step(address, "Connecting to the lock");
          const ok = await lock.connect();
          if (ok === true) {
            await this._readMissingSettings(lock);
            await this._releaseLock(lock);
          }
          return ok;
        }, "Checking the lock");
        if (result === true) {
          console.log("Successful connect attempt to paired lock", address);
          this.connectQueue.delete(address);
        } else {
          console.log("Unsuccessful connect attempt to paired lock", address);
        }
      }
    }

    this.emit("scanStop");
    setTimeout(() => {
      this.client.startMonitor();
    }, 200);
  }

  /**
   * 
   * @param {import('ttlock-sdk-js').TTLock} lock 
   */
  async _onFoundLock(lock) {
    let listChanged = false;
    if (lock.isPaired()) {
      // check if lock is known
      if (!this.pairedLocks.has(lock.getAddress())) {
        this._bindLockEvents(lock);
        // List it straight away: it is ours whatever happens to the first
        // connect. (Before, it was listed only once a connect succeeded, so a
        // lock found during a scan, or asleep at startup, never showed up.)
        this.pairedLocks.set(lock.getAddress(), lock);
        console.log("Discovered paired lock:", lock.getAddress());
        if (this.client.isMonitoring()) {
          await this._queue(lock.getAddress(), async () => {
            this._step(lock.getAddress(), "Connecting to the lock");
            const result = await lock.connect();
            if (result == true) {
              console.log("Successful connect attempt to paired lock", lock.getAddress());
              await this._readMissingSettings(lock);
              try {
                await this._processOperationLog(lock);
              } catch (error) {
                console.error("Reading the activity log failed", error && error.message || error);
              }
            } else {
              console.log("Unsuccessful connect attempt to paired lock", lock.getAddress());
              this.connectQueue.add(lock.getAddress());
            }
            await this._releaseLock(lock);
          }, "Checking the lock").catch((error) => console.error("Connecting to the lock failed", error && error.message || error));
        } else {
          // add it to the connect queue
          this.connectQueue.add(lock.getAddress());
        }
        listChanged = true;
      }
    } else if (!lock.isInitialized()) {
      if (this.foreignLocks.delete(lock.getAddress())) {
        listChanged = true;
      }
      if (!this.newLocks.has(lock.getAddress())) {
        // this._bindLockEvents(lock);
        // check if lock is in pairing mode
        // add it to the list of new locks, ready to be initialized
        console.log("Discovered new lock:", lock.toJSON());
        this.newLocks.set(lock.getAddress(), lock);
        listChanged = true;
        if (this.client.isScanning()) {
          console.log("New lock found, stopping scan");
          await this.stopScan();
        }
      }
    } else {
      // paired, but not to us: usually still in the TTLock app
      const address = lock.getAddress();
      if (!this.foreignLocks.has(address)) {
        console.log("Lock paired to another account:", address, lock.getName());
        listChanged = true;
      }
      if (this.newLocks.delete(address)) {
        listChanged = true;
      }
      lock.lastSeen = Date.now();
      if (!lock._foreignBound) {
        // adverts keep updating the TTLock object; track when we last heard it
        lock._foreignBound = true;
        lock.on("updated", () => {
          lock.lastSeen = Date.now();
          if (!lock.isInitialized()) this.emit("lockListChanged");
        });
      }
      this.foreignLocks.set(address, lock);
    }

    if (listChanged) {
      this.emit("lockListChanged");
    }
  }

  async _onUpdatedLockData() {
    store.setLockData(this.client.getLockData());
  }

  /**
   * Report progress from inside the SDK: wrap its per-command methods so the UI
   * can show "Logging in to the lock", "Reading new events: 37 read" and so on
   * instead of a bare spinner. The wrappers only observe; they never change
   * arguments or results.
   * @param {import('ttlock-sdk-js').TTLock} lock
   */
  _instrumentLock(lock) {
    if (lock._instrumented) return;
    lock._instrumented = true;
    const address = lock.getAddress();
    const steps = {
      checkAdminCommand: "Logging in to the lock",
      checkRandomCommand: "Logging in to the lock",
      unlockCommand: "Sending unlock",
      initCommand: "Pairing: starting",
      getAESKeyCommand: "Pairing: getting the lock's key",
      addAdminCommand: "Pairing: creating the admin key",
      calibrateTimeCommand: "Pairing: setting the lock's clock",
      getSwitchStateCommand: "Pairing: reading the lock's state",
      screenPasscodeManageCommand: "Pairing: reading keypad settings",
      audioManageCommand: "Reading the sound setting",
      operateFinishedCommand: "Finishing",
      lockCommand: "Sending lock",
      searchAutoLockTimeCommand: "Reading settings",
      searchDeviceFeatureCommand: "Reading the lock's features",
    };
    const pages = {
      getOperationLogCommand: "Reading new events",
      getCustomPasscodesCommand: "Reading PIN codes",
      getICCommand: "Reading cards",
      getFRCommand: "Reading fingerprints",
    };
    for (const [name, text] of Object.entries(steps)) {
      const orig = lock[name];
      if (typeof orig != "function") continue;
      lock[name] = (...args) => {
        this._step(address, text);
        return orig.apply(lock, args);
      };
    }
    for (const [name, text] of Object.entries(pages)) {
      const orig = lock[name];
      if (typeof orig != "function") continue;
      lock[name] = async (...args) => {
        const a = this.activity.get(address);
        if (a && a.countFor !== name) { a.countFor = name; a.count = 0; }
        if (a) this._step(address, `${a.pageLabel || text}: ${a.count} read`);
        const res = await orig.apply(lock, args);
        if (a) {
          a.count += res && Array.isArray(res.data) ? res.data.filter(Boolean).length : 0;
          this._step(address, `${a.pageLabel || text}: ${a.count} read`);
        }
        return res;
      };
    }
  }

  /**
   * 
   * @param {import('ttlock-sdk-js').TTLock} lock 
   */
  _bindLockEvents(lock) {
    this._instrumentLock(lock);
    lock.on("connected", this._onLockConnected.bind(this));
    lock.on("disconnected", this._onLockDisconnected.bind(this));
    lock.on("locked", this._onLockLocked.bind(this));
    lock.on("unlocked", this._onLockUnlocked.bind(this));
    lock.on("updated", this._onLockUpdated.bind(this));
    lock.on("scanICStart", () => this.emit("lockCardScan", lock));
    lock.on("scanFRStart", () => this.emit("lockFingerScan", lock));
    lock.on("scanFRProgress", () => this.emit("lockFingerScanProgress", lock));
  }

  /**
   * 
   * @param {import('ttlock-sdk-js').TTLock} lock 
   */
  async _onLockConnected(lock) {
    if (lock.isPaired()) {
      this.pairedLocks.set(lock.getAddress(), lock);
      console.log("Connected to paired lock " + lock.getAddress());
      this.emit("lockConnected", lock);
    } else {
      console.log("Connected to new lock " + lock.getAddress());
    }
  }

  /**
   * 
   * @param {import('ttlock-sdk-js').TTLock} lock 
   */
  async _onLockDisconnected(lock) {
    console.log("Disconnected from lock " + lock.getAddress());
    this.client.startMonitor();
  }

  /**
   * 
   * @param {import('ttlock-sdk-js').TTLock} lock 
   */
  async _onLockLocked(lock) {
    this.emit("lockLock", lock);
  }

  /**
   * 
   * @param {import('ttlock-sdk-js').TTLock} lock 
   */
  async _onLockUnlocked(lock) {
    this.emit("lockUnlock", lock);
  }

  /**
   * 
   * @param {import('ttlock-sdk-js').TTLock} lock 
   */
  async _onLockUpdated(lock, paramsChanged) {
    this.lastAdvert.set(lock.getAddress(), Date.now());
    if (paramsChanged.batteryCapacity == true) {
      this.emit("lockUpdated", lock);
    }
    if (paramsChanged.lockedStatus == true && lock.lockedStatus == LockedStatus.LOCKED) {
      console.log("Lock reports it is locked");
      this.emit("lockLock", lock);
    }
    // The lock was used: read its new events now, to learn who or what did it.
    // Any change of the locked state counts, not only the advert's "new
    // events" flag: that flag is reported on its rising edge only, so after
    // one missed read it stayed set and nothing was read until someone pressed
    // Refresh (activity could be days old).
    if (paramsChanged.newEvents == true || paramsChanged.lockedStatus == true) {
      this._requestEventRead(lock, paramsChanged.newEvents == true ? "new events advertised"
        : lock.lockedStatus == LockedStatus.LOCKED ? "now locked" : "now unlocked");
    }
  }

  /**
   * Read the lock's new events in the background. One read runs per lock; a
   * request arriving meanwhile makes it read once more afterwards. A failed
   * read (lock busy, connect failed) is retried while the lock is still awake,
   * then left to the upkeep.
   */
  _requestEventRead(lock, why) {
    const address = lock.getAddress();
    if (this.refreshing.has(address)) {
      this.readAgain.add(address);
      return;
    }
    this.refreshing.add(address);
    this._eventReadLoop(lock, why)
      .catch((error) => console.error("Reading new events failed:", error && error.message || error))
      .finally(() => this.refreshing.delete(address));
  }

  async _eventReadLoop(lock, why) {
    const address = lock.getAddress();
    for (let attempt = 1; ; attempt++) {
      this.readAgain.delete(address);
      let ok = false;
      try {
        ok = await this._queue(address, async () => {
          if (!(await this._connectLock(lock))) return false;
          try {
            await this._processOperationLog(lock);
            return true;
          } finally {
            await this._releaseLock(lock);
          }
        }, "Reading new events from the lock");
      } catch (error) {
        console.error(`Reading new events from ${address} failed:`, error && error.message || error);
      }
      if (ok) {
        if (!this.readAgain.has(address)) return;
        attempt = 0;
        continue;
      }
      if (attempt >= EVENT_READ_TRIES) {
        this.eventsPending.set(address, Date.now());
        console.log(`New events from ${address} not read (${why}) after ${attempt} tries; trying again later`);
        return;
      }
      await sleep(EVENT_READ_RETRY_MS);
    }
  }

  /**
   * Ask the lock for the events it has not handed over yet (sequence 0xffff,
   * then whatever it names next). Asked whether or not the advert's "new
   * events" flag is set: the SDK's own read trusts that flag and returns
   * nothing without it.
   */
  async _readNewEvents(lock) {
    const events = [];
    let sequence = 0xffff;
    let failures = 0;
    let repeats = 0;
    let stale = 0;
    const known = store.getHistory(lock.getAddress()).records;
    for (let page = 0; page < 500; page++) {
      let response;
      try {
        response = await lock.getOperationLogCommand(sequence);
      } catch (error) {
        if (++failures < 3) continue;
        if (!events.length) throw error;
        break;
      }
      failures = 0;
      let unseen = false;
      for (const entry of response.data || []) {
        if (!entry) continue;
        events.push(entry);
        const k = known[entry.recordNumber];
        if (!(k && k.operateDate == entry.operateDate)) unseen = true;
      }
      // a lock with nothing new must not make us read its whole history again
      stale = unseen ? 0 : stale + 1;
      if (stale >= 10) break;
      const next = response.sequence;
      if (!(next > 0)) break; // no more
      if (next === sequence) {
        if (++repeats >= 3) break; // the lock keeps naming the same page
      } else {
        repeats = 0;
      }
      sequence = next;
    }
    return events;
  }

  async _processOperationLog(lock) {
    const address = lock.getAddress();
    this._step(address, "Reading new events");
    let operations = await this._readNewEvents(lock);
    store.markHistorySynced(address);
    this.eventsReadAt.set(address, Date.now());
    this.eventsPending.delete(address);
    // events not seen before, oldest first: only these change the state and get notified
    const known = store.getHistory(address).records;
    const fresh = operations
      .filter((op) => typeof op.recordNumber == "number"
        && !(known[op.recordNumber] && known[op.recordNumber].operateDate == op.operateDate))
      .sort((a, b) => a.recordNumber - b.recordNumber);
    if (operations.length) {
      const described = fresh.map((op) => describeOperation(this._describeOperation(JSON.parse(JSON.stringify(op)))));
      store.addHistory(address, JSON.parse(JSON.stringify(operations)));
      this.emit("historyChanged", address);
      console.log(`Events from ${address}: ${operations.length} read, ${fresh.length} new`);
      if (described.length) this.emit("lockEvents", lock, described);
    }
    store.saveHistory();
    let lastStatus = LockedStatus.UNKNOWN;
    for (let op of fresh) {
      if (LogOperateCategory.UNLOCK.includes(op.recordType)) {
        lastStatus = LockedStatus.UNLOCKED;
        console.log(">>>>>> Lock was unlocked <<<<<<");
        this.emit("lockUnlock", lock);
      } else if (LogOperateCategory.LOCK.includes(op.recordType)) {
        lastStatus = LockedStatus.LOCKED;
        console.log(">>>>>> Lock was locked <<<<<<");
        this.emit("lockLock", lock);
      }
    }
    const status = lock.lockedStatus; // cached: no extra command
    if (lastStatus != LockedStatus.UNKNOWN && status != lastStatus) {
      if (status == LockedStatus.LOCKED) {
        console.log(">>>>>> Lock is now locked <<<<<<");
        this.emit("lockLock", lock);
      } else if (status == LockedStatus.UNLOCKED) {
        console.log(">>>>>> Lock is now unlocked <<<<<<");
        this.emit("lockUnlock", lock);
      }
    }
  }

  /**
   * Background upkeep, one lock at a time and only while the lock is idle and
   * advertising nearby: read another part of the older history until it is
   * complete, and re-read the access list once a day (codes can be changed on
   * the keypad itself). Each run is short and gives way to any real command.
   */
  async _upkeep() {
    if (this.upkeepBusy || this.startupStatus !== 0) return;
    this.upkeepBusy = true;
    try {
      for (const [address, lock] of this.pairedLocks) {
        if ((this.lockQueueDepth.get(address) || 0) > 0) continue;
        // events that could not be read when the lock was used, or that it still
        // advertises as unread long after the last read
        if (!this.refreshing.has(address)) {
          const pending = this.eventsPending.get(address);
          const lastRead = this.eventsReadAt.get(address) || 0;
          if (pending && Date.now() - pending > EVENT_READ_PENDING_MS) {
            this._requestEventRead(lock, "retry of a failed read");
            continue;
          }
          if (!pending && lock.hasNewEvents() && Date.now() - lastRead > EVENT_POLL_MS) {
            this._requestEventRead(lock, "unread events still advertised");
            continue;
          }
        }
        if (Date.now() - (this.lastAdvert.get(address) || 0) > 60 * 1000) continue; // not nearby
        const h = store.getHistory(address);
        if (!h.complete) {
          await this._queue(address, async () => {
            if (!(await this._connectLock(lock))) return;
            try {
              await this._readHistory(lock, 20000);
              this.emit("historyChanged", address);
            } finally {
              await this._releaseLock(lock);
            }
          }, "Reading older history").catch((e) => console.error("Background history read failed", e && e.message || e));
          continue;
        }
        const c = this._cachedCredentials(address, lock);
        if (!c || Date.now() - c.checkedAt > CREDENTIALS_MAX_AGE_MS) {
          const r = await this._queue(address, () => this._readCredentials(address), "Checking the access list")
            .catch((e) => console.error("Background access list read failed", e && e.message || e));
          if (r) this.emit("credentialsChanged", address);
        }
      }
    } finally {
      this.upkeepBusy = false;
    }
  }

  /** Stop scan after 30 seconds */
  async _scanTimer() {
    if (typeof this.scanTimer == "undefined") {
      this.scanTimer = setTimeout(() => {
        this.stopScan();
      }, 30 * 1000);
    }
  }
}

const manager = new Manager();

module.exports = manager;