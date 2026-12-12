import React, { useEffect, useRef, useState } from 'react';
export default function MembershipClaims({ request }) {
  const [items, setItems] = useState([]),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(true),
    [next, setNext] = useState(null),
    [detail, setDetail] = useState(null),
    [method, setMethod] = useState('in-person'),
    [contactType, setContactType] = useState('email'),
    [checked, setChecked] = useState(false),
    [notes, setNotes] = useState(''),
    [notice, setNotice] = useState('');
  const live = useRef(true),
    generation = useRef(0);
  useEffect(() => {
    live.current = true;
    const epoch = ++generation.current;
    request('/claim-reviews')
      .then((data) => {
        if (live.current && epoch === generation.current) {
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
      generation.current++;
    };
  }, [request]);
  async function more() {
    setBusy(true);
    try {
      const data = await request('/claim-reviews?after=' + encodeURIComponent(next));
      if (live.current) {
        setItems((old) => [...old, ...data.items]);
        setNext(data.next);
      }
    } catch (e) {
      if (live.current) setError(e.message);
    } finally {
      if (live.current) setBusy(false);
    }
  }
  async function preview(reviewId, personId) {
    const epoch = ++generation.current;
    setBusy(true);
    setError('');
    setDetail(null);
    setChecked(false);
    setNotes('');
    setNotice('');
    try {
      const data = await request('/claim-review/preview', {
        reviewId,
        ...(personId ? { personId } : {})
      });
      if (live.current && epoch === generation.current) setDetail(data);
    } catch (e) {
      if (live.current && epoch === generation.current) setError(e.message);
    } finally {
      if (live.current && epoch === generation.current) setBusy(false);
    }
  }
  async function decide(action) {
    if (!detail?.personId) return;
    setBusy(true);
    setError('');
    try {
      const person = detail.candidates.find((x) => x.personId === detail.personId),
        result = await request('/claim-review/decision', {
          reviewId: detail.reviewId,
          personId: detail.personId,
          reviewToken: detail.reviewToken,
          action,
          method,
          identityChecked: checked,
          notes,
          ...(method === 'existing-contact'
            ? { contactType, contact: person.profile[contactType] }
            : {})
        });
      if (live.current) {
        setItems((old) =>
          old.map((row) => (row.id === detail.reviewId ? { ...row, status: result.status } : row))
        );
        setDetail(null);
        setNotice(
          result.status === 'linked'
            ? 'The existing profile is linked to the verified account. Historical records are preserved. The person must finish password setup.'
            : result.status === 'recovery-required'
              ? 'Account recovery is required. No account or contact was reassigned.'
              : 'Request rejected. No account or contact was changed. Existing identity holds remain for further review.'
        );
      }
    } catch (e) {
      if (live.current) setError(e.message);
    } finally {
      if (live.current) setBusy(false);
    }
  }
  const person = detail?.candidates.find((x) => x.personId === detail.personId);
  return (
    <section>
      <h2>Identity assistance</h2>
      <p>
        Use an independent in-person check or verify a separate contact already recorded on the
        profile. A shared or claimed contact alone is insufficient. Record a short evidence summary
        without identity document numbers or copies. Existing linked accounts require recovery.
      </p>
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      {busy && <p role="status">Loading identity requests…</p>}
      {!busy && !items.length && <p>No identity requests.</p>}
      <div className="membership-table">
        <table>
          <caption>Identity assistance requests</caption>
          <thead>
            <tr>
              <th>Submitted name</th>
              <th>Verified email</th>
              <th>Verified mobile</th>
              <th>Requested mobile (unverified)</th>
              <th>Request</th>
              <th>Status</th>
              <th>Review</th>
            </tr>
          </thead>
          <tbody>
            {items.map((row) => (
              <tr key={row.id}>
                <td>{row.name || 'Account contact update'}</td>
                <td>{row.email || '—'}</td>
                <td>{row.mobile || '—'}</td>
                <td>{row.requestedMobile || '—'}</td>
                <td>{row.type}</td>
                <td>{row.status}</td>
                <td>
                  <button
                    type="button"
                    disabled={busy || row.status !== 'pending'}
                    onClick={() => preview(row.id)}
                  >
                    Review identity request
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {next && (
        <button type="button" disabled={busy} onClick={more}>
          Load more identity requests
        </button>
      )}
      {detail && (
        <section aria-label="Independent identity review">
          <h3>Independent identity review</h3>
          <label>
            Existing profile
            <select
              disabled={busy}
              value={detail.personId || ''}
              onChange={(e) => preview(detail.reviewId, e.target.value)}
            >
              <option value="">Select a candidate</option>
              {detail.candidates.map((p) => (
                <option key={p.personId} value={p.personId} disabled={p.merged}>
                  {[p.profile.firstName, p.profile.lastName].filter(Boolean).join(' ')} ·{' '}
                  {p.personId}
                </option>
              ))}
            </select>
          </label>
          {!detail.candidates.length && (
            <p>
              No indexed candidate is available. A separate controlled duplicate review is required.
            </p>
          )}
          {person && (
            <>
              <p>
                Recorded email: {person.profile.email || '—'} · Recorded mobile:{' '}
                {person.profile.mobile || '—'}
              </p>
              {detail.recoveryRequired && (
                <p role="status">
                  An account is already linked. Linking is blocked; use recovery. This workflow
                  cannot move credentials or merge people.
                </p>
              )}
              <label>
                Identity check method
                <select
                  value={method}
                  onChange={(e) => {
                    setMethod(e.target.value);
                    setChecked(false);
                  }}
                >
                  <option value="in-person">Independent in-person identity check</option>
                  <option value="existing-contact">Separately verified existing contact</option>
                </select>
              </label>
              {method === 'existing-contact' && (
                <label>
                  Separate recorded contact
                  <select
                    value={contactType}
                    onChange={(e) => {
                      setContactType(e.target.value);
                      setChecked(false);
                    }}
                  >
                    <option value="email">Recorded email</option>
                    <option value="mobile">Recorded mobile</option>
                  </select>
                </label>
              )}
              <label>
                Evidence notes
                <textarea
                  required
                  minLength={12}
                  maxLength={1200}
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                />
              </label>
              <label>
                <span>
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={(e) => setChecked(e.target.checked)}
                  />{' '}
                  I independently checked this person's identity using the selected method. Shared
                  contact possession alone was not accepted.
                </span>
              </label>
              <div className="membership-actions">
                <button
                  type="button"
                  disabled={
                    busy ||
                    !checked ||
                    notes.trim().length < 12 ||
                    detail.recoveryRequired ||
                    detail.type !== 'account-claim'
                  }
                  onClick={() => decide('link')}
                >
                  Link verified account to existing profile
                </button>
                <button
                  type="button"
                  disabled={busy || !checked || notes.trim().length < 12}
                  onClick={() => decide('recovery-required')}
                >
                  Record recovery required
                </button>
                <button
                  type="button"
                  disabled={busy || !checked || notes.trim().length < 12}
                  onClick={() => decide('reject')}
                >
                  Reject this identity request
                </button>
              </div>
            </>
          )}
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              generation.current++;
              setDetail(null);
            }}
          >
            Close review
          </button>
        </section>
      )}
    </section>
  );
}
