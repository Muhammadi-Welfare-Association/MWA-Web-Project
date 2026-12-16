import React, { useState } from 'react';
import { contactChangeAvailable, portalApi, recoverAccount } from './community-auth.js';
import { CodeField, VerifyEmail, VerifyMobile, useAction } from './CommunityContacts.jsx';
import PasswordInput from './PasswordInput.jsx';
const day = (value) =>
  new Intl.DateTimeFormat('en-AU', { dateStyle: 'long', timeZone: 'Australia/Sydney' }).format(
    new Date(value)
  );
/** Shown for seven days after a verified contact is replaced. */
export function ContactNotice({ notice }) {
  if (!notice) return null;
  return (
    <p role="status">
      Your {notice.field} was changed on {day(notice.changedAt)}. If this was not you, contact the
      Membership Secretary straight away.
    </p>
  );
}
/** One verified contact, with the form to replace it or the date from which that is possible. */
export function ChangeContact({ field, data, google, onDone }) {
  const [open, setOpen] = useState(false),
    locked = data.contactLocks?.[field],
    Form = field === 'email' ? VerifyEmail : VerifyMobile;
  return (
    <>
      <p>
        Verified {field}: {data.contacts?.[field]}
      </p>
      {!contactChangeAvailable ? null : data.identityAssistancePending ? (
        <p>
          The Membership Secretary is reviewing a contact on your account. You can change your{' '}
          {field} after that.
        </p>
      ) : field === 'mobile' && !data.contacts?.email ? (
        <p>Add and verify your email before changing your mobile.</p>
      ) : open ? (
        <>
          <p>
            We will tell you by email when this change is made, and you will sign in again. You
            cannot change your {field === 'email' ? 'mobile' : 'email'} for 7 days afterwards.
          </p>
          <Form replace google={google} onDone={onDone} />
          <button type="button" onClick={() => setOpen(false)}>
            Cancel
          </button>
        </>
      ) : (
        <>
          {locked && (
            <p>
              For your security, you can change your {field} from {day(locked)}. If you need it
              sooner, see the Membership Secretary in person.
            </p>
          )}
          <button type="button" onClick={() => setOpen(true)}>
            {locked ? `The Secretary approved my ${field} change` : `Change my ${field}`}
          </button>
        </>
      )}
    </>
  );
}
const CLAIM = {
  pending:
    'Your request is with the Membership Secretary. They will contact you using the details already on your membership record, or ask to see you in person.',
  'recovery-required':
    'Your request is with the Membership Secretary. Please contact them so they can confirm who you are.',
  'awaiting-member':
    'The Membership Secretary confirmed who you are. Please update your email or mobile here as they asked, then tell them it is done.',
  rejected:
    'Your request was not accepted. You can apply for membership, or send another request if something was missing.'
};
/** Verified email, mobile and name all matched one unclaimed membership. */
export function MembershipReclaim({ data, onDone, onDecline }) {
  const { busy, error, act, live } = useAction(),
    [confirmed, setConfirmed] = useState(false);
  return (
    <section>
      <h3>Is this your membership?</h3>
      <p>
        We found an existing MWA membership that matches your name, verified email and verified
        mobile: <strong>{data.name}</strong>
        {data.number && `, membership number ${data.number}`}.
      </p>
      <p>
        Your membership number, join date and standing stay the same. There is nothing to pay to
        connect it.
      </p>
      {error && <p role="alert">{error}</p>}
      <form
        onSubmit={(event) =>
          act(event, async () => {
            await portalApi('/membership-reclaim', { confirmed });
            if (live.current) onDone();
          })
        }
      >
        <label>
          <span>
            <input
              type="checkbox"
              required
              checked={confirmed}
              onChange={(e) => setConfirmed(e.target.checked)}
            />{' '}
            This is my own membership.
          </span>
        </label>
        <div className="membership-actions">
          <button disabled={busy || !confirmed}>Connect my membership</button>
          <button type="button" className="btn alt" disabled={busy} onClick={onDecline}>
            This is not mine
          </button>
        </div>
      </form>
    </section>
  );
}
/** Asks the Secretary to find an existing membership. It never shows whether one was matched. */
export function MembershipClaim({ request, onDone }) {
  const { busy, error, act, live } = useAction(),
    [values, setValues] = useState({ membershipNumber: '', previousContact: '', note: '' }),
    status = request?.status;
  return (
    <section>
      <h3>Already an MWA member?</h3>
      {CLAIM[status] && <p role="status">{CLAIM[status]}</p>}
      {(!status || status === 'rejected') && (
        <details>
          <summary>Ask the Secretary to connect my existing membership</summary>
          {error && <p role="alert">{error}</p>}
          <form
            onSubmit={(event) =>
              act(event, async () => {
                await portalApi('/membership-claim', values);
                if (live.current) onDone();
              })
            }
          >
            <div className="membership-fields">
              {[
                ['membershipNumber', 'Membership number (if you know it)', 80],
                ['previousContact', 'Email or mobile you used before (optional)', 254],
                ['note', 'Anything else that helps us find your record (optional)', 500]
              ].map(([key, label, max]) => (
                <label key={key}>
                  {label}
                  <input
                    value={values[key]}
                    maxLength={max}
                    onChange={(e) => setValues((old) => ({ ...old, [key]: e.target.value }))}
                  />
                </label>
              ))}
            </div>
            <div className="membership-actions">
              <button disabled={busy}>Send request</button>
            </div>
          </form>
        </details>
      )}
    </section>
  );
}
/** For someone who has lost both contacts and was given a code by the Secretary in person. */
export function RecoverAccount({ onDone }) {
  const { busy, error, act, live } = useAction(),
    [code, setCode] = useState(''),
    [email, setEmail] = useState(''),
    [sent, setSent] = useState(false),
    [done, setDone] = useState(false),
    [emailCode, setEmailCode] = useState(''),
    [useGoogle, setUseGoogle] = useState(false),
    [password, setPassword] = useState(''),
    [again, setAgain] = useState('');
  if (done)
    return (
      <>
        <p role="status">
          Your account is recovered. Sign in with {email}
          {useGoogle ? ' using Continue with Google' : ' and your new password'}.
        </p>
        <button type="button" className="btn pri" onClick={onDone}>
          Sign in
        </button>
      </>
    );
  return (
    <>
      {error && <p role="alert">{error}</p>}
      <p>
        Lost both your phone and your email? See the Membership Secretary in person for a recovery
        code. It works once and lasts 24 hours.
      </p>
      <form
        onSubmit={(event) =>
          act(event, async () => {
            await recoverAccount('start', { code, email });
            if (live.current) setSent(true);
          })
        }
      >
        <div className="field">
          <label htmlFor="my-mwa-recovery-code">Recovery code from the Secretary</label>
          <input
            id="my-mwa-recovery-code"
            autoComplete="off"
            autoCapitalize="characters"
            required
            maxLength={24}
            placeholder="XXXXX-XXXXX-XXXXX"
            value={code}
            onChange={(e) => {
              setCode(e.target.value);
              setSent(false);
            }}
          />
        </div>
        <div className="field">
          <label htmlFor="my-mwa-recovery-email">Your new email</label>
          <input
            id="my-mwa-recovery-email"
            type="email"
            autoComplete="email"
            required
            maxLength={254}
            value={email}
            onChange={(e) => {
              setEmail(e.target.value);
              setSent(false);
            }}
          />
        </div>
        <button className="btn pri" disabled={busy}>
          {sent ? 'Send another code' : 'Email me a 6-digit code'}
        </button>
      </form>
      {sent && (
        <form
          onSubmit={(event) =>
            act(event, async () => {
              if (!useGoogle && password !== again) throw Error('The two passwords do not match.');
              await recoverAccount('confirm', {
                code,
                emailCode,
                useGoogle,
                ...(useGoogle ? {} : { password })
              });
              if (!live.current) return;
              setPassword('');
              setAgain('');
              setDone(true);
            })
          }
        >
          <p role="status">We sent a code to {email}. It lasts 10 minutes.</p>
          <CodeField label="Code from the email" value={emailCode} onChange={setEmailCode} />
          <label>
            <input
              type="checkbox"
              checked={useGoogle}
              onChange={(e) => setUseGoogle(e.target.checked)}
            />{' '}
            This is a Google account and I will sign in with Google
          </label>
          {!useGoogle &&
            [
              ['New password (at least 12 characters)', password, setPassword],
              ['Repeat the new password', again, setAgain]
            ].map(([label, value, set]) => (
              <label key={label}>
                {label}
                <PasswordInput
                  autoComplete="new-password"
                  required
                  minLength={12}
                  maxLength={128}
                  value={value}
                  onChange={(e) => set(e.target.value)}
                />
              </label>
            ))}
          <button className="btn pri" disabled={busy}>
            Recover my account
          </button>
        </form>
      )}
    </>
  );
}
