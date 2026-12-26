const test = require('node:test'),
  assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const A = require('./registrations-api'),
  E = require('./registration-response-email'),
  Family = require('./registration-family');
// Holds documents by path; a transaction that fails writes nothing, as in Firestore.
function database() {
  const records = new Map();
  const snap = (path) => ({
    exists: records.has(path),
    id: path.split('/').at(-1),
    data: () => records.get(path)
  });
  const doc = (path) => ({
    path,
    id: path.split('/').at(-1),
    get: async () => snap(path),
    collection: (name) => collection(path + '/' + name)
  });
  const collection = (name) => ({ doc: (id = randomUUID()) => doc(name + '/' + id) });
  return {
    records,
    doc,
    collection,
    runTransaction: async (work) => {
      const writes = [];
      const result = await work({
        get: async (ref) => {
          assert.equal(writes.length, 0, 'all reads come before writes');
          return snap(ref.path);
        },
        set: (ref, value) => writes.push([ref.path, value]),
        update: (ref, value) => writes.push([ref.path, { ...records.get(ref.path), ...value }]),
        create: (ref, value) => {
          if (records.has(ref.path)) throw Error('already exists');
          writes.push([ref.path, value]);
        },
        delete: (ref) => writes.push([ref.path])
      });
      for (const [path, value] of writes)
        if (value === undefined) records.delete(path);
        else records.set(path, value);
      return result;
    }
  };
}
const field = (id, label, more = {}) => ({
  id,
  type: 'text',
  label,
  description: '',
  required: true,
  options: [],
  terms: '',
  showWhen: null,
  ...more
});
const id = randomUUID(),
  fields = [
    field('parent', 'Parent name'),
    field('first', "Child's first name", { perChild: true }),
    field('allergies', 'Known allergies', { perChild: true, required: false }),
    field('sign', 'Signature')
  ];
function withForm(more = {}) {
  const db = database();
  db.records.set('registrationForms/' + id, {
    title: 'School',
    purpose: 'p',
    eventId: '',
    published: true,
    expiresAt: '2099-01-01T00:00:00.000Z',
    revision: 1,
    notifyEmails: ['school@example.org'],
    fields,
    children: { max: 3, fee: 50, feeNote: 'at the beginning of Term 1' },
    ...more
  });
  return db;
}
const saved = (db) =>
  [...db.records]
    .filter(([path]) => path.startsWith('registrationForms/' + id + '/responses/'))
    .map(([path, value]) => ({ id: path.split('/').at(-1), ...value }))
    .sort((a, b) => a.family?.child - b.family?.child);
const input = (more = {}) => ({
  revision: 1,
  requestId: randomUUID(),
  answers: { parent: 'Sara', sign: 'Sara' },
  children: [{ first: 'Ali', allergies: 'Nuts' }, { first: 'Zahra' }],
  ...more
});
test('each child is saved as a response with the family answers, its own fee and one family reference', async () => {
  const db = withForm(),
    receipt = await A.submit(db, id, input(), 'ip'),
    rows = saved(db);
  assert.match(receipt.reference, /^MWA-F-[0-9A-F]{12}$/);
  assert.deepEqual([receipt.children, receipt.total], [2, 100]);
  assert.deepEqual(
    rows.map((row) => row.answers),
    [
      { parent: 'Sara', first: 'Ali', allergies: 'Nuts', sign: 'Sara' },
      { parent: 'Sara', first: 'Zahra', sign: 'Sara' }
    ]
  );
  assert(rows.every((row) => row.family.reference === receipt.reference && row.family.fee === 50));
  assert.equal(new Set(rows.map((row) => row.reference)).size, 2);
  // Newest first shows Child 1 above Child 2.
  assert(rows[0].createdAt > rows[1].createdAt);
});
test('sending the same form twice saves the family once and returns the same receipt', async () => {
  const db = withForm(),
    once = input(),
    first = await A.submit(db, id, once, 'ip');
  assert.deepEqual(await A.submit(db, id, once, 'ip'), first);
  assert.equal(saved(db).length, 2);
  await assert.rejects(
    A.submit(db, id, { ...once, children: [{ first: 'Other' }] }, 'ip'),
    (error) => error.status === 409
  );
});
test('one incomplete child saves nobody, and the message names the child', async () => {
  for (const [children, message] of [
    [[{ first: 'Ali' }, {}], /Child 2: /],
    [[], /between 1 and 3/],
    [undefined, /between 1 and 3/],
    [Array(4).fill({ first: 'Ali' }), /between 1 and 3/],
    [[{ first: 'Ali', parent: 'Someone else' }], /Child 1: /]
  ]) {
    const db = withForm();
    await assert.rejects(A.submit(db, id, input({ children }), 'ip'), message);
    assert.equal(saved(db).length, 0);
  }
});
test('an ordinary form is saved as before, and refuses children', async () => {
  const db = withForm({ children: undefined, fields: [fields[0]] }),
    answers = { parent: 'Sara' };
  await assert.rejects(A.submit(db, id, input({ answers }), 'ip'), /Reload/);
  const { reference } = await A.submit(db, id, input({ answers, children: undefined }), 'ip');
  assert.match(reference, /^MWA-R-/);
  assert.equal(saved(db).length, 1);
  assert(!('family' in saved(db)[0]));
});
test('agreement to membership contact is recorded once for the family', async () => {
  const Consent = require('./membership-consent'),
    before = process.env.MWA_MEMBERSHIP_CONSENT_ENABLED;
  process.env.MWA_MEMBERSHIP_CONSENT_ENABLED = 'true';
  try {
    const db = withForm();
    await A.submit(
      db,
      id,
      input({ membershipConsent: true, consentVersion: Consent.version }),
      'ip'
    );
    assert.deepEqual(
      saved(db).map((row) => !!row.membershipConsent),
      [true, false]
    );
  } finally {
    if (before === undefined) delete process.env.MWA_MEMBERSHIP_CONSENT_ENABLED;
    else process.env.MWA_MEMBERSHIP_CONSENT_ENABLED = before;
  }
});
test('the school gets one email for the family, with every child and the total', async () => {
  const db = withForm(),
    sent = [],
    send = async (_db, message) => sent.push(message);
  const receipt = await A.submit(
    db,
    id,
    input({ children: [{ first: 'Ali <b>' }, { first: 'Zahra' }, { first: 'Hasan' }] }),
    'ip'
  );
  for (const row of saved(db)) await E.deliver(db, id, row.id, { send });
  assert.equal(sent.length, 1);
  const [{ subject, body, html }] = sent;
  assert(subject.includes(receipt.reference));
  assert.doesNotMatch(subject, /Ali|Zahra/);
  for (const heading of ['CHILD 1: ALI <B>', 'CHILD 2: ZAHRA', 'CHILD 3: HASAN'])
    assert(body.includes(heading), heading);
  assert.match(body, /3 × \$50 = \$150, at the beginning of Term 1/);
  assert.equal(body.match(/Parent name/g).length, 1);
  assert.match(html, /Child 1: Ali &lt;b&gt;/);
  assert.equal(Family.rowId(saved(db)[0].id, 3), saved(db)[2].id);
  // One PDF for each child, named by that child's reference.
  assert.deepEqual(
    sent[0].attachments.map((file) => file.name),
    saved(db).map((row) => `MWA-Response-${row.reference}.pdf`)
  );
  assert(sent[0].attachments.every((file) => file.data.subarray(0, 5).toString() === '%PDF-'));
  assert.match(body, /Attached: 3 PDF forms, one for each child\./);
});
test('saving a form keeps the settings for several children, and refuses them for a competition', async () => {
  const actor = { uid: 'a', email: 'forms@example.com' },
    form = {
      revision: 0,
      title: 'School',
      description: '',
      purpose: 'p',
      expiryDate: '2099-01-01',
      eventId: '',
      published: true,
      fields,
      children: { max: '4', fee: '50', feeNote: 'Term 1' },
      tableColumns: ['allergies', 'removed']
    };
  const db = database();
  db.collection = ((real) => (name) => ({
    ...real(name),
    where: () => ({ limit: () => ({ path: 'none/none' }) })
  }))(db.collection);
  const { form: record } = await A.save(db, id, form, actor).catch((error) => {
    if (error.status) throw error;
    throw error;
  });
  assert.deepEqual(record.children, { max: 4, fee: 50, feeNote: 'Term 1' });
  assert.deepEqual(record.tableColumns, ['allergies']);
  await assert.rejects(
    A.save(db, randomUUID(), { ...form, competitionId: 'c1' }, actor),
    /Competition forms take one entrant/
  );
});
