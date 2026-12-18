'use strict';
const { randomUUID } = require('node:crypto'),
  Catalog = require('./notification-catalog.json'),
  Runtime = require('./notification-runtime-policy'),
  Schedule = require('./notification-schedule'),
  Store = require('./community-store'),
  M = require('./community-identity'),
  E = require('./membership-payment-evidence');
const scopes = (actor, values) => values.some((v) => actor.modules.includes(v));
async function legacy(db, def, tx) {
  const read = (r) => (tx ? tx.get(r) : r.get());
  if (def.module !== 'niaz') return { fallback: def.defaultEnabled };
  const c = (await read(db.doc('_niazPrivate/settings'))).data() || {};
  return {
    fallback:
      c.notificationEnabled === true &&
      (def.id !== 'niaz.sponsor-followup' || c.threeDayFollowup === true),
    legacyEnabledAt: c.enabledAt || null,
    prerequisite:
      c.notificationEnabled === true
        ? 'Niaz email delivery enabled'
        : 'Niaz email delivery setup is paused'
  };
}
function state(def, extra) {
  if (def.adapter === 'membership-renewal')
    return 'Requires issued renewal bills and verified payment/contact checks; delivery release is disabled by default.';
  if (def.adapter === 'membership-applicant')
    return 'Sent to the applicant’s verified email at that step; delivery release is disabled by default.';
  if (def.adapter === 'membership-standing')
    return 'Sent once when unpaid fees suspend or end a membership; it has its own switch, off until the Secretary approves the wording.';
  if (def.adapter === 'calendar-scheduled')
    return def.kind === 'recurring'
      ? 'Starts on the chosen future date; pending source records are rechecked before each digest.'
      : 'Confirmed future bookings are rechecked before each reminder.';
  if (def.adapter === 'pending')
    return 'Existing module workflow; central delivery adapter is not connected yet.';
  if (def.adapter === 'authentication')
    return 'Managed by the authentication service; required verification and recovery notices are not changed here.';
  if (def.adapter === 'manual') return 'Sent explicitly by the administrator writing the reply.';
  return extra.prerequisite || 'Existing email delivery and recipient safeguards still apply.';
}
async function list(db, actor) {
  const current = await Store.requireAccess(db, actor, ['tools-automation']),
    rules = [];
  for (const def of Catalog.rules) {
    if (!scopes(current, def.viewScopes)) continue;
    const extra = await legacy(db, def),
      rule = await Runtime.read(db, def.id, extra);
    rules.push({
      id: def.id,
      module: def.module,
      moduleName: def.moduleName,
      name: def.name,
      kind: def.kind,
      anchor: def.anchor || null,
      editable: def.editable,
      canManage: def.editable && scopes(current, def.manageScopes),
      value: { enabled: rule.enabled, channels: rule.channels, schedule: rule.schedule },
      revision: rule.revision,
      invalid: rule.invalid === true,
      explicit: rule.explicit,
      deliveryState: state(def, extra)
    });
  }
  await Store.requireAccess(db, actor, ['tools-automation']);
  await db.collection('auditLog').add({
    module: 'tools-automation',
    action: 'notification.settings_viewed',
    userId: actor.uid,
    count: rules.length,
    timestamp: new Date().toISOString()
  });
  return {
    channels: Catalog.channels,
    rules,
    editingEnabled: process.env.MWA_NOTIFICATION_SETTINGS_ENABLED === 'true'
  };
}
async function save(
  db,
  actor,
  input,
  { enabled = process.env.MWA_NOTIFICATION_SETTINGS_ENABLED === 'true' } = {}
) {
  const current = await Store.requireAccess(db, actor, ['tools-automation']),
    def = Runtime.definition(input.ruleId);
  if (!def || !scopes(current, def.manageScopes))
    M.fail(403, 'Tools and the relevant module management permission are both required.');
  if (!def.editable) M.fail(409, 'This workflow is controlled by its source service.');
  if (!enabled) M.fail(503, 'Notification settings editing has not been released.');
  if (!M.validId(input.requestId) || !Number.isSafeInteger(input.revision) || input.revision < 0)
    M.fail(400, 'Reload the current notification rule before saving.');
  const value = Schedule.clean(input.value, def),
    fingerprint = E.hash({ ruleId: def.id, revision: input.revision, value }),
    requestRef = db.doc('_notificationRuleRequests/' + E.hash([actor.uid, input.requestId]));
  return db.runTransaction(async (tx) => {
    const latest = await Store.requireAccess(db, actor, ['tools-automation'], tx);
    if (!scopes(latest, def.manageScopes)) M.fail(403, 'The module management permission changed.');
    const previous = await tx.get(requestRef);
    if (previous.exists) {
      if (previous.data().fingerprint !== fingerprint)
        M.fail(409, 'This request ID was already used.');
      return { ...previous.data().result, replayed: true };
    }
    const extra = await legacy(db, def, tx),
      before = await Runtime.read(db, def.id, { ...extra, reader: tx });
    if (before.invalid) M.fail(409, 'The stored rule needs controlled recovery.');
    if (
      def.kind === 'recurring' &&
      value.enabled &&
      !before.explicit &&
      value.schedule.startDate <= Schedule.local().date
    )
      M.fail(400, 'Choose a future Sydney start date when replacing the legacy digest schedule.');
    if (before.revision !== input.revision)
      M.fail(409, 'Notification settings changed. Reload this rule.');
    const at = new Date().toISOString(),
      revision = before.revision + 1,
      record = {
        ruleId: def.id,
        ...value,
        revision,
        enabledAt: value.enabled ? (before.enabled ? before.enabledAt || null : at) : null,
        updatedAt: at,
        updatedBy: actor.uid
      },
      historyId = randomUUID(),
      result = { ruleId: def.id, revision, value };
    tx.set(db.doc('_notificationRules/' + def.id), record);
    tx.create(db.doc('_notificationRuleHistory/' + historyId), {
      ruleId: def.id,
      before,
      after: record,
      actorUid: actor.uid,
      createdAt: at
    });
    tx.create(requestRef, { fingerprint, result, createdAt: at });
    tx.create(db.collection('auditLog').doc(), {
      module: 'tools-automation',
      action: 'notification.rule_updated',
      userId: actor.uid,
      ruleId: def.id,
      sourceModule: def.module,
      enabled: value.enabled,
      revision,
      timestamp: at
    });
    return { ...result, replayed: false };
  });
}
async function handle(req, res, { db, getAuth, origins }) {
  res.set('Cache-Control', 'no-store');
  res.set('X-Content-Type-Options', 'nosniff');
  try {
    if (!['GET', 'POST'].includes(req.method)) M.fail(405, 'Method not allowed.');
    if (req.method === 'POST' && (!origins.has(req.get('Origin')) || !req.is('application/json')))
      M.fail(403, 'Use the MWA website and JSON requests.');
    if (Buffer.byteLength(JSON.stringify(req.body || {})) > 16000)
      M.fail(413, 'Notification rule is too large.');
    const token = /^Bearer (.+)$/.exec(req.get('Authorization') || '');
    if (!token) M.fail(401, 'Admin sign-in required.');
    let decoded;
    try {
      decoded = await getAuth().verifyIdToken(token[1], true);
    } catch {
      M.fail(401, 'Sign in again.');
    }
    const actor = { uid: decoded.uid, token: decoded };
    if (req.method === 'GET') return res.json(await list(db, actor));
    return res.json(await save(db, actor, req.body || {}));
  } catch (e) {
    return res
      .status(e.status || 503)
      .json({ error: e.status ? e.message : 'Notification settings are temporarily unavailable.' });
  }
}
module.exports = { list, save, handle };
