// The first part of the reciter and volunteer forms (#490): a verified mobile, then a verified email or
// "I don't have an email". Nothing about a number is shown until its code is entered.
import React, { useEffect, useRef, useState } from 'react';
import { CheckCircle2, Mail, Phone } from 'lucide-react';
import {
  startBookingVerification,
  verifyBookingEmailCode,
  verifyBookingMobile
} from '@calendar/services/eventsService.js';
import { contactError, verificationPhone } from '@calendar/utils/contactVerification.mjs';
import { recitersApi } from './reciters-client.js';
import { completeMobile, mobileText } from './reciters-model.mjs';

export function useTask() {
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const run = async (action) => {
    setBusy(true);
    setError('');
    try {
      return await action();
    } catch (problem) {
      setError(problem.message);
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, run };
}
export function Message({ error, children }) {
  return (
    <p className={'niaz-message' + (error ? ' niaz-error' : '')} role={error ? 'alert' : 'status'}>
      {error || children}
    </p>
  );
}
/** The My MWA account signed in on this device, if it is ready to use and has a verified mobile. */
export function useMember(api = recitersApi) {
  const [member, setMember] = useState(null);
  useEffect(() => {
    let live = true,
      off;
    (async () => {
      try {
        const [{ communityAuth, communityReady }, { onAuthStateChanged }] = await Promise.all([
          import('./community-auth.js'),
          import('firebase/auth')
        ]);
        await communityReady;
        if (!live || !communityAuth) return;
        off = onAuthStateChanged(communityAuth, async (user) => {
          setMember(null);
          if (!user) return;
          try {
            const found = await api('/me', {}, await user.getIdToken());
            if (live && communityAuth.currentUser?.uid === user.uid && found.verified)
              setMember({ ...found, token: () => user.getIdToken() });
          } catch {
            // Not a ready My MWA account: the form asks for a mobile number as usual.
          }
        });
      } catch {
        // My MWA sign-in is unavailable: the form still works with a mobile number.
      }
    })();
    return () => {
      live = false;
      off?.();
    };
  }, []);
  return member;
}
/** What is still missing from this part of the form, or ''. */
export function contactProblem(person) {
  if (!person) return 'Verify your mobile number first.';
  if (person.isNew && !(person.firstName?.trim() && person.lastName?.trim()))
    return 'Enter your first and last name.';
  if (!person.email && !person.noEmail)
    return 'Verify your email, or tick “I don’t have an email”.';
  return '';
}
/** What the server needs from someone who is not signed in. */
export const contactFields = (person) => ({
  mobile: person.mobile,
  firstName: person.firstName,
  lastName: person.lastName,
  verification: person.verification,
  emailVerification: person.emailVerification,
  noEmail: person.noEmail === true
});
/** Always starts unticked: the choice is made again on every visit. */
function NoEmail({ checked, onChange }) {
  return (
    <label className="registration-check">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span>
        <strong>I don’t have an email</strong>
        <small>We can then only send you short texts, or call you.</small>
      </span>
    </label>
  );
}
/** Signed in to My MWA: no code is needed, but an account without an email is still asked. */
export function MemberStep({ member, noEmail = false, onNoEmail, onOther }) {
  return (
    <section className="niaz-panel" aria-labelledby="reciter-member-title">
      <h2 id="reciter-member-title">
        <CheckCircle2 size={22} aria-hidden="true" />
        1. Your details
      </h2>
      <p>
        You are signed in to My MWA as <strong>{member.name}</strong>, {mobileText(member.mobile)}.
      </p>
      {!member.email && (
        <>
          <p>
            Your account has no verified email. <a href="/my-mwa/">Add it in My MWA</a>, then open
            this page again.
          </p>
          <NoEmail checked={noEmail} onChange={onNoEmail} />
        </>
      )}
      <button type="button" className="btn alt" onClick={onOther}>
        Use another mobile number
      </button>
    </section>
  );
}
/** Sends a 6-digit code to one mobile or email, and hands over the proof once it is entered. */
function CodeStep({ method, contact, disabled = false, onProof }) {
  const [code, setCode] = useState(''),
    [challenge, setChallenge] = useState(null),
    { busy, error, run } = useTask(),
    // Each contact has its own session: a second code on the same one would cancel the first.
    session = useRef(null),
    phone = useRef(null),
    mobile = method === 'mobile';
  if (!session.current && typeof window !== 'undefined')
    session.current = crypto.randomUUID().replace(/-/g, '');
  const send = () =>
    run(async () => {
      setCode('');
      const started = await startBookingVerification({
        method,
        sessionId: session.current,
        contactEmail: mobile ? '' : contact,
        contactPhone: mobile ? contact : ''
      });
      if (mobile) {
        const service = await import('@calendar/services/phoneBookingAuth.js');
        phone.current = await service.sendBookingPhoneCode(contact);
      }
      setChallenge(started);
    });
  const confirm = () =>
    run(async () => {
      const proof = { challengeId: challenge.challengeId, sessionId: session.current };
      if (mobile) {
        const service = await import('@calendar/services/phoneBookingAuth.js');
        await verifyBookingMobile({
          ...proof,
          idToken: await service.confirmBookingPhoneCode(phone.current, code)
        });
      } else await verifyBookingEmailCode({ ...proof, code });
      await onProof(proof);
    });
  return (
    <div className="contact-code">
      <button
        type="button"
        className={'btn' + (challenge ? ' alt' : '')}
        disabled={busy || disabled}
        onClick={send}
      >
        {challenge ? 'Send a new code' : mobile ? 'Send code by SMS' : 'Send code by email'}
      </button>
      {challenge && (
        <>
          <label>
            6-digit code
            <input
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
            />
            {!mobile && <small>It can take a minute. Please check your junk folder too.</small>}
          </label>
          <button
            type="button"
            className="btn"
            disabled={busy || code.length !== 6}
            onClick={confirm}
          >
            Verify
          </button>
        </>
      )}
      {busy && <p role="status">Please wait…</p>}
      {error && <Message error={error} />}
    </div>
  );
}
export function EmailStep({ person, setPerson, api }) {
  const [address, setAddress] = useState(''),
    [proof, setProof] = useState(null),
    [name, setName] = useState(''),
    { busy, error, run } = useTask(),
    typed = address.trim().toLowerCase();
  async function save(emailVerification, fullName) {
    const { mobile, verification } = person,
      result = await api('/email', { mobile, verification, emailVerification, name: fullName });
    if (result.needName) return setProof(emailVerification);
    setPerson((now) => now && { ...now, email: true, noEmail: false, emailVerification });
  }
  if (person.email)
    return (
      <p className="niaz-message niaz-verified" role="status">
        <CheckCircle2 size={19} aria-hidden="true" />
        Your email is verified.
      </p>
    );
  return (
    <div className="contact-email">
      <h3>
        <Mail size={19} aria-hidden="true" /> Your email
      </h3>
      <p className="niaz-hint">
        Details and changes are sent by email. Texts are short alerts only.
      </p>
      {!person.noEmail &&
        (!person.verification ? (
          <>
            <p>To add your email, first verify your mobile again with a code.</p>
            <CodeStep
              key="again"
              method="mobile"
              contact={person.mobile}
              onProof={async (verification) => {
                const found = await api('/details', { mobile: person.mobile, verification });
                setPerson((now) => now && { ...now, ...found, verification });
              }}
            />
          </>
        ) : proof ? (
          <>
            <label>
              Your full name
              <input
                autoComplete="name"
                maxLength={160}
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
              <small>As MWA has it, so we add the email to the right person.</small>
            </label>
            <button
              type="button"
              className="btn"
              disabled={busy || !name.trim()}
              onClick={() => run(() => save(proof, name))}
            >
              Save email
            </button>
            {error && <Message error={error} />}
          </>
        ) : (
          <>
            <label>
              Email
              <input
                type="email"
                autoComplete="email"
                maxLength={254}
                value={address}
                onChange={(e) => setAddress(e.target.value)}
              />
              {person.hint && (
                <small>
                  We have an email like {person.hint}. Type it to verify it, or use another one.
                </small>
              )}
            </label>
            <CodeStep
              key={typed}
              method="email"
              contact={typed}
              disabled={!!contactError('email', typed)}
              onProof={(emailVerification) => save(emailVerification)}
            />
          </>
        ))}
      <NoEmail
        checked={!!person.noEmail}
        onChange={(noEmail) => setPerson({ ...person, noEmail })}
      />
    </div>
  );
}
/** `api` is the module's own: reciters or volunteers. */
export function MobileStep({ person, setPerson, api = recitersApi }) {
  const [digits, setDigits] = useState(''),
    [match, setMatch] = useState(null),
    { busy, error, run } = useTask(),
    latest = useRef('');
  const find = (value) =>
    run(async () => {
      const found = await api('/lookup', { mobile: verificationPhone(value) });
      if (latest.current === value) setMatch(found);
    });
  function change(raw) {
    const value = raw.replace(/\D/g, '').slice(0, 15);
    latest.current = value;
    setDigits(value);
    setMatch(null);
    setPerson(null);
    if (completeMobile(value)) find(value);
  }
  return (
    <section className="niaz-panel" aria-labelledby="reciter-mobile-title">
      <h2 id="reciter-mobile-title">
        <Phone size={22} aria-hidden="true" />
        1. Your mobile and email
      </h2>
      <label>
        Your mobile number
        <input
          type="tel"
          inputMode="numeric"
          autoComplete="tel"
          placeholder="0412345678"
          value={digits}
          aria-describedby="reciter-mobile-help"
          onChange={(e) => change(e.target.value)}
        />
      </label>
      <p className="niaz-hint" id="reciter-mobile-help">
        Use your own number, not one you share. Enter the whole number. For a number outside
        Australia, start with the country code.
      </p>
      {digits.length > 7 && !completeMobile(digits) && !match && (
        <button
          type="button"
          className="btn alt"
          disabled={busy || !!contactError('mobile', digits)}
          onClick={() => find(digits)}
        >
          Find this number
        </button>
      )}
      {busy && <p role="status">Please wait…</p>}
      {error && <Message error={error} />}
      {match?.verified && !person && (
        <button type="button" className="reciter-match" onClick={() => setPerson({ ...match })}>
          <Phone size={18} aria-hidden="true" />
          <span>{mobileText(match.mobile)}</span>
          <strong>Select</strong>
        </button>
      )}
      {match && !match.verified && !person && (
        <>
          <Message>
            Verify this number once with a code. Next time you only need to enter the number.
          </Message>
          <CodeStep
            key={match.mobile}
            method="mobile"
            contact={match.mobile}
            onProof={async (verification) => {
              const found = await api('/details', { mobile: match.mobile, verification });
              if (latest.current === digits) setPerson({ ...found, verification });
            }}
          />
        </>
      )}
      <div id="booking-phone-recaptcha" />
      {person && (
        <p className="niaz-message niaz-verified" role="status">
          <CheckCircle2 size={19} aria-hidden="true" />
          {mobileText(person.mobile)} is verified.
        </p>
      )}
      {person?.isNew && (
        <div className="reciter-names">
          <label>
            First name
            <input
              autoComplete="given-name"
              maxLength={80}
              value={person.firstName || ''}
              onChange={(e) => setPerson({ ...person, firstName: e.target.value })}
            />
          </label>
          <label>
            Last name
            <input
              autoComplete="family-name"
              maxLength={80}
              value={person.lastName || ''}
              onChange={(e) => setPerson({ ...person, lastName: e.target.value })}
            />
          </label>
        </div>
      )}
      {person && <EmailStep person={person} setPerson={setPerson} api={api} />}
    </section>
  );
}
