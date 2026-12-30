// Notifications: send lock events (unlocks, failed attempts, locks) to a Home
// Assistant notification target. The add-on only names the target; Home
// Assistant delivers it (phone app, Telegram, email, a script, ...).
import { html, useEffect, useState } from '../../vendor/preact-htm.js';
import { request, toast } from '../api.js';
import { Button, Field, Banner, Spinner, Switch } from '../ui.js';

const TARGET = /^[a-z0-9_]+\.[a-z0-9_]+$/;

export function NotificationsView() {
  const [form, setForm] = useState(null);
  const [saved, setSaved] = useState(null);
  const [targets, setTargets] = useState([]);
  const [loadError, setLoadError] = useState(null);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);

  useEffect(() => {
    request('notifyGet', undefined, { timeout: 15000 })
      .then((d) => { setForm(d.settings); setSaved(d.settings); setTargets(d.targets || []); })
      .catch((e) => setLoadError(e.message));
  }, []);

  if (loadError) return html`<div class="page"><${Banner} tone="bad" title="Could not load the notification settings">${loadError}<//></div>`;
  if (!form) return html`<div class="page center" style="padding-top:60px"><${Spinner} large /></div>`;

  const target = (form.target || '').trim().toLowerCase();
  const targetError = target && !TARGET.test(target) ? 'It looks like notify.name' : null;
  const dirty = JSON.stringify({ ...form, target }) !== JSON.stringify(saved);
  const setEvent = (k) => (v) => setForm({ ...form, events: { ...form.events, [k]: v } });

  const save = async () => {
    setSaving(true);
    try {
      const r = await request('notifySave', { target, events: form.events }, { timeout: 10000 });
      setForm(r.settings);
      setSaved(r.settings);
      toast(r.settings.target ? `Lock events will be sent to ${r.settings.target}` : 'Notifications switched off', 'ok');
    } catch (e) {
      toast(e.message, 'bad');
    }
    setSaving(false);
  };

  const test = async () => {
    setTesting(true);
    try {
      await request('notifyTest', { target }, { timeout: 20000 });
      toast(`Test message sent to ${target}`, 'ok');
    } catch (e) {
      toast(e.message, 'bad', 15000);
    }
    setTesting(false);
  };

  return html`<div class="page" style="max-width:760px">
    <div class="page-head"><div>
      <h2>Notifications</h2>
      <div class="sub">Get a message when a lock is used</div>
    </div></div>

    <div class="card" style="display:flex;flex-direction:column;gap:16px">
      <${Field} label="Send to" error=${targetError}
        hint="A notify entity or action in Home Assistant, such as notify.mobile_app_my_phone or a Telegram notifier. Any other action works too (script.door_alert): it is called with a title and a message. Leave empty for no notifications.">
        <input type="text" class="mono" list="notify-targets" value=${form.target} placeholder="notify.…"
          autocomplete="off" spellcheck="false" autocapitalize="off"
          onInput=${(e) => setForm({ ...form, target: e.currentTarget.value })} />
        <datalist id="notify-targets">
          ${targets.map((t) => html`<option value=${t.id}>${t.name !== t.id ? t.name : ''}</option>`)}
        </datalist>
      <//>

      <div>
        <div style="font-size:13px;font-weight:600;margin-bottom:8px">Tell me when</div>
        <div style="display:flex;flex-direction:column;gap:10px">
          <${Switch} checked=${!!form.events.unlock} onChange=${setEvent('unlock')} label="The lock is unlocked (PIN, card, fingerprint, key, app)" />
          <${Switch} checked=${!!form.events.failed} onChange=${setEvent('failed')} label="An attempt is refused (wrong PIN, unknown card or fingerprint)" />
          <${Switch} checked=${!!form.events.lock} onChange=${setEvent('lock')} label="The lock is locked by someone" />
        </div>
      </div>

      <p class="muted small" style="margin:0">
        The message names the lock, what happened and when, and the name you gave a card or fingerprint. PIN digits are never sent.
        Events from the last half hour arrive one by one; an older backlog arrives as one summary.
      </p>

      <div class="row" style="padding-top:12px;border-top:1px solid var(--line)">
        <span class="spacer"></span>
        <${Button} icon="check" disabled=${!target || !!targetError} busy=${testing} onClick=${test}>Send a test<//>
        <${Button} kind="primary" busy=${saving} disabled=${!dirty || !!targetError} onClick=${save}>Save<//>
      </div>
    </div>
  </div>`;
}
