import React, { useEffect, useRef, useState } from 'react';
import ContactApprovals, { PersonSearch, TYPES, isApproval } from './ContactApprovals.jsx';
const OPEN = ['pending', 'recovery-required', 'awaiting-member'],
  STATUS = {
    pending: 'Waiting for review',
    'awaiting-member': 'Waiting for the person to update My MWA',
    'recovery-required': 'Account recovery required',
    linked: 'Linked',
    rejected: 'Rejected',
    'awaiting-approval': 'Waiting for a second officer',
    approved: 'Approved',
    declined: 'Declined',
    used: 'Used'
  };
export default function MembershipClaims({ request, office }) {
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
            ? detail.type === 'account-claim'
              ? 'The existing profile is linked to the verified account. Historical records are preserved. The person must finish password setup.'
              : 'The membership is linked and its contacts now match the verified My MWA account. Its number, join date and standing are unchanged.'
            : result.status === 'awaiting-member'
              ? 'The request stays open. Ask the person to update their contact in My MWA, then review it again to finish linking.'
              : result.status === 'recovery-required'
                ? 'Account recovery is required. No account or contact was reassigned.'
                : 'Request rejected. The person can use a different contact or submit a new application.'
        );
      }
    } catch (e) {
      if (live.current) setError(e.message);
    } finally {
      if (live.current) setBusy(false);
    }
  }
  const person = detail?.candidates.find((x) => x.personId === detail.personId),
    row = items.find((x) => x.id === detail?.reviewId),
    // A request from someone who already has their own My MWA account.
    owned = !!detail && detail.type !== 'account-claim',
    ownProfile = owned && detail.personId === detail.accountPersonId,
    noted = notes.trim().length >= 12,
    canLink = detail?.linkingEnabled && checked && noted && !ownProfile;
  return (
    <section>
      <h2>Identity assistance</h2>
      <p>
        Use an independent in-person check or verify a separate contact already recorded on the
        profile. A shared or claimed contact alone is insufficient. Record a short evidence summary
        without identity document numbers or copies. To check by phone or email, contact the person
        using a detail already on the old record that is not shared and not the one being claimed.
        Without one, see them face to face.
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
                <td>{TYPES[row.type] || row.type}</td>
                <td>{STATUS[row.status] || row.status}</td>
                <td>
                  {isApproval(row) ? (
                    'See Contact approvals'
                  ) : (
                    <button
                      type="button"
                      disabled={busy || !OPEN.includes(row.status)}
                      onClick={() => preview(row.id)}
                    >
                      Review identity request
                    </button>
                  )}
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
          {row?.type === 'membership-claim' && (
            <p>
              Claimed membership number: {row.claimedNumber || 'not given'} · Previous contact:{' '}
              {row.previousContact || 'not given'} · Note: {row.note || 'none'}
            </p>
          )}
          {owned && (
            <PersonSearch
              request={request}
              label="Find the member record"
              onChoose={(p) => preview(detail.reviewId, p.personId)}
            />
          )}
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
                  {p.personId === detail.accountPersonId
                    ? 'created with this My MWA account'
                    : p.profile.email || p.profile.mobile || p.personId}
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
              {detail.recoveryRequired && !owned && (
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
                {owned ? (
                  <>
                    <button
                      type="button"
                      disabled={busy || !canLink}
                      onClick={() => decide('link')}
                    >
                      Link this membership and update its contacts from My MWA
                    </button>
                    <button
                      type="button"
                      disabled={busy || !canLink}
                      onClick={() => decide('await-contact-change')}
                    >
                      Ask the person to update My MWA first
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    disabled={busy || !checked || !noted || detail.recoveryRequired}
                    onClick={() => decide('link')}
                  >
                    Link verified account to existing profile
                  </button>
                )}
                <button
                  type="button"
                  disabled={busy || !checked || !noted}
                  onClick={() => decide('recovery-required')}
                >
                  Record recovery required
                </button>
                <button
                  type="button"
                  disabled={busy || !noted || (!owned && !checked)}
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
      <ContactApprovals
        request={request}
        office={office}
        items={items.filter(isApproval)}
        onChange={(id, change) =>
          setItems((old) =>
            old.some((x) => x.id === id)
              ? old.map((x) => (x.id === id ? { ...x, ...change } : x))
              : [...old, { id, ...change }]
          )
        }
      />
    </section>
  );
}
