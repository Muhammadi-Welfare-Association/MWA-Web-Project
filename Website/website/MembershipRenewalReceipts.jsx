import React, { useEffect, useRef, useState } from 'react';
export default function MembershipRenewalReceipts({ request, ManualPayment }) {
  const [data, setData] = useState(null),
    [error, setError] = useState(''),
    [reload, setReload] = useState(0);
  const epoch = useRef(0);
  useEffect(() => {
    const n = ++epoch.current,
      abort = new AbortController();
    setData(null);
    setError('');
    request('/payments/renewal-dues', null, abort.signal)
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
  }, [request, reload]);
  async function more() {
    const n = epoch.current;
    try {
      const v = await request('/payments/renewal-dues?after=' + encodeURIComponent(data.next));
      if (n === epoch.current) setData((old) => ({ ...v, items: [...old.items, ...v.items] }));
    } catch (e) {
      if (n === epoch.current) setError(e.message);
    }
  }
  return (
    <section aria-label="Renewal receipt verification">
      <h3>Renewal receipts and reconciliation</h3>
      <p>
        Verify existing cash, EFTPOS or bank transfer receipts against the issued annual renewal.
        Early payment preserves the current period and takes effect on 1 July. Reconcile any
        existing Stripe checkout before entering another payment.
      </p>
      {error && <p role="alert">{error}</p>}
      {!data && !error && <p>Loading renewal payments…</p>}
      {data && (
        <>
          <button type="button" onClick={() => setReload((n) => n + 1)}>
            Refresh renewal payments
          </button>
          {!data.items.length && <p>No issued annual renewals awaiting payment.</p>}
          {data.items.map((item) => (
            <ManualPayment
              key={item.applicationId + ':' + item.revision + ':' + item.stripeStatus}
              item={item}
              request={request}
              enabled={data.manualEnabled}
              onSaved={() => setReload((n) => n + 1)}
            />
          ))}
          {data.next && (
            <button type="button" onClick={more}>
              Load more renewal payments
            </button>
          )}
        </>
      )}
    </section>
  );
}
