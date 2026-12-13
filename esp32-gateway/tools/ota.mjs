// Push a firmware image to the gateway over the network (same protocol as the add-on).
//   node ota.mjs <host> <key> <firmware.bin> [user] [pass]
import fs from "fs"; import http from "http"; import crypto from "crypto"; import CryptoJS from "crypto-js";
const [host, key, file, user = "admin", pass = "admin"] = process.argv.slice(2);
const data = fs.readFileSync(file);
const md5 = crypto.createHash("md5").update(data).digest("hex");
const ch = await (await fetch(`http://${host}/api/ota/challenge`)).json();
const auth = CryptoJS.AES.encrypt(`${user}:${pass}`, CryptoJS.enc.Hex.parse(key), { iv: CryptoJS.enc.Hex.parse(ch.challenge), mode: CryptoJS.mode.CBC, padding: CryptoJS.pad.ZeroPadding }).toString(CryptoJS.format.Hex);
const req = http.request(`http://${host}/api/ota`, { method: "POST", timeout: 30000,
  headers: { "Content-Type": "application/octet-stream", "Content-Length": data.length, "X-Auth": auth, "X-MD5": md5 } }, (res) => {
  let b = ""; res.on("data", (c) => b += c); res.on("end", () => { console.log(res.statusCode, b); process.exit(res.statusCode === 200 ? 0 : 1); });
});
req.on("timeout", () => req.destroy(new Error("stalled"))); req.on("error", (e) => { console.error(e.message); process.exit(1); });
req.end(data);
