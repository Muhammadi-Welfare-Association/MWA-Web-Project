import React, { useEffect, useRef, useState } from 'react';
import { ManualPayment } from './MembershipPayments.jsx';
const money = (c) =>
  new Intl.NumberFormat('en-AU', { style: 'currency', currency: 'AUD' }).format(c / 100);
function Review({ item, request, onSaved, enabled, canApprove, manualEnabled }) {
  const [preview, setPreview] = useState(null),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false),
    retry = useRef(null);
  async function load() {
    setBusy(true);
    setError('');
    try {
      setPreview(
        await request('/reinstatements/preview', {
          requestId: item.requestId,
          revision: item.revision
        })
      );
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  async function issue(e) {
    e.preventDefault();
    const form = new FormData(e.currentTarget),
      body = {
        requestId: item.requestId,
        revision: item.revision,
        proposalHash: preview.proposalHash,
        reviewed: form.get('attested') === 'on',
        notes: form.get('notes')
      },
      fingerprint = JSON.stringify(body);
    if (retry.current?.fingerprint !== fingerprint)
      retry.current = { fingerprint, id: crypto.randomUUID() };
    setBusy(true);
    setError('');
    try {
      await request('/reinstatements/issue', { ...body, operationId: retry.current.id });
      onSaved();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  async function approve(e) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    setBusy(true);
    setError('');
    try {
      await request('/reinstatements/approve', {
        requestId: item.requestId,
        revision: item.revision,
        approved: form.get('attested') === 'on',
        notes: form.get('notes')
      });
      onSaved();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  const statement = preview?.statement || item.statement;
  return (
    <article className="membership-application">
      <h3>{item.name || item.requestId}</h3>
      <p>Status: {item.state.replaceAll('_', ' ')}</p>
      <p>Member's explanation: {item.explanation}</p>
      {item.assisted && (
        <p>
          Recorded by the Membership Secretary. Given{' '}
          {
            { 'in-person': 'in person', phone: 'by phone', writing: 'in writing' }[
              item.assisted.how
            ]
          }{' '}
          on {item.assisted.receivedOn.split('-').reverse().join('/')}.
        </p>
      )}
      {error && <p role="alert">{error}</p>}
      {statement && (
        <>
          <div
            className="membership-table"
            tabIndex="0"
            aria-label="Membership dues table; scroll horizontally to see all amounts"
          >
            <table>
              <caption>Verified recorded dues and current membership year</caption>
              <thead>
                <tr>
                  <th>Period</th>
                  <th>Membership fee</th>
                  <th>Verified paid</th>
                  <th>Assessed balance</th>
                </tr>
              </thead>
              <tbody>
                {statement.lines.map((line) => (
                  <tr key={line.periodId}>
                    <td>{line.periodLabel || line.feeSnapshot?.period.label}</td>
                    <td>{money(line.expectedCents)}</td>
                    <td>{money(line.verifiedPaidCents)}</td>
                    <td>{money(line.expectedCents - line.verifiedPaidCents)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p>
            Total membership dues: {money(statement.membershipFeeCents)}. Late fee:{' '}
            {money(statement.lateFeeCents)}. Total assessed: {money(statement.totalCents)}.
          </p>
          <p>
            Membership fees cannot be waived. Only assessed late fees may be EC-waived. Recorded EC
            waiver: {money(statement.waivedLateFeeCents)}. Annual membership principal remains
            payable.
          </p>
        </>
      )}
      {item.paymentReviewRequired && (
        <p role="alert">Resolve the payment exception before approval.</p>
      )}
      {(item.state === 'awaiting_dues_assessment' || item.state === 'awaiting_payment') && (
        <>
          <button type="button" disabled={busy} onClick={load}>
            Preview reinstatement dues
          </button>
          {preview && (
            <form onSubmit={issue}>
              <label>
                Dues review notes
                <textarea name="notes" required maxLength={1200} />
              </label>
              <label>
                <span>
                  <input type="checkbox" name="attested" required /> I verified the recorded
                  membership charges and payments, and the current annual fee. No membership fee has
                  been waived.
                </span>
              </label>
              <button disabled={busy || !enabled}>Issue reviewed reinstatement dues</button>
            </form>
          )}
        </>
      )}
      {item.state === 'awaiting_payment' && item.periodCurrent !== false && item.statement && (
        <ManualPayment
          item={{
            ...item,
            reinstatement: true,
            feeSnapshot: {
              ...item.statement,
              annualFeeCents: item.statement.membershipFeeCents,
              joiningFeeCents: 0
            }
          }}
          path="/reinstatements"
          request={request}
          onSaved={onSaved}
          enabled={enabled && manualEnabled}
        />
      )}
      {item.state === 'awaiting_office_approval' && (
        <p>
          The assessed dues payment is verified. Membership remains ceased until office-bearer
          approval.
        </p>
      )}
      {item.state === 'awaiting_office_approval' && item.periodCurrent === false && (
        <p>
          Payment covers an earlier financial year. Resolve the current-year fee review before
          approval; do not charge again without review.
        </p>
      )}
      {item.state === 'awaiting_office_approval' &&
        item.periodCurrent !== false &&
        canApprove &&
        !item.paymentReviewRequired && (
          <form onSubmit={approve}>
            <label>
              Office-bearer approval notes
              <textarea name="notes" required maxLength={1200} />
            </label>
            <label>
              <span>
                <input type="checkbox" name="attested" required /> I reviewed the member's
                explanation and verified full payment of the dues, and approve reinstatement.
              </span>
            </label>
            <button disabled={busy || !enabled}>Approve reinstatement</button>
          </form>
        )}
    </article>
  );
}
export default function MembershipReinstatements({ request, canApprove }) {
  const [data, setData] = useState(null),
    [error, setError] = useState(''),
    [reload, setReload] = useState(0);
  useEffect(() => {
    let active = true;
    const abort = new AbortController();
    request('/reinstatements', null, abort.signal)
      .then((v) => {
        if (active) setData(v);
      })
      .catch((e) => {
        if (active && e.name !== 'AbortError') setError(e.message);
      });
    return () => {
      active = false;
      abort.abort();
    };
  }, [request, reload]);
  async function more() {
    try {
      const value = await request('/reinstatements?after=' + encodeURIComponent(data.next));
      setData((old) => ({ ...value, items: [...old.items, ...value.items] }));
    } catch (e) {
      setError(e.message);
    }
  }
  return (
    <section>
      <h2>Membership reinstatements</h2>
      <p>
        Review the member's explanation, verify recorded outstanding dues plus the current fee, then
        approve reinstatement after payment. No new application or referee checks.
      </p>
      {error && <p role="alert">{error}</p>}
      {!data && !error && <p>Loading reinstatements…</p>}
      {data && (
        <>
          <button type="button" onClick={() => setReload((n) => n + 1)}>
            Refresh reinstatements
          </button>
          {!data.enabled && <p>Reinstatement actions are not enabled yet.</p>}
          {data.items.map((item) => (
            <Review
              key={item.requestId + ':' + item.revision}
              item={item}
              request={request}
              enabled={data.enabled}
              canApprove={canApprove}
              manualEnabled={data.manualEnabled}
              onSaved={() => setReload((n) => n + 1)}
            />
          ))}
          {!data.items.length && <p>No reinstatement requests.</p>}
          {data.next && (
            <button type="button" onClick={more}>
              Load more reinstatements
            </button>
          )}
        </>
      )}
    </section>
  );
}
