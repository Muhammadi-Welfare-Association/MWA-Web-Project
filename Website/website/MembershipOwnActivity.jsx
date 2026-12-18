import React, { useEffect, useState } from 'react';
import { communityAuth, portalApi } from './community-auth.js';
const day = (value) =>
  new Intl.DateTimeFormat('en-AU', { dateStyle: 'long', timeZone: 'UTC' }).format(
    new Date(value + 'T00:00:00Z')
  );
export function OwnActivityList({ data }) {
  return (
    <>
      {!data.items.length ? (
        <p>There is no activity to show yet.</p>
      ) : (
        <ul className="membership-activity-list">
          {data.items.map((row) => (
            <li key={row.id}>
              <strong>{row.title || row.label}</strong>
              <span>
                {row.title && row.label + ', '}
                {row.date ? day(row.date) : 'date not recorded'}
              </span>
            </li>
          ))}
        </ul>
      )}
      {data.incomplete && <p>Some older activity is not listed here.</p>}
    </>
  );
}
export default function MembershipOwnActivity({
  uid,
  enabled = import.meta.env?.VITE_MWA_OWN_ACTIVITY_ENABLED === 'true',
  embedded
}) {
  const [data, setData] = useState(null),
    [error, setError] = useState(''),
    [reload, setReload] = useState(0);
  // Checked again each time the page opens.
  useEffect(() => {
    if (!enabled) return undefined;
    const control = new AbortController(),
      live = () => !control.signal.aborted && communityAuth.currentUser?.uid === uid;
    setData(null);
    setError('');
    portalApi('/activity?accountUid=' + encodeURIComponent(uid), null, control.signal)
      .then((value) => {
        if (live() && value.accountUid === uid) setData(value);
      })
      .catch((e) => {
        if (live()) setError(e.message || 'Activity is unavailable.');
      });
    return () => control.abort();
  }, [uid, enabled, reload]);
  if (!enabled) return null;
  return (
    <section className={'membership-own-activity' + (embedded ? ' membership-embedded' : '')}>
      <h2>Your activity with MWA</h2>
      <p>
        Forms, enquiries and bookings made in your name with an email or mobile you have verified in
        My MWA.
      </p>
      {error && (
        <>
          <p role="alert">{error}</p>
          <button type="button" onClick={() => setReload((n) => n + 1)}>
            Try again
          </button>
        </>
      )}
      {!data && !error && <p role="status">Loading your activity…</p>}
      {data && <OwnActivityList data={data} />}
      <p>If something is missing or wrong, please contact the Membership Secretary.</p>
    </section>
  );
}
