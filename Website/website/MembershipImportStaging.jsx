import React, { useEffect, useRef, useState } from 'react';
import MembershipHistoricalRows from './MembershipHistoricalRows.jsx';
import MembershipHistoricalBatch from './MembershipHistoricalBatch.jsx';
import MembershipImportReviewDownload from './MembershipImportReviewDownload.jsx';
import MembershipBulkProfileCorrections from './MembershipBulkProfileCorrections.jsx';
import correctionSchema from '../functions/membership-correction-schema.json';
import MembershipImportPeople from './MembershipImportPeople.jsx';
const PEOPLE = 'membership-historical-v3';
const display = (value) =>
  new Date(value).toLocaleString('en-AU', { timeZone: 'Australia/Sydney' });
export default function MembershipImportStaging({ request, onTemplate, canExport = false }) {
  const [items, setItems] = useState([]),
    [next, setNext] = useState(null),
    [mode, setMode] = useState('upsert'),
    [job, setJob] = useState(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [notice, setNotice] = useState(''),
    [confirm, setConfirm] = useState(false);
  const live = useRef(true),
    epoch = useRef(0),
    retry = useRef(null);
  useEffect(() => {
    live.current = true;
    const stamp = ++epoch.current;
    setBusy(true);
    request('/import-staging')
      .then((data) => {
        if (live.current && stamp === epoch.current) {
          setItems(data.items);
          setNext(data.next);
        }
      })
      .catch((e) => {
        if (live.current) setError(e.message);
      })
      .finally(() => {
        if (live.current) setBusy(false);
      });
    return () => {
      live.current = false;
      epoch.current++;
      retry.current = null;
    };
  }, [request]);
  useEffect(() => {
    if (!job) return;
    const expiry = new Date(job.expiresAt).getTime();
    const expire = () => {
      if (Date.now() >= expiry) {
        setItems((old) =>
          old.map((item) => (item.jobId === job.jobId ? { ...item, status: 'expired' } : item))
        );
        setJob(null);
        setConfirm(false);
        setNotice('This staged workbook has expired. Upload it again to continue.');
      }
    };
    const timer = setTimeout(expire, Math.max(0, expiry - Date.now()));
    document.addEventListener('visibilitychange', expire);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', expire);
    };
  }, [job]);
  async function run(fn) {
    const stamp = ++epoch.current;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await fn(stamp);
    } catch (e) {
      if (live.current && stamp === epoch.current) setError(e.message);
    } finally {
      if (live.current && stamp === epoch.current) setBusy(false);
    }
  }
  async function upload(event) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    setJob(null);
    setConfirm(false);
    await run(async (stamp) => {
      if (file.size > 2 * 1024 * 1024 || !file.name.toLowerCase().endsWith('.xlsx'))
        throw Error('Choose an XLSX workbook smaller than 2 MB.');
      const bytes = new Uint8Array(await file.arrayBuffer()),
        hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), (b) =>
          b.toString(16).padStart(2, '0')
        ).join(''),
        fingerprint = hash + ':' + mode;
      if (retry.current?.fingerprint !== fingerprint)
        retry.current = { fingerprint, id: crypto.randomUUID() };
      let binary = '';
      for (let i = 0; i < bytes.length; i += 16384)
        binary += String.fromCharCode(...bytes.subarray(i, i + 16384));
      if (!live.current || stamp !== epoch.current) return;
      const result = await request('/import-staging/upload', {
        requestId: retry.current.id,
        mode,
        workbookBase64: btoa(binary)
      });
      if (live.current && stamp === epoch.current) {
        setJob(result);
        setItems((old) => [
          { ...result, preview: undefined },
          ...old.filter((j) => j.jobId !== result.jobId)
        ]);
        retry.current = null;
      }
    });
  }
  async function open(id, { keepJob = false } = {}) {
    if (!keepJob) setJob(null);
    setConfirm(false);
    await run(async (stamp) => {
      let result;
      try {
        result = await request('/import-staging/preview', { jobId: id });
      } catch (e) {
        if (live.current && stamp === epoch.current && [401, 403, 410].includes(e.status))
          setJob(null);
        throw e;
      }
      if (live.current && stamp === epoch.current) {
        setJob(result);
        if (['create', 'update', 'upsert', 'correct'].includes(result.mode)) setMode(result.mode);
      }
    });
  }
  async function discard() {
    await run(async (stamp) => {
      await request('/import-staging/discard', { jobId: job.jobId });
      if (live.current && stamp === epoch.current) {
        setItems((old) =>
          old.map((j) => (j.jobId === job.jobId ? { ...j, status: 'discarded' } : j))
        );
        setJob(null);
        setConfirm(false);
        setNotice('Uploaded file and staged row data deleted. Job and audit metadata retained.');
      }
    });
  }
  async function more() {
    await run(async (stamp) => {
      const result = await request('/import-staging?after=' + encodeURIComponent(next));
      if (live.current && stamp === epoch.current) {
        setItems((old) => [...old, ...result.items]);
        setNext(result.next);
      }
    });
  }
  return (
    <section>
      <h2>Membership data import</h2>
      <p>
        Stage a workbook for server validation and compare it with the current Community Database
        and Membership Register. Staging does not commit an import, merge records or establish
        membership or payment status.
      </p>
      <p>
        Uploaded files and staged personal data expire after seven days. Expired jobs require a
        fresh upload. You can discard them earlier. Dates below use Sydney time.
      </p>
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      {busy && <p role="status">Checking import staging…</p>}
      <div className="membership-actions">
        <button type="button" disabled={busy} onClick={() => onTemplate(mode)}>
          {mode === 'correct'
            ? 'Download profile correction template'
            : 'Download historical import template'}
        </button>
        <label>
          Proposed import mode
          <select
            disabled={busy}
            value={mode}
            onChange={(e) => {
              setMode(e.target.value);
              retry.current = null;
            }}
          >
            <option value="create">Create only — skip existing matches</option>
            <option value="update">Update only — skip unmatched rows</option>
            <option value="upsert">Upsert — propose creates and updates</option>
            <option value="correct">Reviewed profile corrections — existing person IDs only</option>
          </select>
        </label>
        <label>
          Stage workbook
          <input type="file" accept=".xlsx" disabled={busy} onChange={upload} />
        </label>
      </div>
      <div className="membership-table">
        <table className="membership-staging-jobs">
          <caption>Your staging jobs</caption>
          <thead>
            <tr>
              <th>Created</th>
              <th>Mode</th>
              <th>Status</th>
              <th>Expires</th>
              <th>Review</th>
            </tr>
          </thead>
          <tbody>
            {items.map((item) => (
              <tr key={item.jobId}>
                <td>{display(item.createdAt)}</td>
                <td>{item.mode}</td>
                <td>{item.status}</td>
                <td>{display(item.expiresAt)}</td>
                <td>
                  <button
                    type="button"
                    disabled={
                      busy ||
                      item.status !== 'staged' ||
                      Date.now() >= new Date(item.expiresAt).getTime()
                    }
                    onClick={() => open(item.jobId)}
                  >
                    Review staged workbook
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!busy && !items.length && <p>No staged workbooks.</p>}
      {next && (
        <button type="button" disabled={busy} onClick={more}>
          Load more staging jobs
        </button>
      )}
      {job && (
        <section aria-label="Staged workbook review">
          <h3>Staged workbook review</h3>
          <p role="status">{job.notice}</p>
          {job.templateVersion === correctionSchema.version ? (
            <p>Applied profile corrections: {job.committedCorrections || 0}.</p>
          ) : (
            <p>
              Confirmed identity rows: {job.committedRows || 0}. Historical admission remains a
              separate review.
            </p>
          )}
          <p>
            Expires {display(job.expiresAt)}. Compared with {job.preview.scope.people} people and{' '}
            {job.preview.scope.memberships} membership records.
          </p>
          <ul>
            {Object.entries(job.preview.counts).map(([status, count]) => (
              <li key={status}>
                {status.replaceAll('-', ' ')}: {count}
              </li>
            ))}
          </ul>
          <MembershipImportReviewDownload
            key={job.jobId}
            jobId={job.jobId}
            expiresAt={job.expiresAt}
            canExport={canExport}
            request={request}
          />
          {job.templateVersion === PEOPLE && (
            <MembershipImportPeople
              key={job.jobId + '-people'}
              job={job}
              request={request}
              onChanged={() => open(job.jobId, { keepJob: true })}
            />
          )}
          {job.templateVersion !== correctionSchema.version && job.templateVersion !== PEOPLE && (
            <div className="membership-table">
              <table className="membership-staging-preview">
                <caption>Identity reconciliation preview</caption>
                <thead>
                  <tr>
                    <th>Worksheet row</th>
                    <th>Result</th>
                    <th>Proposed action</th>
                    <th>Candidate person IDs</th>
                    <th>Issues</th>
                    <th>Proposed differences</th>
                  </tr>
                </thead>
                <tbody>
                  {job.preview.items.map((row) => (
                    <tr key={row.row}>
                      <td>{row.worksheetRow}</td>
                      <td>{row.status}</td>
                      <td>{row.proposedAction}</td>
                      <td>{row.candidates.map((c) => c.personId).join(', ') || '—'}</td>
                      <td>
                        {[...row.issues, ...row.candidates.flatMap((c) => c.conflicts)].join(
                          ', '
                        ) || '—'}
                      </td>
                      <td>
                        {row.differences
                          .map((d) => `${d.field}: ${d.existing || 'blank'} → ${d.proposed}`)
                          .join('; ') || '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {job.templateVersion === correctionSchema.version && (
            <MembershipBulkProfileCorrections
              key={job.jobId}
              job={job}
              request={request}
              onApplied={() => open(job.jobId, { keepJob: true })}
            />
          )}
          {job.templateVersion === PEOPLE && job.preview.finalised && job.preview.identity && (
            <>
              <MembershipHistoricalBatch
                key={job.jobId + '-batch'}
                jobId={job.jobId}
                request={request}
                onImported={() => open(job.jobId)}
              />
              <MembershipHistoricalRows
                key={job.jobId}
                job={{ ...job, preview: job.preview.identity }}
                request={request}
                onImported={() => open(job.jobId)}
              />
            </>
          )}
          {job.templateVersion === 'membership-historical-v2' && (
            <>
              <MembershipHistoricalBatch
                key={job.jobId + '-batch'}
                jobId={job.jobId}
                request={request}
                onImported={() => open(job.jobId)}
              />
              <MembershipHistoricalRows
                key={job.jobId}
                job={job}
                request={request}
                onImported={() => open(job.jobId)}
              />
            </>
          )}
          <label>
            <span>
              <input
                type="checkbox"
                checked={confirm}
                onChange={(e) => setConfirm(e.target.checked)}
              />{' '}
              Delete this staged workbook and its personal row data.
            </span>
          </label>
          <button type="button" disabled={busy || !confirm} onClick={discard}>
            Discard staged workbook
          </button>
          {job.templateVersion === correctionSchema.version ? (
            <p>Applied corrections remain in profile history when staged data is discarded.</p>
          ) : (
            <p>
              Historical admission and financial evidence are separate from identity import
              confirmation.
            </p>
          )}
        </section>
      )}
    </section>
  );
}
