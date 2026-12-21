import React, { useEffect, useState } from 'react';
import { auth } from '@calendar/firebase/firebase.js';
import { entriesCsv } from './competition-csv.mjs';

const date = (value) =>
  value
    ? new Date(value).toLocaleString('en-AU', {
        timeZone: 'Australia/Sydney',
        dateStyle: 'medium',
        timeStyle: 'short'
      })
    : '—';
const answer = (value) =>
  value == null || value === ''
    ? '—'
    : Array.isArray(value)
      ? value.join(', ')
      : typeof value === 'object'
        ? value.name || JSON.stringify(value)
        : String(value);

export default function CompetitionEntryReview({ competitionId, method, categories = [], api }) {
  const [forms, setForms] = useState([]),
    [formId, setFormId] = useState(''),
    [entries, setEntries] = useState([]),
    [next, setNext] = useState(null),
    [selected, setSelected] = useState(null),
    [status, setStatus] = useState('pending'),
    [reason, setReason] = useState(''),
    [attendanceStatus, setAttendanceStatus] = useState('not-recorded'),
    [attendanceNote, setAttendanceNote] = useState(''),
    [withdrawalNote, setWithdrawalNote] = useState(''),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [notice, setNotice] = useState('');
  useEffect(() => {
    if (!competitionId) return;
    let active = true;
    setForms([]);
    setFormId('');
    setEntries([]);
    setSelected(null);
    api('/forms?id=' + encodeURIComponent(competitionId))
      .then((data) => {
        if (active) {
          setForms(data.items);
          setFormId(data.items[0]?.id || '');
        }
      })
      .catch((problem) => {
        if (active) setError(problem.message);
      });
    return () => {
      active = false;
    };
  }, [competitionId]);
  async function load(id = formId, after = '') {
    if (!id) return;
    setBusy(true);
    setError('');
    try {
      const data = await api(
        '/entries?' +
          new URLSearchParams({ id: competitionId, formId: id, ...(after ? { after } : {}) })
      );
      setEntries((current) => (after ? [...current, ...data.items] : data.items));
      setNext(data.next);
    } catch (problem) {
      setError(problem.message);
    } finally {
      setBusy(false);
    }
  }
  async function exportEntries() {
    if (!formId) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const rows = [];
      let after = '';
      do {
        const page = await api(
          '/entries/export?' +
            new URLSearchParams({ id: competitionId, formId, ...(after ? { after } : {}) })
        );
        rows.push(...page.rows);
        if (rows.length > 10000)
          throw Error('This export exceeds 10,000 entries. Ask MWA for a scheduled report.');
        after = page.next || '';
      } while (after);
      const blob = new Blob([entriesCsv(rows)], { type: 'text/csv;charset=utf-8' }),
        url = URL.createObjectURL(blob),
        link = document.createElement('a');
      link.href = url;
      link.download = 'MWA-competition-' + competitionId + '-' + formId + '-entries.csv';
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 60000);
      setNotice(
        `${rows.length} entries exported. Keep this file private; it includes verified contact details.`
      );
    } catch (problem) {
      setError(problem.message);
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    if (formId) {
      setEntries([]);
      setSelected(null);
      load(formId);
    }
  }, [formId]);
  async function open(id) {
    setBusy(true);
    setError('');
    try {
      const data = await api(
        '/entry?' + new URLSearchParams({ id: competitionId, formId, entryId: id })
      );
      setSelected(data.entry);
      setStatus(data.entry.review.status);
      setReason(data.entry.review.reason || '');
      setAttendanceStatus(data.entry.attendance?.status || 'not-recorded');
      setAttendanceNote(data.entry.attendance?.note || '');
      setWithdrawalNote('');
    } catch (problem) {
      setError(problem.message);
    } finally {
      setBusy(false);
    }
  }
  async function download(field) {
    if (!selected) return;
    setBusy(true);
    setError('');
    try {
      const user = auth.currentUser;
      if (!user) throw Error('Sign in again.');
      const query = new URLSearchParams({
          id: competitionId,
          formId,
          entryId: selected.id,
          fieldId: field.id
        }),
        response = await fetch('/api/competitions/entry-file?' + query, {
          headers: { Authorization: 'Bearer ' + (await user.getIdToken()) },
          cache: 'no-store'
        });
      if (!response.ok) {
        const data = await response.json();
        throw Error(data.error || 'The entry image could not be downloaded.');
      }
      const blob = await response.blob(),
        url = URL.createObjectURL(blob),
        link = document.createElement('a');
      link.href = url;
      link.download =
        'MWA-entry-' +
        selected.reference.replace(/[^A-Za-z0-9_-]/g, '_') +
        '-' +
        field.id +
        '.' +
        (selected.answers[field.id]?.type?.split('/')[1] || 'image');
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    } catch (problem) {
      setError(problem.message);
    } finally {
      setBusy(false);
    }
  }
  async function decide() {
    if (!selected) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const data = await api('/entry-decision', {
        method: 'POST',
        body: JSON.stringify({
          id: competitionId,
          formId,
          entryId: selected.id,
          status,
          reason,
          revision: selected.review.revision
        })
      });
      setSelected((current) => ({ ...current, review: data.review }));
      setEntries((current) =>
        current.map((row) => (row.id === selected.id ? { ...row, review: data.review } : row))
      );
      setNotice('Eligibility decision saved. No notification has been sent.');
    } catch (problem) {
      setError(problem.message);
    } finally {
      setBusy(false);
    }
  }
  async function saveAttendance() {
    if (!selected) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const data = await api('/entry-attendance', {
        method: 'POST',
        body: JSON.stringify({
          id: competitionId,
          formId,
          entryId: selected.id,
          status: attendanceStatus,
          note: attendanceNote,
          revision: selected.attendance?.revision || 0
        })
      });
      setSelected((current) => ({ ...current, attendance: data.attendance }));
      setEntries((current) =>
        current.map((row) =>
          row.id === selected.id ? { ...row, attendance: data.attendance } : row
        )
      );
      setNotice('Attendance recorded and audited.');
    } catch (problem) {
      setError(problem.message);
    } finally {
      setBusy(false);
    }
  }
  async function decideWithdrawal(decision) {
    if (!selected?.withdrawal) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const data = await api('/entry-withdrawal', {
        method: 'POST',
        body: JSON.stringify({
          id: competitionId,
          formId,
          entryId: selected.id,
          decision,
          note: withdrawalNote,
          revision: selected.withdrawal.revision
        })
      });
      setSelected((current) => ({ ...current, withdrawal: data.withdrawal, review: data.review }));
      setEntries((current) =>
        current.map((row) =>
          row.id === selected.id
            ? { ...row, withdrawal: data.withdrawal, review: data.review }
            : row
        )
      );
      setNotice('Withdrawal decision saved and audited.');
    } catch (problem) {
      setError(problem.message);
    } finally {
      setBusy(false);
    }
  }
  if (!competitionId)
    return (
      <section className="competition-detail">
        <h3>Entry review</h3>
        <p>Save the competition first.</p>
      </section>
    );
  return (
    <section className="competition-detail competition-entry-review">
      <h3>Entry review</h3>
      <p>
        Review submissions before judging. Decisions are recorded in the audit log; this screen does
        not email participants.
      </p>
      {error && (
        <p className="competition-error" role="alert">
          {error}
        </p>
      )}
      {notice && <p role="status">{notice}</p>}
      {forms.length ? (
        <>
          <label className="competition-field">
            Linked form
            <select value={formId} onChange={(event) => setFormId(event.target.value)}>
              {forms.map((form) => (
                <option value={form.id} key={form.id}>
                  {form.title}
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            className="btn alt"
            disabled={busy || !formId}
            onClick={() => void exportEntries()}
          >
            Download entries CSV
          </button>
          <div className="competition-entry-review-layout">
            <div className="competition-entry-review-list" aria-label="Entries">
              {entries.map((row) => (
                <button
                  type="button"
                  key={row.id}
                  className={selected?.id === row.id ? 'is-selected' : ''}
                  onClick={() => open(row.id)}
                >
                  <strong>{row.reference}</strong>
                  <span>
                    {date(row.createdAt)} · {row.review.status.replaceAll('-', ' ')}
                    {row.withdrawal && !row.withdrawal.decision ? ' · withdrawal requested' : ''}
                  </span>
                </button>
              ))}
              {!busy && !entries.length && <p>No entries have been submitted through this form.</p>}
              {next && (
                <button type="button" disabled={busy} onClick={() => load(formId, next)}>
                  Load more entries
                </button>
              )}
            </div>
            {selected && (
              <div className="competition-entry-review-detail">
                <h4>{selected.reference}</h4>
                <p>
                  Submitted {date(selected.createdAt)} · {selected.phase}
                  {selected.categoryId
                    ? ' · ' +
                      (categories.find((row) => row.id === selected.categoryId)?.name ||
                        selected.categoryId)
                    : ''}
                </p>
                <p>
                  Verified {selected.verifiedContact?.method || 'contact'}:{' '}
                  {selected.verifiedContact?.contact || 'not recorded'}
                </p>
                {selected.withdrawal && (
                  <div className="competition-entry-review-decision">
                    <h4>Withdrawal request</h4>
                    <p>
                      Requested {date(selected.withdrawal.requestedAt)} ·{' '}
                      {selected.withdrawal.reason}
                    </p>
                    {selected.withdrawal.decision ? (
                      <p>
                        Decision: {selected.withdrawal.decision.status} ·{' '}
                        {selected.withdrawal.decision.note || 'No note'}
                      </p>
                    ) : (
                      <>
                        <label className="competition-field">
                          Decision note
                          <textarea
                            maxLength={1000}
                            value={withdrawalNote}
                            onChange={(event) => setWithdrawalNote(event.target.value)}
                          />
                        </label>
                        <div className="registration-actions">
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => setWithdrawalNote('')}
                          >
                            Clear
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void decideWithdrawal('approve')}
                          >
                            Approve withdrawal
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void decideWithdrawal('decline')}
                          >
                            Decline request
                          </button>
                        </div>
                      </>
                    )}
                  </div>
                )}
                <dl>
                  {selected.fields.map((field) => (
                    <React.Fragment key={field.id}>
                      <dt>{field.label}</dt>
                      <dd>
                        {answer(selected.answers[field.id])}
                        {['image', 'document'].includes(field.type) &&
                          selected.answers[field.id]?.fileId && (
                            <button type="button" disabled={busy} onClick={() => download(field)}>
                              Download private file
                            </button>
                          )}
                      </dd>
                    </React.Fragment>
                  ))}
                </dl>
                <div className="competition-entry-review-decision">
                  <label className="competition-field">
                    Eligibility decision
                    <select value={status} onChange={(event) => setStatus(event.target.value)}>
                      <option value="pending">Pending review</option>
                      <option value="eligible">Eligible</option>
                      <option value="needs-information">Needs information</option>
                      <option value="ineligible">Ineligible</option>
                    </select>
                  </label>
                  <label className="competition-field">
                    Reason or review note
                    <textarea
                      value={reason}
                      maxLength={1000}
                      onChange={(event) => setReason(event.target.value)}
                    />
                  </label>
                  <div className="registration-actions">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => {
                        setStatus(selected.review.status);
                        setReason(selected.review.reason || '');
                      }}
                    >
                      Clear changes
                    </button>
                    <button type="button" disabled={busy} onClick={() => setSelected(null)}>
                      Cancel
                    </button>
                    <button
                      type="button"
                      disabled={busy || (status !== 'eligible' && !reason.trim())}
                      onClick={decide}
                    >
                      Save decision
                    </button>
                  </div>
                </div>
                {['in-person', 'hybrid'].includes(method) &&
                  selected.phase === 'registration' &&
                  selected.review.status === 'eligible' && (
                    <div className="competition-entry-review-decision">
                      <h4>Attendance</h4>
                      <p>
                        Current:{' '}
                        {selected.attendance?.status?.replaceAll('-', ' ') || 'not recorded'}
                      </p>
                      <label className="competition-field">
                        Attendance status
                        <select
                          value={attendanceStatus}
                          onChange={(event) => setAttendanceStatus(event.target.value)}
                        >
                          <option value="not-recorded">Choose status</option>
                          <option value="present">Present</option>
                          <option value="absent">Absent</option>
                          <option value="excused">Excused</option>
                        </select>
                      </label>
                      <label className="competition-field">
                        Attendance note
                        <textarea
                          maxLength={1000}
                          value={attendanceNote}
                          onChange={(event) => setAttendanceNote(event.target.value)}
                        />
                      </label>
                      <div className="registration-actions">
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => {
                            setAttendanceStatus(selected.attendance?.status || 'not-recorded');
                            setAttendanceNote(selected.attendance?.note || '');
                          }}
                        >
                          Clear changes
                        </button>
                        <button
                          type="button"
                          disabled={busy || attendanceStatus === 'not-recorded'}
                          onClick={saveAttendance}
                        >
                          Save attendance
                        </button>
                      </div>
                    </div>
                  )}
              </div>
            )}
          </div>
        </>
      ) : (
        <p>No linked form is available yet.</p>
      )}
      {busy && <p role="status">Loading…</p>}
    </section>
  );
}
