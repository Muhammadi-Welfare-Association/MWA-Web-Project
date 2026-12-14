import React, { useRef, useState } from 'react';
const fields = [
  'firstName',
  'lastName',
  'preferredName',
  'email',
  'mobile',
  'suburb',
  'alternatePhone',
  'address',
  'state',
  'postcode'
];
export default function MembershipProfileCorrection({ personId, request, onSaved, embedded }) {
  const [data, setData] = useState(null),
    [field, setField] = useState('preferredName'),
    [value, setValue] = useState(''),
    [clear, setClear] = useState(false),
    [reason, setReason] = useState(''),
    [reference, setReference] = useState(''),
    [preview, setPreview] = useState(null),
    [confirmed, setConfirmed] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [message, setMessage] = useState(''),
    retry = useRef(null);
  function invalidate() {
    setPreview(null);
    setConfirmed(false);
    setMessage('');
  }
  async function load() {
    setBusy(true);
    setError('');
    try {
      const result = await request('/profiles/preview', { personId, changes: [] });
      setData(result);
      setValue(result.profile[field] || '');
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  const changes = () => [{ field, action: clear ? 'clear' : 'set', ...(clear ? {} : { value }) }];
  async function review(e) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const result = await request('/profiles/preview', { personId, changes: changes() });
      setPreview(result);
      setConfirmed(false);
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  async function save() {
    setBusy(true);
    setError('');
    const body = {
        personId,
        changes: changes(),
        reason,
        sourceReference: reference,
        proposalHash: preview.proposalHash,
        confirmed
      },
      fingerprint = JSON.stringify(body);
    if (retry.current?.fingerprint !== fingerprint)
      retry.current = { fingerprint, id: crypto.randomUUID() };
    try {
      await request('/profiles/commit', { ...body, operationId: retry.current.id });
      setPreview(null);
      setConfirmed(false);
      setMessage(
        'Reviewed profile correction saved. Original identity and membership history retained.'
      );
      setData(null);
      onSaved?.();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <details open={embedded || undefined} className={embedded ? 'membership-embedded' : undefined}>
      <summary>Review profile correction</summary>
      <p>
        Use explicit set or clear actions. Verified login contacts require secure identity
        assistance. Membership numbers, admission and financial history cannot be edited here.
      </p>
      {error && <p role="alert">{error}</p>}
      {message && <p role="status">{message}</p>}
      {!data ? (
        <button type="button" disabled={busy} onClick={load}>
          Load profile for correction
        </button>
      ) : (
        <form onSubmit={review}>
          <fieldset disabled={busy}>
            <legend>Source-reviewed profile correction</legend>
            {!data.enabled && <p>Profile correction saving is not enabled yet.</p>}
            <label>
              Profile field
              <select
                value={field}
                onChange={(e) => {
                  setField(e.target.value);
                  setValue(data.profile[e.target.value] || '');
                  setClear(false);
                  invalidate();
                }}
              >
                {fields.map((f) => (
                  <option key={f} value={f}>
                    {f.replace(/([A-Z])/g, ' $1')}
                  </option>
                ))}
              </select>
            </label>
            <p>Current value: {data.profile[field] || 'Empty'}</p>
            {data.contactsLocked && ['email', 'mobile'].includes(field) && (
              <p>This account-linked contact requires secure identity recovery.</p>
            )}
            <label>
              <span>
                <input
                  type="checkbox"
                  disabled={['firstName', 'lastName'].includes(field)}
                  checked={clear}
                  onChange={(e) => {
                    setClear(e.target.checked);
                    invalidate();
                  }}
                />
                Explicitly clear this optional field
              </span>
            </label>
            {!clear && (
              <label>
                Corrected value
                <input
                  required
                  maxLength={field === 'address' ? 300 : field === 'email' ? 254 : 160}
                  value={value}
                  onChange={(e) => {
                    setValue(e.target.value);
                    invalidate();
                  }}
                />
              </label>
            )}
            <label>
              Correction reason
              <textarea
                required
                maxLength={1000}
                value={reason}
                onChange={(e) => {
                  setReason(e.target.value);
                  invalidate();
                }}
              />
            </label>
            <label>
              Correction source reference
              <input
                required
                maxLength={500}
                value={reference}
                onChange={(e) => {
                  setReference(e.target.value);
                  invalidate();
                }}
              />
            </label>
            <button>Preview correction</button>
            {preview && (
              <>
                <dl>
                  {preview.diff.map((d) => (
                    <React.Fragment key={d.field}>
                      <dt>{d.field}</dt>
                      <dd>
                        {d.before || 'Empty'} → {d.after || 'Clear'}
                      </dd>
                    </React.Fragment>
                  ))}
                </dl>
                {!preview.diff.length ? (
                  <p>No profile change was found.</p>
                ) : (
                  <>
                    <label>
                      <span>
                        <input
                          type="checkbox"
                          checked={confirmed}
                          onChange={(e) => setConfirmed(e.target.checked)}
                        />
                        I verified the source and this field-level change.
                      </span>
                    </label>
                    <button type="button" disabled={!confirmed || !data.enabled} onClick={save}>
                      Commit reviewed correction
                    </button>
                  </>
                )}
              </>
            )}
          </fieldset>
        </form>
      )}
    </details>
  );
}
