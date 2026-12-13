// Activity tab: the lock's own operation log. The add-on keeps a saved copy up
// to date by itself, so this opens without a Bluetooth connection; Refresh asks
// the lock for new events straight away.
import { html, useState, useEffect, useRef, useMemo } from '../../vendor/preact-htm.js';
import { request, subscribe, useActivity } from '../api.js';
import { Icon, Button, Banner, Battery, Spinner, timeAgo, ActivityPanel } from '../ui.js';

// Readable text per recordType (ttlock-sdk-js LogOperate). `who` says what the
// `password` field holds; `alert` marks events worth a red icon.
const TYPES = {
  1: { text: 'Unlocked from the app' },
  4: { text: 'Unlocked with PIN', who: 'PIN' },
  5: { text: 'PIN changed on the keypad', who: 'PIN' },
  6: { text: 'PIN deleted on the keypad', who: 'PIN' },
  7: { text: 'Wrong PIN entered', who: 'PIN', failed: true },
  8: { text: 'All PINs deleted on the keypad' },
  9: { text: 'PIN replaced by a newer one', who: 'PIN' },
  10: { text: 'Unlocked with a clearing PIN (older PINs removed)', who: 'PIN' },
  11: { text: 'Expired PIN entered', who: 'PIN', failed: true },
  12: { text: 'PIN refused: lock memory full', who: 'PIN', failed: true },
  13: { text: 'Blocked PIN entered', who: 'PIN', failed: true },
  14: { text: 'Lock restarted (batteries reconnected)' },
  15: { text: 'Card added', who: 'Card' },
  16: { text: 'All cards removed' },
  17: { text: 'Unlocked with card', who: 'Card' },
  18: { text: 'Card removed', who: 'Card' },
  19: { text: 'Unlocked with wristband', who: 'Wristband' },
  20: { text: 'Unlocked with fingerprint', who: 'Fingerprint' },
  21: { text: 'Fingerprint added', who: 'Fingerprint' },
  22: { text: 'Fingerprint not accepted', who: 'Fingerprint' },
  23: { text: 'Fingerprint removed', who: 'Fingerprint' },
  24: { text: 'All fingerprints removed' },
  25: { text: 'Card not accepted (expired or not valid)', who: 'Card' },
  26: { text: 'Locked from the app' },
  27: { text: 'Unlocked with a key' },
  28: { text: 'Unlocked through the gateway' },
  29: { text: 'Forced open', alert: true },
  30: { text: 'Door closed' },
  31: { text: 'Door opened' },
  32: { text: 'Opened from inside' },
  33: { text: 'Locked with fingerprint', who: 'Fingerprint' },
  34: { text: 'Locked with PIN', who: 'PIN' },
  35: { text: 'Locked with card', who: 'Card' },
  36: { text: 'Locked with a key' },
  37: { text: 'Remote control button pressed' },
  38: { text: 'Wrong PIN, door stayed locked', who: 'PIN' },
  39: { text: 'Card not accepted, door stayed locked', who: 'Card' },
  40: { text: 'Fingerprint not accepted, door stayed locked', who: 'Fingerprint' },
  41: { text: 'Unlock from the app failed, door stayed locked' },
  55: { text: 'Wireless key fob used', who: 'Key fob' },
  56: { text: 'Wireless keypad used', who: 'Keypad' },
};

const FILTERS = [
  { id: 'all', label: 'All' },
  { id: 'UNLOCK', label: 'Unlocks' },
  { id: 'LOCK', label: 'Locks' },
  { id: 'FAILED', label: 'Failed' },
];

const EMPTY_FILTER_TEXT = {
  UNLOCK: 'No unlocks in the log.',
  LOCK: 'No locks in the log.',
  FAILED: 'No failed attempts in the log.',
};

/** Fallback for unmapped types: "UNLOCK_BY_PASSCODE" or "Password unlock; the door…" -> sentence case. */
function tidyName(name, type) {
  if (!name) return `Event ${type}`;
  let s = String(name).replace(/[_\s]+/g, ' ').replace(/;/g, ',').trim();
  if (s === s.toUpperCase()) s = s.toLowerCase();
  return s.charAt(0).toUpperCase() + s.slice(1);
}

// Wrong PINs and refused PINs are filed as OTHER by the add-on; show them as failed.
function category(op) {
  const t = TYPES[op.recordType];
  if (op.recordTypeCategory === 'FAILED' || (t && t.failed)) return 'FAILED';
  return op.recordTypeCategory || 'OTHER';
}

/**
 * operateDate from ttlock-sdk-js is "YYYYMMDDHHmmss" (14 digits, local lock
 * time; the year is built as "20" + two digits). Accept 12 digits too.
 */
function parseDate(s) {
  s = String(s || '');
  if (!/^\d{12,14}$/.test(s)) return null;
  const d = new Date(+s.slice(0, 4), +s.slice(4, 6) - 1, +s.slice(6, 8), +s.slice(8, 10), +s.slice(10, 12), +(s.slice(12, 14) || 0));
  return isNaN(d) || +s.slice(4, 6) < 1 ? null : d;
}

function dayKey(d) {
  return d ? `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}` : 'unknown';
}

function dayLabel(d) {
  if (!d) return 'Unknown date';
  const today = new Date();
  const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
  if (dayKey(d) === dayKey(today)) return 'Today';
  if (dayKey(d) === dayKey(yesterday)) return 'Yesterday';
  return d.toLocaleDateString(undefined, {
    weekday: 'short', day: 'numeric', month: 'short',
    year: d.getFullYear() === today.getFullYear() ? undefined : 'numeric',
  });
}

function describe(op) {
  const t = TYPES[op.recordType];
  const cat = category(op);
  const date = parseDate(op.operateDate);
  const kind = t && t.who;
  let who = null;
  if (op.passwordName) who = { name: op.passwordName, detail: op.password ? `${kind || 'ID'} ${op.password}` : '' };
  else if (op.password) who = { name: kind || 'Code', detail: op.password };
  if (who && op.recordType === 5 && op.newPassword) who.detail += ` → ${op.newPassword}`;
  const tone = cat === 'FAILED' || (t && t.alert) ? 'bad' : cat === 'LOCK' ? 'ok' : cat === 'UNLOCK' ? '' : 'muted';
  const icon = cat === 'FAILED' || (t && t.alert) ? 'alert' : cat === 'LOCK' ? 'lock' : cat === 'UNLOCK' ? 'unlock'
    : kind === 'Card' ? 'card' : kind === 'Fingerprint' ? 'finger' : kind === 'PIN' ? 'keypad' : 'info';
  return {
    text: t ? t.text : tidyName(op.recordTypeName, op.recordType),
    cat, date, who, tone, icon,
    battery: typeof op.electricQuantity === 'number' && op.electricQuantity <= 100 ? op.electricQuantity : undefined,
  };
}

export function OperationsView({ lock }) {
  const activity = useActivity(lock.address);
  const { address } = lock;
  const [ops, setOps] = useState(null);       // null until the first read succeeds
  const [loading, setLoading] = useState(true);   // true so the first frame shows the loading state
  const [error, setError] = useState('');
  const [loadedAt, setLoadedAt] = useState(0);
  const [complete, setComplete] = useState(true);
  const [filter, setFilter] = useState('all');
  const [, setTick] = useState(0);
  const seq = useRef(0);

  /** fromLock: ask the lock for new events now; otherwise the saved copy (instant). */
  async function load(fromLock = false) {
    const my = ++seq.current;
    if (fromLock) setLoading(true);
    setError('');
    try {
      const reply = await request('operations', { address, refresh: fromLock || undefined }, { timeout: 180000 });
      if (my !== seq.current) return;
      if (!reply || !Array.isArray(reply.operations)) throw new Error("The lock didn't return its activity log.");
      setOps(reply.operations);
      setComplete(reply.complete !== false);
      setLoadedAt(reply.syncedAgoMs == null ? 0 : Date.now() - reply.syncedAgoMs);
      // nothing saved yet: go to the lock once
      if (!fromLock && reply.syncedAgoMs == null && reply.operations.length === 0) load(true);
    } catch (e) {
      if (my === seq.current) setError(e.message);
    } finally {
      if (my === seq.current) setLoading(false);
    }
  }

  useEffect(() => {
    setOps(null);
    setLoading(true);
    load();
    // the add-on saved new events (from the lock's advert, or the background reader)
    const unsub = subscribe((m) => {
      if (m.type === 'historyChanged' && m.data && m.data.address === address) load();
    });
    return () => { seq.current++; unsub(); };   // ignore answers after unmount or a lock change
  }, [address]);

  // keep "updated … ago" fresh
  useEffect(() => {
    const t = setInterval(() => setTick((n) => n + 1), 30000);
    return () => clearInterval(t);
  }, []);

  // newest first; records in one batch share recordNumber, so fall back to log order
  const rows = useMemo(() => {
    if (!ops) return [];
    return ops
      .map((op, i) => ({ op, i, d: describe(op) }))
      .sort((a, b) => {
        const da = String(a.op.operateDate || ''), db = String(b.op.operateDate || '');
        if (da !== db) return da < db ? 1 : -1;
        if ((a.op.recordNumber || 0) !== (b.op.recordNumber || 0)) return (b.op.recordNumber || 0) - (a.op.recordNumber || 0);
        return b.i - a.i;
      });
  }, [ops]);

  const shown = filter === 'all' ? rows : rows.filter((r) => r.d.cat === filter);

  // ---------------------------------------------------------------- states
  if (ops === null && loading) {
    return html`<div class="card empty">
      <div class="art"><${Spinner} large /></div>
      <h3>Reading the activity log from the lock…</h3>
      <p class="muted" style="margin:4px 0 16px">This can take a minute or two over Bluetooth. Keep the lock close to the gateway.</p>
      <div class="bar indeterminate" style="max-width:260px;margin:0 auto"><i></i></div>
    </div>`;
  }

  if (ops === null) {
    return html`<div class="card empty">
      <div class="art" style="background:var(--bad-soft);color:var(--bad)"><${Icon} name="alert" size=${30} /></div>
      <h3>Couldn't read the activity log</h3>
      <p class="muted" style="margin:4px 0 16px">${error || 'Something went wrong.'}</p>
      <${Button} kind="primary" icon="refresh" onClick=${() => load(true)}>Try again<//>
    </div>`;
  }

  // ---------------------------------------------------------------- list
  let lastDay = null;
  const body = [];
  for (const r of shown) {
    const k = dayKey(r.d.date);
    if (k !== lastDay) {
      lastDay = k;
      body.push(html`<tr key=${'day-' + k}><td colspan="4" class="small muted"><b>${dayLabel(r.d.date)}</b></td></tr>`);
    }
    const full = r.d.date
      ? r.d.date.toLocaleString(undefined, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' })
      : String(r.op.operateDate || '');
    body.push(html`<tr key=${'op-' + r.i}>
      <td style="width:48px">
        <span class=${'lock-icon ' + r.d.tone} style="width:34px;height:34px;border-radius:10px"><${Icon} name=${r.d.icon} size=${18} /></span>
      </td>
      <td>
        <div>${r.d.text}</div>
        ${r.d.who ? html`<div class="small muted">
          ${r.d.who.name}${r.d.who.detail ? html` <span class="mono">${r.d.who.detail}</span>` : null}
        </div>` : null}
      </td>
      <td style="text-align:right;white-space:nowrap" title=${full}>
        ${r.d.date ? r.d.date.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }) : html`<span class="mono">${full}</span>`}
      </td>
      <td class="hide-sm" style="width:80px"><${Battery} level=${r.d.battery} /></td>
    </tr>`);
  }

  return html`<div>
    <div class="row" style="margin-bottom:12px">
      <div class="segmented" role="group" aria-label="Show">
        ${FILTERS.map((f) => html`<button type="button" class=${filter === f.id ? 'on' : ''} aria-pressed=${filter === f.id}
          onClick=${() => setFilter(f.id)}>${f.label}</button>`)}
      </div>
      <span class="spacer"></span>
      ${!loading ? html`<span class="small muted hide-sm" title="New events are read automatically when the lock reports them">
        ${loadedAt ? `Checked with the lock ${timeAgo(loadedAt)}` : 'Saved copy'}</span>` : null}
      <${Button} small icon="refresh" busy=${loading} disabled=${loading} onClick=${() => load(true)}>${loading ? 'Reading…' : 'Refresh'}<//>
    </div>

    ${error ? html`<${Banner} tone="bad" title="Couldn't refresh the activity log"
      action=${html`<${Button} small onClick=${() => load(true)}>Retry<//>`}>${error}<//>` : null}
    ${!loading && ops && !complete ? html`<${Banner} tone="info" title="Older history is still being read">
      <div class="small">The lock sends its history slowly, so the add-on reads it a little at a time while the lock is idle and saves it. Recent events are all shown.</div>
    <//>` : null}
    ${loading ? html`<div style="margin-bottom:12px"><${ActivityPanel} activity=${activity} idleText="Sending the request…" /></div>`
      : activity ? html`<div style="margin-bottom:12px"><${ActivityPanel} compact activity=${activity} /></div>` : null}

    ${rows.length === 0
      ? html`<div class="card empty">
          <div class="art"><${Icon} name="history" size=${30} /></div>
          <h3>No activity yet</h3>
          <p class="muted" style="margin:0">The lock hasn't recorded any events.</p>
        </div>`
      : html`<div class="card" style="padding:0">
          ${shown.length === 0
            ? html`<div class="list-empty">${EMPTY_FILTER_TEXT[filter]}</div>`
            : html`<div class="table-wrap"><table><tbody>${body}</tbody></table></div>`}
        </div>`}
  </div>`;
}
