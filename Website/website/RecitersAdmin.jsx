import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, CalendarDays, MicVocal, Send, Users } from 'lucide-react';
import { useAuth } from '@calendar/contexts/AuthContext.jsx';
import AdminBackButton from '@calendar/components/AdminBackButton.jsx';
import { recitersApi } from './reciters-client.js';
import { RecitationPicker } from './RecitersPublic.jsx';
import {
  RECITATIONS,
  STATUS_LABELS,
  byReciter,
  eventWhen,
  filterEois,
  inviteLinks,
  mailNote,
  mobileText,
  recitationText,
  recitedText,
  shortage,
  standby
} from './reciters-model.mjs';
import './registrations.css';
import './niaz.css';
import './reciters.css';

const MODULE = 'speakers-reciters';
const DAY = 86400000;
const dateInput = (time) =>
  new Date(time).toLocaleDateString('en-CA', { timeZone: 'Australia/Sydney' });
/** Keeps the order already saved on the event; anyone new goes last. */
const inListOrder = (going, listed = []) => {
  const at = (eoi) => {
    const index = listed.findIndex((item) => item.id === 'eoi_' + eoi.id.slice(0, 32));
    return index < 0 ? listed.length : index;
  };
  return [...going].sort((a, b) => at(a) - at(b));
};
const TABS = [
  ['events', 'By event', CalendarDays],
  ['reciters', 'By reciter', Users],
  ['invitations', 'Invitations', Send]
];
/** One EOI with the actions its status allows. */
export function EoiRow({ eoi, heading, busy, selected, onSelect, act, recited }) {
  const offer = eoi.newOffer || eoi,
    [edit, setEdit] = useState(null),
    open = eoi.status === 'pending',
    decided = ['rejected', 'withdrawn', 'cancelled'].includes(eoi.status),
    answered = ['approved', 'going', 'not_going'].includes(eoi.status),
    decide = (decision, recitations) =>
      act('/admin/decide', {
        decision,
        items: [{ id: eoi.id, revision: eoi.revision }],
        ...(recitations ? { recitations } : {})
      });
  return (
    <li className="reciter-row">
      <div className="reciter-row-main">
        {open && onSelect && (
          <input
            type="checkbox"
            aria-label={'Select ' + eoi.name}
            checked={selected}
            onChange={(e) => onSelect(eoi.id, e.target.checked)}
          />
        )}
        <div>
          <strong>{heading || eoi.name}</strong>
          {!heading && eoi.mobile && (
            <a className="reciter-mobile" href={'tel:' + eoi.mobile}>
              {mobileText(eoi.mobile)}
            </a>
          )}
          {eoi.noEmail && <small>No email: messages go by SMS only.</small>}
          <p>{recitationText(answered ? eoi.approved : offer.offered, offer.other)}</p>
          {open && recitedText(recited) && <small>{recitedText(recited)}</small>}
          {eoi.clash?.length > 0 && (
            <small className="reciter-clash">
              Same time as {eoi.clash.join(', ')}, where they are already approved
            </small>
          )}
          {eoi.needsIdentity && <small>Shared or new number: check who this is.</small>}
          {eoi.newOffer && (
            <small>
              New choices since your decision:{' '}
              {recitationText(eoi.newOffer.offered, eoi.newOffer.other)}
            </small>
          )}
          {eoi.mailWaiting && (
            <small>
              The request to confirm goes within about 20 minutes, or after 8 am if it is night.
            </small>
          )}
          {mailNote(eoi) && <small>{mailNote(eoi)}</small>}
        </div>
        <span className={'niaz-badge reciter-status is-' + eoi.status}>
          {STATUS_LABELS[eoi.status]}
        </span>
      </div>
      <div className="registration-actions">
        {(open || decided) && (
          <>
            <button className="btn" type="button" disabled={busy} onClick={() => decide('approve')}>
              Approve
            </button>
            {offer.offered.length > 1 && (
              <button
                className="btn alt"
                type="button"
                disabled={busy}
                onClick={() => setEdit(edit ? null : [...offer.offered])}
              >
                Approve some
              </button>
            )}
          </>
        )}
        {(open || eoi.mailWaiting) && (
          <button
            className="btn alt"
            type="button"
            disabled={busy}
            onClick={() => decide('reject')}
          >
            Reject
          </button>
        )}
        {open && (
          <button
            className="btn alt"
            type="button"
            disabled={busy}
            onClick={() => decide('withdraw')}
          >
            Withdrawn
          </button>
        )}
        {answered &&
          ['going', 'not_going']
            .filter((value) => value !== eoi.status)
            .map((value) => (
              <button
                key={value}
                className="btn alt"
                type="button"
                disabled={busy}
                onClick={() =>
                  act('/admin/answer', { id: eoi.id, revision: eoi.revision, answer: value })
                }
              >
                Record {STATUS_LABELS[value]}
              </button>
            ))}
      </div>
      {edit && (
        <fieldset className="reciter-picker">
          <legend>Approve only</legend>
          <div className="reciter-options">
            {offer.offered.map((item) => (
              <label key={item} className="reciter-option">
                <input
                  type="checkbox"
                  checked={edit.includes(item)}
                  onChange={(e) =>
                    setEdit(e.target.checked ? [...edit, item] : edit.filter((x) => x !== item))
                  }
                />
                <span>{recitationText([item], offer.other)}</span>
              </label>
            ))}
          </div>
          <button
            className="btn"
            type="button"
            disabled={busy || !edit.length}
            onClick={() => decide('approve', edit)}
          >
            Approve these
          </button>
        </fieldset>
      )}
    </li>
  );
}
function AddReciter({ eventId, busy, act, onClose }) {
  const [form, setForm] = useState({ name: '', mobile: '', email: '', going: true }),
    [value, setValue] = useState({ recitations: [], other: '' }),
    field = (key) => ({
      value: form[key],
      onChange: (e) => setForm({ ...form, [key]: e.target.value })
    });
  return (
    <form
      className="niaz-panel"
      onSubmit={async (e) => {
        e.preventDefault();
        if (await act('/admin/add', { eventId, ...form, ...value })) onClose();
      }}
    >
      <h3>Add a reciter</h3>
      <div className="reciter-names">
        <label>
          Name
          <input required maxLength={120} {...field('name')} />
        </label>
        <label>
          Mobile
          <input type="tel" {...field('mobile')} />
        </label>
        <label>
          Email
          <input type="email" {...field('email')} />
        </label>
      </div>
      <RecitationPicker name="add" value={value} onChange={setValue} />
      <label className="registration-check">
        <input
          type="checkbox"
          checked={form.going}
          onChange={(e) => setForm({ ...form, going: e.target.checked })}
        />
        <span>They already told me they are going (no approval email is sent)</span>
      </label>
      <div className="registration-actions">
        <button className="btn" disabled={busy || !value.recitations.length}>
          Add
        </button>
        <button className="btn alt" type="button" onClick={onClose}>
          Cancel
        </button>
      </div>
    </form>
  );
}
function Needed({ event, busy, act }) {
  const [value, setValue] = useState(event.needed),
    [closeDays, setCloseDays] = useState(event.closeDays || 2),
    number = (text) => Math.max(0, Math.min(50, Number.parseInt(text, 10) || 0));
  return (
    <details>
      <summary>Reciters needed and closing time</summary>
      <div className="reciter-needed">
        <label>
          Total
          <input
            type="number"
            min="0"
            max="50"
            value={value.total || ''}
            onChange={(e) => setValue({ ...value, total: number(e.target.value) })}
          />
        </label>
        {RECITATIONS.filter((item) => item !== 'Other').map((item) => (
          <label key={item}>
            {item}
            <input
              type="number"
              min="0"
              max="50"
              value={value.byType[item] || ''}
              onChange={(e) =>
                setValue({ ...value, byType: { ...value.byType, [item]: number(e.target.value) } })
              }
            />
          </label>
        ))}
      </div>
      <label>
        EOIs close at 12 noon, this many days before
        <input
          type="number"
          min="2"
          max="30"
          value={closeDays}
          onChange={(e) => setCloseDays(e.target.value)}
        />
      </label>
      <button
        className="btn alt"
        type="button"
        disabled={busy}
        onClick={() =>
          act('/admin/needed', {
            eventId: event.id,
            needed: value,
            closeDays: Number.parseInt(closeDays, 10) || 2
          })
        }
      >
        Save
      </button>
    </details>
  );
}
/** After someone drops out: who else offered the same recitation. */
export function Standby({ event, eois, history }) {
  const lost = event.active ? standby(event, eois, history) : [];
  return lost.map((row) => (
    <div key={row.id} className="reciter-short">
      <strong>
        {row.name} is not going: {row.type}
      </strong>
      {row.others.length ? (
        <>
          <p>Others who offered {row.type}:</p>
          <ul>
            {row.others.map((eoi) => (
              <li key={eoi.id}>
                {eoi.name}
                {eoi.mobile && (
                  <a className="reciter-mobile" href={'tel:' + eoi.mobile}>
                    {mobileText(eoi.mobile)}
                  </a>
                )}{' '}
                ({STATUS_LABELS[eoi.status]}
                {eoi.clash?.length ? ', approved elsewhere at this time' : ''})
              </li>
            ))}
          </ul>
        </>
      ) : (
        <p>Nobody else offered {row.type} for this event.</p>
      )}
    </div>
  ));
}
function FinalList({ event, going, busy, act }) {
  const [order, setOrder] = useState([]),
    ids = going.map((eoi) => eoi.id).join();
  useEffect(() => {
    setOrder((current) => [
      ...current.filter((id) => going.some((eoi) => eoi.id === id)),
      ...going.filter((eoi) => !current.includes(eoi.id)).map((eoi) => eoi.id)
    ]);
  }, [ids]);
  const rows = order.map((id) => going.find((eoi) => eoi.id === id)).filter(Boolean),
    move = (index, by) => {
      const next = [...order];
      [next[index], next[index + by]] = [next[index + by], next[index]];
      setOrder(next);
    };
  return (
    <div className="reciter-final">
      <h4>Final list</h4>
      {event.finalisedAt && (
        <p role="status">
          {event.stale
            ? 'A reply changed after this list was finalised. Check it and finalise again.'
            : 'Finalised ' + eventWhen(event.finalisedAt) + '.'}
        </p>
      )}
      {!rows.length && <p className="niaz-hint">Nobody is marked Going yet.</p>}
      <ol>
        {rows.map((eoi, index) => (
          <li key={eoi.id}>
            <span>
              {eoi.name}: {recitationText(eoi.approved, eoi.other)}
            </span>
            <span className="reciter-move">
              <button
                type="button"
                aria-label={'Move ' + eoi.name + ' up'}
                disabled={index === 0}
                onClick={() => move(index, -1)}
              >
                <ArrowUp size={16} aria-hidden="true" />
              </button>
              <button
                type="button"
                aria-label={'Move ' + eoi.name + ' down'}
                disabled={index === rows.length - 1}
                onClick={() => move(index, 1)}
              >
                <ArrowDown size={16} aria-hidden="true" />
              </button>
            </span>
          </li>
        ))}
      </ol>
      {(rows.length > 0 || event.finalisedAt) && (
        <button
          className="btn"
          type="button"
          disabled={busy}
          onClick={() =>
            act('/admin/finalise', { eventId: event.id, order: rows.map((eoi) => eoi.id) })
          }
        >
          {event.finalisedAt ? 'Finalise again' : 'Finalise list'}
        </button>
      )}
    </div>
  );
}
export function EventCard({ event, eois, all, busy, act, history = {} }) {
  const [selected, setSelected] = useState([]),
    [adding, setAdding] = useState(false),
    short = shortage(event.needed, all),
    chosen = eois.filter((eoi) => eoi.status === 'pending' && selected.includes(eoi.id)),
    counts = Object.entries(STATUS_LABELS)
      .map(([status, text]) => [text, all.filter((eoi) => eoi.status === status).length])
      .filter(([, count]) => count),
    decide = async (decision) => {
      const items = chosen.map(({ id, revision }) => ({ id, revision }));
      if (await act('/admin/decide', { decision, items })) setSelected([]);
    };
  return (
    <section className="niaz-panel" aria-label={event.title}>
      <div className="niaz-record-heading">
        <div>
          <h3>{event.title}</h3>
          <p>
            {eventWhen(event.startAt)}
            {event.venueName ? ' · ' + event.venueName : ''}
          </p>
        </div>
        {!event.active && <span className="niaz-badge">Not going ahead</span>}
      </div>
      <p>{counts.map(([text, count]) => `${count} ${text}`).join(' · ') || 'No EOIs yet.'}</p>
      {event.active && event.closesAt && (
        <p className="niaz-hint">
          {Date.parse(event.closesAt) > Date.now() ? 'EOIs close ' : 'EOIs closed '}
          {eventWhen(event.closesAt)}
          {event.late ? ' (late call)' : ''}
        </p>
      )}
      {event.active && short.length > 0 && (
        <p className="reciter-short">
          <strong>Still needed:</strong> {short.join(', ')}
        </p>
      )}
      <Standby event={event} eois={all} history={history} />
      <ul className="reciter-rows">
        {eois.map((eoi) => (
          <EoiRow
            key={eoi.id}
            eoi={eoi}
            recited={history[eoi.key]}
            busy={busy}
            act={act}
            selected={selected.includes(eoi.id)}
            onSelect={(id, on) =>
              setSelected(on ? [...selected, id] : selected.filter((x) => x !== id))
            }
          />
        ))}
      </ul>
      {chosen.length > 0 && (
        <div className="registration-actions">
          <button className="btn" type="button" disabled={busy} onClick={() => decide('approve')}>
            Approve {chosen.length} selected
          </button>
          <button
            className="btn alt"
            type="button"
            disabled={busy}
            onClick={() => decide('reject')}
          >
            Reject {chosen.length} selected
          </button>
        </div>
      )}
      {event.active && (
        <>
          {adding ? (
            <AddReciter eventId={event.id} busy={busy} act={act} onClose={() => setAdding(false)} />
          ) : (
            <button className="btn alt" type="button" onClick={() => setAdding(true)}>
              Add a reciter
            </button>
          )}
          <Needed
            key={JSON.stringify([event.needed, event.closeDays])}
            event={event}
            busy={busy}
            act={act}
          />
          <FinalList
            event={event}
            going={inListOrder(
              all.filter((eoi) => eoi.status === 'going'),
              event.listed
            )}
            busy={busy}
            act={act}
          />
        </>
      )}
    </section>
  );
}
function Invitations({ events, invites, busy, act }) {
  const [form, setForm] = useState({ title: '', note: '', eventIds: [] }),
    [copied, setCopied] = useState(''),
    upcoming = events.filter((event) => event.canInvite),
    toggle = (ids, on) =>
      setForm({
        ...form,
        eventIds: on
          ? [...new Set([...form.eventIds, ...ids])]
          : form.eventIds.filter((id) => !ids.includes(id))
      });
  return (
    <>
      <form
        className="niaz-panel"
        onSubmit={async (e) => {
          e.preventDefault();
          if (await act('/admin/invite', form)) setForm({ title: '', note: '', eventIds: [] });
        }}
      >
        <h2>New invitation</h2>
        <label>
          Title
          <input
            required
            maxLength={120}
            placeholder="Reciters for Rajab programmes"
            value={form.title}
            onChange={(e) => setForm({ ...form, title: e.target.value })}
          />
        </label>
        <label>
          Message (optional)
          <textarea
            maxLength={1000}
            value={form.note}
            onChange={(e) => setForm({ ...form, note: e.target.value })}
          />
        </label>
        <fieldset className="event-choice-list">
          <legend>Events ({form.eventIds.length} chosen)</legend>
          <p className="niaz-hint">
            Shows events in the dates above. Change the dates to see more. Events within a day are
            left out: add their reciters by hand.
          </p>
          {upcoming.length > 1 && (
            <button
              className="btn alt"
              type="button"
              onClick={() =>
                toggle(
                  upcoming.map((event) => event.id),
                  true
                )
              }
            >
              Choose all {upcoming.length}
            </button>
          )}
          {upcoming.map((event) => {
            const series = event.seriesId
              ? upcoming.filter((item) => item.seriesId === event.seriesId)
              : [];
            return (
              <div key={event.id} className="reciter-event">
                <label className="registration-check">
                  <input
                    type="checkbox"
                    checked={form.eventIds.includes(event.id)}
                    onChange={(e) => toggle([event.id], e.target.checked)}
                  />
                  <span>
                    <strong>{event.title}</strong>
                    <small>{eventWhen(event.startAt)}</small>
                  </span>
                </label>
                {series.length > 1 && series[0].id === event.id && (
                  <button
                    className="btn alt"
                    type="button"
                    onClick={() =>
                      toggle(
                        series.map((item) => item.id),
                        true
                      )
                    }
                  >
                    Choose all {series.length} in this series
                  </button>
                )}
              </div>
            );
          })}
        </fieldset>
        <button className="btn" disabled={busy || !form.title.trim() || !form.eventIds.length}>
          Create link
        </button>
      </form>
      <h2>Links</h2>
      {!invites.length && <p className="niaz-empty">No invitations yet.</p>}
      {invites.map((invite) => {
        const links = inviteLinks(location.origin, invite),
          open = invite.status === 'open';
        return (
          <section key={invite.id} className="niaz-panel" aria-label={invite.title}>
            <div className="niaz-record-heading">
              <h3>{invite.title}</h3>
              <span className="niaz-badge">{open ? 'Open' : 'Closed'}</span>
            </div>
            <p>
              {invite.eventIds.length} event{invite.eventIds.length === 1 ? '' : 's'}
            </p>
            <div className="registration-actions">
              {open && (
                <>
                  <button
                    className="btn alt"
                    type="button"
                    onClick={async () => {
                      try {
                        await navigator.clipboard.writeText(links.url);
                        setCopied(invite.id);
                      } catch {
                        window.prompt('Copy this link', links.url);
                      }
                    }}
                  >
                    {copied === invite.id ? 'Copied' : 'Copy link'}
                  </button>
                  <a className="btn alt" href={links.whatsapp} target="_blank" rel="noreferrer">
                    WhatsApp
                  </a>
                </>
              )}
              <button
                className="btn alt"
                type="button"
                disabled={busy}
                onClick={() =>
                  act('/admin/invite-status', {
                    id: invite.id,
                    revision: invite.revision,
                    open: !open
                  })
                }
              >
                {open ? 'Close' : 'Reopen'}
              </button>
            </div>
          </section>
        );
      })}
    </>
  );
}
/** The events and EOIs the filters leave on screen; exports use the same ones. */
export function visible(board, filters) {
  const eois = filterEois(board.eois, filters),
    filtered = !!(filters.status || filters.recitation || filters.query.trim());
  return {
    eois,
    events: board.events.filter(
      (event) =>
        (!filters.eventId || event.id === filters.eventId) &&
        (!filtered || eois.some((eoi) => eoi.eventId === event.id))
    )
  };
}
export function Board({ board, tab, filters, busy, act, history = {} }) {
  const { eois: shown, events } = visible(board, filters),
    titles = new Map(board.events.map((event) => [event.id, event]));
  if (tab === 'reciters') {
    const people = byReciter(shown, board.events);
    if (!people.length) return <p className="niaz-empty">No reciters match.</p>;
    return people.map((person) => (
      <section key={person.key} className="niaz-panel" aria-label={person.name}>
        <h3>{person.name}</h3>
        {person.mobile && (
          <a className="reciter-mobile" href={'tel:' + person.mobile}>
            {mobileText(person.mobile)}
          </a>
        )}
        {history[person.key] && <p className="niaz-hint">{recitedText(history[person.key])}.</p>}
        <ul className="reciter-rows">
          {person.eois.map((eoi) => {
            const event = titles.get(eoi.eventId);
            return (
              <EoiRow
                key={eoi.id}
                eoi={eoi}
                heading={
                  event ? event.title + ', ' + eventWhen(event.startAt) : 'Event unavailable'
                }
                busy={busy}
                act={act}
              />
            );
          })}
        </ul>
      </section>
    ));
  }
  if (!events.length) return <p className="niaz-empty">No events match.</p>;
  return events.map((event) => (
    <EventCard
      key={event.id}
      event={event}
      eois={shown.filter((eoi) => eoi.eventId === event.id)}
      all={board.eois.filter((eoi) => eoi.eventId === event.id)}
      history={history}
      busy={busy}
      act={act}
    />
  ));
}
export default function RecitersAdmin() {
  const session = useAuth(),
    allowed = session.isAdmin && session.canAccess(MODULE),
    [tab, setTab] = useState('events'),
    [board, setBoard] = useState(null),
    [invites, setInvites] = useState([]),
    [history, setHistory] = useState({}),
    [dates, setDates] = useState(() => ({
      from: dateInput(Date.now()),
      to: dateInput(Date.now() + 60 * DAY)
    })),
    [filters, setFilters] = useState({ eventId: '', status: '', recitation: '', query: '' }),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    ticket = useRef(0);
  async function load() {
    const mine = ++ticket.current,
      // A day either side covers Sydney's offset; the list below trims to the chosen dates.
      from = new Date(Date.parse(dates.from) - DAY).toISOString(),
      to = new Date(Date.parse(dates.to) + 2 * DAY).toISOString(),
      [next, links] = await Promise.all([
        recitersApi('/admin/board?' + new URLSearchParams({ from, to })),
        recitersApi('/admin/invites')
      ]);
    if (mine !== ticket.current) return;
    const inRange = next.events.filter((event) => {
        const day = dateInput(event.startAt);
        return day >= dates.from && day <= dates.to;
      }),
      ids = new Set(inRange.map((event) => event.id));
    setBoard({ events: inRange, eois: next.eois.filter((eoi) => ids.has(eoi.eventId)) });
    setInvites(links.items);
  }
  async function run(action) {
    setBusy(true);
    setError('');
    try {
      await action();
      return true;
    } catch (problem) {
      setError(problem.message);
      return false;
    } finally {
      setBusy(false);
    }
  }
  const act = (path, body) =>
    run(async () => {
      await recitersApi(path, body);
      await load();
    });
  useEffect(() => {
    window.mwaPageReady?.();
  }, []);
  useEffect(() => {
    setBoard(null);
    if (allowed && dates.from && dates.to >= dates.from) run(load);
    return () => {
      ticket.current++;
    };
  }, [allowed, session.user?.uid, dates.from, dates.to]);
  // Past recitations are only a help: the board works without them.
  const keys = [...new Set((board?.eois || []).map((eoi) => eoi.key))].sort().slice(0, 500),
    people = keys.join();
  useEffect(() => {
    if (!allowed || !people) return undefined;
    let live = true;
    recitersApi('/admin/history', { keys })
      .then((found) => live && setHistory(found.items))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [allowed, session.user?.uid, people]);
  const save = (kind) =>
    run(async () => {
      const shown = visible(board, filters),
        [files, { download, workbook }] = await Promise.all([
          import('./reciters-exports.mjs'),
          import('./niaz-client.js')
        ]),
        name = `MWA-Reciters-${dates.from}-to-${dates.to}.${kind}`;
      if (kind === 'xlsx') {
        const rows = files.excelRows(shown.events, shown.eois);
        if (!rows.length) throw Error('There are no reciters to export.');
        return download(await workbook({ Reciters: rows }), name);
      }
      if (!files.pdfEvents(shown.events, board.eois).length)
        throw Error('No approved reciters to list yet.');
      return download(await files.pdfList(shown.events, board.eois), name);
    });
  const set = (key) => (e) => setFilters({ ...filters, [key]: e.target.value }),
    events = useMemo(() => board?.events || [], [board]);
  if (!allowed)
    return (
      <section className="niaz-page niaz-admin">
        <AdminBackButton />
        <p className="niaz-message" role="alert">
          Speakers & Reciters access is not assigned to your account.
        </p>
      </section>
    );
  return (
    <section
      className="registrations-page niaz-page niaz-admin reciters-page"
      aria-labelledby="reciters-admin-title"
    >
      <AdminBackButton />
      <div className="eyebrow">MWA · ADMINISTRATION</div>
      <h1 id="reciters-admin-title">
        <MicVocal size={34} aria-hidden="true" /> Reciters
      </h1>
      <nav className="niaz-tabs reciter-tabs" aria-label="Reciters views">
        {TABS.map(([id, text, Icon]) => (
          <button key={id} type="button" aria-pressed={tab === id} onClick={() => setTab(id)}>
            <Icon size={17} aria-hidden="true" />
            {text}
          </button>
        ))}
      </nav>
      <div className="niaz-filters reciter-filters">
        <label>
          From
          <input
            type="date"
            value={dates.from}
            onChange={(e) => setDates({ ...dates, from: e.target.value })}
          />
        </label>
        <label>
          To
          <input
            type="date"
            min={dates.from}
            value={dates.to}
            onChange={(e) => setDates({ ...dates, to: e.target.value })}
          />
        </label>
        {tab !== 'invitations' && (
          <>
            <label>
              Event
              <select value={filters.eventId} onChange={set('eventId')}>
                <option value="">All events</option>
                {events.map((event) => (
                  <option key={event.id} value={event.id}>
                    {event.title}, {eventWhen(event.startAt)}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Status
              <select value={filters.status} onChange={set('status')}>
                <option value="">All statuses</option>
                {Object.entries(STATUS_LABELS).map(([value, text]) => (
                  <option key={value} value={value}>
                    {text}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Recitation
              <select value={filters.recitation} onChange={set('recitation')}>
                <option value="">All recitations</option>
                {RECITATIONS.map((item) => (
                  <option key={item}>{item}</option>
                ))}
              </select>
            </label>
            <label>
              Name or mobile
              <input type="search" value={filters.query} onChange={set('query')} />
            </label>
          </>
        )}
      </div>
      {error && (
        <p className="niaz-message niaz-error" role="alert">
          {error}
        </p>
      )}
      {!board ? (
        busy && <p role="status">Loading…</p>
      ) : tab === 'invitations' ? (
        <Invitations events={events} invites={invites} busy={busy} act={act} />
      ) : (
        <>
          <div className="registration-actions">
            <button
              className="btn alt"
              type="button"
              disabled={busy}
              title="Approved reciters only, without mobile numbers"
              onClick={() => save('pdf')}
            >
              PDF list
            </button>
            <button
              className="btn alt"
              type="button"
              disabled={busy}
              title="Everyone shown here, with mobile numbers"
              onClick={() => save('xlsx')}
            >
              Excel
            </button>
          </div>
          <Board
            board={board}
            tab={tab}
            filters={filters}
            busy={busy}
            act={act}
            history={history}
          />
        </>
      )}
    </section>
  );
}
