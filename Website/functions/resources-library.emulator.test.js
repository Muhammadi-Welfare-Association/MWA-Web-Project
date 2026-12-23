const test = require('node:test'),
  assert = require('node:assert/strict'),
  { createHash, randomUUID } = require('node:crypto'),
  { initializeApp, deleteApp } = require('firebase-admin/app'),
  { getFirestore } = require('firebase-admin/firestore'),
  { PDFDocument, StandardFonts } = require('pdf-lib'),
  Library = require('./resources-library'),
  Documents = require('./mwa-ai-documents');
const options = { skip: !process.env.FIRESTORE_EMULATOR_HOST };
const SITE = 'https://refreshed.muhammadiwelfare.org.au';
async function pdf(lines) {
  const made = await PDFDocument.create(),
    font = await made.embedFont(StandardFonts.Helvetica),
    page = made.addPage([600, 800]);
  lines.forEach((line, i) => page.drawText(line, { x: 40, y: 740 - i * 40, size: 12, font }));
  return Buffer.from(await made.save());
}
async function setup(run) {
  const app = initializeApp({ projectId: 'demo-mwa-resources-' + Date.now() }, randomUUID()),
    db = getFirestore(app),
    files = new Map(),
    storage = {
      put: async (key, body) => void files.set(key, body),
      get: async (key) => files.get(key),
      remove: async (key) => void files.delete(key)
    },
    people = {};
  for (const [uid, email, modules] of [
    ['owner', 'admin@muhammadiwelfare.org.au', null],
    ['editor', 'editor@example.invalid', ['website-cms']],
    ['approver', 'approver@example.invalid', ['tools-automation']],
    ['other', 'other@example.invalid', ['niaz']]
  ]) {
    const token = {
      uid,
      email,
      email_verified: true,
      firebase: { sign_in_provider: 'google.com' }
    };
    await db.doc('users/' + uid).set({ role: 'admin', email });
    if (modules) await db.doc('adminAllowlist/' + email).set({ uid, modules });
    people[uid] = { uid, token };
  }
  const request = async (who, method, url, { body, headers = {}, raw } = {}) => {
    const address = new URL(url, SITE),
      all = Object.fromEntries(
        Object.entries({
          origin: SITE,
          ...(who && { authorization: 'Bearer ' + who }),
          ...headers
        }).map(([k, v]) => [k.toLowerCase(), v])
      ),
      out = { status: 200, headers: {} };
    const res = {
      set: (k, v) => ((out.headers[k] = v), res),
      status: (s) => ((out.status = s), res),
      type: () => res,
      json: (v) => ((out.body = v), res),
      send: (v) => ((out.body = v), res),
      end: () => res
    };
    await Library.handle(
      {
        method,
        path: address.pathname,
        query: Object.fromEntries(address.searchParams),
        body,
        rawBody: raw,
        get: (name) => all[name.toLowerCase()],
        is: (type) => (raw ? type === 'application/octet-stream' : type === 'application/json')
      },
      res,
      {
        db,
        origins: new Set([SITE]),
        storage: () => storage,
        getAuth: () => ({
          verifyIdToken: async (key) => people[key]?.token || Promise.reject(Error('bad token'))
        })
      }
    );
    return out;
  };
  const upload = (who, details, raw) =>
    request(who, 'POST', '/api/resources/admin/upload', {
      raw,
      headers: { 'X-Resource-Details': encodeURIComponent(JSON.stringify(details)) }
    });
  const act = (who, body) => request(who, 'POST', '/api/resources/admin', { body });
  const audits = async () => (await db.collection('auditLog').get()).docs.map((d) => d.data());
  try {
    await run({ db, files, storage, people, request, upload, act, audits });
  } finally {
    await db.terminate();
    await deleteApp(app);
  }
}
const about = (over) => ({
  title: 'Hall Rules',
  description: 'Rules for the hall.',
  category: 'Policies',
  date: '',
  featured: true,
  mayPublish: true,
  fileName: 'rules.pdf',
  ...over
});
test(
  'a document is added, replaced, approved, hidden and restored on one lasting link',
  options,
  () =>
    setup(async ({ db, files, request, upload, act, audits }) => {
      const first = await pdf(['1 Opening Hours', 'The hall opens at 9 am.']),
        second = await pdf(['1 Opening Hours', 'The hall opens at 10 am.']);
      let library = (await upload('editor', about(), first)).body;
      assert.deepEqual(library.access, { edit: true, approve: false });
      let [doc] = library.documents;
      assert.equal(doc.href, '/documents/hall-rules.pdf');
      assert.equal(doc.khadim, 'waiting');
      assert.equal(doc.featured, true);
      const open = () => request(null, 'GET', '/documents/hall-rules.pdf');
      let page = await open();
      assert.equal(page.headers['Content-Type'], 'application/pdf');
      assert.deepEqual(page.body, first);
      assert.equal(
        (
          await request(null, 'GET', '/documents/hall-rules.pdf', {
            headers: { 'If-None-Match': page.headers.ETag }
          })
        ).status,
        304
      );
      // Nothing private is in the public list, and Khadim has only the link.
      const list = (await request(null, 'GET', '/api/resources')).body.documents[0];
      assert.deepEqual(Object.keys(list).sort(), [
        'category',
        'date',
        'description',
        'featured',
        'href',
        'id',
        'pages',
        'size',
        'title'
      ]);
      assert.equal((await Library.forKhadim(db))[0].sections, null);
      // Reading and approving Khadim's text needs Tools & Automation access.
      const textUrl = '/api/resources/admin/text?id=' + doc.id;
      assert.equal((await request('editor', 'GET', textUrl)).status, 403);
      const text = (await request('approver', 'GET', textUrl)).body;
      assert.equal(text.text, '# 1 Opening Hours\nThe hall opens at 9 am.');
      const approve = (who, t = text) =>
        act(who, {
          action: 'text',
          approve: true,
          id: doc.id,
          revision: t.revision,
          version: t.version,
          text: t.text
        });
      assert.equal((await approve('editor')).status, 403);
      assert.equal((await approve('approver')).status, 200);
      let forKhadim = await Library.forKhadim(db);
      assert.deepEqual(forKhadim[0].sections, ['1 Opening Hours']);
      const answer = await Documents.answer(db, 'hall-rules', forKhadim);
      assert.equal(answer.answer, '[1 Opening Hours]\nThe hall opens at 9 am.');
      assert.equal(answer.links[0].href, '/documents/hall-rules.pdf');
      // Someone working from an old copy cannot overwrite a newer change.
      const stale = await upload(
        'editor',
        { id: doc.id, revision: doc.revision, mayPublish: true },
        second
      );
      assert.equal(stale.status, 409);
      assert.equal(files.size, 1, 'the refused file is not kept');
      [doc] = (await request('editor', 'GET', '/api/resources/admin')).body.documents;
      library = (
        await upload(
          'editor',
          { id: doc.id, revision: doc.revision, mayPublish: true, fileName: 'new.pdf' },
          second
        )
      ).body;
      [doc] = library.documents;
      assert.equal(doc.version, 2);
      assert.deepEqual((await open()).body, second);
      assert.equal(doc.khadim, 'waiting', 'Khadim stops until the new text is approved');
      // Even a question already under way cannot use the old wording.
      assert.match((await Documents.answer(db, 'hall-rules', forKhadim)).answer, /not available/);
      // The earlier file stays private to officers, and can be put back.
      const old = `/api/resources/admin/file?id=${doc.id}&version=1`;
      assert.equal((await request(null, 'GET', old)).status, 401);
      assert.equal((await request('other', 'GET', old)).status, 403);
      assert.deepEqual((await request('editor', 'GET', old)).body, first);
      const step = async (who, body) => {
        const done = await act(who, { id: doc.id, revision: doc.revision, ...body });
        assert.equal(done.status, 200, done.body.error);
        [doc] = done.body.documents;
      };
      await step('editor', { action: 'version', version: 1 });
      assert.deepEqual((await open()).body, first);
      await step('editor', { action: 'state', state: 'hidden' });
      assert.equal(doc.featured, false);
      assert.equal((await open()).status, 404);
      assert.deepEqual((await request(null, 'GET', '/api/resources')).body.documents, []);
      await step('editor', { action: 'state', state: 'removed' });
      await step('owner', { action: 'state', state: 'visible' });
      assert.equal((await open()).status, 200);
      const actions = (await audits()).map((a) => a.action);
      for (const wanted of [
        'resource.added',
        'resource.replaced',
        'khadim.document_approved',
        'resource.version_restored',
        'resource.hidden',
        'resource.removed',
        'resource.shown'
      ])
        assert(actions.includes(wanted), wanted);
    })
);
test('wrong people, places and files are refused', options, () =>
  setup(async ({ request, upload, files, act }) => {
    const good = await pdf(['Hello there']);
    assert.equal((await upload(null, about(), good)).status, 401);
    assert.equal((await upload('nobody', about(), good)).status, 401);
    assert.equal((await upload('other', about(), good)).status, 403);
    assert.equal((await upload('approver', about(), good)).status, 403);
    assert.equal((await request('other', 'GET', '/api/resources/admin')).status, 403);
    for (const [details, file, words] of [
      [about({ mayPublish: false }), good, /may publish/],
      [about({ title: '' }), good, /title/],
      [about({ category: 'Secret' }), good, /category/],
      [about({ date: '2026-02-31' }), good, /date/],
      [about(), Buffer.from('<html>not a pdf</html>'), /not a PDF/],
      [about(), Buffer.from('%PDF-1.7 broken'), /could not be opened/],
      [about(), Buffer.alloc(20 * 1024 * 1024 + 1), /20 MB/]
    ]) {
      const refused = await upload('editor', details, file);
      assert.equal(refused.status, 400);
      assert.match(refused.body.error, words);
    }
    const elsewhere = await request('editor', 'POST', '/api/resources/admin', {
      headers: { origin: 'https://evil.invalid' },
      body: {}
    });
    assert.equal(elsewhere.status, 403);
    assert.equal((await act('editor', { action: 'constructor' })).status, 400);
    assert.equal((await request(null, 'GET', '/documents/..%2Fsecret.pdf')).status, 404);
    assert.equal(files.size, 0);
  })
);
test('the home page takes four documents, and a repeated title gets its own link', options, () =>
  setup(async ({ upload, act }) => {
    const file = await pdf(['Words here']);
    let library;
    for (let i = 0; i < 5; i += 1) library = (await upload('editor', about(), file)).body;
    assert.equal(library.documents.filter((d) => d.featured).length, 4);
    assert.equal(new Set(library.documents.map((d) => d.href)).size, 5);
    const last = library.documents.find((d) => !d.featured),
      full = await act('editor', { action: 'details', ...last, featured: true });
    assert.match(full.body.error, /up to 4 documents/);
    const renamed = await act('editor', { action: 'details', ...last, title: 'New Name' });
    assert.equal(renamed.body.documents.find((d) => d.id === last.id).href, last.href);
  })
);
test(
  'MWA’s own four documents are copied only when they are exactly the files that were prepared',
  options,
  () =>
    setup(async ({ db, people, storage }) => {
      const file = await pdf(['1 Real Words', 'Something']),
        list = Library.starters(),
        kept = list.splice(0, list.length),
        sha256 = createHash('sha256').update(file).digest('hex');
      list.push({ ...kept[1], sha256 });
      const reply =
        (body, ok = true) =>
        async () => ({
          ok,
          arrayBuffer: async () => body.buffer.slice(body.byteOffset, body.byteOffset + body.length)
        });
      try {
        const add = (fetcher) => Library.addStarters(db, people.editor, storage, fetcher);
        await assert.rejects(add(reply(Buffer.from('other'))), /has changed/);
        await assert.rejects(add(reply(file, false)), /could not be copied/);
        await add(reply(file));
        await add(reply(file));
        const { documents } = await Library.adminView(db, people.editor);
        assert.equal(documents.length, 1);
        const text = await Library.textView(db, people.approver, documents[0].id);
        assert.equal(text.prepared, true);
        assert.match(text.text, /# Rules of entry and conduct/);
      } finally {
        list.splice(0, list.length, ...kept);
      }
    })
);
