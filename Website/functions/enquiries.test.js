const test = require('node:test'),
  assert = require('node:assert/strict');
const C = require('./enquiries-core');
test('public form validates input, honeypot and idempotency key', () => {
  const input = {
    name: 'Visitor',
    email: 'VISITOR@example.com',
    message: 'A community enquiry',
    topic: 'Membership',
    requestId: '0123456789abcdef'
  };
  assert.equal(C.submission(input).email, 'visitor@example.com');
  for (const patch of [
    { email: 'bad\r\nBcc: someone@example.com' },
    { message: 'Hi' },
    { requestId: 'short' },
    { website: 'bot' }
  ])
    assert.throws(
      () => C.submission({ ...input, ...patch }),
      (e) => e.status === 400
    );
});
test('incoming mail suppresses loops and flags mismatched/failed-auth senders', () => {
  const thread = { email: 'visitor@example.com', status: 'resolved' };
  const aligned = {
    name: 'Authentication-Results',
    value:
      'mx.google.com; spf=pass smtp.mailfrom=example.com; dkim=pass header.i=@example.com; dmarc=pass header.from=example.com'
  };
  const msg = (from, headers = [aligned], labelIds = []) => ({
    labelIds,
    payload: { headers: [{ name: 'From', value: from }, ...headers] }
  });
  assert.equal(C.inboundDecision(thread, msg('Visitor <visitor@example.com>')), 'accept');
  assert.equal(C.inboundDecision({ ...thread, status: 'spam' }, msg(thread.email)), 'suppressed');
  assert.equal(C.inboundDecision(thread, msg('other@example.com')), 'review');
  assert.equal(
    C.inboundDecision(
      thread,
      msg(thread.email, [{ name: 'Authentication-Results', value: 'mx.google.com; dmarc=fail' }])
    ),
    'review'
  );
  assert.equal(C.inboundDecision(thread, msg(thread.email, [])), 'review');
  assert.equal(
    C.inboundDecision(
      thread,
      msg(thread.email, [
        {
          name: 'Authentication-Results',
          value: 'mx.google.com; dmarc=neutral header.from=example.com'
        }
      ])
    ),
    'review'
  );
  assert.equal(
    C.inboundDecision(
      thread,
      msg(thread.email, [
        {
          name: 'Authentication-Results',
          value: 'attacker.example; dmarc=pass header.from=example.com'
        }
      ])
    ),
    'review'
  );
  assert.equal(
    C.inboundDecision(
      thread,
      msg(thread.email, [
        {
          name: 'Authentication-Results',
          value: 'mx.google.com; dmarc=pass header.from=attacker.example'
        }
      ])
    ),
    'review'
  );
  assert.equal(
    C.inboundDecision(
      thread,
      msg(thread.email, [
        aligned,
        {
          name: 'Authentication-Results',
          value: 'mx.google.com; dmarc=pass header.from=example.com'
        }
      ])
    ),
    'review'
  );
  assert.equal(C.inboundDecision(thread, msg(C.mailboxAddress())), 'ignore');
  assert.equal(C.inboundDecision(thread, msg(C.OWNER)), 'ignore');
  assert.equal(
    C.inboundDecision(
      thread,
      msg(thread.email, [{ name: 'Auto-Submitted', value: 'auto-replied' }])
    ),
    'ignore'
  );
  assert.equal(C.inboundDecision(thread, msg(thread.email, [], ['SENT'])), 'ignore');
});
test('MIME retains original text, strips quotes and lists attachments', () => {
  const text = 'Thank you\n\nOn Tuesday MWA wrote:\n> Earlier response';
  const value = C.mailText({
    parts: [
      { mimeType: 'text/plain', body: { data: Buffer.from(text).toString('base64url') } },
      { filename: 'photo.jpg', mimeType: 'image/jpeg' }
    ]
  });
  assert.equal(value.body, 'Thank you');
  assert.equal(value.originalText, text);
  assert.deepEqual(value.attachments, ['photo.jpg']);
});
test('HTML-only inbound mail iteratively strips nested scripts, styles, comments, and never reintroduces raw tags', () => {
  const html =
    '<!-- hidden --><style>body{display:none}</style><p>Salam &amp; peace&nbsp;everyone<br>Nested: <scr<script>x</script>ipt>alert(1)</script>Encoded: &lt;script&gt;alert(2)&lt;/script&gt;</p><script>unclosed';
  const value = C.mailText({
    parts: [{ mimeType: 'text/html', body: { data: Buffer.from(html).toString('base64url') } }]
  });
  assert.match(value.body, /Salam & peace everyone/);
  assert.doesNotMatch(value.originalText, /[<>]/);
  assert.doesNotMatch(value.originalText, /alert\(1\)|display:none|hidden|unclosed/);
  assert.match(value.originalText, /&lt;script&gt;/);
});
test('notification emails include an authenticated dashboard button and safe MIME', () => {
  const id = 'a'.repeat(32),
    job = C.notifyJob(
      {
        reference: 'MWA-123',
        name: '<visitor>',
        email: 'visitor@example.com',
        topic: 'General enquiry'
      },
      id,
      'New enquiry'
    );
  const raw = Buffer.from(
    C.rawEmail({ ...job, messageId: C.rfcId('test') }),
    'base64url'
  ).toString();
  assert.match(raw, /multipart\/alternative/);
  assert.match(raw, /From: Muhammadi Welfare Association <admin@muhammadiwelfare\.org\.au>/);
  assert.match(raw, /Reply-To: admin@muhammadiwelfare\.org\.au/);
  const decoded = raw
    .split('Content-Transfer-Encoding: base64\r\n\r\n')
    .slice(1)
    .map((part) => Buffer.from(part.split('\r\n--')[0], 'base64').toString())
    .join('\n');
  assert.match(decoded, /Open enquiry &amp; respond/);
  assert.match(decoded, /&lt;visitor&gt;/);
  assert.match(decoded, new RegExp('/enquiries/\\?thread=' + id));
});
test(
  'server workflow transactions and mail reconciliation',
  { skip: !process.env.FIRESTORE_EMULATOR_HOST },
  async () => {
    const { initializeApp, deleteApp } = require('firebase-admin/app'),
      { getFirestore } = require('firebase-admin/firestore');
    const A = require('./enquiries-api'),
      G = require('./enquiries-gmail');
    const app = initializeApp({ projectId: 'demo-mwa-enquiries' }, 'enquiry-tests'),
      db = getFirestore(app);
    await fetch(
      `http://${process.env.FIRESTORE_EMULATOR_HOST}/emulator/v1/projects/demo-mwa-enquiries/databases/(default)/documents`,
      { method: 'DELETE' }
    );
    const visitor = {
      name: 'Test visitor',
      email: 'visitor@example.com',
      message: 'Please share membership information.',
      topic: 'Membership',
      requestId: 'idempotency-test-1234'
    };
    const actor = {
      email_verified: true,
      uid: 'team-admin',
      email: 'team@example.com',
      name: 'Team Admin',
      firebase: { sign_in_provider: 'google.com' }
    };
    const input = { ...visitor };
    const id = C.hash('submission:' + visitor.requestId).slice(0, 32),
      ref = db.doc('enquiries/' + id);
    const originalFetch = global.fetch;
    try {
      const result = await A.submit(db, input, 'test-ip');
      assert.match(result.reference, /^MWA-/);
      await A.submit(db, input, 'test-ip');
      assert.equal((await ref.collection('messages').get()).size, 1);
      assert.equal((await db.collection('enquiryOutbox').get()).size, 1);
      await assert.rejects(
        A.submit(db, { ...input, message: 'Different content' }, 'test-ip'),
        (e) => e.status === 409
      );
      for (let n = 0; n < 4; n++)
        await A.submit(db, { ...input, requestId: 'rate-test-key-000' + n }, 'test-ip');
      await assert.rejects(
        A.submit(db, { ...input, requestId: 'rate-test-key-9999' }, 'test-ip'),
        (e) => e.status === 429
      );
      const req = { get: () => 'Bearer valid' },
        auth = () => ({ verifyIdToken: async () => actor });
      await assert.rejects(A.adminFor(req, db, auth), (e) => e.status === 403);
      await db.doc('users/' + actor.uid).set({ role: 'admin', email: actor.email });
      await assert.rejects(A.adminFor(req, db, auth), (e) => e.status === 403);
      await db.doc('adminAllowlist/' + actor.email).set({ uid: actor.uid });
      assert.equal((await A.adminFor(req, db, auth)).uid, actor.uid);
      await db.doc('calendarSettings/auth').set({ passwordLoginDisabled: true });
      await assert.rejects(
        A.adminFor(req, db, () => ({
          verifyIdToken: async () => ({ ...actor, firebase: { sign_in_provider: 'password' } })
        })),
        (e) => e.status === 403
      );
      const reply = {
        body: 'Thank you for contacting MWA.',
        kind: 'reply',
        version: 1,
        requestId: 'reply-idempotency-1234'
      };
      const saved = await A.sendMessage(db, id, reply, actor);
      await A.sendMessage(db, id, reply, actor);
      assert.equal((await ref.collection('messages').get()).size, 2);
      await assert.rejects(
        A.sendMessage(db, id, { ...reply, requestId: 'other-reply-key-1234' }, actor),
        (e) => e.status === 409
      );
      const job = await db.doc('enquiryOutbox/reply_' + id + '_' + saved.messageId).get();
      let sends = 0;
      global.fetch = async (url, options) => {
        const address = String(url);
        let data;
        if (address.includes('/messages?')) data = { messages: [] };
        else if (address.endsWith('/messages/send')) {
          sends++;
          data = { id: 'sent1', threadId: 'gmailThread1' };
        } else if (address.includes('/threads/')) data = { messages: [] };
        else throw Error('Unexpected mock request ' + address);
        return { ok: true, json: async () => data };
      };
      await G.deliver(db, 'fake-token', job);
      assert.equal(sends, 1);
      assert.equal((await job.ref.get()).data().status, 'sent');
      assert.equal((await ref.get()).data().pendingReplyId, null);
      await G.deliver(db, 'fake-token', job);
      assert.equal(sends, 1);
      let thread = (await ref.get()).data();
      await A.updateThread(
        db,
        id,
        { action: 'status', status: 'resolved', version: thread.version },
        actor
      );
      const inbound = {
        id: 'incoming1',
        threadId: 'gmailThread1',
        internalDate: String(Date.now()),
        payload: {
          mimeType: 'text/plain',
          headers: [
            { name: 'From', value: visitor.email },
            {
              name: 'Authentication-Results',
              value: 'mx.google.com; dmarc=pass header.from=example.com'
            }
          ],
          body: { data: Buffer.from('Thank you. One more question.').toString('base64url') }
        }
      };
      await G.importMessage(db, inbound);
      await G.importMessage(db, inbound);
      thread = (await ref.get()).data();
      assert.equal(thread.status, 'new');
      assert.equal((await ref.collection('messages').get()).size, 3);
      assert.equal((await db.doc('enquiryOutbox/incoming_incoming1').get()).exists, true);
      await A.updateThread(
        db,
        id,
        { action: 'status', status: 'spam', version: thread.version },
        actor
      );
      await G.importMessage(db, { ...inbound, id: 'incoming2' });
      assert.equal((await db.doc('enquiryOutbox/incoming_incoming2').get()).exists, false);
      assert.equal((await ref.get()).data().status, 'spam');
      await assert.rejects(
        A.sendMessage(
          db,
          id,
          { ...reply, version: (await ref.get()).data().version, requestId: 'spam-reply-key-1234' },
          actor
        ),
        (e) => e.status === 409
      );
      await G.importMessage(db, {
        ...inbound,
        id: 'incoming3',
        payload: { ...inbound.payload, headers: [{ name: 'From', value: 'stranger@example.com' }] }
      });
      assert.equal(
        (await ref.collection('messages').doc('gmail_incoming3').get()).data().kind,
        'review'
      );
      const audits = await db.collection('auditLog').where('module', '==', 'enquiries').get();
      assert.ok(audits.size >= 10);
      assert.ok(audits.docs.some((d) => d.data().userId === actor.uid));
      // Sending may have succeeded before the worker died: reconcile by Message-ID,
      // without sending another copy, then finish the durable queue record.
      thread = (await ref.get()).data();
      await A.updateThread(
        db,
        id,
        { action: 'status', status: 'in_progress', version: thread.version },
        actor
      );
      const second = await A.sendMessage(
        db,
        id,
        { ...reply, version: (await ref.get()).data().version, requestId: 'reconcile-reply-1234' },
        actor
      );
      global.fetch = async (url) => ({
        ok: true,
        json: async () =>
          String(url).includes('/messages?')
            ? { messages: [{ id: 'sent-before-crash', threadId: 'gmailThread1' }] }
            : { messages: [] }
      });
      await G.deliver(
        db,
        'fake-token',
        await db.doc('enquiryOutbox/reply_' + id + '_' + second.messageId).get()
      );
      assert.equal(
        (await ref.collection('messages').doc(second.messageId).get()).data().delivery,
        'sent'
      );
    } finally {
      global.fetch = originalFetch;
      await deleteApp(app);
    }
  }
);
test('team alerts are routed to the mailbox for each topic (#378)', () => {
  const D = '@muhammadiwelfare.org.au',
    expected = {
      'General enquiry': 'info' + D,
      'Community feedback': 'info' + D,
      Volunteering: 'info' + D,
      Tutoring: 'tutoring' + D,
      'Saturday School': 'school' + D,
      Membership: 'secretary' + D,
      Counselling: 'aalim' + D,
      'Community support': 'aalim' + D,
      'Funeral Services': 'aalim' + D,
      'Resident Aalim': 'aalim' + D
    };
  assert.deepEqual(Object.keys(expected).sort(), [...C.TOPICS].sort());
  for (const [topic, to] of Object.entries(expected)) {
    assert.equal(C.teamMailbox(topic), to);
    const job = C.notifyJob(
      { reference: 'MWA-1', name: 'Visitor', email: 'visitor@example.com', topic },
      'b'.repeat(32),
      'New website enquiry',
      'Can my child join?'
    );
    assert.equal(job.to, to);
    assert.match(job.body, /Message:\nCan my child join\?/);
    assert.match(job.body, /press Reply/);
  }
  assert.equal(C.teamMailbox('Unknown topic'), 'info' + D);
  const short = C.notifyJob(
    { reference: 'MWA-2', name: 'V', email: 'v@example.com', topic: 'Tutoring' },
    'c'.repeat(32),
    'Customer replied'
  );
  assert.doesNotMatch(short.body, /Message:/);
});
test('team alert Reply-To lists the visitor and the service mailbox and rejects injection', () => {
  const raw = Buffer.from(
    C.rawEmail({
      to: 'tutoring@muhammadiwelfare.org.au',
      subject: 'New website enquiry: MWA-1',
      body: 'x',
      messageId: C.rfcId('routing'),
      replyTo: ['visitor@example.com', C.mailboxAddress(), 'VISITOR@example.com']
    }),
    'base64url'
  ).toString();
  assert.match(raw, /\r\nReply-To: visitor@example\.com, admin@muhammadiwelfare\.org\.au\r\n/);
  assert.throws(
    () =>
      C.rawEmail({
        to: 'info@muhammadiwelfare.org.au',
        subject: 's',
        body: 'b',
        messageId: C.rfcId('bad'),
        replyTo: ['visitor@example.com\r\nBcc: evil@example.com']
      }),
    (e) => e.status === 400
  );
});
test('team member emails through the service mailbox copy are classified safely (#378)', () => {
  const thread = { email: 'visitor@example.com', status: 'new' },
    auth = (domain) => ({
      name: 'Authentication-Results',
      value: `mx.google.com; dkim=pass header.i=@${domain}; dmarc=pass header.from=${domain}`
    }),
    msg = (
      from,
      extra = [],
      results = [auth('muhammadiwelfare.org.au')],
      labelIds = ['INBOX']
    ) => ({
      labelIds,
      payload: { headers: [{ name: 'From', value: from }, ...results, ...extra] }
    });
  const to = (v) => ({ name: 'To', value: v }),
    cc = (v) => ({ name: 'Cc', value: v });
  assert.equal(
    C.inboundDecision(
      thread,
      msg('Tutoring <tutoring@muhammadiwelfare.org.au>', [
        to('"Visitor, Test" <visitor@example.com>, admin@muhammadiwelfare.org.au')
      ])
    ),
    'team'
  );
  assert.equal(
    C.inboundDecision(
      thread,
      msg('info@muhammadiwelfare.org.au', [
        to('admin@muhammadiwelfare.org.au'),
        cc('VISITOR@example.com')
      ])
    ),
    'team'
  );
  assert.equal(
    C.inboundDecision(
      thread,
      msg('school@muhammadiwelfare.org.au', [to('admin@muhammadiwelfare.org.au')])
    ),
    'team_internal'
  );
  // Without Google's aligned DMARC pass, a "team" sender is only put up for review.
  assert.equal(
    C.inboundDecision(
      thread,
      msg('secretary@muhammadiwelfare.org.au', [to('visitor@example.com')], [])
    ),
    'review'
  );
  assert.equal(
    C.inboundDecision(
      thread,
      msg('secretary@muhammadiwelfare.org.au', [to('visitor@example.com')], [auth('example.com')])
    ),
    'review'
  );
  // Other addresses at our domain are not team mailboxes.
  assert.equal(
    C.inboundDecision(thread, msg('someone@muhammadiwelfare.org.au', [to('visitor@example.com')])),
    'review'
  );
  assert.equal(
    C.inboundDecision(
      thread,
      msg('tutoring@muhammadiwelfare.org.au', [to('visitor@example.com')], undefined, ['SENT'])
    ),
    'ignore'
  );
});
test(
  'team alert routing, Reply-To and capture of emailed team replies (#378)',
  { skip: !process.env.FIRESTORE_EMULATOR_HOST },
  async () => {
    const { initializeApp, deleteApp } = require('firebase-admin/app'),
      { getFirestore } = require('firebase-admin/firestore');
    const A = require('./enquiries-api'),
      G = require('./enquiries-gmail');
    const app = initializeApp({ projectId: 'demo-mwa-enquiries' }, 'enquiry-team-tests'),
      db = getFirestore(app);
    await fetch(
      `http://${process.env.FIRESTORE_EMULATOR_HOST}/emulator/v1/projects/demo-mwa-enquiries/databases/(default)/documents`,
      { method: 'DELETE' }
    );
    const visitor = {
      name: 'Tutoring parent',
      email: 'parent@example.com',
      message: 'Is there a place for Year 5 maths?',
      topic: 'Tutoring',
      requestId: 'team-routing-test-1234'
    };
    const id = C.hash('submission:' + visitor.requestId).slice(0, 32),
      ref = db.doc('enquiries/' + id),
      originalFetch = global.fetch,
      domainAuth = {
        name: 'Authentication-Results',
        value: 'mx.google.com; dkim=pass; dmarc=pass header.from=muhammadiwelfare.org.au'
      },
      mail = (msgId, gmailThread, headers, text) => ({
        id: msgId,
        threadId: gmailThread,
        internalDate: String(Date.now()),
        labelIds: ['INBOX'],
        payload: {
          mimeType: 'text/plain',
          headers,
          body: { data: Buffer.from(text).toString('base64url') }
        }
      });
    try {
      await A.submit(db, visitor, 'team-test-ip');
      const jobRef = db.doc('enquiryOutbox/new_' + id),
        job = (await jobRef.get()).data();
      assert.equal(job.to, 'tutoring@muhammadiwelfare.org.au');
      assert.match(job.body, /Year 5 maths/);
      let raw = '';
      global.fetch = async (url, options) => {
        const address = String(url);
        let data;
        if (address.includes('/messages?')) data = { messages: [] };
        else if (address.endsWith('/messages/send')) {
          raw = Buffer.from(JSON.parse(options.body).raw, 'base64url').toString();
          data = { id: 'alert1', threadId: 'adminAlertThread' };
        } else throw Error('Unexpected mock request ' + address);
        return { ok: true, json: async () => data };
      };
      await G.deliver(db, 'fake-token', await jobRef.get());
      assert.equal((await jobRef.get()).data().status, 'sent');
      assert.match(raw, /\r\nTo: tutoring@muhammadiwelfare\.org\.au\r\n/);
      assert.match(raw, /\r\nReply-To: parent@example\.com, admin@muhammadiwelfare\.org\.au\r\n/);
      const alertMid = C.rfcId(jobRef.id);
      assert.equal(
        (await db.doc('_enquiryMailMessages/' + C.hash(alertMid)).get()).data().threadId,
        id
      );
      // The tutor presses Reply: the visitor and admin@ get it. Matched by References even
      // when Gmail files it in a different thread.
      await G.importMessage(
        db,
        mail(
          'teamReply1',
          'otherThread',
          [
            { name: 'From', value: 'MWA Tutoring <tutoring@muhammadiwelfare.org.au>' },
            { name: 'To', value: 'parent@example.com, admin@muhammadiwelfare.org.au' },
            { name: 'In-Reply-To', value: alertMid },
            { name: 'References', value: alertMid },
            domainAuth
          ],
          'Yes, we have a place on Saturdays.\n\nOn Tue MWA wrote:\n> New website enquiry'
        )
      );
      let thread = (await ref.get()).data();
      const teamMessage = (await ref.collection('messages').doc('gmail_teamReply1').get()).data();
      assert.equal(teamMessage.kind, 'team');
      assert.equal(teamMessage.teamEmail, true);
      assert.equal(teamMessage.body, 'Yes, we have a place on Saturdays.');
      assert.equal(thread.status, 'awaiting_visitor');
      assert.equal((await db.doc('enquiryOutbox/incoming_teamReply1').get()).exists, false);
      // An internal forward (visitor not addressed) is kept as an internal note.
      await G.importMessage(
        db,
        mail(
          'teamNote1',
          'adminAlertThread',
          [
            { name: 'From', value: 'school@muhammadiwelfare.org.au' },
            { name: 'To', value: 'admin@muhammadiwelfare.org.au' },
            domainAuth
          ],
          'Passing this to the maths tutor.'
        )
      );
      assert.equal(
        (await ref.collection('messages').doc('gmail_teamNote1').get()).data().kind,
        'note'
      );
      assert.equal((await ref.get()).data().status, 'awaiting_visitor');
      // The visitor uses Reply all: recorded and the tutoring team is alerted again.
      await G.importMessage(
        db,
        mail(
          'visitorReply1',
          'otherThread',
          [
            { name: 'From', value: 'parent@example.com' },
            { name: 'To', value: 'tutoring@muhammadiwelfare.org.au' },
            { name: 'Cc', value: 'admin@muhammadiwelfare.org.au' },
            { name: 'References', value: alertMid + ' <team-reply-id@mail.gmail.com>' },
            {
              name: 'Authentication-Results',
              value: 'mx.google.com; dmarc=pass header.from=example.com'
            }
          ],
          'Great, thank you.'
        )
      );
      thread = (await ref.get()).data();
      assert.equal(thread.status, 'new');
      const again = (await db.doc('enquiryOutbox/incoming_visitorReply1').get()).data();
      assert.equal(again.to, 'tutoring@muhammadiwelfare.org.au');
      assert.match(again.body, /Great, thank you\./);
      const status = await G.status(db, { email: C.OWNER });
      assert.deepEqual(
        status.teamMailboxes.map((m) => [m.address, m.connected]),
        [
          ['info@muhammadiwelfare.org.au', false],
          ['tutoring@muhammadiwelfare.org.au', false],
          ['school@muhammadiwelfare.org.au', false],
          ['secretary@muhammadiwelfare.org.au', false],
          ['aalim@muhammadiwelfare.org.au', false]
        ]
      );
      assert.ok(status.teamMailboxes.every((m) => !/token|secret/i.test(JSON.stringify(m.topics))));
    } finally {
      global.fetch = originalFetch;
      await deleteApp(app);
    }
  }
);
test('the old Cemetery services name still reaches the Funeral Services team (#425)', () => {
  const core = require('./enquiries-core');
  const sent = core.submission({
    name: 'A Visitor',
    email: 'visitor@example.org',
    topic: 'Cemetery services',
    message: 'A question about graves.',
    mobile: '0400 000 000',
    requestId: 'funeral-services-rename'
  });
  assert.equal(sent.topic, 'Funeral Services');
  assert.match(sent.body, /Mobile: 0400 000 000/);
  for (const topic of ['Funeral Services', 'Cemetery services']) {
    assert.equal(core.teamMailbox(topic), 'aalim@muhammadiwelfare.org.au');
    assert.equal(core.recipientGroup(topic), 'enquiries-aalim');
  }
});
