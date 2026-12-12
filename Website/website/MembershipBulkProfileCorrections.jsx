import React, { useEffect, useRef, useState } from 'react';
import schema from '../functions/membership-correction-schema.json';
const labels = {
  firstName: 'First name',
  lastName: 'Last name',
  preferredName: 'Preferred name',
  email: 'Email',
  mobile: 'Mobile',
  suburb: 'Suburb',
  alternatePhone: 'Alternative phone',
  address: 'Address',
  state: 'State',
  postcode: 'Postcode'
};
export default function MembershipBulkProfileCorrections({ job, request, onApplied }) {
  const [selected, setSelected] = useState([]),
    [data, setData] = useState(null),
    [confirmed, setConfirmed] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [result, setResult] = useState(null),
    [expired, setExpired] = useState(false),
    [denied, setDenied] = useState(false),
    [localApplied, setLocalApplied] = useState([]);
  const live = useRef(true),
    epoch = useRef(0),
    activeRequest = useRef(null),
    retry = useRef(null),
    lastJob = useRef(null);
  useEffect(() => {
    live.current = true;
    const activeEpoch = epoch,
      requests = activeRequest;
    activeEpoch.current++;
    if (lastJob.current !== job.jobId) setResult(null);
    lastJob.current = job.jobId;
    setSelected([]);
    setData(null);
    setConfirmed(false);
    setError('');
    setBusy(false);
    setDenied(false);
    setLocalApplied([]);
    retry.current = null;
    const deadline = new Date(job.expiresAt).getTime(),
      outdated = !Number.isFinite(deadline) || Date.now() >= deadline;
    setExpired(outdated);
    const timer = !outdated
      ? setTimeout(
          () => {
            activeEpoch.current++;
            requests.current?.abort();
            setExpired(true);
            setData(null);
            setSelected([]);
            setResult(null);
            setConfirmed(false);
            setBusy(false);
            retry.current = null;
          },
          Math.min(deadline - Date.now() + 1, 2147483647)
        )
      : null;
    return () => {
      live.current = false;
      activeEpoch.current++;
      requests.current?.abort();
      if (timer) clearTimeout(timer);
    };
  }, [job]);
  const deadline = new Date(job.expiresAt).getTime(),
    outdated = expired || !Number.isFinite(deadline) || Date.now() >= deadline;
  function clearReview() {
    epoch.current++;
    activeRequest.current?.abort();
    setData(null);
    setConfirmed(false);
    setError('');
    setBusy(false);
    setResult(null);
    retry.current = null;
  }
  function choose(reference, checked) {
    clearReview();
    setSelected((old) => (checked ? [...old, reference] : old.filter((r) => r !== reference)));
  }
  async function perform(committing) {
    const stamp = ++epoch.current;
    activeRequest.current?.abort();
    const control = new AbortController();
    activeRequest.current = control;
    setBusy(true);
    setError('');
    const refs = committing ? data.items.map((i) => i.correctionReference) : selected;
    const body = {
      jobId: job.jobId,
      references: refs,
      ...(committing ? { reviewToken: data.reviewToken, confirmed } : {})
    };
    if (committing) {
      const fingerprint = JSON.stringify(body);
      if (retry.current?.fingerprint !== fingerprint)
        retry.current = { fingerprint, id: crypto.randomUUID() };
      body.operationId = retry.current.id;
    } else {
      setData(null);
      setConfirmed(false);
      setResult(null);
      retry.current = null;
    }
    try {
      const value = await request(
        '/import-staging/corrections-' + (committing ? 'commit' : 'preview'),
        body,
        control.signal
      );
      if (
        !live.current ||
        control.signal.aborted ||
        stamp !== epoch.current ||
        Date.now() >= deadline
      )
        return;
      if (
        value.jobId !== job.jobId ||
        !Array.isArray(value.items) ||
        value.items.length !== refs.length
      )
        throw Error('Correction response changed. Refresh the staging job.');
      if (committing) {
        const expected = new Set(data.items.map((i) => i.personId));
        if (
          value.items.some(
            (i) => !expected.has(i.personId) || !Number.isSafeInteger(i.revision) || !i.correctionId
          )
        )
          throw Error('Correction result needs audit review.');
        setResult(value);
        setLocalApplied((old) => [...old, ...refs]);
        setData(null);
        setSelected([]);
        setConfirmed(false);
        retry.current = null;
        onApplied?.();
      } else {
        if (
          value.items.some((i) => !refs.includes(i.correctionReference)) ||
          new Set(value.items.map((i) => i.correctionReference)).size !== refs.length
        )
          throw Error('Correction references changed. Refresh the staging job.');
        setData(value);
      }
    } catch (e) {
      if (live.current && !control.signal.aborted && stamp === epoch.current) {
        setError(e.message || 'Correction review failed.');
        if ([401, 403].includes(e.status)) {
          setDenied(true);
          setData(null);
          setSelected([]);
          setResult(null);
          setConfirmed(false);
          retry.current = null;
        }
        if (e.status === 410) {
          setExpired(true);
          setData(null);
          setSelected([]);
          setResult(null);
          setConfirmed(false);
          retry.current = null;
        }
        if (e.status === 409) {
          setData(null);
          setConfirmed(false);
          retry.current = null;
        }
      }
    } finally {
      if (live.current && !control.signal.aborted && stamp === epoch.current) setBusy(false);
    }
  }
  if (outdated)
    return (
      <section>
        <h3>Profile corrections</h3>
        <p role="status">
          The staged correction file expired. Upload a fresh workbook to continue.
        </p>
      </section>
    );
  if (denied)
    return (
      <section>
        <h3>Profile corrections</h3>
        <p role="alert">
          Current membership access is required. Reopen the staged job after access is restored.
        </p>
      </section>
    );
  return (
    <section className="membership-bulk-corrections">
      <h3>Review staged profile corrections</h3>
      <p>
        Choose up to {schema.batchSize} existing people. Review the actual changes and recorded
        source evidence before confirming. A held profile prevents the whole selected batch from
        being applied.
      </p>
      {error && <p role="alert">{error}</p>}
      {busy && <p role="status">Checking profile corrections…</p>}
      {result && (
        <section role="status">
          <h4>Applied {result.items.length} profile corrections</h4>
          <p>
            {result.replayed
              ? 'The completed batch was recovered; changes were not repeated.'
              : 'The displayed batch was applied and recorded in profile history.'}
          </p>
          <ul>
            {result.items.map((i) => (
              <li key={i.correctionId}>
                <p>
                  {i.personId} · revision {i.revision} · record {i.correctionId}
                </p>
              </li>
            ))}
          </ul>
        </section>
      )}
      <div className="membership-table">
        <table>
          <caption>Staged correction groups</caption>
          <thead>
            <tr>
              <th>Select</th>
              <th>Reference / person</th>
              <th>Source worksheet rows</th>
              <th>Result / issues</th>
            </tr>
          </thead>
          <tbody>
            {job.preview.items.map((row) => {
              const complete = row.completed || localApplied.includes(row.correctionReference),
                eligible = row.status === 'proposed-correction' && !complete && !row.issues.length;
              return (
                <tr key={row.correctionReference || row.row}>
                  <td>
                    <input
                      type="checkbox"
                      aria-label={'Select correction ' + row.correctionReference}
                      checked={selected.includes(row.correctionReference)}
                      disabled={
                        busy ||
                        !eligible ||
                        (!selected.includes(row.correctionReference) &&
                          selected.length >= schema.batchSize)
                      }
                      onChange={(e) => choose(row.correctionReference, e.target.checked)}
                    />
                  </td>
                  <td>
                    {row.correctionReference}
                    <p>{row.personId}</p>
                    <p>Expected profile revision: {row.expectedRevision ?? 'Needs review'}</p>
                  </td>
                  <td>{row.worksheetRows.join(', ')}</td>
                  <td>
                    {complete ? 'Applied' : row.status.replaceAll('-', ' ')}
                    {row.issues.length > 0 && <p>{row.issues.join(' ')}</p>}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p>
        Selected: {selected.length} / {schema.batchSize}
      </p>
      <button type="button" disabled={busy || !selected.length} onClick={() => perform(false)}>
        Review selected corrections
      </button>
      {data && (
        <section aria-label="Displayed correction batch">
          <h4>Displayed correction batch</h4>
          {data.items.map((item) => (
            <section key={item.correctionReference}>
              <h4>
                {item.correctionReference} · {item.personId}
              </h4>
              <p>Reason: {item.reason}</p>
              <p>Source evidence: {item.sourceReference}</p>
              {item.issues.length > 0 && <p role="status">{item.issues.join(' ')}</p>}
              {item.diff.length > 0 && (
                <div className="membership-table">
                  <table>
                    <caption>Reviewed differences for {item.personId}</caption>
                    <thead>
                      <tr>
                        <th>Field</th>
                        <th>Current value</th>
                        <th>After correction</th>
                        <th>Action</th>
                      </tr>
                    </thead>
                    <tbody>
                      {item.diff.map((d) => (
                        <tr key={d.field}>
                          <th>{labels[d.field] || d.field}</th>
                          <td>{d.before || 'Blank'}</td>
                          <td>{d.after || 'Blank (explicit clear)'}</td>
                          <td>{d.action}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          ))}
          {!data.canApply && (
            <p role="status">
              Resolve the held groups or change the selection, then review again. Nothing from this
              batch has been applied.
            </p>
          )}
          {!data.enabled && <p>Recording bulk corrections is currently disabled.</p>}
          <label>
            <span>
              <input
                type="checkbox"
                checked={confirmed}
                disabled={busy || !data.canApply || !data.enabled}
                onChange={(e) => setConfirmed(e.target.checked)}
              />{' '}
              I reviewed every displayed field difference and its source evidence, and confirm this
              profile correction batch.
            </span>
          </label>
          <div className="membership-actions">
            <button
              type="button"
              disabled={busy || !confirmed || data.canApply !== true || data.enabled !== true}
              onClick={() => perform(true)}
            >
              Apply reviewed profile corrections
            </button>
            <button type="button" disabled={busy} onClick={clearReview}>
              Cancel correction review
            </button>
          </div>
        </section>
      )}
    </section>
  );
}
