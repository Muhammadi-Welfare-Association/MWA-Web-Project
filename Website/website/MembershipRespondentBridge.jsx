import React, { useEffect, useRef, useState } from 'react';
export default function MembershipRespondentBridge({ person, request, onSaved, embedded }) {
  const [id, setId] = useState(''),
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
  }, [person.personId]);
  async function act(save) {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      if (!save) {
        const value = await request('/respondent-preview', { respondentId: id.trim() });
        if (live.current) {
          setData(value);
          setNotes('');
          setReference('');
          setConfirmed(false);
          operation.current = null;
        }
        return;
      }
      const body = {
          personId: person.personId,
          revision: person.revision,
          respondentId: id.trim(),
          reviewToken: data.reviewToken,
          notes,
          sourceReference: reference,
          confirmed,
          identityVerified: confirmed,
          action: 'link'
        },
        stamp = JSON.stringify(body);
      if (!operation.current || operation.current.stamp !== stamp)
        operation.current = { stamp, id: crypto.randomUUID() };
      await request('/respondent-link', { ...body, operationId: operation.current.id });
      if (live.current) {
        setData(null);
        setNotes('');
        setReference('');
        setConfirmed(false);
        setNotice(
          'Reviewed Form Insights identity bridged. Original responses and respondent records remain unchanged.'
        );
        onSaved?.();
      }
    } catch (e) {
      if (live.current) setError(e.message || 'Respondent review failed.');
    } finally {
      if (live.current) setBusy(false);
    }
  }
  return (
    <details open={embedded || undefined} className={embedded ? 'membership-embedded' : undefined}>
      <summary>Bridge a reviewed Form Insights identity</summary>
      <p>
        Review the respondent and their existing linked responses in Form Insights first. This
        bridge associates that reviewed identity with this community person; it does not merge Auth
        accounts or confer membership, payment or outreach authority.
      </p>
      <p>
        Selected person: {person.profile?.firstName} {person.profile?.lastName} ({person.personId})
      </p>
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          act(false);
        }}
      >
        <label>
          Reviewed respondent ID
          <input
            required
            maxLength={128}
            value={id}
            disabled={busy}
            onChange={(e) => {
              setId(e.target.value);
              setNotes('');
              setReference('');
              setData(null);
              setConfirmed(false);
              operation.current = null;
            }}
          />
        </label>
        <button disabled={busy}>Preview reviewed respondent</button>
      </form>
      {data && (
        <section>
          <p>{data.notice}</p>
          <p>Reviewed linked responses: {data.sources.length}</p>
          <ul>
            {data.sources.map((source) => (
              <li key={source.formId + ':' + source.responseId}>
                Form {source.formId}; response {source.responseId}
              </li>
            ))}
          </ul>
          <label>
            Independent identity review notes
            <textarea
              maxLength={1000}
              value={notes}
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
              maxLength={500}
              value={reference}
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
            I independently verified this respondent is the selected community person.
          </label>
          <div className="membership-actions">
            <button
              type="button"
              disabled={
                busy ||
                !confirmed ||
                !notes.trim() ||
                !reference.trim() ||
                !Number.isSafeInteger(person.revision)
              }
              onClick={() => act(true)}
            >
              Confirm reviewed respondent bridge
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setData(null);
                setConfirmed(false);
                operation.current = null;
              }}
            >
              Cancel respondent review
            </button>
          </div>
        </section>
      )}
    </details>
  );
}
