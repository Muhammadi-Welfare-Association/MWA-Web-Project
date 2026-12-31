import React, { useMemo, useState } from 'react';
import { portalApi } from './community-auth.js';
import { GroupLabel, MyJobs } from './VolunteerJobs.jsx';
import { countText, placeWhen } from './volunteers-view.mjs';
import VolunteerCalls from './VolunteerCalls.jsx';

/** Calls still taking sign-ups. They open the same page as the shared link (#482). */
export function OpenCalls({ calls }) {
  if (!calls.length) return null;
  return (
    <>
      <h3>Calls for volunteers</h3>
      {calls.map((call) => (
        <section key={call.id} className="niaz-panel" aria-label={call.title}>
          <GroupLabel group={call.group} />
          <h4>{call.title}</h4>
          {call.places.map((place) => (
            <div key={place.id}>
              <p className="niaz-hint">
                {[place.title !== call.title && place.title, placeWhen(place), place.venueName]
                  .filter(Boolean)
                  .join(' · ')}
              </p>
              <ul className="volunteer-others">
                {call.jobs
                  .filter((job) => job.at === place.id)
                  .map((job) => (
                    <li key={job.id}>
                      <strong>{job.name}:</strong> {countText(job)}
                    </li>
                  ))}
              </ul>
            </div>
          ))}
          <div className="registration-actions">
            <a className="btn" href={'/volunteers/?call=' + encodeURIComponent(call.id)}>
              Choose jobs
            </a>
          </div>
        </section>
      ))}
    </>
  );
}
/** A signed-in person's own jobs still to come (#473), then open calls. */
export function MyMwaVolunteering({ data, onChange }) {
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  async function save(signupId, answer) {
    setBusy(true);
    setError('');
    try {
      const saved = await portalApi('/volunteering', {
        accountUid: data.accountUid,
        signupId,
        ...answer
      });
      onChange({
        ...data,
        calls: data.calls.map((call) => (call.signupId === signupId ? saved : call))
      });
    } catch (problem) {
      setError(problem.message || 'This could not be saved. Please try again.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="membership-embedded niaz-page">
      <h2>Volunteering</h2>
      {error && (
        <p className="niaz-message niaz-error" role="alert">
          {error}
        </p>
      )}
      {data.calls.map((call) => (
        <MyJobs
          key={call.signupId}
          call={call}
          busy={busy}
          heading="h3"
          onChange={(jobs, ask) => save(call.signupId, { jobs, ask })}
          onAnswer={(ask) => save(call.signupId, { confirm: true, ask })}
        />
      ))}
      <OpenCalls calls={data.open || []} />
    </section>
  );
}
/** A Volunteer Lead's own calls. The server checks on every request that they are still a Lead. */
export function MyMwaVolunteerCalls({ uid }) {
  const api = useMemo(
    () => (path, body) =>
      body
        ? portalApi('/volunteer-calls' + path, { ...body, accountUid: uid })
        : portalApi(
            '/volunteer-calls' +
              path +
              (path.includes('?') ? '&' : '?') +
              'accountUid=' +
              encodeURIComponent(uid)
          ),
    [uid]
  );
  return (
    <section className="membership-embedded niaz-page">
      <h2>Volunteer calls</h2>
      <VolunteerCalls api={api} />
    </section>
  );
}
