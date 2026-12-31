import { useCallback, useEffect, useState } from 'react';
import { MessageSquare } from 'lucide-react';
import { auth } from '../firebase/firebase.js';
import './notification-settings.css';
async function api(body) {
  const user = auth.currentUser;
  if (!user) throw Error('Sign in again.');
  const response = await fetch('/api/sms-settings', {
    method: body ? 'POST' : 'GET',
    cache: 'no-store',
    headers: {
      Authorization: 'Bearer ' + (await user.getIdToken()),
      ...(body ? { 'Content-Type': 'application/json' } : {})
    },
    ...(body ? { body: JSON.stringify(body) } : {})
  });
  const result = await response.json();
  if (!response.ok) throw Error(result.error || 'SMS settings could not be loaded.');
  return result;
}
const TEST = {
  waiting: 'Test SMS: waiting to be sent. This takes up to 5 minutes.',
  sent: 'Test SMS: sent. Check the phone.',
  failed: 'Test SMS: not sent. See the message from DataFlows.',
  check: 'Test SMS: it may have been sent. Check the phone.',
  limit: 'Test SMS: not sent, because the monthly limit is reached.',
  off: 'Test SMS: not sent. Set the sender name and the monthly limit first.'
};
const draftOf = (data) => ({
  senderId: data.senderId,
  monthlyLimit: String(data.monthlyLimit || ''),
  coordinatorMobiles: data.coordinatorMobiles.join(', '),
  modules: Object.fromEntries(data.modules.map(({ id, on }) => [id, on]))
});
export function SmsForm({ data, busy, onSave, onTest }) {
  const [draft, setDraft] = useState(() => draftOf(data)),
    [mobile, setMobile] = useState(''),
    set = (change) => setDraft((now) => ({ ...now, ...change })),
    ready = draft.senderId.trim() && Number(draft.monthlyLimit) > 0,
    { usage } = data;
  return (
    <article className="notification-rule sms-settings">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          onSave({
            modules: draft.modules,
            senderId: draft.senderId.trim(),
            monthlyLimit: Number(draft.monthlyLimit || 0),
            coordinatorMobiles: draft.coordinatorMobiles
              .split(',')
              .map((value) => value.trim())
              .filter(Boolean),
            revision: data.revision
          });
        }}
      >
        <label>
          Sender name
          <input
            value={draft.senderId}
            maxLength={11}
            disabled={busy}
            onChange={(e) => set({ senderId: e.target.value })}
          />
          <small>Up to 11 letters or numbers, exactly as registered with DataFlows.</small>
        </label>
        <label>
          Monthly limit (number of SMS)
          <input
            type="number"
            min="0"
            max="20000"
            step="1"
            value={draft.monthlyLimit}
            disabled={busy}
            onChange={(e) => set({ monthlyLimit: e.target.value })}
          />
          <small>
            Nothing more is sent by SMS once this is reached. The Super Admin is emailed at 80% and
            at the limit.
          </small>
        </label>
        <label>
          Reciter coordinators’ mobiles
          <input
            value={draft.coordinatorMobiles}
            inputMode="tel"
            disabled={busy}
            onChange={(e) => set({ coordinatorMobiles: e.target.value })}
          />
          <small>
            Up to four, with commas between them. When they get an SMS is chosen under Speakers &
            Reciters above. Volunteer Leads get theirs on the mobile in their own record.
          </small>
        </label>
        {data.modules.map(({ id, name }) => (
          <label key={id} className="notification-check">
            <input
              type="checkbox"
              role="switch"
              aria-label={'SMS for ' + name}
              checked={draft.modules[id]}
              disabled={busy || (!ready && !draft.modules[id])}
              onChange={(e) => set({ modules: { ...draft.modules, [id]: e.target.checked } })}
            />{' '}
            {name}: {draft.modules[id] ? 'On' : 'Off'}
          </label>
        ))}
        <p>
          Other modules send email only. They are added here, with their own email and SMS choices
          above, as SMS is connected to each one.
        </p>
        <button className="lb lb-default" disabled={busy}>
          Save SMS settings
        </button>
      </form>
      <p>
        Used this month: {usage.parts} of {data.monthlyLimit || 0} SMS. Every message is kept to
        one.
        {usage.blocked > 0 && ` ${usage.blocked} not sent because of the limit.`}
      </p>
      {usage.problem && (
        <p role="alert">
          Last message from DataFlows this month: {usage.problem}
          {usage.problemAt &&
            ' (' +
              new Date(usage.problemAt).toLocaleString('en-AU', { timeZone: 'Australia/Sydney' }) +
              ')'}
        </p>
      )}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          onTest(mobile);
        }}
      >
        <label>
          Send a test SMS to
          <input
            type="tel"
            required
            value={mobile}
            disabled={busy}
            onChange={(e) => setMobile(e.target.value)}
          />
          <small>This sends one real SMS and uses credit, even while the switches are off.</small>
        </label>
        <button
          className="lb lb-outline"
          disabled={busy || !data.senderId || !data.monthlyLimit || !mobile.trim()}
        >
          Send test
        </button>
        {data.test && <p role="status">{TEST[data.test.state] || TEST.failed}</p>}
      </form>
    </article>
  );
}
/** Super Admin only: the server refuses everyone else. */
export default function SmsSettings({ request = api }) {
  const [data, setData] = useState(null),
    [busy, setBusy] = useState(true),
    [error, setError] = useState(''),
    [saved, setSaved] = useState('');
  const run = useCallback(
    async (body, done = '') => {
      setBusy(true);
      setError('');
      setSaved('');
      try {
        setData(await request(body));
        setSaved(done);
      } catch (problem) {
        setError(problem.message || 'Please try again.');
      } finally {
        setBusy(false);
      }
    },
    [request]
  );
  useEffect(() => {
    run();
  }, [run]);
  return (
    <section className="notification-settings" aria-label="SMS settings" aria-busy={busy}>
      <div className="notification-section">
        <div className="notification-section-head">
          <span className="notification-section-icon" aria-hidden="true">
            <MessageSquare />
          </span>
          <div>
            <h3>SMS</h3>
            <p>Text messages through DataFlows. Only the Super Admin can see or change this.</p>
          </div>
          <button type="button" className="lb lb-outline" disabled={busy} onClick={() => run()}>
            Refresh
          </button>
        </div>
        {error && <p role="alert">{error}</p>}
        <p role="status">{busy ? 'Please wait…' : saved}</p>
        {data && (
          <SmsForm
            key={data.revision}
            data={data}
            busy={busy}
            onSave={(body) => run({ action: 'save', ...body }, 'SMS settings saved.')}
            onTest={(mobile) => run({ action: 'test', mobile }, 'Test requested.')}
          />
        )}
      </div>
    </section>
  );
}
