import React, { useRef, useState } from 'react';
const money = (c) =>
  new Intl.NumberFormat('en-AU', { style: 'currency', currency: 'AUD' }).format(c / 100);
export default function MembershipFeeReview({ item, request, onSaved, enabled, blocked }) {
  const [preview, setPreview] = useState(null),
    [notes, setNotes] = useState(''),
    [attested, setAttested] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    retry = useRef(null);
  async function load() {
    setBusy(true);
    setError('');
    setPreview(null);
    setAttested(false);
    try {
      setPreview(
        await request('/payments/fee-review-preview', {
          applicationId: item.applicationId,
          revision: item.revision
        })
      );
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  async function issue(event) {
    event.preventDefault();
    if (!preview) return;
    setBusy(true);
    setError('');
    const body = {
        applicationId: item.applicationId,
        revision: preview.revision,
        proposalHash: preview.proposalHash,
        notes,
        reviewed: attested
      },
      fingerprint = JSON.stringify(body);
    if (retry.current?.fingerprint !== fingerprint)
      retry.current = { fingerprint, id: crypto.randomUUID() };
    try {
      await request('/payments/fee-review', { ...body, requestId: retry.current.id });
      onSaved();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section aria-label="New-year fee review">
      <h3>Review fee for the new financial year</h3>
      <p>
        EC approval is retained. The old payment period has ended. Review and issue the current
        year's fee before accepting payment. The previous fee remains in history.
      </p>
      {!enabled && <p>New-year fee issuance is not enabled yet.</p>}
      <button type="button" disabled={busy || blocked} onClick={load}>
        Preview new-year fee
      </button>
      {preview && (
        <form onSubmit={issue}>
          <p>
            Previous period: {preview.previousFeeSnapshot.period.label} ·{' '}
            {money(preview.previousFeeSnapshot.totalCents)}
          </p>
          <p>
            New period: {preview.feeSnapshot.period.label} · annual{' '}
            {money(preview.feeSnapshot.annualFeeCents)}, joining{' '}
            {money(preview.feeSnapshot.joiningFeeCents)}, total{' '}
            {money(preview.feeSnapshot.totalCents)}.
          </p>
          <label>
            Fee review notes
            <textarea
              required
              maxLength={1200}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              disabled={busy || !enabled}
            />
          </label>
          <label>
            <span>
              <input
                type="checkbox"
                required
                checked={attested}
                onChange={(e) => setAttested(e.target.checked)}
                disabled={busy || !enabled}
              />{' '}
              I reviewed this applicant's new-year fee and confirm the original EC approval is
              retained. Any previous payment has been reconciled.
            </span>
          </label>
          <button disabled={busy || !enabled || !attested || blocked}>
            Issue reviewed new-year fee
          </button>
        </form>
      )}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
