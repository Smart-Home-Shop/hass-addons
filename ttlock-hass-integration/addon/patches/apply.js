'use strict';
// Build-time fixes for ttlock-sdk-js 0.3.14 (unmaintained upstream).
// Run after `npm install`. Every replacement must match exactly once, or the
// build fails: a silent no-op would bring the old behaviour back unnoticed.
//
// 1. A reply with a bad checksum is accepted when its content proves it is
//    genuine: it decrypts (AES-128-CBC, valid padding) with the request's key
//    and echoes the request's command type. Some locks (e.g. S31, firmware
//    6.4.11) put a stale checksum on error replies. A corrupted reply passes
//    both checks with a chance of roughly 1 in 65,000.
// 2. A reply whose bad checksum fails that check is retried once (not twice:
//    repeated resends make some locks drop the connection), then rejected.
//    Upstream's "same bad checksum every time" acceptance is kept only for
//    old-protocol locks, whose replies can't be checked this way.
// 3. A lock that answers the sound-setting query with an error is treated as
//    not supporting it. Remembered in lockData, so it is never asked again.
// 4. Adding a PIN with a start and end date crashed ("offset out of range"):
//    the buffer had room for the start date only, but both dates are written.
//    (Permanent PINs had the opposite: room for two, one written, so they
//    worked.) Now there is always room for both.
// 5. Every connect re-read the lock's name, maker, model, hardware and
//    firmware strings (7 GATT reads, about 0.7 s through a gateway). They
//    don't change while the lock is paired, so they are read once per add-on
//    start and skipped after that.
// 6. When the lock refuses lock/unlock, keep its error code (the first data
//    byte of the reply; e.g. 30 = double-locked, 28 = frozen) on the lock as
//    lastCommandError, so the add-on can say why instead of guessing.
// 7. Reading passage mode hung the add-on when the lock held two or more
//    entries: the parse loop had an empty body ("while (i < n);"). Every
//    7-byte entry is now read.
// 8. The keypad's "show PIN" setting could not be read when it was off: the
//    value 0 was treated as "no value".
// 9. Reading the PIN, card or fingerprint list returned an empty or partial
//    list when the read failed (connection dropped, admin login failed), and
//    the add-on then showed it as the lock's real contents. A failed read now
//    throws. Only an explicit refusal from the lock, before any entry was
//    read, still counts as "none".
// 0. THE CHECKSUM TABLE. TTLock's table (in the app's native libLockCore.so,
//    and in the locks) differs from the textbook Dallas/Maxim CRC-8 table in
//    one entry: index 33 is 7, not 125. Upstream uses the textbook table, so
//    about one frame in nine (any whose running checksum passes through 33)
//    was sent with a checksum the lock rejects (its error 1), and one reply in
//    nine looked corrupt. This was behind random failures of unlock, PIN adds
//    and list reads, and behind the "stale checksum" that 1 and 2 work around.
// 10. When the lock refuses a PIN change, keep its error code (e.g. 20 = PIN
//    already exists, 22 = memory full) as lastCommandError.

const fs = require('fs');
const path = require('path');

const EXPECTED_VERSION = '0.3.14';
const root = path.dirname(require.resolve('ttlock-sdk-js/package.json', { paths: [path.join(__dirname, '..')] }));
const version = require(path.join(root, 'package.json')).version;
if (version !== EXPECTED_VERSION) {
  console.error(`ttlock-sdk-js patch: expected version ${EXPECTED_VERSION}, found ${version}. Review addon/patches/apply.js.`);
  process.exit(1);
}

function patch(rel, edits) {
  const file = path.join(root, rel);
  let src = fs.readFileSync(file, 'utf8');
  for (const [name, from, to, expected = 1] of edits) {
    const count = src.split(from).length - 1;
    if (count !== expected) {
      console.error(`ttlock-sdk-js patch "${name}": expected ${expected} match(es) in ${rel}, found ${count}`);
      process.exit(1);
    }
    src = src.split(from).join(to);
  }
  fs.writeFileSync(file, src);
  console.log(`ttlock-sdk-js patched: ${rel} (${edits.map((e) => e[0]).join(', ')})`);
}

// --- 0: TTLock's checksum table ------------------------------------------------
patch('dist/util/dscrc_table.js', [
  ['ttlock-crc-table-entry-33',
    `    35, 125, 159, 193, 66, 28, 254, 160,`,
    `    35, 7 /* PATCH(addon): TTLock's table has 7 here, not 125 */, 159, 193, 66, 28, 254, 160,`],
]);

// --- 1 + 2: checksum handling in the command/response loop ------------------
patch('dist/device/TTBluetoothDevice.js', [
  ['verify-bad-crc-helper',
    `const CRLF = "0d0a";`,
    `const CRLF = "0d0a";
const crypto_crcfix = require("crypto");
/**
 * PATCH(addon): decide whether a reply with a bad checksum is genuine.
 * True when it decrypts with the request's AES key (CBC, valid PKCS#7 padding)
 * and its first decrypted byte is the request's command type.
 */
function crcfixVerifyReply(response, request) {
    try {
        const key = request.aesKey;
        const data = response.data;
        if (!Buffer.isBuffer(key) || key.length != 16 || !Buffer.isBuffer(data)) return false;
        if (data.length == 0 || data.length % 16 != 0) return false;
        // the lock replies with its own organisation ids, so only the protocol must match
        if (response.protocol_type != request.protocol_type) return false;
        const decipher = crypto_crcfix.createDecipheriv("aes-128-cbc", key, key);
        const plain = Buffer.concat([decipher.update(data), decipher.final()]);
        return plain.length >= 2 && plain.readUInt8(0) == request.getCommandType();
    }
    catch (error) {
        return false;
    }
}
exports.crcfixVerifyReply = crcfixVerifyReply;
/** PATCH(addon): can this request's reply be verified? (new-protocol locks with an AES key) */
function crcfixCanVerify(request) {
    return Buffer.isBuffer(request.aesKey) && request.aesKey.length == 16
        && (request.protocol_type >= 5 || request.protocol_type == 0);
}`],
  ['strict-when-verifiable',
    `                        if (!response.isCrcOk() && !ignoreCrc) {
                            // check if all CRCs match and auto-ignore bad CRC
                            if (crcs.length > 1) {`,
    `                        if (!response.isCrcOk() && !ignoreCrc) {
                            // PATCH(addon): a reply that could be verified and was not is corrupt
                            if (crcfixCanVerify(command)) {
                                throw new Error("Malformed response, bad CRC");
                            }
                            // check if all CRCs match and auto-ignore bad CRC
                            if (crcs.length > 1) {`],
  ['accept-verified-bad-crc',
    `                            if (typeof response != "undefined") {
                                crcs.push(response.getCrc());
                            }`,
    `                            if (typeof response != "undefined") {
                                crcs.push(response.getCrc());
                                // PATCH(addon): accept a bad checksum when the content checks out
                                if (!response.isCrcOk() && !ignoreCrc && crcfixVerifyReply(response, command)) {
                                    console.log("Bad checksum on reply, accepted: it decrypts and matches the command sent");
                                    response.crcok = true;
                                }
                            }`],
  ['retry-once-on-bad-crc',
    `} while (typeof response == "undefined" || (!response.isCrcOk() && !ignoreCrc && retry <= 2));`,
    `} while (typeof response == "undefined" || (!response.isCrcOk() && !ignoreCrc && retry <= 1));`],
]);

// --- 3: locks that refuse the sound-setting query ----------------------------
patch('dist/api/Commands/ManageKeyboardPasswordCommand.js', [
  ['timed-pin-buffer',
    `            if (this.type == KeyboardPwdType_1.KeyboardPwdType.PWD_TYPE_PERMANENT) {
                data = Buffer.alloc(1 + 1 + 1 + this.passCode.length + 5 + 5);
            }
            else {
                data = Buffer.alloc(1 + 1 + 1 + this.passCode.length + 5);
            }`,
    `            // patched: start and end date are both written for timed PINs
            data = Buffer.alloc(1 + 1 + 1 + this.passCode.length + 5 + 5);`],
]);

patch('dist/device/TTLockApi.js', [
  ['restore-audio-unsupported',
    `        if (typeof data.operationLog != "undefined") {
            this.operationLog = data.operationLog;
        }`,
    `        if (typeof data.operationLog != "undefined") {
            this.operationLog = data.operationLog;
        }
        // PATCH(addon): remembered from an earlier connection
        if (data.audioUnsupported === true) {
            this.audioUnsupported = true;
        }`],
  ['hide-audio-feature',
    `            return cmd.getFeaturesList();`,
    `            const features = cmd.getFeaturesList();
            // PATCH(addon): the lock advertised a sound setting it refuses to report
            if (this.audioUnsupported && features && typeof features.delete == "function") {
                features.delete(FeatureValue_1.FeatureValue.AUDIO_MANAGEMENT);
            }
            return features;`],
  ['audio-query-refused',
    `            if (cmd.getResponse() != CommandResponse_1.CommandResponse.SUCCESS) {
                throw new Error("Failed to set audio mode");
            }`,
    `            if (cmd.getResponse() != CommandResponse_1.CommandResponse.SUCCESS) {
                if (typeof newValue == "undefined") {
                    // PATCH(addon): an explicit refusal to report the sound setting
                    // means the lock doesn't really support it; stop asking.
                    console.log("Lock does not report its sound setting; treating it as unsupported");
                    this.audioUnsupported = true;
                    if (this.featureList && typeof this.featureList.delete == "function") {
                        this.featureList.delete(FeatureValue_1.FeatureValue.AUDIO_MANAGEMENT);
                    }
                    this.lockSound = AudioManage_1.AudioManage.UNKNOWN;
                    this.emit("dataUpdated", this);
                    return AudioManage_1.AudioManage.UNKNOWN;
                }
                throw new Error("Failed to set audio mode");
            }`],
]);

patch('dist/device/TTLock.js', [
  ['persist-audio-unsupported',
    `                privateData: privateData,
                operationLog: this.operationLog
            };`,
    `                privateData: privateData,
                operationLog: this.operationLog
            };
            // PATCH(addon)
            if (this.audioUnsupported) {
                Reflect.set(data, "audioUnsupported", true);
            }`],
]);

patch('dist/device/TTBluetoothDevice.js', [
  ['basic-info-once',
    `            // update some basic information
            let service;
            if (this.device.services.has("1800")) {`,
    `            // update some basic information
            let service;
            // PATCH(addon): read these once; they don't change.
            if (this.basicInfoRead) {
                return;
            }
            if (this.device.services.has("1800")) {`],
  ['basic-info-once-mark',
    `                    this.putCharacteristicValue(service, "2a26", "firmware");
                }
            }`,
    `                    this.putCharacteristicValue(service, "2a26", "firmware");
                }
            }
            // PATCH(addon): only after the reads completed
            this.basicInfoRead = this.device.connected === true;`],
]);

// --- 6: the lock's reason for refusing lock/unlock -------------------------
patch('dist/device/TTLockApi.js', [
  // lockCommand reuses unlockCommand's message, hence two matches
  ['refusal-code',
    `throw new Error("Failed unlock response");`,
    `throw Object.assign(new Error("Failed unlock response"), {
                    // PATCH(addon): the lock's error code
                    lockError: cmd.commandData && cmd.commandData.length ? cmd.commandData.readUInt8(0) : undefined
                });`, 2],
]);
patch('dist/device/TTLock.js', [
  ['refusal-code-lock',
    `            console.error("Error locking the lock", error);`,
    `            console.error("Error locking the lock", error);
            this.lastCommandError = error && error.lockError; // PATCH(addon)`],
  ['refusal-code-unlock',
    `            console.error("Error unlocking the lock", error);`,
    `            console.error("Error unlocking the lock", error);
            this.lastCommandError = error && error.lockError; // PATCH(addon)`],
]);

// --- 7: passage mode entries ----------------------------------------------
patch('dist/api/Commands/PassageModeCommand.js', [
  ['passage-parse-loop',
    `                if (this.commandData.length >= 10) {
                    {
                        this.dataOut.push({`,
    `                // PATCH(addon): read every 7-byte entry (upstream looped forever on more than one)
                while (index + 7 <= this.commandData.length) {
                    {
                        this.dataOut.push({`],
  ['passage-parse-loop-end',
    `                        index += 7;
                    }
                    while (index < this.commandData.length)
                        ;
                }`,
    `                        index += 7;
                    }
                }`],
]);

// --- 8: "show PIN" value 0 --------------------------------------------------
patch('dist/api/Commands/ScreenPasscodeManageCommand.js', [
  ['screen-passcode-zero',
    `    getValue() {
        if (this.opValue) {`,
    `    getValue() {
        if (typeof this.opValue != "undefined") { // PATCH(addon): 0 is a value`],
]);
patch('dist/device/TTLockApi.js', [
  ['screen-passcode-zero-api',
    `                const value = cmd.getValue();
                if (value) {
                    return value;
                }
                else {
                    throw new Error("Unable to get screenPasscode value");`,
    `                const value = cmd.getValue();
                if (typeof value != "undefined") { // PATCH(addon): 0 is a value
                    return value;
                }
                else {
                    throw new Error("Unable to get screenPasscode value");`],
]);

// --- 9 + 10: list reads that fail must not look like empty lists --------------
const LOCK_ERROR = `{
                    // PATCH(addon): the lock's error code
                    lockError: cmd.commandData && cmd.commandData.length ? cmd.commandData.readUInt8(0) : undefined
                }`;
patch('dist/device/TTLockApi.js', [
  ...['Failed create passcode response', 'Failed update passcode response', 'Failed delete passcode response',
    'Failed clear passcodes response', 'Failed get passCodes response', 'Failed get IC response', 'Failed get FR response',
  ].map((m) => ['lock-error: ' + m, `throw new Error("${m}");`, `throw Object.assign(new Error("${m}"), ${LOCK_ERROR});`]),
]);
const listEdits = [];
for (const [log, what] of [['passCodes', 'passCodes'], ['IC Cards', 'IC Cards'], ['Fingerprints', 'Fingerprints']]) {
  listEdits.push(['list-login: ' + what,
    `            if (await this.macro_adminLogin()) {
                let sequence = 0;
                do {
                    console.log("========= get ${log}", sequence);`,
    `            // PATCH(addon): no login means no list, not an empty list
            if (!(await this.macro_adminLogin())) {
                throw new Error("Admin login failed");
            }
            {
                let sequence = 0;
                do {
                    console.log("========= get ${log}", sequence);`]);
  listEdits.push(['list-rethrow: ' + what,
    `            console.error("Error while getting ${log}", error);
        }
        return data;`,
    `            console.error("Error while getting ${log}", error);
            // PATCH(addon): a failed read is a failure. Only the lock itself
            // saying no, before any entry arrived, is taken as "none".
            if (!(error && typeof error.lockError == "number" && data.length == 0)) {
                throw error;
            }
        }
        return data;`]);
}
for (const what of ['adding passcode', 'updating passcode', 'deleting passcode', 'clearing passcodes']) {
  listEdits.push(['pin-error: ' + what,
    `            console.error("Error while ${what}", error);`,
    `            console.error("Error while ${what}", error);
            this.lastCommandError = error && error.lockError; // PATCH(addon)`]);
}
patch('dist/device/TTLock.js', listEdits);

console.log('ttlock-sdk-js: all patches applied');
