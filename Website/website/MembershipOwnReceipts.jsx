import React, { useState } from 'react';
import { portalApi } from './community-auth.js';
import { savePdf } from './save-pdf.js';
const money = (cents) =>
    new Intl.NumberFormat('en-AU', { style: 'currency', currency: 'AUD' }).format(cents / 100),
  day = (date) =>
    new Date(date + 'T00:00:00').toLocaleDateString('en-AU', {
      day: 'numeric',
      month: 'long',
      year: 'numeric'
    });
/** The member's own membership fee receipts, each as a PDF (#258). */
export default function MembershipOwnReceipts({
  uid,
  api = portalApi,
  save = savePdf,
  enabled = import.meta.env?.VITE_MWA_OWN_HISTORY_ENABLED === 'true',
  initial = null
}) {
  const [data, setData] = useState(initial),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  if (!enabled) return null;
  async function run(fn) {
    setBusy(true);
    setError('');
    try {
      await fn();
    } catch (e) {
      setError(e.message || 'Receipts are unavailable.');
    } finally {
      setBusy(false);
    }
  }
  const load = () =>
    run(async () => {
      const value = await api('/receipts');
      if (value.accountUid !== uid) throw Error('Your session changed. Sign in again.');
      setData(value);
    });
  return (
    <section className="membership-embedded" aria-labelledby="own-receipts-title">
      <h2 id="own-receipts-title">Your receipts</h2>
      <p>Receipts for your own membership fees. Each one can be saved as a PDF.</p>
      <button type="button" disabled={busy} onClick={load}>
        {data ? 'Refresh receipts' : 'Show my receipts'}
      </button>
      {busy && <p role="status">Working…</p>}
      {error && <p role="alert">{error}</p>}
      {data && !data.items.length && <p>You have no membership fee receipts yet.</p>}
      {data?.items.length > 0 && (
        <div className="membership-table">
          <table>
            <caption>Your membership fee receipts</caption>
            <thead>
              <tr>
                <th scope="col">Receipt</th>
                <th scope="col">Paid</th>
                <th scope="col">Membership year</th>
                <th scope="col">Amount</th>
                <th scope="col">PDF</th>
              </tr>
            </thead>
            <tbody>
              {data.items.map((r) => (
                <tr key={r.receiptId}>
                  <td>
                    {r.number}
                    {r.test && ' (test)'}
                  </td>
                  <td>{day(r.paidOn)}</td>
                  <td>
                    {day(r.period.startDate)} to {day(r.period.endDate)}
                  </td>
                  <td>
                    {money(r.amountCents)}
                    {!r.fullyPaid && ' (part payment)'}
                  </td>
                  <td>
                    {r.valid ? (
                      <button
                        type="button"
                        disabled={busy}
                        aria-label={'Download receipt ' + r.number + ' as a PDF'}
                        onClick={() =>
                          run(async () =>
                            save(await api('/receipt-pdf', { receiptId: r.receiptId }))
                          )
                        }
                      >
                        Download PDF
                      </button>
                    ) : (
                      'No longer valid: the money was returned'
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
