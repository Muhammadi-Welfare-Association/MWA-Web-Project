'use strict';
// Who receives each group of staff alerts (#384). The Super Admin edits the lists in Notification
// Settings. This file and the catalog are identical in both Functions codebases.
const Catalog = require('./notification-catalog.json');
const COLLECTION = '_notificationRecipients',
  LIMIT = 5,
  // One plain address: no display names, lists, quotes or control characters.
  ADDRESS = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/;
const group = (id) => Catalog.recipientGroups.find((g) => g.id === id) || null;
function address(value) {
  const email = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return email.length <= 254 && ADDRESS.test(email) ? email : '';
}
/** A checked, de-duplicated list, or null when anything in it is not an address. */
function clean(values) {
  if (!Array.isArray(values) || values.length > LIMIT) return null;
  const emails = values.map(address);
  return emails.every(Boolean) ? [...new Set(emails)] : null;
}
/** The saved list, or the built-in one while nothing is saved. Read when an email is sent. */
async function read(db, id, { reader } = {}) {
  const def = group(id);
  if (!def) throw Error('Unknown recipient group');
  const ref = db.doc(COLLECTION + '/' + id),
    saved = (await (reader ? reader.get(ref) : ref.get())).data(),
    emails = clean(saved?.emails) || [];
  return {
    emails: emails.length ? emails : def.defaults,
    custom: emails.length > 0,
    revision: Number.isSafeInteger(saved?.revision) ? saved.revision : 0,
    updatedAt: saved?.updatedAt || null
  };
}
module.exports = { COLLECTION, LIMIT, group, address, clean, read };
