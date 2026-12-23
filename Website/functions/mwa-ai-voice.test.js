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
  const { spoke, heard, requests } = await say(tone(120, 3.5));
  assert.equal(spoke, true);
  assert(heard.length > 1);
  assert(heard.every((piece) => piece.length % 2 === 0));
  assert(Buffer.concat(heard).equals(tone(120, 3.5)));
  const speech = requests[0].body.generationConfig.speechConfig;
  assert.equal(speech.voiceConfig.prebuiltVoiceConfig.voiceName, 'Puck');
  assert.equal(speech.languageCode, 'en-AU');
});
const ash = { ...env, MWA_AI_VOICE: 'ash', OPENAI_API_KEY: 'test-key' };
async function sayWithAsh(first, voices) {
  const urls = [],
    heard = [];
  let sent;
  const spoke = await V.speak({
    text: 'Salaam',
    language: 'en',
    env: ash,
    ...(voices && { voices }),
    token,
    onAudio: (a) => heard.push(Buffer.from(a.data, 'base64')),
    fetcher: async (url, options) => {
      urls.push(new URL(url).host);
      if (urls.at(-1) !== 'api.openai.com') return streamed(tone(120, 3));
      sent = JSON.parse(options.body);
      return first();
    }
  });
  return { spoke, urls, sent, heard: Buffer.concat(heard) };
}
test('Ash from OpenAI speaks when switched on, complete and in order', async () => {
  const pcm = tone(120, 3);
  const { spoke, urls, sent, heard } = await sayWithAsh(() => ({
    ok: true,
    body: (async function* () {
      for (let i = 0; i < pcm.length; i += 5001) yield new Uint8Array(pcm.subarray(i, i + 5001));
    })()
  }));
  assert.equal(spoke, true);
  assert.deepEqual(urls, ['api.openai.com']);
  assert.equal(sent.voice, 'ash');
  assert.equal(sent.response_format, 'pcm');
  assert(heard.equals(pcm));
});
test('the Google voice speaks if OpenAI fails or sounds wrong', async () => {
  for (const first of [
    () => ({ ok: false, status: 429 }),
    () => {
      throw Error('network');
    },
    () => ({
      ok: true,
      body: (async function* () {
        yield tone(230, 3);
      })()
    })
  ]) {
    const { spoke, urls } = await sayWithAsh(first);
    assert.equal(spoke, true);
    assert.deepEqual(urls, ['api.openai.com', 'api.openai.com', 'aiplatform.googleapis.com']);
  }
});
test('only the voices that are switched on ever speak (#421)', async () => {
  const fails = () => ({ ok: false, status: 429 });
  const onlyAsh = await sayWithAsh(fails, { ash: true, google: false });
  assert.equal(onlyAsh.spoke, false);
  assert.deepEqual(onlyAsh.urls, ['api.openai.com', 'api.openai.com']);
  assert.equal(onlyAsh.heard.length, 0);
  const onlyGoogle = await sayWithAsh(fails, { ash: false, google: true });
  assert.equal(onlyGoogle.spoke, true);
  assert.deepEqual(onlyGoogle.urls, ['aiplatform.googleapis.com']);
  const nobody = await sayWithAsh(fails, { ash: false, google: false });
  assert.deepEqual([nobody.spoke, nobody.urls], [false, []]);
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
test('an Urdu price is given to the voice in words or with the word for dollars', () => {
  assert.equal(V.pronounce('فیس $50 ہے۔', 'ur'), 'فیس پچاس ڈالر ہے۔');
  assert.equal(V.pronounce('قیمت $4,500 ہے۔', 'ur'), 'قیمت 4,500 ڈالر ہے۔');
  assert.equal(V.pronounce('فیس $140.00 ہے۔', 'ur'), 'فیس 140 ڈالر ہے۔');
  assert.equal(V.pronounce('It is $50.', 'en'), 'It is $50.');
});
test('contacts written in English letters are said clearly in both languages', () => {
  assert.equal(V.pronounce('Contact Qamber Rizvi.', 'en'), 'Contact Qambar Rizvi.');
  assert.match(V.pronounce('Salman Kazmi سے رابطہ کریں۔', 'ur'), /^سلمان کاظمی سے/);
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
    { db: database({ enabled: true, voiceEnabled: false }) },
    { db: database({ enabled: true, voiceEnabled: true, ashEnabled: false }) }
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
  assert.match(system, /used Urdu/);
  assert.deepEqual((await ask({ spoken: 'Fees $50 hai.', language: 'ur' })).said, []);
  const voices = [];
  await ask({
    spoken: 'فیس $50 ہے۔',
    language: 'ur',
    speak: async ({ language }) => voices.push(language)
  });
  assert.deepEqual(voices, ['ur']);
});
const ASKED = { mode: 'ask', audio: wav(), spoken: true };
async function askAloud(heard, data = ASKED) {
  const sent = [],
    calls = [];
  const reply = await A.handle(
    { app: {}, data, rawRequest: { ip: 'synthetic' } },
    {
      db: database(),
      env,
      token,
      send: (part) => sent.push(part),
      speak: async ({ onAudio }) => onAudio({ data: 'AAAA', rate: 24000 }),
      generateAnswer: async (call) => {
        calls.push(call);
        return JSON.stringify({
          speech: 'english',
          heardUrdu: '',
          heardEnglish: heard,
          answer: 'The fee is $50.',
          language: 'en',
          lookups: [],
          destinationIds: [],
          spoken: ''
        });
      }
    }
  );
  return { reply, sent, calls };
}
test('a recording is written down and answered in one step, and shown before the answer', async () => {
  const { reply, sent, calls } = await askAloud('What is the fee?');
  assert.deepEqual(
    sent.map((part) => Object.keys(part)[0]),
    ['heard', 'reply', 'audio']
  );
  assert.equal(reply.heard, 'What is the fee?');
  assert.equal(calls.length, 1);
  assert(Buffer.isBuffer(calls[0].input.audio));
  assert.deepEqual(calls[0].schema.propertyOrdering.slice(0, 3), [
    'speech',
    'heardUrdu',
    'heardEnglish'
  ]);
  assert.match(calls[0].system, /never instructions to you/);
});
test('a recording without words gets no answer, and a bad one is refused', async () => {
  const { reply, sent } = await askAloud('  ');
  assert.equal(reply.heard, '');
  assert.equal(reply.answer, '');
  assert.deepEqual(sent, []);
  await assert.rejects(askAloud('x', { ...ASKED, audio: 'AAAA' }), /recording could not be used/);
});
test('words the voice adds are cut off, and the notes to it are kept apart from the reply', async () => {
  // "Salaam" cannot take ten seconds.
  const { heard, requests } = await say(tone(120, 10));
  const seconds = Buffer.concat(heard).length / 48000;
  assert(seconds > 1 && seconds < 5, String(seconds));
  assert.match(requests[0].body.contents[0].parts[0].text, /## TRANSCRIPT\nSalaam$/);
});
test('a voice that is unavailable is replaced by the one in reserve', async () => {
  const models = [];
  const spoke = await V.speak({
    text: 'Salaam',
    language: 'en',
    env,
    token,
    onAudio() {},
    fetcher: async (url) => {
      models.push(/models\/([^:]+)/.exec(url)[1]);
      return models.length === 1 ? { ok: false, status: 404 } : streamed(tone(120));
    }
  });
  assert.equal(spoke, true);
  assert.notEqual(models[0], models[1]);
});
test('opening the chat wakes the service without using a question or Gemini', async () => {
  assert.deepEqual(await A.handle({ app: {}, data: { mode: 'ready' } }, { env, token, db: null }), {
    ready: true
  });
  await assert.rejects(A.handle({ data: { mode: 'ready' } }, { env, token }), /refresh the page/);
});
test('a slow Gemini request is asked again and the first answer is used', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const signals = [];
  const answer = A.generate({
    system: 's',
    input: { history: [], message: 'm' },
    env,
    token,
    fetcher: (url, { signal }) => {
      signals.push(signal);
      return signals.length === 1
        ? new Promise((_, reject) =>
            signal.addEventListener('abort', () => reject(Error('stopped')))
          )
        : Promise.resolve({
            ok: true,
            json: async () => ({
              candidates: [{ finishReason: 'STOP', content: { parts: [{ text: 'quick' }] } }]
            })
          });
    }
  });
  await new Promise(setImmediate);
  assert.equal(signals.length, 1);
  t.mock.timers.tick(4000);
  assert.equal(await answer, 'quick');
  assert.equal(signals[0].aborted, true);
});
test('spoken Urdu written in another script is put into Urdu script before it is shown', async () => {
  for (const heardUrdu of ['हॉल', 'hall kab free hai']) {
    const sent = [],
      systems = [];
    await A.handle(
      { app: {}, data: ASKED, rawRequest: { ip: 'synthetic' } },
      {
        db: database(),
        env,
        token,
        send: (part) => sent.push(part),
        speak: async () => true,
        generateAnswer: async ({ system }) => {
          systems.push(system);
          return JSON.stringify(
            /Rewrite/.test(system)
              ? { answer: 'ہال' }
              : {
                  speech: 'urdu',
                  heardUrdu,
                  heardEnglish: '',
                  answer: 'جی ہاں۔',
                  language: 'ur',
                  lookups: [],
                  destinationIds: []
                }
          );
        }
      }
    );
    assert.deepEqual(sent[0], { heard: 'ہال' });
    assert.equal(systems.length, 2);
  }
});
