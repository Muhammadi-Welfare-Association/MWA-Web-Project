import React, { useEffect, useRef, useState } from 'react';
import { communityAuth, portalApi } from './community-auth.js';
export default function MembershipOwnHistory({
  uid,
  enabled = import.meta.env?.VITE_MWA_OWN_HISTORY_ENABLED === 'true',
  embedded
}) {
  const [data, setData] = useState(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    live = useRef(true),
    request = useRef(null);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
      request.current?.abort();
    };
  }, [uid]);
  if (!enabled) return null;
  async function load(after = '') {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setError('');
    setData(null);
    try {
      if (communityAuth.currentUser?.uid !== uid)
        throw Error('Your session changed. Sign in again.');
      const value = await portalApi(
        '/history?accountUid=' +
          encodeURIComponent(uid) +
          (after ? '&after=' + encodeURIComponent(after) : ''),
        null,
        controller.signal
      );
      if (
        live.current &&
        !controller.signal.aborted &&
        communityAuth.currentUser?.uid === uid &&
        value.accountUid === uid
      )
        setData(value);
    } catch (e) {
      if (live.current && !controller.signal.aborted)
        setError(e.message || 'Payment history is unavailable.');
    } finally {
      if (live.current && !controller.signal.aborted) setBusy(false);
    }
  }
  const money = (n) =>
      Number.isSafeInteger(n)
        ? new Intl.NumberFormat('en-AU', { style: 'currency', currency: 'AUD' }).format(n / 100)
        : 'Needs review',
    labels = {
      'source-confirmed': 'Source confirmed',
      'sandbox-record': 'Sandbox test payment',
      'requires-review': 'Source review required'
    };
  return (
    <details open={embedded || undefined} className={embedded ? 'membership-embedded' : undefined}>
      <summary>Your membership payment history</summary>
      <p>
        Only payments allocated to your own linked person are shown. A payment record does not
        decide membership, voting or benefits eligibility.
      </p>
      <button disabled={busy} type="button" onClick={() => load()}>
        Load payment history
      </button>
      {busy && <p role="status">Loading your payment records…</p>}
      {error && <p role="alert">{error}</p>}
      {data && (
        <>
          <p>
            Checked{' '}
            {new Date(data.checkedAt).toLocaleString('en-AU', { timeZone: 'Australia/Sydney' })}
          </p>
          {!data.items.length ? (
            <p>No membership payments are linked to this account.</p>
          ) : (
            <div className="membership-table">
              <table>
                <caption>Your allocated membership payments</caption>
                <thead>
                  <tr>
                    <th scope="col">Record</th>
                    <th scope="col">Amount</th>
                    <th scope="col">Method</th>
                    <th scope="col">Date</th>
                    <th scope="col">Source status</th>
                  </tr>
                </thead>
                <tbody>
                  {data.items.map((row) => (
                    <tr key={row.id}>
                      <td>{row.id}</td>
                      <td>{money(row.amountCents)}</td>
                      <td>
                        {row.method === 'eftpos'
                          ? 'EFTPOS'
                          : row.method === 'stripe'
                            ? 'Stripe'
                            : row.method === 'cash'
                              ? 'Cash'
                              : 'Recorded'}
                      </td>
                      <td>
                        {row.receivedDate ||
                          (row.recordedAt
                            ? 'Recorded ' +
                              new Date(row.recordedAt).toLocaleDateString('en-AU', {
                                timeZone: 'Australia/Sydney'
                              })
                            : 'Needs review')}
                      </td>
                      <td>{labels[row.status] || 'Source review required'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {data.next && (
            <button disabled={busy} type="button" onClick={() => load(data.next)}>
              Next payment records
            </button>
          )}
          <p>
            Original receipts remain with MWA's existing accounts records. Ask the Treasurer for a
            receipt copy or reconciliation of a held record. Sandbox entries are test records.
          </p>
        </>
      )}
    </details>
  );
}
