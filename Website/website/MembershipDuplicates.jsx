import React, { useEffect, useRef, useState } from 'react';
export default function MembershipDuplicates({ request, initialPair = null }) {
  // A pair chosen in Community review arrives filled in; the officer still previews and confirms.
  const [sourceId, setSource] = useState(initialPair?.sourceId || ''),
    [targetId, setTarget] = useState(initialPair?.targetId || ''),
    [mergeId, setMerge] = useState(''),
    [preview, setPreview] = useState(null),
    [recovery, setRecovery] = useState(null),
    [reason, setReason] = useState(''),
    [verified, setVerified] = useState(false),
    [confirmed, setConfirmed] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [notice, setNotice] = useState('');
  const live = useRef(true),
    epoch = useRef(0),
    retry = useRef(null);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
      epoch.current++;
    };
  }, []);
  function reset() {
    epoch.current++;
    setPreview(null);
    setRecovery(null);
    setReason('');
    setVerified(false);
    setConfirmed(false);
    retry.current = null;
    setError('');
    setNotice('');
    setBusy(false);
  }
  async function run(fn) {
    const n = ++epoch.current;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const result = await fn();
      if (live.current && n === epoch.current) return result;
    } catch (e) {
      if (live.current && n === epoch.current) {
        setError(e.message);
        if (e.status === 403) {
          setPreview(null);
          setRecovery(null);
          setReason('');
          setVerified(false);
          setConfirmed(false);
          retry.current = null;
        }
      }
    } finally {
      if (live.current && n === epoch.current) setBusy(false);
    }
  }
  async function review(e) {
    e.preventDefault();
    reset();
    const result = await run(() =>
      request('/duplicates/preview', { sourceId: sourceId.trim(), targetId: targetId.trim() })
    );
    if (result) setPreview(result);
  }
  async function commit() {
    const body = {
        sourceId: preview.sourceId,
        targetId: preview.targetId,
        reviewToken: preview.reviewToken,
        reason,
        identityVerified: verified,
        confirmed
      },
      key = JSON.stringify(body);
    if (retry.current?.key !== key) retry.current = { key, id: crypto.randomUUID() };
    const result = await run(() =>
      request('/duplicates/commit', { ...body, operationId: retry.current.id })
    );
    if (result) {
      setMerge(result.mergeId);
      setPreview(null);
      setVerified(false);
      setConfirmed(false);
      setReason('');
      retry.current = null;
      setNotice(
        result.recovered
          ? 'This merge was already recovered. It was not repeated.'
          : `Merge saved. Retained person ${result.targetId}. Recovery reference: ${result.mergeId}.`
      );
    }
  }
  async function reviewRecovery(e) {
    e.preventDefault();
    reset();
    const result = await run(() =>
      request('/duplicates/recovery-preview', { mergeId: mergeId.trim() })
    );
    if (result) {
      if (result.recovered) setNotice('This merge was already recovered.');
      else setRecovery(result);
    }
  }
  async function restore() {
    const result = await run(() =>
      request('/duplicates/recover', {
        mergeId: recovery.mergeId,
        reviewToken: recovery.reviewToken,
        reason,
        confirmed
      })
    );
    if (result) {
      setRecovery(null);
      setConfirmed(false);
      setReason('');
      setNotice(
        'Recovery saved. Original profiles and reviewed source links restored; audit history retained.'
      );
    }
  }
  return (
    <section aria-label="Controlled duplicate resolution">
      <h2>Duplicate management</h2>
      <p>
        Independently verify that both profiles represent the same person. Choose which permanent
        person ID to retain. Populated values are kept; blank fields may be filled. Original module
        records stay intact.
      </p>
      <p>
        The duplicate must be unowned and have no membership, application or identity conflict. A
        retained verified community-only account is supported only when that controlled workflow is
        enabled. Its profile, UID, verified contacts and password stay unchanged. If either record
        has an account or a membership, use “Duplicates with an account or membership” below. A
        merge is never automatic.
      </p>
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      {busy && <p role="status">Checking duplicate evidence…</p>}
      <form onSubmit={review}>
        <div className="membership-fields">
          <label>
            Duplicate person ID
            <input
              required
              maxLength={128}
              disabled={busy}
              value={sourceId}
              onChange={(e) => {
                reset();
                setSource(e.target.value);
              }}
            />
          </label>
          <label>
            Person ID to retain
            <input
              required
              maxLength={128}
              disabled={busy}
              value={targetId}
              onChange={(e) => {
                reset();
                setTarget(e.target.value);
              }}
            />
          </label>
        </div>
        <button disabled={busy}>Preview duplicate merge</button>
      </form>
      {preview && (
        <section aria-label="Duplicate merge preview">
          <h3>Review merge</h3>
          {preview.ownedCommunityTarget && (
            <p>
              The retained community account is unchanged. No blank profile values are copied into
              it, no login identifier is linked and no membership or financial permission is
              granted. Moved sources require fresh identity review before private portal details are
              available.
            </p>
          )}
          <div className="membership-table">
            <table>
              <caption>Profiles and proposed retained values</caption>
              <thead>
                <tr>
                  <th>Field</th>
                  <th>Duplicate</th>
                  <th>Retained profile</th>
                  <th>After merge</th>
                </tr>
              </thead>
              <tbody>
                {['firstName', 'lastName', 'preferredName', 'email', 'mobile', 'suburb'].map(
                  (field) => (
                    <tr key={field}>
                      <th>{field}</th>
                      <td>{preview.sourceProfile[field] || '—'}</td>
                      <td>{preview.targetProfile[field] || '—'}</td>
                      <td>{preview.profile[field] || '—'}</td>
                    </tr>
                  )
                )}
              </tbody>
            </table>
          </div>
          <p>
            {preview.sourceCount} reviewed source links will move to the retained person. Existing
            links there: {preview.targetSourceCount}. The duplicate ID and original profile remain
            in restricted history.
          </p>
          {!preview.enabled && <p>Merge recording is disabled.</p>}
          <label>
            <span>
              <input
                type="checkbox"
                checked={verified}
                onChange={(e) => setVerified(e.target.checked)}
                disabled={busy}
              />{' '}
              I independently verified that these profiles are the same person.
            </span>
          </label>
          <label>
            Private identity evidence and reason
            <textarea
              minLength={12}
              maxLength={1200}
              value={reason}
              disabled={busy}
              onChange={(e) => setReason(e.target.value)}
            />
          </label>
          <label>
            <span>
              <input
                type="checkbox"
                checked={confirmed}
                onChange={(e) => setConfirmed(e.target.checked)}
                disabled={busy}
              />{' '}
              Confirm the displayed merge and retained person ID.
            </span>
          </label>
          <button
            type="button"
            disabled={
              busy || !preview.enabled || !verified || !confirmed || reason.trim().length < 12
            }
            onClick={commit}
          >
            Confirm duplicate merge
          </button>
        </section>
      )}
      <h3>Recover a mistaken merge</h3>
      <p>
        Recovery is available only while affected profiles, contacts and source links remain
        unchanged and no account or membership has been added. Changed downstream data requires
        assisted review.
      </p>
      <form onSubmit={reviewRecovery}>
        <label>
          Merge recovery reference
          <input
            required
            maxLength={128}
            value={mergeId}
            disabled={busy}
            onChange={(e) => {
              reset();
              setMerge(e.target.value);
            }}
          />
        </label>
        <button disabled={busy}>Preview merge recovery</button>
      </form>
      {recovery && (
        <section aria-label="Merge recovery preview">
          <h4>Restore original identities</h4>
          <p>
            Restore {recovery.sourceProfile.firstName} {recovery.sourceProfile.lastName} (
            {recovery.sourceId}) and {recovery.targetProfile.firstName}{' '}
            {recovery.targetProfile.lastName} ({recovery.targetId}), returning{' '}
            {recovery.sourceCount} source links to the duplicate's original ID. History stays
            intact.
          </p>
          {!recovery.enabled && <p>Recovery recording is disabled.</p>}
          <label>
            Private recovery reason
            <textarea
              minLength={12}
              maxLength={1200}
              value={reason}
              disabled={busy}
              onChange={(e) => setReason(e.target.value)}
            />
          </label>
          <label>
            <span>
              <input
                type="checkbox"
                checked={confirmed}
                disabled={busy}
                onChange={(e) => setConfirmed(e.target.checked)}
              />{' '}
              Confirm restoration of the displayed identities and links.
            </span>
          </label>
          <button
            type="button"
            disabled={busy || !recovery.enabled || !confirmed || reason.trim().length < 12}
            onClick={restore}
          >
            Confirm merge recovery
          </button>
        </section>
      )}
    </section>
  );
}
