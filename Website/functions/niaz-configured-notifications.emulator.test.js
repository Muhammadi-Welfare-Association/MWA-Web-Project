const test = require('node:test'),
  assert = require('node:assert/strict'),
  { initializeApp, deleteApp } = require('firebase-admin/app'),
  { getFirestore } = require('firebase-admin/firestore'),
  { randomUUID } = require('node:crypto'),
  Configured = require('./niaz-configured-notifications'),
  Notices = require('./niaz-notifications');
test(
  'Niaz configured lead days are honoured and disabled or cancelled jobs cannot reach email',
  { skip: !process.env.FIRESTORE_EMULATOR_HOST },
  async () => {
    const app = initializeApp(
        { projectId: 'demo-mwa-niaz-notifications' },
        'niaz-notifications-' + randomUUID()
      ),
      db = getFirestore(app),
      now = Date.parse('2027-04-01T01:00:00Z'),
      config = {
        notificationEnabled: true,
        threeDayFollowup: false,
        coordinatorEmails: ['coordinator@example.invalid']
      },
      rule = {
        ruleId: 'niaz.coordinator-reminder',
        revision: 1,
        enabled: true,
        channels: ['email'],
        schedule: {
          offsetDays: 10,
          frequency: 'once',
          interval: 1,
          count: 1,
          durationDays: 0,
          timeOfDay: '09:00'
        }
      },
      event = {
        title: 'Synthetic programme',
        status: 'confirmed',
        visibility: 'public',
        departmentName: 'MWA Programs',
        startAt: '2027-04-11T02:00:00Z',
        endAt: '2027-04-11T04:00:00Z'
      };
    let sends = 0;
    try {
      await db.doc('_niazPrivate/settings').set(config);
      await db.doc('users/coordinator').set({ role: 'admin', email: config.coordinatorEmails[0] });
      await db
        .doc('adminAllowlist/' + config.coordinatorEmails[0])
        .set({ uid: 'coordinator', modules: ['niaz'] });
      await db.doc('_notificationRules/' + rule.ruleId).set(rule);
      await db.doc('events/first').set(event);
      assert.equal((await Configured.prepare(db, new Date(now), config)).queued, 1);
      let job = (await db.collection('_niazOutbox').get()).docs[0];
      await db.doc('_notificationRules/' + rule.ruleId).update({ enabled: false, revision: 2 });
      await Notices.deliverJob(
        db,
        job.ref,
        async () => {
          sends++;
          return { gmailId: 'synthetic' };
        },
        now
      );
      assert.equal(sends, 0);
      assert.equal((await job.ref.get()).data().state, 'suppressed');
      await db.doc('_notificationRules/' + rule.ruleId).set({ ...rule, revision: 3 });
      await db.doc('events/second').set(event);
      assert.equal((await Configured.prepare(db, new Date(now), config)).queued, 1);
      job = (await db.collection('_niazOutbox').where('state', '==', 'pending').get()).docs[0];
      await Notices.deliverJob(
        db,
        job.ref,
        async (_, notice) => {
          sends++;
          assert.match(notice.subject, /Programme reminder/);
          assert.doesNotMatch(notice.subject, /seven days/);
          assert.equal(notice.to, config.coordinatorEmails[0]);
          return { gmailId: 'synthetic' };
        },
        now
      );
      assert.equal(sends, 1);
      assert.equal((await Configured.prepare(db, new Date(now), config)).queued, 0);
      await db.doc('events/third').set(event);
      await Configured.prepare(db, new Date(now), config);
      job = (await db.collection('_niazOutbox').where('state', '==', 'pending').get()).docs[0];
      await db.doc('events/third').update({ status: 'cancelled' });
      await Notices.deliverJob(
        db,
        job.ref,
        async () => {
          sends++;
          return { gmailId: 'must-not-send' };
        },
        now
      );
      assert.equal(sends, 1);
      assert.equal((await job.ref.get()).data().state, 'suppressed');
    } finally {
      await db.terminate();
      await deleteApp(app);
    }
  }
);
