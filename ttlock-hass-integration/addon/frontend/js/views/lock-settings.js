// Lock settings tab: auto-lock time, sound, passage mode, keypad, deleting access, unpair/factory reset.
import { html, useState, useEffect, useRef } from '../../vendor/preact-htm.js';
import { request, toast } from '../api.js';
import { Icon, Button, Switch, Banner, Badge, confirm } from '../ui.js';
import { AdvancedSettings, ClearAccess, WirelessKeypads, useLockConfig } from './lock-advanced.js';

const AUTOLOCK_MAX = 60;
const PRESETS = [0, 5, 10, 15, 30, 60];

// autoLockTime is seconds, 0 = off; undefined or -1 means it hasn't been read.
const knownSeconds = (v) => (typeof v === 'number' && v >= 0 ? v : null);
const secondsText = (s) => (s === 0 ? 'Off' : s === 1 ? '1 second' : `${s} seconds`);

export function LockSettingsView({ lock }) {
  const { address } = lock;
  const savedAuto = knownSeconds(lock.autoLockTime);
  const savedAudio = typeof lock.audio === 'boolean' ? lock.audio : null;

  // draft holds only the keys the user has edited and that differ from the lock.
  const [draft, setDraft] = useState({});
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [unpairing, setUnpairing] = useState(false);
  const [unpairError, setUnpairError] = useState('');
  const lockConfig = useLockConfig(address);
  const mounted = useRef(true);
  useEffect(() => () => { mounted.current = false; }, []);

  // Another lock: start clean.
  useEffect(() => { setDraft({}); setError(''); setUnpairError(''); }, [address]);

  // Drop edits the lock now matches (after a save, or a change made elsewhere).
  // Edits that still differ are kept, so a lockStatus push never overwrites them.
  useEffect(() => {
    setDraft((d) => {
      let n = d;
      if ('autolock' in d && d.autolock === savedAuto) { n = { ...n }; delete n.autolock; }
      if ('audio' in d && d.audio === savedAudio) { n = { ...n }; delete n.audio; }
      return n;
    });
  }, [savedAuto, savedAudio, draft]);

  const autoVal = 'autolock' in draft ? draft.autolock : (savedAuto === null ? 0 : savedAuto);
  const audioVal = 'audio' in draft ? draft.audio : !!savedAudio;
  const autoMax = Math.max(AUTOLOCK_MAX, savedAuto || 0);

  const changes = {};
  if (lock.hasAutoLock && 'autolock' in draft && draft.autolock !== savedAuto) changes.autolock = draft.autolock;
  if (lock.hasAudio && 'audio' in draft && draft.audio !== savedAudio) changes.audio = draft.audio;
  const dirty = Object.keys(changes).length > 0;
  const busy = saving || unpairing;

  const setAuto = (v) => setDraft((d) => ({ ...d, autolock: Math.round(+v) }));
  const setAudio = (v) => setDraft((d) => ({ ...d, audio: !!v }));

  async function save() {
    const sent = { ...changes };
    setSaving(true);
    setError('');
    try {
      const reply = await request('settings', { address, settings: sent }, { timeout: 120000 });
      const applied = (reply && reply.settings) || {};
      const failed = Object.keys(sent).filter((k) => applied[k] !== true);
      if (!mounted.current) return;
      // Clear what was applied, unless the user has changed it again meanwhile.
      setDraft((d) => {
        const n = { ...d };
        for (const k of Object.keys(sent)) if (applied[k] === true && n[k] === sent[k]) delete n[k];
        return n;
      });
      if (failed.length) {
        setError(failed.map((k) => (k === 'autolock' ? 'The auto-lock time was not saved.' : 'The sound setting was not saved.')).join(' '));
      } else {
        toast('Settings saved', 'ok');
      }
    } catch (e) {
      if (mounted.current) setError(e.message);
      else toast(e.message, 'bad');
    } finally {
      if (mounted.current) setSaving(false);
    }
  }

  async function unpair() {
    const ok = await confirm({
      title: `Unpair and reset ${lock.name}?`,
      text: 'The lock will be restored to its factory settings and removed from this add-on and Home Assistant. ' +
        'Every PIN, card and fingerprint stored on it will be permanently deleted. ' +
        'To use it again you will have to pair it again. This cannot be undone.',
      confirmText: 'Unpair and reset',
      danger: true,
    });
    if (!ok) return;
    setUnpairing(true);
    setUnpairError('');
    try {
      // No direct reply: wait for a status update without this lock as paired.
      await request('unpair', { address }, {
        expect: 'status',
        match: (d) => !!d && Array.isArray(d.locks) && !d.locks.some((l) => l.address === address && l.paired),
        timeout: 120000,
      });
      toast(`${lock.name} has been reset and unpaired`, 'ok');
      window.location.hash = '#/';
    } catch (e) {
      if (mounted.current) {
        setUnpairing(false);
        setUnpairError(e.message);
      } else {
        toast(e.message, 'bad');
      }
    }
  }

  const autoLabel = secondsText(autoVal);

  return html`<div class="stack">
    <div class="card">
      <div class="card-head">
        <span class=${'lock-icon' + (lock.hasAutoLock ? '' : ' muted')}><${Icon} name="clock" /></span>
        <div class="grow">
          <h3>Auto-lock</h3>
          <div class="muted small">Locks the door again by itself after it has been unlocked.</div>
        </div>
        ${lock.hasAutoLock && savedAuto !== null && !('autolock' in changes)
          ? html`<${Badge} tone=${savedAuto ? 'ok' : ''}>${savedAuto ? `${savedAuto} s` : 'Off'}<//>` : null}
      </div>
      ${lock.hasAutoLock ? html`
        <div style="margin-top:18px">
          <div class="row">
            <span class="muted small">Lock again after</span>
            <span class="spacer"></span>
            <b>${autoLabel}</b>
          </div>
          <input type="range" min="0" max=${autoMax} step="1" value=${autoVal} disabled=${busy}
            aria-label="Auto-lock delay in seconds" aria-valuetext=${autoLabel}
            onInput=${(e) => setAuto(e.currentTarget.value)} />
          <div class="row small muted"><span>Off</span><span class="spacer"></span><span>${autoMax} s</span></div>
          <div class="segmented" role="group" aria-label="Quick choices" style="margin-top:10px">
            ${PRESETS.filter((p) => p <= autoMax).map((p) => html`
              <button type="button" class=${p === autoVal ? 'on' : ''} aria-pressed=${p === autoVal} disabled=${busy}
                onClick=${() => setAuto(p)}>${p === 0 ? 'Off' : `${p}s`}</button>`)}
          </div>
          ${savedAuto === null
            ? html`<p class="muted small" style="margin:10px 0 0">The current setting hasn't been read from the lock yet.</p>`
            : 'autolock' in changes
              ? html`<p class="muted small" style="margin:10px 0 0">Currently ${secondsText(savedAuto).toLowerCase()} on the lock.</p>`
              : null}
        </div>`
      : html`<p class="muted small" style="margin:12px 0 0">This lock doesn't support auto-lock.</p>`}
    </div>

    <div class="card">
      <div class="card-head">
        <span class=${'lock-icon' + (lock.hasAudio ? '' : ' muted')}><${Icon} name=${audioVal ? 'volume' : 'mute'} /></span>
        <div class="grow">
          <h3>Sound</h3>
          <div class="muted small">Beeps when keys are pressed and when the lock opens or closes.</div>
        </div>
      </div>
      <div style="margin-top:14px">
        <${Switch} label="Keypad and lock sounds" checked=${lock.hasAudio ? audioVal : false}
          disabled=${!lock.hasAudio || busy} onChange=${setAudio} />
      </div>
      ${lock.hasAudio ? null : html`<p class="muted small" style="margin:10px 0 0">This lock doesn't let you turn its sounds off.</p>`}
    </div>

    ${error ? html`<${Banner} tone="bad" title="Couldn't save all settings">${error}<//>` : null}

    <div class="row">
      <span class="spacer"></span>
      ${dirty && !saving ? html`<${Button} kind="ghost" onClick=${() => { setDraft({}); setError(''); }}>Discard<//>` : null}
      <${Button} kind="primary" icon="check" busy=${saving} disabled=${!dirty || busy} onClick=${save}>
        ${saving ? 'Saving…' : 'Save changes'}
      <//>
    </div>

    <div class="section-title">Schedule and keypad</div>
    <${AdvancedSettings} lock=${lock} lockConfig=${lockConfig} disabled=${busy} />
    ${(lock.features || []).includes('WIRELESS_KEYBOARD') ? html`<${WirelessKeypads} lock=${lock} disabled=${busy} />` : null}

    <div class="section-title">Danger zone</div>
    <${ClearAccess} lock=${lock} disabled=${busy} />
    <div class="card tone-bad">
      <div class="card-head">
        <span class="lock-icon bad"><${Icon} name="unpair" /></span>
        <div class="grow">
          <h3>Unpair and reset lock</h3>
          <div class="muted small">
            Restores the lock to its factory settings and removes it from this add-on.
            All PINs, cards and fingerprints stored on the lock are deleted.
          </div>
        </div>
      </div>
      ${unpairing ? html`
        <div style="margin-top:14px">
          <div class="bar indeterminate"><i></i></div>
          <p class="small muted" style="margin:6px 0 0">Resetting the lock. Keep it close to the gateway; this can take up to two minutes.</p>
        </div>` : null}
      ${unpairError ? html`<div style="margin-top:14px"><${Banner} tone="bad" title="The lock was not reset">${unpairError}<//></div>` : null}
      <div class="card-actions">
        <${Button} kind="danger" icon="unpair" busy=${unpairing} disabled=${busy} onClick=${unpair}>
          ${unpairing ? 'Resetting…' : 'Unpair and reset'}
        <//>
      </div>
    </div>
  </div>`;
}
