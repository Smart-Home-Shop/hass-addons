// Settings that need reading from the lock first: passage mode, keypad display,
// super PIN; and deleting every PIN, card or fingerprint.
import { html, useState, useEffect, useRef } from '../../vendor/preact-htm.js';
import { request, toast } from '../api.js';
import { Icon, Button, Switch, Banner, Badge, Field, confirm } from '../ui.js';

const DAYS = [
  [1, 'Mon'], [2, 'Tue'], [3, 'Wed'], [4, 'Thu'], [5, 'Fri'], [6, 'Sat'], [7, 'Sun'],
];
const toInput = (hhmm) => `${hhmm.slice(0, 2)}:${hhmm.slice(2, 4)}`;
const fromInput = (v) => (v || '').replace(':', '');
const sameWindows = (a, b) => JSON.stringify(a) === JSON.stringify(b);

function daysText(days) {
  const s = [...days].sort().join(',');
  if (s === '1,2,3,4,5,6,7') return 'Every day';
  if (s === '1,2,3,4,5') return 'Weekdays';
  if (s === '6,7') return 'Weekends';
  return DAYS.filter(([d]) => days.includes(d)).map(([, n]) => n).join(', ');
}

/** Reads the lock's settings once per lock page visit. */
export function useLockConfig(address) {
  const [config, setConfig] = useState(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const mounted = useRef(true);
  useEffect(() => () => { mounted.current = false; }, []);
  async function load() {
    setLoading(true);
    setError('');
    try {
      const reply = await request('lockConfig', { address }, { timeout: 120000 });
      if (mounted.current) setConfig(reply.config);
    } catch (e) {
      if (mounted.current) setError(e.message);
    } finally {
      if (mounted.current) setLoading(false);
    }
  }
  useEffect(() => { setConfig(null); load(); }, [address]);
  return { config, setConfig, error, loading, reload: load };
}

function PassageCard({ address, config, setConfig, disabled }) {
  const saved = config.passage || [];
  const [draft, setDraft] = useState(null); // null = not editing
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const windows = draft || saved;
  const dirty = draft && !sameWindows(draft, saved);

  // functional updates: quick successive clicks must not undo each other
  const update = (i, fn) => setDraft((d) => (d || saved).map((w, j) => (j === i ? { ...w, ...fn(w) } : w)));
  const edit = (i, patch) => update(i, () => patch);
  const toggleDay = (i, day) => update(i, (w) => ({
    days: w.days.includes(day) ? w.days.filter((x) => x !== day) : [...w.days, day].sort(),
  }));
  const problem = windows.map((w) => (!w.days.length ? 'Pick at least one day.' : w.start >= w.end ? 'The end must be after the start.' : ''));

  async function save() {
    setSaving(true);
    setError('');
    try {
      const reply = await request('passage', { address, windows: draft }, { timeout: 120000 });
      setConfig({ ...config, passage: reply.passage });
      setDraft(null);
      toast('Passage mode saved', 'ok');
    } catch (e) {
      setError(e.message);
    } finally {
      setSaving(false);
    }
  }

  return html`<div class="card">
    <div class="card-head">
      <span class="lock-icon"><${Icon} name="unlock" /></span>
      <div class="grow">
        <h3>Passage mode</h3>
        <div class="muted small">
          During these hours the lock stays open after it is unlocked, so anyone can come in.
          It locks again when the window ends.
        </div>
      </div>
      ${!draft ? html`<${Badge} tone=${saved.length ? 'warn' : ''}>${saved.length ? 'Scheduled' : 'Off'}<//>` : null}
    </div>
    <div class="stack" style="margin-top:14px">
      ${windows.length === 0 ? html`<p class="muted small" style="margin:0">No passage mode hours.</p>` : null}
      ${windows.map((w, i) => html`
        <div class="card inset">
          ${draft ? html`
            <div class="segmented" role="group" aria-label="Days">
              ${DAYS.map(([d, n]) => html`
                <button type="button" class=${w.days.includes(d) ? 'on' : ''} aria-pressed=${w.days.includes(d)}
                  disabled=${saving} onClick=${() => toggleDay(i, d)}>${n}</button>`)}
            </div>
            <div class="row" style="margin-top:10px; gap:10px">
              <input type="time" value=${toInput(w.start)} disabled=${saving} aria-label="From"
                onInput=${(e) => edit(i, { start: fromInput(e.currentTarget.value) })} />
              <span class="muted">to</span>
              <input type="time" value=${toInput(w.end)} disabled=${saving} aria-label="Until"
                onInput=${(e) => edit(i, { end: fromInput(e.currentTarget.value) })} />
              <span class="spacer"></span>
              <${Button} kind="ghost" small icon="trash" disabled=${saving}
                onClick=${() => setDraft((d) => (d || saved).filter((_, j) => j !== i))}>Remove<//>
            </div>
            ${problem[i] ? html`<div class="small" style="color:var(--bad); margin-top:6px">${problem[i]}</div>` : null}`
          : html`<div class="row"><b>${daysText(w.days)}</b><span class="spacer"></span>
              <span class="mono">${toInput(w.start)} – ${toInput(w.end)}</span></div>`}
        </div>`)}
      ${error ? html`<${Banner} tone="bad" title="Passage mode was not saved">${error}<//>` : null}
      <div class="row">
        ${draft ? html`
          <${Button} small icon="plus" disabled=${saving}
            onClick=${() => setDraft((d) => [...(d || saved), { days: [1, 2, 3, 4, 5], start: '0800', end: '1800' }])}>Add hours<//>
          <span class="spacer"></span>
          <${Button} kind="ghost" disabled=${saving} onClick=${() => { setDraft(null); setError(''); }}>Cancel<//>
          <${Button} kind="primary" icon="check" busy=${saving} disabled=${!dirty || problem.some(Boolean) || saving} onClick=${save}>
            ${saving ? 'Saving…' : 'Save'}<//>`
        : html`<span class="spacer"></span>
          <${Button} icon="pencil" disabled=${disabled} onClick=${() => setDraft(saved.length ? saved : [{ days: [1, 2, 3, 4, 5], start: '0800', end: '1800' }])}>
            ${saved.length ? 'Change' : 'Set up'}<//>`}
      </div>
    </div>
  </div>`;
}

function KeypadCard({ address, config, setConfig, features, disabled }) {
  const [busy, setBusy] = useState('');
  const [reveal, setReveal] = useState(false);
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const showPinSupported = features.includes('PASSWORD_DISPLAY_OR_HIDE') && typeof config.showPin === 'boolean';
  const hasAdmin = typeof config.adminPasscode === 'string' && config.adminPasscode;
  const codeOk = /^\d{4,9}$/.test(code);

  async function setShowPin(show) {
    setBusy('showPin');
    setError('');
    try {
      await request('showPin', { address, show }, { timeout: 120000 });
      setConfig({ ...config, showPin: show });
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy('');
    }
  }

  async function changeAdmin() {
    const ok = await confirm({
      title: 'Change the super PIN?',
      text: `The keypad's super PIN becomes ${code}. The old one stops working straight away.`,
      confirmText: 'Change super PIN',
    });
    if (!ok) return;
    setBusy('admin');
    setError('');
    try {
      const reply = await request('adminPasscode', { address, code }, { timeout: 120000 });
      setConfig({ ...config, adminPasscode: reply.code });
      setCode('');
      toast('Super PIN changed', 'ok');
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy('');
    }
  }

  return html`<div class="card">
    <div class="card-head">
      <span class="lock-icon"><${Icon} name="keypad" /></span>
      <div class="grow">
        <h3>Keypad</h3>
        <div class="muted small">The keypad's display and its super PIN, the code that always opens the lock.</div>
      </div>
    </div>
    <div class="stack" style="margin-top:14px">
      ${showPinSupported ? html`
        <${Switch} label="Show the digits while a PIN is typed" checked=${config.showPin}
          disabled=${disabled || !!busy} onChange=${setShowPin} />` : null}
      ${hasAdmin ? html`
        <div class="row">
          <span class="muted small">Super PIN</span>
          <span class="spacer"></span>
          <b class="mono">${reveal ? config.adminPasscode : '•'.repeat(config.adminPasscode.length)}</b>
          <${Button} kind="ghost" small onClick=${() => setReveal(!reveal)}>${reveal ? 'Hide' : 'Show'}<//>
        </div>
        <${Field} label="New super PIN" hint="4 to 9 digits. Keep it somewhere safe: it opens the lock at any time.">
          <div class="row" style="gap:10px">
            <input type="text" inputmode="numeric" autocomplete="off" maxlength="9" pattern="[0-9]*" class="mono grow"
              value=${code} disabled=${disabled || !!busy} onInput=${(e) => setCode(e.currentTarget.value.replace(/\D/g, ''))} />
            <${Button} busy=${busy === 'admin'} disabled=${!codeOk || disabled || !!busy} onClick=${changeAdmin}>Change<//>
          </div>
        <//>` : null}
      ${error ? html`<${Banner} tone="bad" title="Not saved">${error}<//>` : null}
    </div>
  </div>`;
}

/** Passage mode and keypad cards, once the lock's settings have been read. */
export function AdvancedSettings({ lock, lockConfig, disabled }) {
  const { config, setConfig, error, loading, reload } = lockConfig;
  if (!config) {
    return html`<div class="card">
      ${loading ? html`<div class="row"><span class="muted small">Reading the lock's other settings…</span></div>
        <div class="bar indeterminate" style="margin-top:10px"><i></i></div>` : null}
      ${error ? html`<${Banner} tone="bad" title="Couldn't read the lock's other settings"
        action=${html`<${Button} small icon="refresh" onClick=${reload}>Try again<//>`}>${error}<//>` : null}
    </div>`;
  }
  const features = config.features || lock.features || [];
  return html`
    ${features.includes('PASSAGE_MODE') ? html`<${PassageCard} address=${lock.address} config=${config} setConfig=${setConfig} disabled=${disabled} />` : null}
    ${lock.hasPasscode ? html`<${KeypadCard} address=${lock.address} config=${config} setConfig=${setConfig} features=${features} disabled=${disabled} />` : null}`;
}

const CLEAR = {
  passcodes: { has: 'hasPasscode', what: 'PIN', whats: 'PINs', icon: 'keypad',
    note: 'Everyone using a PIN, and PINs made with the TTLock app, stop working. The super PIN keeps working.' },
  cards: { has: 'hasCard', what: 'card', whats: 'cards', icon: 'card', note: 'Every card stops opening the lock.' },
  fingers: { has: 'hasFinger', what: 'fingerprint', whats: 'fingerprints', icon: 'finger', note: 'Every fingerprint stops opening the lock.' },
};

/** Danger zone: delete every PIN, card or fingerprint. */
export function ClearAccess({ lock, disabled }) {
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const kinds = Object.keys(CLEAR).filter((k) => lock[CLEAR[k].has]);
  if (!kinds.length) return null;

  async function clear(kind) {
    const c = CLEAR[kind];
    const ok = await confirm({
      title: `Delete every ${c.what} on ${lock.name}?`,
      text: `${c.note} This cannot be undone.`,
      confirmText: `Delete all ${c.whats}`,
      danger: true,
    });
    if (!ok) return;
    setBusy(kind);
    setError('');
    try {
      await request('clearAccess', { address: lock.address, kind }, { timeout: 120000 });
      toast(`All ${c.whats} deleted`, 'ok');
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy('');
    }
  }

  return html`<div class="card tone-bad">
    <div class="card-head">
      <span class="lock-icon bad"><${Icon} name="trash" /></span>
      <div class="grow">
        <h3>Delete all access</h3>
        <div class="muted small">For example after a tenant or cleaner leaves. The lock itself stays paired.</div>
      </div>
    </div>
    ${error ? html`<div style="margin-top:14px"><${Banner} tone="bad" title="Not everything was deleted">${error}<//></div>` : null}
    <div class="card-actions">
      ${kinds.map((k) => html`
        <${Button} kind="danger" icon=${CLEAR[k].icon} busy=${busy === k} disabled=${disabled || !!busy} onClick=${() => clear(k)}>
          ${busy === k ? 'Deleting…' : `Delete all ${CLEAR[k].whats}`}<//>`)}
    </div>
  </div>`;
}

const SCAN_SECONDS = 30;

/** Wireless keypads: find one in pairing mode and bind it to this lock. */
export function WirelessKeypads({ lock, disabled }) {
  const [keypads, setKeypads] = useState([]);
  const [found, setFound] = useState(null); // null = not searched yet
  const [scanning, setScanning] = useState(false);
  const [pairing, setPairing] = useState('');
  const [error, setError] = useState('');
  const mounted = useRef(true);
  useEffect(() => () => { mounted.current = false; }, []);
  useEffect(() => {
    request('keypads', { address: lock.address }).then((r) => mounted.current && setKeypads(r.keypads || [])).catch(() => {});
  }, [lock.address]);

  const pairedHere = (a) => keypads.some((k) => k.address === a);

  async function scan() {
    setScanning(true);
    setError('');
    setFound([]);
    try {
      const reply = await request('keypadScan', { seconds: SCAN_SECONDS }, {
        timeout: (SCAN_SECONDS + 20) * 1000,
        events: ['keypadFound'],
        onEvent: (_t, k) => mounted.current && setFound((list) => [...(list || []).filter((x) => x.address !== k.address), k]),
      });
      if (mounted.current) setFound(reply.keypads || []);
    } catch (e) {
      if (mounted.current) setError(e.message);
    } finally {
      if (mounted.current) setScanning(false);
    }
  }

  async function pair(k) {
    setPairing(k.address);
    setError('');
    try {
      const reply = await request('keypadPair', { address: lock.address, keypad: k.address }, { timeout: 120000 });
      if (!mounted.current) return;
      setKeypads((list) => [...list.filter((x) => x.address !== k.address), reply.keypad]);
      setFound((list) => (list || []).filter((x) => x.address !== k.address));
      toast(`Keypad paired to ${lock.name}`, 'ok');
    } catch (e) {
      if (mounted.current) setError(e.message);
    } finally {
      if (mounted.current) setPairing('');
    }
  }

  async function forget(k) {
    const ok = await confirm({
      title: 'Remove this keypad from the list?',
      text: 'This only forgets it here. The keypad keeps opening the lock until you reset it (see its manual).',
      confirmText: 'Remove',
    });
    if (!ok) return;
    try {
      const reply = await request('keypadForget', { address: lock.address, keypad: k.address }, { expect: 'keypads' });
      setKeypads(reply.keypads || []);
    } catch (e) {
      setError(e.message);
    }
  }

  const candidates = (found || []).filter((k) => !pairedHere(k.address));
  return html`<div class="card">
    <div class="card-head">
      <span class="lock-icon"><${Icon} name="keypad" /></span>
      <div class="grow">
        <h3>Wireless keypads</h3>
        <div class="muted small">A separate keypad that sends PINs to this lock. PINs are managed on the lock as usual.</div>
      </div>
    </div>
    <div class="stack" style="margin-top:14px">
      ${keypads.map((k) => html`<div class="row" key=${k.address}>
        <span class="mono small">${k.address}</span>
        ${typeof k.battery === 'number' ? html`<${Badge}>Battery ${k.battery}% when paired<//>` : null}
        <span class="spacer"></span>
        <${Button} kind="ghost" small disabled=${disabled} onClick=${() => forget(k)}>Remove<//>
      </div>`)}
      ${scanning ? html`<div>
          <div class="muted small">Put the keypad in pairing mode now: hold its pairing button (on the back) until it beeps or flashes.</div>
          <div class="bar indeterminate" style="margin-top:10px"><i></i></div>
        </div>` : null}
      ${candidates.map((k) => html`<div class="row" key=${k.address}>
        <span class="mono small">${k.address}</span>
        <span class="muted small">${k.name || 'Keypad'}${typeof k.rssi === 'number' ? ` · ${k.rssi} dBm` : ''}</span>
        <span class="spacer"></span>
        ${k.multifunction ? html`<span class="muted small">Multifunction keypads aren't supported yet</span>`
          : k.pairing ? html`<${Button} small busy=${pairing === k.address} disabled=${disabled || !!pairing || scanning}
              onClick=${() => pair(k)}>Pair<//>`
          : html`<span class="muted small">Not in pairing mode</span>`}
      </div>`)}
      ${found && !scanning && !candidates.length ? html`<p class="muted small" style="margin:0">
        No keypads heard. Hold its pairing button until it beeps, then search again.</p>` : null}
      ${error ? html`<${Banner} tone="bad" title="Keypad">${error}<//>` : null}
      <div class="row">
        <span class="spacer"></span>
        <${Button} icon="search" busy=${scanning} disabled=${disabled || scanning || !!pairing} onClick=${scan}>
          ${scanning ? 'Searching…' : 'Find a keypad'}
        <//>
      </div>
    </div>
  </div>`;
}
