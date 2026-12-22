const { randomUUID } = require('node:crypto');
const {
  emailAddress,
  TEST_EMAIL,
  INTERVALS,
  today,
  startTimestamp,
  money
} = require('./donations');
const idOf = (v) => (typeof v === 'string' ? v : v?.id);
async function queueMail(db, key, subject, text, extra = {}) {
  try {
    await db
      .doc('_stripeSandboxMail/' + key)
      .create({ subject, text, status: 'queued', attempts: 0, ...extra });
  } catch (e) {
    if (e.code !== 6) throw e;
  }
}
const FULFILLMENT_LEASE_MS = 60000;
function transactionRunner(db, ref) {
  if (typeof db?.runTransaction === 'function') return db.runTransaction.bind(db);
  if (typeof ref?.firestore?.runTransaction === 'function')
    return ref.firestore.runTransaction.bind(ref.firestore);
  return null;
}
async function acquireFulfillmentLease(db, ref, ttlMs = FULFILLMENT_LEASE_MS) {
  const runTx = transactionRunner(db, ref);
  if (!runTx) throw Error('Firestore transaction support required for fulfilment lease');
  const leaseId = randomUUID();
  let acquired = false;
  await runTx(async (tx) => {
    const snap = await tx.get(ref);
    const current = snap.data();
    if (!current || current.fulfillmentLeaseUntil > Date.now()) return;
    tx.update(ref, {
      fulfillmentLeaseId: leaseId,
      fulfillmentLeaseUntil: Date.now() + ttlMs
    });
    acquired = true;
  });
  return acquired ? leaseId : null;
}
async function releaseFulfillmentLease(db, ref, leaseId) {
  if (!leaseId) return;
  const runTx = transactionRunner(db, ref);
  if (!runTx) return;
  await runTx(async (tx) => {
    const snap = await tx.get(ref);
    if (snap.data()?.fulfillmentLeaseId === leaseId) {
      tx.update(ref, { fulfillmentLeaseUntil: 0, fulfillmentLeaseId: null });
    }
  });
}
async function complete(db, stripe, ref, { leaseHeld = false, manageSecret } = {}) {
  const leaseId = leaseHeld ? null : await acquireFulfillmentLease(db, ref);
  if (!leaseHeld && !leaseId) return false;
  try {
    let d = (await ref.get()).data();
    if (!d?.sessionId) return false;
    const setupOnly = d.donationMode === 'recurring_only';
    const s = await stripe.checkout.sessions.retrieve(d.sessionId, {
      expand: [setupOnly ? 'setup_intent' : 'payment_intent']
    });
    const verified = require('./donation-verification').verifySession(s, d, ref.id);
    if (!verified.ready) {
      if (s.status === 'expired')
        await ref.update({ status: 'expired', fulfillmentPending: false });
      return false;
    }
    const donorEmail = emailAddress(
      s.customer_details?.email || d.email || d.testEmail || TEST_EMAIL
    );
    await ref.update({
      customerId: idOf(s.customer),
      email: donorEmail,
      ...require('./donation-records').indexFields(
        { ...d, email: donorEmail, customerId: idOf(s.customer) },
        ref.id
      )
    });
    d.email = donorEmail;
    let note = 'No recurring donation was selected.',
      setupIssue = false;
    if (d.recurring) {
      try {
        if (!d.scheduleId) {
          if (d.recurringAttemptAt && Date.now() - d.recurringAttemptAt > 23 * 3600000)
            throw Error('Manual reconciliation required');
          if (d.recurring.firstDate < today()) throw Error('Selected start date has passed');
          const start =
            d.scheduleStart ??
            (d.recurring.firstDate === today() ? 'now' : startTimestamp(d.recurring.firstDate));
          if (!d.recurringAttemptAt) {
            await ref.update({ recurringAttemptAt: Date.now(), scheduleStart: start });
            d = (await ref.get()).data();
          }
          const method = verified.method;
          if (!method) throw Error('No saved payment method');
          const interval = INTERVALS[d.recurring.frequency];
          const price = await stripe.prices.create(
            {
              currency: 'aud',
              unit_amount: d.recurring.amount,
              recurring: interval,
              product_data: { name: 'MWA ' + d.fund + ' — recurring sandbox donation' },
              metadata: { mwaDonation: ref.id }
            },
            { idempotencyKey: 'mwa-price-' + ref.id }
          );
          const schedule = await stripe.subscriptionSchedules.create(
            {
              customer: idOf(s.customer),
              start_date: start,
              end_behavior: 'release',
              default_settings: {
                default_payment_method: method,
                collection_method: 'charge_automatically'
              },
              metadata: { mwaDonation: ref.id },
              phases: [
                {
                  items: [{ price: price.id, quantity: 1 }],
                  duration: interval,
                  metadata: { mwaDonation: ref.id }
                }
              ]
            },
            { idempotencyKey: 'mwa-schedule-' + ref.id }
          );
          if (schedule.livemode) throw Error('Unexpected live schedule');
          await ref.update({ scheduleId: schedule.id, recurringStatus: 'scheduled' });
          d.scheduleId = schedule.id;
        }
        note = `Your ${setupOnly ? '' : 'additional '}recurring donation is scheduled: ${money(d.recurring.amount)} ${d.recurring.frequency}, starting ${d.recurring.firstDate} (Sydney). Future instalments have not yet been paid. Use the private management link below to cancel future instalments. If the first date is within two days, this email is your initial payment notice.`;
      } catch {
        setupIssue = true;
        await ref.update({ recurringStatus: 'needs_attention' });
        note = setupOnly
          ? 'Your card authorisation succeeded, but the recurring schedule needs administrator attention. No one-off payment was requested. Do not submit another setup; contact MWA to resolve this.'
          : 'Your one-off payment succeeded, but recurring setup needs attention. Do not pay the one-off amount again. Contact the MWA administrator to resolve the schedule.';
      }
    }
    await queueMail(
      db,
      'confirmation_' + ref.id,
      setupOnly ? 'MWA sandbox recurring donation setup' : 'MWA sandbox donation confirmation',
      `TEST ONLY — no real money moved.\n\nDonation reference: ${require('./donation-records').reference(ref.id)}\nName: ${d.name || 'Not recorded'}\n\n${setupOnly ? 'No one-off payment was requested. Fund: ' + d.fund + '.' : 'One-off donation successful: ' + money(d.amount) + ' for ' + d.fund + '.'}${d.niaz?.scope === 'event' ? '\nNiaz event: ' + d.niaz.title + ' on ' + d.niaz.date : ''}${d.fitra ? '\nFitra category: ' + d.fitra.category : ''}${d.khums ? '\nMarja: ' + d.khums.marja + '\nKhums: ' + d.khums.type : ''}\n\n${note}`,
      {
        to: d.email,
        ...(d.recurring
          ? { manageUrl: await require('./donation-management').managementLink(ref, manageSecret) }
          : {})
      }
    );
    if (!setupOnly)
      await require('./donation-staff-alert').queue(db, queueMail, {
        key: ref.id,
        reference: require('./donation-records').reference(ref.id),
        name: d.name,
        fund: d.fund,
        amount: money(d.amount)
      });
    await ref.update({
      status: setupOnly ? (setupIssue ? 'setup_needs_attention' : 'setup_complete') : 'paid',
      ...(setupOnly ? { setupVerifiedAt: new Date().toISOString() } : {}),
      fulfillmentPending: false
    });
    return true;
  } finally {
    if (leaseId) await releaseFulfillmentLease(db, ref, leaseId);
  }
}
async function recurringUpdate(db, stripe, ref, { manageSecret } = {}) {
  const d = ref.data();
  if (!d.scheduleId || d.recurringStatus === 'canceled') return;
  const schedule = await stripe.subscriptionSchedules.retrieve(d.scheduleId);
  if (schedule.livemode) throw Error('Unexpected live schedule');
  if (['canceled', 'aborted', 'completed'].includes(schedule.status)) {
    await ref.ref.update({ recurringStatus: schedule.status });
    return;
  }
  let next,
    amount = d.recurring.amount,
    subscriptionId = idOf(schedule.subscription) || idOf(schedule.released_subscription);
  if (subscriptionId) {
    const sub = await stripe.subscriptions.retrieve(subscriptionId);
    if (sub.livemode) throw Error('Unexpected live subscription');
    if (!['active', 'trialing'].includes(sub.status) || sub.pause_collection) {
      await ref.ref.update({ recurringStatus: sub.status });
      return;
    }
    const item = sub.items.data[0];
    next = item.current_period_end || sub.current_period_end;
    amount = item.price.unit_amount * item.quantity;
    if (sub.cancel_at_period_end || (sub.cancel_at && sub.cancel_at <= next)) {
      await ref.ref.update({ recurringStatus: 'cancelling' });
      return;
    }
  } else if (schedule.status === 'not_started') {
    next = schedule.phases[0]?.start_date;
    const item = schedule.phases[0]?.items[0];
    if (!item) return;
    const price = await stripe.prices.retrieve(idOf(item.price));
    amount = price.unit_amount * (item.quantity || 1);
  }
  if (!next || !Number.isFinite(amount)) return;
  const due = today(new Date(next * 1000)),
    twoDays = today(new Date(Date.now() + 2 * 86400000));
  await ref.ref.update({
    recurringStatus: schedule.status === 'not_started' ? 'scheduled' : 'active',
    subscriptionId: subscriptionId || null,
    nextPaymentDate: due
  });
  if (due === twoDays)
    await queueMail(
      db,
      'reminder_' + ref.id + '_' + next + '_' + amount,
      'MWA sandbox recurring donation reminder',
      `TEST ONLY — no real money will move.\n\nYour next recurring donation of ${money(amount)} for ${d.fund} is scheduled for ${due} (Sydney), in two days. Use the private management link below to cancel future instalments.`,
      {
        manageUrl: await require('./donation-management').managementLink(ref.ref, manageSecret),
        to: d.email || d.testEmail || TEST_EMAIL,
        reminder: { donationId: ref.id, due, amount, next }
      }
    );
}
async function events(db, stripe, { manageSecret } = {}) {
  const batch = await db
    .collection('_stripeSandboxEvents')
    .where('status', '==', 'pending')
    .limit(20)
    .get();
  for (const doc of batch.docs) {
    try {
      const e = JSON.parse(doc.data().payload),
        obj = e.data.object;
      if (e.type.startsWith('checkout.session.')) {
        const id = obj.metadata?.mwaDonation;
        if (id && /^[a-f0-9-]{36}$/.test(id)) {
          const ref = db.doc('_stripeSandboxDonations/' + id);
          const d = (await ref.get()).data();
          if (d?.sessionId === obj.id) await complete(db, stripe, ref, { manageSecret });
        }
      } else if (e.type.startsWith('invoice.')) {
        const invoice = await stripe.invoices.retrieve(obj.id);
        if (invoice.livemode) throw Error('Unexpected live invoice');
        const sub =
          idOf(invoice.parent?.subscription_details?.subscription) || idOf(invoice.subscription);
        if (sub) {
          const found = await db
            .collection('_stripeSandboxDonations')
            .where('customerId', '==', idOf(invoice.customer))
            .limit(10)
            .get();
          for (const d of found.docs) {
            if (!d.data().scheduleId) continue;
            const sch = await stripe.subscriptionSchedules.retrieve(d.data().scheduleId);
            if (sub !== (idOf(sch.subscription) || idOf(sch.released_subscription))) continue;
            if (invoice.status === 'paid') {
              await require('./donation-staff-alert').queue(db, queueMail, {
                key: 'invoice_' + invoice.id,
                reference: require('./donation-records').reference(d.id),
                name: d.data().name,
                fund: d.data().fund,
                amount: money(invoice.amount_paid),
                recurring: true
              });
              await queueMail(
                db,
                'invoice_paid_' + invoice.id,
                'MWA sandbox recurring donation receipt',
                `TEST ONLY — no real money moved.\n\nRecurring donation successful: ${money(invoice.amount_paid)} for ${d.data().fund}.`,
                {
                  manageUrl: await require('./donation-management').managementLink(
                    d.ref,
                    manageSecret
                  ),
                  to: d.data().email || d.data().testEmail || TEST_EMAIL
                }
              );
            } else if (
              ['invoice.payment_failed', 'invoice.payment_action_required'].includes(e.type)
            )
              await queueMail(
                db,
                'invoice_failed_' + invoice.id,
                'MWA sandbox recurring payment needs attention',
                'TEST ONLY. Your recurring test payment did not complete. Contact the MWA administrator to review the payment.',
                {
                  manageUrl: await require('./donation-management').managementLink(
                    d.ref,
                    manageSecret
                  ),
                  to: d.data().email || d.data().testEmail || TEST_EMAIL
                }
              );
          }
        }
      }
      await doc.ref.update({ status: 'processed', processedAt: new Date().toISOString() });
    } catch {
      const attempts = (doc.data().attempts || 0) + 1;
      await doc.ref.update({ attempts, status: attempts >= 6 ? 'needs_attention' : 'pending' });
    }
  }
}
async function reminderCurrent(db, stripe, r) {
  const d = (await db.doc('_stripeSandboxDonations/' + r.donationId).get()).data();
  if (!d?.scheduleId) return false;
  const sch = await stripe.subscriptionSchedules.retrieve(d.scheduleId);
  if (sch.livemode || ['canceled', 'aborted', 'completed'].includes(sch.status)) return false;
  const sid = idOf(sch.subscription) || idOf(sch.released_subscription);
  if (!sid) {
    if (
      sch.status !== 'not_started' ||
      sch.phases[0]?.start_date !== r.next ||
      today(new Date(Date.now() + 2 * 86400000)) !== r.due
    )
      return false;
    const item = sch.phases[0]?.items[0];
    if (!item) return false;
    const price = await stripe.prices.retrieve(idOf(item.price));
    return price.unit_amount * (item.quantity || 1) === r.amount;
  }
  const sub = await stripe.subscriptions.retrieve(sid),
    item = sub.items.data[0],
    next = item.current_period_end || sub.current_period_end;
  return (
    !sub.livemode &&
    ['active', 'trialing'].includes(sub.status) &&
    !sub.pause_collection &&
    !sub.cancel_at_period_end &&
    (!sub.cancel_at || sub.cancel_at > next) &&
    next === r.next &&
    item.price.unit_amount * item.quantity === r.amount &&
    today(new Date(Date.now() + 2 * 86400000)) === r.due
  );
}
async function mail(db, stripe) {
  const jobs = await db
    .collection('_stripeSandboxMail')
    .where('status', '==', 'queued')
    .limit(10)
    .get();
  if (jobs.empty) return;
  const token = await require('./enquiries-gmail').tokenFor(db);
  async function gmail(path, options = {}) {
    const r = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/' + path, {
      ...options,
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(20000)
    });
    if (!r.ok) throw Error('Mail unavailable');
    return r.json();
  }
  for (const doc of jobs.docs) {
    try {
      const j = doc.data();
      if (j.reminder && !(await reminderCurrent(db, stripe, j.reminder))) {
        await doc.ref.update({ status: 'suppressed' });
        continue;
      }
      const messageId = doc.id + '@sandbox.muhammadiwelfare.org.au';
      const previous = await gmail(
        'messages?' +
          new URLSearchParams({ q: 'in:sent rfc822msgid:' + messageId, maxResults: '1' })
      );
      if (!previous.messages?.length) {
        const raw = require('./donation-email').buildRaw({
          to: emailAddress(j.to || TEST_EMAIL),
          subject: j.subject,
          text: j.text,
          messageId,
          manageUrl: j.manageUrl
        });
        await gmail('messages/send', { method: 'POST', body: JSON.stringify({ raw }) });
      }
      await doc.ref.update({ status: 'sent', sentAt: new Date().toISOString() });
    } catch {
      const attempts = (doc.data().attempts || 0) + 1;
      await doc.ref.update({ attempts, status: attempts >= 5 ? 'needs_attention' : 'queued' });
    }
  }
}
async function run(db, stripe, { manageSecret } = {}) {
  const lock = db.doc('_stripeSandboxPrivate/worker'),
    lease = randomUUID();
  let acquired = false;
  await db.runTransaction(async (tx) => {
    const s = await tx.get(lock);
    if (s.data()?.until > Date.now()) return;
    tx.set(lock, { lease, until: Date.now() + 300000 }, { merge: true });
    acquired = true;
  });
  if (!acquired) return;
  try {
    await events(db, stripe, { manageSecret });
    const [pending, legacy] = await Promise.all([
      db
        .collection('_stripeSandboxDonations')
        .where('fulfillmentPending', '==', true)
        .limit(20)
        .get(),
      db
        .collection('_stripeSandboxDonations')
        .where('status', '==', 'awaiting_payment')
        .limit(20)
        .get()
    ]);
    for (const d of new Map([...pending.docs, ...legacy.docs].map((d) => [d.id, d])).values()) {
      try {
        await complete(db, stripe, d.ref, { manageSecret });
        if (!d.data().sessionId && Date.now() - d.data().createdAt > 86400000)
          await d.ref.update({ status: 'expired', fulfillmentPending: false });
      } catch {
        await d.ref.update({ lastCheckError: 'Payment verification delayed' });
      }
    }
    const state = (await lock.get()).data();
    let q = db
      .collection('_stripeSandboxDonations')
      .where('status', 'in', ['paid', 'setup_complete'])
      .orderBy('__name__');
    if (state.cursor) q = q.startAfter(state.cursor);
    const paid = await q.limit(20).get();
    for (const d of paid.docs) {
      try {
        await recurringUpdate(db, stripe, d, { manageSecret });
      } catch {
        await d.ref.update({ lastCheckError: 'Recurring verification delayed' });
      }
    }
    await lock.update({ cursor: paid.size === 20 ? paid.docs.at(-1).id : null });
    await mail(db, stripe);
  } finally {
    await db.runTransaction(async (tx) => {
      const s = await tx.get(lock);
      if (s.data()?.lease === lease) tx.update(lock, { until: 0 });
    });
  }
}
module.exports = {
  FULFILLMENT_LEASE_MS,
  acquireFulfillmentLease,
  releaseFulfillmentLease,
  complete,
  recurringUpdate,
  reminderCurrent,
  events,
  run
};
