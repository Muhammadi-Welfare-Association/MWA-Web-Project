import React, { useEffect, useRef, useState } from 'react';
const labels = {
  'niaz-sponsor': 'Niaz sponsor',
  'niaz-eoi': 'Niaz expression of interest',
  'sandbox-donation': 'Sandbox donation payer',
  'event-contact': 'Event / booking contact'
};
export default function MembershipSourceReview({
  personId,
  kinds,
  request,
  onSaved,
  initialKind,
  initialSourceId,
  embedded
}) {
  const [kind, setKind] = useState(initialKind || kinds[0] || ''),
    [sourceId, setSourceId] = useState(initialSourceId || ''),
    [data, setData] = useState(null),
    [notes, setNotes] = useState(''),
    [reference, setReference] = useState(''),
    [confirmed, setConfirmed] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [notice, setNotice] = useState(''),
    operation = useRef(null),
    live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, [personId]);
  if (!kinds.length || !kinds.includes(kind)) return null;
  function reset() {
    setData(null);
    setConfirmed(false);
    operation.current = null;
    setNotice('');
    setNotes('');
    setReference('');
  }
  async function run(action) {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const body = { personId, kind, sourceId: sourceId.trim() };
      if (action === 'preview') {
        const value = await request('/source-review/preview', body);
        if (live.current) {
          setData(value);
          setNotes('');
          setReference('');
          setConfirmed(false);
          operation.current = null;
        }
      } else {
        const value = {
            ...body,
            action,
            notes,
            sourceReference: reference,
            confirmed,
            identityVerified: confirmed,
            reviewToken: data.reviewToken
          },
          stamp = JSON.stringify(value);
        if (!operation.current || operation.current.stamp !== stamp)
          operation.current = { stamp, id: crypto.randomUUID() };
        await request('/source-review/save', { ...value, operationId: operation.current.id });
        if (live.current) {
          setNotice(
            action === 'link'
              ? 'Reviewed source identity linked. Original records and permissions are preserved.'
              : 'Source association revoked; original source and review history are preserved.'
          );
          setData(null);
          setNotes('');
          setReference('');
          setConfirmed(false);
          operation.current = null;
          onSaved?.();
        }
      }
    } catch (e) {
      if (live.current) setError(e.message || 'Source review failed.');
    } finally {
      if (live.current) setBusy(false);
    }
  }
  return (
    <details open={embedded || undefined} className={embedded ? 'membership-embedded' : undefined}>
      <summary>Review a source identity</summary>
      <p>
        Choose an existing source record from your assigned module. Independently verify the same
        individual; activity never grants account ownership, financial clearance or outreach
        consent.
      </p>
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          run('preview');
        }}
      >
        <label>
          Source type
          <select
            value={kind}
            disabled={busy}
            onChange={(e) => {
              setKind(e.target.value);
              reset();
            }}
          >
            {kinds.map((k) => (
              <option key={k} value={k}>
                {labels[k]}
              </option>
            ))}
          </select>
        </label>
        <label>
          Existing source record ID
          <input
            value={sourceId}
            required
            maxLength={128}
            disabled={busy}
            onChange={(e) => {
              setSourceId(e.target.value);
              reset();
            }}
          />
        </label>
        <button disabled={busy}>Preview source identity</button>
      </form>
      {data && (
        <section>
          <h4>Review both identities</h4>
          {!!data.holds?.length && (
            <div role="status">
              <p>Assisted review is required before linking:</p>
              <ul>
                {data.holds.map((reason) => (
                  <li key={reason}>{reason}</li>
                ))}
              </ul>
            </div>
          )}
          <p>
            Canonical person: {data.person.name} ({data.person.personId})
          </p>
          <p>
            {data.person.email || 'No canonical email'} ·{' '}
            {data.person.mobile || 'No canonical mobile'}
          </p>
          {data.source.available ? (
            <>
              <p>Source contact: {data.source.contact?.name}</p>
              <p>
                {data.source.contact?.email || 'No source email'} ·{' '}
                {data.source.contact?.mobile || 'No source mobile'}
              </p>
            </>
          ) : (
            <p>Native source is unavailable. Only an existing association may be revoked.</p>
          )}
          {data.source.sandbox && (
            <p>Sandbox record — no live donation or membership payment authority.</p>
          )}
          {data.link && (
            <p>
              Association: {data.link.status}; source{' '}
              {data.link.sourceFresh ? 'unchanged' : 'requires fresh review'}.
            </p>
          )}
          <label>
            Independent identity review notes
            <textarea
              value={notes}
              maxLength={1000}
              required
              disabled={busy}
              onChange={(e) => {
                setNotes(e.target.value);
                setConfirmed(false);
              }}
            />
          </label>
          <label>
            Review evidence reference
            <input
              value={reference}
              maxLength={500}
              required
              disabled={busy}
              onChange={(e) => {
                setReference(e.target.value);
                setConfirmed(false);
              }}
            />
          </label>
          <label>
            <input
              type="checkbox"
              checked={confirmed}
              disabled={busy}
              onChange={(e) => setConfirmed(e.target.checked)}
            />{' '}
            I independently verified this source association and confirm the selected person.
          </label>
          <div className="membership-actions">
            {data.source.available && data.canLink && (
              <button
                type="button"
                disabled={busy || !confirmed || !notes.trim() || !reference.trim()}
                onClick={() => run('link')}
              >
                Confirm reviewed source link
              </button>
            )}
            {data.link && data.link.status !== 'revoked' && (
              <button
                type="button"
                disabled={busy || !confirmed || !notes.trim() || !reference.trim()}
                onClick={() => run('revoke')}
              >
                Revoke this source association
              </button>
            )}
            <button type="button" disabled={busy} onClick={reset}>
              Cancel source review
            </button>
          </div>
        </section>
      )}
    </details>
  );
}
