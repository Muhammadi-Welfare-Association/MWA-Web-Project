// SMS settings (#454): switches, sender name, monthly limit and a test message. Super Admin only.
'use strict';
const { randomUUID } = require('node:crypto');
const S = require('./sms-service'),
  { resolveAdmin } = require('./moduleAccess'),
  { isOwner } = require('./adminAccess');
const MAX_LIMIT = 20000;
const fail = (status, message) => {
  throw Object.assign(Error(message), { status });
};
/** +61412345678 from an Australian mobile typed in any usual way. */
function mobile(value) {
  const digits = String(value || '').replace(/[\s()-]/g, ''),
    full = digits.replace(/^(?:\+?61|0)(?=4\d{8}$)/, '+61');
  if (!S.recipient(full)) fail(400, 'Enter an Australian mobile number, such as 0412 345 678.');
  return full;
}
async function view(db, now = Date.now()) {
  const saved = await S.settings(db),
    used = (await S.usageRef(db, now).get()).data() || {};
  return {
    modules: Object.entries(S.MODULES).map(([id, name]) => ({ id, name, on: saved.modules[id] })),
    senderId: saved.senderId,
    monthlyLimit: saved.monthlyLimit,
    coordinatorMobiles: saved.coordinatorMobiles,
    test: saved.test ? { at: saved.test.at, state: saved.test.state || 'waiting' } : null,
    revision: saved.revision,
    updatedAt: saved.updatedAt,
    usage: {
      parts: used.parts || 0,
      messages: used.messages || 0,
      blocked: used.blocked || 0,
      problem: used.problem || '',
      problemAt: used.problemAt || null
    }
  };
}
function clean(input) {
  const senderId = typeof input?.senderId === 'string' ? input.senderId.trim() : null,
    modules = input?.modules;
  if (senderId === null || !modules || !Number.isSafeInteger(input.revision))
    fail(400, 'Reload the SMS settings before saving.');
  if (senderId && !/^(?=.*[A-Za-z])[A-Za-z0-9 ]{3,11}$/.test(senderId))
    fail(400, 'The sender name needs 3 to 11 letters or numbers, with at least one letter.');
  if (
    !Number.isSafeInteger(input.monthlyLimit) ||
    input.monthlyLimit < 0 ||
    input.monthlyLimit > MAX_LIMIT
  )
    fail(400, `Choose a monthly limit from 0 to ${MAX_LIMIT}.`);
  if (!Array.isArray(input.coordinatorMobiles) || input.coordinatorMobiles.length > 4)
    fail(400, 'Add up to four coordinator mobiles.');
  const next = {
    modules: Object.fromEntries(Object.keys(S.MODULES).map((id) => [id, modules[id] === true])),
    senderId,
    monthlyLimit: input.monthlyLimit,
    coordinatorMobiles: [...new Set(input.coordinatorMobiles.map(mobile))]
  };
  if (Object.values(next.modules).some(Boolean) && !(senderId && next.monthlyLimit))
    fail(400, 'Set the sender name and the monthly limit before turning SMS on.');
  return next;
}
function audit(db, tx, actor, action, note, diff = null) {
  tx.create(db.collection('auditLog').doc(), {
    module: 'tools-automation',
    action,
    userId: actor.uid,
    userEmail: actor.email || null,
    note,
    diff,
    timestamp: new Date().toISOString()
  });
}
async function save(db, actor, input) {
  const next = clean(input);
  await db.runTransaction(async (tx) => {
    const ref = db.doc(S.SETTINGS),
      before = S.parse((await tx.get(ref)).data());
    if (before.revision !== input.revision)
      fail(409, 'These settings were changed by someone else. Reload and try again.');
    tx.set(
      ref,
      {
        ...next,
        revision: before.revision + 1,
        updatedAt: new Date().toISOString(),
        updatedBy: actor.uid
      },
      { merge: true }
    );
    // Mobile numbers stay out of the audit log.
    const shown = ({ modules, senderId, monthlyLimit, coordinatorMobiles }) => ({
        ...modules,
        senderId,
        monthlyLimit,
        coordinatorMobiles: coordinatorMobiles.length
      }),
      [was, now] = [shown(before), shown(next)];
    audit(
      db,
      tx,
      actor,
      'sms.settings_saved',
      'SMS settings saved',
      Object.fromEntries(
        Object.keys(now)
          .filter((key) => was[key] !== now[key])
          .map((key) => [key, { before: was[key], after: now[key] }])
      )
    );
  });
  return view(db);
}
/** The worker holds the DataFlows key, so it sends the test within about five minutes. */
async function test(db, actor, input) {
  const to = mobile(input?.mobile),
    now = Date.now();
  await db.runTransaction(async (tx) => {
    const ref = db.doc(S.SETTINGS),
      saved = S.parse((await tx.get(ref)).data());
    if (!saved.senderId || !saved.monthlyLimit)
      fail(409, 'Save the sender name and the monthly limit first.');
    if (saved.test && now - saved.test.at < 60000)
      fail(429, 'Please wait a minute before sending another test.');
    tx.update(ref, { test: { id: randomUUID(), to, at: now } });
    audit(db, tx, actor, 'sms.test_requested', 'Test SMS requested');
  });
  return view(db);
}
async function handle(req, res, { db, getAuth, origins }) {
  res.set('Cache-Control', 'no-store');
  res.set('X-Content-Type-Options', 'nosniff');
  try {
    if (!['GET', 'POST'].includes(req.method)) fail(405, 'Method not allowed.');
    if (req.method === 'POST' && (!origins.has(req.get('Origin')) || !req.is('application/json')))
      fail(403, 'Use the MWA website and JSON requests.');
    const bearer = /^Bearer (.+)$/.exec(req.get('Authorization') || '');
    if (!bearer) fail(401, 'Sign in as the Super Admin.');
    let token;
    try {
      token = await getAuth().verifyIdToken(bearer[1], true);
    } catch {
      fail(401, 'Your session expired. Please sign in again.');
    }
    const actor = await resolveAdmin(db, token.uid, token);
    if (!actor || !isOwner(actor.email)) fail(403, 'Only the MWA Super Admin can change SMS.');
    if (req.method === 'GET') return res.json(await view(db));
    if (req.body?.action === 'save') return res.json(await save(db, actor, req.body));
    if (req.body?.action === 'test') return res.json(await test(db, actor, req.body));
    fail(400, 'Choose what to do.');
  } catch (error) {
    if (!error.status) console.error('SMS settings failed', error);
    return res.status(error.status || 503).json({
      error: error.status ? error.message : 'SMS settings are temporarily unavailable.'
    });
  }
}
module.exports = { view, clean, save, test, handle };
