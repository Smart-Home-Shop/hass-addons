// Lock pages: a header with the lock's state, tabs, and the selected tab's view.
import { html } from '../../vendor/preact-htm.js';
import { useStore, useActivity } from '../api.js';
import { Icon, Battery, Signal, Badge, Button, ActivityPanel } from '../ui.js';
import { CredentialsView } from './credentials.js';
import { LockSettingsView } from './lock-settings.js';
import { OperationsView } from './operations.js';

const TABS = [
  { id: 'credentials', label: 'Access' },
  { id: 'log', label: 'Activity' },
  { id: 'settings', label: 'Settings' },
];

export function LockPage({ address, tab }) {
  const lock = useStore((s) => s.status && s.status.locks.find((l) => l.address === address));
  const activity = useActivity(address);
  if (!lock || !lock.paired) {
    return html`<div class="page"><div class="card empty">
      <div class="art"><${Icon} name="search" size=${30} /></div>
      <h3>Lock not available</h3>
      <p class="muted">It isn't paired with this add-on, or hasn't been seen since the add-on started.</p>
      <a class="btn primary" href="#/">Back to locks</a>
    </div></div>`;
  }
  const View = tab === 'settings' ? LockSettingsView : tab === 'log' ? OperationsView : CredentialsView;
  return html`<div class="page">
    <div class="page-head">
      <div>
        <h2>${lock.name}</h2>
        <div class="meta">
          <span class="mono">${lock.address}</span>
          <span><${Battery} level=${lock.battery} /></span>
          <span><${Signal} rssi=${lock.rssi} /></span>
          ${lock.locked === 0 ? html`<${Badge} tone="ok" dot>Locked<//>` : lock.locked === 1 ? html`<${Badge} tone="warn" dot>Unlocked<//>` : null}
        </div>
      </div>
    </div>
    ${tab === 'settings' ? html`<${ActivityPanel} compact activity=${activity} />` : null}
    <nav class="tabs">
      ${TABS.map((t) => html`<a href=${`#/lock/${encodeURIComponent(address)}/${t.id}`} class=${t.id === (tab || 'credentials') ? 'on' : ''}>${t.label}</a>`)}
    </nav>
    <${View} lock=${lock} />
  </div>`;
}
