import React, { useEffect, useRef, useState } from 'react';
import MembershipHistory from './MembershipHistory.jsx';
export default function MembershipEligibilityReview({ request }) {
  const [data, setData] = useState(null),
    [memberId, setMemberId] = useState(''),
    [preview, setPreview] = useState(null),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false),
    [reload, setReload] = useState(0),
    retry = useRef(null);
  useEffect(() => {
    let active = true;
    const control = new AbortController();
    request('/eligibility', null, control.signal)
      .then((value) => {
        if (active) setData(value);
      })
      .catch((e) => {
        if (active && e.name !== 'AbortError') setError(e.message);
      });
    return () => {
      active = false;
      control.abort();
    };
  }, [request, reload]);
  async function load(e) {
    e.preventDefault();
    setBusy(true);
    setError('');
    setPreview(null);
    try {
      setPreview(await request('/eligibility/preview', { membershipId: memberId }));
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  async function save(e) {
    e.preventDefault();
    const f = new FormData(e.currentTarget),
      body = {
        membershipId: preview.membershipId,
        sourceDigest: preview.sourceDigest,
        ordinaryMemberSince: f.get('since'),
        ordinaryTenureVerified: f.get('tenure') === 'on',
        allMoneyDuePaid: f.get('dues') === 'on',
        goodStandingConfirmed: f.get('standing') === 'on',
        goodStandingSince: f.get('standingSince'),
        sourceReference: f.get('reference'),
        notes: f.get('notes'),
        standingHistoryReviewed: f.get('history') === 'on'
      },
      fingerprint = JSON.stringify(body);
    if (retry.current?.fingerprint !== fingerprint)
      retry.current = { fingerprint, id: crypto.randomUUID() };
    setBusy(true);
    setError('');
    try {
      await request('/eligibility/review', { ...body, operationId: retry.current.id });
      setPreview(null);
      setReload((n) => n + 1);
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  async function more() {
    try {
      const next = await request('/eligibility?after=' + encodeURIComponent(data.next));
      setData((old) => ({ ...next, items: [...old.items, ...next.items] }));
    } catch (e) {
      setError(e.message);
    }
  }
  return (
    <section>
      <h2>Membership eligibility review</h2>
      <p>
        Verify the register date, all money due to MWA and continuous good standing. These reviews
        support member-page tags; they do not waive dues, admit a member, confer administrator
        access or approve an election nomination. A positive review expires at the end of the Sydney
        day and must be checked for the actual voting/nomination date.
      </p>
      {error && <p role="alert">{error}</p>}
      {data && (
        <>
          <form onSubmit={load}>
            <label>
              Member
              <select
                required
                value={memberId}
                onChange={(e) => {
                  setMemberId(e.target.value);
                  setPreview(null);
                }}
              >
                <option value="">Choose a member</option>
                {data.items.map((item) => (
                  <option key={item.membershipId} value={item.membershipId}>
                    {item.name} · {item.membershipNumber} · {item.category}
                  </option>
                ))}
              </select>
            </label>
            <button disabled={busy}>Review selected member</button>
          </form>
          {data.next && (
            <button type="button" disabled={busy} onClick={more}>
              Load more members
            </button>
          )}
          {!data.enabled && <p>Recording eligibility reviews is not enabled yet.</p>}
        </>
      )}
      {preview && (
        <article className="membership-application">
          <h3>{preview.name}</h3>
          <MembershipHistory data={preview.history} />
          {preview.category !== 'ordinary' ? (
            <p>Honorary members cannot receive voting or office eligibility.</p>
          ) : (
            <form onSubmit={save} key={preview.sourceDigest}>
              <fieldset disabled={busy || !data?.enabled}>
                <legend>Verified Ordinary membership and dues</legend>
                {preview.history?.events?.length > 0 && (
                  <label>
                    <span>
                      <input name="history" type="checkbox" required /> I reviewed the recorded
                      suspensions, cessation and restoration when assessing tenure and good
                      standing.
                    </span>
                  </label>
                )}
                <label>
                  Ordinary membership start date
                  <input
                    name="since"
                    type="date"
                    required
                    defaultValue={preview.ordinaryMemberSince || ''}
                    readOnly={!!preview.ordinaryMemberSince}
                  />
                </label>
                <label>
                  <span>
                    <input type="checkbox" name="tenure" required /> I verified this Ordinary
                    membership date against the membership register and admission history.
                  </span>
                </label>
                <label>
                  <span>
                    <input type="checkbox" name="dues" /> I verified that ALL money due and payable
                    by this member to MWA has been paid, including obligations outside annual
                    membership fees.
                  </span>
                </label>
                <label>
                  Continuous good-standing start date
                  <input
                    name="standingSince"
                    type="date"
                    min={preview.reinstatedOn || preview.ordinaryMemberSince || undefined}
                  />
                </label>
                <label>
                  <span>
                    <input type="checkbox" name="standing" /> I verified uninterrupted Ordinary
                    membership in good standing from this date through today.
                  </span>
                </label>
                {preview.reinstatedOn && (
                  <p>
                    Reinstated on {preview.reinstatedOn}. Earlier membership cannot bridge cessation
                    for EC/office qualification. Voting treatment within the first year after
                    reinstatement remains pending an MWA ruling.
                  </p>
                )}
                <label>
                  Register/accounts evidence reference
                  <input name="reference" required maxLength={500} />
                </label>
                <label>
                  Private review notes
                  <textarea name="notes" required maxLength={1200} />
                </label>
                <button>Record eligibility review</button>
              </fieldset>
            </form>
          )}
        </article>
      )}
    </section>
  );
}
