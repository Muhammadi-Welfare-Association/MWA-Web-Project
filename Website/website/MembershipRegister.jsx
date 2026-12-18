import React, { useEffect, useRef, useState } from 'react';
import { Ellipsis } from 'lucide-react';
import MembershipMemberProfile, { Receipts } from './MembershipMemberProfile.jsx';
const REVIEW = 'Needs review',
  STANDING = {
    active: 'Active',
    approved: 'Approved',
    suspended: 'Suspended',
    ceased: 'Ended',
    'review-required': REVIEW
  },
  CATEGORY = { ordinary: 'Ordinary', honorary: 'Honorary', 'review-required': REVIEW },
  FEE = { paid: 'Paid', unpaid: 'Unpaid', 'review-required': REVIEW },
  NONE = { q: '', standing: '', category: '', account: '', year: '', sort: 'name' },
  SORT = {
    name: 'Name A to Z',
    number: 'Membership number',
    'joined-newest': 'Joined, newest first',
    'joined-oldest': 'Joined, oldest first',
    standing: 'Standing'
  },
  money = (c) =>
    new Intl.NumberFormat('en-AU', { style: 'currency', currency: 'AUD' }).format(c / 100),
  day = (value) =>
    value
      ? new Intl.DateTimeFormat('en-AU', { dateStyle: 'long', timeZone: 'UTC' }).format(
          new Date(value + 'T00:00:00Z')
        )
      : 'Not recorded';
export function MemberDetail({ item, request, onChanged }) {
  return (
    <>
      <dl className="membership-application-answers">
        <div>
          <dt>Joined</dt>
          <dd>{day(item.joinedOn)}</dd>
        </div>
        <div>
          <dt>Standing</dt>
          <dd>
            {STANDING[item.status]}
            {item.endedOn && ' on ' + day(item.endedOn)}
          </dd>
        </div>
        <div>
          <dt>My MWA</dt>
          <dd>{item.hasAccount ? 'Has an account' : 'No account'}</dd>
        </div>
        {item.legacyIds?.length > 0 && (
          <div>
            <dt>Old member IDs</dt>
            <dd>{item.legacyIds.join(', ')}</dd>
          </div>
        )}
        {item.contact && (
          <>
            <div>
              <dt>Email</dt>
              <dd>{item.contact.email || 'Not recorded'}</dd>
            </div>
            <div>
              <dt>Mobile</dt>
              <dd>{item.contact.mobile || 'Not recorded'}</dd>
            </div>
          </>
        )}
      </dl>
      {item.fees && (
        <>
          <h3>Fees</h3>
          {item.category === 'honorary' && <p>Honorary members do not pay an annual fee.</p>}
          {!item.fees.length && item.category !== 'honorary' && <p>No fees recorded.</p>}
          {item.fees.length > 0 && (
            <ul>
              {item.fees.map((f, n) => (
                <li key={n}>
                  <strong>{f.period}</strong>: {FEE[f.state]}
                  {f.paidCents > 0 && `, ${money(f.paidCents)} received`}
                  {f.state === 'unpaid' &&
                    (f.dueCents === null
                      ? '. The amount due needs an officer to check it.'
                      : `, ${money(f.dueCents)} due`)}
                </li>
              ))}
            </ul>
          )}
        </>
      )}
      {item.duplicates?.map((d) => (
        <section key={d.membershipNumber} aria-label={'Merged membership ' + d.membershipNumber}>
          <h3>Merged membership {d.membershipNumber}</h3>
          <p>
            A duplicate of this membership, merged on {day(d.mergedOn)}. It had joined on{' '}
            {day(d.joinedOn)} and was {(STANDING[d.standing] || REVIEW).toLowerCase()}.
          </p>
          {d.years?.length > 0 && (
            <ul>
              {d.years.map((y) => (
                <li key={y.period}>
                  <strong>{y.period}</strong>: {money(y.paidCents)} paid
                  {y.countedCents > 0 && `, ${money(y.countedCents)} counted on this membership`}
                </li>
              ))}
            </ul>
          )}
          {d.receipts?.length > 0 && (
            <Receipts
              item={{
                membershipId: item.membershipId,
                receipts: d.receipts.map((r) => ({ ...r, valid: true }))
              }}
              request={request}
            />
          )}
        </section>
      ))}
      {item.timeline && (
        <MembershipMemberProfile item={item} request={request} onChanged={onChanged} />
      )}
      <p className="membership-drawer-id">Membership ID: {item.membershipId}</p>
    </>
  );
}
function Row({ item, open, onToggle, request }) {
  const [data, setData] = useState(null),
    [error, setError] = useState(''),
    [version, setVersion] = useState(0);
  useEffect(() => {
    if (!open) return;
    const abort = new AbortController();
    setData(null);
    setError('');
    request('/memberships/detail', { membershipId: item.membershipId }, abort.signal)
      .then((v) => {
        if (!abort.signal.aborted) setData(v);
      })
      .catch((e) => {
        if (!abort.signal.aborted) setError(e.message);
      });
    return () => abort.abort();
  }, [open, item.membershipId, request, version]);
  const id = 'member-' + item.membershipId;
  return (
    <>
      <tr className={open ? 'is-open' : undefined}>
        <td>
          <strong>{[item.firstName, item.lastName].filter(Boolean).join(' ') || REVIEW}</strong>
          <button
            type="button"
            className="membership-row-toggle"
            aria-expanded={open}
            aria-controls={id}
            aria-label={
              (open ? 'Close ' : 'Open ') +
              [item.firstName, item.lastName].filter(Boolean).join(' ')
            }
            onClick={onToggle}
          >
            <Ellipsis size={16} aria-hidden="true" />
            {open ? 'Close' : 'Open'}
          </button>
        </td>
        <td>
          {item.membershipNumber || REVIEW}
          {item.mergedNumbers?.length > 0 && <small> (also {item.mergedNumbers.join(', ')})</small>}
        </td>
        <td>{CATEGORY[item.category]}</td>
        <td>{STANDING[item.status]}</td>
        <td>{item.hasAccount ? 'Yes' : 'No'}</td>
      </tr>
      {open && (
        <tr className="membership-drawer" id={id}>
          <td colSpan={5}>
            <div className="membership-register-detail">
              {error && <p role="alert">{error}</p>}
              {!data && !error && <p>Loading member…</p>}
              {data && (
                <MemberDetail
                  item={data}
                  request={request}
                  onChanged={() => setVersion((v) => v + 1)}
                />
              )}
            </div>
          </td>
        </tr>
      )}
    </>
  );
}
export default function MembershipRegister({ request }) {
  const [form, setForm] = useState(NONE),
    [filters, setFilters] = useState(NONE),
    [data, setData] = useState(null),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false),
    [open, setOpen] = useState(''),
    epoch = useRef(0);
  useEffect(() => {
    const n = ++epoch.current,
      abort = new AbortController();
    setBusy(true);
    setError('');
    setOpen('');
    request('/memberships/search', filters, abort.signal)
      .then((v) => {
        if (n === epoch.current) setData(v);
      })
      .catch((e) => {
        if (n !== epoch.current || e.name === 'AbortError') return;
        setData(null);
        setError(e.message);
      })
      .finally(() => {
        if (n === epoch.current) setBusy(false);
      });
    return () => {
      epoch.current++;
      abort.abort();
    };
  }, [request, filters]);
  async function more() {
    const n = epoch.current;
    setBusy(true);
    setError('');
    try {
      const v = await request('/memberships/search', { ...filters, page: data.next });
      if (n !== epoch.current) return;
      setData((old) => {
        // A member added in between can shift the list, so nobody is shown twice.
        const shown = new Set(old.items.map((i) => i.membershipId));
        return {
          ...v,
          items: [...old.items, ...v.items.filter((i) => !shown.has(i.membershipId))]
        };
      });
    } catch (e) {
      if (n === epoch.current) setError(e.message);
    } finally {
      if (n === epoch.current) setBusy(false);
    }
  }
  const choose = (name, value) => {
      const next = { ...form, [name]: value };
      setForm(next);
      setFilters({ ...next, q: filters.q });
    },
    filtered = Object.entries(filters).some(([k, v]) => k !== 'sort' && v),
    select = (name, label, options) => (
      <label>
        {label}
        <select value={form[name]} onChange={(e) => choose(name, e.target.value)}>
          <option value="">All</option>
          {Object.entries(options).map(([id, text]) => (
            <option key={id} value={id}>
              {text}
            </option>
          ))}
        </select>
      </label>
    );
  return (
    <section aria-label="Membership Register">
      <h2>Membership Register</h2>
      <form
        role="search"
        onSubmit={(e) => {
          e.preventDefault();
          setFilters({ ...form, q: form.q.trim() });
        }}
      >
        <div className="membership-fields">
          <label>
            {data?.contactSearch
              ? 'Name, number, old member ID, email or mobile'
              : 'Name, membership number or old member ID'}
            <input
              type="search"
              maxLength={160}
              autoComplete="off"
              value={form.q}
              onChange={(e) => setForm((old) => ({ ...old, q: e.target.value }))}
            />
          </label>
          {select('standing', 'Standing', STANDING)}
          {select('category', 'Category', CATEGORY)}
          {select('account', 'My MWA', { yes: 'Has an account', no: 'No account' })}
          <label>
            Year joined
            <input
              inputMode="numeric"
              pattern="[0-9]{4}"
              maxLength={4}
              placeholder="All"
              value={form.year}
              onChange={(e) => setForm((old) => ({ ...old, year: e.target.value.trim() }))}
            />
          </label>
          <label>
            Sort by
            <select value={form.sort} onChange={(e) => choose('sort', e.target.value)}>
              {Object.entries(SORT).map(([id, text]) => (
                <option key={id} value={id}>
                  {text}
                </option>
              ))}
            </select>
          </label>
        </div>
        <div className="membership-actions">
          <button>Search</button>
          <button
            type="button"
            onClick={() => {
              setForm(NONE);
              setFilters(NONE);
            }}
          >
            Clear
          </button>
        </div>
      </form>
      {error && <p role="alert">{error}</p>}
      <p role="status">
        {busy && !data
          ? 'Loading the register…'
          : data &&
            (filtered
              ? `${data.matched} of ${data.total} members`
              : `${data.total} ${data.total === 1 ? 'member' : 'members'}`)}
      </p>
      {data?.total === 0 && <p>No members have been added yet.</p>}
      {data?.total > 0 && data.matched === 0 && <p>No members match. Try fewer filters.</p>}
      {data?.items.length > 0 && (
        <div className="membership-table membership-people membership-register">
          <table>
            <caption>Members</caption>
            <thead>
              <tr>
                <th>Name</th>
                <th>Number</th>
                <th>Category</th>
                <th>Standing</th>
                <th>My MWA</th>
              </tr>
            </thead>
            <tbody>
              {data.items.map((i) => (
                <Row
                  key={i.membershipId}
                  item={i}
                  request={request}
                  open={open === i.membershipId}
                  onToggle={() => setOpen(open === i.membershipId ? '' : i.membershipId)}
                />
              ))}
            </tbody>
          </table>
        </div>
      )}
      {data?.next != null && (
        <button type="button" disabled={busy} onClick={more}>
          Load more
        </button>
      )}
    </section>
  );
}
