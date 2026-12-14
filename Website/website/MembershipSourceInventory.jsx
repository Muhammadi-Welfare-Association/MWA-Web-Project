import React, { useEffect, useRef, useState } from 'react';
import MembershipSourceReview from './MembershipSourceReview.jsx';
const labels = {
  'niaz-sponsor': 'Niaz sponsors',
  'niaz-eoi': 'Niaz expressions of interest',
  'sandbox-donation': 'Sandbox donation payers',
  'event-contact': 'Event / booking contacts'
};
export default function MembershipSourceInventory({ kinds, request, onSaved }) {
  const [kind, setKind] = useState(kinds[0] || ''),
    [data, setData] = useState(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [choice, setChoice] = useState(null);
  const live = useRef(true),
    epoch = useRef(0);
  useEffect(() => {
    live.current = true;
    const activeEpoch = epoch;
    return () => {
      live.current = false;
      activeEpoch.current++;
    };
  }, []);
  function clear() {
    epoch.current++;
    setData(null);
    setChoice(null);
    setError('');
    setBusy(false);
  }
  async function load(after = '') {
    const stamp = ++epoch.current;
    setBusy(true);
    setError('');
    setChoice(null);
    if (!after) setData(null);
    try {
      const value = await request('/source-review/list', { kind, after });
      if (live.current && epoch.current === stamp) setData(value);
    } catch (e) {
      if (live.current && epoch.current === stamp) {
        setData(null);
        setError(e.message);
      }
    } finally {
      if (live.current && epoch.current === stamp) setBusy(false);
    }
  }
  if (!kinds.length || !kinds.includes(kind)) return null;
  return (
    <section className="membership-source-inventory" aria-labelledby="membership-sources-title">
      <h2 id="membership-sources-title">Sources</h2>
      <p>
        Find existing source records for identity review. Browse 25 original records at a time.
        Contact matches are suggestions requiring independent review. No person is selected, created
        or linked automatically.
      </p>
      <label>
        Browse source type
        <select
          value={kind}
          disabled={busy}
          onChange={(e) => {
            clear();
            setKind(e.target.value);
          }}
        >
          {kinds.map((k) => (
            <option key={k} value={k}>
              {labels[k]}
            </option>
          ))}
        </select>
      </label>
      <button type="button" disabled={busy} onClick={() => load()}>
        Browse original records
      </button>
      {busy && <p role="status">Loading source records…</p>}
      {error && <p role="alert">{error}</p>}
      {data && (
        <>
          <p>
            Only your currently assigned source modules are available. Original records and account
            ownership remain unchanged.
          </p>
          {!data.items.length && <p>No source records found.</p>}
          <div className="membership-table">
            <table>
              <thead>
                <tr>
                  <th>Original source</th>
                  <th>Contact / review status</th>
                  <th>Possible community identities</th>
                </tr>
              </thead>
              <tbody>
                {data.items.map((row) => (
                  <tr key={row.sourceId}>
                    <td>
                      {row.sourceId}
                      <p>Role: {row.role}</p>
                      {row.sandbox && <p>Sandbox only — no live payment authority.</p>}
                      {row.association && (
                        <p>
                          Association: {row.association.status} · {row.association.personId}
                        </p>
                      )}
                    </td>
                    <td>
                      {row.contact ? (
                        <>
                          <p>{row.contact.name}</p>
                          <p>
                            {row.contact.email} {row.contact.mobile}
                          </p>
                        </>
                      ) : (
                        <p>Original contact needs module review.</p>
                      )}
                      {row.hold && <p>{row.hold}</p>}
                    </td>
                    <td>
                      <p>{row.matchStatus.replaceAll('_', ' ').replaceAll('-', ' ')}</p>
                      {row.candidates.map((candidate) => (
                        <p key={candidate.personId}>
                          {candidate.name} · {candidate.personId}
                          <br />
                          Matches: {candidate.reasons.join(', ')}
                          {candidate.conflicts.length > 0 && (
                            <span> · Conflicts: {candidate.conflicts.join(', ')}</span>
                          )}
                          <br />
                          <button
                            type="button"
                            disabled={busy || !!row.hold}
                            onClick={() => {
                              setChoice({ row, personId: candidate.personId });
                            }}
                          >
                            Review {candidate.name || candidate.personId} for {row.sourceId}
                          </button>
                        </p>
                      ))}
                      {!row.hold && (
                        <form
                          onSubmit={(e) => {
                            e.preventDefault();
                            const id = new FormData(e.currentTarget).get('existingPersonId').trim();
                            setChoice({ row, personId: id });
                          }}
                        >
                          <label>
                            Existing canonical person ID for {row.sourceId}
                            <input name="existingPersonId" required maxLength={128} />
                          </label>
                          <button disabled={busy}>Review another existing person</button>
                        </form>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {data.next && (
            <button type="button" disabled={busy} onClick={() => load(data.next)}>
              Next source page
            </button>
          )}
        </>
      )}
      {choice && (
        <section>
          <h3>Selected identity review</h3>
          <p>
            {choice.personId} · {choice.row.sourceId}
          </p>
          <button type="button" onClick={() => setChoice(null)}>
            Close selected review
          </button>
          <MembershipSourceReview
            key={kind + ':' + choice.row.sourceId + ':' + choice.personId}
            personId={choice.personId}
            kinds={[kind]}
            initialKind={kind}
            initialSourceId={choice.row.sourceId}
            request={request}
            onSaved={() => {
              clear();
              onSaved?.();
            }}
          />
        </section>
      )}
    </section>
  );
}
