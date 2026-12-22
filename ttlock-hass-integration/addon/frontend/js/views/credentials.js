// "Access" tab of a lock: keypad PIN codes, cards and fingerprints stored in the lock.
//
// Everything is read from and written to the lock over Bluetooth, which is slow
// (10–60 s to read everything) and handles one operation at a time, so the whole
// page is locked while anything runs.
import { html, useState, useEffect, useRef } from '../../vendor/preact-htm.js';
import { request, subscribe, toast, useActivity } from '../api.js';
import {
  Icon, Button, IconButton, Dialog, Field, Switch, Banner, Badge, Spinner, confirm, ActivityPanel, timeAgo,
  PERMANENT_START, PERMANENT_END, isPermanent, ttToInput, inputToTT, validity,
} from '../ui.js';

/** Badge for a PIN: what kind it is now, from its dates (the app's PINs are all the lock's "period" type). */
function pinKind(p) {
  if (p.type === 2) return { text: 'Limited uses', tone: 'info' };
  if (p.type === 4) return { text: 'Recurring', tone: 'info' };
  if (isPermanent(p.startDate, p.endDate)) return { text: 'Permanent', tone: '' };
  const now = dateToTT(new Date());
  if (p.endDate && p.endDate <= now) return { text: 'Expired', tone: 'bad' };
  if (p.startDate && p.startDate > now) return { text: 'Not yet valid', tone: 'warn' };
  return { text: 'Timed', tone: 'info' };
}

const KINDS = {
  pin: { list: 'passcodes', type: 'passcode', icon: 'keypad', title: 'PIN codes', one: 'PIN code', many: 'PIN codes' },
  card: { list: 'cards', type: 'card', icon: 'card', title: 'Cards', one: 'card', many: 'cards', idKey: 'cardNumber' },
  finger: { list: 'fingers', type: 'finger', icon: 'finger', title: 'Fingerprints', one: 'fingerprint', many: 'fingerprints', idKey: 'fpNumber' },
};

/** Options for request(): wait for the "credentials" reply that carries this list. */
function replyOpts(address, list, extra = {}) {
  return { expect: 'credentials', match: (d) => !!d && d.address === address && d[list] !== undefined, ...extra };
}

/** Alias to show, or '' when it is unset (the server then returns the number itself). */
function aliasOf(item, idKey) {
  const a = item.alias;
  return a !== undefined && a !== null && String(a) !== '' && String(a) !== String(item[idKey]) ? String(a) : '';
}

/** Date -> "YYYYMMDDHHmm" */
function dateToTT(d) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}${p(d.getHours())}${p(d.getMinutes())}`;
}

export function CredentialsView({ lock }) {
  const activity = useActivity(lock.address);
  const address = lock.address;
  const supports = { pin: !!lock.hasPasscode, card: !!lock.hasCard, finger: !!lock.hasFinger };
  const anySupported = supports.pin || supports.card || supports.finger;

  const [data, setData] = useState(null);          // {passcodes, cards, fingers} once read
  const [loading, setLoading] = useState(anySupported);
  const [loadError, setLoadError] = useState('');
  const [busy, setBusy] = useState(null);           // null | 'dialog' | row key being deleted
  const [dialog, setDialog] = useState(null);       // null | {kind, item}
  const [checkedAt, setCheckedAt] = useState(0);   // when the lock was last asked (local ms)
  const alive = useRef(true);
  const loadSeq = useRef(0);

  useEffect(() => () => { alive.current = false; }, []);

  /** fromLock: read from the lock now; otherwise the saved copy (instant once read). */
  async function load(fromLock = false) {
    const seq = ++loadSeq.current;
    setLoading(true);
    setLoadError('');
    try {
      const d = await request('credentials', { address, refresh: fromLock || undefined }, { timeout: 180000 });
      if (!alive.current || seq !== loadSeq.current) return;
      setData({ passcodes: d.passcodes, cards: d.cards, fingers: d.fingers });
      setCheckedAt(d.checkedAgoMs == null ? Date.now() : Date.now() - d.checkedAgoMs);
    } catch (e) {
      if (!alive.current || seq !== loadSeq.current) return;
      setLoadError(e.message || String(e));
    } finally {
      if (alive.current && seq === loadSeq.current) setLoading(false);
    }
  }

  useEffect(() => {
    setData(null);
    setDialog(null);
    if (!anySupported) return;
    load();
    // the daily background check found changes (e.g. a code added on the keypad)
    return subscribe((m) => {
      if (m.type === 'credentialsChanged' && m.data && m.data.address === address) load();
    });
  }, [address]);

  if (!anySupported) {
    return html`<div class="card empty">
      <div class="art"><${Icon} name="key" size=${30} /></div>
      <h3>Nothing to manage here</h3>
      <p class="muted">This lock has no keypad, card reader or fingerprint sensor, so it can only be opened with the app or Home Assistant.</p>
    </div>`;
  }

  /** Run a lock operation that answers with a fresh list; keeps only that list. */
  async function apply(kind, payload, opts = {}) {
    const k = KINDS[kind];
    const d = await request(k.type, { address, ...payload }, replyOpts(address, k.list, opts));
    if (alive.current) setData((prev) => ({ ...(prev || {}), [k.list]: d[k.list] }));
    return d;
  }

  /** Dialog submit: returns a promise; the dialog shows errors itself. */
  async function submit(kind, payload, opts) {
    setBusy('dialog');
    try {
      await apply(kind, payload, opts);
    } finally {
      if (alive.current) setBusy(null);
    }
  }

  async function remove(kind, item, key, label) {
    const k = KINDS[kind];
    const ok = await confirm({
      title: `Delete this ${k.one}?`,
      text: `${label} will stop opening the lock straight away. This can't be undone.`,
      confirmText: 'Delete',
      danger: true,
    });
    if (!ok) return;
    let payload;
    if (kind === 'pin') payload = { passcode: { ...item, newPassCode: -1 } };
    else payload = { [k.type]: { ...item, startDate: -1 } };
    setBusy(key);
    try {
      await apply(kind, payload);
      toast(`${label} deleted`, 'ok');
    } catch (e) {
      toast(`Couldn't delete ${label}: ${e.message || e}`, 'bad');
    } finally {
      if (alive.current) setBusy(null);
    }
  }

  const locked = loading || busy !== null;
  const firstLoad = loading && !data;

  return html`<div class="stack">
    <div class="row">
      <span class="muted small">PIN codes, cards and fingerprints that open this lock.</span>
      <span class="spacer"></span>
      ${checkedAt && !loading ? html`<span class="small muted hide-sm" title="Re-checked with the lock once a day, and after every change made here">
        Checked with the lock ${timeAgo(checkedAt)}</span>` : null}
      <${Button} kind="ghost" small icon="refresh" busy=${loading} disabled=${loading || busy !== null} onClick=${() => load(true)}>
        ${loading ? 'Reading…' : 'Refresh'}
      <//>
    </div>

    ${loadError ? html`<${Banner} tone="bad" title="Couldn't read from the lock"
        action=${html`<${Button} small onClick=${() => load(true)} disabled=${loading || busy !== null}>Retry<//>`}>
      <div class="small">${loadError}</div>
    <//>` : null}

    ${loading || (busy !== null && activity) ? html`<${ActivityPanel} activity=${activity} idleText="Sending the request…" />`
      : html`<${ActivityPanel} compact activity=${activity} />`}

    ${!firstLoad && data ? html`
      ${supports.pin ? html`<${PinSection} items=${data.passcodes} disabled=${locked} busy=${busy}
          onAdd=${() => setDialog({ kind: 'pin', item: null })}
          onEdit=${(item) => setDialog({ kind: 'pin', item })}
          onDelete=${(item) => remove('pin', item, 'pin:' + item.passCode, `PIN ${item.passCode}`)}
          onRetry=${() => load(true)} />` : null}
      ${supports.card ? html`<${AliasSection} kind="card" items=${data.cards} disabled=${locked} busy=${busy}
          onAdd=${() => setDialog({ kind: 'card', item: null })}
          onEdit=${(item) => setDialog({ kind: 'card', item })}
          onDelete=${(item, label) => remove('card', item, 'card:' + item.cardNumber, label)}
          onRetry=${() => load(true)} />` : null}
      ${supports.finger ? html`<${AliasSection} kind="finger" items=${data.fingers} disabled=${locked} busy=${busy}
          onAdd=${() => setDialog({ kind: 'finger', item: null })}
          onEdit=${(item) => setDialog({ kind: 'finger', item })}
          onDelete=${(item, label) => remove('finger', item, 'finger:' + item.fpNumber, label)}
          onRetry=${() => load(true)} />` : null}
    ` : null}

    ${dialog && dialog.kind === 'pin' ? html`<${PinDialog} item=${dialog.item} existing=${(data && data.passcodes) || []}
        onClose=${() => setDialog(null)} onSubmit=${(p) => submit('pin', p)} />` : null}
    ${dialog && dialog.kind !== 'pin' ? html`<${AliasDialog} kind=${dialog.kind} item=${dialog.item} address=${address}
        onClose=${() => setDialog(null)} onSubmit=${(p, o) => submit(dialog.kind, p, o)} />` : null}
  </div>`;
}

// ------------------------------------------------------------------ sections
function SectionCard({ kind, count, disabled, onAdd, addLabel, children }) {
  const k = KINDS[kind];
  return html`<div class="card">
    <div class="card-head">
      <div class="lock-icon"><${Icon} name=${k.icon} /></div>
      <div class="grow">
        <h3>${k.title}</h3>
        <div class="muted small">${count === null ? 'Not available' : count === 1 ? `1 ${k.one}` : `${count} ${k.many}`}</div>
      </div>
      <${Button} kind="primary" small icon="plus" disabled=${disabled} onClick=${onAdd}>${addLabel}<//>
    </div>
    ${children}
  </div>`;
}

function ReadFailed({ what, onRetry, disabled }) {
  return html`<div class="list-empty row">
    <span>Couldn't read the ${what} from the lock.</span>
    <${Button} small kind="ghost" icon="refresh" disabled=${disabled} onClick=${onRetry}>Try again<//>
  </div>`;
}

function RowActions({ rowKey, busy, disabled, onEdit, onDelete, editTitle, deleteTitle }) {
  if (busy === rowKey) return html`<td class="actions"><${Spinner} /></td>`;
  return html`<td class="actions">
    <${IconButton} icon="pencil" title=${editTitle} disabled=${disabled} onClick=${onEdit} />
    <${IconButton} icon="trash" title=${deleteTitle} disabled=${disabled} onClick=${onDelete} />
  </td>`;
}

function PinSection({ items, disabled, busy, onAdd, onEdit, onDelete, onRetry }) {
  const ok = Array.isArray(items);
  return html`<${SectionCard} kind="pin" count=${ok ? items.length : null} disabled=${disabled || !ok} onAdd=${onAdd} addLabel="Add PIN">
    ${!ok ? html`<${ReadFailed} what="PIN codes" onRetry=${onRetry} disabled=${disabled} />`
      : items.length === 0 ? html`<div class="list-empty">No PIN codes yet. Add one to open the lock from its keypad.</div>`
      : html`<div class="table-wrap" style="margin-top:12px"><table>
        <thead><tr><th>PIN</th><th class="hide-sm">Type</th><th>Valid</th><th></th></tr></thead>
        <tbody>${items.map((p) => html`<tr key=${p.passCode}>
          <td><span class="mono"><b>${p.passCode}</b></span></td>
          <td class="hide-sm"><${Badge} tone=${pinKind(p).tone}>${pinKind(p).text}<//></td>
          <td class="small">${validity(p.startDate, p.endDate)}</td>
          <${RowActions} rowKey=${'pin:' + p.passCode} busy=${busy} disabled=${disabled}
            editTitle="Change PIN" deleteTitle="Delete PIN"
            onEdit=${() => onEdit(p)} onDelete=${() => onDelete(p)} />
        </tr>`)}</tbody>
      </table></div>`}
  <//>`;
}

function AliasSection({ kind, items, disabled, busy, onAdd, onEdit, onDelete, onRetry }) {
  const k = KINDS[kind];
  const ok = Array.isArray(items);
  const unnamed = kind === 'card' ? 'Unnamed card' : 'Unnamed fingerprint';
  return html`<${SectionCard} kind=${kind} count=${ok ? items.length : null} disabled=${disabled || !ok} onAdd=${onAdd}
      addLabel=${kind === 'card' ? 'Add card' : 'Add fingerprint'}>
    ${!ok ? html`<${ReadFailed} what=${k.many} onRetry=${onRetry} disabled=${disabled} />`
      : items.length === 0 ? html`<div class="list-empty">${kind === 'card'
        ? 'No cards yet. Add one and hold it against the lock when asked.'
        : 'No fingerprints yet. Add one and press a finger on the sensor when asked.'}</div>`
      : html`<div class="table-wrap" style="margin-top:12px"><table>
        <thead><tr><th>Name</th><th>Valid</th><th></th></tr></thead>
        <tbody>${items.map((it) => {
          const id = it[k.idKey];
          const alias = aliasOf(it, k.idKey);
          const label = alias ? `"${alias}"` : `${kind === 'card' ? 'Card' : 'Fingerprint'} ${id}`;
          return html`<tr key=${id}>
            <td>
              <div>${alias || html`<span class="muted">${unnamed}</span>`}</div>
              <div class="muted mono">${id}</div>
            </td>
            <td class="small">${validity(it.startDate, it.endDate)}</td>
            <${RowActions} rowKey=${kind + ':' + id} busy=${busy} disabled=${disabled}
              editTitle=${kind === 'card' ? 'Edit card' : 'Edit fingerprint'}
              deleteTitle=${kind === 'card' ? 'Delete card' : 'Delete fingerprint'}
              onEdit=${() => onEdit(it)} onDelete=${() => onDelete(it, label)} />
          </tr>`;
        })}</tbody>
      </table></div>`}
  <//>`;
}

// ------------------------------------------------------------------ dialogs
function PinDialog({ item, existing, onClose, onSubmit }) {
  const editing = !!item;
  const [pin, setPin] = useState('');
  const [permanent, setPermanent] = useState(true);
  const [start, setStart] = useState(() => ttToInput(dateToTT(new Date())));
  const [end, setEnd] = useState(() => {
    const d = new Date();
    d.setDate(d.getDate() + 7);
    return ttToInput(dateToTT(d));
  });
  const [dateError, setDateError] = useState('');
  const [error, setError] = useState('');      // validation
  const [failed, setFailed] = useState('');    // from the lock
  const [running, setRunning] = useState(false);

  function check() {
    if (!/^\d{4,9}$/.test(pin)) return 'Use 4 to 9 digits.';
    if (editing && String(item.passCode) === pin) return 'That is already the current PIN.';
    if (existing.some((p) => String(p.passCode) === pin)) return 'This PIN is already in use on this lock.';
    return '';
  }

  async function save(e) {
    if (e) e.preventDefault();
    if (running) return;
    const v = check();
    setError(v);
    if (v) return;
    let startDate = PERMANENT_START, endDate = PERMANENT_END;
    if (!editing && !permanent) {
      startDate = inputToTT(start);
      endDate = inputToTT(end);
      if (!startDate || !endDate) return setDateError('Choose both a start and an end.');
      if (startDate >= endDate) return setDateError('The end must be after the start.');
      if (endDate <= dateToTT(new Date())) return setDateError('That end is already in the past.');
    }
    setDateError('');
    setFailed('');
    setRunning(true);
    const passcode = editing
      ? { ...item, newPassCode: pin }
      : { type: 3, passCode: -1, newPassCode: pin, startDate, endDate };
    try {
      await onSubmit({ passcode });
      toast(editing ? `PIN changed to ${pin}` : `PIN ${pin} added`, 'ok');
      onClose();
    } catch (err) {
      setFailed(err.message || String(err));
      setRunning(false);
    }
  }

  return html`<${Dialog} open=${true} icon="keypad" title=${editing ? `Change PIN ${item.passCode}` : 'Add a PIN code'}
      dismissable=${!running} onClose=${onClose}
      footer=${html`<${Button} kind="ghost" disabled=${running} onClick=${onClose}>Cancel<//>
        <${Button} kind="primary" busy=${running} onClick=${save}>${editing ? 'Change PIN' : 'Add PIN'}<//>`}>
    <form onSubmit=${save} class="stack">
      ${failed ? html`<${Banner} tone="bad" title="The lock didn't accept the change">${failed}<//>` : null}
      <${Field} label=${editing ? 'New PIN' : 'PIN'} error=${error}
          hint=${editing ? 'Its validity stays the same.' : ''}>
        <input type="text" inputmode="numeric" autocomplete="off" maxlength="9" pattern="[0-9]*" class="mono"
          value=${pin} disabled=${running} autofocus
          onInput=${(e) => { setPin(e.currentTarget.value.replace(/\D/g, '')); setError(''); }} />
      <//>
      ${!editing ? html`<${Switch} checked=${permanent} disabled=${running} label="Permanent: works at any time, until you delete it"
        onChange=${(v) => { setPermanent(v); setDateError(''); }} />` : null}
      ${!editing && !permanent ? html`<div class="form-grid">
        <${Field} label="Valid from">
          <input type="datetime-local" value=${start} disabled=${running} onInput=${(e) => { setStart(e.currentTarget.value); setDateError(''); }} />
        <//>
        <${Field} label="Valid until" error=${dateError}>
          <input type="datetime-local" value=${end} disabled=${running} onInput=${(e) => { setEnd(e.currentTarget.value); setDateError(''); }} />
        <//>
      </div>
      <div class="muted small">The lock checks these times against its own clock, which the add-on sets once a day. The PIN stays in the list after it expires, until you delete it.</div>` : null}
      ${running ? html`<div class="muted small row"><${Spinner} />Talking to the lock…</div>` : null}
    </form>
  <//>`;
}

function AliasDialog({ kind, item, address, onClose, onSubmit }) {
  const k = KINDS[kind];
  const editing = !!item;
  const isCard = kind === 'card';
  const start0 = item ? item.startDate : PERMANENT_START;
  const end0 = item ? item.endDate : PERMANENT_END;
  const perm0 = isPermanent(start0, end0);

  const [alias, setAlias] = useState(item ? aliasOf(item, k.idKey) : '');
  const [permanent, setPermanent] = useState(perm0);
  const [start, setStart] = useState(() => perm0 ? ttToInput(dateToTT(new Date())) : ttToInput(start0));
  const [end, setEnd] = useState(() => {
    if (!perm0) return ttToInput(end0);
    const d = new Date();
    d.setMonth(d.getMonth() + 1);
    return ttToInput(dateToTT(d));
  });
  const [error, setError] = useState('');
  const [failed, setFailed] = useState('');
  const [running, setRunning] = useState(false);
  const [phase, setPhase] = useState('');      // '' | 'connecting' | 'scan'
  const [presses, setPresses] = useState(0);

  function onEvent(type, d) {
    if (d && d.address && d.address !== address) return;
    if (type === 'cardScan' || type === 'fingerScan') setPhase('scan');
    else if (type === 'fingerScanProgress') { setPhase('scan'); setPresses((n) => n + 1); }
  }

  async function save(e) {
    if (e) e.preventDefault();
    if (running) return;
    let startDate = PERMANENT_START, endDate = PERMANENT_END;
    if (!permanent) {
      startDate = inputToTT(start);
      endDate = inputToTT(end);
      if (!startDate || !endDate) return setError('Choose both a start and an end.');
      if (startDate >= endDate) return setError('The end must be after the start.');
    }
    setError('');
    setFailed('');
    setPresses(0);
    setRunning(true);
    const name = alias.trim();
    let payload, opts;
    if (editing) {
      // An empty alias would be ignored by the server, so reset it to the number.
      payload = { [k.type]: { [k.idKey]: item[k.idKey], startDate, endDate, alias: name || String(item[k.idKey]) } };
      opts = {};
    } else {
      payload = { [k.type]: { [k.idKey]: -1, startDate, endDate, alias: name } };
      opts = { events: isCard ? ['cardScan'] : ['fingerScan', 'fingerScanProgress'], onEvent, timeout: 120000 };
      setPhase('connecting');
    }
    try {
      await onSubmit(payload, opts);
      const what = isCard ? 'Card' : 'Fingerprint';
      toast(editing ? `${what} updated` : `${what}${name ? ` "${name}"` : ''} added`, 'ok');
      onClose();
    } catch (err) {
      setFailed(err.message || String(err));
      setRunning(false);
      setPhase('');
    }
  }

  const title = editing ? (isCard ? 'Edit card' : 'Edit fingerprint') : (isCard ? 'Add a card' : 'Add a fingerprint');
  const saveLabel = editing ? 'Save' : isCard ? 'Add card' : 'Add fingerprint';

  return html`<${Dialog} open=${true} icon=${k.icon} title=${title} dismissable=${!running} onClose=${onClose}
      footer=${html`<${Button} kind="ghost" disabled=${running} onClick=${onClose}>Cancel<//>
        <${Button} kind="primary" busy=${running} onClick=${save}>${saveLabel}<//>`}>
    ${running && !editing ? html`<${ScanProgress} isCard=${isCard} phase=${phase} presses=${presses} />` : html`
    <form onSubmit=${save} class="stack">
      ${failed ? html`<${Banner} tone="bad" title=${editing ? "The lock didn't accept the change" : `Couldn't add the ${k.one}`}>${failed}<//>` : null}
      ${editing ? html`<div class="muted small">Number <span class="mono">${item[k.idKey]}</span></div>` : null}
      <${Field} label="Name" hint=${isCard ? 'Optional, e.g. "Anna\'s card".' : 'Optional, e.g. "Anna, right thumb".'}>
        <input type="text" value=${alias} maxlength="60" disabled=${running} placeholder=${isCard ? 'Card name' : 'Whose finger?'}
          onInput=${(e) => setAlias(e.currentTarget.value)} />
      <//>
      <${Switch} checked=${permanent} disabled=${running} label="Permanent: works at any time"
        onChange=${(v) => { setPermanent(v); setError(''); }} />
      ${!permanent ? html`<div class="form-grid">
        <${Field} label="Valid from">
          <input type="datetime-local" value=${start} disabled=${running} onInput=${(e) => { setStart(e.currentTarget.value); setError(''); }} />
        <//>
        <${Field} label="Valid until" error=${error}>
          <input type="datetime-local" value=${end} disabled=${running} onInput=${(e) => { setEnd(e.currentTarget.value); setError(''); }} />
        <//>
      </div>` : null}
      ${!editing ? html`<div class="muted small">${isCard
        ? 'After you press Add card, hold the card against the lock when asked.'
        : 'After you press Add fingerprint, place the finger on the sensor several times when asked.'}</div>` : null}
      ${running ? html`<div class="muted small row"><${Spinner} />Talking to the lock…</div>` : null}
    </form>`}
  <//>`;
}

const EXPECTED_PRESSES = 4;

function ScanProgress({ isCard, phase, presses }) {
  if (phase !== 'scan') {
    return html`<div class="stack">
      <div class="row"><${Icon} name="bluetooth" /><b>Connecting to the lock…</b></div>
      <div class="bar indeterminate"><i></i></div>
      <div class="muted small">${isCard ? "You'll be asked to hold the card against the lock in a moment."
        : "You'll be asked to place your finger on the sensor in a moment."}</div>
    </div>`;
  }
  if (isCard) {
    return html`<div class="stack">
      <${Banner} tone="info" icon="card" title="Hold the card against the lock now">
        <span class="small">Keep it there until the lock beeps.</span>
      <//>
      <div class="bar indeterminate"><i></i></div>
    </div>`;
  }
  const pct = Math.min(100, Math.round((presses / EXPECTED_PRESSES) * 100));
  return html`<div class="stack">
    <${Banner} tone="info" icon="finger" title=${presses === 0 ? 'Place your finger on the sensor' : 'Lift your finger, then place it again'}>
      <span class="small">${presses === 0 ? 'Press gently and hold until the lock beeps.'
        : presses >= EXPECTED_PRESSES ? 'Almost done. Keep going if the lock asks for more.'
        : 'Move it slightly each time so the whole fingerprint is captured.'}</span>
    <//>
    <div class="row small"><span>${presses} of about ${EXPECTED_PRESSES} presses</span><span class="spacer"></span><span class="muted">${pct}%</span></div>
    <div class="bar"><i style=${`width:${pct}%`}></i></div>
  </div>`;
}
