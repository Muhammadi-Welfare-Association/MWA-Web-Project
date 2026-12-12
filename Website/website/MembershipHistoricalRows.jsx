import React, { useEffect, useRef, useState } from 'react';
export default function MembershipHistoricalRows({ job, request, onImported }) {
  const rows = job.preview.items.filter((r) => r.historical && r.status !== 'invalid'),
    [reference, setReference] = useState(''),
    [personId, setPerson] = useState(''),
    [preview, setPreview] = useState(null),
    [verified, setVerified] = useState(false),
    [confirmed, setConfirmed] = useState(false),
    [reason, setReason] = useState(''),
    [error, setError] = useState(''),
    [notice, setNotice] = useState(''),
    [busy, setBusy] = useState(false),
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
  const row = rows.find((r) => r.historical.migrationReference === reference);
  function reset() {
    epoch.current++;
    setPreview(null);
    setVerified(false);
    setConfirmed(false);
    setReason('');
    setError('');
    setNotice('');
    setBusy(false);
    retry.current = null;
  }
  function select(value) {
    reset();
    setReference(value);
    const r = rows.find((r) => r.historical.migrationReference === value);
    setPerson(r?.status === 'proposed-match' ? r.candidates[0]?.personId || '' : '');
  }
  async function run(fn) {
    const n = ++epoch.current;
    setBusy(true);
    setError('');
    try {
      const result = await fn();
      if (live.current && n === epoch.current) return result;
    } catch (e) {
      if (live.current && n === epoch.current) setError(e.message);
    } finally {
      if (live.current && n === epoch.current) setBusy(false);
    }
  }
  async function review() {
    setPreview(null);
    setVerified(false);
    setConfirmed(false);
    setReason('');
    retry.current = null;
    const result = await run(() =>
      request('/import-staging/row-preview', {
        jobId: job.jobId,
        migrationReference: reference,
        personId
      })
    );
    if (result) {
      if (result.alreadyImported)
        setNotice(
          `Already imported. Membership: ${result.membershipNumber}. Admission review reference: ${result.historyId}.`
        );
      else setPreview(result);
    }
  }
  async function save() {
    const body = {
        jobId: job.jobId,
        migrationReference: reference,
        personId,
        reviewToken: preview.reviewToken,
        identityVerified: verified,
        confirmed,
        reason
      },
      key = JSON.stringify(body);
    if (retry.current?.key !== key) retry.current = { key, id: crypto.randomUUID() };
    const result = await run(() =>
      request('/import-staging/row-commit', { ...body, operationId: retry.current.id })
    );
    if (result) {
      reset();
      setNotice(
        'Identity and register row saved. Historical admission and finances still require separate verification.'
      );
      onImported?.();
    }
  }
  const labels = {
    firstName: 'First name',
    lastName: 'Last name',
    preferredName: 'Preferred name',
    email: 'Email',
    mobile: 'Mobile',
    suburb: 'Suburb',
    alternatePhone: 'Alternate phone',
    address: 'Address',
    state: 'State',
    postcode: 'Postcode'
  };
  return (
    <section className="membership-historical" aria-label="Confirm historical identity imports">
      <h3>Confirm reviewed identity rows</h3>
      <p>
        Choose a stable migration reference, review the correct person and confirm each row.
        Unresolved rows can be left for assistance. This preserves existing membership IDs, accounts
        and populated details; it does not approve admission or verify money.
      </p>
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      {busy && <p role="status">Checking historical row…</p>}
      <div className="membership-fields">
        <label>
          Historical row
          <select value={reference} disabled={busy} onChange={(e) => select(e.target.value)}>
            <option value="">Choose a row</option>
            {rows.map((r) => (
              <option key={r.row} value={r.historical.migrationReference}>
                {r.historical.membershipNumber} · {r.historical.profile.firstName}{' '}
                {r.historical.profile.lastName} · {r.historical.migrationReference}
              </option>
            ))}
          </select>
        </label>
        {row?.candidates.length > 0 && (
          <label>
            Reviewed existing person
            <select
              value={personId}
              disabled={busy}
              onChange={(e) => {
                reset();
                setPerson(e.target.value);
              }}
            >
              <option value="">Choose an existing candidate</option>
              {row.candidates.map((c) => (
                <option key={c.personId} value={c.personId}>
                  {c.personId} · {c.reasons.join(', ')}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
      <button type="button" disabled={busy || !row} onClick={review}>
        Review selected identity row
      </button>
      {preview && (
        <section aria-label="Historical identity confirmation">
          <h4>
            {preview.createdPerson
              ? 'Create a new community person'
              : 'Link the reviewed existing person'}
          </h4>
          <p>
            Membership number: {preview.membershipNumber}.{' '}
            {preview.createdMembership
              ? 'A register record will be created under review.'
              : 'The original membership record will be preserved.'}
          </p>
          <div className="membership-table">
            <table>
              <caption>Historical details and retained profile</caption>
              <thead>
                <tr>
                  <th>Field</th>
                  <th>Source</th>
                  <th>Current</th>
                  <th>After confirmation</th>
                </tr>
              </thead>
              <tbody>
                {Object.entries(labels).map(([key, label]) => (
                  <tr key={key}>
                    <th>{label}</th>
                    <td>{preview.sourceProfile[key] || '—'}</td>
                    <td>{preview.retainedProfile?.[key] || '—'}</td>
                    <td>{preview.proposedProfile[key] || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p>
            Recorded category: {preview.category || 'Needs review'}. Joining date:{' '}
            {preview.joinDate || 'Needs verification'}. Recorded standing: {preview.recordedStatus}.
          </p>
          {preview.notes && <p>Restricted historical note: {preview.notes}</p>}
          {preview.sourcePaymentClaim && (
            <p>
              Unverified source payment claim: {preview.sourcePaymentClaim.status};{' '}
              {preview.sourcePaymentClaim.start || 'no period'} to{' '}
              {preview.sourcePaymentClaim.end || 'no period'}. This will not create a payment or
              financial entitlement.
            </p>
          )}
          {!preview.enabled && <p>Import confirmation is disabled.</p>}
          <label>
            <span>
              <input
                type="checkbox"
                disabled={busy}
                checked={verified}
                onChange={(e) => setVerified(e.target.checked)}
              />{' '}
              I independently verified the correct person and source membership number.
            </span>
          </label>
          <label>
            Private identity review evidence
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
              Confirm this person, membership number and displayed changes.
            </span>
          </label>
          <button
            type="button"
            disabled={
              busy || !preview.enabled || !verified || !confirmed || reason.trim().length < 12
            }
            onClick={save}
          >
            Confirm identity import
          </button>
        </section>
      )}
    </section>
  );
}
