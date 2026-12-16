import React, { useEffect, useRef, useState } from 'react';
import MembershipRenewalReviews from './MembershipRenewalReviews.jsx';
const money = (c) =>
  new Intl.NumberFormat('en-AU', { style: 'currency', currency: 'AUD' }).format(c / 100);
export default function MembershipRenewals({ request }) {
  const [reviewRefresh, setReviewRefresh] = useState(0),
    [data, setData] = useState(null),
    [selection, setSelection] = useState(''),
    [preview, setPreview] = useState(null),
    [notes, setNotes] = useState(''),
    [reviewed, setReviewed] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [notice, setNotice] = useState('');
  const live = useRef(true),
    retry = useRef(null),
    epoch = useRef(0);
  useEffect(() => {
    live.current = true;
    const n = ++epoch.current,
      abort = new AbortController();
    request('/payments/renewals', null, abort.signal)
      .then((v) => {
        if (live.current && n === epoch.current) setData(v);
      })
      .catch((e) => {
        if (live.current && n === epoch.current && e.name !== 'AbortError') setError(e.message);
      });
    return () => {
      live.current = false;
      epoch.current++;
      abort.abort();
    };
  }, [request]);
  async function act(action) {
    const n = epoch.current;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      if (action === 'more') {
        const v = await request('/payments/renewals?after=' + encodeURIComponent(data.next));
        if (live.current && n === epoch.current)
          setData((old) => ({ ...v, items: [...old.items, ...v.items] }));
        return;
      }
      if (action === 'preview') {
        const v = await request('/payments/renewal-preview', { membershipId: selection });
        if (live.current && n === epoch.current) {
          setPreview(v);
          setReviewed(false);
          retry.current = null;
        }
        return;
      }
      const body = {
          membershipId: preview.membershipId,
          proposalHash: preview.proposalHash,
          reviewed,
          notes
        },
        key = JSON.stringify(body);
      if (retry.current?.key !== key) retry.current = { key, id: crypto.randomUUID() };
      await request('/payments/renewal-issue', { ...body, requestId: retry.current.id });
      if (live.current && n === epoch.current) {
        setPreview(null);
        setNotes('');
        setReviewed(false);
        retry.current = null;
        setReviewRefresh((n) => n + 1);
        setNotice(
          'Annual renewal bill issued. Current-year membership and payment evidence are unchanged.'
        );
      }
    } catch (e) {
      if (live.current && n === epoch.current) setError(e.message);
    } finally {
      if (live.current && n === epoch.current) setBusy(false);
    }
  }
  return (
    <section aria-label="Annual renewal billing">
      <h3>Annual renewal billing</h3>
      <p>
        Clear eligible renewals are issued automatically. You can preview the next financial year's
        approved annual fee for an individual officer review. Renewals open 90 days before 30 June
        unless an approved future policy changes that date. No joining fee applies.
      </p>
      <p>
        Issuing a bill preserves current-year membership, payments and eligibility. Payment
        verification and the July rollover are separate steps.
      </p>
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      {!data && !error && <p>Loading renewal records…</p>}
      {data && (
        <>
          <label>
            Member
            <select
              aria-label="Member"
              value={selection}
              disabled={busy}
              onChange={(e) => {
                setSelection(e.target.value);
                setPreview(null);
                setReviewed(false);
                setNotes('');
                setError('');
                retry.current = null;
              }}
            >
              <option value="">Choose a member</option>
              {data.items.map((m) => (
                <option key={m.membershipId} value={m.membershipId}>
                  {m.membershipNumber} · {m.name}
                </option>
              ))}
            </select>
          </label>
          {data.next && (
            <button type="button" disabled={busy} onClick={() => act('more')}>
              Load more renewal records
            </button>
          )}
          <button type="button" disabled={busy || !selection} onClick={() => act('preview')}>
            Preview annual renewal
          </button>
          {!data.enabled && (
            <p>
              Renewal bill issuance has not been released. Previews remain available during the
              renewal window.
            </p>
          )}
        </>
      )}
      {preview && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            act('issue');
          }}
        >
          <fieldset disabled={busy || !data?.enabled || !preview.enabled}>
            <legend>
              Review annual renewal · {preview.name} · {preview.membershipNumber}
            </legend>
            <p>
              Period: {preview.feeSnapshot.period.startDate} to {preview.feeSnapshot.period.endDate}
              . Annual fee: {money(preview.feeSnapshot.annualFeeCents)}. Joining fee:{' '}
              {money(preview.feeSnapshot.joiningFeeCents)}.
            </p>
            <p>
              Renewal opens {preview.window.opensOn}; payment is due by{' '}
              {preview.window.renewalDueOn}.
            </p>
            <label>
              Review note
              <textarea
                required
                maxLength={1200}
                value={notes}
                onChange={(e) => {
                  setNotes(e.target.value);
                  setReviewed(false);
                }}
              />
            </label>
            <label>
              <span>
                <input
                  type="checkbox"
                  required
                  checked={reviewed}
                  onChange={(e) => setReviewed(e.target.checked)}
                />{' '}
                I checked this member and the approved annual fee. Issue this renewal without
                changing current-year rights.
              </span>
            </label>
            <button disabled={!reviewed}>Issue annual renewal bill</button>
          </fieldset>
        </form>
      )}
      <MembershipRenewalReviews
        disabled={busy || !data}
        request={request}
        refresh={reviewRefresh}
        onReview={(item) => {
          setSelection(item.membershipId);
          setPreview(null);
          setNotes('');
          setReviewed(false);
          setError('');
          retry.current = null;
          setData((old) =>
            old
              ? {
                  ...old,
                  items: old.items.some((m) => m.membershipId === item.membershipId)
                    ? old.items
                    : [
                        ...old.items,
                        {
                          membershipId: item.membershipId,
                          membershipNumber: item.membershipNumber,
                          name: item.name
                        }
                      ]
                }
              : old
          );
        }}
      />
    </section>
  );
}
