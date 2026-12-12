const test = require('node:test'),
  assert = require('node:assert/strict');
const { publicReader } = require('./mwa-ai-public-reader');
test('denies protected collections/documents/fields and provides no mutation methods', () => {
  let reads = 0;
  const query = {
    select() {
      return this;
    },
    where() {
      return this;
    },
    limit() {
      return this;
    }
  };
  const reader = publicReader({
    collection() {
      reads++;
      return query;
    },
    doc() {
      reads++;
    }
  });
  for (const name of ['donations', 'adminTeam', 'niazSponsors', 'enquiries', 'users'])
    assert.throws(() => reader.collection(name), /public information/);
  assert.throws(() => reader.doc('adminTeam/person'), /public information/);
  assert.equal(reads, 0);
  assert.equal(reader.runTransaction, undefined);
  const events = reader.collection('events');
  assert.throws(() => events.select('email'), /public information/);
  assert.throws(() => events.where('email', '==', 'a@b.invalid'), /public information/);
  assert.equal(events.set, undefined);
  assert.throws(() => events.limit(10000), /public information/);
});
test('public event tools cannot retrieve unbounded data or private fields/records', async () => {
  const rows = [
    {
      title: 'Public',
      status: 'confirmed',
      departmentName: 'MWA Programs',
      visibility: 'public',
      notes: 'SECRET',
      email: 'SECRET'
    },
    { title: 'SECRET', status: 'confirmed', departmentName: 'MWA Programs', visibility: 'private' },
    { title: 'SECRET', status: 'pending', departmentName: 'MWA Programs' }
  ];
  const raw = {
    where() {
      return this;
    },
    orderBy() {
      return this;
    },
    select(...keys) {
      assert(!keys.includes('email'));
      return this;
    },
    limit() {
      return this;
    },
    get: async () => ({ size: rows.length, docs: rows.map((row) => ({ data: () => row })) })
  };
  const reader = publicReader({ collection: () => raw });
  await assert.rejects(reader.collection('events').get(), /public information/);
  const snap = await reader
    .collection('events')
    .where('startAt', '>=', '2026-11-01T00:00:00Z')
    .where('startAt', '<', '2026-12-01T00:00:00Z')
    .select('title')
    .limit(501)
    .get();
  assert.equal(snap.docs.length, 1);
  assert.equal(snap.size, 3);
  assert(!JSON.stringify(snap.docs.map((d) => d.data())).includes('SECRET'));
});
