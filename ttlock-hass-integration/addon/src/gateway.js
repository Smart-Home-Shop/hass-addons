'use strict';

// Gateway settings, discovery, connection test and health, plus add-on restart.
//
// Settings saved from the web UI (/data/gateway.json) take precedence over the
// Supervisor options, so the gateway can be set up without the config editor.

const fs = require('fs').promises;
const WebSocket = require('ws');
const CryptoJS = require('crypto-js');

const DEFAULTS = Object.freeze({
  gateway: 'none',
  gateway_host: '',
  gateway_port: 8080,
  gateway_key: '',
  gateway_user: 'admin',
  gateway_pass: 'admin',
});

class Gateway {
  constructor() {
    this.dataPath = '/data';
    this.addonOptions = { ...DEFAULTS };
    this.uiSettings = null;
    this.health = { checked: 0, reachable: null };
    this.healthTimer = undefined;
  }

  /**
   * @param {string} dataPath
   * @param {Object} addonOptions options from the Supervisor (environment)
   */
  async init(dataPath, addonOptions) {
    this.dataPath = dataPath;
    this.addonOptions = this._normalise(addonOptions);
    try {
      const txt = await fs.readFile(this.dataPath + '/gateway.json', 'utf8');
      this.uiSettings = this._normalise(JSON.parse(txt));
    } catch (error) {
      this.uiSettings = null; // never saved from the UI
    }
  }

  _normalise(o) {
    const s = { ...DEFAULTS };
    if (!o) return s;
    for (const k of Object.keys(DEFAULTS)) {
      if (typeof o[k] != 'undefined' && o[k] !== null && o[k] !== '' && o[k] !== 'null') s[k] = o[k];
    }
    s.gateway = s.gateway === 'noble' ? 'noble' : 'none';
    s.gateway_port = parseInt(s.gateway_port) || DEFAULTS.gateway_port;
    s.gateway_host = String(s.gateway_host).trim();
    s.gateway_key = String(s.gateway_key).trim().toLowerCase();
    return s;
  }

  /** Settings in effect, and where they came from. */
  getSettings() {
    return {
      ...(this.uiSettings || this.addonOptions),
      source: this.uiSettings ? 'ui' : 'addon',
    };
  }

  async saveSettings(settings) {
    const s = this._normalise(settings);
    const err = Gateway.validate(s);
    if (err) throw new Error(err);
    await fs.writeFile(this.dataPath + '/gateway.json', JSON.stringify(s, null, 2));
    this.uiSettings = s;
    return s;
  }

  static validate(s) {
    if (s.gateway !== 'noble') return null;
    if (!s.gateway_host) return 'Enter the gateway address';
    if (!/^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$/.test(s.gateway_host)) {
      return 'Enter just the IP address or hostname, without a port, "http://" or spaces';
    }
    if (!/^[0-9a-f]{32}$/.test(s.gateway_key)) return 'The key must be 32 hexadecimal characters';
    if (!(s.gateway_port > 0 && s.gateway_port < 65536)) return 'Invalid port';
    return null;
  }

  /**
   * Log in to a gateway exactly as ttlock-sdk-js does, without scanning.
   * @returns {Promise<{ok: boolean, error?: string}>}
   */
  test(settings) {
    const s = this._normalise({ ...settings, gateway: 'noble' });
    const err = Gateway.validate(s);
    if (err) return Promise.resolve({ ok: false, error: err });

    return new Promise((resolve) => {
      let done = false, triedAuth = false;
      const finish = (result) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        try { ws.terminate(); } catch (e) { /* closed already */ }
        resolve(result);
      };
      const timer = setTimeout(() => finish({ ok: false, error: 'No answer from the gateway (timed out)' }), 6000);
      let ws;
      try {
        ws = new WebSocket(`ws://${s.gateway_host}:${s.gateway_port}/noble`, { handshakeTimeout: 5000 });
      } catch (e) {
        return finish({ ok: false, error: e.message });
      }
      ws.on('error', (e) => finish({ ok: false, error: `Cannot reach ${s.gateway_host}:${s.gateway_port} (${e.code || e.message})` }));
      ws.on('close', () => finish({ ok: false, error: 'The gateway closed the connection' }));
      ws.on('message', (raw) => {
        let m;
        try { m = JSON.parse(raw.toString()); } catch (e) { return; }
        if (m.type === 'auth' && typeof m.challenge == 'string' && m.challenge.length == 32) {
          if (triedAuth) return finish({ ok: false, error: 'The gateway rejected the key, user or password' });
          triedAuth = true;
          const response = CryptoJS.AES.encrypt(`${s.gateway_user}:${s.gateway_pass}`, CryptoJS.enc.Hex.parse(s.gateway_key), {
            iv: CryptoJS.enc.Hex.parse(m.challenge), mode: CryptoJS.mode.CBC, padding: CryptoJS.pad.ZeroPadding,
          });
          ws.send(JSON.stringify({ action: 'auth', response: response.toString(CryptoJS.format.Hex) }));
        } else if (m.type === 'stateChange') {
          finish({ ok: true, state: m.state });
        }
      });
    });
  }

  /**
   * Find gateways on the local network over mDNS (_ws._tcp with path=/noble).
   * @returns {Promise<Array<{name: string, host: string, port: number}>>}
   */
  discover(timeoutMs = 3000) {
    return new Promise((resolve) => {
      let mdns;
      try {
        mdns = require('multicast-dns')();
      } catch (error) {
        console.error('mDNS unavailable', error);
        return resolve([]);
      }
      let finished = false;
      const end = (found) => {
        if (finished) return;
        finished = true;
        try { mdns.destroy(); } catch (error) { /* already closed */ }
        resolve(found);
      };
      // port 5353 may be taken (avahi, HA zeroconf): give up quietly
      mdns.on('error', (error) => { console.error('mDNS error', error.message); end([]); });
      mdns.on('warning', (error) => console.error('mDNS warning', error.message));
      const services = new Map(); // instance name -> {target, port, noble}
      const addresses = new Map(); // host name -> ipv4

      mdns.on('response', (res) => {
        for (const a of [...res.answers, ...(res.additionals || [])]) {
          if (a.type === 'PTR' && a.name === '_ws._tcp.local') {
            if (!services.has(a.data)) services.set(a.data, {});
          } else if (a.type === 'SRV' && a.name.endsWith('._ws._tcp.local')) {
            const e = services.get(a.name) || {};
            e.target = a.data.target;
            e.port = a.data.port;
            services.set(a.name, e);
          } else if (a.type === 'TXT' && a.name.endsWith('._ws._tcp.local')) {
            const e = services.get(a.name) || {};
            const txt = (Array.isArray(a.data) ? a.data : [a.data]).map((b) => b.toString());
            e.noble = txt.includes('path=/noble');
            services.set(a.name, e);
          } else if (a.type === 'A') {
            addresses.set(a.name, a.data);
          }
        }
      });
      const ask = () => { if (!finished) mdns.query({ questions: [{ name: '_ws._tcp.local', type: 'PTR' }] }); };
      ask();
      setTimeout(ask, 1000);

      setTimeout(() => {
        const found = [];
        for (const [instance, e] of services) {
          if (!e.target || !e.port) continue;
          if (e.noble === false) continue;
          found.push({
            name: instance.replace('._ws._tcp.local', ''),
            host: addresses.get(e.target) || e.target,
            port: e.port,
          });
        }
        end(found);
      }, timeoutMs);
    });
  }

  /**
   * Poll the gateway's HTTP status page, if it has one (the ESP32-S3 firmware
   * serves /api/status on port 80). Gateways without one are checked with a
   * plain TCP connection to the websocket port, and report no details.
   */
  startHealthChecks(onChange) {
    this.onHealthChange = onChange;
    this.healthTimer = setInterval(() => this.checkHealth(), 10000);
    return this.checkHealth();
  }

  async checkHealth() {
    const onChange = this.onHealthChange;
    const check = async () => {
      const s = this.getSettings();
      if (s.gateway !== 'noble' || !s.gateway_host) return;
      let next;
      try {
        const res = await fetch(`http://${s.gateway_host}/api/status`, { signal: AbortSignal.timeout(3000) });
        if (!res.ok) throw new Error('no status page');
        const st = await res.json();
        next = {
          checked: Date.now(),
          reachable: true,
          name: st.name,
          version: st.version,
          board: st.board,
          ota: st.ota === true, // firmware 0.3.0+: HTTP updates with the gateway login
          network: st.net ? st.net.active : undefined,
          uptime: st.uptime,
          clients: Array.isArray(st.clients) ? st.clients.filter((c) => c.authenticated).length : undefined,
          nearby: Array.isArray(st.locks) ? st.locks.map((l) => ({ address: (l.address || '').toUpperCase(), name: l.name, rssi: l.rssi, pairable: l.pairable })) : [],
        };
      } catch (error) {
        const tcp = await Gateway.tcpProbe(s.gateway_host, s.gateway_port);
        next = tcp === true
          ? { checked: Date.now(), reachable: true, details: false }
          : { checked: Date.now(), reachable: false, error: tcp };
      }
      const changed = JSON.stringify({ ...next, checked: 0, uptime: 0 }) !== JSON.stringify({ ...this.health, checked: 0, uptime: 0 });
      this.health = next;
      if (changed && onChange) onChange(this.health);
    };
    return check();
  }

  /** @returns {Promise<true|string>} true, or why the port can't be reached */
  static tcpProbe(host, port) {
    return new Promise((resolve) => {
      const sock = require('net').connect({ host, port, timeout: 3000 });
      const done = (r) => { sock.destroy(); resolve(r); };
      sock.on('connect', () => done(true));
      sock.on('timeout', () => done('timed out'));
      sock.on('error', (e) => done(e.code || e.message));
    });
  }

  /** The firmware bundled with the add-on (addon/firmware/manifest.json), by board ID. */
  async firmwareManifest() {
    try {
      return JSON.parse(await fs.readFile(__dirname + '/../firmware/manifest.json', 'utf8')).images || {};
    } catch (error) {
      return {};
    }
  }

  /**
   * What the add-on can offer the configured gateway.
   * @returns {Promise<{current?: string, board?: string, available?: string, canUpdate: boolean, reason?: string}>}
   */
  async firmwareStatus() {
    // never decide from a stale or failed reading (e.g. just after a restart)
    const old = this.health || {};
    if (!old.reachable || old.details === false || Date.now() - (old.checked || 0) > 15000) await this.checkHealth();
    const h = this.health || {};
    const images = await this.firmwareManifest();
    const out = { current: h.version, board: h.board, canUpdate: false };
    if (!h.reachable || h.details === false) return { ...out, reason: 'The gateway has no status page, so its firmware is unknown' };
    const img = h.board && images[h.board];
    if (img) out.available = img.version;
    if (!h.board) return { ...out, reason: 'This firmware is too old to update over the network. Flash it once over USB.' };
    if (!img) return { ...out, reason: `No firmware is bundled for board "${h.board}"` };
    if (!h.ota) return { ...out, reason: 'Network updates are not enabled on this gateway' };
    out.canUpdate = Gateway.compareVersions(img.version, h.version || '0') !== 0;
    out.newer = Gateway.compareVersions(img.version, h.version || '0') > 0;
    return out;
  }

  static compareVersions(a, b) {
    const pa = String(a).split('.').map((n) => parseInt(n) || 0), pb = String(b).split('.').map((n) => parseInt(n) || 0);
    for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
      if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0) ? 1 : -1;
    }
    return 0;
  }

  /**
   * Send the bundled firmware to the gateway and wait for it to come back on
   * the new version. The gateway checks the login and the MD5, writes the image
   * to its spare slot, verifies it and only then reboots into it.
   * @param {(p: {stage: string, percent?: number}) => void} onProgress
   */
  async updateFirmware(onProgress = () => {}) {
    const s = this.getSettings();
    const status = await this.firmwareStatus();
    if (!status.canUpdate) throw new Error(status.reason || 'Nothing to update');
    const img = (await this.firmwareManifest())[status.board];
    const data = await fs.readFile(__dirname + '/../firmware/' + img.file);
    if (data.length !== img.size) throw new Error('The bundled firmware file is damaged');

    const base = `http://${s.gateway_host}`;
    for (let attempt = 1; ; attempt++) {
      try {
        await this._upload(base, s, img, data, onProgress);
        break;
      } catch (error) {
        // the gateway refused (bad login, image rejected): retrying won't help
        if (error.refused || attempt >= 2) throw error;
        console.log(`Firmware upload failed (${error.message}); the gateway keeps its firmware. Retrying.`);
        onProgress({ stage: 'Retrying' });
        await new Promise((r) => setTimeout(r, 3000));
      }
    }

    onProgress({ stage: 'Restarting' });
    const deadline = Date.now() + 90000;
    await new Promise((r) => setTimeout(r, 4000));
    while (Date.now() < deadline) {
      try {
        const st = await (await fetch(`${base}/api/status`, { signal: AbortSignal.timeout(3000) })).json();
        if (st.version === img.version) {
          await this.checkHealth();
          return { ok: true, version: st.version };
        }
      } catch (error) { /* still rebooting */ }
      await new Promise((r) => setTimeout(r, 2000));
    }
    throw new Error('The gateway did not come back on the new firmware within 90 seconds');
  }

  /** One upload attempt: fresh challenge, stream the image, wait for the verdict. */
  async _upload(base, s, img, data, onProgress) {
    onProgress({ stage: 'Authorising' });
    const ch = await (await fetch(`${base}/api/ota/challenge`, { signal: AbortSignal.timeout(5000) })).json();
    const auth = CryptoJS.AES.encrypt(`${s.gateway_user}:${s.gateway_pass}`, CryptoJS.enc.Hex.parse(s.gateway_key), {
      iv: CryptoJS.enc.Hex.parse(ch.challenge), mode: CryptoJS.mode.CBC, padding: CryptoJS.pad.ZeroPadding,
    }).toString(CryptoJS.format.Hex);

    // stream the image so progress can be reported
    await new Promise((resolve, reject) => {
      const req = require('http').request(`${base}/api/ota`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream', 'Content-Length': data.length, 'X-Auth': auth, 'X-MD5': img.md5 },
        timeout: 30000, // idle: data should flow continuously, so a stall fails fast
      }, (res) => {
        let body = '';
        res.on('data', (c) => body += c);
        res.on('end', () => {
          let j = {};
          try { j = JSON.parse(body); } catch (e) { /* not JSON */ }
          if (res.statusCode === 200) return resolve();
          const e = new Error(j.error ? `The gateway refused the update: ${j.error}` : `The gateway answered ${res.statusCode}`);
          e.refused = res.statusCode >= 400 && res.statusCode < 600 && !!j.error;
          reject(e);
        });
      });
      req.on('timeout', () => req.destroy(new Error('the upload stalled')));
      req.on('error', reject);
      const CHUNK = 16384;
      let sent = 0;
      const pump = () => {
        while (sent < data.length) {
          const part = data.subarray(sent, sent + CHUNK);
          sent += part.length;
          onProgress({ stage: 'Uploading', percent: Math.round(sent * 100 / data.length) });
          if (!req.write(part)) return req.once('drain', pump);
        }
        onProgress({ stage: 'Verifying' });
        req.end();
      };
      pump();
    });
  }

  getHealth() {
    return this.health;
  }

  /** Ask the Supervisor to restart this add-on (applies new gateway settings). */
  async restartAddon() {
    const token = process.env.SUPERVISOR_TOKEN;
    if (!token) {
      console.log('No SUPERVISOR_TOKEN (not running under Home Assistant); exiting instead');
      setTimeout(() => process.exit(0), 300);
      return true;
    }
    const res = await fetch('http://supervisor/addons/self/restart', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) throw new Error(`Supervisor refused the restart (${res.status})`);
    return true;
  }
}

module.exports = new Gateway();
module.exports.DEFAULTS = DEFAULTS;
