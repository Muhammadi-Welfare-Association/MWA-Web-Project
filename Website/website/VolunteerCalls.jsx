import React, { useEffect, useRef, useState } from 'react';
import { eventWhen, mobileText } from './reciters-model.mjs';
import { AgeFields, GroupLabel, JobPicker, NO_GUARDIAN } from './VolunteerJobs.jsx';
import {
  ACTIVITY,
  GROUPS,
  blankCall,
  blankJob,
  callForm,
  callLinks,
  callProblem,
  countText,
  jobHours,
  otherGroup,
  placeWhen,
  ringText
} from './volunteers-view.mjs';

const STATUS = { open: 'Open', closed: 'Closed', cancelled: 'Cancelled' };
const statusText = (call, open) =>
  call.status === 'open' && !open ? 'Sign-ups ended' : STATUS[call.status];

export function CallList({ items, onOpen }) {
  const row = (call) => (
    <button
      key={call.id}
      type="button"
      className="volunteer-call-row"
      onClick={() => onOpen(call.id)}
    >
      <GroupLabel group={call.group} />
      <span>
        <strong>{call.title}</strong>
        <small>
          {call.startAt ? eventWhen(call.startAt) : 'Event no longer on the calendar'}
          {call.places.length > 1 && `, and ${call.places.length - 1} more`}
        </small>
        {!call.past && call.status !== 'cancelled' && (
          <small>
            {call.people} signed up
            {call.unsure > 0 && `, ${call.unsure} not confirmed`}
            {call.short > 0 && `, ${call.short} job${call.short === 1 ? '' : 's'} still short`}
          </small>
        )}
        <small>{call.leads.length ? 'Lead: ' + call.leads.join(', ') : 'No Lead'}</small>
      </span>
      <span className="niaz-badge">{call.past ? 'Past' : statusText(call, call.open)}</span>
    </button>
  );
  const past = items.filter((call) => call.past),
    current = items.filter((call) => !call.past);
  return (
    <>
      {!current.length && <p className="niaz-empty">No current volunteer calls.</p>}
      {current.map(row)}
      {past.length > 0 && (
        <details>
          <summary>Past calls ({past.length})</summary>
          {past.map(row)}
        </details>
      )}
    </>
  );
}
function EventPicker({ events, chosen, saved, onChange }) {
  const [query, setQuery] = useState(''),
    text = query.trim().toLowerCase(),
    // An event already on the call stays listed even once it has passed.
    known = [...saved.filter((row) => !events.some((event) => event.id === row.id)), ...events],
    matches = known.filter(
      (event) =>
        chosen.includes(event.id) ||
        !text ||
        (event.title + ' ' + eventWhen(event.startAt)).toLowerCase().includes(text)
    ),
    shown = [
      ...matches.filter((event) => chosen.includes(event.id)),
      ...matches.filter((event) => !chosen.includes(event.id)).slice(0, 40)
    ];
  return (
    <fieldset className="reciter-picker">
      <legend>Events ({chosen.length} chosen)</legend>
      <label>
        Search events
        <input
          type="search"
          placeholder="Title, day or month"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </label>
      <div className="volunteer-events">
        {!shown.length && <p className="niaz-hint">No upcoming MWA programmes match.</p>}
        {shown.map((event) => (
          <label key={event.id} className="registration-check">
            <input
              type="checkbox"
              checked={chosen.includes(event.id)}
              onChange={(e) => onChange(event.id, e.target.checked)}
            />
            <span>
              <strong>{event.title}</strong>
              <br />
              <small>{[placeWhen(event), event.venueName].filter(Boolean).join(' · ')}</small>
            </span>
          </label>
        ))}
        {matches.length > shown.length && (
          <p className="niaz-hint">Search to see {matches.length - shown.length} more.</p>
        )}
      </div>
    </fieldset>
  );
}
/** New call, edit, or a copy with the other label. */
export function CallForm({ initial, saved = [], options, busy, all, onSave, onClose }) {
  const [form, setForm] = useState(initial),
    set = (key) => (e) => setForm({ ...form, [key]: e.target.value }),
    isEvent = form.kind === 'event',
    events = [...saved, ...options.events],
    chosen = form.eventIds.map(
      (id) => events.find((event) => event.id === id) || { id, title: 'Event' }
    ),
    setJob = (index, change) =>
      setForm({
        ...form,
        jobs: form.jobs.map((job, i) => (i === index ? { ...job, ...change } : job))
      }),
    problem = callProblem(form);
  function toggleEvent(id, on) {
    const eventIds = on ? [...form.eventIds, id] : form.eventIds.filter((item) => item !== id),
      // Jobs with no event yet belong to the first one chosen.
      jobs = form.jobs.map((job) =>
        eventIds.includes(job.at) ? job : { ...job, at: eventIds[0] || '' }
      );
    setForm({ ...form, eventIds, jobs });
  }
  function toggleKind(kind) {
    setForm({
      ...form,
      kind,
      jobs: form.jobs.map((job) => ({
        ...job,
        at: kind === 'activity' ? ACTIVITY : form.eventIds[0] || ''
      }))
    });
  }
  const copyJobs = () => {
    const first = form.jobs.filter((job) => job.at === form.eventIds[0]);
    setForm({
      ...form,
      jobs: [
        ...form.jobs,
        ...form.eventIds
          .slice(1)
          .flatMap((at) =>
            first
              .filter((job) => !form.jobs.some((row) => row.at === at && row.name === job.name))
              .map(({ id: _, ...job }) => ({ ...job, at }))
          )
      ]
    });
  };
  return (
    <form
      className="niaz-panel"
      onSubmit={(e) => {
        e.preventDefault();
        if (!problem) onSave(form);
      }}
    >
      <h3>{form.id ? 'Edit call' : 'New volunteer call'}</h3>
      {form.id && (
        <p className="niaz-hint">
          If you change a date, time or place, people signed up are told about 15 minutes later.
        </p>
      )}
      <div className="volunteer-choices">
        {!form.id && (
          <fieldset className="reciter-picker">
            <legend>What is it for?</legend>
            <div className="reciter-options">
              {[
                ['event', 'Event'],
                ['activity', 'Activity']
              ].map(([value, text]) => (
                <label key={value} className="reciter-option">
                  <input
                    type="radio"
                    name="call-kind"
                    checked={form.kind === value}
                    onChange={() => toggleKind(value)}
                  />
                  <span>{text}</span>
                </label>
              ))}
            </div>
          </fieldset>
        )}
        <fieldset className="reciter-picker">
          <legend>Who is it for?</legend>
          <div className="reciter-options">
            {Object.entries(GROUPS).map(([value, text]) => (
              <label key={value} className="reciter-option">
                <input
                  type="radio"
                  name="call-group"
                  checked={form.group === value}
                  onChange={() => setForm({ ...form, group: value })}
                />
                <span>{text}</span>
              </label>
            ))}
          </div>
        </fieldset>
      </div>
      <p className="niaz-hint">
        Ladies and gents have separate calls. You can copy a call to make the other one.
      </p>
      {isEvent && (
        <EventPicker
          events={options.events}
          chosen={form.eventIds}
          saved={saved}
          onChange={toggleEvent}
        />
      )}
      <label>
        Title{isEvent && ' (optional: the event’s title is used if this is empty)'}
        <input
          maxLength={120}
          placeholder={isEvent ? '' : 'Clean the shed'}
          value={form.title}
          onChange={set('title')}
        />
      </label>
      {!isEvent && (
        <div className="volunteer-edit-grid">
          <label>
            Date
            <input type="date" value={form.date} onChange={set('date')} />
          </label>
          <label>
            Start
            <input type="time" value={form.from} onChange={set('from')} />
          </label>
          <label>
            Finish (optional)
            <input type="time" value={form.to} onChange={set('to')} />
          </label>
          <label className="is-wide">
            Place
            <input maxLength={200} value={form.place} onChange={set('place')} />
          </label>
          <label className="is-wide">
            What to bring (optional)
            <input maxLength={300} value={form.bring} onChange={set('bring')} />
          </label>
        </div>
      )}
      <label>
        Message (optional)
        <textarea maxLength={1000} value={form.note} onChange={set('note')} />
      </label>
      <h4>Jobs</h4>
      <p className="niaz-message">
        Please don’t add jobs looking after children. MWA arranges those separately with people who
        have already been checked.
      </p>
      {form.jobs.map((job, index) => (
        <div
          key={job.id || index}
          className="volunteer-edit-job"
          role="group"
          aria-label={'Job ' + (index + 1)}
        >
          <div className="volunteer-edit-grid">
            <label className="is-wide">
              Job
              <input
                maxLength={80}
                placeholder="Setting up, parking, serving Niaz"
                value={job.name}
                onChange={(e) => setJob(index, { name: e.target.value })}
              />
            </label>
            {isEvent && chosen.length > 1 && (
              <label className="is-wide">
                Event
                <select value={job.at} onChange={(e) => setJob(index, { at: e.target.value })}>
                  {chosen.map((event) => (
                    <option key={event.id} value={event.id}>
                      {event.title}
                      {event.startAt && ', ' + eventWhen(event.startAt)}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <label>
              People needed
              <input
                type="number"
                min="1"
                max="200"
                value={job.needed}
                onChange={(e) =>
                  setJob(index, {
                    needed: Math.max(1, Math.min(200, Number.parseInt(e.target.value, 10) || 1))
                  })
                }
              />
            </label>
            <label>
              Start (optional)
              <input
                type="time"
                value={job.from}
                onChange={(e) => setJob(index, { from: e.target.value })}
              />
            </label>
            <label>
              Finish (optional)
              <input
                type="time"
                value={job.to}
                onChange={(e) => setJob(index, { to: e.target.value })}
              />
            </label>
            <label className="is-wide">
              Note (optional)
              <input
                maxLength={200}
                value={job.note}
                onChange={(e) => setJob(index, { note: e.target.value })}
              />
            </label>
          </div>
          <label className="registration-check">
            <input
              type="checkbox"
              checked={job.minors}
              onChange={(e) => setJob(index, { minors: e.target.checked })}
            />
            <span>Under-18s can do this job</span>
          </label>
          {form.jobs.length > 1 && (
            <button
              type="button"
              className="btn alt"
              onClick={() => setForm({ ...form, jobs: form.jobs.filter((_, i) => i !== index) })}
            >
              Remove job
            </button>
          )}
        </div>
      ))}
      <div className="registration-actions">
        <button
          type="button"
          className="btn alt"
          onClick={() =>
            setForm({
              ...form,
              jobs: [
                ...form.jobs,
                blankJob(isEvent ? form.jobs.at(-1)?.at || form.eventIds[0] || '' : ACTIVITY)
              ]
            })
          }
        >
          Add a job
        </button>
        {isEvent && chosen.length > 1 && (
          <button type="button" className="btn alt" onClick={copyJobs}>
            Copy the first event’s jobs to the others
          </button>
        )}
      </div>
      <div className="volunteer-edit-grid">
        <label>
          Sign-ups close (optional)
          <input type="date" value={form.closesDate} onChange={set('closesDate')} />
        </label>
        <label>
          At
          <input type="time" value={form.closesTime} onChange={set('closesTime')} />
        </label>
      </div>
      <p className="niaz-hint">If you leave this empty, sign-ups stay open until the start.</p>
      {(all || options.leads.length > 1) && (
        <fieldset className="reciter-picker">
          <legend>Volunteer Leads for this call</legend>
          {!options.leads.length && (
            <p className="niaz-hint">
              No Volunteer Leads yet. Coordinators can run this call, and can add a Lead later.
            </p>
          )}
          <div className="reciter-options">
            {options.leads.map((lead) => (
              <label key={lead.personId} className="reciter-option">
                <input
                  type="checkbox"
                  disabled={lead.personId === options.me}
                  checked={form.leads.includes(lead.personId)}
                  onChange={(e) =>
                    setForm({
                      ...form,
                      leads: e.target.checked
                        ? [...form.leads, lead.personId]
                        : form.leads.filter((id) => id !== lead.personId)
                    })
                  }
                />
                <span>{lead.personId === options.me ? lead.name + ' (you)' : lead.name}</span>
              </label>
            ))}
          </div>
        </fieldset>
      )}
      {problem && <p className="niaz-hint">{problem}</p>}
      <div className="registration-actions">
        <button className="btn" disabled={busy || !!problem}>
          {busy ? 'Saving…' : form.id ? 'Save changes' : 'Create call'}
        </button>
        <button type="button" className="btn alt" onClick={onClose}>
          Cancel
        </button>
      </div>
    </form>
  );
}
/** Every change to a person asks whether they should be told. */
function TellButtons({ busy, disabled, yes, no, onChoose, onClose, back = 'Go back' }) {
  return (
    <div className="registration-actions">
      <button
        type="button"
        className="btn"
        disabled={busy || disabled}
        onClick={() => onChoose(true)}
      >
        {yes}
      </button>
      <button
        type="button"
        className="btn alt"
        disabled={busy || disabled}
        onClick={() => onChoose(false)}
      >
        {no}
      </button>
      <button type="button" className="btn alt" onClick={onClose}>
        {back}
      </button>
    </div>
  );
}
const guardianReady = (age, guardian) =>
  age !== 'under18' || (guardian.name.trim() && guardian.mobile.trim());
function AddPerson({ call, busy, act, onClose }) {
  const [form, setForm] = useState({ name: '', mobile: '', email: '' }),
    [age, setAge] = useState(''),
    [guardian, setGuardian] = useState(NO_GUARDIAN),
    [jobs, setJobs] = useState([]),
    field = (key) => ({
      value: form[key],
      onChange: (e) => setForm({ ...form, [key]: e.target.value })
    }),
    ready =
      form.name.trim() && form.mobile.trim() && age && jobs.length && guardianReady(age, guardian);
  return (
    <div className="niaz-panel" role="group" aria-label="Add a person">
      <h4>Add a person</h4>
      <p className="niaz-hint">For someone who told you by phone or WhatsApp.</p>
      <div className="reciter-names">
        <label>
          Full name
          <input maxLength={160} {...field('name')} />
        </label>
        <label>
          Mobile
          <input type="tel" {...field('mobile')} />
        </label>
        <label>
          Email (optional)
          <input type="email" maxLength={254} {...field('email')} />
        </label>
      </div>
      <AgeFields
        own={false}
        age={age}
        guardian={guardian}
        onAge={(value) => {
          setAge(value);
          if (value === 'under18')
            setJobs(jobs.filter((id) => call.jobs.find((job) => job.id === id)?.minors));
        }}
        onGuardian={setGuardian}
      />
      <JobPicker lead call={call} chosen={jobs} onChange={setJobs} minor={age === 'under18'} />
      <TellButtons
        busy={busy}
        disabled={!ready}
        yes="Add and tell them"
        no="Add without telling them"
        back="Cancel"
        onClose={onClose}
        onChoose={async (tell) => {
          if (
            await act('/add', {
              ...form,
              age,
              jobs,
              tell,
              ...(age === 'under18' ? { guardian } : {})
            })
          )
            onClose();
        }}
      />
    </div>
  );
}
export function PersonRow({ person, call, busy, act }) {
  const [mode, setMode] = useState(''),
    [jobs, setJobs] = useState(person.jobs),
    [age, setAge] = useState(person.minor ? 'under18' : 'adult'),
    [guardian, setGuardian] = useState(person.guardian || NO_GUARDIAN),
    base = { signupId: person.id, revision: person.revision },
    unsure = person.unsure?.length > 0,
    ring = ringText(person.about),
    allowed = age !== 'under18' || jobs.every((id) => call.jobs.find((j) => j.id === id)?.minors);
  function start(next) {
    setJobs(person.jobs);
    setAge(person.minor ? 'under18' : 'adult');
    setGuardian(person.guardian || NO_GUARDIAN);
    setMode(next);
  }
  return (
    <li className="reciter-row">
      <div className="reciter-row-main">
        <div>
          <strong>{person.name}</strong>
          {person.minor && <span className="niaz-badge volunteer-young">Under 18</span>}
          {unsure && <span className="niaz-badge volunteer-unsure">Not confirmed</span>}
          {person.noEmail && <span className="niaz-badge">No email</span>}
          <a className="reciter-mobile" href={'tel:' + person.mobile}>
            {mobileText(person.mobile)}
          </a>
          {person.guardian && (
            <small>
              Parent or guardian: {person.guardian.name},{' '}
              <a href={'tel:' + person.guardian.mobile}>{mobileText(person.guardian.mobile)}</a>
            </small>
          )}
          {person.callThem && (
            <small className="volunteer-ring">
              Please call{ring && ' ' + ring}: our message may not have reached them.
            </small>
          )}
          {person.callParent && (
            <small className="volunteer-ring">
              Please call their parent or guardian: our message may not have reached them.
            </small>
          )}
          {person.waiting && <small>A message goes to them in a few minutes.</small>}
        </div>
        {!mode && call.status !== 'cancelled' && (
          <div className="registration-actions">
            {unsure && (
              <button
                type="button"
                className="btn alt"
                disabled={busy}
                onClick={() => act('/confirm', base)}
              >
                They can still come
              </button>
            )}
            <button type="button" className="btn alt" onClick={() => start('change')}>
              Change
            </button>
            <button type="button" className="btn alt" onClick={() => start('remove')}>
              Remove
            </button>
          </div>
        )}
      </div>
      {mode === 'remove' && (
        <div className="niaz-message">
          <p>Take {person.name} off all their jobs on this call?</p>
          <TellButtons
            busy={busy}
            yes="Remove and tell them"
            no="Remove without telling them"
            back="Keep"
            onClose={() => setMode('')}
            onChoose={(tell) => act('/remove', { ...base, tell })}
          />
        </div>
      )}
      {mode === 'change' && (
        <div className="niaz-message">
          <AgeFields
            own={false}
            age={age}
            guardian={guardian}
            onAge={setAge}
            onGuardian={setGuardian}
          />
          <JobPicker
            lead
            call={call}
            chosen={jobs}
            onChange={setJobs}
            held={person.jobs}
            // An adult job already chosen can still be unticked after correcting the age.
            minor={age === 'under18' && allowed}
          />
          {!allowed && (
            <p className="niaz-hint">Untick the jobs that are only for people aged 18 or over.</p>
          )}
          <TellButtons
            busy={busy}
            disabled={!jobs.length || !allowed || !guardianReady(age, guardian)}
            yes="Save and tell them"
            no="Save without telling them"
            onClose={() => setMode('')}
            onChoose={async (tell) => {
              if (
                await act('/person', {
                  ...base,
                  jobs,
                  age,
                  tell,
                  ...(age === 'under18' ? { guardian } : {})
                })
              )
                setMode('');
            }}
          />
        </div>
      )}
    </li>
  );
}
export function CallDetail({ call, busy, act, onEdit, onCopy, onBack }) {
  const [adding, setAdding] = useState(false),
    [cancelling, setCancelling] = useState(false),
    [copied, setCopied] = useState(''),
    links = callLinks(location.origin, call),
    going = call.people.filter((person) => person.status === 'in'),
    gone = call.people.filter((person) => person.status !== 'in'),
    unsure = going.filter((person) => person.unsure?.length).length,
    status = (value) =>
      act('/status', { revision: call.revision, status: value }).then(
        (done) => done && setCancelling(false)
      );
  return (
    <>
      <button type="button" className="btn alt niaz-back-link" onClick={onBack}>
        All calls
      </button>
      <section className="niaz-panel" aria-label={call.title}>
        <GroupLabel group={call.group} />
        <div className="niaz-record-heading">
          <h3>{call.title}</h3>
          <span className="niaz-badge">
            {statusText(
              call,
              call.jobs.some((job) => job.open)
            )}
          </span>
        </div>
        {call.places.map((place) => (
          <p key={place.id}>
            {call.kind === 'event' && <strong>{place.title}: </strong>}
            {[placeWhen(place), place.venueName].filter(Boolean).join(' · ')}
            {!place.live && ' · Not going ahead, so it takes no sign-ups'}
          </p>
        ))}
        {call.activity?.bring && <p>Please bring: {call.activity.bring}</p>}
        {call.note && <p className="reciter-note">{call.note}</p>}
        {call.closesAt && <p>Sign-ups close {eventWhen(call.closesAt)}.</p>}
        <p>
          {call.leads.length
            ? 'Volunteer Lead: ' + call.leads.map((lead) => lead.name).join(', ')
            : 'No Volunteer Lead: Coordinators run this call.'}
        </p>
        {call.status === 'open' && (
          <>
            <p className="volunteer-link">{links.url}</p>
            <div className="registration-actions">
              <button
                type="button"
                className="btn"
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(links.url);
                    setCopied('Link copied.');
                  } catch {
                    setCopied('Copy the link shown above.');
                  }
                }}
              >
                Copy link
              </button>
              <a className="btn alt" href={links.whatsapp} target="_blank" rel="noreferrer">
                Share on WhatsApp
              </a>
            </div>
            <p className="niaz-hint" role="status">
              {copied || `Share this in the ${GROUPS[call.group].toLowerCase()}’ group only.`}
            </p>
          </>
        )}
        <div className="registration-actions">
          {call.status !== 'cancelled' && (
            <>
              <button type="button" className="btn alt" disabled={busy} onClick={onEdit}>
                Edit
              </button>
              <button
                type="button"
                className="btn alt"
                disabled={busy}
                onClick={() => status(call.status === 'open' ? 'closed' : 'open')}
              >
                {call.status === 'open' ? 'Close sign-ups' : 'Reopen sign-ups'}
              </button>
            </>
          )}
          <button type="button" className="btn alt" disabled={busy} onClick={onCopy}>
            Copy to a {GROUPS[otherGroup(call.group)].toLowerCase()}’ call
          </button>
          {call.status !== 'cancelled' && !cancelling && (
            <button type="button" className="btn alt" onClick={() => setCancelling(true)}>
              Cancel call
            </button>
          )}
        </div>
        {cancelling && (
          <div className="niaz-message">
            <p>
              Cancelling cannot be undone.{' '}
              {going.length > 0 &&
                `The ${going.length} ${going.length === 1 ? 'person' : 'people'} signed up will be told. Your list shows anyone you need to call.`}
            </p>
            <div className="registration-actions">
              <button
                type="button"
                className="btn"
                disabled={busy}
                onClick={() => status('cancelled')}
              >
                Cancel this call
              </button>
              <button type="button" className="btn alt" onClick={() => setCancelling(false)}>
                Keep it
              </button>
            </div>
          </div>
        )}
      </section>
      <div className="niaz-section-heading">
        <h3>
          {going.length} {going.length === 1 ? 'person' : 'people'} signed up
          {unsure > 0 && `, ${unsure} not confirmed`}
        </h3>
        {call.status !== 'cancelled' && !adding && (
          <button type="button" className="btn" onClick={() => setAdding(true)}>
            Add a person
          </button>
        )}
      </div>
      {adding && <AddPerson call={call} busy={busy} act={act} onClose={() => setAdding(false)} />}
      {call.jobs.map((job) => {
        const place = call.places.find((row) => row.id === job.at),
          people = going.filter((person) => person.jobs.includes(job.id)),
          short = job.needed - job.signed;
        return (
          <section key={job.id} className="niaz-panel" aria-label={job.name}>
            <div className="niaz-record-heading">
              <h4>{job.name}</h4>
              <span className="niaz-badge">
                {short > 0 ? `${short} more needed` : 'Enough people'}
              </span>
            </div>
            <p className="niaz-hint">
              {[
                call.places.length > 1 && place.title,
                jobHours(job, place),
                job.note,
                countText(job),
                job.minors && 'Under-18s can do this'
              ]
                .filter(Boolean)
                .join(' · ')}
            </p>
            {people.length > 0 && (
              <ul className="reciter-rows">
                {people.map((person) => (
                  <PersonRow
                    key={person.id + person.revision}
                    person={person}
                    call={call}
                    busy={busy}
                    act={act}
                  />
                ))}
              </ul>
            )}
          </section>
        );
      })}
      {gone.length > 0 && (
        <details>
          <summary>No longer on the list ({gone.length})</summary>
          <ul className="reciter-rows">
            {gone.map((person) => (
              <li key={person.id} className="reciter-row">
                <strong>{person.name}</strong>
                <a className="reciter-mobile" href={'tel:' + person.mobile}>
                  {mobileText(person.mobile)}
                </a>
                <small>
                  {person.status === 'out' ? 'Can’t make it' : 'Removed'},{' '}
                  {eventWhen(person.updatedAt)}
                </small>
                {person.callThem && person.status === 'removed' && (
                  <small className="volunteer-ring">
                    Please call: our message about this may not have reached them.
                  </small>
                )}
              </li>
            ))}
          </ul>
        </details>
      )}
    </>
  );
}
/** `api(path, body)` reaches a Lead's own calls through My MWA, or every call for a Coordinator. */
export default function VolunteerCalls({ api, all = false }) {
  const [items, setItems] = useState(null),
    [options, setOptions] = useState(null),
    [call, setCall] = useState(null),
    [form, setForm] = useState(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    top = useRef(null),
    live = useRef(true);
  async function run(work) {
    setBusy(true);
    setError('');
    try {
      await work();
      return true;
    } catch (problem) {
      if (live.current) setError(problem.message || 'This could not be completed.');
      return false;
    } finally {
      if (live.current) setBusy(false);
    }
  }
  const load = () =>
      run(async () => {
        const found = await api('/calls');
        if (live.current) setItems(found.items);
      }),
    show = (id) => run(async () => setCall(await api('/call?id=' + encodeURIComponent(id)))),
    act = (path, body) => run(async () => setCall(await api(path, { id: call.id, ...body }))),
    // The latest events and Leads, so nothing already past can be chosen.
    edit = (make) =>
      run(async () => {
        const next = await api('/start');
        setOptions(next);
        setForm(make(next));
      });
  useEffect(() => {
    live.current = true;
    load();
    return () => {
      live.current = false;
    };
  }, [api]);
  const screen = form ? 'form' : call?.id || 'list';
  useEffect(() => {
    if (screen !== 'list') top.current?.scrollIntoView?.({ block: 'start' });
  }, [screen]);
  return (
    <div ref={top} className="volunteer-calls">
      {error && (
        <p className="niaz-message niaz-error" role="alert">
          {error}
        </p>
      )}
      {form ? (
        <CallForm
          initial={form}
          saved={(form.id && call?.places.filter((p) => p.id !== ACTIVITY && p.startAt)) || []}
          options={options}
          busy={busy}
          all={all}
          onClose={() => setForm(null)}
          onSave={(value) =>
            run(async () => {
              setCall(await api('/save', value));
              setForm(null);
            })
          }
        />
      ) : call ? (
        <CallDetail
          call={call}
          busy={busy}
          act={act}
          onEdit={() => edit(() => callForm(call))}
          onCopy={() => edit((next) => copyFor(call, next))}
          onBack={() => {
            setCall(null);
            load();
          }}
        />
      ) : (
        <>
          <div className="registration-actions">
            <button
              type="button"
              className="btn"
              disabled={busy}
              onClick={() => edit((next) => blankCall(next.me))}
            >
              New volunteer call
            </button>
            <button type="button" className="btn alt" disabled={busy} onClick={load}>
              Refresh
            </button>
          </div>
          {!items ? (
            busy && <p role="status">Loading…</p>
          ) : (
            <CallList items={items} onOpen={show} />
          )}
        </>
      )}
    </div>
  );
}
/** A copy keeps only events that are still to come and people who are still Leads. */
export function copyFor(call, options) {
  const copy = callForm(call, true),
    eventIds = copy.eventIds.filter((id) => options.events.some((event) => event.id === id)),
    jobs = copy.jobs.filter((job) => job.at === ACTIVITY || eventIds.includes(job.at)),
    leads = copy.leads.filter((id) => options.leads.some((lead) => lead.personId === id));
  return {
    ...copy,
    eventIds,
    jobs: jobs.length ? jobs : copy.jobs.map((job) => ({ ...job, at: '' })),
    leads: options.me && !leads.includes(options.me) ? [options.me, ...leads] : leads
  };
}
