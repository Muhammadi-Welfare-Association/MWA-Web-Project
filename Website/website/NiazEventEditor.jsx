import AdminBackButton from '@calendar/components/AdminBackButton.jsx';
import React, { useEffect, useRef, useState } from 'react';
import { Search, Plus, Pencil, Trash2 } from 'lucide-react';
import { niazApi } from './niaz-client.js';
const label = {
  one_time: 'One time',
  permanent: 'Permanent sponsorship',
  cash_donation: 'Cash donation',
  annual: 'Annual (existing)'
};
export default function NiazEventEditor({
  detail,
  finance = false,
  manage,
  busy,
  onSave,
  onDirty,
  onCancel
}) {
  const initial = () => ({
    mwaArranged: detail.coverage.mwaArranged === true,
    arrangementConfirmed: detail.coverage.arrangementConfirmed === true,
    acceptExtraEOIs: detail.coverage.acceptExtraEOIs === true,
    notes: detail.coverage.notes || '',
    funds:
      detail.coverage.fundsRequiredCents == null
        ? ''
        : String(detail.coverage.fundsRequiredCents / 100),
    assignments: detail.assignments
      .filter((row) => row.status === 'approved')
      .map((row) => ({ ...row }))
  });
  const [editing, setEditing] = useState(false),
    [draft, setDraft] = useState(initial),
    [adding, setAdding] = useState(false),
    [search, setSearch] = useState(''),
    [sponsors, setSponsors] = useState([]),
    [loading, setLoading] = useState(false),
    [error, setError] = useState('');
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  function change(value) {
    setDraft((current) => ({ ...current, ...value }));
    onDirty(true);
  }
  async function chooseSponsor() {
    setAdding(true);
    if (sponsors.length) return;
    setLoading(true);
    setError('');
    try {
      let after = '',
        all = [];
      do {
        const data = await niazApi(
          '/sponsors' + (after ? '?after=' + encodeURIComponent(after) : '')
        );
        all.push(...data.items);
        after = data.next;
        if (all.length >= 10000 && after)
          throw Error('Directory exceeds this search limit. Contact support for a scoped lookup.');
      } while (after);
      if (live.current) setSponsors(all);
    } catch (e) {
      if (live.current) setError(e.message);
    } finally {
      if (live.current) setLoading(false);
    }
  }
  function reset() {
    setDraft(initial());
    setEditing(false);
    setAdding(false);
    setSearch('');
    onDirty(false);
  }
  const matches = sponsors
    .filter(
      (s) =>
        s.active &&
        !draft.assignments.some((row) => row.sponsorId === s.id) &&
        (s.name + ' ' + s.email + ' ' + s.phone).toLowerCase().includes(search.toLowerCase())
    )
    .slice(0, 12);
  return (
    <article className="niaz-panel niaz-event-editor">
      {!editing && <AdminBackButton onBack={onCancel} label="Back to list" />}
      <header className="niaz-section-heading">
        <div>
          <h2>{detail.event.title}</h2>
          <p>
            {new Date(detail.event.startAt).toLocaleString('en-AU', {
              timeZone: 'Australia/Sydney'
            })}
          </p>
        </div>
        {manage && !editing && (
          <button className="btn alt" disabled={busy} onClick={() => setEditing(true)}>
            <Pencil size={16} />
            Edit arrangements
          </button>
        )}
      </header>
      {!editing ? (
        <>
          <p>{detail.badges.join(' · ')}</p>
          <p>
            <strong>
              {detail.coverage.mwaArranged
                ? 'MWA Arranged'
                : draft.assignments.length
                  ? 'External sponsor'
                  : 'No Niaz sponsor assigned'}
            </strong>
          </p>
          {draft.assignments.map((row) => (
            <section className="niaz-slim-card" key={row.id}>
              <strong>{row.sponsor?.name || 'Sponsor unavailable'}</strong>
              <span>
                {label[row.type] || row.type} · {row.role}
              </span>
              <p>
                {row.sponsor?.email} {row.sponsor?.phone}
              </p>
              <p>Additional Offers / Requests: {row.inKind || 'None'}</p>
              <p>{row.notes}</p>
            </section>
          ))}
          <p>
            Funds required:{' '}
            {draft.funds === '' ? 'Not recorded' : 'AUD ' + Number(draft.funds).toFixed(2)}
          </p>
          <p>Internal arrangement notes: {draft.notes || 'None'}</p>
          {manage && !draft.assignments.length && (
            <div className="registration-actions">
              <button
                className="btn"
                onClick={() => {
                  setEditing(true);
                  change({ mwaArranged: true });
                }}
              >
                MWA Arranged
              </button>
              <button
                className="btn alt"
                onClick={() => {
                  setEditing(true);
                  change({ mwaArranged: false });
                  chooseSponsor();
                }}
              >
                External Sponsor
              </button>
            </div>
          )}
          {finance && (
            <details className="niaz-finance-details">
              <summary>TEST donation reconciliation (finance only)</summary>
              <p>
                Sandbox payments are not actual sponsorship or money received. Consented donor names
                may appear on public cards with a TEST label. TEST payments do not change actual
                sponsorship status.
              </p>
              {!detail.sandboxSponsorPreview ? (
                <p>TEST preview unavailable.</p>
              ) : (
                <>
                  {detail.sandboxSponsorPreview.unavailable > 0 && (
                    <p>Some TEST contributions need reconciliation.</p>
                  )}
                  {detail.sandboxSponsorPreview.items.map((row) => (
                    <p key={row.id}>
                      {row.name} · TEST AUD {(row.netCents / 100).toFixed(2)} ·{' '}
                      {row.references.join(', ')}
                    </p>
                  ))}
                </>
              )}
              {detail.sandboxContributions?.map((row) => (
                <p key={row.id}>
                  {row.entry.transactionId}: TEST AUD {(row.entry.netCents / 100).toFixed(2)}
                </p>
              ))}
            </details>
          )}
        </>
      ) : (
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            const removed = detail.assignments.filter(
              (row) =>
                row.status === 'approved' && !draft.assignments.some((item) => item.id === row.id)
            );
            if (
              removed.length &&
              !confirm(
                'Remove ' +
                  removed.length +
                  ' sponsor(s) from this event? Their directory records and history will be retained.'
              )
            )
              return;
            const result = await onSave({
              ...draft,
              fundsRequiredCents: draft.funds === '' ? null : Math.round(Number(draft.funds) * 100),
              eventId: detail.event.id,
              revision: detail.coverage.revision || 0,
              baseline: detail.assignments
                .filter((row) => row.status === 'approved')
                .map((row) => ({ id: row.id, revision: row.revision }))
            });
            if (result !== false) {
              setEditing(false);
              onDirty(false);
            }
          }}
        >
          <fieldset disabled={busy}>
            <legend>Event arrangements</legend>
            <label>
              Arranged by
              <select
                value={draft.mwaArranged ? 'mwa' : 'external'}
                onChange={(e) => change({ mwaArranged: e.target.value === 'mwa' })}
              >
                <option value="mwa">MWA Arranged</option>
                <option value="external">External Sponsor</option>
              </select>
            </label>
            {draft.mwaArranged && (
              <>
                <label>
                  Funds Required (AUD)
                  <input
                    type="number"
                    min="0"
                    max="1000000"
                    step="0.01"
                    value={draft.funds}
                    onChange={(e) => change({ funds: e.target.value })}
                  />
                </label>
                <p className="niaz-hint">
                  Planning amount only; this does not record money received. Retained sponsors
                  become joint sponsors with MWA.
                </p>
              </>
            )}
            <label>
              Internal Arrangement Notes
              <textarea
                maxLength={2000}
                value={draft.notes}
                onChange={(e) => change({ notes: e.target.value })}
              />
            </label>
            {draft.assignments.map((row, index) => (
              <section className="niaz-panel" key={row.id || row.sponsorId}>
                <header className="niaz-section-heading">
                  <strong>{row.sponsor?.name}</strong>
                  <button
                    type="button"
                    className="btn alt"
                    aria-label={'Remove ' + row.sponsor?.name}
                    disabled={row.origin === 'event_donation'}
                    onClick={() =>
                      change({ assignments: draft.assignments.filter((_, i) => i !== index) })
                    }
                  >
                    <Trash2 size={16} />
                    Remove from event
                  </button>
                </header>
                <div className="niaz-contact-grid">
                  <label>
                    Name
                    <input readOnly value={row.sponsor?.name || ''} />
                  </label>
                  <label>
                    Email
                    <input readOnly value={row.sponsor?.email || ''} />
                  </label>
                  <label>
                    Phone
                    <input readOnly value={row.sponsor?.phone || ''} />
                  </label>
                </div>
                <label>
                  Type
                  <select
                    disabled={row.origin === 'event_donation'}
                    value={row.type}
                    onChange={(e) =>
                      change({
                        assignments: draft.assignments.map((item, i) =>
                          i === index
                            ? {
                                ...item,
                                type: e.target.value,
                                seriesId:
                                  e.target.value === 'permanent' ? detail.event.seriesId || '' : ''
                              }
                            : item
                        )
                      })
                    }
                  >
                    <option value="one_time">One time</option>
                    {row.type === 'permanent' && (
                      <option value="permanent">Earlier yearly offer</option>
                    )}
                    <option value="cash_donation">Cash donation</option>
                    {row.type === 'annual' && <option value="annual">Annual (existing)</option>}
                  </select>
                </label>
                {row.type === 'cash_donation' && (
                  <p className="niaz-hint">
                    Records the offer only. Payment is recorded separately through Donations.
                  </p>
                )}
                <label>
                  Additional Offers / Requests
                  <textarea
                    disabled={row.origin === 'event_donation'}
                    maxLength={1000}
                    value={row.inKind || ''}
                    onChange={(e) =>
                      change({
                        assignments: draft.assignments.map((item, i) =>
                          i === index ? { ...item, inKind: e.target.value } : item
                        )
                      })
                    }
                  />
                </label>
                <label>
                  Arrangement notes
                  <textarea
                    disabled={row.origin === 'event_donation'}
                    maxLength={2000}
                    value={row.notes || ''}
                    onChange={(e) =>
                      change({
                        assignments: draft.assignments.map((item, i) =>
                          i === index ? { ...item, notes: e.target.value } : item
                        )
                      })
                    }
                  />
                </label>
              </section>
            ))}
            <button type="button" className="btn alt" onClick={chooseSponsor}>
              <Plus size={16} />
              {draft.assignments.length ? 'Add joint sponsor' : 'Assign Sponsor'}
            </button>
            {adding && (
              <div className="niaz-sponsor-search">
                <label>
                  <Search size={16} />
                  Find sponsor
                  <input
                    type="search"
                    autoFocus
                    placeholder="Start typing a name, email or phone"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    aria-controls="niaz-sponsor-results"
                  />
                </label>
                {loading && <p role="status">Loading directory…</p>}
                {error && <p role="alert">{error}</p>}
                <ul id="niaz-sponsor-results" aria-label="Matching sponsors">
                  {search.trim() &&
                    matches.map((sponsor) => (
                      <li key={sponsor.id}>
                        <button
                          type="button"
                          onClick={() => {
                            change({
                              assignments: [
                                ...draft.assignments,
                                {
                                  sponsorId: sponsor.id,
                                  sponsor,
                                  type: 'one_time',
                                  role: 'joint',
                                  seriesId: '',
                                  inKind: '',
                                  notes: '',
                                  revision: 0
                                }
                              ]
                            });
                            setAdding(false);
                            setSearch('');
                          }}
                        >
                          <strong>{sponsor.name}</strong>
                          <small>
                            {sponsor.email} {sponsor.phone}
                          </small>
                        </button>
                      </li>
                    ))}
                </ul>
                {search.trim() && !loading && !matches.length && (
                  <p>No matching active sponsors. Create one in Sponsor Directory.</p>
                )}
              </div>
            )}
            <label className="registration-check">
              <input
                type="checkbox"
                checked={draft.arrangementConfirmed}
                onChange={(e) => change({ arrangementConfirmed: e.target.checked })}
              />
              Arrangements confirmed
            </label>
            <label className="registration-check">
              <input
                type="checkbox"
                checked={draft.acceptExtraEOIs}
                onChange={(e) => change({ acceptExtraEOIs: e.target.checked })}
              />
              Accept requests for joint sponsorship
            </label>
            <p className="niaz-hint">
              Changes apply to this event. Approved offers may carry to next year's matching
              programme; the coordinator can remove a future assignment. Previous records remain in
              history.
            </p>
            <div className="registration-actions">
              <button
                type="button"
                className="btn alt"
                onClick={() => {
                  if (
                    confirm(
                      'Clear this draft, including selected sponsors? Nothing is saved until you choose Save.'
                    )
                  )
                    change({
                      assignments: [],
                      mwaArranged: false,
                      notes: '',
                      funds: '',
                      arrangementConfirmed: false,
                      acceptExtraEOIs: false
                    });
                }}
              >
                Clear
              </button>
              <button type="button" className="btn alt" onClick={reset}>
                Cancel
              </button>
              <button className="btn">Save arrangements</button>
            </div>
          </fieldset>
        </form>
      )}
    </article>
  );
}
