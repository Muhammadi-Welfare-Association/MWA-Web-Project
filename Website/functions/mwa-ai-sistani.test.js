const test = require('node:test'),
  assert = require('node:assert/strict');
const A = require('./mwa-ai'),
  S = require('./mwa-ai-sistani');
const env = {
  MWA_AI_ENABLED: 'true',
  GCLOUD_PROJECT: 'synthetic',
  MWA_AI_MODEL: 'gemini-synthetic',
  MWA_AI_LOCATION: 'global'
};
const QA = `<div class="one-qa"><a href="/english/qa/10/" name="10" class="fr qa-num">1</a>
<span id="q10"><span class="nvy b">Question</span>: May I pray in a car?<div class="b">
<span class="nvy">Answer</span>: If you can stop, you must; within 45 minutes.</div>
<span class=disn>sistani.org/10</span></span></div>`;
const BOOK = `<div class="baz book-text">Heading<br />Ruling 177. Earth purifies &amp; cleans.<br />1. it is dry<br />Ruling 178. Next.</div>`;
const page = (body, ok = true) => ({ ok, status: ok ? 200 : 500, text: async () => body });
function database(sistaniEnabled = true) {
  const settings = { enabled: true, voiceEnabled: true, sistaniEnabled };
  return {
    doc: (path) => ({
      path,
      get: async () => ({ exists: path === '_mwaAiSettings/main', data: () => settings })
    }),
    collection: () => ({ limit: () => ({ get: async () => ({ docs: [] }) }) }),
    runTransaction: async (fn) => fn({ get: async () => ({ exists: false }), set() {} })
  };
}
const plan = (over = {}) =>
  JSON.stringify({
    religious: true,
    language: 'en',
    lookups: [],
    answer: '',
    destinationIds: [],
    ...over
  });
async function ask(data, { on = true, raw = plan(), sistani, ...more } = {}) {
  const calls = { model: 0, asked: [], systems: [] };
  const reply = await A.handle(
    { app: {}, data, rawRequest: { ip: 'synthetic' } },
    {
      db: database(on),
      env,
      token: async () => 'synthetic',
      generateAnswer: async ({ system }) => {
        calls.model += 1;
        calls.systems.push(system);
        return raw;
      },
      sistani:
        sistani ||
        (async ({ question }) => {
          calls.asked.push(question);
          return {
            text: 'You must stop if you can.',
            source: 'You must stop if you can.',
            sources: [{ title: 'Question 10', href: 'https://www.sistani.org/english/qa/01/#10' }]
          };
        }),
      ...more
    }
  );
  return { reply, calls };
}
test('only ruling pages on Sistani.org can be opened, and never through a redirect', async () => {
  for (const bad of [
    '//evil.invalid/',
    '/english/../x',
    'https://evil.invalid/',
    '/english/',
    '/english/qa/1/?x=1'
  ])
    await assert.rejects(S.fetchPage(bad, { fetcher: () => assert.fail(bad) }));
  await S.fetchPage('/english/qa/01153/', {
    fetcher: async (url, options) => {
      assert.equal(url, 'https://www.sistani.org/english/qa/01153/');
      assert.equal(options.redirect, 'error');
      return page('');
    }
  });
});
test('every question and ruling keeps its own number and link', () => {
  const [q] = S.passages('/english/qa/01/', QA);
  assert.deepEqual([q.id, q.href], ['Q10', 'https://www.sistani.org/english/qa/01/#10']);
  assert.match(q.text, /^Question: May I pray in a car\?\s+Answer: If you can stop/);
  const rulings = S.passages('/english/book/48/2142/', BOOK);
  assert.deepEqual(
    rulings.map((r) => r.id),
    ['B48R177', 'B48R178']
  );
  assert.match(rulings[0].text, /purifies & cleans\.\n1\. it is dry$/);
  assert.equal(
    rulings[0].href,
    'https://www.sistani.org/english/book/48/2142/#:~:text=Ruling%20177.'
  );
  const [ur] = S.passages(
    '/urdu/book/61/3628/',
    '<div class="baz book-text">مسئلہ (۸۰)دس چیزیں</div>'
  );
  assert.equal(ur.id, 'B61R80');
});
test('no part of a tag is left in the text of a page', () => {
  for (const page of ['<scr<script>ipt>x', '&lt;script&gt;x', 'x<script', '<<b>script>x'])
    assert(!S.plain(page).includes('<'), page);
  assert.equal(S.plain('<b>One</b><br />two &amp; three'), 'One\ntwo & three');
});
test('the kept list holds titles and links only', () => {
  for (const language of ['en', 'ur']) {
    const list = S.pages(language);
    assert(list.length > 200);
    assert(
      list.every((p) => /^\/(english|urdu)\/(qa|book)\//.test(p.path) && p.title.length < 260)
    );
  }
});
test('yes and no are understood in both languages; anything else is a new question', () => {
  for (const yes of ['Yes', 'yes please', 'جی ہاں', 'haan ji', 'I do'])
    assert.equal(S.yesOrNo(yes), 'yes', yes);
  for (const no of ['No', 'جی نہیں', 'ji nahi', "I don't", 'not sure'])
    assert.equal(S.yesOrNo(no), 'no', no);
  for (const other of ['Can I pray sitting', 'Yes?', 'What is khums', ''])
    assert.equal(S.yesOrNo(other), '', other);
});
test('Khadim asks about taqleed first, then answers the original question with its link', async () => {
  const question = 'May I pray in a car?';
  const first = await ask({ message: question });
  assert.deepEqual(first.reply.taqleed, { step: 'taqleed', question });
  assert.match(first.reply.answer, /do you follow Ayatullah/);
  assert.equal(first.calls.asked.length, 0);
  const yes = await ask({ message: 'Yes', taqleed: first.reply.taqleed });
  assert.equal(yes.calls.model, 0, 'yes needs no model call');
  assert.deepEqual(yes.calls.asked, [question]);
  assert.deepEqual(yes.reply.taqleed, { state: 'follows' });
  assert.match(yes.reply.answer, /^Summary from Sistani\.org\./);
  assert.equal(yes.reply.sources.length, 1);
  // Asked once: the next religious question is answered straight away.
  const next = await ask({ message: 'Is fish halal?', taqleed: yes.reply.taqleed });
  assert.deepEqual(next.calls.asked, ['Is fish halal?']);
});
test('someone who does not follow is offered Sistani.org, or the Resident Aalim', async () => {
  const question = 'کیا مچھلی حلال ہے؟';
  const offer = await ask({ message: 'جی نہیں', taqleed: { step: 'taqleed', question } });
  assert.deepEqual(offer.reply.taqleed, { step: 'offer', question });
  assert.match(offer.reply.answer, /سیستانی/);
  const accepts = await ask({ message: 'جی ہاں', taqleed: offer.reply.taqleed });
  assert.deepEqual(accepts.reply.taqleed, { state: 'accepts' });
  assert.deepEqual(accepts.calls.asked, [question]);
  const declined = await ask({ message: 'No', taqleed: offer.reply.taqleed });
  assert.deepEqual(declined.reply.taqleed, { state: 'declined' });
  assert.deepEqual(
    declined.reply.links.map((l) => l.id),
    ['aalim']
  );
  const later = await ask({ message: 'Is fish halal?', taqleed: declined.reply.taqleed });
  assert.equal(later.calls.asked.length, 0);
  assert.deepEqual(
    later.reply.links.map((l) => l.id),
    ['aalim']
  );
});
test('other questions never bring up taqleed, and the switch turns it all off', async () => {
  const raw = plan({ religious: false, answer: 'Welcome.' });
  const plain = await ask({ message: 'Hello' }, { raw });
  assert.equal(plain.reply.taqleed, undefined);
  assert.equal(plain.reply.answer, 'Welcome.');
  const off = await ask(
    { message: 'Yes', taqleed: { step: 'taqleed', question: 'x' } },
    { on: false, raw: plan({ answer: 'Please ask the Resident Aalim.' }) }
  );
  assert.equal(off.calls.asked.length, 0);
  assert.equal(off.reply.answer, 'Please ask the Resident Aalim.');
  assert(!off.calls.systems[0].includes('religious: true only'));
});
test('a problem with Sistani.org is said plainly', async () => {
  await assert.rejects(
    ask(
      { message: 'x', taqleed: { state: 'follows' } },
      {
        sistani: async () => {
          throw Error('down');
        }
      }
    ),
    /could not get an answer from Sistani\.org/
  );
});
test('no reference means no answer, and figures must be in the passage named', async () => {
  const run = async (replies, over = {}) => {
    const queue = [
      JSON.stringify({ personal: false, pages: [1], terms: [], ...over }),
      ...replies.map((r) => JSON.stringify(r))
    ];
    return S.answer(
      { question: 'May I pray in a car?' },
      { generateAnswer: async () => queue.shift(), fetcher: async () => page(QA) }
    );
  };
  const good = await run([
    { refs: ['Q10'], covers: 'fully', answer: 'Stop within 45 minutes if you can.' }
  ]);
  assert.equal(good.sources[0].title, 'Question 10');
  assert.deepEqual(await run([{ refs: [], covers: 'fully', answer: 'It is allowed.' }]), {
    say: 'missing'
  });
  assert.deepEqual(await run([{ refs: ['Q999'], covers: 'fully', answer: 'It is allowed.' }]), {
    say: 'missing'
  });
  // A ruling on something nearby is not an answer either.
  const near = { refs: ['Q10'], covers: 'partly', answer: 'It is allowed.' };
  assert.deepEqual(await run([near]), { say: 'missing' });
  const wrong = { refs: ['Q10'], covers: 'fully', answer: 'Stop within 50 minutes.' };
  assert.deepEqual(await run([wrong, wrong]), { say: 'missing' });
  assert.deepEqual(await run([], { personal: true }), { say: 'personal' });
  assert.deepEqual(await run([], { pages: [] }), { say: 'missing' });
});
test('spoken yes works too, and the taqleed question is spoken', async () => {
  const wav = Buffer.alloc(44 + 32000);
  require('./mwa-ai-voice');
  wav.write('RIFF', 0);
  wav.writeUInt32LE(36 + 32000, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(16000, 24);
  wav.writeUInt32LE(32000, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(32000, 40);
  const said = [];
  const run = (heardEnglish, taqleed) =>
    ask(
      { mode: 'ask', audio: wav.toString('base64'), spoken: true, ...(taqleed && { taqleed }) },
      {
        raw: plan({ speech: 'english', heardUrdu: '', heardEnglish, spoken: '' }),
        send() {},
        prepareVoice: () => null,
        speak: async ({ text }) => said.push(text)
      }
    );
  const first = await run('Is fish halal?');
  assert.match(said[0], /do you follow Ayatullah/);
  const second = await run('Yes, I do.', first.reply.taqleed);
  assert.deepEqual(second.calls.asked, ['Is fish halal?']);
  assert.match(said[1], /You must stop/);
});
