'use strict';
// Aalim Q&A Board (#509): religious questions Khadim could not answer, sent only after the visitor's
// yes, answered by the Resident Aalim and then public. A question never holds a name, an account or an
// address. Only his own Google account and the Super Admin's (the owner account) may read the waiting
// ones or change an answer; other admins may not.
const { createHash } = require('node:crypto');
const { clean } = require('./mwa-ai-questions');
const { usageDay } = require('./mwa-ai-usage');
const { extractClientIp } = require('./clientIp');
const { OWNER_EMAIL } = require('./adminAccess');
const AALIM_EMAIL = 'aalim@muhammadiwelfare.org.au';
const QUESTIONS = '_aalimQuestions',
  COUNTER = '_aalimBoard/counter',
  NOTICE = '_aalimBoard/notice';
const PAGE = '/aalim-board/',
  DESK = '/aalim-board/answers/';
const TOPICS = [
  'Prayer',
  'Fasting',
  'Purity',
  'Hajj and ziyarat',
  'Family',
  'Money and khums',
  'Food',
  'Other'
];
const DAYS = 90,
  // Kept low so that nobody, and no script, can flood one person. They hold for Khadim and the form
  // together.
  LIMITS = { waiting: 100, day: 30, visitor: 3, gapMs: 60000, shown: 1000 },
  SIZES = { question: 500, answer: 3000, name: 80, reference: 500 },
  // One email covers every question of the last hour.
  NOTICE_GAP_MS = 60 * 60 * 1000;
const fail = (status, message) => {
  throw Object.assign(Error(message), { status });
};
const until = (now) => new Date(now + DAYS * 86400000).toISOString();
// The same words with other spaces, capitals or punctuation are one question.
const keyOf = (question) =>
  createHash('sha256')
    .update(
      question
        .normalize('NFKC')
        .toLowerCase()
        .replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ')
        .trim()
    )
    .digest('hex');
const visitorRef = (db, identity, day) =>
  db.doc(
    '_mwaAiUsage/aalim-' +
      createHash('sha256')
        .update(day + '|aalim|' + identity)
        .digest('hex')
  );
const query = (db, status) =>
  db.collection(QUESTIONS).where('status', '==', status).limit(LIMITS.shown);
// Saves one question for the Resident Aalim, or finds the number it already has.
async function submit(db, { question, followsSistani, identity }, now = Date.now()) {
  const text = clean(question);
  if (text.replace(/\[(?:email|number) removed\]/g, '').trim().length < 5)
    fail(400, 'Please write the question in a few more words.');
  const day = usageDay(now),
    key = keyOf(text),
    at = new Date(now).toISOString();
  return db.runTransaction(async (tx) => {
    const counter = db.doc(COUNTER),
      visitor = visitorRef(db, identity, day),
      [same, waiting, counted, used] = await Promise.all([
        tx.get(db.collection(QUESTIONS).where('key', '==', key).limit(1)),
        tx.get(query(db, 'waiting')),
        tx.get(counter),
        tx.get(visitor)
      ]);
    if (same.docs.length) return { number: same.docs[0].data().number, already: true };
    const totals = counted.exists ? counted.data() : {},
      today = totals.day === day ? totals.today || 0 : 0,
      mine = used.exists ? used.data().count || 0 : 0;
    if (used.exists && now - (used.data().lastAt || 0) < LIMITS.gapMs)
      fail(429, 'Please wait a minute before you send another question.');
    if (waiting.docs.length >= LIMITS.waiting || today >= LIMITS.day || mine >= LIMITS.visitor)
      fail(429, 'No more questions can be sent today. Please contact the Resident Aalim directly.');
    const number = (totals.last || 1000) + 1;
    tx.set(counter, { last: number, day, today: today + 1 });
    tx.set(visitor, { day, count: mine + 1, lastAt: now, expiresAt: new Date(now + 2 * 86400000) });
    tx.create(db.collection(QUESTIONS).doc(String(number)), {
      number,
      key,
      question: text,
      followsSistani: followsSistani === true,
      status: 'waiting',
      askedAt: at,
      deleteAfter: until(now),
      notified: false,
      revision: 0
    });
    return { number, already: false };
  });
}
const publicItem = (d) => ({
  number: d.number,
  question: d.question,
  answer: d.answer,
  topic: d.topic,
  scholar: d.scholar,
  reference: d.reference,
  publishedAt: d.publishedAt,
  updatedAt: d.updatedAt
});
const newest = (field) => (a, b) => (a[field] < b[field] ? 1 : a[field] > b[field] ? -1 : 0);
// What everyone can read, and the only part of the board Khadim ever sees.
async function published(db) {
  const found = await query(db, 'published').get();
  return found.docs.map((doc) => publicItem(doc.data())).sort(newest('publishedAt'));
}
async function desk(db) {
  const [waiting, live, off] = await Promise.all(
    ['waiting', 'published', 'off'].map((status) => query(db, status).get())
  );
  const list = (found, sort) =>
    found.docs
      .map((doc) => {
        const d = doc.data();
        return {
          ...publicItem(d),
          followsSistani: d.followsSistani,
          askedAt: d.askedAt,
          deleteAfter: d.deleteAfter || null,
          changedBy: d.changedBy || null,
          revision: d.revision
        };
      })
      .sort(newest(sort));
  return {
    waiting: list(waiting, 'askedAt').reverse(),
    published: list(live, 'publishedAt'),
    off: list(off, 'askedAt'),
    topics: TOPICS
  };
}
const words = (value, max, message, min = 1) => {
  const text = typeof value === 'string' ? value.trim() : '';
  if (text.length < min || text.length > max) fail(400, message);
  return text;
};
function readAnswer(input) {
  const question = words(
      input.question,
      SIZES.question,
      `Write the question in 5 to ${SIZES.question} characters.`,
      5
    ),
    answer = words(
      input.answer,
      SIZES.answer,
      `Write an answer of up to ${SIZES.answer} characters.`,
      2
    );
  if (!TOPICS.includes(input.topic)) fail(400, 'Choose a topic.');
  const scholar = words(
    input.scholar,
    SIZES.name,
    'Say whose ruling the answer follows.',
    3
  ).replace(/\s+/g, ' ');
  let reference = typeof input.reference === 'string' ? input.reference.trim() : '';
  if (reference) {
    let url = null;
    try {
      url = new URL(reference);
    } catch {
      // Refused below.
    }
    if (!url || url.protocol !== 'https:' || url.username || url.href.length > SIZES.reference)
      fail(400, 'The reference must be a full link that starts with https://');
    reference = url.href;
  }
  return { question, answer, topic: input.topic, scholar, reference };
}
// An answer still being worked on. Parts may be missing, and it is not public.
function readDraft(input) {
  const part = (value, max) => (typeof value === 'string' ? value.trim().slice(0, max) : '');
  return {
    question: words(
      input.question,
      SIZES.question,
      `Write the question in 5 to ${SIZES.question} characters.`,
      5
    ),
    answer: part(input.answer, SIZES.answer),
    topic: TOPICS.includes(input.topic) ? input.topic : '',
    scholar: part(input.scholar, SIZES.name),
    reference: part(input.reference, SIZES.reference)
  };
}
async function change(db, actor, input, now = Date.now()) {
  if (!Number.isSafeInteger(input?.number) || !Number.isSafeInteger(input.revision))
    fail(400, 'Reload the page and choose a question.');
  if (!['publish', 'save', 'off'].includes(input.action))
    fail(400, 'Choose what to do with the question.');
  const given = input.action === 'publish' ? readAnswer(input) : null,
    draft = input.action === 'save' ? readDraft(input) : null,
    at = new Date(now).toISOString();
  await db.runTransaction(async (tx) => {
    const ref = db.collection(QUESTIONS).doc(String(input.number)),
      snap = await tx.get(ref);
    if (!snap.exists) fail(404, 'This question is no longer here.');
    const before = snap.data();
    if (before.revision !== input.revision)
      fail(409, 'This question was changed in another window. Reload the page and try again.');
    if (draft && before.status === 'published')
      fail(400, 'This answer is public. Publish the change, or take it off the board first.');
    const { deleteAfter, ...was } = before,
      // Each of the two can see whether the other one made the last change.
      kept = { ...was, changedBy: actor.email === OWNER_EMAIL ? 'admin' : 'aalim' },
      revision = before.revision + 1;
    tx.set(
      ref,
      given
        ? {
            ...kept,
            ...given,
            key: keyOf(given.question),
            status: 'published',
            publishedAt: before.status === 'published' ? before.publishedAt : at,
            updatedAt: at,
            notified: true,
            revision
          }
        : {
            ...kept,
            ...(draft && { ...draft, key: keyOf(draft.question) }),
            status: draft ? 'waiting' : 'off',
            deleteAfter: until(now),
            notified: true,
            revision
          }
    );
    // Work in progress is not a decision about the board.
    if (draft) return;
    const done = given
      ? before.status === 'published'
        ? ['edited', 'Changed the answer to']
        : ['published', 'Published the answer to']
      : before.status === 'published'
        ? ['taken_off', 'Took off the board']
        : ['discarded', 'Discarded'];
    // Which question, never what it says.
    tx.create(db.collection('auditLog').doc(), {
      module: 'aalim-board',
      action: 'aalim_board.' + done[0],
      userId: actor.uid,
      userEmail: actor.email,
      note: `${done[1]} question ${input.number}`,
      timestamp: at
    });
  });
  return desk(db);
}
// Deletes what was never answered, or not on the board, for 90 days.
async function cleanup(db, now = Date.now()) {
  const old = await db
    .collection(QUESTIONS)
    .where('deleteAfter', '<=', new Date(now).toISOString())
    .limit(200)
    .get();
  let removed = 0;
  for (const doc of old.docs)
    await db.runTransaction(async (tx) => {
      const snap = await tx.get(doc.ref),
        d = snap.exists ? snap.data() : {};
      // He may have answered it a moment ago.
      if (d.status === 'published' || !d.deleteAfter || Date.parse(d.deleteAfter) > now) return;
      tx.delete(doc.ref);
      removed += 1;
    });
  return removed;
}
// Tells the Resident Aalim that questions wait. The email never repeats a question.
async function notify(
  db,
  send,
  { now = Date.now(), site = 'https://refreshed.muhammadiwelfare.org.au' } = {}
) {
  const fresh = await db.collection(QUESTIONS).where('notified', '==', false).limit(200).get();
  if (!fresh.docs.length) return 0;
  const notice = await db.doc(NOTICE).get();
  if (notice.exists && now - (notice.data().at || 0) < NOTICE_GAP_MS) return 0;
  const count = fresh.docs.length,
    numbers = fresh.docs.map((doc) => doc.data().number).sort((a, b) => a - b);
  await send({
    to: AALIM_EMAIL,
    service: 'aalim',
    key: 'aalim-board-' + createHash('sha256').update(numbers.join(',')).digest('hex'),
    subject:
      count === 1 ? 'A question is waiting for you' : `${count} questions are waiting for you`,
    body:
      'Assalamu alaikum,\n\n' +
      (count === 1
        ? `A visitor sent question ${numbers[0]} through the MWA website.`
        : `Visitors sent ${count} new questions through the MWA website.`) +
      `\n\nSign in with this Google account to read and answer: ${site}${DESK}\n\n` +
      `A question that is not answered is deleted after ${DAYS} days.\n\nMuhammadi Welfare Association`
  });
  await db.doc(NOTICE).set({ at: now });
  const batch = db.batch();
  for (const doc of fresh.docs) batch.update(doc.ref, { notified: true });
  await batch.commit();
  return count;
}
// The account behind a sign-in, if it is one of the two that may use the private page.
function editor(token) {
  const email = String(token?.email || '').toLowerCase();
  return token?.email_verified === true &&
    token.firebase?.sign_in_provider === 'google.com' &&
    [AALIM_EMAIL, OWNER_EMAIL].includes(email)
    ? email
    : null;
}
// A visitor's own question from the form, without Khadim. The browser check keeps out automatic posts.
async function askDirectly(req, { db, origins, verifyAppCheck }) {
  if (req.method !== 'POST') fail(405, 'Method not allowed.');
  if (!origins.has(req.get('Origin')) || !req.is('application/json'))
    fail(403, 'Use the MWA website to send a question.');
  await verifyAppCheck(req.get('X-Firebase-AppCheck'));
  const identity = extractClientIp(req, { fallback: '' });
  if (!identity) fail(403, 'Please refresh the page and try again.');
  const { aalimBoardEnabled } = await require('./mwa-ai-settings').read(db);
  if (!aalimBoardEnabled) fail(409, 'Questions cannot be sent at the moment.');
  const { question, follows, agreed, website } = req.body || {};
  // No visitor sees this field. A script that fills in everything is told nothing useful.
  if (website) fail(400, 'Your question could not be sent.');
  words(question, SIZES.question, `Write your question in 5 to ${SIZES.question} characters.`, 5);
  if (!['sistani', 'other'].includes(follows)) fail(400, 'Say whose rulings you follow.');
  if (agreed !== true) fail(400, 'Please confirm that your question may appear on the board.');
  return submit(db, { question, followsSistani: follows === 'sistani', identity });
}
async function handle(req, res, { db, getAuth, origins, verifyAppCheck }) {
  res.set('Cache-Control', 'no-store');
  res.set('X-Content-Type-Options', 'nosniff');
  try {
    const path = req.path.replace(/\/$/, '');
    if (['/api/aalim-board', '/api/aalim-board/status'].includes(path)) {
      if (req.method !== 'GET') fail(405, 'Method not allowed.');
      const { aalimBoardEnabled } = await require('./mwa-ai-settings').read(db);
      // The home page only needs to know whether to show its button.
      if (path.endsWith('/status')) return res.json({ enabled: aalimBoardEnabled });
      return res.json({
        enabled: aalimBoardEnabled,
        topics: TOPICS,
        items: aalimBoardEnabled ? await published(db) : []
      });
    }
    if (path === '/api/aalim-board/ask')
      return res.json(await askDirectly(req, { db, origins, verifyAppCheck }));
    if (path !== '/api/aalim-board/desk') fail(404, 'Not found.');
    if (!['GET', 'POST'].includes(req.method)) fail(405, 'Method not allowed.');
    if (req.method === 'POST' && (!origins.has(req.get('Origin')) || !req.is('application/json')))
      fail(403, 'Use the MWA website and JSON requests.');
    const bearer = /^Bearer (.+)$/.exec(req.get('Authorization') || '');
    if (!bearer) fail(401, 'Sign in with Google.');
    let token;
    try {
      token = await getAuth().verifyIdToken(bearer[1], true);
    } catch {
      fail(401, 'Sign in again.');
    }
    const email = editor(token);
    if (!email)
      fail(403, 'This page opens only for the Resident Aalim and the Super Admin, with Google.');
    return res.json(
      req.method === 'GET' ? await desk(db) : await change(db, { uid: token.uid, email }, req.body)
    );
  } catch (error) {
    return res
      .status(error.status || 503)
      .json({ error: error.status ? error.message : 'The board is temporarily unavailable.' });
  }
}
module.exports = {
  AALIM_EMAIL,
  QUESTIONS,
  PAGE,
  TOPICS,
  LIMITS,
  submit,
  published,
  desk,
  change,
  cleanup,
  notify,
  editor,
  handle
};
