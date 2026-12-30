// Shared UI pieces: icons, buttons, dialogs, form fields, formatting helpers.
import { html, useEffect, useRef, useState } from '../vendor/preact-htm.js';

// ------------------------------------------------------------------ icons
// Simple 24px stroke icons drawn for this add-on.
const PATHS = {
  lock: 'M7 11V8a5 5 0 0 1 10 0v3 M5 11h14v10H5z M12 15v2',
  unlock: 'M7 11V8a5 5 0 0 1 9.6-2 M5 11h14v10H5z M12 15v2',
  key: 'M14.5 9.5a4 4 0 1 1-1.2-2.8 M13.3 6.7 20 13.4 M17 10.4l2 2 M15.5 11.9l1.5 1.5',
  cog: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z M19.4 13a7.6 7.6 0 0 0 0-2l2-1.5-2-3.4-2.3 1a7.4 7.4 0 0 0-1.7-1L15 3.6h-4L10.6 6a7.4 7.4 0 0 0-1.7 1l-2.3-1-2 3.4L6.6 11a7.6 7.6 0 0 0 0 2l-2 1.5 2 3.4 2.3-1a7.4 7.4 0 0 0 1.7 1L11 20.4h4l.4-2.5a7.4 7.4 0 0 0 1.7-1l2.3 1 2-3.4z',
  history: 'M3 12a9 9 0 1 0 3-6.7 M3 4v5h5 M12 7v5l3 2',
  back: 'M19 12H5 M11 6l-6 6 6 6',
  refresh: 'M20 12a8 8 0 1 1-2.3-5.7 M20 4v5h-5',
  plus: 'M12 5v14 M5 12h14',
  trash: 'M4 7h16 M9 7V4h6v3 M6 7l1 13h10l1-13 M10 11v6 M14 11v6',
  pencil: 'M4 20h4L19 9l-4-4L4 16z M14 6l4 4',
  link: 'M9 15l6-6 M10 6.5l1.5-1.5a4 4 0 0 1 5.7 5.7L15.7 12 M14 17.5 12.5 19a4 4 0 0 1-5.7-5.7L8.3 12',
  router: 'M4 14h16v6H4z M8 17h.01 M12 17h.01 M8 10a6 6 0 0 1 8 0 M5.5 7.5a10 10 0 0 1 13 0',
  bluetooth: 'M7 7l10 10-5 4V3l5 4L7 17',
  battery: 'M3 8h15v8H3z M21 11v2',
  signal: 'M4 20v-3 M9 20v-7 M14 20V9 M19 20V4',
  check: 'M5 12l5 5 9-10',
  alert: 'M12 3 2 20h20L12 3z M12 10v4 M12 17h.01',
  info: 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z M12 11v6 M12 7h.01',
  x: 'M6 6l12 12 M18 6 6 18',
  search: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14z M21 21l-5-5',
  keypad: 'M6 4h.01 M12 4h.01 M18 4h.01 M6 10h.01 M12 10h.01 M18 10h.01 M6 16h.01 M12 16h.01 M18 16h.01 M12 21h.01',
  card: 'M3 6h18v12H3z M3 10h18 M7 15h4',
  finger: 'M12 11v4a6 6 0 0 1-1.5 4 M8.5 8a4.5 4.5 0 0 1 8 2.8V14 M6 10.5a7 7 0 0 1 12.7-3.8 M16.5 16.5a9 9 0 0 1-1 3.5 M9 12a3 3 0 0 1 6-1',
  clock: 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z M12 7v5l3 2',
  volume: 'M4 9v6h4l5 4V5L8 9z M16 9a4 4 0 0 1 0 6 M18.5 6.5a8 8 0 0 1 0 11',
  mute: 'M4 9v6h4l5 4V5L8 9z M16 10l5 5 M21 10l-5 5',
  unpair: 'M9 15l6-6 M10 6.5l1.5-1.5a4 4 0 0 1 5.7 5.7L15.7 12 M14 17.5 12.5 19a4 4 0 0 1-5.7-5.7L8.3 12 M3 3l18 18',
  wifi: 'M2 9a15 15 0 0 1 20 0 M5 12.5a10 10 0 0 1 14 0 M8.5 16a5 5 0 0 1 7 0 M12 19.5h.01',
  bell: 'M6 16v-5a6 6 0 0 1 12 0v5l2 2H4z M10 21h4',
  ethernet: 'M4 5h16v11H4z M8 20h8 M12 16v4 M8 9v3 M12 9v3 M16 9v3',
};

export function Icon({ name, size = 20, class: cls = '' }) {
  const d = PATHS[name] || PATHS.info;
  return html`<svg class=${cls} width=${size} height=${size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
    stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    ${d.split(' M').map((seg, i) => html`<path d=${(i ? 'M' : '') + seg} />`)}
  </svg>`;
}

// ------------------------------------------------------------------ controls
export function Button({ kind = '', icon, busy, children, small, disabled, ...rest }) {
  const cls = ['btn', kind, small ? 'small' : ''].filter(Boolean).join(' ');
  return html`<button type="button" class=${cls} ...${rest} disabled=${!!(busy || disabled)}>
    ${busy ? html`<span class="spinner"></span>` : icon ? html`<${Icon} name=${icon} size=${small ? 16 : 18} />` : null}
    ${children}
  </button>`;
}

export function IconButton({ icon, title, ...rest }) {
  return html`<button type="button" class="btn icon" title=${title} aria-label=${title} ...${rest}><${Icon} name=${icon} /></button>`;
}

export function Spinner({ large }) {
  return html`<span class=${'spinner' + (large ? ' lg' : '')}></span>`;
}

export function Badge({ tone = '', dot, children }) {
  return html`<span class=${'badge ' + tone}>${dot ? html`<span class="dot"></span>` : null}${children}</span>`;
}

export function Banner({ tone = 'info', icon, title, children, action }) {
  const ic = icon || { ok: 'check', warn: 'alert', bad: 'alert', info: 'info' }[tone];
  return html`<div class=${'banner ' + tone}>
    <${Icon} name=${ic} />
    <div class="grow">${title ? html`<b>${title}</b>` : null}${children}</div>
    ${action || null}
  </div>`;
}

export function Field({ label, hint, error, children }) {
  return html`<label class="field"><span>${label}</span>${children}
    ${hint ? html`<div class="hint">${hint}</div>` : null}
    ${error ? html`<div class="error">${error}</div>` : null}
  </label>`;
}

export function Switch({ checked, onChange, label, disabled }) {
  return html`<label class="switch">
    <input type="checkbox" checked=${checked} disabled=${disabled} onChange=${(e) => onChange(e.currentTarget.checked)} />
    <span>${label}</span>
  </label>`;
}

/** Signal strength from RSSI (dBm). */
export function Signal({ rssi }) {
  if (rssi === undefined || rssi === null || rssi === 0) return html`<span class="muted">—</span>`;
  const level = rssi >= -65 ? 4 : rssi >= -75 ? 3 : rssi >= -85 ? 2 : 1;
  const tone = level >= 3 ? 'var(--ok)' : level === 2 ? 'var(--warn)' : 'var(--bad)';
  return html`<span class="row" style="gap:6px;color:${tone}" title="${rssi} dBm">
    <span class=${'signal s' + level}><i></i><i></i><i></i><i></i></span><span style="color:var(--muted)">${rssi} dBm</span>
  </span>`;
}

export function Battery({ level }) {
  if (level === undefined || level === null || level < 0) return html`<span class="muted">—</span>`;
  const tone = level <= 20 ? 'var(--bad)' : level <= 40 ? 'var(--warn)' : 'inherit';
  return html`<span class="row" style="gap:4px;color:${tone}"><${Icon} name="battery" size=${16} />${level}%</span>`;
}

// ------------------------------------------------------------------ dialogs
/**
 * Modal dialog. Render it while `open` is true; onClose fires on Esc/backdrop.
 * <${Dialog} open=${x} title="…" icon="key" onClose=${…} footer=${html`…buttons…`}>body<//>
 */
export function Dialog({ open, title, icon, onClose, footer, children, dismissable = true }) {
  const ref = useRef();
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  return html`<dialog ref=${ref}
      onCancel=${(e) => { e.preventDefault(); if (dismissable && onClose) onClose(); }}
      onClick=${(e) => { if (e.target === ref.current && dismissable && onClose) onClose(); }}>
    ${open ? html`
      <div class="dialog-head">${icon ? html`<${Icon} name=${icon} />` : null}<h3>${title}</h3>
        ${dismissable ? html`<${IconButton} icon="x" title="Close" onClick=${onClose} />` : null}</div>
      <div class="dialog-body">${children}</div>
      ${footer ? html`<div class="dialog-foot">${footer}</div>` : null}` : null}
  </dialog>`;
}

// confirm(): promise-based confirmation, rendered by <ConfirmHost/> in app.js
let confirmSetter = null;
export function ConfirmHost() {
  const [req, setReq] = useState(null);
  useEffect(() => { confirmSetter = setReq; return () => { confirmSetter = null; }; }, []);
  const done = (v) => { if (req) req.resolve(v); setReq(null); };
  return html`<${Dialog} open=${!!req} title=${req ? req.title : ''} icon=${req && req.danger ? 'alert' : 'info'} onClose=${() => done(false)}
    footer=${html`<${Button} kind="ghost" onClick=${() => done(false)}>Cancel<//>
      <${Button} kind=${req && req.danger ? 'danger solid' : 'primary'} onClick=${() => done(true)}>${req ? req.confirmText : 'OK'}<//>`}>
    <p style="margin:0">${req ? req.text : ''}</p>
  <//>`;
}

/** await confirm({title, text, confirmText, danger}) -> true/false */
export function confirm({ title = 'Are you sure?', text = '', confirmText = 'OK', danger = false }) {
  return new Promise((resolve) => {
    if (!confirmSetter) return resolve(window.confirm(text || title));
    confirmSetter({ title, text, confirmText, danger, resolve });
  });
}

// ------------------------------------------------------------------ formatting
// TTLock dates are strings "YYYYMMDDHHmm". These are the "permanent" bounds.
export const PERMANENT_START = '200001010000';
export const PERMANENT_END = '209912012359';

export function isPermanent(start, end) {
  return (!start || start <= '200101010000') && (!end || end >= '209901010000');
}

/** "YYYYMMDDHHmm" -> "13 Dec 2026, 17:05" (local formatting) */
export function formatTTDate(s) {
  if (!s || String(s).length < 12) return '—';
  s = String(s);
  const d = new Date(+s.slice(0, 4), +s.slice(4, 6) - 1, +s.slice(6, 8), +s.slice(8, 10), +s.slice(10, 12));
  return d.toLocaleString(undefined, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

/** "YYYYMMDDHHmm" <-> "YYYY-MM-DDTHH:mm" for <input type="datetime-local"> */
export function ttToInput(s) {
  if (!s || String(s).length < 12) return '';
  s = String(s);
  return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}T${s.slice(8, 10)}:${s.slice(10, 12)}`;
}
export function inputToTT(v) {
  return v ? v.replace(/[-T:]/g, '').slice(0, 12) : '';
}

/** Validity text for a credential. */
export function validity(start, end) {
  if (isPermanent(start, end)) return 'Permanent';
  // a start at or before "now" is stored by the lock as the year 2000
  if (!start || start <= '200101010000') return `Until ${formatTTDate(end)}`;
  return `${formatTTDate(start)} → ${formatTTDate(end)}`;
}

export function timeAgo(ms) {
  const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
  if (s < 10) return 'just now';
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  return `${Math.round(s / 3600)}h ago`;
}

export function duration(secs) {
  const d = Math.floor(secs / 86400), h = Math.floor((secs % 86400) / 3600), m = Math.floor((secs % 3600) / 60);
  return (d ? d + 'd ' : '') + (d || h ? h + 'h ' : '') + m + 'm';
}

// ------------------------------------------------------------------ live activity
/** Re-render every second while mounted (for running timers). */
export function useTick(active = true) {
  const [, setN] = useState(0);
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => setN((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, [active]);
}

const secs = (t) => Math.max(0, Math.round((Date.now() - t) / 1000));

/**
 * What the add-on is doing with a lock right now, from the server's live
 * activity feed: the operation, its current step, how long it has run and
 * how many operations are waiting behind it.
 *   compact: one line, for lock cards
 *   otherwise: a card with a progress bar and advice when it runs long
 * @param {{activity: object|null, compact?: boolean, idleText?: string, slowAfter?: number}} p
 */
export function ActivityPanel({ activity, compact, idleText = 'Waiting for the add-on…', slowAfter = 25 }) {
  useTick(!!activity);
  if (!activity) {
    return compact ? null : html`<div class="card activity">
      <div class="row"><${Spinner} /><b>${idleText}</b></div>
    </div>`;
  }
  const total = secs(activity.startedAt);
  const stepSecs = activity.stepAt ? secs(activity.stepAt) : null;
  const waiting = activity.queued ? `${activity.queued} more waiting` : null;
  const connecting = /^Connecting/.test(activity.step || '');

  if (compact) {
    return html`<div class="activity-line small">
      <${Spinner} />
      <span><b>${activity.label}</b>${activity.step ? html` · ${activity.step}` : null}</span>
      <span class="spacer"></span>
      <span class="muted mono">${total}s${waiting ? ` · ${waiting}` : ''}</span>
    </div>`;
  }

  let advice = null;
  if (connecting && stepSecs >= 8) advice = 'Still connecting. Touch the keypad to wake the lock; if this keeps happening, move the gateway closer.';
  else if (activity.label === 'Waiting') advice = 'Another operation on this lock is finishing first.';
  else if (total >= slowAfter) advice = 'Locks send their data slowly over Bluetooth; long lists can take a minute or more.';

  return html`<div class="card activity">
    <div class="row">
      <${Icon} name="bluetooth" />
      <b>${activity.label}</b>
      <span class="spacer"></span>
      <span class="muted mono small" title="Time so far">${total}s</span>
    </div>
    <div class="bar indeterminate" style="margin-top:12px"><i></i></div>
    <div class="row small" style="margin-top:8px">
      <span>${activity.step || 'Starting…'}</span>
      <span class="spacer"></span>
      ${stepSecs != null && stepSecs >= 3 ? html`<span class="muted mono">${stepSecs}s on this step</span>` : null}
    </div>
    ${waiting ? html`<div class="muted small" style="margin-top:4px">${waiting} on this lock.</div>` : null}
    ${advice ? html`<div class="muted small" style="margin-top:6px">${advice}</div>` : null}
  </div>`;
}
