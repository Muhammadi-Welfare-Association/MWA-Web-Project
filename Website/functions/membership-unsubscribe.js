'use strict';
// One-click unsubscribe from Membership Drive emails (#284, D15). No sign-in; the private link is
// the only key. Works whatever the Drive switches say.
const M = require('./community-identity'),
  Drive = require('./membership-drive');
const TOKEN = /^[A-Za-z0-9_-]{43}$/;
async function unsubscribe(db, token, { now = Date.now() } = {}) {
  if (typeof token !== 'string' || !TOKEN.test(token)) return false;
  const key = M.hash(['unsubscribe', token]);
  return db.runTransaction(async (tx) => {
    const link = (await tx.get(db.doc('_membershipUnsubscribe/' + key))).data();
    if (!link) return false;
    // A record merged since the email was sent: stop both it and the one that was kept.
    const ids = [link.personId];
    for (let i = 0; i < 10; i++) {
      const next = (await tx.get(db.doc('communityPeople/' + ids.at(-1)))).data()?.mergedInto;
      if (!M.validId(next) || ids.includes(next)) break;
      ids.push(next);
    }
    const sendRef = db.doc('_membershipDriveSends/' + link.sendId),
      send = (await tx.get(sendRef)).data(),
      records = [];
    for (const id of ids)
      records.push((await tx.get(db.doc('membershipRecruitment/' + id))).data());
    let changed = false;
    ids.forEach((id, i) => {
      changed = Drive.applyUnsubscribe(db, tx, id, records[i], { key, now }) || changed;
    });
    const at = new Date(now).toISOString();
    if (send && !send.unsubscribedAt) tx.update(sendRef, { unsubscribedAt: at });
    if (changed)
      tx.create(db.collection('auditLog').doc(), {
        module: 'membership',
        action: 'membership.recruitment_unsubscribed',
        userId: 'system-membership-unsubscribe',
        personId: ids.at(-1),
        sendId: link.sendId,
        timestamp: at
      });
    return true;
  });
}
const page = (title, body) =>
  `<!doctype html><html lang="en-AU"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${title} | MWA</title><style>body{font:17px/1.55 system-ui,sans-serif;color:#173b30;background:#f4f8f5;margin:0;padding:24px}main{max-width:34rem;margin:8vh auto;background:#fff;border:1px solid #cfdcd5;border-radius:12px;padding:24px}h1{font-size:1.5rem;margin-top:0}button{font:inherit;font-weight:600;background:#176446;color:#fff;border:0;border-radius:9px;padding:12px 20px;cursor:pointer}a{color:#176446}</style></head><body><main><h1>${title}</h1>${body}<p>Muhammadi Welfare Association<br><a href="mailto:info@muhammadiwelfare.org.au">info@muhammadiwelfare.org.au</a></p></main></body></html>`;
const PAGES = {
  // Opening the link completes it. Link checkers that only fetch the page change nothing.
  open: page(
    'Unsubscribe',
    '<p>Stopping MWA membership invitation emails…</p><form method="post" id="u"><button>Unsubscribe</button></form><script>document.getElementById("u").submit()</script>'
  ),
  done: page(
    'You’ve been unsubscribed',
    '<p>We will not send you any more emails inviting you to become a member.</p><p>If you change your mind, tick the membership box on any form on our website.</p>'
  ),
  unknown: page(
    'This link was not recognised',
    '<p>Please open the link from the email again, or write to us and we will stop the emails for you.</p>'
  ),
  failed: page(
    'We could not do that just now',
    '<p>Please try the link again in a few minutes, or write to us and we will stop the emails for you.</p>'
  )
};
async function serve(db, req, res, options) {
  res.set('Cache-Control', 'no-store');
  res.set('Referrer-Policy', 'no-referrer');
  res.set('X-Robots-Tag', 'noindex');
  res.set('Content-Type', 'text/html; charset=utf-8');
  const token = req.query?.t;
  if (req.method === 'GET')
    return typeof token === 'string' && TOKEN.test(token)
      ? res.status(200).send(PAGES.open)
      : res.status(404).send(PAGES.unknown);
  if (req.method !== 'POST') return res.status(405).send(PAGES.unknown);
  try {
    return (await unsubscribe(db, token, options))
      ? res.status(200).send(PAGES.done)
      : res.status(404).send(PAGES.unknown);
  } catch {
    console.error('Membership unsubscribe failed');
    return res.status(503).send(PAGES.failed);
  }
}
module.exports = { unsubscribe, serve };
