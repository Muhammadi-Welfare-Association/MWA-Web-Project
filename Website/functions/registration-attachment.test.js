'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict');
const sharp = require('sharp');
const { randomUUID, createHash } = require('node:crypto');
const Attachment = require('./registration-attachment');
const Registration = require('./registrations-api');
const CompetitionIdentity = require('./competition-identity');

function memoryDb(formId, form) {
  const records = new Map([['registrationForms/' + formId, form]]);
  const ref = (path) => ({
    path,
    id: path.split('/').at(-1),
    collection: (name) => ({ doc: (id) => ref(path + '/' + name + '/' + id) }),
    get: async () => snapshot(path)
  });
  const snapshot = (path) => ({ exists: records.has(path), data: () => records.get(path) });
  const db = {
    doc: ref,
    runTransaction: async (work) =>
      work({
        get: async (r) => snapshot(r.path),
        create: (r, v) => {
          if (records.has(r.path)) throw Error('already exists');
          records.set(r.path, v);
        },
        set: (r, v) => records.set(r.path, v),
        update: (r, v) => records.set(r.path, { ...records.get(r.path), ...v })
      })
  };
  return { db, records };
}

test('private image validation rejects forged type and malformed base64', async () => {
  const bytes = await sharp({ create: { width: 2, height: 2, channels: 3, background: '#ffffff' } })
    .png()
    .toBuffer();
  const good = { name: 'logo.png', type: 'image/png', data: bytes.toString('base64') };
  const prepared = await Attachment.prepare(good);
  assert.equal(prepared.width, 2);
  assert.equal(prepared.height, 2);
  assert.equal(prepared.digest, createHash('sha256').update(bytes).digest('hex'));
  await assert.rejects(
    Attachment.prepare({ ...good, type: 'image/jpeg' }),
    (error) => error.status === 400
  );
  await assert.rejects(
    Attachment.prepare({ ...good, data: good.data + 'x' }),
    (error) => error.status === 400
  );
});
test('private PDF document is signature checked and saved without exposing raw bytes in Firestore', async () => {
  const bytes = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF'),
    formId = randomUUID();
  const good = { name: 'statement.pdf', type: 'application/pdf', data: bytes.toString('base64') };
  assert.equal((await Attachment.prepare(good)).type, 'application/pdf');
  await assert.rejects(
    Attachment.prepare({ ...good, data: Buffer.from('<script>%%EOF').toString('base64') }),
    (error) => error.status === 400
  );
  await assert.rejects(
    Attachment.prepare({ ...good, name: 'statement.exe' }),
    (error) => error.status === 400
  );
  const form = {
    published: true,
    expiresAt: '2099-01-01T00:00:00.000Z',
    revision: 1,
    title: 'Document entry',
    purpose: 'Private document',
    eventId: '',
    competitionId: '',
    fields: [
      {
        id: 'support',
        type: 'document',
        label: 'Support PDF',
        required: true,
        description: '',
        options: [],
        terms: '',
        showWhen: null
      }
    ]
  };
  const { db, records } = memoryDb(formId, form),
    privateFiles = new Map(),
    storage = {
      put: async (key, prepared) => privateFiles.set(key, prepared.bytes),
      remove: async (key) => privateFiles.delete(key)
    };
  const input = { revision: 1, requestId: randomUUID(), answers: { support: good } };
  await Registration.submit(db, formId, input, 'visitor', storage);
  const responseId = createHash('sha256')
      .update(formId + ':' + input.requestId)
      .digest('hex'),
    saved = records.get('registrationForms/' + formId + '/responses/' + responseId);
  assert.equal(saved.answers.support.data, undefined);
  assert.equal(saved.answers.support.width, undefined);
  assert.deepEqual(privateFiles.get(saved.attachments.support.key), bytes);
});

test('image submission saves metadata only, deduplicates retry and keeps the original private', async () => {
  const formId = randomUUID(),
    imageId = 'design';
  const form = {
    published: true,
    expiresAt: '2099-01-01T00:00:00.000Z',
    revision: 1,
    title: 'Logo entries',
    purpose: 'Judge entries',
    eventId: '',
    competitionId: '',
    fields: [
      {
        id: imageId,
        type: 'image',
        label: 'Design',
        required: true,
        description: '',
        options: [],
        terms: '',
        showWhen: null
      }
    ]
  };
  const { db, records } = memoryDb(formId, form),
    privateFiles = new Map();
  const storage = {
    put: async (key, prepared) => privateFiles.set(key, prepared.bytes),
    get: async (key) => privateFiles.get(key),
    remove: async (key) => privateFiles.delete(key)
  };
  const bytes = await sharp({ create: { width: 2, height: 2, channels: 3, background: '#ffffff' } })
    .png()
    .toBuffer();
  const input = {
    revision: 1,
    requestId: randomUUID(),
    answers: { design: { name: 'entry.png', type: 'image/png', data: bytes.toString('base64') } }
  };
  const result = await Registration.submit(db, formId, input, 'visitor', storage);
  const responseId = createHash('sha256')
    .update(formId + ':' + input.requestId)
    .digest('hex');
  const record = records.get('registrationForms/' + formId + '/responses/' + responseId);
  assert.equal(record.answers.design.name, 'entry.png');
  assert.equal(record.answers.design.data, undefined);
  assert.equal(record.attachments.design.key.startsWith('registration-attachments/'), true);
  assert.deepEqual(privateFiles.get(record.attachments.design.key), bytes);
  assert.equal(
    (await Registration.submit(db, formId, input, 'visitor', storage)).reference,
    result.reference
  );
  assert.equal(privateFiles.size, 1);
  await assert.rejects(
    Registration.submit(
      db,
      formId,
      {
        ...input,
        requestId: randomUUID(),
        answers: { design: { fileId: record.answers.design.fileId, name: 'entry.png' } }
      },
      'visitor',
      storage
    ),
    (error) => error.status === 400
  );
});

test('private image download requires an authorised Form Builder admin', async () => {
  const formId = randomUUID(),
    responseId = 'a'.repeat(64),
    fieldId = 'design',
    objectKey = 'registration-attachments/private';
  const { db, records } = memoryDb(formId, {});
  records.set('users/super-admin', { role: 'admin', email: 'admin@muhammadiwelfare.org.au' });
  records.set('registrationForms/' + formId + '/responses/' + responseId, {
    attachments: { [fieldId]: { key: objectKey } }
  });
  const bytes = Buffer.from('private image bytes');
  const storage = {
    get: async (key) => {
      assert.equal(key, objectKey);
      return bytes;
    }
  };
  async function request(authorized) {
    const state = { status: 200, headers: {}, body: null };
    const res = {
      status(code) {
        state.status = code;
        return this;
      },
      set(key, value) {
        state.headers[key] = value;
        return this;
      },
      json(value) {
        state.body = value;
        return this;
      },
      send(value) {
        state.body = value;
        return this;
      }
    };
    const req = {
      path: '/api/registrations/admin/' + formId + '/responses/' + responseId + '/files/' + fieldId,
      method: 'GET',
      get: (key) => (key === 'Authorization' && authorized ? 'Bearer valid' : ''),
      query: {}
    };
    await Registration.handle(req, res, {
      db,
      getAuth: () => ({
        verifyIdToken: async () => ({
          uid: 'super-admin',
          email: 'admin@muhammadiwelfare.org.au',
          email_verified: true,
          firebase: { sign_in_provider: 'google.com' }
        })
      }),
      origins: new Set(),
      attachmentStorage: storage
    });
    return state;
  }
  const anonymous = await request(false);
  assert.equal(anonymous.status, 401);
  assert.equal(anonymous.body.error.includes('Sign in'), true);
  const admin = await request(true);
  assert.equal(admin.status, 200);
  assert.deepEqual(admin.body, bytes);
  assert.equal(admin.headers['Content-Type'], 'application/octet-stream');
  assert.equal(admin.headers['Cache-Control'], 'private, no-store');
});

test('an optional cleared image does not require an upload', async () => {
  const formId = randomUUID(),
    form = {
      published: true,
      expiresAt: '2099-01-01T00:00:00.000Z',
      revision: 1,
      title: 'Optional image',
      purpose: 'Community registration',
      eventId: '',
      competitionId: '',
      fields: [
        {
          id: 'design',
          type: 'image',
          label: 'Optional design',
          required: false,
          description: '',
          options: [],
          terms: '',
          showWhen: null
        }
      ]
    };
  const { db, records } = memoryDb(formId, form),
    input = { revision: 1, requestId: randomUUID(), answers: { design: null } };
  await Registration.submit(db, formId, input, 'visitor');
  const responseId = createHash('sha256')
    .update(formId + ':' + input.requestId)
    .digest('hex');
  const saved = records.get('registrationForms/' + formId + '/responses/' + responseId);
  assert.equal(saved.answers.design, null);
  assert.deepEqual(saved.attachments, {});
});

test('competition entry requires verified stage-scoped contact and enforces entry limit', async () => {
  const formId = randomUUID(),
    secret = 'c'.repeat(48),
    sessionId = 'abcdefghijklmnop',
    challengeId = 'A'.repeat(43),
    form = {
      published: true,
      expiresAt: '2099-01-01T00:00:00.000Z',
      revision: 1,
      title: 'Competition entry',
      purpose: 'Judge entries',
      eventId: '',
      competitionId: 'contest',
      competitionPhase: 'submission',
      fields: [
        {
          id: 'name',
          type: 'text',
          label: 'Name',
          required: true,
          description: '',
          options: [],
          terms: '',
          showWhen: null
        }
      ]
    };
  const { db, records } = memoryDb(formId, form),
    input = { revision: 1, requestId: randomUUID(), answers: { name: 'Visitor' } };
  records.set('competitions/contest', {
    publicVisibility: true,
    status: 'submission-open',
    configVersion: 1,
    config: {
      fees: { entry: 0, registration: 0 },
      eligibility: { maxEntries: 1 },
      schedule: {
        submissionOpen: '2026-01-01T00:00:00.000Z',
        submissionClose: '2099-01-01T00:00:00.000Z'
      }
    }
  });
  const proof = { challengeId, sessionId },
    challengePath = '_competitionVerificationChallenges/' + challengeId;
  records.set(challengePath, {
    purpose: 'competition-entry',
    competitionId: 'contest',
    phase: 'submission',
    method: 'email',
    contact: 'visitor@example.com',
    sessionIdHash: CompetitionIdentity.sessionHash(sessionId),
    status: 'verified',
    verifiedAt: Date.now(),
    expiresAt: Date.now() + 60000
  });
  await assert.rejects(
    Registration.submit(db, formId, input, 'visitor', null, { secret }),
    (error) => error.status === 403
  );
  const submitted = await Registration.submit(
    db,
    formId,
    { ...input, verification: proof },
    'visitor',
    null,
    { secret }
  );
  assert.match(submitted.reference, /^MWA-R-/);
  const responseId = createHash('sha256')
      .update(formId + ':' + input.requestId)
      .digest('hex'),
    saved = records.get('registrationForms/' + formId + '/responses/' + responseId);
  assert.equal(saved.contactVerification.contact, 'visitor@example.com');
  assert.equal(saved.competitionConfigVersion, 1);
  assert.equal(records.get(challengePath).status, 'consumed');
  assert.equal(
    (
      await Registration.submit(db, formId, { ...input, verification: proof }, 'visitor', null, {
        secret
      })
    ).reference,
    submitted.reference
  );
  await assert.rejects(
    Registration.submit(db, formId, { ...input, requestId: randomUUID() }, 'visitor', null, {
      secret,
      authorization: 'Bearer valid',
      getAuth: () => ({
        verifyIdToken: async () => ({ email: 'visitor@example.com', email_verified: true })
      })
    }),
    (error) => error.status === 409
  );
});

test('competition forms reject a contact that differs from the verified identity', async () => {
  const formId = randomUUID(),
    secret = 'e'.repeat(48),
    sessionId = 'abcdefghijklmnop',
    challengeId = 'C'.repeat(43),
    form = {
      published: true,
      expiresAt: '2099-01-01T00:00:00.000Z',
      revision: 1,
      title: 'Competition registration',
      purpose: 'Join',
      eventId: '',
      competitionId: 'contest',
      competitionPhase: 'registration',
      fields: [
        {
          id: 'email',
          type: 'email',
          label: 'Email',
          required: true,
          description: '',
          options: [],
          terms: '',
          showWhen: null
        }
      ]
    };
  const { db, records } = memoryDb(formId, form);
  records.set('competitions/contest', {
    publicVisibility: true,
    status: 'registration-open',
    configVersion: 1,
    config: {
      fees: { entry: 0, registration: 0 },
      eligibility: { maxEntries: 1 },
      schedule: {
        registrationOpen: '2026-01-01T00:00:00.000Z',
        registrationClose: '2099-01-01T00:00:00.000Z'
      }
    }
  });
  records.set('_competitionVerificationChallenges/' + challengeId, {
    purpose: 'competition-entry',
    competitionId: 'contest',
    phase: 'registration',
    method: 'email',
    contact: 'verified@example.com',
    sessionIdHash: CompetitionIdentity.sessionHash(sessionId),
    status: 'verified',
    verifiedAt: Date.now(),
    expiresAt: Date.now() + 60000
  });
  const base = { revision: 1, requestId: randomUUID(), verification: { challengeId, sessionId } };
  await assert.rejects(
    Registration.submit(
      db,
      formId,
      { ...base, answers: { email: 'different@example.com' } },
      'visitor',
      null,
      { secret }
    ),
    (error) => error.status === 400 && /verified contact/.test(error.message)
  );
  assert.equal(
    (
      await Registration.submit(
        db,
        formId,
        { ...base, answers: { email: 'verified@example.com' } },
        'visitor',
        null,
        { secret }
      )
    ).reference.startsWith('MWA-R-'),
    true
  );
});

test('competition questions stay hidden until contact verification', async () => {
  const formId = randomUUID(),
    secret = 'd'.repeat(48),
    sessionId = 'abcdefghijklmnop',
    challengeId = 'B'.repeat(43),
    form = {
      published: true,
      expiresAt: '2099-01-01T00:00:00.000Z',
      revision: 1,
      title: 'Private questions',
      purpose: 'Assess entries',
      eventId: '',
      competitionId: 'contest',
      competitionPhase: 'submission',
      fields: [
        {
          id: 'secretQuestion',
          type: 'text',
          label: 'Question for entrants',
          required: true,
          description: '',
          options: [],
          terms: '',
          showWhen: null
        }
      ]
    };
  const { db, records } = memoryDb(formId, form);
  records.set('competitions/contest', {
    publicVisibility: true,
    status: 'submission-open',
    configVersion: 1,
    config: {
      fees: { entry: 0, registration: 0 },
      eligibility: { maxEntries: 1 },
      schedule: {
        submissionOpen: '2026-01-01T00:00:00.000Z',
        submissionClose: '2099-01-01T00:00:00.000Z'
      }
    }
  });
  records.set('_competitionVerificationChallenges/' + challengeId, {
    purpose: 'competition-entry',
    competitionId: 'contest',
    phase: 'submission',
    method: 'email',
    contact: 'visitor@example.com',
    sessionIdHash: CompetitionIdentity.sessionHash(sessionId),
    status: 'verified',
    verifiedAt: Date.now(),
    expiresAt: Date.now() + 60000
  });
  async function get(query) {
    let status = 200,
      body;
    const res = {
      status(code) {
        status = code;
        return this;
      },
      json(value) {
        body = value;
        return this;
      }
    };
    await Registration.handle(
      { path: '/api/registrations/' + formId, method: 'GET', query, get: () => '' },
      res,
      { db, origins: new Set(), competitionSecret: secret }
    );
    return { status, body };
  }
  const unverified = await get({});
  assert.equal(unverified.status, 403);
  assert.equal(JSON.stringify(unverified.body).includes('Question for entrants'), false);
  const verified = await get({ challengeId, sessionId });
  assert.equal(verified.status, 200);
  assert.equal(verified.body.form.fields[0].label, 'Question for entrants');
});
