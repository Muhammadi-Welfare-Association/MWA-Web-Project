import React, { useEffect, useState } from 'react';

export default function CompetitionPrizeClearanceAdmin({
  competitionId,
  entryId,
  api,
  isSuperAdmin,
  requiredFilesApproved
}) {
  const [data, setData] = useState(null),
    [notes, setNotes] = useState({}),
    [checked, setChecked] = useState({}),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [notice, setNotice] = useState('');
  async function load() {
    setBusy(true);
    setError('');
    try {
      setData(
        await api('/prize-clearances?' + new URLSearchParams({ id: competitionId, entryId }))
      );
    } catch (problem) {
      setError(problem.message);
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    void load();
  }, [competitionId, entryId, requiredFilesApproved]);
  async function decide(item, status) {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await api('/prize-clearances/decide', {
        method: 'POST',
        body: JSON.stringify({
          id: competitionId,
          entryId,
          prizeId: item.id,
          revision: item.revision,
          status,
          note: notes[item.id] || '',
          conditionsReviewed: status === 'cleared' && checked[item.id] === true
        })
      });
      setNotice(
        status === 'cleared'
          ? 'Conditions cleared for finance review. No payment was made.'
          : 'Prize conditions marked withheld. No payment was made.'
      );
      await load();
    } catch (problem) {
      setError(problem.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="competition-detail">
      <h4>Prize conditions review</h4>
      <p>
        The Super Admin records whether the configured prize conditions have been checked. “Cleared”
        means ready for a separate Treasurer review; it does not issue a payment or record an
        expense.
      </p>
      {error && (
        <p className="competition-error" role="alert">
          {error}
        </p>
      )}
      {notice && <p role="status">{notice}</p>}
      {data && (
        <>
          <p>
            {data.allRequiredApproved
              ? 'Required winner files are approved.'
              : 'Required winner files remain outstanding.'}
          </p>
          {!data.items.length && <p>No prizes are configured for this competition.</p>}
          {data.items.map((item) => (
            <div key={item.id} className="competition-public-card">
              <strong>{item.name}</strong>
              <p>
                {item.type.replaceAll('-', ' ')}
                {item.value ? ` · AUD $${item.value}` : ''} · {item.status.replaceAll('-', ' ')}
              </p>
              {item.conditions && <p>Conditions: {item.conditions}</p>}
              {item.reviewedAt && (
                <p>
                  Reviewed {new Date(item.reviewedAt).toLocaleDateString('en-AU')}: {item.note}
                </p>
              )}
              {isSuperAdmin && (
                <>
                  <label className="competition-field">
                    Review note
                    <input
                      maxLength={1000}
                      value={notes[item.id] || ''}
                      onChange={(event) =>
                        setNotes((current) => ({ ...current, [item.id]: event.target.value }))
                      }
                    />
                  </label>
                  <label>
                    <input
                      type="checkbox"
                      checked={checked[item.id] === true}
                      onChange={(event) =>
                        setChecked((current) => ({ ...current, [item.id]: event.target.checked }))
                      }
                    />{' '}
                    I have reviewed the listed conditions and supporting evidence.
                  </label>
                  <div className="registration-actions">
                    <button
                      type="button"
                      disabled={
                        busy ||
                        !data.allRequiredApproved ||
                        !checked[item.id] ||
                        !notes[item.id]?.trim()
                      }
                      onClick={() => void decide(item, 'cleared')}
                    >
                      Clear for finance review
                    </button>
                    <button
                      type="button"
                      disabled={busy || !notes[item.id]?.trim()}
                      onClick={() => void decide(item, 'withheld')}
                    >
                      Withhold
                    </button>
                  </div>
                </>
              )}
            </div>
          ))}
        </>
      )}
      {busy && <p role="status">Checking prize conditions…</p>}
    </section>
  );
}
