import { useCallback, useEffect, useState } from 'react';
import { auth } from '../firebase/firebase.js';
import './notification-settings.css';
async function api(body) {
  const user = auth.currentUser;
  if (!user) throw Error('Sign in again.');
  const response = await fetch('/api/khadim-settings', {
    method: body ? 'POST' : 'GET',
    cache: 'no-store',
    headers: {
      Authorization: 'Bearer ' + (await user.getIdToken()),
      ...(body ? { 'Content-Type': 'application/json' } : {})
    },
    ...(body ? { body: JSON.stringify(body) } : {})
  });
  const result = await response.json();
  if (!response.ok) throw Error(result.error || 'MWA Khadim settings could not be loaded.');
  return result;
}
// Shown after a save, so nobody taps again wondering whether it worked.
const SPEAKERS = [
  {
    key: 'ashEnabled',
    title: 'OpenAI voice (Cedar)',
    help: 'The voice MWA chose for English and Urdu. When it is on, Cedar always speaks first.'
  },
  {
    key: 'googleVoiceEnabled',
    title: 'Google voice',
    help: 'With Cedar also on, Google speaks a reply only if Cedar fails. With Cedar off, Google speaks every reply.'
  }
];
export const whoSpeaks = ({ ashEnabled, googleVoiceEnabled }) =>
  ashEnabled
    ? googleVoiceEnabled
      ? 'Cedar speaks. Google is the backup, so visitors may now and then hear a different voice.'
      : 'Only Cedar speaks. If he fails, that reply stays as text.'
    : googleVoiceEnabled
      ? 'Only the Google voice speaks.'
      : 'Nobody speaks. Visitors can still ask by microphone and read the reply.';
export const savedMessage = (change, settings) =>
  'aalimBoardEnabled' in change
    ? settings.aalimBoardEnabled
      ? 'Saved. The Aalim Q&A Board is open to everyone.'
      : 'Saved. The Aalim Q&A Board is closed, and Khadim no longer uses it.'
    : 'questionsEnabled' in change
      ? settings.questionsEnabled
        ? 'Saved. New questions are now kept for 30 days.'
        : 'Saved. New questions are no longer kept. Those already kept are deleted after 30 days.'
      : 'sistaniEnabled' in change
        ? settings.sistaniEnabled
          ? 'Saved. Khadim now answers religious questions from Sistani.org.'
          : 'Saved. Khadim now sends religious questions to the Resident Aalim.'
        : 'ashEnabled' in change || 'googleVoiceEnabled' in change
          ? 'Saved. ' + whoSpeaks(settings)
          : 'voiceEnabled' in change
            ? settings.voiceEnabled
              ? settings.enabled
                ? 'Saved. Voice is on. Open Khadim on the website to see the microphone.'
                : 'Saved. Voice is on, but stays unavailable while MWA Khadim is off.'
              : 'Saved. Voice is off.'
            : 'Saved. MWA Khadim is ' + (settings.enabled ? 'on.' : 'off.');
export function KhadimSwitch({ settings, busy, onChange }) {
  return (
    <article className="notification-rule">
      <div className="notification-row">
        <h3>MWA Khadim</h3>
        <label className="notification-check">
          <input
            type="checkbox"
            role="switch"
            aria-label="MWA Khadim on the public website"
            aria-describedby="khadim-switch-help"
            checked={settings.enabled}
            disabled={busy}
            onChange={(e) => onChange({ enabled: e.target.checked })}
          />{' '}
          {settings.enabled ? 'On' : 'Off'}
        </label>
      </div>
      <p id="khadim-switch-help">
        When off, new questions are refused straight away and the helper is hidden the next time a
        page loads. Website forms keep working.
      </p>
      <p>
        Questions answered today: {settings.usage.today} of {settings.usage.limit}. The count resets
        at midnight Sydney time.{' '}
        {settings.questionsEnabled
          ? 'Questions are kept for 30 days; answers are not.'
          : 'Conversations are not stored.'}
      </p>
      <div className="notification-row">
        <h3>Answers from Sistani.org</h3>
        <label className="notification-check">
          <input
            type="checkbox"
            role="switch"
            aria-label="Religious answers from Sistani.org"
            aria-describedby="khadim-sistani-help"
            checked={settings.sistaniEnabled}
            disabled={busy}
            onChange={(e) => onChange({ sistaniEnabled: e.target.checked })}
          />{' '}
          {settings.sistaniEnabled ? 'On' : 'Off'}
        </label>
      </div>
      <p id="khadim-sistani-help">
        When on, Khadim asks once in a chat about taqleed, then gives a short summary with a link to
        the exact ruling. Turn it on only after the Resident Aalim has tested the answers. When off,
        religious questions go to the Resident Aalim.
      </p>
      <div className="notification-row">
        <h3>Aalim Q&amp;A Board</h3>
        <label className="notification-check">
          <input
            type="checkbox"
            role="switch"
            aria-label="Aalim Q&A Board on the public website"
            aria-describedby="khadim-aalim-board-help"
            checked={settings.aalimBoardEnabled === true}
            disabled={busy || !settings.mayChangeBoard}
            onChange={(e) => onChange({ aalimBoardEnabled: e.target.checked })}
          />{' '}
          {settings.aalimBoardEnabled ? 'On' : 'Off'}
        </label>
      </div>
      <p id="khadim-aalim-board-help">
        When on, everyone can read the Resident Aalim’s published answers. If Khadim finds no clear
        answer on Sistani.org, he looks there, or offers to send him the question. Khadim does this
        only while Answers from Sistani.org is also on. Only the Resident Aalim and the Super Admin
        can write or change answers, and only the Super Admin can use this switch.
        {settings.mayChangeBoard && (
          <>
            {' '}
            <a href="/aalim-board/answers/" className="text-link">
              Open the questions
            </a>
          </>
        )}
      </p>
      <div className="notification-row">
        <h3>Keep questions</h3>
        <label className="notification-check">
          <input
            type="checkbox"
            role="switch"
            aria-label="Keep the questions visitors ask for 30 days"
            aria-describedby="khadim-questions-help"
            checked={settings.questionsEnabled}
            disabled={busy}
            onChange={(e) => onChange({ questionsEnabled: e.target.checked })}
          />{' '}
          {settings.questionsEnabled ? 'On' : 'Off'}
        </label>
      </div>
      <p id="khadim-questions-help">
        When on, the words of each question are kept for 30 days and listed below, so you can see
        what Khadim could not answer. The chat tells visitors this first.
      </p>
      <div className="notification-row">
        <h3>Voice</h3>
        <label className="notification-check">
          <input
            type="checkbox"
            role="switch"
            aria-label="MWA Khadim voice on the public website"
            aria-describedby="khadim-voice-help"
            checked={settings.voiceEnabled}
            disabled={busy}
            onChange={(e) => onChange({ voiceEnabled: e.target.checked })}
          />{' '}
          {settings.voiceEnabled ? 'On' : 'Off'}
        </label>
      </div>
      <p id="khadim-voice-help">
        Lets visitors ask by microphone and hear the reply in English or Urdu. Typed questions keep
        working when voice is off.
        {settings.voiceEnabled && !settings.enabled
          ? ' Voice is not available while MWA Khadim is off.'
          : ''}
      </p>
      {SPEAKERS.map(({ key, title, help }) => (
        <div key={key}>
          <div className="notification-row">
            <h3>{title}</h3>
            <label className="notification-check">
              <input
                type="checkbox"
                role="switch"
                aria-label={title + ' for spoken replies'}
                aria-describedby={'khadim-' + key}
                checked={settings[key]}
                disabled={busy}
                onChange={(e) => onChange({ [key]: e.target.checked })}
              />{' '}
              {settings[key] ? 'On' : 'Off'}
            </label>
          </div>
          <p id={'khadim-' + key}>{help}</p>
        </div>
      ))}
      <p>
        <strong>Now:</strong>{' '}
        {settings.voiceEnabled && settings.enabled
          ? whoSpeaks(settings)
          : 'Voice is off, so these two switches have no effect yet.'}
      </p>
      <p>
        Spoken replies today: {settings.voiceUsage.today} of {settings.voiceUsage.limit}. Recordings
        are sent to Google to be written down and are not stored by MWA.
      </p>
      {settings.updatedAt && (
        <p>
          Last changed{' '}
          {new Date(settings.updatedAt).toLocaleString('en-AU', { timeZone: 'Australia/Sydney' })}.
          See the Audit log for who changed it.
        </p>
      )}
    </article>
  );
}
export default function KhadimSettings({ request = api }) {
  const [settings, setSettings] = useState(null),
    [busy, setBusy] = useState(true),
    [error, setError] = useState(''),
    // The switch moves at once and returns to the saved state if saving fails.
    [change, setChange] = useState(null),
    [saved, setSaved] = useState('');
  const run = useCallback(
    async (body, requested = null) => {
      setBusy(true);
      setError('');
      setSaved('');
      setChange(requested);
      try {
        const next = await request(body);
        setSettings(next);
        if (requested) setSaved(savedMessage(requested, next));
      } catch (e) {
        setError(e.message || 'Please try again.');
      } finally {
        setChange(null);
        setBusy(false);
      }
    },
    [request]
  );
  useEffect(() => {
    run();
  }, [run]);
  return (
    <div className="notification-settings" aria-busy={busy}>
      <h2>MWA Khadim</h2>
      <p>Control the public website helper. It only uses information visitors can already see.</p>
      {error && (
        <p role="alert">
          {error}{' '}
          <button type="button" className="lb lb-default" disabled={busy} onClick={() => run()}>
            Reload
          </button>
        </p>
      )}
      <p role="status">{change ? 'Saving…' : saved}</p>
      {settings ? (
        <KhadimSwitch
          settings={{ ...settings, ...change }}
          busy={busy}
          onChange={(requested) =>
            run(
              {
                enabled: settings.enabled,
                voiceEnabled: settings.voiceEnabled,
                ashEnabled: settings.ashEnabled,
                googleVoiceEnabled: settings.googleVoiceEnabled,
                sistaniEnabled: settings.sistaniEnabled,
                aalimBoardEnabled: settings.aalimBoardEnabled,
                questionsEnabled: settings.questionsEnabled,
                revision: settings.revision,
                ...requested
              },
              requested
            )
          }
        />
      ) : (
        busy && <p role="status">Loading…</p>
      )}
    </div>
  );
}
