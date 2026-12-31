import React, { useEffect, useState } from 'react';
import { CheckCircle2, HandHeart } from 'lucide-react';
import { eventWhen } from './reciters-model.mjs';
import {
  contactFields,
  contactProblem,
  MemberStep,
  Message,
  MobileStep,
  useMember,
  useTask
} from './ContactCheck.jsx';
import { volunteersApi } from './volunteers-client.js';
import { AgeFields, GroupLabel, JobPicker, MyJobs, NO_GUARDIAN, Others } from './VolunteerJobs.jsx';
import { GROUPS, personProblem } from './volunteers-view.mjs';

export function Done({ call, saved, noEmail = false }) {
  return (
    <section className="niaz-panel" role="status">
      <GroupLabel group={call.group} />
      <h2>
        <CheckCircle2 size={22} aria-hidden="true" /> You are signed up
      </h2>
      <p>Thank you for volunteering. You chose:</p>
      <ul className="volunteer-mine">
        {call.jobs
          .filter((job) => saved.jobs.includes(job.id))
          .map((job) => (
            <li key={job.id}>
              <strong>{job.name}</strong>
              <span>{call.places.find((place) => place.id === job.at)?.title}</span>
            </li>
          ))}
      </ul>
      {call.bring && <p>Please bring: {call.bring}</p>}
      <p>
        {noEmail
          ? 'You have no email with us, so please take a photo of this page. To change your jobs, or if you can’t make it, tell the Volunteer Lead.'
          : 'You will get an email in a few minutes, with a private link to change your jobs or tell us you can’t make it. If you don’t get it, please contact the Volunteer Lead.'}
      </p>
      <h3>Who else is helping</h3>
      <Others call={call} others={saved.others} />
    </section>
  );
}
function SignUp({ callId }) {
  const [call, setCall] = useState(null),
    [person, setPerson] = useState(null),
    [other, setOther] = useState(false),
    [age, setAge] = useState(''),
    [guardian, setGuardian] = useState(NO_GUARDIAN),
    [jobs, setJobs] = useState([]),
    [saved, setSaved] = useState(null),
    member = useMember(volunteersApi),
    [noEmail, setNoEmail] = useState(false),
    account = other || !member ? null : { ...member, noEmail },
    { busy, error, run } = useTask(),
    who = account || person,
    minor = !who?.adult && age === 'under18';
  useEffect(() => {
    run(async () => setCall(await volunteersApi('/call?id=' + encodeURIComponent(callId))));
  }, [callId]);
  if (saved) return <Done call={call} saved={saved} noEmail={!!who?.noEmail && !who.email} />;
  if (!call) return error ? <Message error={error} /> : <Message>Loading…</Message>;
  function changeAge(value) {
    setAge(value);
    // Jobs that are only for adults cannot stay chosen.
    if (value === 'under18')
      setJobs(jobs.filter((id) => call.jobs.find((job) => job.id === id)?.minors));
  }
  const problem = contactProblem(who) || personProblem({ person: who, age, guardian, jobs }),
    askAge = who && !who.adult;
  return (
    <>
      <GroupLabel group={call.group} />
      <h2 className="volunteer-title">{call.title}</h2>
      <p className="niaz-hint">
        This call is for {GROUPS[call.group].toLowerCase()}.
        {call.closesAt && call.open && ` Sign-ups close ${eventWhen(call.closesAt)}.`}
      </p>
      {call.note && <p className="reciter-note">{call.note}</p>}
      {call.bring && <p>Please bring: {call.bring}</p>}
      {!call.open ? (
        <Message>
          Sign-ups for this call have closed. If you would still like to help, please contact the
          Volunteer Lead.
        </Message>
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (problem) return;
            run(async () => {
              const body = {
                callId: call.id,
                jobs,
                ...(who.adult ? {} : { age, ...(minor ? { guardian } : {}) })
              };
              setSaved(
                account
                  ? await volunteersApi(
                      '/submit',
                      { ...body, noEmail: !account.email && noEmail },
                      await account.token()
                    )
                  : await volunteersApi('/submit', {
                      ...body,
                      ...contactFields(person)
                    })
              );
              window.scrollTo?.(0, 0);
            });
          }}
        >
          {account ? (
            <MemberStep
              member={account}
              noEmail={noEmail}
              onNoEmail={setNoEmail}
              onOther={() => setOther(true)}
            />
          ) : (
            <MobileStep person={person} setPerson={setPerson} api={volunteersApi} />
          )}
          {askAge && (
            <section className="niaz-panel" aria-label="Your age">
              <AgeFields age={age} guardian={guardian} onAge={changeAge} onGuardian={setGuardian} />
            </section>
          )}
          <section className="niaz-panel" aria-labelledby="volunteer-jobs-title">
            <h2 id="volunteer-jobs-title">
              <HandHeart size={22} aria-hidden="true" /> 2. Choose your jobs
            </h2>
            <JobPicker call={call} chosen={jobs} onChange={setJobs} minor={minor} />
          </section>
          {error && <Message error={error} />}
          {problem && <p className="niaz-hint">{problem}</p>}
          <button className="btn" disabled={busy || !!problem}>
            {busy ? 'Signing you up…' : 'Sign up'}
          </button>
        </form>
      )}
    </>
  );
}
function PrivateLink({ token }) {
  const [call, setCall] = useState(null),
    { busy, error, run } = useTask();
  useEffect(() => {
    run(async () => setCall(await volunteersApi('/mine', { token })));
  }, [token]);
  return (
    <>
      {error && <Message error={error} />}
      {!call && !error && <Message>Loading your jobs…</Message>}
      {call && (
        <MyJobs
          call={call}
          busy={busy}
          onChange={(jobs, ask) =>
            run(async () => setCall(await volunteersApi('/mine-change', { token, jobs, ask })))
          }
          onAnswer={(ask) =>
            run(async () => setCall(await volunteersApi('/mine-confirm', { token, ask })))
          }
        />
      )}
    </>
  );
}
export default function VolunteersPublic() {
  const [route] = useState(() => ({
    // The private link stays after the #, so it is never sent in a web address.
    token: /^#v=([A-Za-z0-9_-]{22})$/.exec(location.hash)?.[1] || '',
    call: new URLSearchParams(location.search).get('call') || ''
  }));
  useEffect(() => {
    window.mwaPageReady?.();
  }, []);
  return (
    <section
      className="registrations-page wrap niaz-page niaz-public reciters-page"
      aria-labelledby="volunteers-title"
    >
      <div className="eyebrow">MWA COMMUNITY</div>
      <h1 id="volunteers-title">
        <HandHeart size={34} aria-hidden="true" /> Volunteers
      </h1>
      {route.token ? (
        <PrivateLink token={route.token} />
      ) : route.call ? (
        <SignUp callId={route.call} />
      ) : (
        <Message>Open this page from the link an MWA Volunteer Lead has shared with you.</Message>
      )}
    </section>
  );
}
