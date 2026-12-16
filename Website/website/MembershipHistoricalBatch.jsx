import React, { useEffect, useRef, useState } from 'react';
export default function MembershipHistoricalBatch({ jobId, request, onImported }) {
  const [preview, setPreview] = useState(null),
    [verified, setVerified] = useState(false),
    [confirmed, setConfirmed] = useState(false),
    [reason, setReason] = useState(''),
    [result, setResult] = useState(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    live = useRef(true),
    epoch = useRef(0),
    retry = useRef(null);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
      epoch.current++;
    };
  }, []);
  async function run(fn) {
    const n = ++epoch.current;
    setBusy(true);
    setError('');
    try {
      const r = await fn();
      if (live.current && n === epoch.current) return r;
    } catch (e) {
      if (live.current && n === epoch.current) setError(e.message);
    } finally {
      if (live.current && n === epoch.current) setBusy(false);
    }
  }
  async function review() {
    setPreview(null);
    setResult(null);
    setVerified(false);
    setConfirmed(false);
    setReason('');
    retry.current = null;
    const r = await run(() => request('/import-staging/batch-preview', { jobId }));
    if (r) setPreview(r);
  }
  async function save() {
    const body = {
        jobId,
        items: preview.items.map((i) => ({
          migrationReference: i.migrationReference,
          personId: i.createdPerson ? '' : i.personId,
          reviewToken: i.reviewToken
        })),
        identityVerified: verified,
        confirmed,
        reason
      },
      key = JSON.stringify(body);
    if (retry.current?.key !== key) retry.current = { key, id: crypto.randomUUID() };
    const r = await run(() =>
      request('/import-staging/batch-commit', { ...body, operationId: retry.current.id })
    );
    if (r) {
      setResult(r);
      if (!r.failed && !r.pending) {
        setPreview(null);
        onImported?.();
      }
    }
  }
  return (
    <details className="membership-historical">
      <summary>Review up to 25 clear identity rows together</summary>
      <p>
        Only unmatched or unambiguous rows are offered. Review every person and field change below
        before confirming. Each row is saved separately so successful rows survive a later conflict;
        retries do not duplicate them. Ambiguous rows stay for individual assistance. Historical
        admission and money remain separate.
      </p>
      {error && <p role="alert">{error}</p>}
      {busy && <p role="status">Processing reviewed identity batch…</p>}
      {result && (
        <p role="status">
          Imported {result.imported} of {result.total}; conflicts/errors {result.failed}; not
          attempted {result.pending}.{' '}
          {result.failed || result.pending
            ? 'Resolve the affected rows or retry this same confirmation.'
            : 'Identity batch complete.'}
        </p>
      )}
      {result?.outcomes?.some((o) => o.status === 'failed') && (
        <ul>
          {result.outcomes
            .filter((o) => o.status === 'failed')
            .map((o) => (
              <li key={o.index}>
                {preview?.items[o.index]?.membershipNumber || 'Identity'} ·{' '}
                {preview?.items[o.index]?.migrationReference || 'review reference'}:{' '}
                {o.code === 409
                  ? 'Source or identity changed; review this row again.'
                  : o.code === 410
                    ? 'The staged workbook expired; upload it again.'
                    : o.code === 403
                      ? 'Current permission is required.'
                      : 'Could not be processed; review or retry this row.'}
              </li>
            ))}
        </ul>
      )}
      <button type="button" disabled={busy} onClick={review}>
        Prepare next clear identity batch
      </button>
      {preview && (
        <section aria-label="Historical identity batch preview">
          <h4>Review {preview.items.length} identities</h4>
          <p>
            Clear rows remaining: {preview.remainingClearRows}. Rows needing assistance:{' '}
            {preview.assistedRows}.
          </p>
          {preview.items.map((i) => (
            <details key={i.migrationReference}>
              <summary>
                {i.membershipNumber} · {i.sourceProfile.firstName} {i.sourceProfile.lastName} ·{' '}
                {i.createdPerson ? 'Create person' : 'Link existing person'}
              </summary>
              <p>
                Migration reference: {i.migrationReference}. Retained person ID: {i.personId}.
              </p>
              <div className="membership-table">
                <table>
                  <caption>Review every field change</caption>
                  <thead>
                    <tr>
                      <th>Field</th>
                      <th>Source value</th>
                      <th>Current value</th>
                      <th>Proposed retained value</th>
                    </tr>
                  </thead>
                  <tbody>
                    {Object.entries(i.sourceProfile).map(([field, value]) => (
                      <tr key={field}>
                        <th>{field.replace(/([A-Z])/g, ' $1')}</th>
                        <td>{value || '—'}</td>
                        <td>{i.retainedProfile?.[field] || '—'}</td>
                        <td>{i.proposedProfile[field] || '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {i.notes && <p>Restricted source note: {i.notes}</p>}
              {i.sourcePaymentClaim && (
                <p>Source payment claim remains unverified: {i.sourcePaymentClaim.status}.</p>
              )}
            </details>
          ))}
          {!preview.enabled && <p>Import confirmation is disabled.</p>}
          {!!preview.items.length && (
            <>
              <label>
                <span>
                  <input
                    type="checkbox"
                    disabled={busy}
                    checked={verified}
                    onChange={(e) => setVerified(e.target.checked)}
                  />{' '}
                  I independently verified every displayed person, membership number and proposed
                  change.
                </span>
              </label>
              <label>
                Private evidence for this identity batch
                <textarea
                  disabled={busy}
                  minLength={12}
                  maxLength={1200}
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                />
              </label>
              <label>
                <span>
                  <input
                    type="checkbox"
                    disabled={busy}
                    checked={confirmed}
                    onChange={(e) => setConfirmed(e.target.checked)}
                  />{' '}
                  Confirm all displayed identity imports; no admission or financial status is
                  granted.
                </span>
              </label>
              <button
                type="button"
                disabled={
                  busy || !preview.enabled || !verified || !confirmed || reason.trim().length < 12
                }
                onClick={save}
              >
                Confirm identity batch
              </button>
            </>
          )}
        </section>
      )}
    </details>
  );
}
