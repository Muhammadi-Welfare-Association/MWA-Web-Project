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
const isCheck = (schema) => Boolean(schema.properties.points?.items.properties.match);
const passed = (input, match = 'same') =>
  JSON.stringify({
    points: JSON.parse(input.message.split('\nPOINTS: ')[1]).map(({ n, ruling, reply }) => ({
      n,
      asked: '',
      ruled: '',
      match,
      sides: [{ ruling: '', reply: '', agrees: true }],
      faithful: true,
      precautionLost: /precaution/.test(ruling) && !/precaution/i.test(reply)
    }))
  });
// Stands in for the AI where a test is not about the separate check (#497): the check passes, and
// each point names the first words of its own passage unless the test gives other words.
const checked = (model) => async (options) => {
  if (isCheck(options.schema)) return passed(options.input);
  const reply = JSON.parse(await model(options));
  const found = options.input.message.split('\nPASSAGES: ')[1];
  if (found && reply.points)
    reply.points = reply.points.map((point) => ({
      names: JSON.parse(found)
        .find((x) => x.id === point.ref)
        ?.text.split(/\s+/)
        .slice(0, 3)
        .join(' '),
      ...point
    }));
  return JSON.stringify(reply);
};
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
  const run = async (replies, over = {}, question = 'May I pray in a car?') => {
    const queue = [
      JSON.stringify({ personal: false, pages: [1], terms: [], ...over }),
      ...replies.map((r) => JSON.stringify(r))
    ];
    return S.answer(
      { question },
      { generateAnswer: checked(async () => queue.shift()), fetcher: async () => page(QA) }
    );
  };
  const good = await run([
    { covers: 'fully', points: [{ ref: 'Q10', text: 'Stop within 45 minutes if you can.' }] }
  ]);
  assert.equal(good.sources[0].title, 'Question 10');
  assert.deepEqual(await run([{ covers: 'fully', points: [] }]), {
    say: 'missing'
  });
  assert.deepEqual(
    await run([{ covers: 'fully', points: [{ ref: 'Q999', text: 'It is allowed.' }] }]),
    {
      say: 'missing'
    }
  );
  // A ruling on something nearby is not an answer either.
  const near = { covers: 'partly', points: [{ ref: 'Q10', text: 'It is allowed.' }] };
  assert.deepEqual(await run([near]), { say: 'missing' });
  const wrong = { covers: 'fully', points: [{ ref: 'Q10', text: 'Stop within 50 minutes.' }] };
  assert.deepEqual(await run([wrong, wrong]), { say: 'missing' });
  assert.deepEqual(await run([], { personal: true }), { say: 'personal' });
  assert.deepEqual(await run([], { pages: [] }, 'Xyzzy?'), { say: 'missing' });
});
test('an Urdu heading and its introduction stay with the ruling they lead into (#437)', () => {
  const page =
    '<div class="baz book-text">مسئلہ (۱۰)پہلا حکم۔<br />\n<br />\nشکیات نماز<br />\n<br />\nان کی قسمیں ہیں ۔<br />\n<br />\nمسئلہ (۱۱)دوسرا حکم۔<br />\n<br />\nمسئلہ (۱۲)تیسرا حکم۔</div>';
  const [first, second, third] = S.passages('/urdu/book/61/3638/', page);
  assert(!first.text.includes('شکیات'));
  assert.match(second.text, /^شکیات نماز\nان کی قسمیں ہیں/);
  assert.deepEqual([first.part, second.part, third.part], [undefined, 'شکیات نماز', 'شکیات نماز']);
});
test('a long chapter is read best match first, always in the same order, with a second look (#437)', async () => {
  const filler = 'لفظ '.repeat(2000),
    list = Array.from({ length: 12 }, (_, i) => ({ id: 'B1R' + i, part: '', text: filler }));
  list[11] = { id: 'B1R11', part: 'مسافرکے روزوں کے احکام', text: 'سفرمیں روزہ ' + filler };
  const wanted = S.subjectWords('آپ سفر میں روزے کے احکامات بتا سکتے');
  assert.deepEqual(wanted, ['سفر', 'روز']);
  const looks = S.inLooks(list, wanted);
  assert.equal(looks.length, 2);
  assert(looks[0].some((p) => p.id === 'B1R11'));
  assert.deepEqual(S.inLooks(list, wanted), looks);
  // Nothing on the first look: the rest is read before saying it was not found.
  const long = Array.from(
    { length: 9 },
    (_, i) => `Ruling ${i + 1}. ${i ? '' : 'car '}${'word '.repeat(1500)}`
  );
  let asked = 0;
  const reply = await S.answer(
    { question: 'Is a car clean?' },
    {
      fetcher: async (url) =>
        page(
          url.includes('/book/') ? `<div class="baz book-text">${long.join('<br />')}</div>` : ''
        ),
      generateAnswer: checked(async ({ input }) => {
        if (!asked++)
          return JSON.stringify({
            personal: false,
            pages: [S.pages('en').findIndex((p) => p.path.includes('/book/')) + 1],
            terms: []
          });
        const ids = [...input.message.matchAll(/"id":"(\w+)"/g)].map((m) => m[1]);
        return JSON.stringify(
          asked === 2
            ? { covers: 'no', points: [] }
            : { covers: 'fully', points: [{ ref: ids.at(-1), text: 'It is.' }] }
        );
      })
    }
  );
  assert.equal(asked, 3);
  assert.equal(reply.sources.length, 1);
});
test('a broad question gets an overview with up to five links (#437)', async () => {
  const many = Array.from({ length: 7 }, (_, i) =>
    QA.replaceAll('10', String(20 + i)).replace('in a car', 'in car ' + (20 + i))
  ).join('');
  const reply = await S.answer(
    { question: 'What are the rules of praying in a car?' },
    {
      fetcher: async () => page(many),
      generateAnswer: checked(async ({ schema }) =>
        JSON.stringify(
          schema.properties.covers
            ? {
                covers: 'overview',
                points: [20, 21, 22, 23, 24, 25].map((n) => ({
                  ref: 'Q' + n,
                  text: 'Stop if you can.'
                }))
              }
            : { personal: false, pages: [1], terms: [] }
        )
      )
    }
  );
  assert.equal(reply.sources.length, 5);
});
test('a rule based on precaution never loses those words (#437)', async () => {
  const careful = QA.replace('you must;', 'you must, based on obligatory precaution;'),
    run = async (...replies) => {
      const queue = [{ personal: false, pages: [1], terms: [] }, ...replies].map((r) =>
        JSON.stringify(r)
      );
      const reply = await S.answer(
        { question: 'May I pray in a car?' },
        {
          generateAnswer: checked(async () => queue.shift()),
          fetcher: async () => page(careful + QA.replaceAll('10', '11'))
        }
      );
      return { ...reply, left: queue.length };
    };
  const lost = { ref: 'Q10', text: 'You must stop.' },
    kept = { ref: 'Q10', text: 'Based on obligatory precaution, you must stop.' },
    other = { ref: 'Q11', text: 'Stop if you can.' };
  const again = await run({ covers: 'fully', points: [lost] }, { covers: 'fully', points: [kept] });
  assert.equal(again.text, kept.text + ' (Question 10)');
  // The prayer named after precaution is not a rule based on it, so nothing is asked again.
  const named = QA.replace('you must;', 'offer نمازِ احتیاط;').replaceAll('10', '12');
  let asked = 0;
  await S.answer(
    { question: 'May I pray in a car?' },
    {
      fetcher: async () => page(named),
      generateAnswer: checked(async () =>
        JSON.stringify(
          asked++
            ? { covers: 'fully', points: [{ ref: 'Q12', text: 'Stop if you can.' }] }
            : { personal: false, pages: [1], terms: [] }
        )
      )
    }
  );
  assert.equal(asked, 2);
  // An overview leaves the point out if it is still wrong the second time.
  const wide = { covers: 'overview', points: [lost, other] };
  const overview = await run(wide, wide);
  assert.equal(overview.text, '• ' + other.text + ' (Question 11)');
  assert.deepEqual(
    overview.sources.map((x) => x.title),
    ['Question 11']
  );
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

test('two rulings may be joined, each sentence citing its own (#480)', async () => {
  const urine = `<div class="baz book-text">Ruling 84. The urine of a human being is impure.<br />Ruling 85. Next.</div>`,
    clothes = `<div class="baz book-text">Ruling 786. If someone voluntarily prays with impure clothing, his prayers are invalid.<br />Ruling 787. Next.</div>`;
  const opened = [],
    queue = [
      { personal: false, pages: [282], terms: ['impure'] },
      {
        covers: 'fully',
        points: [
          { ref: 'B48R84', text: 'Human urine is impure.' },
          { ref: 'B48R786', text: 'Knowingly praying in impure clothing makes the prayer invalid.' }
        ]
      }
    ].map((r) => JSON.stringify(r));
  const reply = await S.answer(
    { question: 'Can I pray namaz if few drops of urine fall in my pants and I remember it' },
    {
      generateAnswer: checked(async () => queue.shift()),
      fetcher: async (url) => {
        opened.push(url);
        return page(url.includes('/2129/') ? urine : url.includes('/2220/') ? clothes : '');
      }
    }
  );
  assert.equal(
    reply.text,
    'Human urine is impure. (Islamic Laws, Ruling 84) Knowingly praying in impure clothing makes the prayer invalid. (Islamic Laws, Ruling 786)'
  );
  assert.deepEqual(
    reply.sources.map((x) => x.title),
    ['Islamic Laws, Ruling 84', 'Islamic Laws, Ruling 786']
  );
  // The page named after urine is opened; "fall" no longer finds "Infallible".
  assert.ok(opened.some((u) => u.endsWith('/english/book/48/2129/')));
  assert.ok(!opened.some((u) => u.endsWith('/english/book/48/2284/')));
});

test('every page belongs to a subject, and no subject names a page that is gone (#497)', () => {
  const groups = require('./mwa-ai-sistani-subjects.json'),
    key = (path) => {
      const numbers = path.match(/\d+/g);
      return numbers.length > 1 ? numbers.join('/') : String(+numbers[0]);
    },
    known = new Set([...S.pages('en'), ...S.pages('ur')].map((p) => key(p.path))),
    grouped = new Set(Object.values(groups).flatMap((keys) => keys.split(' ')));
  assert.deepEqual(
    [...known].filter((k) => !grouped.has(k)),
    [],
    'pages without a subject'
  );
  assert.deepEqual(
    [...grouped].filter((k) => !known.has(k)),
    [],
    'pages that are gone'
  );
});

test('opening one page opens its subject in both languages, whatever the subject (#497)', () => {
  const list = [...S.pages('en'), ...S.pages('ur')],
    at = (path) => list.find((p) => p.path === path),
    opens = (...paths) => S.withSubjects(paths.map(at), list, 18).map((p) => p.path);
  for (const [one, other] of [
    ['/english/qa/01283/', '/urdu/qa/01819/'],
    ['/urdu/qa/01829/', '/english/qa/01161/'],
    ['/english/qa/01221/', '/urdu/qa/01743/'],
    ['/urdu/qa/02642/', '/english/qa/01237/'],
    ['/english/book/48/2129/', '/english/book/48/2220/'],
    ['/english/qa/01166/', '/urdu/qa/01843/']
  ])
    assert.ok(opens(one).includes(other), one + ' opens ' + other);
  const many = opens('/english/qa/01178/', '/english/qa/01178/');
  assert.equal(many[0], '/english/qa/01178/');
  assert.equal(many.length, 18);
  assert.equal(new Set(many).size, 18);
  assert.deepEqual(opens(), []);
});

// Two rulings on things that are alike: only the first is about silver.
const ALIKE =
  QA.replace('May I pray in a car?', 'Is silver allowed?').replaceAll('10', '31') +
  QA.replace('May I pray in a car?', 'Is gold allowed?').replaceAll('10', '32');
async function alike(replies, { check, wider = [], thing = [], fetcher, clock } = {}) {
  const calls = { read: [], checks: 0, all: 0 };
  const reply = await S.answer(
    { question: 'Is gold allowed?' },
    {
      clock,
      fetcher: fetcher || (async () => page(ALIKE)),
      generateAnswer: async ({ schema, input, timeoutMs }) => {
        calls.all += 1;
        assert.ok(timeoutMs > 0);
        if (isCheck(schema)) {
          calls.checks += 1;
          return check ? check(input) : passed(input);
        }
        if (!schema.properties.covers)
          return JSON.stringify({ personal: false, pages: [1], wider, thing, terms: [] });
        calls.read.push(JSON.parse(input.message.split('\nPASSAGES: ')[1]).map((p) => p.id));
        return JSON.stringify(replies.shift() || { covers: 'no', points: [] });
      }
    }
  );
  return { reply, calls };
}
const says = (ref, names) => ({
  covers: 'fully',
  points: [{ ref, names, text: 'It is allowed.' }]
});
const bySubject = (input) =>
  JSON.stringify({
    points: JSON.parse(input.message.split('\nPOINTS: ')[1]).map(({ n, ruling }) => ({
      n,
      asked: 'gold',
      ruled: '',
      match: /gold/.test(ruling) ? 'same' : 'similar',
      sides: [{ ruling: '', reply: '', agrees: true }],
      faithful: true,
      precautionLost: false
    }))
  });

test('a ruling on something similar is never shown, and he tries again without it (#497)', async () => {
  const { reply, calls } = await alike([says('Q31', 'silver'), says('Q32', 'gold')], {
    check: bySubject
  });
  assert.deepEqual(
    reply.sources.map((x) => x.title),
    ['Question 32']
  );
  assert.ok(calls.read[0].includes('Q31'));
  assert.ok(!calls.read[1].includes('Q31'));
  const only = await alike([says('Q31', 'silver'), says('Q31', 'silver')], { check: bySubject });
  assert.deepEqual(only.reply, { say: 'missing' });
});

test('a stray ruling is left out, but a condition on the subject never is (#497)', async () => {
  const both = {
    covers: 'fully',
    points: [...says('Q31', 'silver').points, ...says('Q32', 'gold').points]
  };
  const stray = await alike([both], { check: bySubject });
  assert.deepEqual(
    stray.reply.sources.map((x) => x.title),
    ['Question 32']
  );
  const unfaithful = (input) =>
    JSON.stringify({
      points: JSON.parse(passed(input)).points.map((p) => ({ ...p, faithful: p.n === 1 }))
    });
  assert.deepEqual((await alike([both, both, both], { check: unfaithful })).reply, {
    say: 'missing'
  });
});

test('rulings that name the very thing are read by themselves first (#497)', async () => {
  const list = [
    { id: 'U1', text: 'ٹایلس پر صحیح نہیں ہے' },
    { id: 'Q2', text: 'Yes, on concrete or mosaic, until then.' },
    { id: 'Q3', text: 'Gold, such as a necklace or ring' },
    { id: 'Q4', text: 'A silver ring' }
  ];
  const ids = (...names) => S.naming(list, names).map((p) => p.id);
  assert.deepEqual(ids('ceramic', 'ٹائل'), ['U1']);
  assert.deepEqual(ids('gold ring'), ['Q3']);
  assert.deepEqual(ids(), []);
  const { reply, calls } = await alike([says('Q32', 'gold')], { thing: ['gold'] });
  assert.deepEqual(calls.read, [['Q32']]);
  assert.equal(reply.sources[0].title, 'Question 32');
  // They may not hold the answer: then everything is read as before.
  const none = await alike([{ covers: 'no', points: [] }, says('Q31', 'silver')], {
    thing: ['gold']
  });
  assert.equal(none.calls.read[1].length, 2);
  assert.ok(none.reply.text);
});

test('a prohibition followed by except is written again, and never shown (#497)', async () => {
  const wrote = (text) => ({ covers: 'fully', points: [{ ref: 'Q32', names: 'gold', text }] });
  const good = 'Gold is allowed. Wine may not be drunk. It is also impure.';
  for (const bad of [
    'It is pure and may not be drunk, except wine, which is impure.',
    'Peena jaiz nahin, wine ke siwa.',
    'پینا جائز نہیں، سوائے شراب کے۔'
  ]) {
    assert.equal((await alike([wrote(bad), wrote(good)])).reply.text, good + ' (Question 32)');
    assert.deepEqual((await alike([wrote(bad), wrote(bad)])).reply, { say: 'missing' });
  }
  for (const clear of [
    'It is not allowed unless a life depends on it.',
    'It is not allowed except when a life depends on it.',
    'Everything is allowed except wine.',
    'It is not allowed. Fish is allowed except when it has no scales.'
  ])
    assert.equal((await alike([wrote(clear)])).calls.read.length, 1, clear);
});

test('Urdu script is written again in English letters, and the check judges those words (#503)', async () => {
  const run = async (question, script, text, letters, faithful = true) => {
    const asked = { prompts: [], judged: [], order: [] };
    const reply = await S.answer(
      { question },
      {
        script,
        fetcher: async () => page(ALIKE),
        generateAnswer: async ({ schema, input, system }) => {
          if (isCheck(schema)) {
            asked.order.push('check');
            asked.judged.push(JSON.parse(input.message.split('\nPOINTS: ')[1])[0].reply);
            return JSON.stringify({
              points: [
                {
                  n: 1,
                  asked: '',
                  ruled: '',
                  match: 'same',
                  sides: [{ ruling: '', reply: '', agrees: true }],
                  faithful,
                  precautionLost: false
                }
              ]
            });
          }
          if (schema.properties.texts) {
            asked.order.push('letters');
            asked.prompts.push(system);
            return letters();
          }
          if (!schema.properties.covers)
            return JSON.stringify({ personal: false, pages: [1], thing: [], terms: [] });
          asked.order.push('write');
          return JSON.stringify({
            covers: 'fully',
            points: [{ ref: script === 'ur' ? 'U32' : 'Q32', names: 'gold', text }]
          });
        }
      }
    );
    return { reply, ...asked };
  };
  const texts =
    (...list) =>
    () =>
      JSON.stringify({ texts: list });
  const urdu = 'سونا جائز نہیں ہے۔',
    roman = 'Sona jaiz nahin hai.',
    ask = 'Kya sona jaiz hai?';
  const good = await run(ask, 'roman', urdu, texts(roman));
  assert.equal(good.reply.text, roman + ' (Question 32)');
  assert.deepEqual(good.order, ['write', 'letters', 'check']);
  assert.deepEqual(good.judged, [roman]);
  assert.match(good.prompts[0], /Roman Urdu/);
  assert.match(
    (await run('Is gold allowed?', 'en', urdu, texts('No.'))).prompts[0],
    /plain English/
  );
  // A rewrite the check refuses is never shown.
  assert.deepEqual((await run(ask, 'roman', urdu, texts('Sona jaiz hai.'), false)).reply, {
    say: 'missing'
  });
  // A failed, wrong or misleading rewrite never costs the person the answer.
  for (const bad of [
    () => {
      throw Error('down');
    },
    () => 'not JSON',
    texts(),
    texts(roman, roman),
    texts(7),
    texts(urdu),
    texts('Sona 99 baar jaiz nahin hai.'),
    texts('Sona jaiz nahin, chandi ke siwa.')
  ]) {
    const kept = await run(ask, 'roman', urdu, bad);
    assert.equal(kept.reply.text, urdu + ' (Question 32)');
    assert.deepEqual(kept.judged, [urdu]);
  }
  // Nothing extra is sent for a question in Urdu script, or when the letters are right already.
  assert.deepEqual((await run('کیا سونا جائز ہے؟', 'ur', urdu, texts(roman))).order, [
    'write',
    'check'
  ]);
  assert.deepEqual((await run(ask, 'roman', roman, texts(roman))).order, ['write', 'check']);
});

test('nothing is shown unless the separate check passes it (#497)', async () => {
  const results = (over) => (input) => {
    const { points } = JSON.parse(passed(input));
    return JSON.stringify({ points: points.map((p) => ({ ...p, ...over })) });
  };
  for (const check of [
    () => JSON.stringify({ points: [] }),
    results({ n: 9 }),
    results({ faithful: false }),
    results({ precautionLost: true }),
    results({ precautionLost: undefined }),
    results({ sides: [{ ruling: 'a', reply: 'not a', agrees: false }] }),
    results({ sides: undefined }),
    results({ sides: [] }),
    results({ match: 'different' }),
    // One part of a ruling, with no other point that settles the question.
    results({ match: 'step' })
  ])
    assert.deepEqual((await alike([says('Q32', 'gold'), says('Q32', 'gold')], { check })).reply, {
      say: 'missing'
    });
  await assert.rejects(
    alike([says('Q32', 'gold')], {
      check: () => {
        throw Error('the check did not answer');
      }
    })
  );
});

test('the words he rests on must really be in the ruling (#497)', async () => {
  const wrong = await alike([says('Q31', 'gold'), says('Q31', 'gold')]);
  assert.deepEqual(wrong.reply, { say: 'missing' });
  assert.equal(wrong.calls.checks, 0);
  const again = await alike([says('Q32', ''), says('Q32', 'GOLD allowed')]);
  assert.equal(again.reply.sources[0].title, 'Question 32');
  // Side by side or not, but every word has to be there.
  assert.ok((await alike([says('Q32', 'gold question')])).reply.text);
  const part = await alike([says('Q32', 'gold ring'), says('Q32', 'gold ring')]);
  assert.deepEqual(part.reply, { say: 'missing' });
});

test('before giving up he looks once more in the subjects next to it (#497)', async () => {
  const list = [...S.pages('en'), ...S.pages('ur')],
    far = list.findIndex((p) => p.path === '/english/qa/01184/') + 1;
  const { reply, calls } = await alike([{ covers: 'no', points: [] }, says('Q32', 'gold')], {
    wider: [far],
    fetcher: async (url) =>
      page(url.endsWith('/01184/') ? ALIKE : ALIKE.replaceAll('31', '41').replaceAll('32', '42'))
  });
  assert.equal(reply.sources[0].href, 'https://www.sistani.org/english/qa/01184/#32');
  assert.equal(calls.read.length, 2);
});

test('he stops in time, and never sends more than nine requests (#497)', async () => {
  let time = 0;
  const slow = await alike([says('Q31', 'silver'), says('Q32', 'gold')], {
    check: bySubject,
    clock: () => (time += 3000)
  });
  assert.deepEqual(slow.reply, { say: 'missing' });
  const long = await alike(
    Array.from({ length: 20 }, () => says('Q31', 'silver')),
    { check: bySubject, wider: [100, 101, 102] }
  );
  assert.ok(long.calls.all <= 9);
});

test('a Roman Urdu question can be answered from the Urdu library (#486)', async () => {
  const list = [...S.pages('en'), ...S.pages('ur')],
    sajda = list.findIndex((p) => p.path === '/urdu/qa/01819/') + 1,
    urduQa = `<div class="one-qa"><a href="/urdu/qa/10/" name="10" class="fr qa-num">1</a>
<span id="q18128">سوال: کیا ٹایلس پر سجدہ کرنا صحیح ہے؟ جواب: ٹایلس پر صحیح نہیں ہے۔
<span class=disn>sistani.org</span></span></div>
<div class="one-qa"><span id="q10">سوال: دوسرا۔ جواب: دوسرا۔</span></div>`;
  assert.ok(sajda > S.pages('en').length);
  const opened = [],
    queue = [
      { personal: false, pages: [sajda], terms: ['ٹائلس', 'tiles'] },
      { covers: 'fully', points: [{ ref: 'U18128', text: 'Tiles par sajda sahih nahi hai.' }] }
    ].map((r) => JSON.stringify(r));
  const reply = await S.answer(
    { question: 'Kya tiles par sajda ho sakta hai' },
    {
      generateAnswer: checked(async () => queue.shift()),
      fetcher: async (url) => {
        opened.push(url);
        return page(url.includes('/urdu/qa/01819/') ? urduQa : QA);
      }
    }
  );
  assert.equal(reply.text, 'Tiles par sajda sahih nahi hai. (سوال و جواب 18128)');
  assert.deepEqual(reply.sources, [
    { title: 'سوال و جواب 18128', href: 'https://www.sistani.org/urdu/qa/01819/#18128' }
  ]);
  // Urdu and English questions with the same number keep apart.
  const ids = S.passages('/urdu/qa/01819/', urduQa).map((p) => p.id);
  assert.deepEqual(ids, ['U18128', 'U10']);
  assert.deepEqual(
    S.passages('/english/qa/01/', QA).map((p) => p.id),
    ['Q10']
  );
});
