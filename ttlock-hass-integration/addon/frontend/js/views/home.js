// Home: gateway health, paired locks, locks ready to pair, and locks that are
// still paired to another account (usually the TTLock app).
import { html, useState } from '../../vendor/preact-htm.js';
import { useStore, request, send, toast, useActivity } from '../api.js';
import { Icon, Button, Badge, Banner, Battery, Signal, timeAgo, duration, ActivityPanel } from '../ui.js';

const WEAK_RSSI = -85;

export function HomeView() {
  const status = useStore((s) => s.status);
  const { locks, foreign = [], hidden = [], scan, startup, gateway } = status;
  const paired = locks.filter((l) => l.paired);
  const pairable = locks.filter((l) => !l.paired);
  const nearby = (gateway.health && gateway.health.nearby) || [];
  const heard = (address) => nearby.find((x) => x.address === address.toUpperCase()) || {};
  const scanning = scan === 1;
  const nothing = !paired.length && !pairable.length && !foreign.length;

  return html`<div class="page">
    <${GatewayBanner} status=${status} />

    <div class="page-head">
      <div>
        <h2>Locks</h2>
        <div class="sub">${paired.length ? `${paired.length} paired` : 'No locks paired yet'}${scanning ? ' · scanning…' : ''}</div>
      </div>
      <${Button} icon="search" busy=${scanning} disabled=${startup === 2}
        onClick=${() => { try { send('scan'); } catch (e) { toast(e.message, 'bad'); } }}>
        ${scanning ? 'Scanning' : 'Scan for locks'}
      <//>
    </div>

    ${nothing ? html`<${EmptyState} scanning=${scanning} startup=${startup} />` : null}

    ${paired.length ? html`
      <div class="section-title">Your locks <span class="count">${paired.length}</span></div>
      <div class="grid">${paired.map((l) => html`<${PairedLock} key=${l.address} lock=${l} busyAll=${scanning} />`)}</div>` : null}

    ${pairable.length ? html`
      <div class="section-title">Ready to pair <span class="count">${pairable.length}</span></div>
      <div class="grid">${pairable.map((l) => html`<${PairableLock} key=${l.address} lock=${l} busyAll=${scanning} />`)}</div>` : null}

    ${foreign.length ? html`
      <div class="section-title">Paired to another account <span class="count">${foreign.length}</span></div>
      <div class="grid">${foreign.map((l) => html`<${ForeignLock} key=${l.address} lock=${{ ...l, name: l.name || heard(l.address).name }} rssi=${heard(l.address).rssi ?? l.rssi} />`)}</div>` : null}

    ${hidden.length ? html`<${HiddenLocks} hidden=${hidden} />` : null}

    <p class="muted small center" style="margin-top:32px">TTLock add-on ${status.version || ''}</p>
  </div>`;
}

function GatewayBanner({ status }) {
  const { gateway, startup, lastError } = status;
  const h = gateway.health || {};
  const setup = html`<a class="btn small" href="#/gateway">Gateway settings</a>`;
  if (startup === 2) {
    return html`<${Banner} tone="warn" title="Set up your Bluetooth gateway" action=${html`<a class="btn primary small" href="#/gateway">Set up</a>`}>
      The add-on is set to use a network gateway, but its address or key is missing.
    <//>`;
  }
  if (startup === 1) {
    return html`<${Banner} tone="bad" title="Bluetooth did not start" action=${setup}>
      ${gateway.mode === 'noble' ? 'The gateway connection failed during startup.' : 'No usable Bluetooth adapter was found on this machine. Use an ESP32 gateway instead.'}
      ${lastError ? html`<div class="small mono" style="margin-top:4px">${lastError}</div>` : null}
    <//>`;
  }
  if (gateway.mode !== 'noble') {
    return html`<${Banner} tone="info" title="Using this machine's Bluetooth" action=${setup}>
      Locks must be within range of your Home Assistant machine. An ESP32 gateway can be placed nearer the locks.
    <//>`;
  }
  if (h.reachable === false) {
    return html`<${Banner} tone="bad" title=${`Can't reach the gateway at ${gateway.host}`} action=${setup}>
      ${h.error ? `(${h.error}) ` : ''}Check that it is powered and on the network.
    <//>`;
  }
  if (h.reachable) {
    const via = h.network === 'ethernet' ? 'Ethernet' : h.network === 'wifi' ? 'WiFi' : h.details === false ? 'answering on port ' + gateway.port : h.network || 'network';
    return html`<div class="banner ok">
      <${Icon} name=${h.network === 'wifi' ? 'wifi' : h.network === 'ethernet' ? 'ethernet' : 'router'} />
      <div class="grow"><b>Gateway ${h.name || gateway.host} is online</b>
        <span class="muted small">${gateway.host} · ${via}${h.uptime ? ` · up ${duration(h.uptime)}` : ''}${h.version ? ` · firmware ${h.version}` : ''}</span></div>
      <a class="btn ghost small" href="#/gateway">Details</a>
    </div>`;
  }
  return html`<${Banner} tone="info" title=${`Gateway ${gateway.host}`} action=${setup}>Checking…<//>`;
}

function EmptyState({ scanning, startup }) {
  return html`<div class="card empty">
    <div class="art"><${Icon} name="lock" size=${30} /></div>
    <h3>${scanning ? 'Looking for locks…' : 'No locks found yet'}</h3>
    <p class="muted" style="margin:0">To add a lock:</p>
    <ol class="steps muted">
      <li>If it's set up in the TTLock app, delete it there first (or factory-reset it). A lock can only belong to one account.</li>
      <li>Put the gateway within a few metres of the lock.</li>
      <li>Touch the lock's keypad to wake it, then press <b>Scan for locks</b>.</li>
      <li>When it appears under <b>Ready to pair</b>, press <b>Pair</b> while it's still awake.</li>
    </ol>
    ${startup === 2 ? html`<p><a class="btn primary" href="#/gateway">Set up the gateway first</a></p>` : null}
  </div>`;
}

function lockState(lock) {
  if (lock.locked === 0) return { label: 'Locked', tone: 'ok', icon: 'lock' };
  if (lock.locked === 1) return { label: 'Unlocked', tone: 'warn', icon: 'unlock' };
  return { label: 'Unknown', tone: '', icon: 'lock' };
}

function PairedLock({ lock, busyAll }) {
  const [busy, setBusy] = useState(false);
  const activity = useActivity(lock.address);
  // also busy when the command came from elsewhere (Home Assistant, another browser)
  const moving = busy || !!(activity && /^(Unlocking|Locking)$/.test(activity.label));
  const st = lockState(lock);
  const act = async (action) => {
    setBusy(true);
    try {
      await request(action, { address: lock.address }, {
        expect: 'lockStatus',
        match: (d) => d.address === lock.address && d.locked === (action === 'lock' ? 0 : 1),
        timeout: 60000,
      });
      toast(`${lock.name} ${action === 'lock' ? 'locked' : 'unlocked'}`, 'ok');
    } catch (e) {
      toast(e.message, 'bad');
    }
    setBusy(false);
  };
  const base = `#/lock/${encodeURIComponent(lock.address)}`;
  return html`<div class="card">
    <div class="card-head">
      <span class=${'lock-icon ' + (st.tone || 'muted')}><${Icon} name=${st.icon} size=${24} /></span>
      <div class="grow">
        <h3 title=${lock.name}>${lock.name}</h3>
        <div class="meta"><span><${Battery} level=${lock.battery} /></span><span><${Signal} rssi=${lock.rssi} /></span></div>
      </div>
      <${Badge} tone=${st.tone} dot>${st.label}<//>
    </div>
    <div class="big-action">
      ${lock.locked === 0
        ? html`<${Button} kind="primary" icon="unlock" busy=${moving} disabled=${busyAll || moving} onClick=${() => act('unlock')}>Unlock<//>`
        : html`<${Button} kind="primary" icon="lock" busy=${moving} disabled=${busyAll || moving} onClick=${() => act('lock')}>Lock<//>`}
      ${lock.locked === -1 || lock.locked === undefined ? html`<div class="row" style="margin-top:8px">
        <${Button} small icon="unlock" disabled=${busy || busyAll} onClick=${() => act('unlock')}>Unlock<//></div>` : null}
    </div>
    <${ActivityPanel} compact activity=${activity} />
    <div class="card-actions">
      <a class="btn small" href=${base + '/credentials'}><${Icon} name="key" size=${16} />Access</a>
      <a class="btn small" href=${base + '/log'}><${Icon} name="history" size=${16} />Activity</a>
      <span class="spacer"></span>
      <a class="btn small ghost" href=${base + '/settings'} title="Settings"><${Icon} name="cog" size=${16} /></a>
    </div>
  </div>`;
}

function PairableLock({ lock, busyAll }) {
  const [busy, setBusy] = useState(false);
  const activity = useActivity(lock.address);
  const pair = async () => {
    setBusy(true);
    try {
      await request('pair', { address: lock.address }, {
        expect: 'status',
        match: (d) => d.locks.some((l) => l.address === lock.address && l.paired),
        timeout: 120000,
      });
      toast(`${lock.name} paired. It will appear in Home Assistant through MQTT.`, 'ok', 8000);
    } catch (e) {
      toast(e.message, 'bad', 15000);
    }
    setBusy(false);
  };
  const weak = lock.rssi && lock.rssi < WEAK_RSSI;
  return html`<div class="card tone-warn">
    <div class="card-head">
      <span class="lock-icon warn"><${Icon} name="link" size=${24} /></span>
      <div class="grow">
        <h3>${lock.name}</h3>
        <div class="meta"><span class="mono">${lock.address}</span><span><${Signal} rssi=${lock.rssi} /></span></div>
      </div>
    </div>
    ${weak ? html`<p class="small" style="color:var(--warn);margin:12px 0 0">Weak signal: pairing may fail. Move the gateway closer first.</p>` : null}
    ${busy ? html`<div style="margin-top:12px"><${ActivityPanel} activity=${activity} idleText="Starting…" slowAfter=${40} /></div>`
      : html`<p class="muted small" style="margin:10px 0 0">Touch the keypad to keep the lock awake while pairing. It takes about 20 seconds.</p>`}
    <div class="card-actions">
      <span class="spacer"></span>
      <${Button} kind="primary" icon="link" busy=${busy} disabled=${busyAll} onClick=${pair}>${busy ? 'Pairing…' : 'Pair'}<//>
    </div>
  </div>`;
}

function ForeignLock({ lock, rssi }) {
  return html`<div class="card tone-muted">
    <div class="card-head">
      <span class="lock-icon muted"><${Icon} name="lock" size=${24} /></span>
      <div class="grow">
        <h3 title=${lock.address}>${lock.name || 'Unnamed lock'}</h3>
        <div class="meta">
          ${lock.battery >= 0 ? html`<span><${Battery} level=${lock.battery} /></span>` : null}
          <span><${Signal} rssi=${rssi} /></span>
        </div>
      </div>
    </div>
    <p class="muted small" style="margin:12px 0 0">
      This lock belongs to another account, usually the TTLock app. If it's yours, delete it in the app (or factory-reset it),
      wake it, and scan again. ${lock.lastSeen ? html`<span>Seen ${timeAgo(lock.lastSeen)}.</span>` : null}
    </p>
    <div class="card-actions">
      <span class="spacer"></span>
      <${Button} small kind="ghost" onClick=${() => {
        try { send('hideLock', { address: lock.address, name: lock.name }); toast(`${lock.name || lock.address} hidden`, 'ok'); }
        catch (e) { toast(e.message, 'bad'); }
      }}>Not mine – hide<//>
    </div>
  </div>`;
}

// Locks the user said aren't theirs (a neighbour's, say), with a way back.
function HiddenLocks({ hidden }) {
  const [open, setOpen] = useState(false);
  return html`<div style="margin-top:20px">
    <button class="btn ghost small" onClick=${() => setOpen(!open)}>
      ${hidden.length} ${hidden.length === 1 ? 'lock' : 'locks'} hidden (not yours) · ${open ? 'Hide list' : 'Show'}
    </button>
    ${open ? html`<div class="card" style="margin-top:8px;padding:8px 12px">${hidden.map((l) => html`
      <div class="row" style="padding:6px 0">
        <span class="spacer">${l.name || 'Unnamed lock'} <span class="muted mono small">${l.address}</span></span>
        <${Button} small onClick=${() => { try { send('unhideLock', { address: l.address }); } catch (e) { toast(e.message, 'bad'); } }}>Show again<//>
      </div>`)}</div>` : null}
  </div>`;
}
