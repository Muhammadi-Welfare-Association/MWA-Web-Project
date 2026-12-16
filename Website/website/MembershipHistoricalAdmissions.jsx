import React, { useEffect, useRef, useState } from 'react';
const empty = () => ({
  category: 'ordinary',
  joinDate: '',
  verifiedStatus: 'active',
  sourceReference: '',
  notes: '',
  executiveCommitteeNominationReference: '',
  generalMeetingResolutionReference: ''
});
export default function MembershipHistoricalAdmissions({ request }) {
  const [items, setItems] = useState([]),
    [next, setNext] = useState(null),
    [historyId, setHistory] = useState(''),
    [preview, setPreview] = useState(null),
    [form, setForm] = useState(empty),
    [verified, setVerified] = useState(false),
    [awardVerified, setAward] = useState(false),
    [confirmed, setConfirmed] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [notice, setNotice] = useState(''),
    epoch = useRef(0),
    live = useRef(true),
    retry = useRef(null);
  useEffect(() => {
    live.current = true;
    const n = ++epoch.current;
    request('/historical-admissions')
      .then((r) => {
        if (live.current && n === epoch.current) {
          setItems(r.items);
          setNext(r.next);
        }
      })
      .catch((e) => {
        if (live.current) setError(e.message);
      });
    return () => {
      live.current = false;
      epoch.current++;
    };
  }, [request]);
  function reset() {
    epoch.current++;
    setPreview(null);
    setForm(empty());
    setVerified(false);
    setAward(false);
    setConfirmed(false);
    setError('');
    setNotice('');
    setBusy(false);
    retry.current = null;
  }
  async function run(fn) {
    const n = ++epoch.current;
    setBusy(true);
    setError('');
    try {
      const r = await fn();
      if (live.current && n === epoch.current) return r;
    } catch (e) {
      if (live.current && n === epoch.current) setError(e.message);
    } finally {
      if (live.current && n === epoch.current) setBusy(false);
    }
  }
  async function review() {
    reset();
    const r = await run(() => request('/historical-admissions/preview', { historyId }));
    if (r) {
      setPreview(r);
      setForm({
        ...empty(),
        category: r.category || 'ordinary',
        joinDate: r.joinDate || '',
        verifiedStatus: ['active', 'former', 'suspended'].includes(r.recordedStatus)
          ? r.recordedStatus
          : 'active'
      });
    }
  }
  const change = (key, value) => setForm((f) => ({ ...f, [key]: value }));
  async function save() {
    const body = {
        historyId: preview.historyId,
        reviewToken: preview.reviewToken,
        category: form.category,
        joinDate: form.joinDate,
        verifiedStatus: form.verifiedStatus,
        sourceReference: form.sourceReference,
        notes: form.notes,
        historicalAdmissionVerified: verified,
        confirmed,
        ...(form.category === 'honorary'
          ? {
              award: {
                verified: awardVerified,
                executiveCommitteeNominationReference: form.executiveCommitteeNominationReference,
                generalMeetingResolutionReference: form.generalMeetingResolutionReference,
                resolutionType: 'ordinary'
              }
            }
          : {})
      },
      key = JSON.stringify(body);
    if (retry.current?.key !== key) retry.current = { key, id: crypto.randomUUID() };
    const r = await run(() =>
      request('/historical-admissions/certify', { ...body, operationId: retry.current.id })
    );
    if (r) {
      setItems((old) => old.filter((i) => i.historyId !== preview.historyId));
      setHistory('');
      reset();
      setNotice(
        'Historical admission certified. Financial status and eligibility remain separate; no payment was created.'
      );
    }
  }
  async function more() {
    const r = await run(() => request('/historical-admissions?after=' + encodeURIComponent(next)));
    if (r) {
      setItems((old) => [...old, ...r.items]);
      setNext(r.next);
    }
  }
  return (
    <section className="membership-historical" aria-label="Certify historical membership admission">
      <h2>Historical admissions</h2>
      <p>
        An assigned approver may certify the original MWA register and joining date without
        repeating the new-applicant referee process. Verify the recorded category and current
        standing. This does not verify annual fees, clear debts, reinstate a ceased member or grant
        voting rights.
      </p>
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      {busy && <p role="status">Checking historical admission…</p>}
      <label>
        Imported membership
        <select
          disabled={busy}
          value={historyId}
          onChange={(e) => {
            reset();
            setHistory(e.target.value);
          }}
        >
          <option value="">Choose a membership</option>
          {items.map((i) => (
            <option key={i.historyId} value={i.historyId}>
              {i.membershipNumber} · {i.name}
            </option>
          ))}
        </select>
      </label>
      <button type="button" disabled={busy || !historyId} onClick={review}>
        Review historical admission
      </button>
      {next && (
        <button type="button" disabled={busy} onClick={more}>
          Load more historical admissions
        </button>
      )}
      {!items.length && !busy && (
        <p>No imported memberships awaiting certification on this page.</p>
      )}
      {preview && (
        <section aria-label="Historical admission evidence">
          <h3>
            {preview.name} · {preview.membershipNumber}
          </h3>
          <p>
            Register migration reference: {preview.migrationReference}. Original person and
            membership IDs will be retained.
          </p>
          {!preview.enabled && <p>Historical admission certification is disabled.</p>}
          <div className="membership-fields">
            <label>
              Verified membership category
              <select
                disabled={busy || !!preview.category}
                value={form.category}
                onChange={(e) => change('category', e.target.value)}
              >
                <option value="ordinary">Ordinary</option>
                <option value="honorary">Honorary award</option>
              </select>
            </label>
            <label>
              Verified joining date
              <input
                type="date"
                disabled={busy}
                readOnly={!!preview.joinDate}
                value={form.joinDate}
                onChange={(e) => change('joinDate', e.target.value)}
              />
            </label>
            <label>
              Verified current standing
              <select
                disabled={busy || preview.recordedStatus !== 'review-required'}
                value={form.verifiedStatus}
                onChange={(e) => change('verifiedStatus', e.target.value)}
              >
                <option value="active">Current formal member — finances unverified</option>
                <option value="former">Former member — remains ceased</option>
                <option value="suspended">Suspended — remains suspended</option>
              </select>
            </label>
          </div>
          <label>
            Original register evidence reference
            <input
              maxLength={500}
              disabled={busy}
              value={form.sourceReference}
              onChange={(e) => change('sourceReference', e.target.value)}
            />
          </label>
          <label>
            Private admission verification notes
            <textarea
              minLength={12}
              maxLength={1200}
              disabled={busy}
              value={form.notes}
              onChange={(e) => change('notes', e.target.value)}
            />
          </label>
          {form.category === 'honorary' && (
            <fieldset>
              <legend>Verified historical Honorary award</legend>
              <label>
                Executive Committee nomination reference
                <input
                  maxLength={500}
                  disabled={busy}
                  value={form.executiveCommitteeNominationReference}
                  onChange={(e) => change('executiveCommitteeNominationReference', e.target.value)}
                />
              </label>
              <label>
                General meeting ordinary-resolution reference
                <input
                  maxLength={500}
                  disabled={busy}
                  value={form.generalMeetingResolutionReference}
                  onChange={(e) => change('generalMeetingResolutionReference', e.target.value)}
                />
              </label>
              <label>
                <span>
                  <input
                    type="checkbox"
                    disabled={busy}
                    checked={awardVerified}
                    onChange={(e) => setAward(e.target.checked)}
                  />{' '}
                  I verified the nomination and ordinary resolution awarding Honorary membership.
                </span>
              </label>
            </fieldset>
          )}
          <label>
            <span>
              <input
                type="checkbox"
                disabled={busy}
                checked={verified}
                onChange={(e) => setVerified(e.target.checked)}
              />{' '}
              I verified historical admission, joining date, category and standing against the
              original MWA register.
            </span>
          </label>
          <label>
            <span>
              <input
                type="checkbox"
                disabled={busy}
                checked={confirmed}
                onChange={(e) => setConfirmed(e.target.checked)}
              />{' '}
              Confirm historical admission evidence without certifying payment or financial
              eligibility.
            </span>
          </label>
          <button
            type="button"
            disabled={
              busy ||
              !preview.enabled ||
              !verified ||
              !confirmed ||
              !form.joinDate ||
              form.sourceReference.trim().length < 3 ||
              form.notes.trim().length < 12 ||
              (form.category === 'honorary' &&
                (!awardVerified ||
                  !form.executiveCommitteeNominationReference.trim() ||
                  !form.generalMeetingResolutionReference.trim()))
            }
            onClick={save}
          >
            Certify historical admission
          </button>
        </section>
      )}
    </section>
  );
}
