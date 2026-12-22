'use strict';
// Tells the Donations "Send to" list about each donation received (#384). The donations service is
// still a sandbox, so this stays off until the owner approves live donations and the flag is set.
const Recipients = require('./notification-recipients'),
  Runtime = require('./notification-runtime-policy'),
  { createHash } = require('node:crypto');
const RULE = 'donations.received-alert',
  live = () => process.env.MWA_DONATIONS_LIVE_ENABLED === 'true';
/** One queued email per address; the same donation or instalment is never queued twice. */
async function queue(db, queueMail, { key, reference, name, fund, amount, recurring = false }) {
  if (!live() || !(await Runtime.read(db, RULE)).enabled) return false;
  const { emails } = await Recipients.read(db, 'donations');
  for (const to of emails)
    await queueMail(
      db,
      'staff_' + key + '_' + createHash('sha256').update(to).digest('hex').slice(0, 16),
      recurring ? 'MWA recurring donation received' : 'MWA donation received',
      `A ${recurring ? 'recurring ' : ''}donation has been received.\n\nAmount: ${amount}\nFund: ${fund}\nName: ${name || 'Not recorded'}\nReference: ${reference}\n\nCard details are never included in this email. See Donations in the Admin Console for the full record.`,
      { to }
    );
  return true;
}
module.exports = { RULE, live, queue };
