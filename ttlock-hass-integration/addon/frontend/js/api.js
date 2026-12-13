// WebSocket client for the add-on's /api endpoint, plus the shared app state.
//
// Every message both ways is JSON {type, data}. The server pushes "status"
// (whole home-screen state) and "lockStatus" (one lock) whenever things
// change; everything else is request/response, see request().

import { useState, useEffect } from '../vendor/preact-htm.js';

// ------------------------------------------------------------------ state store
const listeners = new Set();
export const state = {
  connected: false,      // websocket to the add-on is open
  status: null,          // last "status" payload (see WsApi.getStatusData)
  toasts: [],            // [{id, kind: 'bad'|'ok'|'info', text}]
  activity: {},          // address -> what that lock is doing now, see useActivity()
};

// The server sends ages; turn them into local start times so timers can tick.
function stampActivity(map) {
  const now = Date.now();
  const out = {};
  for (const [k, a] of Object.entries(map)) {
    out[k] = { ...a, startedAt: now - (a.ageMs || 0), stepAt: a.stepAgeMs == null ? null : now - a.stepAgeMs };
  }
  return out;
}

/** What a lock is doing right now ({label, step, startedAt, stepAt, queued}), or null. */
export function useActivity(address) {
  return useStore((s) => (s.activity || {})[address] || null);
}

export function setState(patch) {
  Object.assign(state, typeof patch === 'function' ? patch(state) : patch);
  for (const fn of listeners) fn(state);
}

/** Re-render when the selected part of the state changes. */
export function useStore(select = (s) => s) {
  const [value, setValue] = useState(() => select(state));
  useEffect(() => {
    const fn = (s) => setValue(select(s));
    listeners.add(fn);
    fn(state);
    return () => listeners.delete(fn);
  }, []);
  return value;
}

let toastId = 0;
export function toast(text, kind = 'info', ms = kind === 'bad' ? 10000 : 4000) {
  const id = ++toastId;
  setState((s) => ({ toasts: [...s.toasts, { id, kind, text }] }));
  if (ms) setTimeout(() => dismissToast(id), ms);
  return id;
}
export function dismissToast(id) {
  setState((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }));
}

// ------------------------------------------------------------------ websocket
// The UI is served at <ingress>/frontend/ and the API at <ingress>/api.
function apiUrl() {
  const u = new URL('../api', window.location.href.split('#')[0]);
  u.protocol = u.protocol === 'https:' ? 'wss:' : 'ws:';
  return u.toString();
}

let ws;
let retry = 0;
const pending = new Set();   // in-flight request() calls
const eventSubs = new Set(); // subscribe() callbacks

function connect() {
  ws = new WebSocket(apiUrl());
  ws.onopen = () => {
    retry = 0;
    setState({ connected: true });
    send('status');
  };
  ws.onclose = () => {
    setState({ connected: false });
    for (const p of pending) p.reject(new Error('Lost connection to the add-on'));
    pending.clear();
    setTimeout(connect, Math.min(1000 * 2 ** retry++, 10000));
  };
  ws.onmessage = (ev) => {
    let m;
    try { m = JSON.parse(ev.data); } catch (e) { return; }
    handle(m);
  };
}

function handle(m) {
  // the server's Message class serialises the echoed request as a JSON string
  if (m.type === 'error' && m.data && typeof m.data.originalMessage === 'string') {
    try { m.data.originalMessage = JSON.parse(m.data.originalMessage); } catch (e) { m.data.originalMessage = undefined; }
  }
  if (m.type === 'status' && m.data) {
    setState({ status: m.data, activity: stampActivity(m.data.activity || {}) });
  } else if (m.type === 'lockActivity' && m.data) {
    const activity = { ...state.activity };
    if (m.data.activity) activity[m.data.address] = stampActivity({ x: m.data.activity }).x;
    else delete activity[m.data.address];
    setState({ activity });
  } else if (m.type === 'lockStatus' && m.data && state.status) {
    const locks = state.status.locks.filter((l) => l.address !== m.data.address);
    locks.push(m.data);
    locks.sort((a, b) => a.address.localeCompare(b.address));
    setState({ status: { ...state.status, locks } });
  }

  let claimed = false;
  for (const p of [...pending]) {
    if (m.type === 'error' && m.data && m.data.originalMessage && m.data.originalMessage.type === p.type &&
        (!p.address || !m.data.originalMessage.data || m.data.originalMessage.data.address === p.address)) {
      p.reject(new Error(m.data.message || 'Operation failed'));
      claimed = true;
    } else if (m.type === p.expect && (!p.match || p.match(m.data))) {
      p.resolve(m.data);
      claimed = true;
    } else if (p.onEvent && p.events && p.events.includes(m.type)) {
      p.onEvent(m.type, m.data);
    }
  }
  for (const fn of eventSubs) fn(m);

  // errors nobody was waiting for still reach the user
  if (m.type === 'error' && !claimed && m.data && m.data.message) toast(m.data.message, 'bad');
}

export function send(type, data) {
  if (!ws || ws.readyState !== WebSocket.OPEN) throw new Error('Not connected to the add-on');
  ws.send(JSON.stringify(data === undefined ? { type } : { type, data }));
}

/**
 * Send a message and wait for its answer.
 * @param {string} type     message type to send
 * @param {object} data     payload (include `address` for lock operations)
 * @param {object} opts
 * @param {string} opts.expect   message type that answers it (default: same as type)
 * @param {(data) => boolean} [opts.match]  extra filter on the answer
 * @param {string[]} [opts.events]  intermediate message types to pass to onEvent
 * @param {(type, data) => void} [opts.onEvent]
 * @param {number} [opts.timeout]  ms (default 90 s; Bluetooth operations are slow)
 * An "error" message whose originalMessage.type equals `type` (and, if given,
 * the same address) rejects the promise with the server's message.
 */
export function request(type, data, opts = {}) {
  return new Promise((resolve, reject) => {
    const address = data && data.address;
    const p = {
      type, address,
      expect: opts.expect || type,
      match: opts.match || (address ? (d) => !d || !d.address || d.address === address : undefined),
      events: opts.events, onEvent: opts.onEvent,
    };
    const timer = setTimeout(() => {
      pending.delete(p);
      reject(new Error('No answer from the add-on. The lock may be out of range or asleep.'));
    }, opts.timeout || 90000);
    p.resolve = (v) => { clearTimeout(timer); pending.delete(p); resolve(v); };
    p.reject = (e) => { clearTimeout(timer); pending.delete(p); reject(e); };
    pending.add(p);
    try {
      send(type, data);
    } catch (e) {
      p.reject(e);
    }
  });
}

/** Listen to every incoming message; returns an unsubscribe function. */
export function subscribe(fn) {
  eventSubs.add(fn);
  return () => eventSubs.delete(fn);
}

/** Look up a lock from the latest status by address. */
export function findLock(address) {
  return state.status ? state.status.locks.find((l) => l.address === address) : undefined;
}

connect();
