'use strict';

// Plain-English activity log entries for Home Assistant (the web UI has its
// own copy in frontend/js/views/operations.js, with icons).
// `who`: what the entry's `password` field holds.
const TYPES = {
  1: ['Unlocked from the app'],
  4: ['Unlocked with PIN', 'PIN'],
  5: ['PIN changed on the keypad', 'PIN'],
  6: ['PIN deleted on the keypad', 'PIN'],
  7: ['Wrong PIN entered', 'PIN'],
  8: ['All PINs deleted on the keypad'],
  9: ['PIN replaced by a newer one', 'PIN'],
  10: ['Unlocked with a clearing PIN', 'PIN'],
  11: ['Expired PIN entered', 'PIN'],
  12: ['PIN refused: lock memory full', 'PIN'],
  13: ['Blocked PIN entered', 'PIN'],
  14: ['Lock restarted'],
  15: ['Card added', 'Card'],
  16: ['All cards removed'],
  17: ['Unlocked with card', 'Card'],
  18: ['Card removed', 'Card'],
  19: ['Unlocked with wristband', 'Wristband'],
  20: ['Unlocked with fingerprint', 'Fingerprint'],
  21: ['Fingerprint added', 'Fingerprint'],
  22: ['Fingerprint not accepted', 'Fingerprint'],
  23: ['Fingerprint removed', 'Fingerprint'],
  24: ['All fingerprints removed'],
  25: ['Card not accepted', 'Card'],
  26: ['Locked from the app'],
  27: ['Unlocked with a key'],
  28: ['Unlocked through the gateway'],
  29: ['Forced open'],
  30: ['Door closed'],
  31: ['Door opened'],
  32: ['Opened from inside'],
  33: ['Locked with fingerprint', 'Fingerprint'],
  34: ['Locked with PIN', 'PIN'],
  35: ['Locked with card', 'Card'],
  36: ['Locked with a key'],
  37: ['Remote control button pressed'],
  38: ['Wrong PIN, door stayed locked', 'PIN'],
  39: ['Card not accepted, door stayed locked', 'Card'],
  40: ['Fingerprint not accepted, door stayed locked', 'Fingerprint'],
  41: ['Unlock from the app failed'],
  55: ['Wireless key fob used', 'Key fob'],
  56: ['Wireless keypad used', 'Keypad'],
};

/** operateDate is "YYYYMMDDHHmmss" in the lock's local time. */
function isoTime(op) {
  const d = String(op.operateDate || '');
  const m = d.match(/^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})?/);
  return m ? `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6] || '00'}` : null;
}

/** @returns {{text, method, category, user, time, record, type}} */
module.exports = function describe(op) {
  const t = TYPES[op.recordType];
  const who = t && t[1];
  // names given in the add-on only: never PIN digits (Home Assistant history is visible to every user)
  const user = op.passwordName || null;
  return {
    text: t ? t[0] : String(op.recordTypeName || `Event ${op.recordType}`).replace(/_/g, ' ').toLowerCase(),
    method: who || null,
    category: (op.recordTypeCategory || 'OTHER').toLowerCase(),
    user,
    time: isoTime(op),
    record: op.recordNumber,
    type: op.recordType,
  };
};
