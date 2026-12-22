import { CALL_TIMES, CONTACT_WAYS, MOBILE_PATTERN, isServiceTopic } from './service-contact.mjs';
import React, { useEffect, useRef, useState } from 'react';
import { registrationApi, isFormOpen } from './registration-client.js';
import { validateAnswers } from '../functions/registration-model.mjs';
import { AnswerField } from './RegistrationFields.jsx';
import { appCheckHeaders } from './app-check-headers.js';

const funds = [
  'General Donation',
  '313 Contribution',
  'Niaz Contribution',
  'Youth Fund',
  'Khums Contribution',
  'Donation for MWA School',
  'Fitra'
];
const today = () =>
  new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Australia/Sydney',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).format(new Date());
function Heading({ title, onClose }) {
  return (
    <div className="mwa-ai-workflow-head">
      <strong>{title}</strong>
      <button type="button" onClick={onClose}>
        Return to chat
      </button>
    </div>
  );
}
function Message({ error, notice }) {
  return (
    <>
      {error && (
        <p className="mwa-ai-workflow-error" role="alert">
          {error}
        </p>
      )}
      {notice && (
        <p className="mwa-ai-workflow-note" role="status">
          {notice}
        </p>
      )}
    </>
  );
}
function useAction() {
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [notice, setNotice] = useState('');
  async function run(fn) {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await fn();
    } catch (e) {
      setError(e?.message || 'Please try again.');
    } finally {
      setBusy(false);
    }
  }
  return { busy, error, notice, setNotice, run };
}
// The same topics as the contact form, so each enquiry reaches its team.
const CONTACT_TOPICS = [
  'General enquiry',
  'Community feedback',
  'Volunteering',
  'Membership',
  'Tutoring',
  'Saturday School',
  'Counselling',
  'Community support',
  'Cemetery services',
  'Resident Aalim'
];
function ContactFlow({ topic, onClose }) {
  const [step, setStep] = useState('details'),
    [value, setValue] = useState({
      name: '',
      email: '',
      topic: CONTACT_TOPICS.includes(topic) ? topic : 'General enquiry',
      message: '',
      mobile: '',
      contactWay: CONTACT_WAYS[0],
      callTime: CALL_TIMES[0]
    }),
    [reference, setReference] = useState('');
  const requestId = useRef(crypto.randomUUID()),
    { busy, error, notice, run } = useAction(),
    service = isServiceTopic(value.topic);
  const set = (key, v) => {
    setValue((current) => ({ ...current, [key]: v }));
    requestId.current = crypto.randomUUID();
  };
  async function submit() {
    const response = await fetch('/api/enquiries/submit', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(await appCheckHeaders()) },
      body: JSON.stringify({
        name: value.name,
        email: value.email,
        topic: value.topic,
        ...(service
          ? { mobile: value.mobile, contactWay: value.contactWay, callTime: value.callTime }
          : {}),
        message:
          topic && !CONTACT_TOPICS.includes(topic)
            ? topic + ' enquiry: ' + value.message
            : value.message,
        website: '',
        requestId: requestId.current
      })
    });
    const data = await response.json();
    if (!response.ok) throw Error(data.error || 'Your enquiry could not be sent.');
    setReference(data.reference);
    setStep('done');
  }
  return (
    <section className="mwa-ai-workflow">
      <Heading
        title={topic === 'General enquiry' ? 'Contact MWA' : 'Ask about ' + topic}
        onClose={onClose}
      />
      <Message error={error} notice={notice} />
      {step === 'details' && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            setStep('review');
          }}
        >
          <p>
            Tell me what you need. The approved MWA Admin Team will receive your enquiry and can
            reply by email.
          </p>
          <label>
            Your name
            <input
              required
              maxLength={120}
              autoComplete="name"
              value={value.name}
              onChange={(e) => set('name', e.target.value)}
            />
          </label>
          <label>
            Your email
            <input
              required
              type="email"
              maxLength={254}
              autoComplete="email"
              value={value.email}
              onChange={(e) => set('email', e.target.value)}
            />
          </label>
          <label>
            Topic
            <select value={value.topic} onChange={(e) => set('topic', e.target.value)}>
              {CONTACT_TOPICS.map((item) => (
                <option key={item}>{item}</option>
              ))}
            </select>
          </label>
          {service && (
            <>
              <label>
                Your mobile number
                <input
                  required
                  type="tel"
                  maxLength={25}
                  pattern={MOBILE_PATTERN}
                  title="Enter your mobile number, for example 0400 000 000"
                  autoComplete="tel"
                  value={value.mobile}
                  onChange={(e) => set('mobile', e.target.value)}
                />
              </label>
              <label>
                How should we contact you?
                <select
                  value={value.contactWay}
                  onChange={(e) => set('contactWay', e.target.value)}
                >
                  {CONTACT_WAYS.map((item) => (
                    <option key={item}>{item}</option>
                  ))}
                </select>
              </label>
              <label>
                Best time to call (optional)
                <select value={value.callTime} onChange={(e) => set('callTime', e.target.value)}>
                  {CALL_TIMES.map((item) => (
                    <option key={item}>{item}</option>
                  ))}
                </select>
              </label>
            </>
          )}
          <label>
            What would you like to ask?
            <textarea
              required
              minLength={5}
              maxLength={10000}
              value={value.message}
              onChange={(e) => set('message', e.target.value)}
            />
          </label>
          <button type="submit">Review enquiry</button>
        </form>
      )}
      {step === 'review' && (
        <div className="mwa-ai-workflow-review">
          <p>Check your message before sending.</p>
          <dl>
            <dt>Name</dt>
            <dd>{value.name}</dd>
            <dt>Email</dt>
            <dd>{value.email}</dd>
            <dt>Topic</dt>
            <dd>{value.topic}</dd>
            {service && (
              <>
                <dt>Mobile</dt>
                <dd>{value.mobile}</dd>
                <dt>Preferred contact</dt>
                <dd>{value.contactWay}</dd>
                <dt>Best time to call</dt>
                <dd>{value.callTime}</dd>
              </>
            )}
            <dt>Message</dt>
            <dd>{value.message}</dd>
          </dl>
          <div className="mwa-ai-workflow-actions">
            <button onClick={() => setStep('details')}>Edit</button>
            <button disabled={busy} onClick={() => run(submit)}>
              {busy ? 'Sending…' : 'Send enquiry'}
            </button>
          </div>
        </div>
      )}
      {step === 'done' && (
        <div className="mwa-ai-workflow-success" role="status">
          <strong>Enquiry received</strong>
          <p>
            Reference: {reference}.{' '}
            {service ? 'The team will contact you.' : 'The team will respond by email.'}
          </p>
          <button onClick={onClose}>Return to Khadim</button>
        </div>
      )}
    </section>
  );
}
function RegistrationFlow({ onClose }) {
  const [items, setItems] = useState([]),
    [next, setNext] = useState(''),
    [form, setForm] = useState(null),
    [answers, setAnswers] = useState({}),
    [step, setStep] = useState(0),
    [reference, setReference] = useState(''),
    [loading, setLoading] = useState(true);
  const requestId = useRef(crypto.randomUUID()),
    { busy, error, notice, setNotice, run } = useAction();
  useEffect(() => {
    let active = true;
    registrationApi()
      .then((data) => {
        if (active) {
          setItems(data.items);
          setNext(data.next);
        }
      })
      .catch((e) => {
        if (active) setNotice(e.message);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);
  async function more() {
    const data = await registrationApi('?after=' + encodeURIComponent(next));
    setItems((current) => [...current, ...data.items]);
    setNext(data.next);
  }
  async function choose(item) {
    const data = await registrationApi('/' + item.id);
    if (!isFormOpen(data.form)) throw Error('This form is no longer accepting responses.');
    setForm(data.form);
    setStep(0);
    setAnswers({});
  }
  function advance() {
    const field = form.fields[step];
    const errors = validateAnswers([field], answers);
    if (Object.keys(errors).length) throw Error(errors[field.id] || 'Please answer this question.');
    setStep(step + 1);
  }
  async function submit() {
    if (!isFormOpen(form)) throw Error('This form has closed.');
    const errors = validateAnswers(form.fields, answers);
    if (Object.keys(errors).length) throw Error('Please check the answers before submitting.');
    const data = await registrationApi('/' + form.id + '/submit', {
      method: 'POST',
      body: JSON.stringify({
        revision: form.revision,
        requestId: requestId.current,
        answers,
        website: ''
      })
    });
    setReference(data.reference);
  }
  return (
    <section className="mwa-ai-workflow">
      <Heading title="Community registration" onClose={onClose} />
      <Message error={error} notice={notice} />
      {!form && (
        <>
          <p>Choose an open public registration. I’ll ask its published questions one at a time.</p>
          {loading ? (
            <p role="status">Loading open forms…</p>
          ) : (
            items
              .filter((item) => isFormOpen(item))
              .map((item) => (
                <button key={item.id} onClick={() => run(() => choose(item))}>
                  {item.title}
                </button>
              ))
          )}
          {!loading && !items.filter((item) => isFormOpen(item)).length && (
            <p>No public registrations are open right now.</p>
          )}
          {next && (
            <button disabled={busy} onClick={() => run(more)}>
              Load more forms
            </button>
          )}
        </>
      )}
      {form && !reference && (
        <>
          <p>
            <strong>{form.title}</strong> ·{' '}
            {step < form.fields.length
              ? 'Question ' + (step + 1) + ' of ' + form.fields.length
              : 'Final review'}
          </p>
          {form.event && <p>Linked programme: {form.event.title}</p>}
          {step < form.fields.length ? (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                run(advance);
              }}
            >
              <AnswerField
                field={form.fields[step]}
                value={answers[form.fields[step].id]}
                onChange={(value) =>
                  setAnswers((current) => ({ ...current, [form.fields[step].id]: value }))
                }
              />
              <div className="mwa-ai-workflow-actions">
                <button
                  type="button"
                  onClick={() => setStep(Math.max(0, step - 1))}
                  disabled={step === 0}
                >
                  Previous
                </button>
                <button type="submit">Next</button>
              </div>
            </form>
          ) : (
            <div className="mwa-ai-workflow-review">
              <p>
                Review your answers. They will go to authorised Form Builder staff when you confirm.
              </p>
              <dl>
                {form.fields.map((field) => (
                  <React.Fragment key={field.id}>
                    <dt>{field.label}</dt>
                    <dd>
                      {typeof answers[field.id] === 'boolean'
                        ? answers[field.id]
                          ? 'Agreed'
                          : 'No'
                        : Array.isArray(answers[field.id])
                          ? answers[field.id].join(', ')
                          : String(answers[field.id] ?? '—')}
                    </dd>
                  </React.Fragment>
                ))}
              </dl>
              <div className="mwa-ai-workflow-actions">
                <button onClick={() => setStep(0)}>Edit answers</button>
                <button disabled={busy} onClick={() => run(submit)}>
                  {busy ? 'Submitting…' : 'Submit registration'}
                </button>
              </div>
            </div>
          )}
        </>
      )}
      {reference && (
        <div className="mwa-ai-workflow-success" role="status">
          <strong>Response received</strong>
          <p>Your reference is {reference}.</p>
          <button onClick={onClose}>Return to Khadim</button>
        </div>
      )}
    </section>
  );
}
function DonationFlow({ fund: initialFund, mode, onClose }) {
  const [step, setStep] = useState('details'),
    [data, setData] = useState({
      donationMode: mode || 'one_off',
      name: '',
      email: '',
      mobile: '',
      fund: initialFund || 'General Donation',
      amount: initialFund === '313 Contribution' ? '100' : '50',
      notes: '',
      niaz: { scope: '', date: '', eventId: '', publicConsent: false },
      khums: { marja: '', type: '' },
      fitra: { category: '' },
      recurring: { amount: '', frequency: '', firstDate: '' }
    }),
    [events, setEvents] = useState([]),
    [authorised, setAuthorised] = useState(false);
  const requestId = useRef(crypto.randomUUID()),
    { busy, error, notice, setNotice, run } = useAction();
  const set = (key, value) => {
    setData((current) => ({ ...current, [key]: value }));
    setAuthorised(false);
    requestId.current = crypto.randomUUID();
  };
  const nested = (key, field, value) => {
    setData((current) => ({
      ...current,
      ...(key === 'niaz' && field === 'scope' && value === 'event'
        ? { donationMode: 'one_off' }
        : {}),
      [key]: { ...current[key], [field]: value }
    }));
    setAuthorised(false);
    requestId.current = crypto.randomUUID();
  };
  const recurring = data.donationMode !== 'one_off',
    specific = data.fund === 'Niaz Contribution' && data.niaz.scope === 'event';
  async function findEvents() {
    if (!data.niaz.date) throw Error('Choose a date.');
    const response = await fetch(
      '/api/donations/events?date=' + encodeURIComponent(data.niaz.date)
    );
    const result = await response.json();
    if (!response.ok) throw Error(result.error || 'Could not find programmes.');
    setEvents(result.events);
    setNotice(
      result.events.length
        ? 'Choose the public programme for your Niaz donation.'
        : 'No eligible programme was found on this date.'
    );
  }
  function review() {
    if (!data.name.trim() || !data.email.trim()) throw Error('Enter your name and email.');
    if (specific && !data.niaz.eventId) throw Error('Choose a public programme.');
    if (specific && recurring) throw Error('Event-specific Niaz donations are one-off only.');
    if (
      recurring &&
      (!data.recurring.amount || !data.recurring.frequency || !data.recurring.firstDate)
    )
      throw Error('Choose a recurring amount, frequency and first date.');
    if (recurring && data.recurring.firstDate < today())
      throw Error('First recurring payment date cannot be earlier than today.');
    setStep('review');
  }
  async function checkout() {
    if (recurring && !authorised) throw Error('Tick the recurring payment authorisation first.');
    const body = {
      ...data,
      recurringOptIn: recurring,
      amount: data.donationMode === 'recurring_only' ? null : data.amount,
      recurring: recurring ? data.recurring : null,
      requestId: requestId.current
    };
    const response = await fetch('/api/donations/checkout', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(await appCheckHeaders()) },
      body: JSON.stringify(body)
    });
    const result = await response.json();
    if (!response.ok) throw Error(result.error || 'Could not open Stripe checkout.');
    const url = new URL(result.url);
    if (url.origin !== 'https://checkout.stripe.com') throw Error('Unexpected checkout address.');
    location.assign(url.href);
  }
  return (
    <section className="mwa-ai-workflow">
      <Heading title="Prepare a donation" onClose={onClose} />
      <Message error={error} notice={notice} />
      {step === 'details' && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            run(review);
          }}
        >
          <p>
            This is a sandbox donation. No real money moves. I’ll collect your choices, then open
            Stripe’s secure test checkout. Enter card details only on Stripe.
          </p>
          <label>
            One-off, recurring or both?
            <select value={data.donationMode} onChange={(e) => set('donationMode', e.target.value)}>
              <option value="one_off">One-off</option>
              <option value="recurring_only">Recurring only</option>
              <option value="both">One-off and recurring</option>
            </select>
          </label>
          <label>
            Your name
            <input
              required
              maxLength={100}
              value={data.name}
              onChange={(e) => set('name', e.target.value)}
              autoComplete="name"
            />
          </label>
          <label>
            Your email
            <input
              required
              type="email"
              maxLength={254}
              value={data.email}
              onChange={(e) => set('email', e.target.value)}
              autoComplete="email"
            />
          </label>
          <label>
            Mobile (optional)
            <input
              type="tel"
              maxLength={25}
              value={data.mobile}
              onChange={(e) => set('mobile', e.target.value)}
              autoComplete="tel"
            />
          </label>
          <label>
            Donation type
            <select
              value={data.fund}
              onChange={(e) => {
                set('fund', e.target.value);
                setEvents([]);
              }}
            >
              {funds.map((value) => (
                <option key={value}>{value}</option>
              ))}
            </select>
          </label>
          {data.fund === 'Niaz Contribution' && (
            <>
              <label>
                Niaz allocation
                <select
                  required
                  value={data.niaz.scope}
                  onChange={(e) => nested('niaz', 'scope', e.target.value)}
                >
                  <option value="">Choose</option>
                  <option value="general">General Niaz</option>
                  <option value="event">Specific event</option>
                </select>
              </label>
              {specific && (
                <>
                  <label>
                    Programme date
                    <input
                      type="date"
                      required
                      value={data.niaz.date}
                      onChange={(e) => {
                        nested('niaz', 'date', e.target.value);
                        nested('niaz', 'eventId', '');
                        setEvents([]);
                      }}
                    />
                  </label>
                  <button type="button" onClick={() => run(findEvents)}>
                    Find programmes
                  </button>
                  {events.map((event) => (
                    <label className="mwa-ai-workflow-choice" key={event.id}>
                      <input
                        type="radio"
                        name="donation-event"
                        checked={data.niaz.eventId === event.id}
                        onChange={() => nested('niaz', 'eventId', event.id)}
                      />
                      {event.title}
                    </label>
                  ))}
                  <label className="mwa-ai-workflow-choice">
                    <input
                      type="checkbox"
                      checked={data.niaz.publicConsent}
                      onChange={(e) => nested('niaz', 'publicConsent', e.target.checked)}
                    />
                    <span>
                      Show my name with this TEST donation on the public programme card. Leave
                      unchecked to keep my name private.
                    </span>
                  </label>
                </>
              )}
            </>
          )}
          {data.fund === 'Khums Contribution' && (
            <>
              <label>
                Marja
                <select
                  required
                  value={data.khums.marja}
                  onChange={(e) => nested('khums', 'marja', e.target.value)}
                >
                  <option value="">Choose</option>
                  <option>Ayatullah Syed Ali Sistani</option>
                  <option>Ayatullah Syed Ali Khamenei</option>
                </select>
              </label>
              <label>
                Khums type
                <select
                  required
                  value={data.khums.type}
                  onChange={(e) => nested('khums', 'type', e.target.value)}
                >
                  <option value="">Choose</option>
                  <option>Sehm-e-Imam</option>
                  <option>Sehm-e-Sadat</option>
                  <option>Both Sehm</option>
                </select>
              </label>
            </>
          )}
          {data.fund === 'Fitra' && (
            <label>
              Fitra category
              <select
                required
                value={data.fitra.category}
                onChange={(e) => nested('fitra', 'category', e.target.value)}
              >
                <option value="">Choose</option>
                <option>Syed</option>
                <option>Non-Syed</option>
              </select>
            </label>
          )}
          {data.donationMode !== 'recurring_only' && (
            <label>
              One-off amount (AUD)
              <input
                required
                type="number"
                min="1"
                max="100000"
                step=".01"
                value={data.amount}
                onChange={(e) => set('amount', e.target.value)}
              />
            </label>
          )}
          {recurring && !specific && (
            <>
              <label>
                Recurring amount (AUD)
                <input
                  required
                  type="number"
                  min="1"
                  max="100000"
                  step=".01"
                  value={data.recurring.amount}
                  onChange={(e) => nested('recurring', 'amount', e.target.value)}
                />
              </label>
              <label>
                Frequency
                <select
                  required
                  value={data.recurring.frequency}
                  onChange={(e) => nested('recurring', 'frequency', e.target.value)}
                >
                  <option value="">Choose</option>
                  {['weekly', 'fortnightly', 'monthly', 'yearly'].map((value) => (
                    <option key={value}>{value}</option>
                  ))}
                </select>
              </label>
              <label>
                First recurring date
                <input
                  required
                  type="date"
                  min={today()}
                  value={data.recurring.firstDate}
                  onChange={(e) => nested('recurring', 'firstDate', e.target.value)}
                />
              </label>
            </>
          )}
          <label>
            Anything you would like to note about your donation? (optional)
            <textarea
              maxLength={2000}
              value={data.notes}
              onChange={(e) => set('notes', e.target.value)}
            />
          </label>
          <button type="submit" disabled={busy}>
            Review donation
          </button>
        </form>
      )}
      {step === 'review' && (
        <div className="mwa-ai-workflow-review">
          <p>Check the amounts carefully. Payment has not happened yet.</p>
          <dl>
            <dt>Fund</dt>
            <dd>{data.fund}</dd>
            <dt>Donor</dt>
            <dd>
              {data.name} · {data.email}
            </dd>
            <dt>One-off</dt>
            <dd>{data.donationMode === 'recurring_only' ? 'None' : '$' + data.amount}</dd>
            <dt>Recurring</dt>
            <dd>
              {recurring
                ? '$' +
                  data.recurring.amount +
                  ' ' +
                  data.recurring.frequency +
                  ' from ' +
                  data.recurring.firstDate
                : 'None'}
            </dd>
            {specific && (
              <>
                <dt>Event</dt>
                <dd>{events.find((item) => item.id === data.niaz.eventId)?.title}</dd>
              </>
            )}
          </dl>
          {recurring && (
            <label className="mwa-ai-workflow-choice">
              <input
                type="checkbox"
                checked={authorised}
                onChange={(e) => setAuthorised(e.target.checked)}
              />
              <span>
                I explicitly authorise recurring sandbox payments of {'$' + data.recurring.amount}{' '}
                {data.recurring.frequency} starting {data.recurring.firstDate}, until cancelled.
              </span>
            </label>
          )}
          <div className="mwa-ai-workflow-actions">
            <button type="button" onClick={() => setStep('details')}>
              Edit
            </button>
            <button
              type="button"
              disabled={busy || (recurring && !authorised)}
              onClick={() => run(checkout)}
            >
              {busy ? 'Opening Stripe…' : 'Continue to Stripe test checkout'}
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
function AppearanceFlow({ onClose, onOpenAppearance }) {
  return (
    <section className="mwa-ai-workflow">
      <Heading title="Appearance" onClose={onClose} />
      <p>
        Choose a palette, light or dark mode, and a comfortable text size in MWA’s Appearance panel.
        Your choices are saved on this device.
      </p>
      <button onClick={onOpenAppearance}>Open Appearance settings</button>
    </section>
  );
}
export default function KhadimExtraWorkflows({ action, onClose, onOpenAppearance }) {
  if (action.kind === 'contact') return <ContactFlow topic={action.topic} onClose={onClose} />;
  if (action.kind === 'registration') return <RegistrationFlow onClose={onClose} />;
  if (action.kind === 'donation')
    return <DonationFlow fund={action.fund} mode={action.mode} onClose={onClose} />;
  if (action.kind === 'appearance')
    return <AppearanceFlow onClose={onClose} onOpenAppearance={onOpenAppearance} />;
  return null;
}
