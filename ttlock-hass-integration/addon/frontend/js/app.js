// App shell: hash router, top bar, toasts, confirm dialog.
//   #/                          home: locks and their state
//   #/gateway                   gateway setup
//   #/notifications             where lock events are sent
//   #/lock/<address>/<tab>      lock pages: credentials | settings | log
import { html, render, useEffect, useState } from '../vendor/preact-htm.js';
import { useStore, dismissToast } from './api.js';
import { Icon, IconButton, ConfirmHost, Spinner } from './ui.js';
import { HomeView } from './views/home.js';
import { GatewayView } from './views/gateway.js';
import { NotificationsView } from './views/notifications.js';
import { LockPage } from './views/lock.js';

function parseRoute() {
  const parts = (window.location.hash.replace(/^#\/?/, '') || '').split('/').filter(Boolean).map(decodeURIComponent);
  if (parts[0] === 'gateway') return { name: 'gateway' };
  if (parts[0] === 'notifications') return { name: 'notifications' };
  if (parts[0] === 'lock' && parts[1]) return { name: 'lock', address: parts[1], tab: parts[2] || 'credentials' };
  return { name: 'home' };
}

export function navigate(path) {
  window.location.hash = '#' + path;
}

function useRoute() {
  const [route, setRoute] = useState(parseRoute);
  useEffect(() => {
    const fn = () => { setRoute(parseRoute()); window.scrollTo(0, 0); };
    window.addEventListener('hashchange', fn);
    return () => window.removeEventListener('hashchange', fn);
  }, []);
  return route;
}

function Toasts() {
  const toasts = useStore((s) => s.toasts);
  return html`<div class="toasts" role="status">
    ${toasts.map((t) => html`<div class=${'toast ' + t.kind} key=${t.id}>
      <${Icon} name=${t.kind === 'bad' ? 'alert' : t.kind === 'ok' ? 'check' : 'info'} />
      <div class="grow">${t.text}</div>
      <button onClick=${() => dismissToast(t.id)} aria-label="Dismiss">×</button>
    </div>`)}
  </div>`;
}

function TopBar({ route }) {
  const status = useStore((s) => s.status);
  const lock = route.name === 'lock' && status ? status.locks.find((l) => l.address === route.address) : null;
  const title = route.name === 'gateway' ? 'Gateway' : route.name === 'notifications' ? 'Notifications' : lock ? lock.name : 'TTLock';
  return html`<header class="topbar">
    ${route.name === 'home'
      ? html`<span class="lock-icon" style="width:36px;height:36px;border-radius:10px"><${Icon} name="lock" /></span>`
      : html`<${IconButton} icon="back" title="Back" onClick=${() => navigate('/')} />`}
    <h1>${title}</h1>
    ${route.name === 'home' ? html`<${IconButton} icon="bell" title="Notifications" onClick=${() => navigate('/notifications')} />
      <${IconButton} icon="router" title="Gateway" onClick=${() => navigate('/gateway')} />` : null}
  </header>`;
}

function App() {
  const route = useRoute();
  const connected = useStore((s) => s.connected);
  const hasStatus = useStore((s) => !!s.status);
  let body;
  if (!hasStatus) {
    body = html`<div class="page center" style="padding-top:80px">
      <${Spinner} large />
      <p class="muted">${connected ? 'Loading…' : 'Connecting to the add-on…'}</p>
    </div>`;
  } else if (route.name === 'gateway') {
    body = html`<${GatewayView} />`;
  } else if (route.name === 'notifications') {
    body = html`<${NotificationsView} />`;
  } else if (route.name === 'lock') {
    body = html`<${LockPage} address=${route.address} tab=${route.tab} />`;
  } else {
    body = html`<${HomeView} />`;
  }
  return html`
    <${TopBar} route=${route} />
    ${hasStatus && !connected ? html`<div class="page" style="padding-bottom:0"><div class="banner warn"><${Icon} name="alert" />
      <div class="grow"><b>Reconnecting to the add-on…</b>The add-on may be restarting.</div></div></div>` : null}
    ${body}
    <${Toasts} />
    <${ConfirmHost} />`;
}

render(html`<${App} />`, document.getElementById('app'));
