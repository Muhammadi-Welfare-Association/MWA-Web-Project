import React, { useEffect, useRef, useState } from 'react';
import MembershipPrivacyText from './MembershipPrivacyText.jsx';
const when = (value) =>
  new Intl.DateTimeFormat('en-AU', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'Australia/Sydney'
  }).format(new Date(value));
export const canSeePrivacyNotice = (session) =>
  session.isAdmin &&
  (session.canAccess('membership-admin') ||
    session.canAccess('membership-approval') ||
    (!!session.membershipOffice && session.canAccess('membership-finance')));
function Wording({ value }) {
  return (
    <article>
      <MembershipPrivacyText notice={value.notice} />
      <p>
        <strong>Beside the tick box:</strong> {value.agreement}
      </p>
    </article>
  );
}
export function Versions({ versions }) {
  return versions.map((v) => (
    <details key={v.version}>
      <summary>
        Version {v.version}
        {v.publishedAt
          ? `, published ${when(v.publishedAt)} by ${v.publishedByName}. EC: ${v.ecReference}`
          : ', the starting wording'}
      </summary>
      <Wording value={v} />
    </details>
  ));
}
export function NoticeEditor({ current, busy, onPublish, onCancel }) {
  const [notice, setNotice] = useState(current.notice),
    [agreement, setAgreement] = useState(current.agreement),
    [ecReference, setReference] = useState('');
  const changed = notice.trim() !== current.notice || agreement.trim() !== current.agreement;
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        onPublish({ notice, agreement, ecReference, baseVersion: current.version });
      }}
    >
      <label>
        Privacy notice. Leave an empty line between paragraphs.
        <textarea
          required
          rows={12}
          maxLength={4000}
          value={notice}
          onChange={(e) => setNotice(e.target.value)}
        />
      </label>
      <label>
        Sentence beside the tick box
        <textarea
          required
          rows={3}
          maxLength={400}
          value={agreement}
          onChange={(e) => setAgreement(e.target.value.replace(/\n/g, ' '))}
        />
      </label>
      <label>
        EC meeting date or reference
        <input
          required
          maxLength={300}
          value={ecReference}
          onChange={(e) => setReference(e.target.value)}
        />
      </label>
      <h3>What applicants will see</h3>
      <Wording value={{ notice, agreement }} />
      <p>
        The new wording appears on the application form straight away. Applications already sent
        keep the wording they accepted.
      </p>
      <div className="membership-actions">
        <button disabled={busy || !changed}>Publish new version</button>
        <button type="button" disabled={busy} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}
export default function MembershipPrivacyNotice({ request }) {
  const [data, setData] = useState(null),
    [error, setError] = useState(''),
    [notice, setNotice] = useState(''),
    [busy, setBusy] = useState(false),
    [editing, setEditing] = useState(false),
    [reload, setReload] = useState(0),
    live = useRef(true);
  useEffect(() => {
    const abort = new AbortController();
    live.current = true;
    request('/privacy-notice', null, abort.signal)
      .then((v) => !abort.signal.aborted && setData(v))
      .catch((e) => {
        if (abort.signal.aborted) return;
        setData(null);
        setError(e.message);
      });
    return () => {
      live.current = false;
      abort.abort();
    };
  }, [request, reload]);
  async function publish(value) {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const { version } = await request('/privacy-notice', value);
      if (!live.current) return;
      setNotice(`Version ${version} is now on the application form.`);
      setEditing(false);
      setReload((n) => n + 1);
    } catch (e) {
      if (live.current) setError(e.message);
    } finally {
      if (live.current) setBusy(false);
    }
  }
  const current = data?.versions[0];
  return (
    <section className="membership-follow-up" aria-label="Privacy notice">
      <h2>Privacy notice</h2>
      <p>Everyone must accept this notice before they can apply for membership.</p>
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      {!data && !error && <p>Loading the privacy notice…</p>}
      {current && (
        <>
          {!data.canPublish && (
            <p>
              You can read this page. Only the President, Secretary or Treasurer can change the
              notice.
            </p>
          )}
          {editing ? (
            <NoticeEditor
              key={current.version}
              current={current}
              busy={busy}
              onPublish={publish}
              onCancel={() => setEditing(false)}
            />
          ) : (
            <>
              <h3>Current notice (version {current.version})</h3>
              <Wording value={current} />
              {data.canPublish && (
                <button type="button" onClick={() => setEditing(true)}>
                  Change the notice
                </button>
              )}
            </>
          )}
          <h3>All versions</h3>
          <Versions versions={data.versions} />
        </>
      )}
    </section>
  );
}
