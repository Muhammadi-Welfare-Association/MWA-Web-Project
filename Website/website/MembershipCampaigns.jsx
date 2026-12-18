import React, { useEffect, useRef, useState } from 'react';
import { ACTIVITY_OPTIONS, NO_FILTERS, labelOf } from './CommunityDirectoryFilters.jsx';

// Membership Drive campaigns (#284, B7 part 2). Nothing is emailed until the Secretary or
// President confirms the exact list that was prepared.
const people = (n) => n + (n === 1 ? ' person' : ' people'),
  when = (iso) =>
    iso
      ? new Date(iso).toLocaleString('en-AU', {
          timeZone: 'Australia/Sydney',
          dateStyle: 'medium',
          timeStyle: 'short'
        })
      : '';
export function Counts({ counts, reasons }) {
  const left = Object.entries(counts.leftOut || {});
  return (
    <>
      <ul>
        <li>Match the filters: {counts.matched}</li>
        <li>Left out: {counts.matched - counts.willReceive}</li>
        <li>
          <strong>Will receive the email: {counts.willReceive}</strong>
        </li>
      </ul>
      {left.length > 0 && (
        <details>
          <summary>Why people are left out</summary>
          <ul>
            {left.map(([id, n]) => (
              <li key={id}>
                {reasons?.[id] || id}: {n}
              </li>
            ))}
          </ul>
        </details>
      )}
    </>
  );
}
export function describe(filters, options) {
  const parts = [
    filters.suburb &&
      'Suburb: ' +
        (options.suburbs.find((s) => s.toLowerCase() === filters.suburb) || filters.suburb),
    filters.membership && 'Membership: ' + labelOf(options.membership, filters.membership),
    filters.activity &&
      'Last activity: ' + (ACTIVITY_OPTIONS.find(([id]) => id === filters.activity)?.[1] || ''),
    filters.tags?.length &&
      'Engagement: ' + filters.tags.map((t) => labelOf(options.engagement, t)).join(', ')
  ].filter(Boolean);
  return parts.join(' · ') || 'Everyone who is not a member';
}
function NewCampaign({ data, busy, act }) {
  const [name, setName] = useState(''),
    [filters, setFilters] = useState(NO_FILTERS),
    [checked, setChecked] = useState(null),
    { options, max } = data;
  // Any change needs a fresh check, so the numbers always belong to the choices shown.
  const set = (key, value) => {
    setChecked(null);
    setFilters((old) => ({ ...old, [key]: value }));
  };
  async function submit(event) {
    event.preventDefault();
    if (!checked) {
      const result = await act('/drive/campaigns/preview', { filters });
      if (result) setChecked(result);
      return;
    }
    await act(
      '/drive/campaigns/prepare',
      { name, filters },
      'The list is saved below. Nothing has been sent.'
    );
  }
  return (
    <details>
      <summary>Prepare a new campaign</summary>
      <form onSubmit={submit}>
        <fieldset disabled={busy}>
          <legend>Who to invite</legend>
          <div className="membership-fields">
            <label>
              Campaign name
              <input
                required
                minLength={3}
                maxLength={80}
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </label>
            <label>
              Suburb
              <select value={filters.suburb} onChange={(e) => set('suburb', e.target.value)}>
                <option value="">Any suburb</option>
                {options.suburbs.map((s) => (
                  <option key={s}>{s}</option>
                ))}
              </select>
            </label>
            {options.membership.length > 0 && (
              <label>
                Membership
                <select
                  value={filters.membership}
                  onChange={(e) => set('membership', e.target.value)}
                >
                  <option value="">Anyone who is not a member</option>
                  {options.membership.map((o) => (
                    <option key={o.id} value={o.id}>
                      {o.label}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <label>
              Last activity
              <select value={filters.activity} onChange={(e) => set('activity', e.target.value)}>
                {ACTIVITY_OPTIONS.map(([id, label]) => (
                  <option key={id} value={id}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <fieldset>
            <legend>Engagement (people with every ticked tag)</legend>
            {options.engagement.map((o) => (
              <label key={o.id} className="membership-check">
                <input
                  type="checkbox"
                  checked={filters.tags.includes(o.id)}
                  onChange={(e) =>
                    set(
                      'tags',
                      e.target.checked
                        ? [...filters.tags, o.id]
                        : filters.tags.filter((t) => t !== o.id)
                    )
                  }
                />
                {o.label}
              </label>
            ))}
          </fieldset>
          {checked && (
            <div role="status">
              <Counts counts={checked} reasons={data.reasons} />
              {checked.willReceive > max && (
                <p>Narrow the filters: each campaign can email up to {max} people.</p>
              )}
            </div>
          )}
          <div className="membership-actions">
            {checked ? (
              <button disabled={!checked.willReceive || checked.willReceive > max}>
                Save this list for {people(checked.willReceive)}
              </button>
            ) : (
              <button>Check the numbers</button>
            )}
          </div>
        </fieldset>
      </form>
    </details>
  );
}
export function Round({ campaign, round, data, busy, act }) {
  const [checked, setChecked] = useState(false),
    list = campaign[round],
    label = round === 'invite' ? 'invitation' : 'reminder';
  if (!list) return null;
  if (list.state === 'cancelled') return <p>This {label} list was cancelled. Nothing was sent.</p>;
  if (list.state === 'confirmed')
    return (
      <p>
        {round === 'invite' ? 'Invitations' : 'Reminders'} confirmed for {people(list.willReceive)}{' '}
        on {when(list.confirmedAt)}.
      </p>
    );
  return (
    <div>
      <p>
        {round === 'invite' ? 'Invitation' : 'Reminder'} list prepared {when(list.preparedAt)}.
        Waiting for confirmation.
      </p>
      <Counts counts={list} reasons={data.reasons} />
      {list.names && (
        <details>
          <summary>See who will be emailed</summary>
          <ul>
            {list.names.map((n, i) => (
              <li key={i}>{n}</li>
            ))}
          </ul>
        </details>
      )}
      {list.expired && <p>This list is more than 7 days old. Prepare it again before sending.</p>}
      {data.canSend && data.sendingEnabled && !list.expired && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            act(
              '/drive/campaigns/confirm',
              {
                campaignId: campaign.id,
                round,
                count: list.willReceive,
                preparedAt: list.preparedAt,
                confirmed: true
              },
              `Confirmed for ${people(list.willReceive)}. The emails will go out in small groups.`
            );
          }}
        >
          <label>
            <input
              type="checkbox"
              required
              checked={checked}
              disabled={busy}
              onChange={(e) => setChecked(e.target.checked)}
            />
            <span>I checked the list. Email {people(list.willReceive)}.</span>
          </label>
          <div className="membership-actions">
            <button disabled={busy || !checked}>
              Send {label} to {people(list.willReceive)}
            </button>
          </div>
        </form>
      )}
      {data.canPrepare && (
        <button
          type="button"
          disabled={busy}
          onClick={() =>
            act(
              '/drive/campaigns/cancel',
              { campaignId: campaign.id, round },
              'The list was cancelled. Nothing was sent.'
            )
          }
        >
          Cancel this list
        </button>
      )}
    </div>
  );
}
export function CampaignList({ data, busy, act }) {
  if (!data.items.length) return <p>No campaigns yet.</p>;
  return data.items.map((c) => (
    <article key={c.id} className="membership-application">
      <h4>{c.name}</h4>
      <p>{describe(c.filters, data.options)}</p>
      <Round campaign={c} round="invite" data={data} busy={busy} act={act} />
      <Round
        key={c.reminder?.preparedAt}
        campaign={c}
        round="reminder"
        data={data}
        busy={busy}
        act={act}
      />
      {data.canPrepare && c.invite.state === 'confirmed' && c.reminder?.state !== 'confirmed' && (
        <button
          type="button"
          disabled={busy}
          onClick={() =>
            act(
              '/drive/campaigns/reminder',
              { campaignId: c.id },
              'The reminder list is ready to check. Nothing has been sent.'
            )
          }
        >
          {c.reminder ? 'Prepare the reminder again' : 'Prepare a reminder'}
        </button>
      )}
    </article>
  ));
}
export default function MembershipCampaigns({ request }) {
  const [data, setData] = useState(null),
    [error, setError] = useState(''),
    [notice, setNotice] = useState(''),
    [busy, setBusy] = useState(false),
    [reload, setReload] = useState(0),
    retry = useRef(null);
  useEffect(() => {
    let live = true;
    const control = new AbortController();
    request('/drive/campaigns', null, control.signal)
      .then((v) => live && setData(v))
      .catch((e) => live && e.name !== 'AbortError' && setError(e.message));
    return () => {
      live = false;
      control.abort();
    };
  }, [request, reload]);
  // With a message, the action changed something and the list is read again.
  async function act(path, value, message) {
    const key = JSON.stringify([path, value]);
    if (retry.current?.key !== key) retry.current = { key, id: crypto.randomUUID() };
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const result = await request(path, { ...value, requestId: retry.current.id });
      retry.current = null;
      if (message) {
        setNotice(message);
        setReload((v) => v + 1);
      }
      return result;
    } catch (e) {
      setError(e.message);
      return null;
    } finally {
      setBusy(false);
    }
  }
  return (
    <section aria-label="Invitation campaigns">
      <h3>Invitation campaigns</h3>
      <p>
        Email people who agreed to hear about membership. Each person gets at most one invitation
        every 90 days and one reminder, at least 14 days later. Every email has an unsubscribe link.
      </p>
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      {!data && !error && <p>Loading campaigns…</p>}
      {data && (
        <>
          {!data.sendingEnabled && (
            <p>Sending is not switched on yet. Lists can be prepared in the meantime.</p>
          )}
          {!data.canSend && (
            <p>
              You can view campaigns. The Secretary prepares them, and the Secretary or President
              confirms each send.
            </p>
          )}
          {data.canPrepare && <NewCampaign key={reload} data={data} busy={busy} act={act} />}
          <CampaignList data={data} busy={busy} act={act} />
        </>
      )}
    </section>
  );
}
