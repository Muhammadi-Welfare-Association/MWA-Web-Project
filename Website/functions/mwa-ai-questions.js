'use strict';
// Questions visitors asked Khadim, so officers can see what he could not answer. Kept only while
// the switch is on and only when the visitor's chat showed the notice. Never the answer, a name, an
// account, an address or a recording. Deleted after 30 days.
const Store = require('./community-store'),
  M = require('./community-identity');
const QUESTIONS = '_mwaAiQuestions';
const MODULE = ['tools-automation'];
const DAYS = 30,
  SHOWN = 200,
  MAX_LENGTH = 500;
const RESULTS = ['answered', 'unsure', 'not_found', 'aalim', 'problem'];
const oldest = (now) => new Date(now - DAYS * 86400000).toISOString();
const DIGIT = '[0-9\u06f0-\u06f9\u0660-\u0669]';
const NUMBER = new RegExp(`\\+?\\(?${DIGIT}(?:[ ().-]{0,2}${DIGIT}){6,}`, 'g');
// Whatever a visitor typed by mistake that would let someone reach or identify them.
const clean = (text) =>
  String(text || '')
    .replace(/\s+/g, ' ')
    .replace(/[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+/g, '[email removed]')
    .replace(NUMBER, '[number removed]')
    .trim()
    .slice(0, MAX_LENGTH);
// Khadim does not say in a field that he could not help, so his usual words are looked for.
const UNSURE =
  /\b(?:could not|couldn['’]t|cannot|can['’]t) find\b|\b(?:do not|don['’]t) have (?:that|this|the|any|enough)\b|\bonly help with MWA\b|معلومات (?:موجود |دستیاب )?نہیں|نہیں مل/i;
const resultOf = (answer) => (UNSURE.test(answer || '') ? 'unsure' : 'answered');
// A question that could not be kept never holds up or breaks the reply.
async function keep(db, { question, result, spoken = false }, now = Date.now()) {
  const text = clean(question);
  if (!text || !RESULTS.includes(result)) return;
  try {
    await db
      .collection(QUESTIONS)
      .doc()
      .create({ question: text, result, spoken: spoken === true, at: new Date(now).toISOString() });
  } catch (error) {
    // The reason only, never the question.
    console.warn('A Khadim question was not kept:', error.code || error.name);
  }
}
async function cleanup(db, now = Date.now()) {
  const old = await db.collection(QUESTIONS).where('at', '<', oldest(now)).limit(400).get();
  if (!old.docs.length) return 0;
  const batch = db.batch();
  for (const doc of old.docs) batch.delete(doc.ref);
  await batch.commit();
  return old.docs.length;
}
async function view(db, actor, now = Date.now()) {
  await Store.requireAccess(db, actor, MODULE);
  const found = await db
    .collection(QUESTIONS)
    .where('at', '>=', oldest(now))
    .orderBy('at', 'desc')
    .limit(SHOWN)
    .get();
  return {
    questions: found.docs.map((doc) => {
      const { question, result, spoken, at } = doc.data();
      return { id: doc.id, question, result, spoken, at };
    }),
    limits: { days: DAYS, shown: SHOWN }
  };
}
async function remove(db, actor, input, now = Date.now()) {
  if (typeof input?.remove !== 'string' || !/^[\w-]{1,60}$/.test(input.remove))
    M.fail(400, 'Choose a question to delete.');
  await db.runTransaction(async (tx) => {
    await Store.requireAccess(db, actor, MODULE, tx);
    const ref = db.collection(QUESTIONS).doc(input.remove);
    if (!(await tx.get(ref)).exists) return;
    tx.delete(ref);
    // Who deleted one, without repeating what it said.
    tx.create(db.collection('auditLog').doc(), {
      module: 'tools-automation',
      action: 'khadim.question_deleted',
      userId: actor.uid,
      userEmail: actor.token?.email || null,
      note: 'Deleted one question asked to MWA Khadim',
      timestamp: new Date(now).toISOString()
    });
  });
  return view(db, actor, now);
}
async function handle(req, res, { db, getAuth, origins }) {
  res.set('Cache-Control', 'no-store');
  res.set('X-Content-Type-Options', 'nosniff');
  try {
    if (!['GET', 'POST'].includes(req.method)) M.fail(405, 'Method not allowed.');
    if (req.method === 'POST' && (!origins.has(req.get('Origin')) || !req.is('application/json')))
      M.fail(403, 'Use the MWA website and JSON requests.');
    const bearer = /^Bearer (.+)$/.exec(req.get('Authorization') || '');
    if (!bearer) M.fail(401, 'Admin sign-in required.');
    let token;
    try {
      token = await getAuth().verifyIdToken(bearer[1], true);
    } catch {
      M.fail(401, 'Sign in again.');
    }
    const actor = { uid: token.uid, token };
    return res.json(
      req.method === 'GET' ? await view(db, actor) : await remove(db, actor, req.body)
    );
  } catch (error) {
    return res
      .status(error.status || 503)
      .json({ error: error.status ? error.message : 'Questions are temporarily unavailable.' });
  }
}
module.exports = { QUESTIONS, DAYS, clean, resultOf, keep, cleanup, view, remove, handle };
