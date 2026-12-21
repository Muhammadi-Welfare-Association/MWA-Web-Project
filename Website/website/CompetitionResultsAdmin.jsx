import React, { useEffect, useState } from 'react';

export default function CompetitionResultsAdmin({ competition, api, isSuperAdmin }) {
  const [result, setResult] = useState(null),
    [chosen, setChosen] = useState([]),
    [reason, setReason] = useState(''),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [notice, setNotice] = useState('');
  function setSnapshot(data) {
    setResult(data);
    setChosen(
      data?.selectedWinnerEntryIds?.length
        ? data.selectedWinnerEntryIds
        : data?.groups?.flatMap((group) =>
            group.rows
              .filter((row) => row.rank <= group.winnerCount)
              .slice(0, group.winnerCount)
              .map((row) => row.entryId)
          ) || []
    );
  }
  async function load() {
    if (!competition?.id) return;
    setBusy(true);
    setError('');
    try {
      const data = await api('/results?id=' + encodeURIComponent(competition.id));
      setSnapshot(data.result);
    } catch (problem) {
      if (!/not available/i.test(problem.message)) setError(problem.message);
      setSnapshot(null);
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    void load();
  }, [competition?.id]);
  async function action(path, body) {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const data = await api(path, { method: 'POST', body: JSON.stringify(body) });
      setSnapshot(data.result);
      setNotice(
        path.endsWith('approve')
          ? 'Results approved. Advance the competition to Results Published when ready.'
          : 'Result calculation saved for review. Nothing is public yet.'
      );
    } catch (problem) {
      setError(problem.message);
    } finally {
      setBusy(false);
    }
  }
  function select(group, id) {
    setChosen((previous) => [
      ...previous.filter((value) => !group.rows.some((row) => row.entryId === value)),
      id
    ]);
  }
  const groups = result?.groups || [];
  const choicesValid =
    groups.length > 0 &&
    groups.every(
      (group) =>
        chosen.filter((id) => group.rows.some((row) => row.entryId === id)).length ===
        group.winnerCount
    );
  return (
    <section className="competition-detail competition-results-admin">
      <h3>Results and approval</h3>
      <p>
        Calculate results after final judging and any configured voting. Each category has its own
        ranking. The MWA Super Admin approves the saved result before publication.
      </p>
      {error && (
        <p className="competition-error" role="alert">
          {error}
        </p>
      )}
      {notice && <p role="status">{notice}</p>}
      {competition.status === 'awaiting-approval' && (
        <button
          type="button"
          disabled={busy || !!result?.approvedAt}
          onClick={() =>
            action('/results/calculate', { id: competition.id, revision: competition.revision })
          }
        >
          Calculate or refresh results
        </button>
      )}
      {result && (
        <>
          <p>
            Snapshot: <code>{result.digest}</code>
          </p>
          <p>
            {result.approvedAt
              ? result.noAward
                ? 'No award approved and locked'
                : 'Approved and locked'
              : 'Awaiting explicit approval'}{' '}
            · Judging {result.weights.judging}% · Voting {result.weights.voting}% · Automatic{' '}
            {result.weights.automatic}%
          </p>
          {groups.map((group) => (
            <section key={group.categoryId}>
              <h4>{group.name}</h4>
              <div className="competition-results-table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Rank</th>
                      <th>Entry ID</th>
                      <th>Judging</th>
                      <th>Votes</th>
                      <th>Vote score</th>
                      <th>Total</th>
                    </tr>
                  </thead>
                  <tbody>
                    {group.rows.map((row) => (
                      <tr key={row.entryId}>
                        <td>{row.rank}</td>
                        <td>
                          <code>{row.entryId.slice(0, 12)}…</code>
                        </td>
                        <td>{row.judging.toFixed(1)}</td>
                        <td>{row.verifiedVotes}</td>
                        <td>{row.voting.toFixed(1)}</td>
                        <td>
                          <strong>{row.total.toFixed(2)}</strong>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {group.requiresTieDecision && (
                <p className="competition-error">
                  A winner line is tied. Record the committee decision below.
                </p>
              )}
              {!result.approvedAt &&
                isSuperAdmin &&
                competition.status === 'awaiting-approval' &&
                group.winnerCount === 1 && (
                  <label className="competition-field">
                    Winner for {group.name}
                    <select
                      value={
                        chosen.find((id) => group.rows.some((row) => row.entryId === id)) || ''
                      }
                      onChange={(event) => select(group, event.target.value)}
                    >
                      <option value="">Choose entry</option>
                      {group.rows
                        .filter((row) => row.rank <= group.winnerCount)
                        .map((row) => (
                          <option key={row.entryId} value={row.entryId}>
                            Rank {row.rank} · {row.entryId.slice(0, 12)}
                          </option>
                        ))}
                    </select>
                  </label>
                )}
              {!result.approvedAt &&
                isSuperAdmin &&
                competition.status === 'awaiting-approval' &&
                group.winnerCount > 1 && (
                  <fieldset>
                    <legend>
                      Choose {group.winnerCount} winners for {group.name}
                    </legend>
                    {group.rows
                      .filter((row) => row.rank <= group.winnerCount)
                      .map((row) => (
                        <label key={row.entryId}>
                          <input
                            type="checkbox"
                            checked={chosen.includes(row.entryId)}
                            onChange={(event) =>
                              setChosen((previous) =>
                                event.target.checked
                                  ? [...previous, row.entryId]
                                  : previous.filter((id) => id !== row.entryId)
                              )
                            }
                          />{' '}
                          Rank {row.rank} · {row.entryId.slice(0, 12)}
                        </label>
                      ))}
                  </fieldset>
                )}
            </section>
          ))}
          {!result.approvedAt && isSuperAdmin && competition.status === 'awaiting-approval' && (
            <>
              <label className="competition-field">
                Approval note
                <textarea
                  maxLength={1000}
                  value={reason}
                  onChange={(event) => setReason(event.target.value)}
                  placeholder="Committee endorsement or tie decision"
                />
              </label>
              <button
                type="button"
                disabled={busy || !choicesValid || (result.requiresTieDecision && !reason.trim())}
                onClick={() => {
                  if (
                    window.confirm(
                      'Approve this result snapshot? Approval is audited and cannot be undone here.'
                    )
                  )
                    void action('/results/approve', {
                      id: competition.id,
                      digest: result.digest,
                      selectedWinnerEntryIds: chosen,
                      reason
                    });
                }}
              >
                Approve results
              </button>
              {competition.config.scoring.allowNoAward && (
                <button
                  type="button"
                  disabled={busy || !reason.trim()}
                  onClick={() => {
                    if (
                      window.confirm(
                        'Approve this competition with no winner? The reason will be kept in the audit record.'
                      )
                    )
                      void action('/results/approve', {
                        id: competition.id,
                        digest: result.digest,
                        noAward: true,
                        reason
                      });
                  }}
                >
                  Approve no award
                </button>
              )}
            </>
          )}
        </>
      )}
      {busy && <p role="status">Checking results…</p>}
    </section>
  );
}
