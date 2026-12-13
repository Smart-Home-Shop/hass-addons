// Negative tests for the gateway's OTA endpoint: wrong key, reused challenge, corrupt image.
import CryptoJS from "crypto-js";
import fs from "fs";
const [host, key, bin] = process.argv.slice(2);
const auth = (k, ch) => CryptoJS.AES.encrypt("admin:admin", CryptoJS.enc.Hex.parse(k), { iv: CryptoJS.enc.Hex.parse(ch), mode: CryptoJS.mode.CBC, padding: CryptoJS.pad.ZeroPadding }).toString(CryptoJS.format.Hex);
const challenge = async () => (await (await fetch(`http://${host}/api/ota/challenge`)).json()).challenge;
const post = async (body, headers) => { const r = await fetch(`http://${host}/api/ota`, { method: "POST", body, headers: { "Content-Type": "application/octet-stream", ...headers } }); return `${r.status} ${await r.text()}`; };
const img = fs.readFileSync(bin);
let ch = await challenge();
console.log("wrong key:      ", await post(img.subarray(0, 4096), { "X-Auth": auth("00".repeat(16), ch) }));
console.log("reused/expired: ", await post(img.subarray(0, 4096), { "X-Auth": auth(key, ch) }));
ch = await challenge();
const bad = Buffer.from(img); bad[bad.length >> 1] ^= 0xff;  // flip one byte mid-image
console.log("corrupt image:  ", await post(bad, { "X-Auth": auth(key, ch) }));
ch = await challenge();
console.log("wrong MD5:      ", await post(img, { "X-Auth": auth(key, ch), "X-MD5": "0".repeat(32) }));
