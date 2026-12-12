'use strict';
const Store = require('./community-store'),
  M = require('./community-identity'),
  { OWNER_EMAIL } = require('./adminAccess');
async function authority(db, actor, tx) {
  const current = await Store.requireAccess(db, actor, ['membership-admin'], tx);
  if (current.email === OWNER_EMAIL) return 'super-admin';
  const ref = db.doc('adminAllowlist/' + current.email),
    entry = (await (tx ? tx.get(ref) : ref.get())).data();
  if (entry?.uid !== current.uid || entry.membershipOffice !== 'secretary')
    M.fail(
      403,
      'Meeting and referee actions require the assigned Membership Secretary office or Super Admin, plus Membership Admin access.'
    );
  return 'secretary';
}
async function allowed(db, actor) {
  try {
    await authority(db, actor);
    return true;
  } catch (e) {
    if (e.status === 403) return false;
    throw e;
  }
}
const valid = (value) => ['secretary', 'super-admin'].includes(value);
module.exports = { authority, allowed, valid };
