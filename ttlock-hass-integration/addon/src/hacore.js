'use strict';

// Links the add-on to Home Assistant without MQTT: the bundled TTLock (local)
// integration connects back to the add-on's /ha WebSocket.
//  - a token, kept in /data, which the integration must present
//  - the integration copied into Home Assistant's custom_components
//  - a Supervisor discovery message, so Home Assistant offers to set it up

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DOMAIN = 'ttlock_local';
const SOURCE_DIR = path.join(__dirname, '..', 'integration', DOMAIN);
const HA_CONFIG_DIR = process.env.HA_CONFIG_DIR || '/homeassistant';

class HACore {
  constructor() {
    this.token = null;
  }

  /** The integration's token, created on first start. */
  getToken(dataPath = '/data') {
    if (this.token) return this.token;
    const file = path.join(dataPath, 'ha_token');
    try {
      const saved = fs.readFileSync(file, 'utf8').trim();
      if (saved.length >= 32) this.token = saved;
    } catch (error) { /* first start */ }
    if (!this.token) {
      this.token = crypto.randomBytes(32).toString('hex');
      fs.writeFileSync(file, this.token, { mode: 0o600 });
    }
    return this.token;
  }

  /** Constant-time check of a presented token. */
  checkToken(presented) {
    if (!this.token || typeof presented !== 'string') return false;
    const a = Buffer.from(presented);
    const b = Buffer.from(this.token);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  }

  _version(dir) {
    try {
      return JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')).version || null;
    } catch (error) {
      return null;
    }
  }

  /**
   * Copy the bundled integration into Home Assistant's custom_components when it
   * is missing or a different version. Returns true when Home Assistant has to
   * restart to load it.
   */
  installIntegration() {
    if (!fs.existsSync(HA_CONFIG_DIR)) {
      console.log(`Home Assistant config folder ${HA_CONFIG_DIR} not mapped; install the TTLock (local) integration by hand`);
      return false;
    }
    const target = path.join(HA_CONFIG_DIR, 'custom_components', DOMAIN);
    const bundled = this._version(SOURCE_DIR);
    const installed = this._version(target);
    if (bundled && bundled === installed) return false;
    fs.rmSync(target, { recursive: true, force: true });
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.cpSync(SOURCE_DIR, target, { recursive: true, filter: (src) => !src.includes('__pycache__') });
    console.log(`TTLock (local) integration ${installed ? 'updated from ' + installed + ' to' : 'installed,'} ${bundled}; restart Home Assistant to load it`);
    return true;
  }

  async _supervisor(method, url, body) {
    const token = process.env.SUPERVISOR_TOKEN;
    if (!token) return null;
    const res = await fetch('http://supervisor' + url, {
      method,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!res.ok) throw new Error(`Supervisor ${method} ${url}: ${res.status} ${await res.text()}`);
    return res;
  }

  /** Tell Home Assistant to restart, via a notification (never restart it ourselves). */
  async notifyRestart() {
    try {
      await this._supervisor('POST', '/core/api/services/persistent_notification/create', {
        notification_id: 'ttlock_local_restart',
        title: 'TTLock',
        message: 'The TTLock (local) integration was installed or updated. Restart Home Assistant to load it; '
          + 'your locks will then be offered under Settings > Devices & services.',
      });
    } catch (error) {
      console.error('Could not post the restart notification:', error.message);
    }
  }

  /** Announce the add-on so Home Assistant offers to set the integration up. */
  async announce(port) {
    try {
      const res = await this._supervisor('POST', '/discovery', {
        service: DOMAIN,
        // host networking: Home Assistant reaches the add-on on the host's loopback
        config: { host: '127.0.0.1', port, token: this.token },
      });
      if (res) console.log('Announced to Home Assistant (discovery)');
      else console.log('Not running under the Supervisor; add TTLock (local) in Home Assistant by hand');
    } catch (error) {
      console.error('Discovery failed:', error.message);
    }
  }
}

module.exports = new HACore();
module.exports.DOMAIN = DOMAIN;
