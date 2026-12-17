import React, { useEffect, useRef, useState } from 'react';
import { portalApi } from './community-auth.js';
import MembershipPrivacyText from './MembershipPrivacyText.jsx';
const DECLARATIONS = [
  ['informationCorrect', 'The information in this form is correct to the best of my knowledge.'],
  ['adult', 'I am 18 years of age or over.'],
  ['nswResident', 'I have been a permanent resident of New South Wales for at least 6 months.'],
  ['faith', 'I am a follower of Ithna Ashari Islam.'],
  ['constitution', 'I will abide by the whole MWA Constitution and the adopted code of conduct.'],
  ['keepInformed', 'I will tell MWA about any change to the information in this form.'],
  [
    'feeAfterApproval',
    'I understand the membership fee is payable after my application is approved.'
  ]
];
export function NomineePanel({ slot, value, taken, busy, onChange, search = portalApi }) {
  const [query, setQuery] = useState(''),
    [results, setResults] = useState(null),
    [searching, setSearching] = useState(false),
    [error, setError] = useState('');
  const live = useRef(true),
    moveFocus = useRef(false),
    target = useRef(null);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  // Selecting or removing swaps the panel content, so keep keyboard focus inside it.
  useEffect(() => {
    if (moveFocus.current) target.current?.focus();
    moveFocus.current = false;
  }, [value]);
  function change(row) {
    moveFocus.current = true;
    setQuery('');
    setResults(null);
    setError('');
    onChange(row);
  }
  async function find(event) {
    event.preventDefault();
    setSearching(true);
    setError('');
    setResults(null);
    try {
      const data = await search('/referrer-search', { query });
      if (live.current) setResults(data.items);
    } catch (e) {
      if (live.current) setError(e.message);
    } finally {
      if (live.current) setSearching(false);
    }
  }
  return (
    <fieldset>
      <legend>Referee {slot}</legend>
      {value ? (
        <div className="membership-nominee">
          <span>{value.label}</span>
          <button type="button" ref={target} disabled={busy} onClick={() => change(null)}>
            Remove referee {slot}
          </button>
        </div>
      ) : (
        <>
          <form className="membership-actions" onSubmit={find}>
            <label>
              Find a member by name, email, mobile or membership number
              <input
                ref={target}
                minLength={3}
                maxLength={100}
                required
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </label>
            <button disabled={busy || searching}>Find referee {slot}</button>
          </form>
          {error && <p role="alert">{error}</p>}
          {results && !results.length && <p role="status">No matching member was found.</p>}
          {results?.map((row) => (
            <div className="membership-nominee" key={row.membershipId}>
              <span>{row.label}</span>
              <button
                type="button"
                disabled={busy || row.membershipId === taken}
                onClick={() => change(row)}
              >
                {row.membershipId === taken ? 'Already selected' : `Select as referee ${slot}`}
              </button>
            </div>
          ))}
        </>
      )}
    </fieldset>
  );
}
export function PrivacyStep({ privacy, error, onRetry }) {
  return (
    <fieldset>
      <legend>Your privacy</legend>
      {privacy ? (
        <>
          <MembershipPrivacyText notice={privacy.notice} />
          {/* A new version needs a fresh tick. */}
          <label className="membership-choice" key={privacy.version}>
            <input type="checkbox" name="privacyAccepted" required />
            <span>{privacy.agreement}</span>
          </label>
        </>
      ) : error ? (
        <>
          <p role="alert">The privacy notice could not be loaded, so you cannot apply yet.</p>
          <button type="button" onClick={onRetry}>
            Try again
          </button>
        </>
      ) : (
        <p>Loading the privacy notice…</p>
      )}
    </fieldset>
  );
}
function YesNo({ name, legend, value, onChange }) {
  return (
    <fieldset>
      <legend>{legend}</legend>
      {[
        [true, 'Yes'],
        [false, 'No']
      ].map(([option, label]) => (
        <label className="membership-choice" key={label}>
          <input
            type="radio"
            name={name}
            required
            checked={value === option}
            onChange={() => onChange(option)}
          />
          <span>{label}</span>
        </label>
      ))}
    </fieldset>
  );
}
const number = (value) => (value ? Number(value) : null);
const DRAFT_FIELDS = [
  'street',
  'suburb',
  'postcode',
  'homePhone',
  'alternateEmail',
  'age',
  'nswResidentSince',
  'lapseReason',
  'previousFromYear',
  'previousToYear',
  'expulsionReason',
  'signedName'
];
const longDate = (date) =>
  new Date(date + 'T00:00:00').toLocaleDateString('en-AU', {
    day: 'numeric',
    month: 'long',
    year: 'numeric'
  });
/** Loads any saved draft first, so the form opens with the saved answers already in place. */
export default function MembershipApplication({ onSubmitted, api = portalApi }) {
  const [draft, setDraft] = useState(undefined);
  useEffect(() => {
    let live = true;
    api('/application-draft')
      .then((value) => live && setDraft(value.draft || null))
      .catch(() => live && setDraft(null));
    return () => {
      live = false;
    };
  }, [api]);
  if (draft === undefined) return <p role="status">Loading your application…</p>;
  return <ApplicationForm draft={draft} onSubmitted={onSubmitted} api={api} />;
}
export function ApplicationForm({ draft, onSubmitted, api = portalApi }) {
  const saved = draft?.fields || {},
    savedReferees = draft?.referees || [];
  const [pathway, setPathway] = useState(draft?.pathway || 'assistance_needed'),
    [selected, setSelected] = useState([savedReferees[0] || null, savedReferees[1] || null]),
    [previousMember, setPreviousMember] = useState(draft?.previousMember ?? null),
    [expelled, setExpelled] = useState(draft?.expelled ?? null),
    [organisations, setOrganisations] = useState(
      (draft?.organisations || []).map((_, index) => index + 1)
    ),
    [savedNotice, setSavedNotice] = useState(
      draft
        ? `Your saved answers are back. They will be kept until ${longDate(draft.expiresOn)}.`
        : ''
    ),
    [privacy, setPrivacy] = useState(null),
    [privacyError, setPrivacyError] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const live = useRef(true),
    form = useRef(null),
    nextKey = useRef(draft?.organisations?.length || 0);
  useEffect(() => {
    live.current = true;
    loadPrivacy();
    return () => {
      live.current = false;
    };
  }, []);
  async function loadPrivacy() {
    setPrivacyError(false);
    try {
      const value = await api('/privacy-notice');
      if (live.current) setPrivacy(value);
    } catch {
      if (live.current) setPrivacyError(true);
    }
  }
  const count = { two_known: 2, one_known: 1, assistance_needed: 0 }[pathway],
    nominees = selected.slice(0, count).filter(Boolean);
  async function saveForLater() {
    const f = new FormData(form.current),
      value = (name) => f.get(name) || '';
    setBusy(true);
    setError('');
    setSavedNotice('');
    try {
      const result = await api('/application-draft', {
        pathway,
        fields: Object.fromEntries(DRAFT_FIELDS.map((name) => [name, value(name)])),
        previousMember,
        expelled,
        organisations: organisations.map((key) => ({
          name: value(`organisation-name-${key}`),
          membershipNumber: value(`organisation-number-${key}`),
          joined: value(`organisation-joined-${key}`),
          period: value(`organisation-period-${key}`)
        })),
        referees: selected
          .slice(0, count)
          .filter(Boolean)
          .map(({ membershipId, label }) => ({ membershipId, label })),
        declarations: DECLARATIONS.map(([key]) => key).filter(
          (key) => f.get(`declaration-${key}`) === 'on'
        )
      });
      if (live.current)
        setSavedNotice(
          `Saved. You can finish your application later from My MWA, on any device, until ${longDate(result.expiresOn)}.`
        );
    } catch (e) {
      if (live.current) setError(e.message);
    } finally {
      if (live.current) setBusy(false);
    }
  }
  async function submit(event) {
    event.preventDefault();
    const f = new FormData(event.currentTarget),
      value = (name) => f.get(name) || '';
    setBusy(true);
    setError('');
    try {
      await api('/application', {
        pathway,
        privacy: { version: privacy.version, accepted: f.get('privacyAccepted') === 'on' },
        referrerMembershipIds: nominees.map((row) => row.membershipId),
        form: {
          address: {
            street: value('street'),
            suburb: value('suburb'),
            postcode: value('postcode')
          },
          homePhone: value('homePhone'),
          alternateEmail: value('alternateEmail'),
          age: number(value('age')),
          nswResidentSince: value('nswResidentSince'),
          previousMember,
          lapseReason: value('lapseReason'),
          previousFromYear: number(value('previousFromYear')),
          previousToYear: number(value('previousToYear')),
          expelled,
          expulsionReason: value('expulsionReason'),
          organisations: organisations.map((key) => ({
            name: value(`organisation-name-${key}`),
            membershipNumber: value(`organisation-number-${key}`),
            joined: value(`organisation-joined-${key}`),
            period: value(`organisation-period-${key}`)
          })),
          declarations: Object.fromEntries(
            DECLARATIONS.map(([key]) => [key, f.get(`declaration-${key}`) === 'on'])
          ),
          signedName: value('signedName')
        }
      });
      if (live.current) onSubmitted();
    } catch (e) {
      if (live.current) setError(e.message);
      // The notice may have been the reason; a new version appears with an empty tick box.
      await loadPrivacy();
    } finally {
      if (live.current) setBusy(false);
    }
  }
  return (
    <section className="membership-application-form" aria-labelledby="application-title">
      <h2 id="application-title">Apply for MWA membership</h2>
      <p>
        This application is for Ordinary membership. Honorary membership is awarded following
        Executive Committee nomination and a general-meeting resolution; it cannot be applied for.
        Your existing community profile and account will be retained. Applying does not grant
        membership or benefits.
      </p>
      <fieldset>
        <legend>Referral pathway</legend>
        {[
          ['two_known', 'I know two existing MWA members'],
          ['one_known', 'I know one member and need help with a second'],
          ['assistance_needed', 'I need help finding two referrers']
        ].map(([value, label]) => (
          <label className="membership-choice" key={value}>
            <input
              type="radio"
              name="referralPathway"
              value={value}
              checked={pathway === value}
              disabled={busy}
              onChange={() => {
                setPathway(value);
                setSelected([null, null]);
              }}
            />
            <span>{label}</span>
          </label>
        ))}
      </fieldset>
      {Array.from({ length: count }, (_, index) => (
        <NomineePanel
          key={`${pathway}-${index}`}
          slot={index + 1}
          value={selected[index]}
          taken={selected[1 - index]?.membershipId}
          busy={busy}
          onChange={(row) =>
            setSelected((old) => old.map((current, i) => (i === index ? row : current)))
          }
        />
      ))}
      <p>
        Two referees are mandatory. If you name two existing members, the Secretary will check them
        and you do not need to attend a meeting. If you name fewer than two, or a referee is not
        accepted, please come to MWA personally so the Secretary can meet you and help arrange your
        referees. The Executive Committee decides every application.
      </p>
      <form ref={form} onSubmit={submit}>
        <fieldset>
          <legend>Your details</legend>
          <p>Your name, mobile and email are taken from your MWA community account.</p>
          <div className="membership-fields">
            <label>
              Street address
              <input
                name="street"
                required
                maxLength={160}
                autoComplete="street-address"
                defaultValue={saved.street}
              />
            </label>
            <label>
              Suburb
              <input
                name="suburb"
                required
                maxLength={100}
                autoComplete="address-level2"
                defaultValue={saved.suburb}
              />
            </label>
            <label>
              NSW postcode
              <input
                name="postcode"
                required
                inputMode="numeric"
                pattern="[0-9]{4}"
                maxLength={4}
                title="Four digits"
                autoComplete="postal-code"
                defaultValue={saved.postcode}
              />
            </label>
            <label>
              Home phone (optional)
              <input name="homePhone" type="tel" maxLength={20} defaultValue={saved.homePhone} />
            </label>
            <label>
              Alternate email (optional)
              <input
                name="alternateEmail"
                type="email"
                maxLength={254}
                defaultValue={saved.alternateEmail}
              />
            </label>
            <label>
              Age in years
              <input
                name="age"
                type="number"
                required
                min={18}
                max={120}
                step={1}
                defaultValue={saved.age}
              />
            </label>
            <label>
              Living in NSW since
              <input
                name="nswResidentSince"
                type="date"
                required
                defaultValue={saved.nswResidentSince}
              />
            </label>
          </div>
        </fieldset>
        <YesNo
          name="previousMember"
          legend="Have you been a member of MWA before?"
          value={previousMember}
          onChange={setPreviousMember}
        />
        {previousMember && (
          <div className="membership-fields">
            <label>
              Why did your membership lapse?
              <textarea
                name="lapseReason"
                required
                maxLength={600}
                defaultValue={saved.lapseReason}
              />
            </label>
            <label>
              From year, if known
              <input
                name="previousFromYear"
                type="number"
                min={1970}
                max={2100}
                step={1}
                defaultValue={saved.previousFromYear}
              />
            </label>
            <label>
              To year, if known
              <input
                name="previousToYear"
                type="number"
                min={1970}
                max={2100}
                step={1}
                defaultValue={saved.previousToYear}
              />
            </label>
          </div>
        )}
        <YesNo
          name="expelled"
          legend="Have you been expelled from MWA or a similar organisation in the last 10 years?"
          value={expelled}
          onChange={setExpelled}
        />
        {expelled && (
          <label>
            Reason for expulsion
            <textarea
              name="expulsionReason"
              required
              maxLength={600}
              defaultValue={saved.expulsionReason}
            />
          </label>
        )}
        <fieldset>
          <legend>Other organisations</legend>
          <p>List any other organisation you belong to now or belonged to before, up to three.</p>
          {organisations.map((key, index) => (
            <div className="membership-fields" key={key}>
              <label>
                Organisation {index + 1} name
                <input
                  name={`organisation-name-${key}`}
                  required
                  maxLength={160}
                  defaultValue={draft?.organisations?.[key - 1]?.name}
                />
              </label>
              <label>
                Membership number
                <input
                  name={`organisation-number-${key}`}
                  maxLength={80}
                  defaultValue={draft?.organisations?.[key - 1]?.membershipNumber}
                />
              </label>
              <label>
                Date first joined
                <input
                  name={`organisation-joined-${key}`}
                  maxLength={40}
                  defaultValue={draft?.organisations?.[key - 1]?.joined}
                />
              </label>
              <label>
                Period
                <input
                  name={`organisation-period-${key}`}
                  maxLength={80}
                  defaultValue={draft?.organisations?.[key - 1]?.period}
                />
              </label>
              <button
                type="button"
                disabled={busy}
                onClick={() => setOrganisations((old) => old.filter((k) => k !== key))}
              >
                Remove organisation {index + 1}
              </button>
            </div>
          ))}
          {organisations.length < 3 && (
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                const key = ++nextKey.current;
                setOrganisations((old) => [...old, key]);
              }}
            >
              Add an organisation
            </button>
          )}
        </fieldset>
        <PrivacyStep privacy={privacy} error={privacyError} onRetry={loadPrivacy} />
        <fieldset>
          <legend>Declaration</legend>
          <p>I am eligible for Ordinary membership under clause 3.1 of the MWA Constitution:</p>
          {DECLARATIONS.map(([key, label]) => (
            <label className="membership-choice" key={key}>
              <input
                type="checkbox"
                name={`declaration-${key}`}
                required
                defaultChecked={draft?.declarations?.includes(key)}
              />
              <span>{label}</span>
            </label>
          ))}
          <label>
            Type your full name as your signature
            <input
              name="signedName"
              required
              maxLength={200}
              autoComplete="name"
              defaultValue={saved.signedName}
            />
          </label>
          <p>Today’s date is recorded when you submit.</p>
        </fieldset>
        {nominees.length !== count && <p>Select your referees above before submitting.</p>}
        {error && <p role="alert">{error}</p>}
        {savedNotice && <p role="status">{savedNotice}</p>}
        <div className="membership-actions">
          <button disabled={busy || !privacy || nominees.length !== count}>
            Submit membership application
          </button>
          <button type="button" disabled={busy} onClick={saveForLater}>
            Save and finish later
          </button>
        </div>
        <p>
          Saving keeps your answers and referees for 90 days. You will need to tick the privacy box
          again when you apply.
        </p>
      </form>
    </section>
  );
}
