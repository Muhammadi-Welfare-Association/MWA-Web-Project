import { useCallback, useEffect, useState } from 'react';
import { auth } from '../firebase/firebase.js';
import './notification-settings.css';
async function api(body) {
  const user = auth.currentUser;
  if (!user) throw Error('Sign in again.');
  const response = await fetch('/api/khadim-settings', {
    method: body ? 'POST' : 'GET',
    cache: 'no-store',
    headers: {
      Authorization: 'Bearer ' + (await user.getIdToken()),
      ...(body ? { 'Content-Type': 'application/json' } : {})
    },
    ...(body ? { body: JSON.stringify(body) } : {})
  });
  const result = await response.json();
  if (!response.ok) throw Error(result.error || 'MWA Khadim settings could not be loaded.');
  return result;
}
export function KhadimSwitch({ settings, busy, onChange }) {
  return (
    <article className="notification-rule">
      <div className="notification-row">
        <h3>MWA Khadim</h3>
        <label className="notification-check">
          <input
            type="checkbox"
            role="switch"
            aria-label="MWA Khadim on the public website"
            aria-describedby="khadim-switch-help"
            checked={settings.enabled}
            disabled={busy}
            onChange={(e) => onChange(e.target.checked)}
          />{' '}
          {settings.enabled ? 'On' : 'Off'}
        </label>
      </div>
      <p id="khadim-switch-help">
        When off, new questions are refused straight away and the helper is hidden the next time a
        page loads. Website forms keep working.
      </p>
      <p>
        Questions answered today: {settings.usage.today} of {settings.usage.limit}. The count resets
        at midnight Sydney time. Conversations are not stored.
      </p>
      {settings.updatedAt && (
        <p>
          Last changed{' '}
          {new Date(settings.updatedAt).toLocaleString('en-AU', { timeZone: 'Australia/Sydney' })}.
          See the Audit log for who changed it.
        </p>
      )}
    </article>
  );
}
export default function KhadimSettings({ request = api }) {
  const [settings, setSettings] = useState(null),
    [busy, setBusy] = useState(true),
    [error, setError] = useState('');
  const run = useCallback(
    async (body) => {
      setBusy(true);
      setError('');
      try {
        setSettings(await request(body));
      } catch (e) {
        setError(e.message || 'Please try again.');
      } finally {
        setBusy(false);
      }
    },
    [request]
  );
  useEffect(() => {
    run();
  }, [run]);
  return (
    <div className="notification-settings" aria-busy={busy}>
      <h2>MWA Khadim</h2>
      <p>Control the public website helper. It only uses information visitors can already see.</p>
      {error && (
        <p role="alert">
          {error}{' '}
          <button type="button" className="lb lb-default" disabled={busy} onClick={() => run()}>
            Reload
          </button>
        </p>
      )}
      {settings ? (
        <KhadimSwitch
          settings={settings}
          busy={busy}
          onChange={(enabled) => run({ enabled, revision: settings.revision })}
        />
      ) : (
        busy && <p role="status">Loading…</p>
      )}
    </div>
  );
}
