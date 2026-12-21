import React, { useEffect, useState } from 'react';

const fields = [
  ['entryConfirmation', 'Entry confirmation'],
  ['eligibilityDecision', 'Eligibility decision']
];
export default function CompetitionNotificationSettings({ competitionId, api, isSuperAdmin }) {
  const [settings, setSettings] = useState(null),
    [error, setError] = useState(''),
    [notice, setNotice] = useState(''),
    [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!competitionId) return;
    let live = true;
    setBusy(true);
    api('/notifications?id=' + encodeURIComponent(competitionId))
      .then((value) => {
        if (live) setSettings(value);
      })
      .catch((problem) => {
        if (live) setError(problem.message);
      })
      .finally(() => {
        if (live) setBusy(false);
      });
    return () => {
      live = false;
    };
  }, [competitionId]);
  async function save(event) {
    event.preventDefault();
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const saved = await api('/notifications', {
        method: 'POST',
        body: JSON.stringify({ id: competitionId, ...settings })
      });
      setSettings(saved);
      setNotice(
        'Notification settings saved. Existing entries will not receive retroactive messages.'
      );
    } catch (problem) {
      setError(problem.message);
    } finally {
      setBusy(false);
    }
  }
  if (!competitionId)
    return (
      <section className="competition-detail">
        <h3>Notifications</h3>
        <p>Save the competition draft first.</p>
      </section>
    );
  return (
    <section className="competition-detail">
      <h3>Competition notifications</h3>
      <p>
        These notices use the connected MWA admin mailbox. Delivery is off for this competition
        until the Super Admin enables it. Prior entries are not mailed when delivery is switched on.
      </p>
      {error && (
        <p className="competition-error" role="alert">
          {error}
        </p>
      )}
      {notice && <p role="status">{notice}</p>}
      {busy && !settings && <p>Loading settings…</p>}
      {settings && (
        <form onSubmit={save}>
          <label className="competition-field">
            <input
              type="checkbox"
              checked={settings.enabled}
              disabled={!isSuperAdmin || busy}
              onChange={(event) =>
                setSettings((value) => ({ ...value, enabled: event.target.checked }))
              }
            />{' '}
            Enable delivery for this competition
          </label>
          {fields.map(([key, label]) => (
            <label className="competition-field" key={key}>
              <input
                type="checkbox"
                checked={settings[key]}
                disabled={!isSuperAdmin || busy}
                onChange={(event) =>
                  setSettings((value) => ({ ...value, [key]: event.target.checked }))
                }
              />{' '}
              {label}
            </label>
          ))}
          <div className="registration-actions">
            <button
              type="button"
              disabled={busy || !isSuperAdmin}
              onClick={() =>
                setSettings((value) => ({
                  ...value,
                  enabled: false,
                  entryConfirmation: false,
                  eligibilityDecision: false,
                  certificateAvailable: false,
                  deliverableReview: false
                }))
              }
            >
              Clear
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                api('/notifications?id=' + encodeURIComponent(competitionId))
                  .then(setSettings)
                  .catch((problem) => setError(problem.message))
              }
            >
              Cancel changes
            </button>
            {isSuperAdmin && (
              <button type="submit" disabled={busy}>
                Save settings
              </button>
            )}
          </div>
        </form>
      )}
    </section>
  );
}
