'use strict';
const Store = require('./community-store'),
  M = require('./community-identity'),
  { OWNER_EMAIL } = require('./adminAccess');
// The President and Treasurer may act for the Secretary (decision of 15 December 2026, Issue #196).
const offices = ['secretary', 'president', 'treasurer'];
async function authority(db, actor, tx) {
  const current = await Store.requireAccess(db, actor, ['membership-admin'], tx);
  if (current.email === OWNER_EMAIL) return 'super-admin';
  const ref = db.doc('adminAllowlist/' + current.email),
    entry = (await (tx ? tx.get(ref) : ref.get())).data();
  if (entry?.uid !== current.uid || !offices.includes(entry.membershipOffice))
    M.fail(
      403,
      'Meeting, referee and decision actions require the assigned Secretary, President or Treasurer office, or Super Admin, plus Membership Admin access.'
    );
  return entry.membershipOffice;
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
const valid = (value) => [...offices, 'super-admin'].includes(value);
module.exports = { authority, allowed, valid };
