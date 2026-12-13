// Gateway setup: find gateways on the network, test the key, save and restart.
import { html, useEffect, useRef, useState } from '../../vendor/preact-htm.js';
import { useStore, request, toast } from '../api.js';
import { Icon, Button, Field, Banner, Badge, Spinner, Signal, duration, confirm } from '../ui.js';

const HEX32 = /^[0-9a-f]{32}$/;

export function GatewayView() {
  const status = useStore((s) => s.status);
  const [form, setForm] = useState(null);
  const [loadError, setLoadError] = useState(null);
  const [found, setFound] = useState(null);       // null = not searched
  const [searching, setSearching] = useState(false);
  const [test, setTest] = useState(null);         // {ok, error} | 'running'
  const [saving, setSaving] = useState(false);
  const [restarting, setRestarting] = useState(false);
  const [showKey, setShowKey] = useState(false);
  const [advanced, setAdvanced] = useState(false);

  useEffect(() => {
    request('gatewayGet', undefined, { expect: 'gatewaySettings', timeout: 10000 })
      .then((s) => {
        setForm(s);
        if (s.gateway_user !== 'admin' || s.gateway_pass !== 'admin') setAdvanced(true);
      })
      .catch((e) => setLoadError(e.message));
  }, []);

  // a restart drops the websocket; done once it has reconnected
  const connected = useStore((s) => s.connected);
  const sawDrop = useRef(false);
  useEffect(() => {
    if (!restarting) { sawDrop.current = false; return; }
    if (!connected) sawDrop.current = true;
    else if (sawDrop.current) {
      setRestarting(false);
      toast('Add-on restarted with the new gateway settings', 'ok');
    }
  }, [restarting, connected]);
  useEffect(() => {
    if (!restarting) return;
    const t = setTimeout(() => {
      if (!sawDrop.current) { setRestarting(false); toast('The add-on did not restart. Restart it from its Info tab.', 'bad'); }
    }, 30000);
    return () => clearTimeout(t);
  }, [restarting]);

  if (loadError) return html`<div class="page"><${Banner} tone="bad" title="Could not load the gateway settings">${loadError}<//></div>`;
  if (!form) return html`<div class="page center" style="padding-top:60px"><${Spinner} large /></div>`;

  const set = (k) => (e) => { setForm({ ...form, [k]: e.currentTarget.value }); setTest(null); };
  const noble = form.gateway === 'noble';
  const key = (form.gateway_key || '').trim().toLowerCase();
  const keyError = noble && key && !HEX32.test(key) ? 'The key is 32 characters, 0-9 and a-f' : null;
  const canTest = noble && form.gateway_host && HEX32.test(key);
  const payload = () => ({ ...form, gateway_key: key, gateway_port: parseInt(form.gateway_port) || 8080 });

  const discover = async () => {
    setSearching(true);
    try {
      const r = await request('gatewayDiscover', undefined, { timeout: 15000 });
      setFound(r.gateways || []);
    } catch (e) {
      toast(e.message, 'bad');
    }
    setSearching(false);
  };
  const runTest = async () => {
    setTest('running');
    try {
      setTest(await request('gatewayTest', payload(), { timeout: 20000 }));
    } catch (e) {
      setTest({ ok: false, error: e.message });
    }
  };
  const save = async () => {
    setSaving(true);
    try {
      const r = await request('gatewaySave', payload(), { timeout: 15000 });
      if (r.ok) {
        setRestarting(true);
      } else {
        toast(r.error || 'Could not save', 'bad');
      }
    } catch (e) {
      toast(e.message, 'bad');
    }
    setSaving(false);
  };

  return html`<div class="page" style="max-width:760px">
    <div class="page-head">
      <div>
        <h2>Bluetooth gateway</h2>
        <div class="sub">How the add-on reaches your locks</div>
      </div>
    </div>

    ${restarting ? html`<${Banner} tone="info" icon="refresh" title="Restarting the add-on…">This page reconnects by itself in a few seconds.<//>` : null}
    <${CurrentStatus} status=${status} />

    <div class="card stack">
      <div class="segmented" role="tablist">
        <button class=${noble ? 'on' : ''} onClick=${() => { setForm({ ...form, gateway: 'noble' }); setTest(null); }}>Network gateway (ESP32)</button>
        <button class=${!noble ? 'on' : ''} onClick=${() => { setForm({ ...form, gateway: 'none' }); setTest(null); }}>This machine's Bluetooth</button>
      </div>

      ${!noble ? html`<p class="muted" style="margin:12px 0 0">The add-on uses the Bluetooth adapter of the machine running Home Assistant.
        Locks must be in range of it, which is often the problem. A network gateway can sit next to the locks.</p>` : html`
        <div>
          <div class="row">
            <b class="spacer">Gateways on your network</b>
            <${Button} small icon="search" busy=${searching} onClick=${discover}>${found ? 'Search again' : 'Find gateways'}<//>
          </div>
          ${found && !found.length ? html`<p class="muted small">None found. mDNS may be blocked on your network; enter the address below instead.</p>` : null}
          ${found && found.length ? html`<div class="stack" style="margin-top:10px">${found.map((g) => html`
            <div class="row card" style="padding:10px 12px;box-shadow:none">
              <${Icon} name="router" />
              <div class="spacer"><b>${g.name}</b> <span class="muted mono">${g.host}:${g.port}</span></div>
              ${form.gateway_host === g.host && String(form.gateway_port) === String(g.port)
                ? html`<${Badge} tone="ok">Selected<//>`
                : html`<${Button} small onClick=${() => { setForm({ ...form, gateway_host: g.host, gateway_port: g.port }); setTest(null); }}>Use<//>`}
            </div>`)}</div>` : null}
        </div>

        <div class="form-grid" style="grid-template-columns:1fr 120px">
          <${Field} label="Address" hint="IP address or hostname of the gateway">
            <input type="text" value=${form.gateway_host} onInput=${set('gateway_host')} placeholder="192.168.1.50" autocomplete="off" />
          <//>
          <${Field} label="Port"><input type="number" value=${form.gateway_port} onInput=${set('gateway_port')} /><//>
        </div>
        <${Field} label="Key" error=${keyError}
          hint="32 characters. On the ESP32 gateway, type 'status' on its serial console to see it.">
          <div class="row" style="flex-wrap:nowrap">
            <input type=${showKey ? 'text' : 'password'} class="mono" value=${form.gateway_key} onInput=${set('gateway_key')} autocomplete="off" spellcheck="false" />
            <${Button} small kind="ghost" onClick=${() => setShowKey(!showKey)}>${showKey ? 'Hide' : 'Show'}<//>
          </div>
        <//>
        ${advanced ? html`<div class="form-grid">
          <${Field} label="Username"><input type="text" value=${form.gateway_user} onInput=${set('gateway_user')} autocomplete="off" /><//>
          <${Field} label="Password"><input type="password" value=${form.gateway_pass} onInput=${set('gateway_pass')} autocomplete="off" /><//>
        </div>` : html`<button class="btn ghost small" style="align-self:flex-start" onClick=${() => setAdvanced(true)}>Username and password…</button>`}

        ${test === 'running' ? html`<${Banner} tone="info" icon="refresh" title="Testing…">Logging in to the gateway.<//>`
          : test && test.ok ? html`<${Banner} tone="ok" title="Connection works">The gateway accepted the key.<//>`
          : test ? html`<${Banner} tone="bad" title="Connection failed">${test.error}<//>` : null}
      `}

      <div class="row" style="padding-top:12px;border-top:1px solid var(--line)">
        ${form.source === 'addon' ? html`<span class="muted small spacer">Saving here overrides the add-on's Configuration tab.</span>` : html`<span class="spacer"></span>`}
        ${noble ? html`<${Button} icon="check" disabled=${!canTest} busy=${test === 'running'} onClick=${runTest}>Test<//>` : null}
        <${Button} kind="primary" busy=${saving || restarting} disabled=${noble && !canTest} onClick=${save}>Save and restart<//>
      </div>
    </div>
  </div>`;
}

function CurrentStatus({ status }) {
  const g = status.gateway;
  const h = g.health || {};
  if (g.mode !== 'noble') {
    return html`<div class="card" style="margin-bottom:14px"><div class="row">
      <${Icon} name="bluetooth" /><b class="spacer">Currently using this machine's Bluetooth</b>
      ${status.startup === 1 ? html`<${Badge} tone="bad">Not working<//>` : status.startup === 0 ? html`<${Badge} tone="ok">Running<//>` : null}
    </div></div>`;
  }
  return html`<div class="card" style="margin-bottom:14px">
    <div class="row">
      <${Icon} name="router" />
      <b class="spacer">${h.name || 'Gateway'} <span class="muted mono" style="font-weight:400">${g.host}:${g.port}</span></b>
      ${h.reachable ? html`<${Badge} tone="ok" dot>Online<//>` : h.reachable === false ? html`<${Badge} tone="bad" dot>Unreachable<//>` : html`<${Badge}>Checking<//>`}
    </div>
    ${h.reachable ? html`<div class="meta" style="margin-top:8px">
      <span><${Icon} name=${h.network === 'wifi' ? 'wifi' : 'ethernet'} size=${15} />${h.network === 'wifi' ? 'WiFi (fallback)' : h.network === 'ethernet' ? 'Ethernet' : h.network}</span>
      ${h.uptime ? html`<span>Up ${duration(h.uptime)}</span>` : null}
      ${h.version ? html`<span>Firmware ${h.version}</span>` : null}
      <span>${h.clients ? 'Add-on connected' : 'Add-on not connected'}</span>
      <a href=${`http://${g.host}/`} target="_blank" rel="noopener">Gateway page ↗</a>
    </div>` : h.reachable === false ? html`<p class="muted small" style="margin:8px 0 0">${h.error ? `(${h.error}) ` : ''}It may be off, or on a different network.</p>` : null}
    ${h.reachable && h.details !== false ? html`<${Firmware} health=${h} />` : null}
    ${h.nearby && h.nearby.length ? html`<div class="table-wrap" style="margin-top:10px"><table>
      <thead><tr><th>Locks the gateway can hear</th><th>Signal</th><th class="hide-sm">State</th></tr></thead>
      <tbody>${h.nearby.map((l) => html`<tr>
        <td>${l.name || l.address}<div class="muted mono small">${l.address}</div></td>
        <td><${Signal} rssi=${l.rssi} /></td>
        <td class="hide-sm">${l.pairable ? html`<${Badge} tone="warn">Ready to pair<//>` : html`<span class="muted">Paired</span>`}</td>
      </tr>`)}</tbody>
    </table></div>` : null}
  </div>`;
}

// Firmware row: offers the firmware bundled with the add-on when it differs
// from what the gateway runs, and shows progress while it is sent.
function Firmware({ health }) {
  const [fw, setFw] = useState(null);
  const [progress, setProgress] = useState(null); // {stage, percent}
  const [result, setResult] = useState(null);     // {ok, version} | {ok:false, error}

  useEffect(() => {
    if (progress) return;
    request('gatewayFirmware', undefined, { timeout: 10000 }).then(setFw).catch(() => setFw(null));
  }, [health.version, health.board, progress]);

  const update = async () => {
    const ok = await confirm({
      title: `Update the gateway to firmware ${fw.available}?`,
      text: 'The gateway installs the new firmware alongside the current one and restarts into it. Locks are unreachable for about a minute. If the upload fails, it keeps running the current firmware.',
      confirmText: 'Update',
    });
    if (!ok) return;
    setResult(null);
    setProgress({ stage: 'Starting' });
    try {
      const r = await request('gatewayUpdate', undefined, {
        events: ['gatewayUpdateProgress'], onEvent: (_t, d) => setProgress(d), timeout: 240000,
      });
      setResult(r);
      if (r.ok) toast(`Gateway updated to firmware ${r.version}`, 'ok');
    } catch (e) {
      setResult({ ok: false, error: e.message });
    }
    setProgress(null);
  };

  if (progress) {
    const pct = progress.percent;
    return html`<div style="margin-top:12px">
      <div class="row"><${Spinner} /><b class="spacer">${progress.stage}${pct != null && progress.stage === 'Uploading' ? ` ${pct}%` : '…'}</b></div>
      <div class="bar" style="margin-top:8px"><i style=${{ width: (progress.stage === 'Uploading' ? pct : progress.stage === 'Authorising' || progress.stage === 'Starting' ? 2 : 100) + '%' }}></i></div>
      <p class="muted small" style="margin:6px 0 0">Keep this page open. The gateway restarts at the end.</p>
    </div>`;
  }
  return html`<div style="margin-top:12px">
    ${result && !result.ok ? html`<${Banner} tone="bad" title="Update failed">${result.error} The gateway is still on its previous firmware.<//>` : null}
    ${fw && fw.canUpdate ? html`<div class="row">
        <${Icon} name="refresh" />
        <span class="spacer">${fw.newer ? 'New firmware available' : 'Different firmware bundled'}: <b>${fw.available}</b> <span class="muted">(running ${fw.current})</span></span>
        <${Button} small kind=${fw.newer ? 'primary' : ''} onClick=${update}>${fw.newer ? 'Update' : 'Install'}<//>
      </div>`
      : fw && fw.reason ? html`<p class="muted small" style="margin:0">${fw.reason}</p>`
      : fw && fw.current ? html`<p class="muted small" style="margin:0">Firmware ${fw.current} is up to date.</p>` : null}
  </div>`;
}
