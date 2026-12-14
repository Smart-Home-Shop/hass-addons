'use strict';

const { AudioManage, FeatureValue } = require('ttlock-sdk-js');

class Lock {
  /** @type {string} MAC address */
  address;
  /** @type {number} Signal strength */
  rssi;
  /** @type {number} Battery level */
  battery;
  /** @type {string} Assigned name */
  name;
  /** @type {boolean} If the lock is paired or not */
  paired;
  /** @type {boolean} If the lock is connected or not */
  connected;
  /** @type {import('ttlock-sdk-js').LockedStatus} If the lock is locked or not, -1 unknown, 0 locked, 1 unlocked */
  locked;
  /** @type {number} The number of seconds the lock will auto lock after being unlocked */
  autoLockTime;
  /** @type {boolean} If the lock's audio is enabled or not */
  audio;
  /** @type {boolean} If the lock has auto-lock feature */
  hasAutoLock;
  /** @type {boolean} If the lock has a keypad and supports passcodes (PIN) */
  hasPasscode;
  /** @type {boolean} If the lock has card reader support */
  hasCard;
  /** @type {boolean} If the lock has fingerprint reader support */
  hasFinger;
  /** @type {boolean} If the lock has audio management */
  hasAudio;
  /** @type {string[]} The lock's features (FeatureValue names), once read */
  features;

  /**
   * 
   * @param {import('ttlock-sdk-js').TTLock} lockObject 
   */
  static async fromTTLock(lockObject) {
    const lock = new Lock();

    lock.address = lockObject.getAddress();
    lock.name = String(lockObject.getName() || "").replace(/[\0\s]+$/, "");
    lock.paired = lockObject.isPaired();
    lock.connected = lockObject.isConnected();
    lock.rssi = lockObject.getRssi();
    lock.battery = lockObject.getBattery();
    // Report what the SDK already knows. The getters query the lock when a
    // value is unknown, and a status report must never send commands: on a
    // lock that can't answer one (e.g. the S31 and its sound setting) that
    // query repeats on every connect and collides with lock/unlock.
    lock.autoLockTime = typeof lockObject.autoLockTime == "number" ? lockObject.autoLockTime : -1;
    lock.locked = typeof lockObject.lockedStatus == "number" ? lockObject.lockedStatus : -1;
    if (lockObject.lockSound == AudioManage.TURN_ON) lock.audio = true;
    else if (lockObject.lockSound == AudioManage.TURN_OFF) lock.audio = false;
    lock.hasAutoLock = lockObject.hasAutolock();
    lock.hasPasscode = lockObject.hasPassCode();
    lock.hasCard = lockObject.hasICCard();
    lock.hasFinger = lockObject.hasFingerprint();
    lock.hasAudio = lockObject.hasLockSound();
    lock.features = lockObject.featureList ? [...lockObject.featureList].map((f) => FeatureValue[f]).filter(Boolean) : [];

    return lock;
  }
}

module.exports = Lock;