'use strict';
// MWA Khadim and voice switches (#286, #287). The public status route returns two booleans; changing
// a switch needs Tools & Automation access and is audited. Usage is a count only, never chat text.
const Store = require('./community-store'),
  M = require('./community-identity');
const { LIMITS, VOICE_LIMITS, usageDay } = require('./mwa-ai-usage');
const PATH = '_mwaAiSettings/main';
const MODULE = ['tools-automation'];
// Khadim: never saved means on, as before this switch existed. Voice starts off. A malformed saved
// value means off for both, and voice is never available while Khadim is off.
function parse(snap) {
  if (!snap.exists) return { enabled: true, voiceEnabled: false, revision: 0, updatedAt: null };
  const data = snap.data();
  return {
    enabled: data.enabled === true,
    voiceEnabled: data.voiceEnabled === true,
    revision: Number.isSafeInteger(data.revision) ? data.revision : 0,
    updatedAt: data.updatedAt || null
  };
}
const read = async (db) => parse(await db.doc(PATH).get());
async function status(db, res) {
  res.set('Cache-Control', 'no-store');
  try {
    const { enabled, voiceEnabled } = await read(db);
    return res.json({ enabled, voice: enabled && voiceEnabled });
  } catch {
    return res.status(503).json({ error: 'MWA Khadim status is temporarily unavailable.' });
  }
}
async function view(db, actor, now = Date.now()) {
  await Store.requireAccess(db, actor, MODULE);
  const [settings, usage, voice] = await Promise.all([
    read(db),
    db.doc('_mwaAiUsage/global').get(),
    db.doc('_mwaAiUsage/voice').get()
  ]);
  const today = (snap, key) =>
    (snap.exists && snap.data().day === usageDay(now) && Number(snap.data()[key])) || 0;
  return {
    ...settings,
    usage: { today: today(usage, 'count'), limit: LIMITS.site },
    voiceUsage: { today: today(voice, 'replies'), limit: VOICE_LIMITS.replies }
  };
}
async function save(db, actor, input, now = Date.now()) {
  if (
    typeof input?.enabled !== 'boolean' ||
    typeof input.voiceEnabled !== 'boolean' ||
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
    const changed = ['enabled', 'voiceEnabled'].filter((key) => before[key] !== input[key]);
    if (!changed.length) return;
    const at = new Date(now).toISOString(),
      revision = before.revision + 1;
    tx.set(ref, {
      enabled: input.enabled,
      voiceEnabled: input.voiceEnabled,
      revision,
      updatedAt: at,
      updatedBy: actor.uid
    });
    for (const key of changed) {
      const voice = key === 'voiceEnabled',
        on = input[key];
      tx.create(db.collection('auditLog').doc(), {
        module: 'tools-automation',
        action: (voice ? 'khadim.voice_' : 'khadim.') + (on ? 'enabled' : 'disabled'),
        userId: actor.uid,
        userEmail: actor.token?.email || null,
        note: (voice ? 'MWA Khadim voice turned ' : 'MWA Khadim turned ') + (on ? 'on' : 'off'),
        diff: { [key]: { before: before[key], after: on } },
        timestamp: at
      });
    }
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
