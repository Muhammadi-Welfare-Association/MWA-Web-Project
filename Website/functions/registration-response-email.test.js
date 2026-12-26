const test = require('node:test'),
  assert = require('node:assert/strict');
const E = require('./registration-response-email');
const { notifyEmails } = require('./registrations-api');

const fields = [
  { id: 'name', label: 'Student full name', type: 'text', required: true },
  { id: 'dob', label: 'Date of birth', type: 'date', required: true },
  { id: 'subjects', label: 'Subjects', type: 'checkboxes', options: ['Maths', 'English'] },
  { id: 'agree', label: 'I agree to the policy', type: 'consent' },
  { id: 'notes', label: 'Notes <b>', type: 'textarea' },
  { id: 'photo', label: 'Photo', type: 'image' }
];
const response = {
  formTitle: 'MWA Tutoring - Enrolment Form',
  reference: 'MWA-R-ABCDEF123456',
  createdAt: '2026-12-21T22:00:00.000Z',
  fields,
  answers: {
    name: 'Ali <script>',
    dob: '2016-03-09',
    subjects: ['Maths', 'English'],
    agree: true,
    photo: { fileId: 'a'.repeat(64), name: 'ali.png', type: 'image/png', size: 204800 }
  }
};

test('response addresses are cleaned, de-duplicated, capped at three and validated', () => {
  assert.deepEqual(notifyEmails(undefined), []);
  assert.deepEqual(notifyEmails(''), []);
  assert.deepEqual(
    notifyEmails(' Tutoring@MuhammadiWelfare.org.au, tutoring@muhammadiwelfare.org.au '),
    ['tutoring@muhammadiwelfare.org.au']
  );
  assert.deepEqual(notifyEmails(['a@b.org', 'c@d.org']), ['a@b.org', 'c@d.org']);
  assert.throws(() => notifyEmails('a@b.org, c@d.org, e@f.org, g@h.org'), /no more than 3/);
  assert.throws(() => notifyEmails('not-an-email'), /valid email/);
  assert.throws(() => notifyEmails(['a@b.org', 'x<y>@z.org']), /valid email/);
});

test('the email holds every question and answer in form order, escaped, with no answers in the subject', () => {
  const m = E.compose({ title: 'ignored' }, response, 'form-1');
  assert.equal(m.subject, 'New response: MWA Tutoring - Enrolment Form (MWA-R-ABCDEF123456)');
  assert.doesNotMatch(m.subject, /Ali/);
  const rows = E.rows(response);
  assert.deepEqual(
    rows.map((r) => r.label),
    fields.map((f) => f.label)
  );
  assert.equal(rows[1].answer, '9 March 2016');
  assert.equal(rows[2].answer, 'Maths\nEnglish');
  assert.equal(rows[3].answer, 'Agreed');
  assert.equal(rows[4].answer, '');
  assert.match(rows[5].answer, /ali\.png \(200 KB\)\. Download it from Form Builder/);
  assert.match(m.html, /Ali &lt;script&gt;/);
  assert.match(m.html, /Notes &lt;b&gt;/);
  assert.doesNotMatch(m.html, /<\s*script\b/i);
  assert.match(m.html, /No answer/);
  assert.match(m.body, /Reference: MWA-R-ABCDEF123456/);
  assert.match(m.body, /22 December 2026/);
});

function fakeDb(form, stored = response) {
  return {
    doc: (path) => ({
      get: async () => ({
        data: () => (path.includes('/responses/') ? stored : form)
      })
    })
  };
}

test('each address on the form gets its own keyed message; no addresses means no email', async () => {
  const sent = [];
  const send = async (_db, message) => {
    sent.push(message);
    return { gmailId: 'g' + sent.length };
  };
  const result = await E.deliver(
    fakeDb({ title: 'T', notifyEmails: ['a@b.org', 'c@d.org'] }),
    'form-1',
    'resp-1',
    { send }
  );
  assert.deepEqual(
    result.results.map((r) => r.state),
    ['sent', 'sent']
  );
  assert.deepEqual(
    sent.map((m) => [m.to, m.service, m.key]),
    [
      ['a@b.org', 'registrations', 'registration-response:form-1:resp-1:a@b.org'],
      ['c@d.org', 'registrations', 'registration-response:form-1:resp-1:c@d.org']
    ]
  );
  assert.deepEqual(await E.deliver(fakeDb({ title: 'T' }), 'f', 'r', { send }), {
    skipped: 'no-recipients'
  });
  assert.deepEqual(
    await E.deliver(
      fakeDb({ title: 'T', notifyEmails: ['a@b.org'], competitionId: 'x' }),
      'f',
      'r',
      {
        send
      }
    ),
    { skipped: 'competition' }
  );
  assert.equal(sent.length, 2);
});

test('an uncertain send is never repeated; a send that never started is retried', async () => {
  const uncertain = async () => {
    throw Object.assign(Error('maybe sent'), { deliveryUncertain: true });
  };
  const result = await E.deliver(fakeDb({ notifyEmails: ['a@b.org'] }), 'f', 'r', {
    send: uncertain
  });
  assert.deepEqual(result.results, [{ to: 'a@b.org', state: 'check' }]);
  const offline = async () => {
    throw Error('mailbox offline');
  };
  await assert.rejects(
    E.deliver(fakeDb({ notifyEmails: ['a@b.org'] }), 'f', 'r', { send: offline }),
    /mailbox offline/
  );
});

test('the email still goes when a PDF cannot be made, and says so (#449)', async (t) => {
  t.mock.method(console, 'error', () => {});
  const sent = [],
    send = async (_db, message) => sent.push(message),
    db = fakeDb({ title: 'T', notifyEmails: ['a@b.org'] });
  await E.deliver(db, 'f', 'r', {
    send,
    makePdfs: async () => {
      throw Error('no font');
    }
  });
  assert.deepEqual(sent[0].attachments, []);
  assert.match(sent[0].body, /PDF could not be attached this time/);
  await E.deliver(db, 'f', 'r', { send });
  assert.equal(sent[1].attachments.length, 1);
  assert.match(sent[1].body, /Attached: the completed form as a PDF\./);
});

test('attachments travel beside the message, and nothing changes without them', () => {
  const C = require('./enquiries-core'),
    read = (attachments) =>
      Buffer.from(
        C.rawEmail({
          to: 'a@b.org',
          subject: 'S',
          body: 'Hello',
          html: '<p>Hello</p>',
          messageId: C.rfcId('x'),
          attachments
        }),
        'base64url'
      ).toString(),
    file = { name: 'MWA-Response-1.pdf', type: 'application/pdf', data: Buffer.from('%PDF-test') },
    raw = read([file, { ...file, name: 'MWA-Response-2.pdf' }]);
  assert.match(raw, /^Content-Type: multipart\/mixed; boundary="(mix_\w+)"\r\n\r\n--\1\r\n/m);
  assert.equal(raw.match(/Content-Disposition: attachment; filename="MWA-Response-/g).length, 2);
  assert(raw.includes(file.data.toString('base64')));
  assert.match(raw, /--mix_\w+--$/);
  assert.equal(read([]), read(undefined));
  assert.doesNotMatch(read([]), /multipart\/mixed/);
  assert.throws(
    () => read([{ ...file, name: 'a"\r\nBcc: x@y.org' }]),
    /Unsupported email attachment/
  );
});

test('the server draws Urdu names as joined letters with its own font', async () => {
  const { responseAttachments, wordPicture } = await import('./registration-response-pdf.mjs');
  const width = async (word) => (await wordPicture(word)).width,
    letters = await Promise.all([...'حسن'].map(width));
  // Joined letters take less room than separate ones; missing-letter boxes would not.
  assert((await width('حسن')) < letters.reduce((sum, value) => sum + value, 0) * 0.95);
  const [file] = await responseAttachments('اسکول School', [
    {
      ...response,
      reference: 'MWA-R-1/../x',
      answers: { ...response.answers, [response.fields[0].id]: 'حسن علی Hasan' }
    }
  ]);
  assert.equal(file.name, 'MWA-Response-MWA-R-1x.pdf');
  assert(file.data.length > 5000 && file.data.length < 400000);
});
