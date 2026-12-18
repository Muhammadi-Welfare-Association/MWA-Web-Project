import React, { useEffect, useRef, useState } from 'react';

const OUTCOME = {
  confirmed: 'Added as a new person',
  linked: 'Linked to a person',
  kept: 'Kept as it is',
  merged: 'Merged',
  dismissed: 'Dismissed'
};
const COUNTS = [
  ['recorded', 'Recorded against an existing person'],
  ['created', 'New people created'],
  ['queued', 'Sent to this queue'],
  ['skipped', 'Skipped (test, anonymous or no contact details)'],
  ['already', 'Already done']
];
const day = (value) =>
  value
    ? new Date(value).toLocaleDateString('en-AU', {
        timeZone: 'Australia/Sydney',
        day: 'numeric',
        month: 'short',
        year: 'numeric'
      })
    : '';
const personLine = (p) =>
  [p.name || 'Unnamed', p.email, p.mobile, p.suburb].filter(Boolean).join(' · ') +
  (p.merged ? ' (merged)' : '');

export function ReviewItem({ item, canAct, busy, reasons, onAct, onMerge }) {
  const [personId, setPerson] = useState(item.people[0]?.personId || ''),
    [reason, setReason] = useState('');
  const linked = ['possible-duplicate', 'new-contact'].includes(item.reason),
    others = item.people.filter((p) => p.personId !== item.personId),
    own = item.people.find((p) => p.personId === item.personId);
  const act = (action, extra = {}) => onAct(item, { action, ...extra });
  return (
    <li className="membership-review-item">
      <p>
        <strong>{item.label}</strong>
        {item.sourceDate && <> · {day(item.sourceDate)}</>}
        {item.topic && <span className="membership-badge">{item.topic}</span>}
      </p>
      <p>{item.reasonText}</p>
      <p className="membership-review-contact">
        {[item.contact.name, item.contact.email, item.contact.mobile, item.contact.suburb]
          .filter(Boolean)
          .join(' · ')}
      </p>
      {own && <p>Recorded as: {personLine(own)}</p>}
      {item.consentWaiting && (
        <p>
          Ticked the membership email consent box. It is recorded when you add or link this person,
          if they are not a member.
        </p>
      )}
      {item.suggestion && (
        <p>
          New details given:{' '}
          {[item.suggestion.email, item.suggestion.mobile].filter(Boolean).join(' · ')}. The profile
          was not changed; update it yourself if they are right.
        </p>
      )}
      {others.length > 0 && (
        <>
          <p>{linked ? 'Others with the same name:' : 'Possible matches:'}</p>
          <ul>
            {others.map((p) => (
              <li key={p.personId}>{personLine(p)}</li>
            ))}
          </ul>
        </>
      )}
      {item.status === 'closed' && (
        <p>
          {OUTCOME[item.outcome] || 'Closed'}
          {item.closedAt && <> on {day(item.closedAt)}</>}
          {item.dismissReason && <> · {reasons.find((r) => r.id === item.dismissReason)?.label}</>}
        </p>
      )}
      {canAct && item.status === 'open' && (
        <div className="membership-actions">
          {!linked && (
            <>
              <button type="button" disabled={busy} onClick={() => act('confirm')}>
                Add as new person
              </button>
              <label>
                Link to
                <select value={personId} onChange={(e) => setPerson(e.target.value)}>
                  <option value="">Choose a person</option>
                  {item.people.map((p) => (
                    <option key={p.personId} value={p.personId}>
                      {personLine(p)}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                or person ID
                <input
                  value={personId}
                  onChange={(e) => setPerson(e.target.value.trim())}
                  maxLength={128}
                />
              </label>
              <button
                type="button"
                disabled={busy || !personId}
                onClick={() => act('link', { personId })}
              >
                Link
              </button>
            </>
          )}
          {item.reason === 'possible-duplicate' &&
            others.map((p) => (
              <button
                type="button"
                key={p.personId}
                disabled={busy}
                onClick={() => onMerge(item.personId, p.personId)}
              >
                Merge into {p.name || p.personId}
              </button>
            ))}
          {item.reason === 'possible-duplicate' && (
            <button type="button" disabled={busy} onClick={() => act('merged')}>
              Mark as merged
            </button>
          )}
          {linked && (
            <button type="button" disabled={busy} onClick={() => act('keep')}>
              {item.reason === 'possible-duplicate' ? 'Keep separate' : 'Done'}
            </button>
          )}
          <label>
            Dismiss because
            <select value={reason} onChange={(e) => setReason(e.target.value)}>
              <option value="">Choose a reason</option>
              {reasons.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.label}
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            disabled={busy || !reason}
            onClick={() => act('dismiss', { reason })}
          >
            Dismiss
          </button>
        </div>
      )}
      {canAct && item.status === 'closed' && item.outcome === 'dismissed' && (
        <div className="membership-actions">
          <button type="button" disabled={busy} onClick={() => act('reopen')}>
            Reopen
          </button>
        </div>
      )}
    </li>
  );
}

export function CatchUp({ data, request, onDone }) {
  const [kind, setKind] = useState(''),
    [preview, setPreview] = useState(null),
    [checked, setChecked] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [notice, setNotice] = useState('');
  async function look() {
    setBusy(true);
    setError('');
    setNotice('');
    setPreview(null);
    setChecked(false);
    try {
      setPreview(await request('/people/recording/catch-up-preview', { kind }));
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  async function run() {
    setBusy(true);
    setError('');
    const total = { recorded: 0, created: 0, queued: 0 };
    try {
      // Each call records up to 200; keep going until nothing remains.
      for (let i = 0; i < 50; i++) {
        const r = await request('/people/recording/catch-up', { kind, confirmed: true });
        for (const k of Object.keys(total)) total[k] += r.counts[k] || 0;
        if (!r.remaining) break;
      }
      setNotice(
        `Catch up finished: ${total.recorded} recorded, ${total.created} new people, ${total.queued} sent to the queue.`
      );
      setPreview(null);
      setChecked(false);
      onDone();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section aria-label="Catch up older records">
      <h3>Catch up older records</h3>
      <p>
        Records saved before recording was switched on are not processed automatically. Check the
        counts for one source, then confirm.
      </p>
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      <div className="membership-actions">
        <label>
          Source
          <select
            value={kind}
            onChange={(e) => {
              setKind(e.target.value);
              setPreview(null);
            }}
          >
            <option value="">Choose a source</option>
            {data.sources.map((s) => (
              <option key={s.kind} value={s.kind}>
                {s.label}
                {s.mode === 'queue' ? ' (to the queue)' : ''}
              </option>
            ))}
          </select>
        </label>
        <button type="button" disabled={busy || !kind} onClick={look}>
          Preview
        </button>
      </div>
      {preview && (
        <>
          <p>
            {preview.total} records checked on {day(preview.asOf)}:
          </p>
          <ul>
            {COUNTS.map(([key, label]) => (
              <li key={key}>
                {label}: {preview.counts[key]}
              </li>
            ))}
          </ul>
          <label>
            <input
              type="checkbox"
              checked={checked}
              onChange={(e) => setChecked(e.target.checked)}
            />{' '}
            I have checked these counts
          </label>
          <div className="membership-actions">
            <button type="button" disabled={busy || !checked} onClick={run}>
              Run catch up
            </button>
          </div>
        </>
      )}
    </section>
  );
}

export default function MembershipCommunityReview({ request, onMerge }) {
  const [status, setStatus] = useState('open'),
    [data, setData] = useState(null),
    [reload, setReload] = useState(0),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [notice, setNotice] = useState('');
  const epoch = useRef(0);
  useEffect(() => {
    const n = ++epoch.current,
      abort = new AbortController();
    setError('');
    request('/people/review' + (status === 'closed' ? '?status=closed' : ''), null, abort.signal)
      .then((v) => {
        if (n === epoch.current) setData(v);
      })
      .catch((e) => {
        if (n === epoch.current && e.name !== 'AbortError') {
          setData(null);
          setError(e.message);
        }
      });
    return () => {
      epoch.current++;
      abort.abort();
    };
  }, [request, status, reload]);
  async function act(item, value) {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const r = await request('/people/review/action', {
        id: item.id,
        revision: item.revision,
        ...value
      });
      setNotice(r.status === 'open' ? 'Reopened.' : OUTCOME[r.outcome] + '.');
      setReload((v) => v + 1);
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  const items = data?.items || [];
  return (
    <section className="membership-follow-up membership-review" aria-label="Community review">
      <h2>Community review</h2>
      <p>
        Submissions that could not be matched safely, and those that always need an officer, wait
        here. Nothing is added to the Community Database until you confirm it.
      </p>
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      {!data && !error && <p>Loading the review queue…</p>}
      {data && (
        <>
          {!data.recordingEnabled && (
            <p>Automatic recording is switched off. New submissions are not being recorded.</p>
          )}
          {!data.canAct && (
            <p>
              You can view this queue. Acting on items needs Community and Membership register
              access.
            </p>
          )}
          <div className="membership-actions" role="group" aria-label="Show">
            <button
              type="button"
              aria-pressed={status === 'open'}
              onClick={() => setStatus('open')}
            >
              Waiting{status === 'open' && data.open !== null ? ` (${data.open})` : ''}
            </button>
            <button
              type="button"
              aria-pressed={status === 'closed'}
              onClick={() => setStatus('closed')}
            >
              Done
            </button>
          </div>
          {items.length === 0 ? (
            <p>
              {status === 'open'
                ? 'Nothing is waiting for review.'
                : 'Nothing has been reviewed yet.'}
            </p>
          ) : (
            <ul className="membership-review-list">
              {items.map((item) => (
                <ReviewItem
                  key={item.id + ':' + item.revision}
                  item={item}
                  canAct={data.canAct}
                  busy={busy}
                  reasons={data.dismissReasons}
                  onAct={act}
                  onMerge={onMerge}
                />
              ))}
            </ul>
          )}
          {data.canAct && data.recordingEnabled && data.sources.length > 0 && (
            <CatchUp data={data} request={request} onDone={() => setReload((v) => v + 1)} />
          )}
        </>
      )}
    </section>
  );
}
