import React, { useEffect, useRef, useState } from 'react';
const blank = () => ({
  id: crypto.randomUUID(),
  title: '',
  description: '',
  module: '',
  eligibility: 'paid-current',
  categories: ['ordinary'],
  effectiveFrom: '',
  effectiveUntil: '',
  displayOrder: 0,
  enabled: false,
  promotion: false,
  url: '',
  discountRule: { kind: 'none', value: 0 }
});
export default function MembershipBenefits({ request }) {
  const [data, setData] = useState(null),
    [items, setItems] = useState([]),
    [reference, setReference] = useState(''),
    [approved, setApproved] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [message, setMessage] = useState(''),
    retry = useRef(null),
    newIds = useRef(new Set()),
    live = useRef(true);
  useEffect(() => {
    live.current = true;
    const controller = new AbortController();
    request('/benefits', null, controller.signal)
      .then((v) => {
        if (live.current) {
          setData(v);
          setItems(v.items);
        }
      })
      .catch((e) => {
        if (live.current && e.name !== 'AbortError') setError(e.message);
      });
    return () => {
      live.current = false;
      controller.abort();
    };
  }, [request]);
  function change(id, key, value) {
    setItems((old) => old.map((b) => (b.id === id ? { ...b, [key]: value } : b)));
    setApproved(false);
    setMessage('');
  }
  async function save(e) {
    e.preventDefault();
    setBusy(true);
    setError('');
    const body = { revision: data.revision, items, approvalReference: reference, approved },
      fingerprint = JSON.stringify(body);
    if (retry.current?.fingerprint !== fingerprint)
      retry.current = { fingerprint, id: crypto.randomUUID() };
    try {
      const result = await request('/benefits', { ...body, operationId: retry.current.id });
      if (live.current) {
        setData((old) => ({ ...old, revision: result.revision }));
        setApproved(false);
        setMessage('Approved benefits saved.');
        retry.current = null;
      }
    } catch (e) {
      if (live.current) setError(e.message);
    } finally {
      if (live.current) setBusy(false);
    }
  }
  return (
    <section>
      <h2>Membership benefits</h2>
      <p>
        Configure benefits approved by MWA. Eligibility is checked on the server. No sample discount
        or venue price is applied.
      </p>
      {error && <p role="alert">{error}</p>}
      {message && <p role="status">{message}</p>}
      {!data && !error && <p>Loading benefits…</p>}
      {data && (
        <form onSubmit={save}>
          <fieldset disabled={busy || !data.enabled}>
            <legend>Approved benefits configuration</legend>
            {!data.enabled && <p>Benefit configuration is not enabled yet.</p>}
            {!data.entitlementsEnabled && (
              <p>Member benefit display is disabled pending acceptance.</p>
            )}
            {!items.length && <p>No benefits have been configured.</p>}
            {items.map((b, i) => (
              <details key={b.id} open={newIds.current.has(b.id)}>
                <summary>{b.title || 'New benefit'}</summary>
                <fieldset>
                  <legend>Benefit {i + 1}</legend>
                  <label>
                    Title
                    <input
                      required
                      maxLength={120}
                      value={b.title}
                      onChange={(e) => change(b.id, 'title', e.target.value)}
                    />
                  </label>
                  <label>
                    Description
                    <textarea
                      required
                      maxLength={1500}
                      value={b.description}
                      onChange={(e) => change(b.id, 'description', e.target.value)}
                    />
                  </label>
                  <label>
                    Associated module
                    <input
                      required
                      maxLength={60}
                      value={b.module}
                      onChange={(e) => change(b.id, 'module', e.target.value)}
                    />
                  </label>
                  <label>
                    Eligibility
                    <select
                      value={b.eligibility}
                      onChange={(e) => change(b.id, 'eligibility', e.target.value)}
                    >
                      <option value="paid-current">Verified financial member</option>
                      <option value="admitted">Approved active member</option>
                    </select>
                  </label>
                  <label>
                    Membership category
                    <select
                      value={b.categories.join(',')}
                      onChange={(e) => change(b.id, 'categories', e.target.value.split(','))}
                    >
                      <option value="ordinary">Ordinary</option>
                      <option value="honorary">Honorary</option>
                      <option value="ordinary,honorary">Ordinary and Honorary</option>
                    </select>
                  </label>
                  <label>
                    Effective from
                    <input
                      type="date"
                      required
                      value={b.effectiveFrom}
                      onChange={(e) => change(b.id, 'effectiveFrom', e.target.value)}
                    />
                  </label>
                  <label>
                    Effective until (optional)
                    <input
                      type="date"
                      value={b.effectiveUntil || ''}
                      onChange={(e) => change(b.id, 'effectiveUntil', e.target.value)}
                    />
                  </label>
                  <label>
                    Display order
                    <input
                      type="number"
                      required
                      min="0"
                      max="1000"
                      value={b.displayOrder}
                      onChange={(e) => change(b.id, 'displayOrder', Number(e.target.value))}
                    />
                  </label>
                  <label>
                    Benefit link (optional)
                    <input
                      maxLength={500}
                      value={b.url}
                      onChange={(e) => change(b.id, 'url', e.target.value)}
                    />
                  </label>
                  <label>
                    Discount rule
                    <select
                      value={b.discountRule.kind}
                      onChange={(e) =>
                        change(b.id, 'discountRule', { kind: e.target.value, value: 0 })
                      }
                    >
                      <option value="none">No financial discount</option>
                      <option value="percentage">Percentage (basis points)</option>
                      <option value="fixed">Fixed AUD cents</option>
                    </select>
                  </label>
                  {b.discountRule.kind !== 'none' && (
                    <label>
                      Approved discount value
                      <input
                        type="number"
                        min="0"
                        required
                        step="1"
                        value={b.discountRule.value}
                        onChange={(e) =>
                          change(b.id, 'discountRule', {
                            ...b.discountRule,
                            value: Number(e.target.value)
                          })
                        }
                      />
                    </label>
                  )}
                  <p>
                    Discount rules are recorded for future consuming modules; venue booking pricing
                    integration remains deferred.
                  </p>
                  {[
                    ['enabled', 'Enabled'],
                    ['promotion', 'Approved for promotion']
                  ].map(([key, label]) => (
                    <label key={key}>
                      <span>
                        <input
                          type="checkbox"
                          checked={b[key]}
                          onChange={(e) => change(b.id, key, e.target.checked)}
                        />
                        {label}
                      </span>
                    </label>
                  ))}
                  <button
                    type="button"
                    onClick={() => {
                      setItems((old) => old.filter((v) => v.id !== b.id));
                      setApproved(false);
                    }}
                  >
                    Remove benefit from current configuration
                  </button>
                </fieldset>
              </details>
            ))}
            <button
              type="button"
              disabled={items.length >= 50}
              onClick={() => {
                const next = blank();
                newIds.current.add(next.id);
                setItems((old) => [...old, next]);
                setApproved(false);
              }}
            >
              Add approved benefit
            </button>
            <label>
              Approval reference
              <input
                required
                maxLength={500}
                value={reference}
                onChange={(e) => {
                  setReference(e.target.value);
                  setApproved(false);
                }}
              />
            </label>
            <label>
              <span>
                <input
                  type="checkbox"
                  required
                  checked={approved}
                  onChange={(e) => setApproved(e.target.checked)}
                />
                I verified MWA approval for these benefits, rules and effective dates.
              </span>
            </label>
            <button disabled={!approved}>Save approved benefits</button>
          </fieldset>
        </form>
      )}
    </section>
  );
}
