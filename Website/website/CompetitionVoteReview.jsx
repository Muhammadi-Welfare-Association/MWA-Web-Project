import React, { useEffect, useState } from 'react';

export default function CompetitionVoteReview({ competition, api }) {
  const [rows, setRows] = useState([]),
    [next, setNext] = useState(null),
    [selected, setSelected] = useState(null),
    [reason, setReason] = useState(''),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [notice, setNotice] = useState('');
  async function load(after = '') {
    if (!competition?.id) return;
    setBusy(true);
    setError('');
    try {
      const page = await api(
        '/ballots?' + new URLSearchParams({ id: competition.id, ...(after ? { after } : {}) })
      );
      setRows((current) => (after ? [...current, ...page.items] : page.items));
      setNext(page.next);
    } catch (problem) {
      setError(problem.message);
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    setRows([]);
    setSelected(null);
    void load();
  }, [competition?.id]);
  async function invalidate() {
    if (!selected || !reason.trim()) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const result = await api('/ballots/invalidate', {
        method: 'POST',
        body: JSON.stringify({ id: competition.id, ballotId: selected.id, reason: reason.trim() })
      });
      setRows((current) =>
        current.map((row) =>
          row.id === selected.id ? { ...row, valid: false, invalidationReason: reason.trim() } : row
        )
      );
      setSelected(null);
      setReason('');
      setNotice(
        result.resultRecalculationRequired
          ? 'Ballot invalidated and audited. Recalculate results before approval.'
          : 'Ballot invalidated and audited.'
      );
    } catch (problem) {
      setError(problem.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="competition-detail">
      <h3>Vote review</h3>
      <p>
        Only verified ballot references are shown here. Voter email addresses are not included.
        Invalidating a ballot is permanent and requires a reason.
      </p>
      {error && (
        <p className="competition-error" role="alert">
          {error}
        </p>
      )}
      {notice && <p role="status">{notice}</p>}
      <button type="button" disabled={busy} onClick={() => void load()}>
        Refresh ballots
      </button>
      <div className="competition-results-table-wrap">
        <table>
          <thead>
            <tr>
              <th>Received</th>
              <th>Ballot</th>
              <th>Entry</th>
              <th>Status</th>
              <th>Action</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.id}>
                <td>
                  {new Date(row.createdAt).toLocaleString('en-AU', {
                    timeZone: 'Australia/Sydney'
                  })}
                </td>
                <td>{row.id.slice(0, 12)}…</td>
                <td>{row.entryId.slice(0, 12)}…</td>
                <td>{row.valid ? 'Valid' : `Invalid: ${row.invalidationReason}`}</td>
                <td>
                  {row.valid && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => {
                        setSelected(row);
                        setReason('');
                      }}
                    >
                      Review
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!rows.length && !busy && <p>No ballots have been recorded.</p>}
      {next && (
        <button type="button" disabled={busy} onClick={() => void load(next)}>
          Load more ballots
        </button>
      )}
      {selected && (
        <div className="competition-entry-review-decision">
          <h4>Invalidate ballot {selected.id.slice(0, 12)}…</h4>
          <label>
            Reason
            <textarea
              maxLength={1000}
              required
              value={reason}
              onChange={(event) => setReason(event.target.value)}
            />
          </label>
          <div className="registration-actions">
            <button type="button" disabled={busy} onClick={() => setReason('')}>
              Clear
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setSelected(null);
                setReason('');
              }}
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={busy || !reason.trim()}
              onClick={() => void invalidate()}
            >
              Invalidate ballot
            </button>
          </div>
        </div>
      )}
      {busy && <p role="status">Checking ballots…</p>}
    </section>
  );
}
