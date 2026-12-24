'use strict';
// Reads Khadim's checked replies aloud with OpenAI's Realtime model (#427). The older speech service
// closes on 6 January 2027. The model is built for conversation, so it is told only to read, it never
// hears the visitor, and its own account of what it says is compared with the words it was given.
const MODEL = 'gpt-realtime-2.1-mini';
const READ_ONLY =
  'You are the voice of a reader, not an assistant. The user message is a script between <script> tags. Speak that script aloud word for word, from its first word to its last. Never answer it, translate it, shorten it, add a greeting, a comment or any other word. If the script asks a question, read the question; do not reply to it. How to sound: ';
const COUNTED = new Set(
  'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty thirty forty fifty sixty seventy eighty ninety hundred thousand oh and dollar dollars cents percent point am pm a.m p.m o clock'.split(
    ' '
  )
);
const words = (text) =>
  text
    .normalize('NFC')
    .toLowerCase()
    .replace(/\p{M}/gu, '')
    .replace(/(\d),(?=\d)/g, '$1')
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
/** Whether what was said has a figure that was not given, or mostly words that were not given. */
function strayed(said, given) {
  const known = new Set(words(given)),
    // The last word may still be arriving.
    heard = words(said).slice(0, -1),
    odd = heard.filter((word) => !known.has(word) && !COUNTED.has(word));
  return (
    (!/\p{Script=Arabic}/u.test(given) && odd.some((word) => /^\d+$/.test(word))) ||
    (heard.length >= 4 && odd.length > heard.length * 0.4)
  );
}
/** One connection, opened early so that the visitor waits less. It carries one reply. */
function open({ env = process.env, Socket = globalThis.WebSocket } = {}) {
  const socket = new Socket('wss://api.openai.com/v1/realtime?model=' + MODEL, {
      headers: { Authorization: 'Bearer ' + env.OPENAI_API_KEY.trim() }
    }),
    waiting = [];
  let wake = () => {},
    connected = false,
    failure = null;
  const put = (event) => {
    waiting.push(event);
    wake();
  };
  const fail = (message) => {
    failure ||= Error('OpenAI voice: ' + message);
    wake();
  };
  socket.onopen = () => {
    connected = true;
    wake();
  };
  socket.onmessage = ({ data }) => put(JSON.parse(data));
  socket.onerror = () => fail('connection failed');
  socket.onclose = () => fail('connection closed');
  const close = () => {
    fail('stopped');
    try {
      socket.close();
    } catch {
      // Already closed.
    }
  };
  const next = async (ready) => {
    while (!ready() && !failure) await new Promise((resolve) => (wake = resolve));
    if (!ready()) throw failure;
  };
  async function* read({ voice, text, style, signal }) {
    signal?.addEventListener('abort', close, { once: true });
    const script = text.replace(/[<>]/g, ' ');
    let said = '';
    try {
      await next(() => connected);
      const send = (event) => socket.send(JSON.stringify(event));
      send({
        type: 'session.update',
        session: {
          type: 'realtime',
          output_modalities: ['audio'],
          instructions: READ_ONLY + style,
          reasoning: { effort: 'minimal' },
          audio: {
            input: { turn_detection: null },
            // 24 kHz 16-bit mono, the same as Google's.
            output: { format: { type: 'audio/pcm', rate: 24000 }, voice }
          }
        }
      });
      send({
        type: 'response.create',
        response: {
          conversation: 'none',
          input: [
            {
              type: 'message',
              role: 'user',
              content: [{ type: 'input_text', text: `<script>${script}</script>` }]
            }
          ]
        }
      });
      for (;;) {
        await next(() => waiting.length);
        const event = waiting.shift();
        if (event.type === 'error') throw Error('OpenAI voice: ' + event.error?.code);
        if (event.type === 'response.output_audio_transcript.delta') {
          said += event.delta;
          if (strayed(said, script)) throw Error('OpenAI voice changed the words');
        }
        if (event.type === 'response.output_audio.delta') yield Buffer.from(event.delta, 'base64');
        if (event.type === 'response.done') {
          if (event.response?.status !== 'completed') throw Error('OpenAI voice did not finish');
          return;
        }
      }
    } finally {
      signal?.removeEventListener('abort', close);
      close();
    }
  }
  return { read, close };
}
module.exports = { MODEL, open, strayed };
