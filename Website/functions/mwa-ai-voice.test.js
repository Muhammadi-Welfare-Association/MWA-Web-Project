const test = require('node:test'),
  assert = require('node:assert/strict');
const V = require('./mwa-ai-voice'),
  A = require('./mwa-ai');
const { VOICE_LIMITS, usageDay } = require('./mwa-ai-usage');
const env = { GCLOUD_PROJECT: 'test', MWA_AI_ENABLED: 'true', MWA_AI_MODEL: 'gemini-test' };
const token = async () => 'token';
function tone(hz, seconds = 3) {
  const pcm = Buffer.alloc(Math.round(24000 * seconds) * 2);
  for (let i = 0; i < pcm.length / 2; i++) {
    const at = (2 * Math.PI * hz * i) / 24000;
    pcm.writeInt16LE(Math.round(9000 * Math.sin(at) + 4000 * Math.sin(2 * at)), i * 2);
  }
  return pcm;
}
function wav(seconds = 1, rate = 16000) {
  const size = Math.round(seconds * 32000),
    b = Buffer.alloc(44 + size);
  b.write('RIFF', 0, 'latin1');
  b.write('WAVEfmt ', 8, 'latin1');
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24);
  b.writeUInt16LE(16, 34);
  b.write('data', 36, 'latin1');
  return b.toString('base64');
}
// Server-sent events cut at awkward places, as a network may deliver them.
function streamed(pcm) {
  let text = '';
  for (let i = 0; i < pcm.length; i += 9601)
    text += `data: ${JSON.stringify({ candidates: [{ content: { parts: [{ inlineData: { data: pcm.toString('base64', i, i + 9601) } }] } }] })}\r\n\r\n`;
  const bytes = Buffer.from(text);
  return {
    ok: true,
    body: (async function* () {
      for (let i = 0; i < bytes.length; i += 5000) yield bytes.subarray(i, i + 5000);
    })()
  };
}
async function say(...voices) {
  const heard = [],
    requests = [];
  const spoke = await V.speak({
    text: 'Salaam',
    language: 'en',
    env,
    token,
    onAudio: (a) => heard.push(Buffer.from(a.data, 'base64')),
    fetcher: async (url, options) => {
      requests.push({ url, body: JSON.parse(options.body) });
      return streamed(voices[requests.length - 1]);
    }
  });
  return { spoke, heard, requests };
}
test('a male voice is streamed in pieces, complete and in order, using Puck', async () => {
  const { spoke, heard, requests } = await say(tone(120, 4));
  assert.equal(spoke, true);
  assert(heard.length > 1);
  assert(heard.every((piece) => piece.length % 2 === 0));
  assert(Buffer.concat(heard).equals(tone(120, 4)));
  const speech = requests[0].body.generationConfig.speechConfig;
  assert.equal(speech.voiceConfig.prebuiltVoiceConfig.voiceName, 'Puck');
  assert.equal(speech.languageCode, 'en-AU');
});
test('a voice that is too high is never heard: it is remade, then left as text', async () => {
  const remade = await say(tone(210), tone(120));
  assert.equal(remade.requests.length, 2);
  assert(Buffer.concat(remade.heard).equals(tone(120)));
  const never = await say(tone(210), tone(210, 1), tone(210));
  assert.deepEqual([never.spoke, never.heard.length, never.requests.length], [false, 0, 3]);
});
test('words are sent to the voice in their own script, with Urdu clock times in words', () => {
  assert.equal(V.NUMBERS.length, 59);
  assert.equal(V.pronounce('Wiladat after Maghrebain', 'en'), 'ولادت after مغربین');
  assert.equal(
    V.pronounce('کیمپس کریک میں مغرب ۸:۲۳ بجے', 'ur'),
    'Kemps Creek میں مغرب آٹھ بج کر تئیس منٹ'
  );
  assert.equal(V.pronounce('8:00 pm', 'ur'), 'آٹھ بجے');
  assert.equal(V.pronounce('Fajr and fajri', 'en'), 'فجر and fajri');
});
test('only short recordings from the microphone button are accepted', () => {
  assert(V.readWav(wav()));
  for (const bad of [undefined, '', 'not base64!', wav(0.1), wav(1, 48000), wav(25)])
    assert.throws(() => V.readWav(bad), /could not be used/);
});
function database(settings = { enabled: true, voiceEnabled: true }) {
  const data = new Map([['_mwaAiSettings/main', settings]]);
  const snap = (path) => ({ exists: data.has(path), data: () => data.get(path) });
  return {
    data,
    doc: (path) => ({ path, get: async () => snap(path) }),
    runTransaction: async (fn) =>
      fn({ get: async (ref) => snap(ref.path), set: (ref, value) => data.set(ref.path, value) })
  };
}
const listen = (db, transcribe = async () => 'When is Maghrib?') =>
  A.handle(
    {
      app: {},
      data: { mode: 'listen', language: 'en', audio: wav() },
      rawRequest: { ip: 'synthetic' }
    },
    { db, env, token, transcribe }
  );
test('a recording becomes text only while voice is on and within the daily limit', async () => {
  const db = database();
  assert.deepEqual(await listen(db), { text: 'When is Maghrib?' });
  assert.equal(db.data.get('_mwaAiUsage/voice').recordings, 1);
  assert(!JSON.stringify([...db.data]).includes('Maghrib'));
  const never = () => assert.fail('called');
  for (const saved of [
    { enabled: true },
    { enabled: true, voiceEnabled: 'true' },
    { enabled: false, voiceEnabled: true }
  ])
    await assert.rejects(listen(database(saved), never), /turned off/);
  const day = usageDay(Date.now());
  for (const used of [{ replies: VOICE_LIMITS.replies }, { recordings: VOICE_LIMITS.recordings }]) {
    db.data.set('_mwaAiUsage/voice', { day, ...used });
    await assert.rejects(listen(db, never), /limit for today/);
  }
});
async function ask({
  db = database(),
  spoken,
  language = 'en',
  speak,
  streaming = true,
  ask = true
}) {
  const sent = [],
    said = [],
    prompts = [];
  const reply = await A.handle(
    {
      app: {},
      data: { message: 'When is Saturday School?', spoken: ask },
      rawRequest: { ip: 'synthetic' }
    },
    {
      db,
      env,
      token,
      send: streaming ? (part) => sent.push(part) : null,
      speak:
        speak ||
        (async ({ text, onAudio }) => {
          said.push(text);
          onAudio({ data: 'AAAA', rate: 24000 });
        }),
      generateAnswer: async ({ system }) => {
        prompts.push(system);
        return JSON.stringify({
          answer: 'The fee is $50.',
          language,
          lookups: [],
          destinationIds: [],
          spoken
        });
      }
    }
  );
  return { reply, sent, said, prompts, db };
}
test('the written reply is shown first, then spoken in its own words', async () => {
  const { reply, sent, said, db } = await ask({ spoken: 'It is just $50.' });
  assert.deepEqual(
    sent.map((part) => Object.keys(part)[0]),
    ['reply', 'audio']
  );
  assert.deepEqual(sent[0].reply, reply);
  assert.deepEqual(said, ['It is just $50.']);
  assert.equal(db.data.get('_mwaAiUsage/voice').replies, 1);
});
test('spoken words with a different price or an uncheckable time are replaced', async () => {
  for (const spoken of ['It is $75.', "It starts at eight o'clock.", '', undefined])
    assert.deepEqual((await ask({ spoken })).said, ['The fee is $50.']);
});
test('voice trouble, a spent limit or another language still gives the written reply', async () => {
  const full = database();
  full.data.set('_mwaAiUsage/voice', { day: usageDay(Date.now()), replies: VOICE_LIMITS.replies });
  for (const options of [
    { speak: async () => Promise.reject(Error('down')) },
    { db: full },
    { language: 'other' },
    { streaming: false },
    { ask: false },
    { db: database({ enabled: true, voiceEnabled: false }) }
  ]) {
    const { reply, said } = await ask({ spoken: 'It is $50.', ...options });
    assert.equal(reply.answer, 'The fee is $50.');
    assert.deepEqual(said, []);
  }
});
test('typed questions ask Gemini for no spoken wording', async () => {
  assert.doesNotMatch((await ask({ ask: false })).prompts[0], /return spoken/);
  assert.match((await ask({})).prompts[0], /return spoken/);
});
test('Urdu questions ask for Urdu script, and Roman Urdu is never read by the wrong voice', async () => {
  let system;
  const options = { db: database(), env, token };
  const data = { message: 'اسکول کی فیس؟' };
  await A.handle(
    { app: {}, data, rawRequest: { ip: 'synthetic' } },
    {
      ...options,
      generateAnswer: async (request) => {
        system = request.system;
        return JSON.stringify({ answer: 'جی', language: 'ur', lookups: [], destinationIds: [] });
      }
    }
  );
  assert.match(system, /wrote in Urdu script/);
  assert.deepEqual((await ask({ spoken: 'Fees $50 hai.', language: 'ur' })).said, []);
  const voices = [];
  await ask({
    spoken: 'فیس $50 ہے۔',
    language: 'ur',
    speak: async ({ language }) => voices.push(language)
  });
  assert.deepEqual(voices, ['ur']);
});
