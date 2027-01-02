'use strict';
// MWA Khadim and voice switches (#286, #287). The public status route returns on and off only; changing
// a switch needs Tools & Automation access and is audited. Usage is a count only, never chat text.
const Store = require('./community-store'),
  M = require('./community-identity');
const { LIMITS, VOICE_LIMITS, usageDay } = require('./mwa-ai-usage');
const { isOwner } = require('./adminAccess');
const isSuperAdmin = (actor) => actor.token?.email_verified === true && isOwner(actor.token.email);
const PATH = '_mwaAiSettings/main';
const MODULE = ['tools-automation'];
// Khadim: never saved means on, as before this switch existed. Voice starts off. A malformed saved
// value means off for both, and voice is never available while Khadim is off.
// Who speaks (#421): OpenAI's voice unless turned off, Google only once turned on. Both on means OpenAI's
// speaks and Google is the backup; both off means text only.
const SWITCHES = {
  enabled: { action: 'khadim.', name: 'MWA Khadim' },
  voiceEnabled: { action: 'khadim.voice_', name: 'MWA Khadim voice' },
  // Named after the first OpenAI voice; it now means Cedar (#427).
  ashEnabled: { action: 'khadim.openai_voice_', name: 'MWA Khadim OpenAI voice' },
  googleVoiceEnabled: { action: 'khadim.google_voice_', name: 'MWA Khadim Google voice' },
  // Answers to religious questions from Sistani.org (#432). Off until the Resident Aalim has tested them.
  sistaniEnabled: { action: 'khadim.sistani_', name: 'MWA Khadim answers from Sistani.org' },
  // The public Aalim Q&A Board, and Khadim's use of it (#509). Only the Super Admin may switch it.
  aalimBoardEnabled: { action: 'khadim.aalim_board_', name: 'Aalim Q&A Board' },
  // Keeps the words of questions for 30 days, for officers (mwa-ai-questions.js).
  questionsEnabled: { action: 'khadim.questions_', name: 'MWA Khadim keeping questions' }
};
function parse(snap) {
  if (!snap.exists)
    return {
      enabled: true,
      voiceEnabled: false,
      ashEnabled: true,
      googleVoiceEnabled: false,
      sistaniEnabled: false,
      aalimBoardEnabled: false,
      questionsEnabled: false,
      revision: 0,
      updatedAt: null
    };
  const data = snap.data();
  return {
    enabled: data.enabled === true,
    voiceEnabled: data.voiceEnabled === true,
    ashEnabled: (data.ashEnabled ?? true) === true,
    googleVoiceEnabled: data.googleVoiceEnabled === true,
    sistaniEnabled: data.sistaniEnabled === true,
    aalimBoardEnabled: data.aalimBoardEnabled === true,
    questionsEnabled: data.questionsEnabled === true,
    revision: Number.isSafeInteger(data.revision) ? data.revision : 0,
    updatedAt: data.updatedAt || null
  };
}
const read = async (db) => parse(await db.doc(PATH).get());
async function status(db, res) {
  res.set('Cache-Control', 'no-store');
  try {
    const { enabled, voiceEnabled, questionsEnabled } = await read(db);
    return res.json({ enabled, voice: enabled && voiceEnabled, questions: questionsEnabled });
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
    mayChangeBoard: isSuperAdmin(actor),
    usage: { today: today(usage, 'count'), limit: LIMITS.site },
    voiceUsage: { today: today(voice, 'replies'), limit: VOICE_LIMITS.replies }
  };
}
async function save(db, actor, input, now = Date.now()) {
  if (
    typeof input?.enabled !== 'boolean' ||
    typeof input.voiceEnabled !== 'boolean' ||
    // A page opened before these switches existed does not send them; they then stay as saved.
    [
      'ashEnabled',
      'googleVoiceEnabled',
      'sistaniEnabled',
      'aalimBoardEnabled',
      'questionsEnabled'
    ].some((key) => input[key] !== undefined && typeof input[key] !== 'boolean') ||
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
    const next = Object.fromEntries(
      Object.keys(SWITCHES).map((key) => [key, input[key] ?? before[key]])
    );
    const changed = Object.keys(SWITCHES).filter((key) => before[key] !== next[key]);
    if (!changed.length) return;
    if (changed.includes('aalimBoardEnabled') && !isSuperAdmin(actor))
      M.fail(403, 'Only the MWA Super Admin can switch the Aalim Q&A Board.');
    const at = new Date(now).toISOString(),
      revision = before.revision + 1;
    tx.set(ref, {
      ...next,
      revision,
      updatedAt: at,
      updatedBy: actor.uid
    });
    for (const key of changed) {
      const { action, name } = SWITCHES[key],
        on = next[key];
      tx.create(db.collection('auditLog').doc(), {
        module: 'tools-automation',
        action: action + (on ? 'enabled' : 'disabled'),
        userId: actor.uid,
        userEmail: actor.token?.email || null,
        note: name + ' turned ' + (on ? 'on' : 'off'),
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
