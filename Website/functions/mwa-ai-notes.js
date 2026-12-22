'use strict';
// Khadim notes (#364): short public facts and contacts that Tools & Automation officers edit, so a
// change needs no code change or deploy. Khadim may repeat any note to anyone, so notes are public.
const Store = require('./community-store'),
  M = require('./community-identity');
const PATH = '_mwaAiSettings/notes';
const MODULE = ['tools-automation'];
const MAX_NOTES = 50,
  MAX_LENGTH = 300;
// Used until notes are first saved: what was fixed in code before #364 (#333, #345).
const STARTING = [
  'There is ample parking at the MWA venue.',
  'For Niaz, contact Salman Kazmi.',
  'For event bookings, contact Azeem Zaidi.',
  'For reciters, contact Qamber Rizvi.',
  'For a ladies or kids programme, contact Sister Iram Rizvi for anything about it, including Niaz and reciters.'
].map((text, i) => ({ id: 'start-' + (i + 1), text, enabled: true }));
const ID = /^[a-z0-9-]{1,40}$/;
const clean = (text) => String(text).replace(/\s+/g, ' ').trim();
// Phone numbers have at most 11 digits (+61 4xx xxx xxx). Card and bank numbers are longer, or named.
function privateNumber(text) {
  const runs = text.match(/\d[\d -]*\d/g) || [];
  if (runs.some((run) => run.replace(/\D/g, '').length >= 12)) return true;
  return /\b(bsb|iban|swift|cvv|cvc|card (?:number|no)|account (?:number|no)|acc(?:ount)? #)/i.test(
    text
  );
}
function parse(snap) {
  if (!snap.exists) return { notes: STARTING, revision: 0, updatedAt: null };
  const data = snap.data();
  return {
    notes: (Array.isArray(data.notes) ? data.notes : [])
      .filter((n) => n && ID.test(n.id) && typeof n.text === 'string')
      .slice(0, MAX_NOTES)
      .map((n) => ({ id: n.id, text: n.text.slice(0, MAX_LENGTH), enabled: n.enabled === true })),
    revision: Number.isSafeInteger(data.revision) ? data.revision : 0,
    updatedAt: data.updatedAt || null
  };
}
const read = async (db) => parse(await db.doc(PATH).get());
// The notes Khadim uses, one per line. Unreadable notes fall back to none rather than failing a question.
async function forKhadim(db) {
  try {
    return (await read(db)).notes
      .filter((n) => n.enabled)
      .map((n) => '- ' + n.text)
      .join('\n');
  } catch {
    return '';
  }
}
function validate(input) {
  if (!Array.isArray(input?.notes) || !Number.isSafeInteger(input.revision) || input.revision < 0)
    M.fail(400, 'Reload the Khadim notes before saving.');
  if (input.notes.length > MAX_NOTES) M.fail(400, `Keep to ${MAX_NOTES} notes or fewer.`);
  const seen = new Set();
  return input.notes.map((n, i) => {
    const text = clean(n?.text ?? '');
    if (!n || !ID.test(n.id) || seen.has(n.id) || typeof n.enabled !== 'boolean')
      M.fail(400, 'Reload the Khadim notes before saving.');
    seen.add(n.id);
    if (!text) M.fail(400, `Note ${i + 1} is empty. Write something or delete it.`);
    if (text.length > MAX_LENGTH)
      M.fail(400, `Note ${i + 1} is longer than ${MAX_LENGTH} characters. Shorten it.`);
    if (privateNumber(text))
      M.fail(
        400,
        `Note ${i + 1} looks like it has a card or bank account number. Notes are public, so remove it.`
      );
    return { id: n.id, text, enabled: n.enabled };
  });
}
// A short, readable summary for the audit log.
function summary(before, after) {
  const was = new Map(before.map((n) => [n.id, n])),
    now = new Map(after.map((n) => [n.id, n])),
    parts = [];
  const count = (n, word) => n && parts.push(`${n} ${word}`);
  count(after.filter((n) => !was.has(n.id)).length, 'added');
  count(after.filter((n) => was.has(n.id) && was.get(n.id).text !== n.text).length, 'edited');
  count(
    after.filter((n) => was.has(n.id) && was.get(n.id).enabled !== n.enabled && n.enabled).length,
    'turned on'
  );
  count(
    after.filter((n) => was.has(n.id) && was.get(n.id).enabled !== n.enabled && !n.enabled).length,
    'turned off'
  );
  count(before.filter((n) => !now.has(n.id)).length, 'deleted');
  if (!parts.length && before.map((n) => n.id).join() !== after.map((n) => n.id).join())
    parts.push('reordered');
  return parts.join(', ');
}
async function view(db, actor) {
  await Store.requireAccess(db, actor, MODULE);
  return { ...(await read(db)), limits: { notes: MAX_NOTES, length: MAX_LENGTH } };
}
async function save(db, actor, input, now = Date.now()) {
  const notes = validate(input);
  await db.runTransaction(async (tx) => {
    await Store.requireAccess(db, actor, MODULE, tx);
    const ref = db.doc(PATH),
      before = parse(await tx.get(ref));
    if (before.revision !== input.revision)
      M.fail(409, 'The notes were changed by someone else. Reload and try again.');
    const change = summary(before.notes, notes);
    if (!change) return;
    const at = new Date(now).toISOString();
    tx.set(ref, { notes, revision: before.revision + 1, updatedAt: at, updatedBy: actor.uid });
    tx.create(db.collection('auditLog').doc(), {
      module: 'tools-automation',
      action: 'khadim.notes_saved',
      userId: actor.uid,
      userEmail: actor.token?.email || null,
      note: 'MWA Khadim notes: ' + change,
      diff: { notes: { before: before.notes, after: notes } },
      timestamp: at
    });
  });
  return view(db, actor);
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
      req.method === 'GET' ? await view(db, actor) : await save(db, actor, req.body || {})
    );
  } catch (e) {
    return res
      .status(e.status || 503)
      .json({ error: e.status ? e.message : 'Khadim notes are temporarily unavailable.' });
  }
}
module.exports = {
  PATH,
  STARTING,
  MAX_NOTES,
  MAX_LENGTH,
  privateNumber,
  read,
  forKhadim,
  view,
  save,
  handle
};
