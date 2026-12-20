import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowUpRight,
  BookOpen,
  Mic,
  Send,
  Square,
  Volume2,
  VolumeX,
  X,
  RotateCcw
} from 'lucide-react';
import './mwa-assistant.css';
import FloatingLauncher, { readLauncherPreference } from './FloatingLauncher.jsx';
import { safeAssistantHref } from './mwa-assistant-links.mjs';
import KhadimPublicWorkflow from './KhadimPublicWorkflow.jsx';
import KhadimExtraWorkflows from './KhadimExtraWorkflows.jsx';
import { publicAction } from './mwa-assistant-actions.mjs';
import { loadCues } from './khadim-cues.mjs';
import { CHAT_IDLE_MS } from './mwa-assistant-session.mjs';
function AssistantName() {
  return (
    <span className="mwa-khadim-name">
      <span>MWA</span> <span className="mwa-khadim-script">Khadim</span>
    </span>
  );
}
const voiceStatus = {
  starting: 'Allow the microphone when your browser asks…',
  holding: 'Listening… let go to send.',
  recording: 'Listening… tap the red button to send.',
  thinking: 'Let me check…',
  preparing: 'Preparing the spoken reply…',
  speaking: 'Speaking…'
};
// A press shorter than this is a tap: listening goes on until the next tap.
const HOLD_MS = 350;
const microphoneProblem = (problem) =>
  ({
    NotAllowedError:
      'The microphone is blocked. Allow it in your browser settings, or type your question.',
    NotFoundError: 'No microphone was found. Please type your question.'
  })[problem.name] ||
  problem.message ||
  'The microphone could not be used. Please type your question.';
const NOT_HEARD = 'I did not hear any words. Please try again or type your question.';
const isGuide = (link) => /^guide-/.test(link.id);
// The approved guide a how-to answer came from, opened at the right page.
export function GuideLink({ links }) {
  const link = (links || []).find((item) => isGuide(item) && safeAssistantHref(item.href));
  if (!link) return null;
  return (
    <a href={link.href} target="_blank" rel="noopener" className="mwa-ai-guide">
      <BookOpen size={16} aria-hidden="true" />
      Open the full guide: {link.title}
    </a>
  );
}
// One clear next step under each reply: the guided form when Khadim has one, otherwise the page.
export function MainButton({ links, onStart, onLeave }) {
  const link = (links || []).find((item) => !isGuide(item) && safeAssistantHref(item.href));
  if (!link) return null;
  const action = publicAction(link.id, link.booking);
  if (action && (action.kind !== 'contact' || link.id === 'contact'))
    return (
      <button type="button" className="mwa-ai-start-action" onClick={() => onStart(action)}>
        {action.label}
      </button>
    );
  return (
    <a href={link.href} onClick={onLeave}>
      {link.title}
      <ArrowUpRight size={16} aria-hidden="true" />
    </a>
  );
}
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
    [muted, setMuted] = useState(false),
    [usedVoice, setUsedVoice] = useState(false);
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
    mute = useRef(false),
    speaking = useRef('en'),
    // When the microphone button went down, or 0 while it is up.
    pressed = useRef(0),
    cues = useRef(null);
  function quiet() {
    listening.current++;
    voice?.cancel();
    voice?.stopSpeaking();
    setVoiceState('');
  }
  // Stop also drops a question that is still being answered, such as one that was misheard.
  function stopAll() {
    quiet();
    if (!pending.current) return;
    generation.current++;
    pending.current = false;
    setBusy(false);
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
    pressed.current = 0;
    setVoiceState('thinking');
    try {
      const audio = await voice.finish();
      if (current !== listening.current) return;
      if (audio) await put({ audio });
      else {
        setVoiceState('');
        setError(NOT_HEARD);
      }
    } catch (problem) {
      if (current !== listening.current) return;
      setVoiceState('');
      setError(problem.message || 'That could not be used. Please type your question.');
    }
  }
  async function startListening() {
    stopAll();
    const current = listening.current;
    setError('');
    setVoiceState('starting');
    setUsedVoice(true);
    try {
      const started = await voice.record(
        () => {
          if (current === listening.current) stopListening();
        },
        () => pressed.current > 0
      );
      if (started && current === listening.current)
        setVoiceState(pressed.current ? 'holding' : 'recording');
    } catch (problem) {
      if (current !== listening.current) return;
      setVoiceState('');
      setError(microphoneProblem(problem));
    }
  }
  const isListening = ['holding', 'recording'].includes(voiceState),
    canPress = !['starting', 'holding'].includes(voiceState);
  function press(event) {
    if (event.button !== 0 || !event.isPrimary || !canPress) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    if (voiceState === 'recording') return stopListening();
    pressed.current = Date.now();
    startListening();
  }
  function letGo(event) {
    if (!pressed.current) return;
    // Phones allow sound only once the finger lifts.
    voice.unlock();
    const held = Date.now() - pressed.current >= HOLD_MS;
    pressed.current = 0;
    if (voiceState !== 'holding') return;
    // An interruption, such as the browser's own question, is not the visitor finishing.
    if (held && event.type === 'pointerup') stopListening();
    else setVoiceState('recording');
  }
  function toggleMute() {
    mute.current = !mute.current;
    setMuted(mute.current);
    if (mute.current && ['thinking', 'preparing', 'speaking'].includes(voiceState)) {
      voice.stopSpeaking();
      listening.current++;
      setVoiceState('');
    }
  }
  function close() {
    quiet();
    setOpen(false);
    launcher.current?.focus();
  }
  function send(text = input) {
    text = text.trim();
    if (!text || text.length > 1000 || pending.current) return;
    setInput('');
    put({ text });
  }
  // Asks one question, typed or recorded. A recording is written down and answered together.
  async function put({ text = '', audio = null }) {
    // Khadim speaks only when the question was spoken and the visitor has not muted him.
    const aloud = Boolean(voice) && Boolean(audio || spoken.current) && !mute.current;
    spoken.current = false;
    quiet();
    if (aloud) voice.unlock();
    const turn = listening.current,
      current = ++generation.current,
      fresh = () => current === generation.current;
    pending.current = true;
    setBusy(true);
    setError('');
    if (aloud) setVoiceState('thinking');
    const history = messages.slice(-8).map((m) => ({ role: m.role, text: m.text }));
    let shown = false,
      talking = false;
    const quietEnd = () => {
      if (turn === listening.current) setVoiceState('');
    };
    const player = aloud ? voice.play(quietEnd) : null;
    // A word at once, as a person would, while the answer is prepared.
    const cue = audio && player && cues.current?.next(speaking.current);
    if (cue) player.add(cue);
    const write = (words) => {
      if (!words || !fresh()) return;
      text = words;
      setMessages((prev) => [...prev, { role: 'user', text }]);
    };
    if (!audio) write(text);
    const show = (reply) => {
      if (shown || !fresh()) return;
      if (!text) write(reply.heard);
      if (!text) throw Error(NOT_HEARD);
      shown = true;
      pending.current = false;
      setBusy(false);
      setMessages((prev) => [
        ...prev,
        { role: 'model', text: reply.answer, links: reply.links || [], cards: reply.cards || [] }
      ]);
      if (aloud && turn === listening.current) setVoiceState('preparing');
    };
    const onPart = (part) => {
      if (part.heard && !text) write(part.heard);
      if (part.reply) show(part.reply);
      if (!part.audio || !player || turn !== listening.current) return;
      if (!talking) {
        talking = true;
        setVoiceState('speaking');
      }
      player.add(part.audio);
    };
    try {
      const reply = await ask(
        {
          ...(audio ? { mode: 'ask', audio, language: speaking.current } : { message: text }),
          history,
          ...(aloud ? { spoken: true } : {})
        },
        onPart
      );
      show(reply);
      if (talking) player.end();
      else if (aloud) quietEnd();
    } catch (problem) {
      // Once the written reply is showing, a voice problem leaves it as text only.
      if (shown) {
        if (talking) player.end();
        else quietEnd();
      } else if (fresh()) {
        if (aloud && turn === listening.current) voice.stopSpeaking();
        quietEnd();
        setError(problem.message || 'Could not connect. Please try again.');
        if (text) {
          spoken.current = Boolean(audio) || aloud;
          setInput(text);
          setMessages((prev) => prev.slice(0, -1));
        }
      }
    } finally {
      if (!shown && fresh()) {
        pending.current = false;
        setBusy(false);
        // On a phone this would raise the keyboard over a spoken conversation.
        if (!audio) field.current?.focus();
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
          if (voice) cues.current ||= loadCues();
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
              {!messages.length && !busy && <h3 className="mwa-ai-welcome">How can I help you?</h3>}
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
                  {message.role === 'model' && <GuideLink links={message.links} />}
                  {message.role === 'model' && (
                    <MainButton links={message.links} onStart={startWorkflow} onLeave={close} />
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
            {voice && usedVoice && (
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
                      onClick={() => {
                        speaking.current = id;
                        setLanguage(id);
                      }}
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
                {['thinking', 'preparing', 'speaking'].includes(voiceState) && (
                  <button type="button" onClick={stopAll}>
                    <Square size={14} aria-hidden="true" />
                    Stop
                  </button>
                )}
              </div>
            )}
            {voice && usedVoice && (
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
                onChange={(e) => {
                  setInput(e.target.value);
                  if (!e.target.value) spoken.current = false;
                }}
                placeholder="Ask me anything about MWA…"
                maxLength={1000}
                rows={2}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    send();
                  }
                }}
              />
              {voice && (
                <button
                  type="button"
                  className={'mwa-ai-mic' + (isListening ? ' is-recording' : '')}
                  aria-label={isListening ? 'Finish speaking and send' : 'Ask by voice'}
                  title="Hold to talk and let go to send, or tap to start and tap to send"
                  aria-disabled={voiceState === 'starting'}
                  onContextMenu={(event) => event.preventDefault()}
                  onPointerDown={press}
                  onPointerUp={letGo}
                  onPointerCancel={letGo}
                  onLostPointerCapture={letGo}
                  onClick={(event) => {
                    // Keyboards and screen readers press without a pointer.
                    if (event.detail !== 0 || voiceState === 'starting') return;
                    if (isListening) stopListening();
                    else startListening();
                  }}
                >
                  {voiceState === 'recording' ? <Square size={22} /> : <Mic size={22} />}
                </button>
              )}
              <button type="submit" disabled={busy || !input.trim()} aria-label="Send question">
                <Send size={19} />
              </button>
            </div>
            <details className="mwa-ai-privacy">
              <summary>
                Questions go to Google AI. Don’t type personal details. <span>Privacy</span>
              </summary>
              <p>
                Public information only. AI guidance may be imperfect. Questions are sent to Google
                Cloud Gemini; enter personal details only in a guided form panel. Your chat stays in
                this browser tab until you close it, clear it or leave it unused for 30 minutes.
                {voice &&
                  ' If you use the microphone, your recording is sent to Google to be written down and MWA does not keep it. Spoken replies use a computer-generated voice.'}
              </p>
            </details>
          </form>
        )}
      </dialog>
    </div>
  );
}
