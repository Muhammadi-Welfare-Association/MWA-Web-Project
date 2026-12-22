import React, { useEffect, useState } from 'react';
import { auth } from '@calendar/firebase/firebase.js';
import CompetitionPrizeClearanceAdmin from './CompetitionPrizeClearanceAdmin.jsx';

export default function CompetitionDeliverablesAdmin({ competition, api, isSuperAdmin }) {
  const [rows, setRows] = useState([]),
    [notes, setNotes] = useState({}),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [notice, setNotice] = useState('');
  async function load() {
    if (!competition?.id) return;
    setBusy(true);
    setError('');
    try {
      const result = await api('/results?id=' + encodeURIComponent(competition.id)),
        winners =
          result.result?.selectedWinnerEntryIds ||
          [result.result?.selectedWinnerEntryId].filter(Boolean);
      if (!result.result?.approvedAt || !winners.length) {
        setRows([]);
        return;
      }
      const data = await Promise.all(
        winners.map(async (entryId) => ({
          entryId,
          ...(await api('/deliverables?' + new URLSearchParams({ id: competition.id, entryId })))
        }))
      );
      setRows(data);
    } catch (problem) {
      if (!/not available/i.test(problem.message)) setError(problem.message);
      setRows([]);
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    void load();
  }, [competition?.id, competition?.status]);
  async function review(entryId, item, decision) {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await api('/deliverables/review', {
        method: 'POST',
        body: JSON.stringify({
          id: competition.id,
          entryId,
          deliverableId: item.id,
          version: item.version,
          decision,
          note: notes[entryId + ':' + item.id] || ''
        })
      });
      setNotice('Deliverable decision saved and audited.');
      await load();
    } catch (problem) {
      setError(problem.message);
    } finally {
      setBusy(false);
    }
  }
  async function download(entryId, item) {
    setBusy(true);
    setError('');
    try {
      const user = auth.currentUser;
      if (!user) throw Error('Sign in again.');
      const response = await fetch(
        '/api/competitions/deliverables/file?' +
          new URLSearchParams({ id: competition.id, entryId, deliverableId: item.id }),
        { cache: 'no-store', headers: { Authorization: 'Bearer ' + (await user.getIdToken()) } }
      );
      if (!response.ok) {
        const body = await response.json();
        throw Error(body.error || 'The file could not be downloaded.');
      }
      const blob = await response.blob(),
        url = URL.createObjectURL(blob),
        link = document.createElement('a');
      link.href = url;
      link.download = (item.fileName || 'mwa-deliverable').replace(/[^A-Za-z0-9._-]/g, '_');
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    } catch (problem) {
      setError(problem.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="competition-detail">
      <h3>Winner deliverables</h3>
      <p>
        Review the selected winners’ private files before approving prize release. This screen
        records file review; it does not issue a payment.
      </p>
      {error && (
        <p className="competition-error" role="alert">
          {error}
        </p>
      )}
      {notice && <p role="status">{notice}</p>}
      {!rows.length && !busy && (
        <p>Approved results and selected winners are required before deliverables appear.</p>
      )}
      {rows.map((row) => (
        <div key={row.entryId}>
          <h4>Winning entry {row.entryId.slice(0, 12)}…</h4>
          <p>
            {row.allRequiredApproved
              ? 'All required files approved. Check remaining prize conditions.'
              : 'Required files are still outstanding.'}
          </p>
          <div className="competition-results-table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Deliverable</th>
                  <th>Status</th>
                  <th>File</th>
                  <th>Review</th>
                </tr>
              </thead>
              <tbody>
                {row.items.map((item) => (
                  <tr key={item.id}>
                    <td>
                      {item.name}
                      {item.required ? ' *' : ''}
                    </td>
                    <td>{item.status.replaceAll('-', ' ')}</td>
                    <td>
                      {item.fileName ? (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void download(row.entryId, item)}
                        >
                          {item.fileName}
                        </button>
                      ) : (
                        '—'
                      )}
                    </td>
                    <td>
                      {item.status === 'submitted' ? (
                        <>
                          <label>
                            Review note
                            <input
                              value={notes[row.entryId + ':' + item.id] || ''}
                              onChange={(event) =>
                                setNotes((current) => ({
                                  ...current,
                                  [row.entryId + ':' + item.id]: event.target.value
                                }))
                              }
                            />
                          </label>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void review(row.entryId, item, 'approved')}
                          >
                            Approve
                          </button>
                          <button
                            type="button"
                            disabled={busy || !(notes[row.entryId + ':' + item.id] || '').trim()}
                            onClick={() => void review(row.entryId, item, 'revision-requested')}
                          >
                            Request revision
                          </button>
                        </>
                      ) : (
                        item.reviewNote || '—'
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <CompetitionPrizeClearanceAdmin
            competitionId={competition.id}
            entryId={row.entryId}
            api={api}
            isSuperAdmin={isSuperAdmin}
            requiredFilesApproved={row.allRequiredApproved}
          />
        </div>
      ))}
      {busy && <p role="status">Checking deliverables…</p>}
    </section>
  );
}
