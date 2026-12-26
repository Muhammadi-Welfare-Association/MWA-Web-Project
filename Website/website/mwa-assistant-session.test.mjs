import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createChatStore,
  CHAT_IDLE_MS,
  CHAT_KEY,
  taqleedFrom,
  whenSaid
} from './mwa-assistant-session.mjs';
function setup() {
  const data = new Map();
  let time = 1000;
  const storage = {
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => data.set(key, value),
    removeItem: (key) => data.delete(key)
  };
  return { data, store: createChatStore(storage, () => time), wait: (ms) => (time += ms) };
}
const chat = [
  { role: 'user', text: 'Hi' },
  {
    role: 'model',
    text: 'Salaam',
    links: [{ id: 'school', title: 'School', href: '/saturday-school/' }],
    cards: [{ title: 'Prayer times', text: 'Maghrib: 8:23 pm' }]
  }
];
test('a guest keeps the chat between pages until 30 minutes unused', () => {
  const { store, wait, data } = setup();
  store.save(null, chat);
  assert.deepEqual(store.load(null), chat);
  wait(CHAT_IDLE_MS - 1);
  assert.equal(store.load(null).length, 2);
  wait(1);
  assert.deepEqual(store.load(null), []);
  assert.equal(data.size, 0);
});
test('signing in, signing out or switching account never reveals an earlier chat', () => {
  for (const [from, to] of [
    [null, 'a'],
    ['a', null],
    ['a', 'b']
  ]) {
    const { store, data } = setup();
    store.save(from, chat);
    assert.deepEqual(store.load(to), []);
    assert.equal(data.size, 0);
  }
});
test('altered storage cannot add outside links or break the page', () => {
  const { store, data } = setup();
  const links = [{ id: 'x', title: 'x', href: 'https://evil.example/' }];
  store.save(null, [
    { role: 'model', text: 'x', links },
    { role: 'system', text: 'x' }
  ]);
  assert.deepEqual(store.load(null), [{ role: 'model', text: 'x', links: [], cards: [] }]);
  data.set(CHAT_KEY, '{broken');
  assert.deepEqual(store.load(null), []);
  assert.deepEqual(createChatStore(null).load(null), []);
});
test('event details for the booking panel survive a page change; anything else is dropped', () => {
  const { store } = setup();
  const link = { id: 'book', title: 'Book', href: '/calendar/?action=new-booking' };
  const booking = { audience: 'ladies', date: '2027-01-16' };
  store.save(null, [
    { role: 'model', text: 'x', links: [{ ...link, booking: { ...booking, contactName: 'x' } }] }
  ]);
  assert.deepEqual(store.load(null)[0].links, [{ ...link, booking }]);
});
test('the taqleed answer stays with the chat, so it is asked once and cleared with it (#432)', () => {
  const step = { step: 'taqleed', question: 'Is fish halal?' },
    model = (taqleed) => ({ role: 'model', text: 'x', taqleed });
  assert.equal(taqleedFrom([]), null);
  assert.deepEqual(taqleedFrom([model(step)]), step);
  assert.equal(taqleedFrom([model(step), { role: 'user', text: 'Hello' }, model()]), null);
  assert.deepEqual(
    taqleedFrom([model({ state: 'follows' }), { role: 'user', text: 'x' }, model()]),
    {
      state: 'follows'
    }
  );
  const kept = new Map(),
    store = createChatStore({
      getItem: (k) => kept.get(k) ?? null,
      setItem: (k, v) => kept.set(k, v),
      removeItem: (k) => kept.delete(k)
    });
  store.save(null, [
    {
      ...model({ state: 'follows', extra: 1 }),
      sources: [
        { title: 'Question 10', href: 'https://www.sistani.org/english/qa/01/#10' },
        { title: 'Bad', href: 'https://evil.example/' }
      ]
    }
  ]);
  const [message] = store.load(null);
  assert.deepEqual(message.taqleed, { state: 'follows' });
  assert.deepEqual(
    message.sources.map((x) => x.title),
    ['Question 10']
  );
  store.clear();
  assert.deepEqual(store.load(null), []);
});
test('each message has its time, and the date appears first and when the day changes (#437)', () => {
  const at = (day, hour) => new Date(2026, 11, day, hour, 24).getTime(),
    chat = [
      { role: 'user', text: 'a', at: at(26, 11) },
      { role: 'model', text: 'b', at: at(26, 11) },
      { role: 'user', text: 'c' },
      { role: 'user', text: 'd', at: at(27, 0) }
    ];
  assert.match(whenSaid(chat, 0).time, /^11:24\s?am$/i);
  assert.match(whenSaid(chat, 0).day, /Saturday.*26 December 2026/);
  assert.equal(whenSaid(chat, 1).day, '');
  assert.deepEqual(whenSaid(chat, 2), { time: '', day: '' });
  assert.match(whenSaid(chat, 3).day, /27 December/);
});
