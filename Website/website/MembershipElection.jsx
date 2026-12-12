import React, { useEffect, useRef, useState } from 'react';
import MembershipHistory from './MembershipHistory.jsx';
import MembershipEligibility from './MembershipEligibility.jsx';
export default function MembershipElection({ request }) {
  const [data, setData] = useState(null),
    [selected, setSelected] = useState(''),
    [detail, setDetail] = useState(null),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false),
    live = useRef(true),
    epoch = useRef(0);
  useEffect(() => {
    live.current = true;
    const control = new AbortController();
    request('/election-members', null, control.signal)
      .then((v) => {
        if (live.current) setData(v);
      })
      .catch((e) => {
        if (live.current && e.name !== 'AbortError') setError(e.message);
      });
    return () => {
      live.current = false;
      epoch.current++;
      control.abort();
    };
  }, [request]);
  async function load(e) {
    e.preventDefault();
    const n = ++epoch.current;
    setBusy(true);
    setError('');
    setDetail(null);
    try {
      const v = await request('/election-history', { membershipId: selected });
      if (live.current && epoch.current === n) setDetail(v);
    } catch (e) {
      if (live.current && epoch.current === n) setError(e.message);
    } finally {
      if (live.current && epoch.current === n) setBusy(false);
    }
  }
  async function more() {
    setBusy(true);
    setError('');
    try {
      const v = await request('/election-members?after=' + encodeURIComponent(data.next));
      if (live.current) setData((old) => ({ ...v, items: [...old.items, ...v.items] }));
    } catch (e) {
      if (live.current) setError(e.message);
    } finally {
      if (live.current) setBusy(false);
    }
  }
  return (
    <section>
      <h2>Election eligibility and history</h2>
      <p>
        Review recorded suspensions, cessation and restoration for voters and candidates.
        Eligibility must be checked on the actual voting or nomination date. Payment does not erase
        history.
      </p>
      {error && <p role="alert">{error}</p>}
      {data && (
        <>
          <form onSubmit={load}>
            <label>
              Member
              <select
                required
                value={selected}
                onChange={(e) => {
                  epoch.current++;
                  setSelected(e.target.value);
                  setDetail(null);
                  setBusy(false);
                }}
              >
                <option value="">Choose a member</option>
                {data.items.map((m) => (
                  <option key={m.membershipId} value={m.membershipId}>
                    {m.name} · {m.membershipNumber} · {m.status}
                  </option>
                ))}
              </select>
            </label>
            <button disabled={busy}>View eligibility and history</button>
          </form>
          {data.next && (
            <button type="button" disabled={busy} onClick={more}>
              Load more members
            </button>
          )}
        </>
      )}
      {busy && <p role="status">Loading history…</p>}
      {detail && (
        <article>
          <h3>
            {detail.name} · {detail.membershipNumber}
          </h3>
          <p>
            Recorded status: {detail.status}. Original joining date:{' '}
            {detail.joinedOn || 'Needs review'}.
            {detail.reinstatedOn && ` Restored on ${detail.reinstatedOn}.`}
          </p>
          <MembershipHistory data={detail.history} />
          <MembershipEligibility data={detail.assessment} viewer="officer" />
        </article>
      )}
    </section>
  );
}
