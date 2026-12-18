'use strict';
// MWA Khadim on/off switch (#286). The public status route returns one boolean; changing the
// switch needs Tools & Automation access and is audited. Usage is a count only, never chat text.
const Store = require('./community-store'),
  M = require('./community-identity');
const { LIMITS, usageDay } = require('./mwa-ai-usage');
const PATH = '_mwaAiSettings/main';
const MODULE = ['tools-automation'];
// Never saved means on, as before this switch existed. A malformed saved value means off.
function parse(snap) {
  if (!snap.exists) return { enabled: true, revision: 0, updatedAt: null };
  const data = snap.data();
  return {
    enabled: data.enabled === true,
    revision: Number.isSafeInteger(data.revision) ? data.revision : 0,
    updatedAt: data.updatedAt || null
  };
}
const read = async (db) => parse(await db.doc(PATH).get());
async function status(db, res) {
  res.set('Cache-Control', 'no-store');
  try {
    return res.json({ enabled: (await read(db)).enabled });
  } catch {
    return res.status(503).json({ error: 'MWA Khadim status is temporarily unavailable.' });
  }
}
async function view(db, actor, now = Date.now()) {
  await Store.requireAccess(db, actor, MODULE);
  const [settings, usage] = await Promise.all([read(db), db.doc('_mwaAiUsage/global').get()]);
  const today = usage.exists && usage.data().day === usageDay(now) ? usage.data().count : 0;
  return { ...settings, usage: { today: Number(today) || 0, limit: LIMITS.site } };
}
async function save(db, actor, input, now = Date.now()) {
  if (
    typeof input?.enabled !== 'boolean' ||
    !Number.isSafeInteger(input.revision) ||
    input.revision < 0
  )
    M.fail(400, 'Reload the MWA Khadim settings before saving.');
  await db.runTransaction(async (tx) => {
    await Store.requireAccess(db, actor, MODULE, tx);
    const ref = db.doc(PATH),
      before = parse(await tx.get(ref));
    if (before.revision !== input.revision)
      M.fail(409, 'These settings were changed by someone else. Reload and try again.');
    const at = new Date(now).toISOString(),
      revision = before.revision + 1;
    tx.set(ref, { enabled: input.enabled, revision, updatedAt: at, updatedBy: actor.uid });
    tx.create(db.collection('auditLog').doc(), {
      module: 'tools-automation',
      action: input.enabled ? 'khadim.enabled' : 'khadim.disabled',
      userId: actor.uid,
      userEmail: actor.token?.email || null,
      note: 'MWA Khadim turned ' + (input.enabled ? 'on' : 'off'),
      diff: { enabled: { before: before.enabled, after: input.enabled } },
      timestamp: at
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
      req.method === 'GET' ? await view(db, actor) : await save(db, actor, req.body || {})
    );
  } catch (e) {
    return res
      .status(e.status || 503)
      .json({ error: e.status ? e.message : 'MWA Khadim settings are temporarily unavailable.' });
  }
}
module.exports = { PATH, read, status, view, save, handle };
