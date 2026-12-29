import React, { useMemo, useState } from 'react';
import { portalApi } from './community-auth.js';
import { MyJobs } from './VolunteerJobs.jsx';
import VolunteerCalls from './VolunteerCalls.jsx';

/** A signed-in person's own jobs still to come (#473). */
export function MyMwaVolunteering({ data, onChange }) {
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  async function save(signupId, jobs) {
    setBusy(true);
    setError('');
    try {
      const saved = await portalApi('/volunteering', {
        accountUid: data.accountUid,
        signupId,
        jobs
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
          onChange={(jobs) => save(call.signupId, jobs)}
        />
      ))}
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
