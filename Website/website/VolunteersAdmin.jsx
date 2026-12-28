import React, { useEffect, useMemo, useState } from 'react';
import { HandHeart, Megaphone, Users } from 'lucide-react';
import { useAuth } from '@calendar/contexts/AuthContext.jsx';
import AdminBackButton from '@calendar/components/AdminBackButton.jsx';
import { mobileText } from './reciters-model.mjs';
import { volunteersApi } from './volunteers-client.js';
import VolunteerCalls from './VolunteerCalls.jsx';

const MODULE = 'volunteers';
/** Appointing and removing Leads. A person is found only by their complete mobile number. */
export function Leads({ api, initial = null }) {
  const [leads, setLeads] = useState(initial),
    [mobile, setMobile] = useState(''),
    [found, setFound] = useState(null),
    [leaving, setLeaving] = useState(''),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  async function run(work) {
    setBusy(true);
    setError('');
    try {
      await work();
    } catch (problem) {
      setError(problem.message);
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    if (!initial) run(async () => setLeads((await api('/leads')).leads));
  }, [api]);
  const change = (personId, active) =>
    run(async () => {
      setLeads((await api('/lead', { personId, active })).leads);
      setFound(null);
      setMobile('');
      setLeaving('');
    });
  return (
    <>
      <form
        className="niaz-panel"
        onSubmit={(e) => {
          e.preventDefault();
          run(async () => setFound((await api('/find-person', { mobile })).people));
        }}
      >
        <h2>Appoint a Volunteer Lead</h2>
        <p className="niaz-hint">
          A Lead creates and runs their own calls in My MWA. They do not need admin access, but they
          need a My MWA account first.
        </p>
        <label>
          Their mobile number
          <input
            type="tel"
            required
            value={mobile}
            onChange={(e) => {
              setMobile(e.target.value);
              setFound(null);
            }}
          />
        </label>
        <button className="btn alt" disabled={busy || !mobile.trim()}>
          Find
        </button>
        {found && !found.length && (
          <p className="niaz-message" role="status">
            Nobody in the Community Database has this mobile. Ask them to create a My MWA account.
          </p>
        )}
        {found?.map((person) => (
          <div key={person.personId} className="niaz-message volunteer-found">
            <strong>{person.name}</strong>
            {person.lead ? (
              <span>Already a Volunteer Lead</span>
            ) : person.account ? (
              <button
                type="button"
                className="btn"
                disabled={busy}
                onClick={() => change(person.personId, true)}
              >
                Appoint as Lead
              </button>
            ) : (
              <span>No My MWA account yet. Ask them to create one, then try again.</span>
            )}
          </div>
        ))}
      </form>
      {error && (
        <p className="niaz-message niaz-error" role="alert">
          {error}
        </p>
      )}
      <h2>Volunteer Leads</h2>
      {!leads && busy && <p role="status">Loading…</p>}
      {leads && !leads.length && <p className="niaz-empty">No Volunteer Leads yet.</p>}
      {leads?.length > 0 && (
        <ul className="reciter-rows niaz-panel">
          {leads.map((lead) => (
            <li key={lead.personId} className="reciter-row">
              <div className="reciter-row-main">
                <div>
                  <strong>{lead.name}</strong>
                  {lead.mobile && (
                    <a className="reciter-mobile" href={'tel:' + lead.mobile}>
                      {mobileText(lead.mobile)}
                    </a>
                  )}
                </div>
                {leaving !== lead.personId && (
                  <button
                    type="button"
                    className="btn alt"
                    disabled={busy}
                    onClick={() => setLeaving(lead.personId)}
                  >
                    Remove
                  </button>
                )}
              </div>
              {leaving === lead.personId && (
                <div className="niaz-message">
                  <p>
                    {lead.name} will lose access to their calls straight away. Calls with no other
                    Lead stay with you and the other Coordinators.
                  </p>
                  <div className="registration-actions">
                    <button
                      type="button"
                      className="btn"
                      disabled={busy}
                      onClick={() => change(lead.personId, false)}
                    >
                      Remove as Lead
                    </button>
                    <button type="button" className="btn alt" onClick={() => setLeaving('')}>
                      Keep
                    </button>
                  </div>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
export default function VolunteersAdmin() {
  const session = useAuth(),
    allowed = session.isAdmin && session.canAccess(MODULE),
    [tab, setTab] = useState('calls'),
    api = useMemo(() => (path, body) => volunteersApi('/admin' + path, body), []);
  useEffect(() => {
    window.mwaPageReady?.();
  }, []);
  if (!allowed)
    return (
      <section className="niaz-page niaz-admin">
        <AdminBackButton />
        <p className="niaz-message" role="alert">
          Volunteer Administration access is not assigned to your account.
        </p>
      </section>
    );
  return (
    <section
      className="registrations-page niaz-page niaz-admin reciters-page"
      aria-labelledby="volunteers-admin-title"
    >
      <AdminBackButton />
      <div className="eyebrow">MWA · ADMINISTRATION</div>
      <h1 id="volunteers-admin-title">
        <HandHeart size={34} aria-hidden="true" /> Volunteers
      </h1>
      <nav className="niaz-tabs reciter-tabs" aria-label="Volunteers views">
        {[
          ['calls', 'Calls', Megaphone],
          ['leads', 'Volunteer Leads', Users]
        ].map(([id, text, Icon]) => (
          <button key={id} type="button" aria-pressed={tab === id} onClick={() => setTab(id)}>
            <Icon size={17} aria-hidden="true" />
            {text}
          </button>
        ))}
      </nav>
      {tab === 'calls' ? <VolunteerCalls api={api} all /> : <Leads api={api} />}
    </section>
  );
}
