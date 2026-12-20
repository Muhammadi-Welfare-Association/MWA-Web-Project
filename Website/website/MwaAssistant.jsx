import React, { useEffect, useRef, useState } from 'react';
import { ArrowUpRight, Mic, Send, Square, Volume2, VolumeX, X, RotateCcw } from 'lucide-react';
import './mwa-assistant.css';
import FloatingLauncher, { readLauncherPreference } from './FloatingLauncher.jsx';
import { safeAssistantHref } from './mwa-assistant-links.mjs';
import KhadimPublicWorkflow from './KhadimPublicWorkflow.jsx';
import KhadimExtraWorkflows from './KhadimExtraWorkflows.jsx';
import { publicAction } from './mwa-assistant-actions.mjs';
import { CHAT_IDLE_MS } from './mwa-assistant-session.mjs';
function AssistantName() {
  return (
    <span className="mwa-khadim-name">
      <span>MWA</span> <span className="mwa-khadim-script">Khadim</span>
    </span>
  );
}
const suggestions = [
  'I want to donate for Niaz',
  'Is a hall free for my event?',
  'Where can I find the Will Form?',
  'Help me change the text size',
  'What programmes are on this week?'
];
const quickActions = [
  ['book', 'Book an event'],
  ['niaz', 'Offer Niaz'],
  ['donate', 'Donate'],
  ['forms', 'Register'],
  ['contact', 'Contact MWA']
];
const voiceStatus = {
  starting: 'Allow the microphone when your browser asks…',
  recording: 'Listening… just stop talking when you have finished.',
  writing: 'Writing down what you said…',
  sending: 'Sending in 2 seconds. Tap your words to change them.',
  check: 'Check your words below, then press Send.',
  preparing: 'Preparing the spoken reply…',
  speaking: 'Speaking…'
};
// Time to notice a mishearing before a spoken question sends itself.
const AUTO_SEND_MS = 2000;
const microphoneProblem = (problem) =>
  ({
    NotAllowedError:
      'The microphone is blocked. Allow it in your browser settings, or type your question.',
    NotFoundError: 'No microphone was found. Please type your question.'
  })[problem.name] ||
  problem.message ||
  'The microphone could not be used. Please type your question.';
const noStore = { load: () => [], save() {}, clear() {} };
export default function MwaAssistant({
  ask,
  subscribe = () => () => {},
  store = noStore,
  voice = null,
  onOpen = () => {}
}) {
  const [preference, setPreference] = useState(readLauncherPreference);
  const [open, setOpen] = useState(false),
    [messages, setMessages] = useState([]),
    [input, setInput] = useState(''),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [workflow, setWorkflow] = useState(''),
    [voiceState, setVoiceState] = useState(''),
    [language, setLanguage] = useState('en'),
    [muted, setMuted] = useState(false);
  const dialog = useRef(null),
    launcher = useRef(null),
    field = useRef(null),
    log = useRef(null),
    generation = useRef(0),
    pending = useRef(false),
    owner = useRef(undefined),
    // True while the question box holds words that were spoken.
    spoken = useRef(false),
    listening = useRef(0),
    mute = useRef(false);
  function quiet() {
    listening.current++;
    voice?.cancel();
    voice?.stopSpeaking();
    setVoiceState('');
  }
  function startWorkflow(action) {
    quiet();
    setWorkflow(action);
  }
  function clear() {
    store.clear();
    quiet();
    spoken.current = false;
    generation.current++;
    pending.current = false;
    setMessages([]);
    setInput('');
    setError('');
    setBusy(false);
    setWorkflow('');
  }
  useEffect(
    () =>
      subscribe((uid) => {
        // Until sign-in state is known nothing is restored, so one person never sees another's chat.
        if (owner.current === undefined) {
          const saved = store.load(uid);
          setMessages((current) => (current.length ? current : saved));
        } else if (owner.current !== uid) clear();
        owner.current = uid;
      }),
    [subscribe, store]
  );
  useEffect(() => {
    if (owner.current !== undefined && messages.length && !busy)
      store.save(owner.current, messages);
  }, [messages, busy, store]);
  useEffect(() => {
    if (!messages.length) return undefined;
    const idle = setTimeout(() => {
      store.clear();
      setMessages([]);
    }, CHAT_IDLE_MS);
    return () => clearTimeout(idle);
  }, [messages, store]);
  useEffect(() => {
    if (open) {
      dialog.current?.showModal();
      field.current?.focus();
    } else if (dialog.current?.open) dialog.current.close();
  }, [open]);
  useEffect(() => {
    log.current?.scrollTo({ top: log.current.scrollHeight });
  }, [messages, busy, error]);
  useEffect(() => {
    // Voice was switched off: drop any listening or speaking already under way.
    if (!voice) {
      listening.current++;
      setVoiceState('');
    }
    return () => {
      voice?.cancel();
      voice?.stopSpeaking();
    };
  }, [voice]);
  async function stopListening() {
    const current = listening.current;
    setVoiceState('writing');
    try {
      const audio = await voice.finish();
      const text = audio ? (await ask({ mode: 'listen', language, audio })).text : '';
      if (current !== listening.current) return;
      if (!text) {
        setVoiceState('');
        setError('I did not hear any words. Please try again or type your question.');
        return;
      }
      spoken.current = true;
      setInput(text);
      setVoiceState('sending');
    } catch (problem) {
      if (current !== listening.current) return;
      setVoiceState('');
      setError(problem.message || 'That could not be written down. Please type your question.');
    }
  }
  useEffect(() => {
    if (voiceState !== 'sending') return undefined;
    const timer = setTimeout(() => send(), AUTO_SEND_MS);
    return () => clearTimeout(timer);
  }, [voiceState]);
  const holdSending = () => setVoiceState((state) => (state === 'sending' ? 'check' : state));
  async function startListening() {
    quiet();
    const current = listening.current;
    setError('');
    setVoiceState('starting');
    try {
      const started = await voice.record(() => {
        if (current === listening.current) stopListening();
      });
      if (started && current === listening.current) setVoiceState('recording');
    } catch (problem) {
      if (current !== listening.current) return;
      setVoiceState('');
      setError(microphoneProblem(problem));
    }
  }
  function toggleMute() {
    mute.current = !mute.current;
    setMuted(mute.current);
    if (mute.current && ['preparing', 'speaking'].includes(voiceState)) quiet();
  }
  function close() {
    quiet();
    setOpen(false);
    launcher.current?.focus();
  }
  async function send(text = input) {
    text = text.trim();
    if (!text || text.length > 1000 || pending.current) return;
    // Khadim speaks only when the question was spoken and the visitor has not muted it.
    const aloud = Boolean(voice) && spoken.current && !mute.current;
    spoken.current = false;
    quiet();
    if (aloud) voice.unlock();
    const turn = listening.current,
      current = ++generation.current;
    pending.current = true;
    setBusy(true);
    setError('');
    setInput('');
    const history = messages.slice(-8).map((m) => ({ role: m.role, text: m.text }));
    setMessages((prev) => [...prev, { role: 'user', text }]);
    let shown = false,
      player = null;
    const show = (reply) => {
      if (shown || current !== generation.current) return;
      shown = true;
      pending.current = false;
      setBusy(false);
      setMessages((prev) => [
        ...prev,
        { role: 'model', text: reply.answer, links: reply.links || [], cards: reply.cards || [] }
      ]);
      if (aloud && turn === listening.current) setVoiceState('preparing');
    };
    const quietEnd = () => {
      if (turn === listening.current) setVoiceState('');
    };
    const onPart = (part) => {
      if (part.reply) show(part.reply);
      if (!part.audio || turn !== listening.current) return;
      if (!player) {
        player = voice.play(quietEnd);
        setVoiceState('speaking');
      }
      player.add(part.audio);
    };
    try {
      const reply = await ask(
        { message: text, history, ...(aloud ? { spoken: true } : {}) },
        onPart
      );
      show(reply);
      if (player) player.end();
      else if (aloud) quietEnd();
    } catch (problem) {
      // Once the written reply is showing, a voice problem leaves it as text only.
      if (shown) {
        if (player) player.end();
        else quietEnd();
      } else if (current === generation.current) {
        spoken.current = aloud;
        setError(problem.message || 'Could not connect. Please try again.');
        setInput(text);
        setMessages((prev) => prev.slice(0, -1));
      }
    } finally {
      if (!shown && current === generation.current) {
        pending.current = false;
        setBusy(false);
        field.current?.focus();
      }
    }
  }
  return (
    <div className="mwa-ai">
      <FloatingLauncher
        buttonRef={launcher}
        open={open}
        onOpen={() => {
          setOpen(true);
          onOpen();
        }}
        preference={preference}
        onPreference={setPreference}
      >
        <AssistantName />
      </FloatingLauncher>
      <dialog
        ref={dialog}
        className="mwa-ai-dialog"
        aria-labelledby="mwa-ai-title"
        onCancel={(event) => {
          event.preventDefault();
          close();
        }}
        onClose={() => setOpen(false)}
      >
        <header className="mwa-ai-header">
          <span className="mwa-ai-mark">
            <span className="mwa-ai-avatar">
              <img data-cms-photo="photo_khadim" src="/images/mwa-ai-helper.jpg" alt="" />
            </span>
          </span>
          <div>
            <h2 id="mwa-ai-title">
              <AssistantName />
            </h2>
            <p>Your public MWA guide</p>
          </div>
          <button
            type="button"
            aria-label="Clear conversation"
            title="Clear conversation"
            onClick={() => {
              clear();
              field.current?.focus();
            }}
          >
            <RotateCcw size={18} />
          </button>
          <button type="button" aria-label="Close assistant" onClick={close}>
            <X size={21} />
          </button>
        </header>
        <div
          ref={log}
          className="mwa-ai-log"
          role="log"
          aria-live="polite"
          aria-relevant="additions text"
        >
          {workflow ? (
            ['booking', 'niaz'].includes(workflow.kind) ? (
              <KhadimPublicWorkflow
                key={workflow.kind}
                kind={workflow.kind}
                details={workflow.booking}
                onClose={() => setWorkflow('')}
              />
            ) : (
              <KhadimExtraWorkflows
                key={workflow.kind + workflow.fund + workflow.topic}
                action={workflow}
                onClose={() => setWorkflow('')}
                onOpenAppearance={() => {
                  setWorkflow('');
                  setOpen(false);
                  setTimeout(() => document.querySelector('#appearance-open')?.click(), 0);
                }}
              />
            )
          ) : (
            <>
              <div className="mwa-ai-welcome">
                <h3>What would you like to do?</h3>
                <p>I can help you find the right MWA form, service or resource.</p>
                <div className="mwa-ai-quick-actions" aria-label="Start a public task">
                  {quickActions.map(([id, label]) => (
                    <button key={id} type="button" onClick={() => startWorkflow(publicAction(id))}>
                      {label}
                    </button>
                  ))}
                </div>
                {!messages.length && (
                  <div className="mwa-ai-suggestions">
                    {suggestions.map((text) => (
                      <button key={text} type="button" disabled={busy} onClick={() => send(text)}>
                        {text}
                        <ArrowUpRight size={16} aria-hidden="true" />
                      </button>
                    ))}
                  </div>
                )}
              </div>
              {messages.map((message, index) => (
                <div key={index} className={'mwa-ai-message ' + message.role}>
                  <small>{message.role === 'user' ? 'You' : 'MWA Khadim'}</small>
                  <p dir="auto">{message.text}</p>
                  {message.cards?.map((card, i) => (
                    <section key={i} className="mwa-ai-card" aria-label={'From MWA: ' + card.title}>
                      <small>From MWA</small>
                      <strong>{card.title}</strong>
                      <p dir="auto">{card.text}</p>
                    </section>
                  ))}
                  {message.links?.map((link) =>
                    typeof link.href === 'string' &&
                    /^\/(?!\/)/.test(link.href) &&
                    safeAssistantHref(link.href) ? (
                      <React.Fragment key={link.id}>
                        <a href={link.href} onClick={close}>
                          {link.title}
                          <ArrowUpRight size={16} aria-hidden="true" />
                        </a>
                        {publicAction(link.id) && (
                          <button
                            type="button"
                            className="mwa-ai-start-action"
                            onClick={() => startWorkflow(publicAction(link.id, link.booking))}
                          >
                            {publicAction(link.id).label}
                          </button>
                        )}
                      </React.Fragment>
                    ) : null
                  )}
                </div>
              ))}
              {busy && (
                <p className="mwa-ai-thinking" role="status">
                  Finding the right place for you…
                </p>
              )}
              {error && (
                <p role="alert" className="mwa-ai-error">
                  {error} You can also{' '}
                  <a href="/#contact" onClick={close}>
                    contact MWA
                  </a>
                  .
                </p>
              )}
            </>
          )}
        </div>
        {!workflow && (
          <form
            className="mwa-ai-compose"
            onSubmit={(event) => {
              event.preventDefault();
              send();
            }}
          >
            {voice && (
              <div className="mwa-ai-voice">
                <div role="group" aria-label="Language you will speak">
                  {[
                    ['en', 'English'],
                    ['ur', 'اردو']
                  ].map(([id, label]) => (
                    <button
                      key={id}
                      type="button"
                      lang={id}
                      aria-pressed={language === id}
                      disabled={['starting', 'recording', 'writing'].includes(voiceState)}
                      onClick={() => setLanguage(id)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <button type="button" aria-pressed={muted} onClick={toggleMute}>
                  {muted ? (
                    <VolumeX size={16} aria-hidden="true" />
                  ) : (
                    <Volume2 size={16} aria-hidden="true" />
                  )}
                  Mute voice
                </button>
                {['preparing', 'speaking'].includes(voiceState) && (
                  <button type="button" onClick={quiet}>
                    <Square size={14} aria-hidden="true" />
                    Stop
                  </button>
                )}
              </div>
            )}
            {voice && (
              <p role="status" className="mwa-ai-voice-status">
                {voiceStatus[voiceState] || ''}
              </p>
            )}
            <label htmlFor="mwa-ai-question" className="mwa-ai-sr">
              What would you like help with?
            </label>
            <div>
              <textarea
                ref={field}
                id="mwa-ai-question"
                dir="auto"
                value={input}
                onFocus={holdSending}
                onPointerDown={holdSending}
                onChange={(e) => {
                  holdSending();
                  setInput(e.target.value);
                  if (!e.target.value) spoken.current = false;
                }}
                placeholder="Tell me what you’d like to do…"
                maxLength={1000}
                rows={2}
                onKeyDown={(e) => {
                  holdSending();
                  if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    send();
                  }
                }}
              />
              {voice && (
                <button
                  type="button"
                  className={voiceState === 'recording' ? 'is-recording' : undefined}
                  aria-label={voiceState === 'recording' ? 'Finish speaking' : 'Ask by voice'}
                  disabled={busy || ['starting', 'writing'].includes(voiceState)}
                  onClick={voiceState === 'recording' ? stopListening : startListening}
                >
                  {voiceState === 'recording' ? <Square size={19} /> : <Mic size={19} />}
                </button>
              )}
              <button type="submit" disabled={busy || !input.trim()} aria-label="Send question">
                <Send size={19} />
              </button>
            </div>
            <button
              type="button"
              className="mwa-ai-launcher-option"
              onClick={() =>
                setPreference((current) => ({ ...current, collapsed: !current.collapsed }))
              }
            >
              {preference.collapsed ? 'Show name beside helper icon' : 'Use icon-only helper'}
            </button>
            <p>
              Public information only. AI guidance may be imperfect. Questions are sent to Google
              Cloud Gemini; enter personal details only in a guided form panel. Your chat stays in
              this browser tab until you close it, clear it or leave it unused for 30 minutes.
              {voice &&
                ' If you use the microphone, your recording is sent to Google to be written down and MWA does not keep it. Spoken replies use a computer-generated voice.'}
            </p>
          </form>
        )}
      </dialog>
    </div>
  );
}
