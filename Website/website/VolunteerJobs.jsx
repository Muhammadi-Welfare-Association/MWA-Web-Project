import React, { useEffect, useState } from 'react';
import { GROUPS, countText, jobHours, overlaps, placeWhen } from './volunteers-view.mjs';
import './registrations.css';
import './niaz.css';
import './reciters.css';
import './volunteers.css';

/** Who the call is for. It is always the first thing on a call. */
export const GroupLabel = ({ group }) => (
  <span className={'volunteer-group is-' + group}>{GROUPS[group]}</span>
);
/** Jobs under each event. `held` are jobs this person already has. */
export function JobPicker({ call, chosen, onChange, minor = false, held = [], lead = false }) {
  const clash = overlaps(call, chosen);
  return (
    <>
      {call.places.map((place) => {
        const jobs = call.jobs.filter((job) => job.at === place.id);
        if (!jobs.length) return null;
        return (
          <fieldset key={place.id} className="volunteer-place">
            <legend>{place.title}</legend>
            <p className="niaz-hint">
              {[placeWhen(place), place.venueName].filter(Boolean).join(' · ')}
              {place.cancelled && ' · Not going ahead'}
            </p>
            {jobs.map((job) => {
              const mine = held.includes(job.id),
                adults = minor && !job.minors,
                off = adults || (!lead && (mine ? !!job.started : !job.open)),
                hours = jobHours(job, place),
                short = job.needed - job.signed;
              return (
                <label
                  key={job.id}
                  className={
                    'registration-check volunteer-job' +
                    (chosen.includes(job.id) ? ' is-chosen' : '') +
                    (off ? ' is-off' : '')
                  }
                >
                  <input
                    type="checkbox"
                    disabled={off}
                    checked={chosen.includes(job.id)}
                    onChange={(e) =>
                      onChange(
                        e.target.checked
                          ? [...chosen, job.id]
                          : chosen.filter((id) => id !== job.id)
                      )
                    }
                  />
                  <span>
                    <strong>{job.name}</strong>
                    {hours && <small>{hours}</small>}
                    {job.note && <small>{job.note}</small>}
                    <small>{countText(job)}</small>
                    {adults ? (
                      <small>18 or over only</small>
                    ) : (
                      job.minors && <small>Under-18s welcome</small>
                    )}
                    {!adults && off && <small>{job.started ? 'Started' : 'Closed'}</small>}
                  </span>
                  {!off && short > 0 && (
                    <span className="niaz-badge volunteer-short">{short} more needed</span>
                  )}
                </label>
              );
            })}
          </fieldset>
        );
      })}
      {clash.length > 0 && (
        <div className="niaz-message" role="status">
          {clash.map(([a, b]) => (
            <p key={a + b}>
              {a} and {b} are at the same time.
            </p>
          ))}
        </div>
      )}
    </>
  );
}
/** Who else is helping, for people who have signed up. Never a full name or a mobile. */
export function Others({ call, others }) {
  if (!others.length) return <p>Nobody else has signed up yet.</p>;
  return (
    <ul className="volunteer-others">
      {call.jobs.map((job) => {
        const names = others.filter((row) => row.jobs.includes(job.id)).map((row) => row.name);
        return (
          names.length > 0 && (
            <li key={job.id}>
              <strong>{job.name}:</strong> {names.join(', ')}
            </li>
          )
        );
      })}
    </ul>
  );
}
/** Asked after a date or time changes. Nothing is answered until a button is pressed (#482). */
function StillComing({ call, busy, onAnswer, onChange }) {
  const [sure, setSure] = useState(false),
    asked = call.jobs.filter((job) => call.ask.jobs.includes(job.id)),
    keep = call.own.filter((id) => !call.ask.jobs.includes(id));
  return (
    <div className="niaz-message volunteer-ask" role="group" aria-label="Can you still come?">
      <h3>Can you still come?</h3>
      <p>These details have changed since you signed up:</p>
      <ul className="volunteer-mine">
        {asked.map((job) => {
          const place = call.places.find((row) => row.id === job.at);
          return (
            <li key={job.id}>
              <strong>{job.name}</strong>
              <span>
                {place.title}, {placeWhen(place)}
                {place.venueName ? ' · ' + place.venueName : ''}
              </span>
              {job.startAt && <span>Job time: {jobHours(job, place)}</span>}
            </li>
          );
        })}
      </ul>
      {sure ? (
        <>
          <p>
            Come off the list for {asked.length === 1 ? 'this job' : 'these jobs'}? The Volunteer
            Lead will be told.
          </p>
          <div className="registration-actions">
            <button type="button" className="btn" disabled={busy} onClick={() => onChange(keep)}>
              {busy ? 'Saving…' : 'Yes, I can’t make it'}
            </button>
            <button type="button" className="btn alt" onClick={() => setSure(false)}>
              Go back
            </button>
          </div>
        </>
      ) : (
        <div className="registration-actions">
          <button
            type="button"
            className="btn"
            disabled={busy}
            onClick={() => onAnswer(call.ask.key)}
          >
            {busy ? 'Saving…' : 'I can still come'}
          </button>
          <button type="button" className="btn alt" onClick={() => setSure(true)}>
            Can’t make it
          </button>
        </div>
      )}
    </div>
  );
}
/** Someone's own sign-up: from their private link, their parent's link, or My MWA. */
export function MyJobs({ call, busy, onChange, onAnswer, heading: Heading = 'h2' }) {
  const [edit, setEdit] = useState(null),
    [leaving, setLeaving] = useState(false),
    { own, parent } = call,
    mine = call.jobs.filter((job) => own.includes(job.id)),
    asking = call.ask?.jobs.length > 0,
    canLeave = mine.length > 0 && mine.every((job) => !job.started);
  useEffect(() => {
    setEdit(null);
    setLeaving(false);
  }, [call]);
  const status = call.cancelled
    ? 'This volunteer call has been cancelled.'
    : call.removed
      ? 'You are not on this list. If you think this is a mistake, please contact the Volunteer Lead.'
      : !own.length
        ? parent
          ? `${call.name} is not on this list.`
          : 'You are not on this list now.'
        : '';
  return (
    <section className="niaz-panel" aria-label={call.title}>
      <GroupLabel group={call.group} />
      <Heading>{call.title}</Heading>
      {status && (
        <p className="niaz-message" role="status">
          {status}
        </p>
      )}
      {asking && !edit && (
        <StillComing
          key={call.ask.key}
          call={call}
          busy={busy}
          onAnswer={onAnswer}
          onChange={(jobs) => onChange(jobs)}
        />
      )}
      {mine.length > 0 && !edit && (
        <>
          <p>{parent ? `${call.name} is signed up for:` : 'You are signed up for:'}</p>
          <ul className="volunteer-mine">
            {mine.map((job) => {
              const place = call.places.find((row) => row.id === job.at);
              return (
                <li key={job.id}>
                  <strong>{job.name}</strong>
                  <span>
                    {place.title}, {placeWhen(place)}
                    {place.venueName ? ' · ' + place.venueName : ''}
                    {place.cancelled ? ' · Not going ahead' : ''}
                  </span>
                  {job.startAt && <span>Job time: {jobHours(job, place)}</span>}
                  {job.note && <span>{job.note}</span>}
                </li>
              );
            })}
          </ul>
          {call.bring && <p>Please bring: {call.bring}</p>}
        </>
      )}
      {!call.cancelled && !call.removed && (
        <>
          {edit ? (
            <>
              <JobPicker
                call={call}
                chosen={edit}
                onChange={setEdit}
                minor={call.minor}
                held={own}
              />
              {asking && (
                <p className="niaz-hint">Saving also tells us you can still come for these jobs.</p>
              )}
              <div className="registration-actions">
                <button
                  type="button"
                  className="btn"
                  disabled={busy || !edit.length}
                  onClick={() => onChange(edit, call.ask?.key)}
                >
                  {busy ? 'Saving…' : 'Save my jobs'}
                </button>
                <button type="button" className="btn alt" onClick={() => setEdit(null)}>
                  Go back
                </button>
              </div>
              {!edit.length && own.length > 0 && (
                <p className="niaz-hint">To leave every job, go back and say you can’t make it.</p>
              )}
            </>
          ) : leaving ? (
            <div className="niaz-message" role="group" aria-label="Confirm">
              <p>
                {parent
                  ? `Take ${call.name} off the list?`
                  : 'Come off the list for all your jobs?'}{' '}
                The Volunteer Lead will be told.
              </p>
              <div className="registration-actions">
                <button type="button" className="btn" disabled={busy} onClick={() => onChange([])}>
                  {busy ? 'Saving…' : parent ? 'Yes, take them off' : 'Yes, I can’t make it'}
                </button>
                <button type="button" className="btn alt" onClick={() => setLeaving(false)}>
                  {parent ? 'Keep them on the list' : 'Stay on the list'}
                </button>
              </div>
            </div>
          ) : (
            <div className="registration-actions">
              {!parent && call.jobs.some((job) => job.open || own.includes(job.id)) && (
                <button type="button" className="btn alt" onClick={() => setEdit([...own])}>
                  {own.length ? 'Change my jobs' : 'Choose jobs'}
                </button>
              )}
              {canLeave && !(asking && call.ask.jobs.length === own.length) && (
                <button type="button" className="btn alt" onClick={() => setLeaving(true)}>
                  {parent
                    ? `${call.name} can’t take part`
                    : asking
                      ? 'Can’t make any of them'
                      : 'Can’t make it'}
                </button>
              )}
            </div>
          )}
          {!parent && own.length > 0 && !edit && (
            <details>
              <summary>Who else is helping</summary>
              <Others call={call} others={call.others} />
            </details>
          )}
        </>
      )}
    </section>
  );
}
/** 18 or over, or Under 18 with a parent or guardian. */
export function AgeFields({ age, guardian, onAge, onGuardian, own = true }) {
  const field = (key) => ({
    value: guardian[key],
    onChange: (e) => onGuardian({ ...guardian, [key]: e.target.value })
  });
  return (
    <>
      <fieldset className="reciter-picker">
        <legend>{own ? 'How old are you?' : 'Age'}</legend>
        <div className="reciter-options">
          {[
            ['adult', '18 or over'],
            ['under18', 'Under 18']
          ].map(([value, text]) => (
            <label key={value} className="reciter-option">
              <input
                type="radio"
                name="volunteer-age"
                checked={age === value}
                onChange={() => onAge(value)}
              />
              <span>{text}</span>
            </label>
          ))}
        </div>
      </fieldset>
      {age === 'under18' && (
        <>
          <p className="niaz-hint">
            {own
              ? 'We need your parent or guardian’s details. Their mobile must be different from yours. We will email them if we can.'
              : 'Their parent or guardian’s mobile must be different from their own.'}
          </p>
          <div className="reciter-names">
            <label>
              Parent or guardian’s full name
              <input maxLength={120} autoComplete="off" {...field('name')} />
            </label>
            <label>
              Parent or guardian’s mobile
              <input type="tel" autoComplete="off" {...field('mobile')} />
            </label>
            <label>
              Parent or guardian’s email (optional)
              <input type="email" maxLength={254} autoComplete="off" {...field('email')} />
            </label>
          </div>
        </>
      )}
    </>
  );
}
export const NO_GUARDIAN = { name: '', mobile: '', email: '' };
