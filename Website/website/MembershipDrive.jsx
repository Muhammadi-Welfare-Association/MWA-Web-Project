import React, { useEffect, useRef, useState } from 'react';
import MembershipCampaigns from './MembershipCampaigns.jsx';
import catalog from '../functions/membership-drive-catalog.json';
// Stage names as officers read them; old names from before the eight stages still show correctly.
export const stageLabel = (stage) =>
  catalog.labels[catalog.legacy[stage] || stage] || String(stage || '').replaceAll('-', ' ');
function Consent({ item, request, onSaved, enabled }) {
  const [personId, setPersonId] = useState(item?.personId || ''),
    [status, setStatus] = useState(''),
    [date, setDate] = useState(''),
    [reference, setReference] = useState(''),
    [adult, setAdult] = useState(false),
    [email, setEmail] = useState(false),
    [phone, setPhone] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    retry = useRef(null),
    live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  async function save(e) {
    e.preventDefault();
    setBusy(true);
    setError('');
    const body = {
        personId,
        revision: item?.revision || 0,
        action: 'consent',
        consentStatus: status,
        consentOn: date,
        sourceReference: reference,
        adultVerified: adult,
        channels: [...(email ? ['email'] : []), ...(phone ? ['phone'] : [])]
      },
      fingerprint = JSON.stringify(body);
    if (retry.current?.fingerprint !== fingerprint)
      retry.current = { fingerprint, id: crypto.randomUUID() };
    try {
      await request('/drive/record', { ...body, operationId: retry.current.id });
      if (live.current) onSaved();
    } catch (e) {
      if (live.current) setError(e.message);
    } finally {
      if (live.current) setBusy(false);
    }
  }
  return (
    <details>
      <summary>
        {item ? 'Record changed consent or opt-out' : 'Record a recruitment consent decision'}
      </summary>
      <p>
        Activity, donations and account registration do not imply recruitment consent. Record the
        actual decision and evidence. No message is sent.
      </p>
      <form onSubmit={save}>
        <fieldset disabled={busy || !enabled}>
          <legend>Explicit recruitment consent</legend>
          <label>
            Community person ID
            <input
              required
              readOnly={!!item}
              value={personId}
              maxLength={128}
              onChange={(e) => setPersonId(e.target.value)}
            />
          </label>
          <label>
            Consent decision
            <select required value={status} onChange={(e) => setStatus(e.target.value)}>
              <option value="">Choose the recorded decision</option>
              <option value="consented">Consented to membership recruitment</option>
              <option value="declined">Declined</option>
              <option value="opted-out">Opted out</option>
            </select>
          </label>
          <label>
            Date of consent decision
            <input type="date" required value={date} onChange={(e) => setDate(e.target.value)} />
          </label>
          <label>
            Consent evidence reference
            <input
              required
              value={reference}
              maxLength={500}
              onChange={(e) => setReference(e.target.value)}
            />
          </label>
          {status === 'consented' && (
            <>
              <label>
                <span>
                  <input
                    type="checkbox"
                    required
                    checked={adult}
                    onChange={(e) => setAdult(e.target.checked)}
                  />{' '}
                  I verified this is an adult who explicitly agreed to recruitment contact.
                </span>
              </label>
              <label>
                <span>
                  <input
                    type="checkbox"
                    checked={email}
                    onChange={(e) => setEmail(e.target.checked)}
                  />{' '}
                  Email agreed
                </span>
              </label>
              <label>
                <span>
                  <input
                    type="checkbox"
                    checked={phone}
                    onChange={(e) => setPhone(e.target.checked)}
                  />{' '}
                  Phone agreed
                </span>
              </label>
            </>
          )}
          <button>Record consent decision</button>
        </fieldset>
      </form>
      {error && <p role="alert">{error}</p>}
    </details>
  );
}
function Progress({ item, request, onSaved, enabled }) {
  const current = catalog.legacy[item.stage] || item.stage;
  const [stage, setStage] = useState(
      catalog.officerStages.includes(current) ? current : 'not-contacted'
    ),
    [date, setDate] = useState(item.followUpOn || ''),
    [notes, setNotes] = useState(''),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    retry = useRef(null);
  async function save(e) {
    e.preventDefault();
    setBusy(true);
    setError('');
    const body = {
        personId: item.personId,
        revision: item.revision,
        action: 'progress',
        stage,
        followUpOn: date,
        notes
      },
      fingerprint = JSON.stringify(body);
    if (retry.current?.fingerprint !== fingerprint)
      retry.current = { fingerprint, id: crypto.randomUUID() };
    try {
      await request('/drive/record', { ...body, operationId: retry.current.id });
      onSaved();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <details>
      <summary>Record contact or follow-up</summary>
      <form onSubmit={save}>
        <fieldset disabled={busy || !enabled || !item.contactAllowed}>
          <legend>Recruitment progress</legend>
          <label>
            Stage
            <select value={stage} onChange={(e) => setStage(e.target.value)}>
              {catalog.officerStages.map((v) => (
                <option key={v} value={v}>
                  {stageLabel(v)}
                </option>
              ))}
            </select>
          </label>
          <p className="niaz-hint">
            Invitation sent, Application submitted, Approved / joined and Do not contact are set
            automatically.
          </p>
          <label>
            Next follow-up date
            <input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
          </label>
          <label>
            Contact or follow-up notes
            <textarea
              required
              maxLength={1200}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
            />
          </label>
          <button>Save recruitment progress</button>
        </fieldset>
      </form>
      {error && <p role="alert">{error}</p>}
    </details>
  );
}
function History({ personId, request }) {
  const [data, setData] = useState(null),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false);
  async function load(after) {
    setBusy(true);
    setError('');
    try {
      const v = await request(
        '/drive/history?personId=' +
          encodeURIComponent(personId) +
          (after ? '&after=' + encodeURIComponent(after) : '')
      );
      setData((old) => ({ ...v, items: after ? [...old.items, ...v.items] : v.items }));
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <details>
      <summary>Recruitment contact and consent history</summary>
      <button type="button" disabled={busy} onClick={() => load()}>
        Load recruitment history
      </button>
      {error && <p role="alert">{error}</p>}
      {data?.items.map((v) => (
        <article key={v.eventId}>
          <p>
            {v.recordedAt} · {v.consentStatus} · {stageLabel(v.stage)}
          </p>
          {v.notes && <p>{v.notes}</p>}
          {v.followUpOn && <p>Follow-up: {v.followUpOn}</p>}
          {v.consentReference && <p>Consent evidence: {v.consentReference}</p>}
        </article>
      ))}
      {data?.next && (
        <button type="button" disabled={busy} onClick={() => load(data.next)}>
          Load more history
        </button>
      )}
    </details>
  );
}
export default function MembershipDrive({ request }) {
  const [data, setData] = useState(null),
    [error, setError] = useState(''),
    [reload, setReload] = useState(0);
  useEffect(() => {
    let active = true;
    const control = new AbortController();
    request('/drive', null, control.signal)
      .then((v) => {
        if (active) setData(v);
      })
      .catch((e) => {
        if (active && e.name !== 'AbortError') setError(e.message);
      });
    return () => {
      active = false;
      control.abort();
    };
  }, [request, reload]);
  async function more() {
    try {
      const v = await request('/drive?after=' + encodeURIComponent(data.next));
      setData((old) => ({ ...v, items: [...old.items, ...v.items] }));
    } catch (e) {
      setError(e.message);
    }
  }
  const refresh = () => setReload((v) => v + 1);
  return (
    <section>
      <h2>Membership Drive</h2>
      <p>
        Track consenting adult prospects and follow-ups. Member conversions come from verified
        membership records. Recruitment grants do not provide financial access.
      </p>
      <MembershipCampaigns request={request} />
      <h3>People in the Drive</h3>
      {error && <p role="alert">{error}</p>}
      {!data && !error && <p>Loading recruitment cases…</p>}
      {data && (
        <>
          <button type="button" onClick={refresh}>
            Refresh recruitment
          </button>
          {!data.enabled && <p>Recruitment recording is not enabled yet.</p>}
          <Consent
            key={'new:' + reload}
            request={request}
            onSaved={refresh}
            enabled={data.enabled}
          />
          {!data.items.length && <p>No recruitment cases have been recorded.</p>}
          {data.items.map((item) => (
            <article key={item.personId + ':' + item.revision}>
              <h3>{item.name || item.personId}</h3>
              <History personId={item.personId} request={request} />
              <p>
                Consent: {item.consentStatus}. Stage: {stageLabel(item.stage)}. Person ID:{' '}
                {item.personId}.
              </p>
              {item.converted ? (
                <p>This prospect is now a verified member; recruitment contact is suppressed.</p>
              ) : item.contactAllowed ? (
                <>
                  <p>
                    {item.email && <>Agreed email: {item.email}. </>}
                    {item.mobile && <>Agreed phone: {item.mobile}.</>}
                  </p>
                  {item.followUpOn && <p>Follow-up: {item.followUpOn}</p>}
                  <Progress
                    item={item}
                    request={request}
                    onSaved={refresh}
                    enabled={data.enabled}
                  />
                </>
              ) : (
                <p>
                  Recruitment contact is suppressed until current adult consent, contact and
                  identity evidence are verified.
                </p>
              )}
              <Consent item={item} request={request} onSaved={refresh} enabled={data.enabled} />
            </article>
          ))}
          {data.next && (
            <button type="button" onClick={more}>
              Load more recruitment cases
            </button>
          )}
        </>
      )}
    </section>
  );
}
