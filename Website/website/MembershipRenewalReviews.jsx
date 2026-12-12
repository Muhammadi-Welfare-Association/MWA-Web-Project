import React, { useEffect, useRef, useState } from 'react';
export default function MembershipRenewalReviews({
  request,
  onReview,
  refresh = 0,
  disabled = false
}) {
  const [data, setData] = useState(null),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false);
  const epoch = useRef(0);
  useEffect(() => {
    const n = ++epoch.current,
      abort = new AbortController();
    setData(null);
    setError('');
    request('/payments/renewal-reviews', null, abort.signal)
      .then((v) => {
        if (n === epoch.current) setData(v);
      })
      .catch((e) => {
        if (n === epoch.current && e.name !== 'AbortError') setError(e.message);
      });
    return () => {
      epoch.current++;
      abort.abort();
    };
  }, [request, refresh]);
  async function more() {
    const n = epoch.current;
    setBusy(true);
    setError('');
    try {
      const v = await request('/payments/renewal-reviews?after=' + encodeURIComponent(data.next));
      if (n === epoch.current) setData((old) => ({ ...v, items: [...old.items, ...v.items] }));
    } catch (e) {
      if (n === epoch.current) setError(e.message);
    } finally {
      if (n === epoch.current) setBusy(false);
    }
  }
  return (
    <section aria-label="Renewal exceptions">
      <h4>Renewals needing officer review</h4>
      <p>
        Clear eligible renewals are issued automatically when renewal opens. Resolve identity,
        admission or financial exceptions through the relevant review workflow, then preview the
        annual renewal again. No fee or eligibility check is bypassed.
      </p>
      {error && <p role="alert">{error}</p>}
      {!data && !error && <p>Loading renewal exceptions…</p>}
      {data && (
        <>
          {!data.automationEnabled && <p>Automatic issuance has not been released.</p>}
          {!data.items.length && <p>No recorded renewal exceptions.</p>}
          {data.items.map((item) => (
            <article key={item.reviewId}>
              <h5>
                {item.membershipNumber || 'Membership record'}
                {item.name ? ' · ' + item.name : ''} · {item.targetYear}–{item.targetYear + 1}
              </h5>
              <p>{item.reason}</p>
              {item.canPreview ? (
                <button type="button" disabled={busy || disabled} onClick={() => onReview(item)}>
                  Review this renewal
                </button>
              ) : (
                <p>Resolve the underlying membership record before renewal can be issued.</p>
              )}
            </article>
          ))}
          {data.next && (
            <button type="button" disabled={busy || disabled} onClick={more}>
              Load more renewal exceptions
            </button>
          )}
        </>
      )}
    </section>
  );
}
