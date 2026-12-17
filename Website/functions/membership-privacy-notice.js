'use strict';
// The privacy notice on the membership application (#244, D18). Versions are only ever added, so
// each application can point at the exact wording the applicant accepted.
const M = require('./community-identity'),
  Store = require('./community-store'),
  { OWNER_EMAIL } = require('./adminAccess');
const COLLECTION = '_membershipPrivacyNotices',
  OFFICES = ['president', 'secretary', 'treasurer'],
  FIRST = {
    version: 1,
    notice: [
      'MWA uses the information in this form to decide your application and manage your membership. It includes your faith, which MWA asks about because the Constitution requires it.',
      'Only MWA officers who need it can see this form. The Executive Committee sees it when deciding your application. MWA does not sell your information or use this form for marketing.',
      'To see or correct your information, or to ask a privacy question, contact the Membership Secretary at info@muhammadiwelfare.org.au.'
    ].join('\n\n'),
    agreement:
      'I have read this notice, and I agree to MWA collecting and using my information, including my faith, for my membership application.'
  };
const wording = ({ version, notice, agreement }) => ({ version, notice, agreement });
function text(value, label, max, lines = false) {
  const clean = typeof value === 'string' ? value.replace(/\r\n?/g, '\n').trim() : '';
  if (!clean) M.fail(400, `Enter ${label}.`);
  if (clean.length > max || M.hasControl(clean, lines))
    M.fail(400, `Check ${label} (up to ${max} characters, plain text only).`);
  return clean;
}
async function latest(db, tx) {
  const query = db.collection(COLLECTION).orderBy('version', 'desc').limit(1),
    rows = await (tx ? tx.get(query) : query.get());
  return rows.empty ? FIRST : rows.docs[0].data();
}
const current = async (db) => wording(await latest(db));
/** Checked inside the application's own transaction; returns what is saved with it. */
async function accepted(db, tx, input, at) {
  if (input?.accepted !== true)
    M.fail(400, 'Read the privacy notice and tick the box before applying.');
  if (input.version !== (await latest(db, tx)).version)
    M.fail(409, 'The privacy notice has changed. Read the new notice and tick the box again.');
  return { version: input.version, acceptedAt: at };
}
async function officer(db, actor, tx) {
  const { modules } = await Store.requireAccess(db, actor, [], tx),
    email = M.email(actor.token?.email),
    ref = db.doc('adminAllowlist/' + email),
    entry = (await (tx ? tx.get(ref) : ref.get())).data(),
    office = entry?.uid === actor.uid && email !== OWNER_EMAIL ? entry.membershipOffice : null,
    holds = (id) => modules.includes(id),
    canPublish =
      OFFICES.includes(office) &&
      ['membership-admin', 'membership-approval', 'membership-finance'].some(holds);
  if (!canPublish && !holds('membership-admin') && !holds('membership-approval'))
    M.fail(403, 'Explicit membership access is required.');
  return { canPublish, office, name: actor.token?.name || email };
}
async function list(db, actor) {
  const { canPublish } = await officer(db, actor),
    rows = await db.collection(COLLECTION).orderBy('version', 'desc').limit(101).get();
  if (rows.size > 100) M.fail(422, 'There are too many versions to show safely.');
  return {
    canPublish,
    versions: [
      ...rows.docs.map((doc) => {
        const v = doc.data();
        return {
          ...wording(v),
          ecReference: v.ecReference,
          publishedByName: v.publishedByName,
          publishedAt: v.publishedAt
        };
      }),
      FIRST
    ]
  };
}
async function publish(db, actor, input, { now = Date.now() } = {}) {
  const notice = text(input?.notice, 'the privacy notice', 4000, true),
    agreement = text(input.agreement, 'the sentence beside the tick box', 400),
    ecReference = text(input.ecReference, 'the EC meeting date or reference', 300),
    at = new Date(now).toISOString();
  return db.runTransaction(async (tx) => {
    const who = await officer(db, actor, tx);
    if (!who.canPublish)
      M.fail(403, 'Only the President, Secretary or Treasurer can change the privacy notice.');
    const old = await latest(db, tx);
    if (input.baseVersion !== old.version)
      M.fail(409, 'Someone else changed the notice. Refresh the page before publishing.');
    if (old.notice === notice && old.agreement === agreement)
      M.fail(400, 'Change the wording before publishing.');
    const version = old.version + 1;
    tx.create(db.doc(COLLECTION + '/v' + version), {
      version,
      notice,
      agreement,
      ecReference,
      publishedBy: actor.uid,
      publishedByName: who.name,
      publishedByOffice: who.office,
      publishedAt: at
    });
    tx.create(db.collection('auditLog').doc(), {
      module: 'membership',
      action: 'membership.privacy_notice_published',
      userId: actor.uid,
      version,
      timestamp: at
    });
    return { version };
  });
}
module.exports = { FIRST, current, accepted, list, publish };
