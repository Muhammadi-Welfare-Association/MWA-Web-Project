const test = require('node:test'),
  assert = require('node:assert/strict'),
  { initializeApp, deleteApp } = require('firebase-admin/app'),
  { getFirestore } = require('firebase-admin/firestore'),
  { randomUUID } = require('node:crypto'),
  Worker = require('../../Centralised Calendar/functions/configuredBookingNotices'),
  Notify = require('../../Centralised Calendar/functions/notifications');
test(
  'configured booking reminders/digests deduplicate and suppress cancelled sources before provider handoff',
  { skip: !process.env.FIRESTORE_EMULATOR_HOST },
  async () => {
    const app = initializeApp(
        { projectId: 'demo-mwa-booking-notices' },
        'booking-notices-' + randomUUID()
      ),
      db = getFirestore(app),
      now = Date.parse('2027-04-01T01:00:00Z'),
      schedule = {
        offsetDays: 2,
        frequency: 'once',
        interval: 1,
        count: 1,
        durationDays: 0,
        timeOfDay: '09:00'
      },
      event = {
        title: 'Synthetic booking',
        status: 'confirmed',
        startAt: '2027-04-03T02:00:00Z',
        endAt: '2027-04-03T04:00:00Z',
        contactEmail: 'synthetic@example.invalid',
        contactName: 'Synthetic'
      },
      messages = [];
    const options = {
      now,
      notify: Notify,
      getHijriOverrides: async () => ({}),
      hijriInfoFor: () => ({}),
      sendMail: async (m) => {
        messages.push(m);
        return { sent: true };
      }
    };
    try {
      await db.doc('_notificationRules/booking.reminder').set({
        ruleId: 'booking.reminder',
        revision: 1,
        enabled: true,
        channels: ['email'],
        schedule
      });
      await db.doc('events/booking').set(event);
      await Worker.run(db, options);
      await Worker.run(db, options);
      assert.equal(messages.length, 1);
      assert.equal(messages[0].notificationType, 'booking.reminder');
      assert.equal((await db.collection('_bookingNotificationJobs').get()).size, 1);
      await db.doc('_notificationRules/booking.reminder').update({
        revision: 2,
        schedule: { ...schedule, frequency: 'days', count: 2, durationDays: 1 }
      });
      await Worker.run(db, { ...options, now: Date.parse('2027-04-02T01:00:00Z') });
      assert.equal(messages.length, 2);
      await db.doc('events/cancelled-later').set(event);
      await Worker.run(db, {
        ...options,
        getHijriOverrides: async () => {
          await db.doc('events/cancelled-later').update({ status: 'cancelled' });
          return {};
        }
      });
      assert.equal(messages.length, 2);
      assert.ok(
        (await db.collection('_bookingNotificationJobs').get()).docs.some(
          (d) => d.data().state === 'suppressed'
        )
      );
      await db.doc('events/pending').set({ ...event, status: 'pending' });
      await db.doc('_notificationRules/booking.pending-digest').set({
        ruleId: 'booking.pending-digest',
        revision: 1,
        enabled: true,
        channels: ['email'],
        schedule: {
          offsetDays: 0,
          startDate: '2027-04-01',
          frequency: 'days',
          interval: 1,
          count: 7,
          durationDays: 7,
          timeOfDay: '08:00'
        }
      });
      await Worker.run(db, options);
      assert.equal(
        messages.filter((m) => m.notificationType === 'booking.pending-digest').length,
        1
      );
      await Worker.run(db, options);
      assert.equal(
        messages.filter((m) => m.notificationType === 'booking.pending-digest').length,
        1
      );
      await db
        .doc('_notificationRules/booking.pending-digest')
        .update({ enabled: false, revision: 2 });
      await Worker.run(db, { ...options, now: Date.parse('2027-04-02T01:00:00Z') });
      assert.equal(
        messages.filter((m) => m.notificationType === 'booking.pending-digest').length,
        1
      );
      await db
        .doc('_bookingNotificationJobs/uncertain')
        .set({ state: 'sending', leaseUntil: now - 1, nextAttempt: 0 });
      const before = messages.length;
      await Worker.process(
        db,
        'uncertain',
        'booking.reminder',
        { id: 'booking', startAt: event.startAt },
        options
      );
      assert.equal(
        (await db.doc('_bookingNotificationJobs/uncertain').get()).data().state,
        'attention'
      );
      assert.equal(messages.length, before);
      for (const job of (await db.collection('_bookingNotificationJobs').get()).docs)
        assert.equal(JSON.stringify(job.data()).includes(event.contactEmail), false);
    } finally {
      await db.terminate();
      await deleteApp(app);
    }
  }
);
