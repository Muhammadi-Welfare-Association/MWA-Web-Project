import React, { useEffect, useRef, useState } from 'react';
import { communityAuth, portalApi } from './community-auth.js';
export default function MembershipOwnActivity({
  uid,
  enabled = import.meta.env?.VITE_MWA_OWN_ACTIVITY_ENABLED === 'true',
  embedded
}) {
  const [data, setData] = useState(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    live = useRef(true),
    current = useRef(null);
  useEffect(() => {
    live.current = true;
    const request = current;
    return () => {
      live.current = false;
      request.current?.abort();
    };
  }, [uid]);
  if (!enabled) return null;
  async function load(after = '') {
    current.current?.abort();
    const control = new AbortController();
    current.current = control;
    setData(null);
    setBusy(true);
    setError('');
    try {
      if (communityAuth.currentUser?.uid !== uid)
        throw Error('Your session changed. Sign in again.');
      const value = await portalApi(
        '/activity?accountUid=' +
          encodeURIComponent(uid) +
          (after ? '&after=' + encodeURIComponent(after) : ''),
        null,
        control.signal
      );
      if (
        live.current &&
        !control.signal.aborted &&
        communityAuth.currentUser?.uid === uid &&
        value.accountUid === uid
      )
        setData(value);
    } catch (e) {
      if (live.current && !control.signal.aborted)
        setError(e.message || 'Activity is unavailable.');
    } finally {
      if (live.current && !control.signal.aborted) setBusy(false);
    }
  }
  const money = (n) =>
    Number.isSafeInteger(n)
      ? new Intl.NumberFormat('en-AU', { style: 'currency', currency: 'AUD' }).format(n / 100)
      : 'Needs source review';
  return (
    <details
      open={embedded || undefined}
      className={'membership-own-activity' + (embedded ? ' membership-embedded' : '')}
    >
      <summary>Your linked MWA activity</summary>
      <p>
        Only activity independently reviewed for your own account is shown. Other family members’
        records, private notes and management links remain private. Activity does not grant
        membership benefits or outreach consent.
      </p>
      <button type="button" disabled={busy} onClick={() => load()}>
        Load my activity
      </button>
      {busy && <p role="status">Loading your activity…</p>}
      {error && <p role="alert">{error}</p>}
      {data && (
        <>
          <p>
            Checked{' '}
            {new Date(data.checkedAt).toLocaleString('en-AU', { timeZone: 'Australia/Sydney' })}
          </p>
          {!data.items.length ? (
            <p>No reviewed source activity is linked to your account yet.</p>
          ) : (
            <ul>
              {data.items.map((row) => (
                <li key={row.id}>
                  <h4>{row.label}</h4>
                  {row.status === 'requires-review' || row.status === 'revoked' ? (
                    <p>
                      {row.status === 'revoked'
                        ? 'The association was revoked.'
                        : 'This association needs fresh identity review.'}{' '}
                      Contact the Membership Secretary; source details are withheld.
                    </p>
                  ) : (
                    <>
                      <p>Source reference: {row.sourceId}</p>
                      {row.status === 'sandbox-record' ? (
                        <p>
                          Sandbox test record only. One-off requested amount:{' '}
                          {money(row.requestedAmountCents)}. This is not a live donation, payment
                          verification or receipt.
                        </p>
                      ) : (
                        <p>
                          Identity association reviewed. Current requests and eligibility remain
                          governed by the original module.
                        </p>
                      )}
                      {['/niaz', '/calendar/', '/'].includes(row.href) && (
                        <a href={row.href}>
                          {row.href === '/niaz'
                            ? 'Open Niaz'
                            : row.href === '/calendar/'
                              ? 'Open calendar / booking'
                              : 'Open MWA website'}
                        </a>
                      )}
                    </>
                  )}
                </li>
              ))}
            </ul>
          )}
          {data.next && (
            <button type="button" disabled={busy} onClick={() => load(data.next)}>
              Next activity page
            </button>
          )}
        </>
      )}
    </details>
  );
}
