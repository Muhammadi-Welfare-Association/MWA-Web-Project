const test = require('node:test'),
  assert = require('node:assert/strict'),
  { randomUUID } = require('node:crypto'),
  { initializeApp, deleteApp } = require('firebase-admin/app'),
  { getFirestore } = require('firebase-admin/firestore'),
  Mapping = require('./insights-mapping'),
  Source = require('./community-source-review'),
  Activity = require('./my-mwa-activity');
const FORM = '11111111-1111-4111-8111-111111111111';
test(
  'own activity shows only records whose name and verified contact match, and never private details',
  { timeout: 120000, skip: !process.env.FIRESTORE_EMULATOR_HOST },
  async () => {
    const app = initializeApp({ projectId: 'demo-mwa-own-activity' }, 'activity-' + randomUUID()),
      db = getFirestore(app),
      personId = 'own-person',
      who = { uid: 'owned-account', email: 'own@example.invalid', passwordAuthenticated: true },
      options = { enabled: true },
      name = 'Synthetic Person',
      list = (v) => Activity.list(db, who, { accountUid: who.uid, ...v }, options),
      find = async (id) => (await list()).items.find((x) => x.id === id),
      link = (id, sourceType, sourceId, extra = {}) =>
        db.doc('_communitySourceLinks/' + id).set({
          personId,
          status: 'reviewed',
          origin: 'automatic',
          sourceType,
          sourceId,
          module: Source.kinds[sourceType].module,
          role: Source.kinds[sourceType].role,
          ...extra
        });
    try {
      await db.doc('communityPeople/' + personId).set({
        personId,
        profile: {
          firstName: 'Synthetic',
          lastName: 'Person',
          email: who.email,
          mobile: '0412345999'
        }
      });
      await db
        .doc('_communityAccountLinks/' + who.uid)
        .set({ status: 'active', personId, verifiedContacts: { email: who.email } });
      await db.doc('_communityPersonAccounts/' + personId).set({ uid: who.uid });
      await db.doc('niazSponsors/sponsor').set({
        name,
        email: who.email,
        phone: '0412345000',
        notes: 'PRIVATE SPONSOR',
        manageToken: 'PRIVATE TOKEN',
        createdAt: '2027-01-05T01:00:00Z'
      });
      await db.doc('niazEOIs/eoi').set({
        sponsorId: 'sponsor',
        applicantName: name,
        notes: 'PRIVATE EOI',
        createdAt: '2027-01-04T01:00:00Z'
      });
      await db.doc('events/event').set({
        contactName: name,
        contactEmail: who.email,
        title: 'Family gathering',
        healthData: 'PRIVATE HEALTH',
        createdAt: '2027-02-01T01:00:00Z'
      });
      await db.doc('enquiries/tutoring').set({
        name,
        email: who.email,
        topic: 'Tutoring',
        body: 'PRIVATE MESSAGE',
        notes: 'PRIVATE OFFICER NOTE',
        // 12 March in Sydney, still 11 March in UTC.
        createdAt: '2027-03-11T20:00:00Z'
      });
      await db.doc('enquiries/general').set({
        name,
        email: who.email,
        topic: 'General enquiry',
        createdAt: '2027-01-01T01:00:00Z'
      });
      const fields = [
        { id: 'name', type: 'text', label: 'Name', required: true },
        { id: 'email', type: 'email', label: 'Email', required: true }
      ];
      await db.doc('registrationForms/' + FORM).set({ title: 'Summer camp', fields });
      await db.doc(`registrationForms/${FORM}/responses/r1`).set({
        revision: 1,
        fields,
        answers: { name, email: who.email, more: 'PRIVATE ANSWER' },
        createdAt: '2027-04-01T01:00:00Z'
      });
      await db.doc(`_insightsState/fieldMappings/forms/${FORM}/revisions/1`).set({
        status: 'reviewed',
        schemaHash: Mapping.hashSchema(Mapping.schema(fields)),
        version: 1,
        entries: [
          { fieldId: 'name', role: 'respondent-name' },
          { fieldId: 'email', role: 'respondent-email' }
        ]
      });
      for (const [id, kind, sourceId] of [
        ['l-sponsor', 'niaz-sponsor', 'sponsor'],
        ['l-eoi', 'niaz-eoi', 'eoi'],
        ['l-event', 'event-contact', 'event'],
        ['l-tutoring', 'education-enquiry', 'tutoring'],
        ['l-general', 'enquiry', 'general'],
        ['l-form', 'registration-response', FORM + '__r1']
      ])
        await link(id, kind, sourceId);
      const first = await list();
      assert.deepEqual(
        first.items.map(({ label, title, date }) => [label, title, date]),
        [
          ['Registration form', 'Summer camp', '2027-04-01'],
          ['Tutoring enquiry', '', '2027-03-12'],
          ['Venue booking request', 'Family gathering', '2027-02-01'],
          ['Niaz sponsorship', '', '2027-01-05'],
          ['Niaz application', '', '2027-01-04'],
          ['General enquiry', '', '2027-01-01']
        ]
      );
      assert.equal(first.incomplete, false);
      assert.doesNotMatch(JSON.stringify(first), /PRIVATE|@example|0412345|sourceId|manageToken/);
      // Each record is checked again every time the page opens.
      const event = db.doc('events/event');
      await event.update({ contactName: 'Another Relative' });
      assert.equal(await find('l-event'), undefined, 'another name is hidden');
      await event.update({ contactName: 'person, synthetic', contactEmail: 'x@example.invalid' });
      assert.equal(await find('l-event'), undefined, 'an unverified email is hidden');
      await event.update({ contactName: '  synthetic  PERSON ', contactPhone: '0412 345 999' });
      assert.equal(
        await find('l-event'),
        undefined,
        'a mobile that is only on the profile is not verified'
      );
      await db.doc('_communityAccountLinks/' + who.uid).update({
        'verifiedContacts.mobile': '+61412345999'
      });
      assert.ok(await find('l-event'), 'a verified mobile is enough');
      await event.update({ title: 'Bad\u0007title' });
      assert.equal((await find('l-event')).title, '');
      await db.doc('enquiries/tutoring').update({ status: 'spam' });
      assert.equal(await find('l-tutoring'), undefined);
      await db.doc('_communitySourceLinks/l-eoi').update({ status: 'revoked' });
      assert.equal(await find('l-eoi'), undefined, 'a removed link is hidden');
      await db.doc('niazSponsors/sponsor').delete();
      assert.equal(await find('l-sponsor'), undefined, 'a deleted record is hidden');
      await db.doc('_communitySourceLinks/l-general').update({ role: 'forged' });
      assert.equal(await find('l-general'), undefined);
      await link('foreign', 'enquiry', 'general', { personId: 'other-person' });
      await link('odd', 'enquiry', 'general', { sourceType: 'constructor' });
      const after = await list({ personId: 'other-person' });
      assert.deepEqual(
        after.items.map((x) => x.id),
        ['l-form', 'l-event']
      );
      const fill = db.batch();
      for (let i = 0; i < 201; i++)
        fill.set(db.doc('_communitySourceLinks/zz-' + i), { personId, status: 'revoked' });
      await fill.commit();
      assert.equal((await list()).incomplete, true);
      await assert.rejects(Activity.list(db, who, { accountUid: who.uid }), { status: 503 });
      await assert.rejects(list({ accountUid: 'another' }), { status: 409 });
      for (const change of [{ passwordAuthenticated: false }, { email: 'stale@example.invalid' }])
        await assert.rejects(
          Activity.list(db, { ...who, ...change }, { accountUid: who.uid }, options),
          { status: 403 }
        );
      await db.doc('_communityAccountLinks/' + who.uid).update({ identityAssistancePending: true });
      await assert.rejects(list(), { status: 403 });
      const audits = await db
        .collection('auditLog')
        .where('action', '==', 'membership.own_activity_viewed')
        .get();
      assert.ok(audits.size > 0);
      assert.doesNotMatch(JSON.stringify(audits.docs.map((d) => d.data())), /Family|@example/);
    } finally {
      await deleteApp(app);
    }
  }
);
