'use strict';

const fs = require('fs').promises;

class Store {
  constructor() {
    this.settingsPath = "/data";
    this.lockData = [];
    this.aliasData = {
      lock: {},
      card: {},
      finger: {}
    };
  }

  setDataPath(path) {
    this.settingsPath = path;
  }

  getDataPath() {
    return this.settingsPath;
  }

  /** Locks hidden from the list because they belong to someone else (e.g. a neighbour's). */
  hideLock(address, name) {
    this.aliasData.hidden = this.aliasData.hidden || {};
    this.aliasData.hidden[address] = name || "";
    this.saveData();
  }

  unhideLock(address) {
    if (this.aliasData.hidden) delete this.aliasData.hidden[address];
    this.saveData();
  }

  isHidden(address) {
    return !!(this.aliasData.hidden && address in this.aliasData.hidden);
  }

  getHidden() {
    return this.aliasData.hidden || {};
  }

  /** Wireless keypads paired here, per lock. The lock itself keeps no list. */
  getKeypads(lockAddress) {
    return ((this.aliasData.keypads || {})[lockAddress]) || [];
  }

  addKeypad(lockAddress, keypad) {
    this.aliasData.keypads = this.aliasData.keypads || {};
    const list = (this.aliasData.keypads[lockAddress] || []).filter((k) => k.address != keypad.address);
    list.push(keypad);
    this.aliasData.keypads[lockAddress] = list;
    this.saveData();
  }

  removeKeypad(lockAddress, keypadAddress) {
    if (!this.aliasData.keypads || !this.aliasData.keypads[lockAddress]) return;
    this.aliasData.keypads[lockAddress] = this.aliasData.keypads[lockAddress].filter((k) => k.address != keypadAddress);
    this.saveData();
  }

  /**
   * Where lock events are sent: {target: a Home Assistant notify entity or
   * action ("" = off), events: {unlock, lock, failed}}.
   */
  getNotify() {
    const n = this.aliasData.notify || {};
    return {
      target: typeof n.target == "string" ? n.target : "",
      events: { unlock: true, lock: false, failed: true, ...(n.events || {}) },
    };
  }

  setNotify(settings) {
    this.aliasData.notify = settings;
    this.saveData();
  }

  setLockData(newData) {
    this.lockData = newData;
    this.saveData();
  }

  getLockData() {
    return this.lockData;
  }

  setLockAlias(address, alias) {
    this.aliasData.lock[address] = alias;
    this.saveData();
  }

  getLockAlias(address, defaultValue = false) {
    if (typeof this.aliasData.lock[address] != "undefined") {
      return this.aliasData.lock[address];
    } else {
      return defaultValue;
    }
  }

  setCardAlias(card, alias) {
    if (typeof alias != "undefined" && alias != "") {
      this.aliasData.card[card] = alias;
      this.saveData();
    }
  }

  getCardAlias(card) {
    if (typeof this.aliasData.card[card] != "undefined") {
      return this.aliasData.card[card];
    } else {
      return card;
    }
  }

  deleteCardAlias(card) {
    delete this.aliasData.card[card];
    this.saveData();
  }

  setFingerAlias(finger, alias) {
    this.aliasData.finger[finger] = alias;
    this.saveData();
  }

  getFingerAlias(finger) {
    if (typeof this.aliasData.finger[finger] != "undefined") {
      return this.aliasData.finger[finger];
    } else {
      return finger;
    }
  }

  deleteFingerAlias(finger) {
    delete this.aliasData.finger[finger];
    this.saveData();
  }

  /**
   * The lock's activity history as read so far, kept on disk so it is never
   * fetched twice: {records: {recordNumber: entry}, next: sequence to continue
   * from (null = not started), complete: bool}.
   */
  getHistory(address) {
    this.history = this.history || {};
    if (!this.history[address]) this.history[address] = { records: {}, next: null, complete: false };
    return this.history[address];
  }

  addHistory(address, entries) {
    const h = this.getHistory(address);
    for (const e of entries) if (e && typeof e.recordNumber == "number") h.records[e.recordNumber] = e;
    // keep the newest 3000
    const keys = Object.keys(h.records).map(Number).sort((a, b) => a - b);
    for (const k of keys.slice(0, Math.max(0, keys.length - 3000))) delete h.records[k];
  }

  /** Forget a lock's history (e.g. when it is unpaired). */
  clearHistory(address) {
    if (this.history) delete this.history[address];
    this.saveHistory();
  }

  /** Note that the lock's new events have just been checked. */
  markHistorySynced(address) {
    this.getHistory(address).syncedAt = Date.now();
  }

  /**
   * The lock's PIN codes, cards and fingerprints as last read from it, so the
   * Access tab opens without a Bluetooth connection:
   * {passcodes, cards, fingers, checkedAt: {passcodes, cards, fingers}}.
   */
  getCredentials(address) {
    this.credentials = this.credentials || {};
    return this.credentials[address];
  }

  setCredentialList(address, list, items) {
    this.credentials = this.credentials || {};
    const c = this.credentials[address] || (this.credentials[address] = { checkedAt: {} });
    c[list] = items;
    c.checkedAt[list] = Date.now();
    this.saveCredentials();
  }

  clearCredentials(address) {
    if (this.credentials) delete this.credentials[address];
    this.saveCredentials();
  }

  async saveCredentials() {
    try {
      await fs.writeFile(this.settingsPath + "/credentials.json", Buffer.from(JSON.stringify(this.credentials || {})));
    } catch (error) {
      console.error(error);
    }
  }

  async saveHistory() {
    try {
      await fs.writeFile(this.settingsPath + "/history.json", Buffer.from(JSON.stringify(this.history || {})));
    } catch (error) {
      console.error(error);
    }
  }

  async loadData() {
    try {
      this.history = JSON.parse((await fs.readFile(this.settingsPath + "/history.json")).toString());
    } catch (error) {
      this.history = {}; // first run
    }
    try {
      this.credentials = JSON.parse((await fs.readFile(this.settingsPath + "/credentials.json")).toString());
    } catch (error) {
      this.credentials = {}; // first run
    }
    try {
      await fs.access(this.settingsPath + "/lockData.json");
      const lockDataTxt = (await fs.readFile(this.settingsPath + "/lockData.json")).toString();
      this.lockData = JSON.parse(lockDataTxt);
    } catch (error) {
      this.lockData = [];
      console.error(error);
    }
    try {
      await fs.access(this.settingsPath + "/aliasData.json");
      const aliasDataTxt = (await fs.readFile(this.settingsPath + "/aliasData.json")).toString();
      this.aliasData = JSON.parse(aliasDataTxt);
    } catch (error) {
      this.aliasData = {
        lock: {},
        card: {},
        finger: {}
      };
      console.error(error);
    }

    return this.lockData;
  }

  async saveData() {
    try {
      await fs.writeFile(this.settingsPath + "/lockData.json", Buffer.from(JSON.stringify(this.lockData)));
    } catch (error) {
      console.error(error);
    }
    try {
      await fs.writeFile(this.settingsPath + "/aliasData.json", Buffer.from(JSON.stringify(this.aliasData)));
    } catch (error) {
      console.error(error);
    }
  }
}

const store = new Store();

module.exports = store;