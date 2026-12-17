const test = require('node:test'),
  assert = require('node:assert/strict'),
  { initializeApp, deleteApp } = require('firebase-admin/app'),
  { getFirestore } = require('firebase-admin/firestore'),
  { randomUUID } = require('node:crypto'),
  A = require('./membership-alerts'),
  { OWNER_EMAIL } = require('./adminAccess');
const FLAG = 'MWA_MEMBERSHIP_ALERTS_ENABLED',
  HOUR = 3600000,
  // 7:05 am on 18 December 2026 in Sydney.
  START = Date.parse('2026-12-17T20:05:00Z'),
  TREASURER = 'treasurer@example.invalid';
test(
  'officers get one email a day, only when something needs attention',
  { skip: !process.env.FIRESTORE_EMULATOR_HOST },
  async () => {
    const saved = process.env[FLAG],
      app = initializeApp({ projectId: 'demo-mwa-alerts' }, 'alerts-' + randomUUID()),
      db = getFirestore(app);
    let mail = [],
      now = START,
      snapshot = START - 12 * HOUR;
    const run = (extra) => {
        mail = [];
        return A.run(db, {
          now,
          send: async (_db, letter) => (mail.push(letter), { gmailId: 'g' }),
          backups: async () => [{ state: 'READY', snapshotTime: new Date(snapshot).toISOString() }],
          ...extra
        });
      },
      healthy = async () => {
        for (const name of Object.keys(A.JOBS)) await A.track(db, name, async () => ({}), { now });
        snapshot = now - 12 * HOUR;
      },
      nextDay = async () => {
        now += 24 * HOUR;
        await healthy();
      },
      to = () => mail.map((m) => m.to).sort();
    try {
      process.env[FLAG] = 'true';
      // Just switched on: jobs have not checked in yet, and that is not a problem.
      assert.deepEqual(await run(), { items: 0, sent: 0 });
      assert.deepEqual(await run(), { waiting: true });

      // A job that never starts is reported from the next morning.
      now += 24 * HOUR;
      snapshot = now - 12 * HOUR;
      await run();
      assert.deepEqual(to(), [OWNER_EMAIL]);
      assert.match(mail[0].body, /Background job stopped: Receipt emails \(never finished\)/);
      assert.match(mail[0].body, /No Treasurer with Membership finance access/);

      // A switched-off job still checks in, so it is never reported.
      await nextDay();
      await A.track(db, 'standing', async () => ({ disabled: true }), { now });
      assert.deepEqual(await run(), { items: 0, sent: 0 });

      await db.doc('adminAllowlist/' + TREASURER).set({
        uid: 't',
        membershipOffice: 'treasurer',
        modules: ['membership-finance']
      });
      await nextDay();
      // Two records of one payment count once; old uncertain emails have dropped off.
      for (const [id, sessionId] of [
        ['a', 's1'],
        ['b', 's1'],
        ['c', 's2']
      ])
        await db.doc('_membershipPaymentExceptions/' + id).set({
          status: 'needs-review',
          applicationId: 'PRIVATE-ID',
          sessionId,
          detail: 'PRIVATE'
        });
      const uncertain = (id, at) =>
        db.doc('_membershipApplicantEmails/' + id).set({
          state: 'attention',
          updatedAt: new Date(at).toISOString(),
          applicationId: 'PRIVATE'
        });
      await uncertain('new', now - 24 * HOUR);
      await uncertain('old', now - 9 * 24 * HOUR);
      await assert.rejects(
        A.track(
          db,
          'standing',
          async () => {
            throw Error('PRIVATE');
          },
          { now }
        ),
        /PRIVATE/
      );
      await run();
      assert.deepEqual(to(), [OWNER_EMAIL, TREASURER].sort());
      const owner = mail.find((m) => m.to === OWNER_EMAIL),
        treasurer = mail.find((m) => m.to === TREASURER);
      assert.match(owner.subject, /MWA membership: 3 things need attention/);
      assert.match(owner.body, /Payments on hold: 2/);
      assert.match(owner.body, /Other membership emails that may not have been sent .*: 1/);
      assert.match(owner.body, /Background job failed: Suspensions and endings/);
      assert.match(treasurer.subject, /MWA membership payments: 1 thing needs attention/);
      assert.match(treasurer.body, /Payments on hold: 2/);
      assert.doesNotMatch(treasurer.body, /Suspensions|Other membership emails|backup/);
      assert.doesNotMatch(JSON.stringify(mail), /PRIVATE/);
      now += HOUR;
      assert.deepEqual(await run(), { waiting: true });

      // It repeats the next morning, never before 7 am, and a missed backup is added.
      now = START + 4 * 24 * HOUR - 2 * HOUR;
      assert.deepEqual(await run(), { waiting: true });
      now += 2 * HOUR;
      await healthy();
      snapshot = now - 37 * HOUR;
      await run();
      assert.match(
        mail.find((m) => m.to === OWNER_EMAIL).body,
        /Daily database backup missed: the last good one was/
      );

      // A check that cannot finish is reported, not treated as well.
      for (const id of ['a', 'b', 'c']) await db.doc('_membershipPaymentExceptions/' + id).delete();
      await db.doc('_membershipApplicantEmails/new').delete();
      await nextDay();
      await run({
        backups: async () => {
          throw Error('denied');
        }
      });
      assert.deepEqual(to(), [OWNER_EMAIL]);
      assert.match(mail[0].body, /Could not check the database backups/);

      // A job that only ever finds itself busy is stuck.
      await nextDay();
      now += 3 * HOUR;
      for (const name of Object.keys(A.JOBS))
        await A.track(db, name, async () => (name === 'receipts' ? { busy: true } : {}), { now });
      await run();
      assert.deepEqual(to(), [OWNER_EMAIL, TREASURER].sort());
      assert.match(
        mail[0].body,
        /found:\n- Background job stopped: Receipt emails \(last finished [^\n]+\)\n\n/
      );

      // A clear failure is tried again for that person only; an uncertain one is not.
      await nextDay();
      await A.track(db, 'receipts', async () => ({ failed: true }), { now });
      const refuse = (who, extra = {}) => ({
        send: async (_db, letter) => {
          if (letter.to === who) throw Object.assign(Error('synthetic'), extra);
          mail.push(letter);
        }
      });
      await assert.rejects(run(refuse(TREASURER)), /could not be confirmed/);
      assert.deepEqual(to(), [OWNER_EMAIL]);
      now += HOUR;
      await run();
      assert.deepEqual(to(), [TREASURER]);
      await nextDay();
      await A.track(db, 'receipts', async () => ({ failed: true }), { now });
      await assert.rejects(run(refuse(OWNER_EMAIL, { deliveryUncertain: true })));
      now += HOUR;
      assert.deepEqual(await run(), { waiting: true });

      // Fixed: no email.
      await nextDay();
      assert.deepEqual(await run(), { items: 0, sent: 0 });
      assert.deepEqual(mail, []);
    } finally {
      saved === undefined ? delete process.env[FLAG] : (process.env[FLAG] = saved);
      await db.terminate();
      await deleteApp(app);
    }
  }
);
