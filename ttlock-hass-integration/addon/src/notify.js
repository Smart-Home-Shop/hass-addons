'use strict';

// Lock events sent to a Home Assistant notification target chosen in the web
// UI (Notifications). The target is one of:
//  - a notify entity (notify.xyz that has a state): notify.send_message
//  - any other action, "domain.name" (notify.mobile_app_x, notify.telegram,
//    script.door_alert, ...): called with {title, message}
// Nothing here knows about Telegram or any other service: Home Assistant does
// the delivery.

const store = require('./store');

const TARGET = /^[a-z0-9_]+\.[a-z0-9_]+$/;
/** events older than this when read are not announced one by one */
const RECENT_MS = 30 * 60 * 1000;
/** at most this many single messages per read; the rest go in one summary */
const MAX_SINGLE = 5;

async function ha(method, path, body) {
  const token = process.env.SUPERVISOR_TOKEN;
  if (!token) throw new Error('Not running under the Home Assistant Supervisor');
  const res = await fetch('http://supervisor/core/api' + path, {
    method,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  return res;
}

/** Notification targets Home Assistant offers: [{id, name}]. */
async function listTargets() {
  const out = new Map();
  try {
    const res = await ha('GET', '/states');
    if (res.ok) {
      for (const s of await res.json()) {
        if (typeof s.entity_id == 'string' && s.entity_id.startsWith('notify.')) {
          out.set(s.entity_id, (s.attributes && s.attributes.friendly_name) || s.entity_id);
        }
      }
    }
  } catch (error) { /* list what we can */ }
  try {
    const res = await ha('GET', '/services');
    if (res.ok) {
      for (const d of await res.json()) {
        if (d.domain !== 'notify') continue;
        for (const [name, info] of Object.entries(d.services || {})) {
          if (name === 'send_message') continue; // needs an entity: those are listed above
          const id = 'notify.' + name;
          if (!out.has(id)) out.set(id, (info && info.name) || id);
        }
      }
    }
  } catch (error) { /* list what we can */ }
  return [...out].map(([id, name]) => ({ id, name })).sort((a, b) => a.id.localeCompare(b.id));
}

function validate(target) {
  if (typeof target != 'string' || !TARGET.test(target)) {
    throw new Error('The target looks like notify.name (a notify entity or action in Home Assistant)');
  }
}

/** Send one message to a target. Throws with Home Assistant's reason when it is refused. */
async function send(target, title, message) {
  validate(target);
  const [domain, name] = target.split('.');
  let res;
  if (domain === 'notify' && (await ha('GET', '/states/' + target)).ok) {
    res = await ha('POST', '/services/notify/send_message', { entity_id: target, title, message });
  } else {
    res = await ha('POST', `/services/${domain}/${name}`, { title, message });
  }
  if (!res.ok) {
    const text = (await res.text()).slice(0, 200);
    throw new Error(res.status === 400 || res.status === 404
      ? `Home Assistant has no working "${target}" (${res.status}${text ? ': ' + text : ''})`
      : `Home Assistant refused the notification (${res.status}${text ? ': ' + text : ''})`);
  }
}

function clock(iso) {
  return iso ? iso.slice(11, 16) : '';
}

function line(event) {
  return event.text + (event.user ? ` (${event.user})` : '');
}

// Refused attempts the SDK files under "other": wrong, expired and blocked PINs.
const REFUSED = [7, 11, 13];

/** Which of the events to announce, given the settings. */
function wanted(events, settings) {
  return events.filter((e) => {
    const group = REFUSED.includes(e.type) ? 'failed' : e.category;
    return settings.events[group] === true;
  });
}

/**
 * The messages for a batch of newly read events: one each for recent events,
 * and one summary for the rest (a backlog read after the lock or gateway was
 * out of reach must not arrive as dozens of messages).
 * @returns {string[]}
 */
function compose(events, now = Date.now()) {
  const recent = [];
  const older = [];
  for (const e of events) {
    const at = e.time ? new Date(e.time).getTime() : NaN;
    (now - at <= RECENT_MS ? recent : older).push(e);
  }
  // keep the newest as single messages
  const single = recent.slice(-MAX_SINGLE);
  const summarised = older.concat(recent.slice(0, recent.length - single.length));
  const messages = [];
  if (summarised.length) {
    const last = summarised[summarised.length - 1];
    const when = last.time ? ` at ${clock(last.time)} on ${last.time.slice(0, 10)}` : '';
    messages.push(summarised.length == 1
      ? `Earlier: ${line(last)}${when}`
      : `${summarised.length} earlier events. Latest: ${line(last)}${when}`);
  }
  for (const e of single) messages.push(e.time ? `${line(e)} at ${clock(e.time)}` : line(e));
  return messages;
}

/** Announce a lock's newly read events, if a target is set. Never throws. */
async function lockEvents(lockName, events) {
  const settings = store.getNotify();
  if (!settings.target) return;
  const messages = compose(wanted(events, settings));
  for (const message of messages) {
    try {
      await send(settings.target, lockName || 'Lock', message);
      console.log(`Notified ${settings.target}: ${lockName}: ${message}`);
    } catch (error) {
      console.error('Notification failed:', error.message);
    }
  }
}

function getSettings() {
  return store.getNotify();
}

function saveSettings(input) {
  const target = String((input && input.target) || '').trim().toLowerCase();
  if (target) validate(target);
  const ev = (input && input.events) || {};
  const settings = { target, events: { unlock: ev.unlock !== false, lock: ev.lock === true, failed: ev.failed !== false } };
  store.setNotify(settings);
  return settings;
}

module.exports = { listTargets, send, lockEvents, compose, wanted, getSettings, saveSettings };
