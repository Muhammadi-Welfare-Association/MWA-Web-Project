'use strict';
// Membership fee receipts (#220): one number, two copies. The member's copy and the payer's copy each
// identify the right payment without revealing the other person's details.
const { FieldValue } = require('firebase-admin/firestore'),
  { randomUUID } = require('node:crypto'),
  M = require('./community-identity'),
  Fee = require('./membership-fees-model'),
  { escapeHtml } = require('./enquiries-core');
const enabled = () => process.env.MWA_MEMBERSHIP_RECEIPTS_ENABLED === 'true',
  ref = (db, id) => db.doc('_membershipReceipts/' + id),
  iso = (now) => new Date(now).toISOString();
// Payer names are typed by strangers and reach someone else's inbox: keep name characters only.
const nameOnly = (value) =>
  String(value || '')
    .normalize('NFKC')
    .replace(/[^\p{L}\p{M}' -]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 60);
const initial = (value) => {
  const letter = [...nameOnly(value)][0];
  return letter ? letter.toUpperCase() + '.' : '';
};
function maskedPerson(first, last) {
  return [nameOnly(first).slice(0, 30), initial(last)].filter(Boolean).join(' ') || 'Member';
}
function maskedPayer(name) {
  const parts = nameOnly(name).split(' ').filter(Boolean);
  return maskedPerson(parts[0], parts.length > 1 ? parts.at(-1) : '');
}
/** Last three characters, but never the whole number when it is short. */
function numberEnding(value) {
  const text = String(value || '').trim(),
    keep = Math.min(3, text.length - 1);
  return keep > 0 ? 'ending ' + text.slice(-keep) : '';
}
const money = (cents) =>
  new Intl.NumberFormat('en-AU', { style: 'currency', currency: 'AUD' }).format(cents / 100);
const longDate = (date) =>
  new Intl.DateTimeFormat('en-AU', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC'
  }).format(new Date(date + 'T00:00:00Z'));
/**
 * Called inside the settlement transaction, after its reads: writes only. `items` is how the total
 * is made up; it is printed on the member's copy only, and only when there is more than one.
 */
function create(db, tx, value, now) {
  if (!enabled() || !value.allocationIds.length || !(value.amountCents > 0)) return;
  const { payment, ...rest } = value;
  tx.create(ref(db, value.decisionId), {
    ...rest,
    items: value.items.filter((item) => item.cents > 0),
    period: { startDate: value.period.startDate, endDate: value.period.endDate },
    currency: 'AUD',
    payer: payment?.payer || null,
    cardLast4: payment?.cardLast4 || null,
    test: payment?.mode === 'test' || !!value.test,
    state: 'pending',
    copies: {},
    attempts: 0,
    nextAttempt: now,
    createdAt: iso(now)
  });
}
const sum = (rows) => rows.reduce((n, r) => n + r.amountCents, 0),
  lastDate = (rows, now) =>
    rows
      .map((r) => r.receivedDate)
      .filter(Boolean)
      .sort()
      .at(-1) || Fee.sydneyDate(now);
function recordRenewal(db, tx, c, { decisionId, allocationIds, now }) {
  const { before, proposed, incoming } = c.dailyLedger,
    amountCents = sum(incoming),
    lateFeeCents = proposed.lateFeePaidCents - before.lateFeePaidCents;
  create(
    db,
    tx,
    {
      kind: 'renewal',
      decisionId,
      allocationIds,
      periodId: c.period.periodId,
      membershipId: c.member.id,
      personId: c.member.personId,
      period: c.period,
      amountCents,
      items: [
        { label: 'Annual membership fee', cents: amountCents - lateFeeCents },
        { label: 'Late fee', cents: lateFeeCents }
      ],
      fullyPaid: proposed.fullyPaid,
      paidOn: lastDate(incoming, now),
      payment: c.receiptPayment,
      test: !!c.period.syntheticTestBilling || !!c.member.syntheticTestActivation
    },
    now
  );
}
function recordJoining(db, tx, c, { decisionId, periodId, allocationIds, details, now }) {
  create(
    db,
    tx,
    {
      kind: 'joining',
      decisionId,
      allocationIds,
      periodId,
      membershipId: c.memberRef.id,
      personId: c.app.applicantPersonId,
      period: c.snapshot.period,
      amountCents: c.snapshot.totalCents,
      items: [
        { label: 'Annual membership fee', cents: c.snapshot.annualFeeCents },
        { label: 'Joining fee', cents: c.snapshot.joiningFeeCents }
      ],
      fullyPaid: true,
      paidOn: lastDate(details, now),
      payment: c.receiptPayment,
      test: !!c.member.syntheticTestActivation
    },
    now
  );
}
function recordReturn(db, tx, c, { allocationIds, details, now }) {
  const s = c.statement,
    owing = (line) => line.expectedCents - line.verifiedPaidCents,
    current = s.lines.filter((l) => l.periodId === s.currentPeriodId),
    total = (lines) => lines.reduce((n, l) => n + owing(l), 0);
  create(
    db,
    tx,
    {
      // After a returned payment the return is already approved, so this reads as a fee payment.
      kind: c.returned ? 'renewal' : 'return',
      // A return can be paid twice if the first payment was sent back, so each gets its own.
      decisionId: require('./membership-payment-evidence').hash([
        c.app.statementId,
        ...allocationIds
      ]),
      allocationIds,
      periodId: s.currentPeriodId,
      membershipId: c.memberRef.id,
      personId: c.member.personId,
      period: s.period,
      amountCents: s.totalCents,
      items: [
        {
          label: 'Earlier membership fees',
          cents: total(s.lines.filter((l) => l.periodId !== s.currentPeriodId))
        },
        { label: 'Annual membership fee', cents: total(current) },
        { label: 'Late fee', cents: s.lateFeeCents - s.waivedLateFeeCents }
      ],
      fullyPaid: true,
      paidOn: lastDate(details || [], now),
      payment: c.receiptPayment,
      test: !!c.member.syntheticTestActivation
    },
    now
  );
}
function details(receipt, person, member, methods, copy) {
  const p = person.profile || {},
    full = [p.firstName, p.lastName].map(nameOnly).filter(Boolean).join(' '),
    own = copy === 'own',
    toPayer = copy === 'payer',
    method =
      receipt.payer || methods.includes('stripe')
        ? 'Card' + (toPayer || own ? (receipt.cardLast4 ? ' ending ' + receipt.cardLast4 : '') : '')
        : [...new Set(methods)].map(require('./membership-payment-methods').label).join(', '),
    ending = numberEnding(member.membershipNumber);
  return {
    number: receipt.number,
    test: receipt.test,
    label: toPayer ? 'Payer’s copy' : 'Member’s copy',
    greeting: toPayer
      ? `Dear ${nameOnly(receipt.payer.name).split(' ')[0] || 'friend'}, thank you for paying this membership fee.`
      : `Dear ${nameOnly(p.preferredName || p.firstName) || 'member'}, ${
          receipt.kind === 'joining'
            ? 'welcome. Your membership fee has been paid'
            : receipt.kind === 'return'
              ? 'we have received the fees for your return to membership. An office-bearer will now review your return'
              : 'your annual membership fee ' +
                (receipt.fullyPaid ? 'has been paid' : 'payment has been received')
        }.`,
    rows: [
      ['Receipt number', receipt.number],
      ['Date paid', longDate(receipt.paidOn)],
      [
        toPayer ? 'Paid for' : 'Member',
        toPayer ? maskedPerson(p.preferredName || p.firstName, p.lastName) : full
      ],
      ...(ending ? [['Membership number', ending]] : []),
      [
        'Membership year',
        `${longDate(receipt.period.startDate)} to ${longDate(receipt.period.endDate)}`
      ],
      ...(receipt.payer
        ? [
            [
              'Paid by',
              toPayer || own ? nameOnly(receipt.payer.name) : maskedPayer(receipt.payer.name)
            ]
          ]
        : []),
      ['Payment method', method],
      // How the total is made up is the member's business, not the payer's.
      ...(!toPayer && receipt.items.length > 1
        ? receipt.items.map((item) => [item.label, money(item.cents)])
        : [])
    ],
    totalNote: toPayer
      ? 'Membership fee'
      : !receipt.fullyPaid
        ? 'Part payment'
        : receipt.items.length > 1
          ? 'Total of the fees above'
          : receipt.items[0]?.label || 'Membership fee',
    total: money(receipt.amountCents),
    note: toPayer
      ? 'For privacy, only part of the member’s name and number is shown. Paying a fee does not give access to the member’s record.'
      : 'If you do not recognise this payment, please contact us. No change was made to your membership details.'
  };
}
const MY_MWA = 'You can also download this receipt as a PDF from My MWA.',
  ADDRESS = '81–89 Clifton Avenue, Kemps Creek NSW 2178',
  CONTACT = 'info@muhammadiwelfare.org.au',
  TEST = 'TEST RECEIPT — no real money was paid.';
function renderText(v) {
  return [
    'MUHAMMADI WELFARE ASSOCIATION',
    'Membership fee receipt · ' + v.label,
    ...(v.test ? [TEST] : []),
    '',
    v.greeting,
    '',
    ...v.rows.map(([k, x]) => `${k}: ${x}`),
    `Amount paid: ${v.total} (${v.totalNote})`,
    '',
    v.note,
    ...(v.label === 'Payer’s copy' ? [] : ['', MY_MWA]),
    '',
    ADDRESS,
    `Questions? ${CONTACT}, quoting the receipt number.`
  ].join('\n');
}
function renderHtml(v) {
  const e = escapeHtml,
    muted = 'color:#50685d';
  return `<!doctype html><html><body style="margin:0;background:#e9eeeb;font-family:Segoe UI,Arial,sans-serif;color:#18372c"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="padding:20px 0"><tr><td align="center"><table role="presentation" width="600" cellpadding="0" cellspacing="0" style="width:100%;max-width:600px;background:#fff"><tr><td style="background:#176446;color:#fff;padding:16px 22px"><table role="presentation" cellpadding="0" cellspacing="0"><tr><td style="padding-right:14px"><img src="cid:mwa-logo" width="56" alt="MWA logo" style="display:block;background:#fff;border-radius:6px"></td><td style="font-size:16px;font-weight:700">MUHAMMADI WELFARE ASSOCIATION<br><span style="font-size:12px;font-weight:400">Faith · Knowledge · Community</span></td></tr></table></td></tr><tr><td style="padding:22px">${v.test ? `<p style="margin:0 0 14px;padding:8px 12px;border:1px solid #8a5a00;color:#8a5a00;font-weight:700">${e(TEST)}</p>` : ''}<h1 style="margin:0;font-size:21px;color:#176446">Membership fee receipt</h1><p style="margin:4px 0 14px;font-size:13px;font-weight:700">${e(v.label)}</p><p style="margin:0 0 10px;font-size:15px">${e(v.greeting)}</p><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;font-size:15px">${v.rows
    .map(
      ([k, x]) =>
        `<tr><td style="padding:8px 8px 8px 0;border-bottom:1px solid #d5e3da;width:44%;${muted}">${e(k)}</td><td style="padding:8px 0;border-bottom:1px solid #d5e3da;font-weight:600">${e(x)}</td></tr>`
    )
    .join(
      ''
    )}</table><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin-top:16px;background:#f5faf7;border:1px solid #d5e3da"><tr><td style="padding:12px 16px;font-size:15px;font-weight:600">Amount paid<br><span style="font-weight:400;${muted}">${e(v.totalNote)}</span></td><td align="right" style="padding:12px 16px;font-size:26px;font-weight:700">${e(v.total)}</td></tr></table><p style="margin:16px 0 0;font-size:13px;${muted}">${e(v.note)}</p>${v.label === 'Payer’s copy' ? '' : `<p style="margin:8px 0 0;font-size:13px;${muted}">${e(MY_MWA)}</p>`}</td></tr><tr><td style="padding:14px 22px;border-top:2px solid #176446;font-size:12px;${muted}">Muhammadi Welfare Association<br>${ADDRESS}<br>Questions? ${CONTACT}, quoting the receipt number.</td></tr></table></td></tr></table></body></html>`;
}
/**
 * Where messages about this member can go without My MWA: their verified account email, else the
 * email on their record. A contact also held by someone else is not used: it could tell that
 * person about this member.
 */
async function memberEmail(db, read, personId, person) {
  const owner = (await read(db.doc('_communityPersonAccounts/' + personId))).data(),
    account = M.validId(owner?.uid)
      ? (await read(db.doc('_communityAccountLinks/' + owner.uid))).data()
      : null;
  if (owner && (account?.status !== 'active' || account.personId !== personId))
    return { reason: 'verified-account-required' };
  if (account && M.email(account.verifiedContacts?.email))
    return { email: M.email(account.verifiedContacts.email), verified: true };
  const email = M.email(person.profile?.email);
  if (!email) return { reason: 'no-email' };
  const ids =
    (await read(db.doc('_communityContactIndex/' + M.hash(['email', email])))).data()?.personIds ||
    [];
  if (ids.some((id) => id !== personId)) return { reason: 'shared-email' };
  return { email, verified: false };
}
async function claim(db, id, now) {
  return db.runTransaction(async (tx) => {
    const r = (await tx.get(ref(db, id))).data();
    if (!r || !['pending', 'retry', 'sending'].includes(r.state) || !(r.nextAttempt <= now))
      return null;
    const lease = randomUUID(),
      change = { state: 'sending', lease, nextAttempt: now + 180000, attempts: r.attempts + 1 };
    if (!r.number) {
      // Test payments never use up a real receipt number.
      const year = r.paidOn.slice(0, 4),
        counter = db.doc('_membershipReceiptState/' + (r.test ? 'test-' : '') + year),
        next = ((await tx.get(counter)).data()?.last || 0) + 1;
      tx.set(counter, { last: next });
      change.number = `MWA-${r.test ? 'TEST' : 'M'}-${year}-${String(next).padStart(6, '0')}`;
      change.issuedAt = iso(now);
    }
    tx.update(ref(db, id), change);
    return { ...r, ...change };
  });
}
async function deliver(
  db,
  id,
  { now = Date.now(), send = require('./enquiries-gmail').sendServiceNotice } = {}
) {
  const r = await claim(db, id, now);
  if (!r) return { ignored: true };
  const get = (doc) => doc.get(),
    [person, member, ...allocations] = await Promise.all(
      [
        'communityPeople/' + r.personId,
        'memberships/' + r.membershipId,
        ...r.allocationIds.map((a) => '_membershipPaymentAllocations/' + a)
      ].map(async (path) => (await db.doc(path).get()).data())
    ),
    copies = { ...r.copies },
    done = (c) => c && !['retry'].includes(c.state);
  let failed = false;
  if (!person || person.mergedInto || member?.personId !== r.personId)
    copies.member ||= { state: 'not-sent', reason: 'identity-review-required' };
  else {
    const to = await memberEmail(db, get, r.personId, person),
      own = !!r.payer && !!to.email && M.email(r.payer.email) === to.email,
      methods = allocations.map((a) => a?.method),
      plan = [
        ['member', to.email, own ? 'own' : 'member', to.reason],
        ...(r.payer && !own ? [['payer', M.email(r.payer.email), 'payer', 'no-email']] : [])
      ];
    for (const [key, email, copy, reason] of plan) {
      if (done(copies[key])) continue;
      if (!email) {
        copies[key] = { state: 'not-sent', reason };
        continue;
      }
      const view = details(r, person, member, methods, copy);
      try {
        const sent = await send(db, {
          to: email,
          subject: `${r.test ? 'TEST: ' : ''}MWA membership fee receipt ${r.number}`,
          body: renderText(view),
          html: renderHtml(view),
          key: `membership-receipt:${id}:${key}`,
          receipt: { id, copy: key },
          service: 'membership'
        });
        copies[key] = { state: 'sent', at: iso(now), gmailId: sent?.gmailId || null };
      } catch (error) {
        // An uncertain send is never repeated blindly; an officer checks the mailbox.
        const stop = error.deliveryUncertain || r.attempts >= 5;
        copies[key] = { state: stop ? 'attention' : 'retry' };
        failed ||= !stop;
      }
    }
  }
  await db.runTransaction(async (tx) => {
    if ((await tx.get(ref(db, id))).data()?.lease !== r.lease) return;
    tx.update(ref(db, id), {
      copies,
      lease: FieldValue.delete(),
      needsOfficer: Object.values(copies).some((c) => ['not-sent', 'attention'].includes(c.state)),
      state: failed
        ? 'retry'
        : Object.values(copies).some((c) => c.state === 'attention')
          ? 'attention'
          : 'complete',
      nextAttempt: failed ? now + 60000 * 2 ** r.attempts : FieldValue.delete()
    });
  });
  return { number: r.number, copies };
}
/** One copy of a receipt as it is printed, for officers (`printable`, `pdf`) and members (`own`). */
async function view(db, id, copy, { personId, read = (doc) => doc.get() } = {}) {
  const r = (await read(ref(db, id))).data();
  if (!r?.number || (personId ? r.personId !== personId : !r.copies?.[copy]))
    M.fail(404, 'This receipt copy is not available.');
  if (r.voidedAt)
    M.fail(409, 'This receipt is no longer valid because the money was returned to the payer.');
  const [person, member, ...allocations] = await Promise.all(
    [
      'communityPeople/' + r.personId,
      'memberships/' + r.membershipId,
      ...r.allocationIds.map((a) => '_membershipPaymentAllocations/' + a)
    ].map(async (path) => (await read(db.doc(path))).data())
  );
  // A receipt of a merged duplicate membership (#292) stays valid for officers to give out.
  if (
    !person ||
    (person.mergedInto && member?.status !== 'duplicate') ||
    member?.personId !== r.personId
  )
    M.fail(409, 'Review this member’s identity before giving out the receipt.');
  return {
    receipt: r,
    member,
    view: details(
      r,
      person,
      member,
      allocations.map((a) => a?.method),
      copy
    )
  };
}
/** The same receipt as a web page, for the Secretary to print for someone who cannot be emailed. */
async function printable(db, id, copy) {
  const { view: v } = await view(db, id, copy);
  const logo = require('node:fs').readFileSync(
    require('node:path').join(__dirname, 'assets/mwa-logo.png')
  );
  return renderHtml(v).replace('cid:mwa-logo', 'data:image/png;base64,' + logo.toString('base64'));
}
/** The same copy as an A4 PDF, returned as base64 for the browser to save. */
async function pdf(db, id, copy, options) {
  const { view: v, receipt } = await view(db, id, copy, options),
    Pdf = require('./membership-receipt-pdf');
  return {
    filename: Pdf.filename(receipt.number),
    pdf: (await Pdf.render(v)).toString('base64')
  };
}
const historyOn = () => process.env.MWA_MEMBERSHIP_OWN_HISTORY_ENABLED === 'true';
const ownCopy = (receipt, account) =>
  receipt.payer && M.email(receipt.payer.email) === M.email(account?.verifiedContacts?.email)
    ? 'own'
    : 'member';
/** The signed-in member's own receipts, newest first. Receipts paid for others are not here. */
async function own(db, who, { now = Date.now(), enabled = historyOn() } = {}) {
  if (!enabled) M.fail(503, 'Own payment history is not enabled.');
  const History = require('./my-mwa-history');
  return db.runTransaction(async (tx) => {
    const { personId } = await History.context(db, tx, who),
      rows = await tx.get(
        db.collection('_membershipReceipts').where('personId', '==', personId).limit(200)
      ),
      members = new Map(),
      items = [];
    for (const doc of rows.docs) {
      const r = doc.data();
      if (!r.number || r.personId !== personId) continue;
      if (!members.has(r.membershipId))
        members.set(
          r.membershipId,
          M.validId(r.membershipId)
            ? (await tx.get(db.doc('memberships/' + r.membershipId))).data()
            : null
        );
      const member = members.get(r.membershipId);
      if (member?.personId !== personId) continue;
      // Test receipts belong to test members only.
      if (r.test && !member.syntheticTestActivation) continue;
      items.push({
        receiptId: doc.id,
        number: r.number,
        paidOn: r.paidOn,
        period: r.period,
        amountCents: r.amountCents,
        kind: r.kind,
        fullyPaid: r.fullyPaid !== false,
        test: !!r.test,
        valid: !r.voidedAt
      });
    }
    items.sort((a, b) => b.paidOn.localeCompare(a.paidOn) || b.number.localeCompare(a.number));
    tx.create(db.collection('auditLog').doc(), {
      module: 'membership',
      action: 'membership.own_receipts_viewed',
      userId: who.uid,
      personId,
      count: items.length,
      timestamp: iso(now)
    });
    return { accountUid: who.uid, items };
  });
}
async function ownPdf(db, who, input, { now = Date.now(), enabled = historyOn() } = {}) {
  if (!enabled) M.fail(503, 'Own payment history is not enabled.');
  const id = M.validId(input?.receiptId) ? input.receiptId : M.fail(400, 'Choose a receipt.');
  const { personId, account } = await db.runTransaction(async (tx) => ({
    ...(await require('./my-mwa-history').context(db, tx, who)),
    account: (await tx.get(db.doc('_communityAccountLinks/' + who.uid))).data()
  }));
  const r = (await ref(db, id).get()).data();
  if (!r || r.personId !== personId) M.fail(404, 'This receipt copy is not available.');
  const member = M.validId(r.membershipId)
    ? (await db.doc('memberships/' + r.membershipId).get()).data()
    : null;
  if (r.test && !member?.syntheticTestActivation)
    M.fail(404, 'This receipt copy is not available.');
  const result = await pdf(db, id, ownCopy(r, account), { personId });
  await db.collection('auditLog').add({
    module: 'membership',
    action: 'membership.own_receipt_downloaded',
    userId: who.uid,
    personId,
    receiptId: id,
    timestamp: iso(now)
  });
  return result;
}
async function run(db, options = {}) {
  if (!enabled()) return { disabled: true };
  const now = options.now ?? Date.now(),
    rows = await db
      .collection('_membershipReceipts')
      .where('nextAttempt', '<=', now)
      .orderBy('nextAttempt')
      .limit(20)
      .get();
  for (const doc of rows.docs) await deliver(db, doc.id, { ...options, now });
  return { processed: rows.size };
}
module.exports = {
  enabled,
  recordRenewal,
  recordJoining,
  recordReturn,
  printable,
  pdf,
  own,
  ownPdf,
  deliver,
  run,
  memberEmail,
  details,
  renderText,
  renderHtml,
  maskedPayer,
  maskedPerson,
  numberEnding
};
