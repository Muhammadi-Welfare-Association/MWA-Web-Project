'use strict';
// Resources Library (#411): public documents that Website CMS editors keep up to date and, once a
// Tools & Automation officer has approved the wording, MWA Khadim may answer from.
const { randomUUID, createHash } = require('node:crypto');
const { resolveAdmin } = require('./moduleAccess');
const Text = require('./resource-text');
const DOCS = 'resourceLibrary',
  TEXTS = 'resourceLibraryTexts';
const MAX_BYTES = 20 * 1024 * 1024,
  MAX_DOCUMENTS = 100,
  MAX_FEATURED = 4,
  MAX_VERSIONS = 20,
  MAX_KHADIM_CHARS = 150000,
  DAILY_UPLOADS = 50;
const CATEGORIES = ['Governance', 'Policies', 'Forms', 'Religious', 'Education', 'Youth', 'Other'];
const EDIT = 'website-cms',
  APPROVE = 'tools-automation';
const fail = (status, message) => {
  throw Object.assign(Error(message), { status });
};
const oneLine = (value) =>
  String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim();
const slugOf = (title) =>
  oneLine(title)
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
    .replace(/-$/, '') || 'document';
const SLUG = /^[a-z0-9-]{1,70}$/,
  ID = /^[a-f0-9-]{36}$/;
const href = (doc) => `/documents/${doc.slug}.pdf`;

function details(input) {
  const title = oneLine(input?.title),
    description = oneLine(input?.description),
    date = oneLine(input?.date);
  if (title.length < 3 || title.length > 120)
    fail(400, 'Give the document a title of 3 to 120 characters.');
  if (!description || description.length > 300)
    fail(400, 'Write a short description of up to 300 characters.');
  if (!CATEGORIES.includes(input.category)) fail(400, 'Choose a category.');
  if (
    date &&
    (!/^\d{4}-\d{2}-\d{2}$/.test(date) ||
      new Date(date + 'T00:00:00Z').toISOString().slice(0, 10) !== date)
  )
    fail(400, 'Enter a valid document date, or leave it empty.');
  return { title, description, category: input.category, date };
}
function pdf(bytes) {
  if (!Buffer.isBuffer(bytes) || !bytes.length) fail(400, 'Choose a PDF file.');
  if (bytes.length > MAX_BYTES) fail(400, 'Choose a PDF of 20 MB or less.');
  if (!bytes.subarray(0, 1024).includes('%PDF-'))
    fail(400, 'This file is not a PDF. Save it as a PDF first.');
  return bytes;
}
const khadimReads = (doc) =>
  doc.state === 'visible' && !!doc.khadim && doc.khadim.version === doc.current.version;
const publicView = (doc) => ({
  id: doc.id,
  title: doc.title,
  description: doc.description,
  category: doc.category,
  date: doc.date || '',
  featured: doc.featured === true,
  href: href(doc),
  size: doc.current.size,
  pages: doc.current.pages
});
const byTitle = (a, b) => a.title.localeCompare(b.title);
async function all(db) {
  const found = await db
    .collection(DOCS)
    .limit(MAX_DOCUMENTS + 1)
    .get();
  return found.docs.map((d) => ({ ...d.data(), id: d.id }));
}
const visible = async (db) => (await all(db)).filter((d) => d.state === 'visible').sort(byTitle);

/* ---- What MWA Khadim may use ---- */
async function forKhadim(db) {
  try {
    return (await visible(db)).map((doc) => ({
      id: doc.id,
      slug: doc.slug,
      title: doc.title,
      description: doc.description,
      href: href(doc),
      version: doc.current.version,
      sections: khadimReads(doc) ? doc.khadim.sections : null
    }));
  } catch {
    return [];
  }
}
/** The approved wording of one document, or null if it was replaced, hidden or stopped meanwhile. */
async function approvedText(db, id) {
  const snap = await db.doc(`${DOCS}/${id}`).get();
  if (!snap.exists || !khadimReads(snap.data())) return null;
  const doc = snap.data(),
    text = await db.doc(`${TEXTS}/${id}-v${doc.current.version}`).get();
  return text.exists && text.data().approved ? Text.sections(text.data().approved) : null;
}

/* ---- Changes by officers ---- */
async function actorFor(db, getAuth, req) {
  const bearer = /^Bearer (.+)$/.exec(req.get('Authorization') || '');
  if (!bearer) fail(401, 'Admin sign-in required.');
  let token;
  try {
    token = await getAuth().verifyIdToken(bearer[1], true);
  } catch {
    fail(401, 'Sign in again.');
  }
  return { uid: token.uid, token };
}
async function allowed(db, actor, needed, tx) {
  const reader = tx ? { doc: (path) => ({ get: () => tx.get(db.doc(path)) }) } : db,
    found = await resolveAdmin(reader, actor.uid, actor.token),
    modules = found?.modules || [];
  if (!needed.some((id) => modules.includes(id)))
    fail(403, 'Your account does not have access to this part of the Resources Library.');
  return { edit: modules.includes(EDIT), approve: modules.includes(APPROVE) };
}
const audit = (tx, db, actor, module, action, doc, note, at) =>
  tx.create(db.collection('auditLog').doc(), {
    module,
    entityType: 'resource',
    entityId: doc.id,
    action,
    userId: actor.uid,
    userEmail: actor.token?.email || null,
    note,
    timestamp: at
  });
async function adminView(db, actor) {
  const access = await allowed(db, actor, [EDIT, APPROVE]);
  const documents = (await all(db)).sort(byTitle).map((doc) => ({
    ...publicView(doc),
    state: doc.state,
    revision: doc.revision,
    version: doc.current.version,
    fileName: doc.current.fileName,
    updatedAt: doc.updatedAt,
    hasText: doc.current.hasText === true,
    khadim: khadimReads(doc) ? 'answers' : doc.current.hasText ? 'waiting' : 'link',
    approvedAt: khadimReads(doc) ? doc.khadim.approvedAt : null,
    versions: doc.versions
      .filter((v) => v.version !== doc.current.version)
      .map(({ version, fileName, uploadedAt, size }) => ({ version, fileName, uploadedAt, size }))
      .reverse()
  }));
  return {
    access,
    documents,
    categories: CATEGORIES,
    limits: { bytes: MAX_BYTES, featured: MAX_FEATURED, khadim: MAX_KHADIM_CHARS },
    starters: starters().map(({ title }) => title)
  };
}
let starterList;
/** The four documents MWA already publishes, with wording prepared for approval. */
function starters() {
  if (!starterList) starterList = require('./resource-starters/index.json');
  return starterList;
}
const preparedText = (sha) => {
  const found = starters().find((s) => s.sha256 === sha);
  return found
    ? require('node:fs').readFileSync(
        require('node:path').join(__dirname, 'resource-starters', found.text),
        'utf8'
      )
    : '';
};
async function takeUploadTurn(db, uid, at) {
  const day = at.slice(0, 10),
    ref = db.doc(`_resourceUploadLimits/${uid}`);
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref),
      used = snap.exists && snap.data().day === day ? snap.data().count : 0;
    if (used >= DAILY_UPLOADS)
      fail(429, 'The daily upload limit has been reached. Try again tomorrow.');
    tx.set(ref, { day, count: used + 1 });
  });
}
/** Adds a document, or a new version of one when input.id is given. The web link never changes. */
async function upload(db, actor, input, bytes, storage, now = Date.now()) {
  await allowed(db, actor, [EDIT]);
  if (input?.mayPublish !== true) fail(400, 'Confirm that MWA may publish this document.');
  const replacing = input.id !== undefined;
  if (replacing && (!ID.test(input.id) || !Number.isSafeInteger(input.revision)))
    fail(400, 'Reload the Resources Library and try again.');
  const about = replacing ? null : details(input);
  pdf(bytes);
  const at = new Date(now).toISOString();
  await takeUploadTurn(db, actor.uid, at);
  const read = await Text.readPdf(bytes),
    sha256 = createHash('sha256').update(bytes).digest('hex'),
    draft = preparedText(sha256) || (read.text ? Text.markHeadings(read.text) : ''),
    id = replacing ? input.id : randomUUID(),
    key = `resources/${id}/${randomUUID()}.pdf`,
    ref = db.doc(`${DOCS}/${id}`);
  await storage.put(key, bytes);
  try {
    await db.runTransaction(async (tx) => {
      await allowed(db, actor, [EDIT], tx);
      const snap = await tx.get(ref),
        before = snap.exists ? { ...snap.data(), id } : null;
      if (replacing && !before) fail(404, 'This document was not found.');
      if (replacing && before.revision !== input.revision)
        fail(409, 'This document was changed by someone else. Reload and try again.');
      let base = before;
      if (!replacing) {
        const others = await tx.get(db.collection(DOCS).limit(MAX_DOCUMENTS));
        if (others.size >= MAX_DOCUMENTS)
          fail(400, `The library holds up to ${MAX_DOCUMENTS} documents.`);
        const taken = new Set(others.docs.map((d) => d.data().slug)),
          slug = slugOf(about.title);
        let unique = slug;
        for (let n = 2; taken.has(unique); n += 1) unique = `${slug}-${n}`;
        const featured = others.docs.filter(
          (d) => d.data().featured && d.data().state === 'visible'
        ).length;
        base = {
          ...about,
          slug: unique,
          state: 'visible',
          featured: input.featured === true && featured < MAX_FEATURED,
          versions: [],
          revision: 0,
          createdAt: at
        };
      }
      const version = Math.max(0, ...base.versions.map((v) => v.version)) + 1;
      if (base.versions.length >= MAX_VERSIONS)
        fail(400, `This document has ${MAX_VERSIONS} versions. Add it as a new document instead.`);
      const file = {
        version,
        key,
        sha256,
        size: bytes.length,
        pages: read.pages,
        fileName: oneLine(input.fileName).slice(0, 120) || 'document.pdf',
        hasText: !!draft,
        uploadedAt: at,
        uploadedBy: actor.uid
      };
      const { id: _, ...stored } = base;
      tx.set(ref, {
        ...stored,
        current: file,
        versions: [...base.versions, file],
        khadim: null,
        revision: base.revision + 1,
        updatedAt: at,
        updatedBy: actor.uid
      });
      if (draft)
        tx.set(db.doc(`${TEXTS}/${id}-v${version}`), {
          draft,
          approved: '',
          cut: read.truncated === true,
          prepared: !!preparedText(sha256),
          revision: 1,
          updatedAt: at
        });
      audit(
        tx,
        db,
        actor,
        EDIT,
        replacing ? 'resource.replaced' : 'resource.added',
        { id },
        `${replacing ? 'Replaced' : 'Added'} "${base.title}" (${file.fileName}, version ${version}); confirmed MWA may publish it`,
        at
      );
    });
  } catch (error) {
    await storage.remove(key).catch(() => {});
    throw error;
  }
  return id;
}
/** Every change to a stored document goes through one checked, recorded step. */
async function change(db, actor, input, needed, apply, now = Date.now()) {
  if (!ID.test(input?.id || '') || !Number.isSafeInteger(input.revision))
    fail(400, 'Reload the Resources Library and try again.');
  await db.runTransaction(async (tx) => {
    await allowed(db, actor, [needed], tx);
    const ref = db.doc(`${DOCS}/${input.id}`),
      snap = await tx.get(ref);
    if (!snap.exists) fail(404, 'This document was not found.');
    const before = snap.data();
    if (before.revision !== input.revision)
      fail(409, 'This document was changed by someone else. Reload and try again.');
    const at = new Date(now).toISOString(),
      { set, write, action, note } = await apply(before, tx, at);
    write?.();
    tx.update(ref, { ...set, revision: before.revision + 1, updatedAt: at, updatedBy: actor.uid });
    audit(tx, db, actor, needed, action, { id: input.id }, note, at);
  });
}
const STATES = {
  visible: ['shown', 'Showed'],
  hidden: ['hidden', 'Hid'],
  removed: ['removed', 'Removed']
};
const ACTIONS = {
  details: (db, actor, input) => {
    const about = details(input);
    return change(db, actor, input, EDIT, async (doc, tx) => {
      const featured = input.featured === true;
      if (featured && !doc.featured) {
        const others = await tx.get(db.collection(DOCS).limit(MAX_DOCUMENTS));
        if (
          others.docs.filter(
            (d) => d.id !== input.id && d.data().featured && d.data().state === 'visible'
          ).length >= MAX_FEATURED
        )
          fail(400, `The home page shows up to ${MAX_FEATURED} documents. Take one off first.`);
      }
      return {
        set: { ...about, featured },
        action: 'resource.edited',
        note: `Edited the details of "${about.title}"`
      };
    });
  },
  state: (db, actor, input) => {
    if (!Object.hasOwn(STATES, input.state)) fail(400, 'Choose a valid change.');
    return change(db, actor, input, EDIT, (doc) => ({
      // A document that leaves the website also gives up its place on the home page.
      set: { state: input.state, ...(input.state !== 'visible' && { featured: false }) },
      action: 'resource.' + STATES[input.state][0],
      note: `${STATES[input.state][1]} "${doc.title}"`
    }));
  },
  version: (db, actor, input) =>
    change(db, actor, input, EDIT, (doc) => {
      const file = doc.versions.find((v) => v.version === input.version);
      if (!file || file.version === doc.current.version) fail(400, 'Choose an earlier version.');
      return {
        // Khadim's approval belonged to the file that has just been taken down.
        set: { current: file, khadim: null },
        action: 'resource.version_restored',
        note: `Went back to version ${file.version} of "${doc.title}"`
      };
    }),
  text: (db, actor, input) => {
    const text = typeof input.text === 'string' ? input.text.replace(/\r\n?/g, '\n').trim() : '';
    if (!text) fail(400, 'The text is empty.');
    if (Buffer.byteLength(text) > 900000) fail(400, 'This text is too long to save.');
    return change(db, actor, input, APPROVE, async (doc, tx, at) => {
      if (input.version !== doc.current.version)
        fail(409, 'This document has been replaced. Reload to see the new text.');
      const sections = Text.sections(text);
      if (input.approve === true) {
        if (!sections.length) fail(400, 'The text is empty.');
        if (text.length > MAX_KHADIM_CHARS)
          fail(
            400,
            'This document is too long for Khadim to answer from. He will offer the link instead.'
          );
      }
      return {
        write: () =>
          tx.set(
            db.doc(`${TEXTS}/${input.id}-v${doc.current.version}`),
            {
              draft: text,
              approved: input.approve === true ? text : '',
              updatedAt: at,
              updatedBy: actor.uid
            },
            { merge: true }
          ),
        set: {
          current: { ...doc.current, hasText: true },
          khadim:
            input.approve === true
              ? {
                  version: doc.current.version,
                  approvedAt: at,
                  approvedBy: actor.uid,
                  sections: sections.map((s) => s.title).slice(0, 200)
                }
              : null
        },
        action: input.approve === true ? 'khadim.document_approved' : 'khadim.document_saved',
        note:
          input.approve === true
            ? `Approved the text of "${doc.title}" for MWA Khadim`
            : `Saved the text of "${doc.title}" without approving it; Khadim offers the link only`
      };
    });
  },
  stop: (db, actor, input) =>
    change(db, actor, input, APPROVE, (doc, tx) => ({
      write: () =>
        tx.set(
          db.doc(`${TEXTS}/${input.id}-v${doc.current.version}`),
          { approved: '' },
          { merge: true }
        ),
      set: { khadim: null },
      action: 'khadim.document_stopped',
      note: `Khadim no longer answers from "${doc.title}"`
    }))
};
async function textView(db, actor, id) {
  await allowed(db, actor, [APPROVE]);
  if (!ID.test(id || '')) fail(400, 'Choose a document.');
  const doc = await db.doc(`${DOCS}/${id}`).get();
  if (!doc.exists) fail(404, 'This document was not found.');
  const { current, revision, title } = doc.data(),
    text = await db.doc(`${TEXTS}/${id}-v${current.version}`).get();
  return {
    id,
    title,
    revision,
    version: current.version,
    text: text.exists ? text.data().approved || text.data().draft : '',
    cut: text.exists && text.data().cut === true,
    prepared: text.exists && text.data().prepared === true
  };
}
/** Copies the documents MWA already publishes into the library, from MWA's own website only. */
async function addStarters(db, actor, storage, fetcher = fetch) {
  await allowed(db, actor, [EDIT]);
  const have = new Set((await all(db)).flatMap((d) => d.versions.map((v) => v.sha256)));
  for (const { url, sha256, text: _, ...about } of starters()) {
    if (have.has(sha256)) continue;
    let bytes;
    try {
      const response = await fetcher(url, {
        signal: AbortSignal.timeout(20000),
        redirect: 'error'
      });
      if (!response.ok) throw Error();
      bytes = Buffer.from(await response.arrayBuffer());
    } catch {
      fail(
        502,
        `"${about.title}" could not be copied from the current MWA website. Add it with Add a document.`
      );
    }
    if (createHash('sha256').update(bytes).digest('hex') !== sha256)
      fail(
        502,
        `"${about.title}" has changed on the current MWA website. Add it with Add a document.`
      );
    await upload(
      db,
      actor,
      {
        ...about,
        featured: true,
        mayPublish: true,
        fileName: decodeURIComponent(url.split('/').pop())
      },
      bytes,
      storage
    );
  }
}

/* ---- Web requests ---- */
async function sendFile(req, res, file, name, storage, cache) {
  const etag = `"${file.sha256}"`;
  res.set('Cache-Control', cache);
  res.set('ETag', etag);
  if (req.get('If-None-Match') === etag) return res.status(304).end();
  res.set('Content-Type', 'application/pdf');
  res.set('Content-Disposition', `inline; filename="${name}.pdf"`);
  if (req.method === 'HEAD') return res.status(200).end();
  return res.status(200).send(await storage.get(file.key));
}
async function handle(req, res, { db, getAuth, origins, storage }) {
  res.set('Cache-Control', 'no-store');
  res.set('X-Content-Type-Options', 'nosniff');
  const path = req.path.replace(/\/$/, ''),
    reading = ['GET', 'HEAD'].includes(req.method);
  try {
    const wanted = /^\/documents\/([^/]+)\.pdf$/.exec(path);
    if (wanted && reading) {
      const found = SLUG.test(wanted[1])
        ? await db.collection(DOCS).where('slug', '==', wanted[1]).limit(1).get()
        : { empty: true };
      const doc = found.empty ? null : found.docs[0].data();
      if (doc?.state !== 'visible')
        return res
          .status(404)
          .type('text/plain')
          .send(
            'This document is not available. Please see muhammadiwelfare.org.au or contact MWA.'
          );
      return await sendFile(req, res, doc.current, doc.slug, storage(), 'public, max-age=300');
    }
    if (path === '/api/resources' && reading) {
      const documents = (await visible(db)).map(publicView);
      res.set('Cache-Control', 'public, max-age=60');
      return res.json({ documents, categories: CATEGORIES });
    }
    if (!path.startsWith('/api/resources/admin')) fail(404, 'Not found.');
    if (!['GET', 'POST'].includes(req.method)) fail(405, 'Method not allowed.');
    if (req.method === 'POST' && !origins.has(req.get('Origin'))) fail(403, 'Use the MWA website.');
    const actor = await actorFor(db, getAuth, req);
    if (req.method === 'GET') {
      if (path === '/api/resources/admin') return res.json(await adminView(db, actor));
      if (path === '/api/resources/admin/text')
        return res.json(await textView(db, actor, req.query.id));
      if (path === '/api/resources/admin/file') {
        await allowed(db, actor, [EDIT, APPROVE]);
        const snap = ID.test(req.query.id || '')
            ? await db.doc(`${DOCS}/${req.query.id}`).get()
            : null,
          file =
            snap?.exists &&
            snap.data().versions.find((v) => v.version === Number(req.query.version));
        if (!file) fail(404, 'This version was not found.');
        return await sendFile(req, res, file, snap.data().slug, storage(), 'private, no-store');
      }
      fail(404, 'Not found.');
    }
    if (path === '/api/resources/admin/upload') {
      let input;
      try {
        input = JSON.parse(decodeURIComponent(req.get('X-Resource-Details') || ''));
      } catch {
        fail(400, 'Reload the page and try again.');
      }
      if (!req.is('application/octet-stream')) fail(415, 'Send the PDF as a file.');
      await upload(
        db,
        actor,
        input,
        Buffer.isBuffer(req.rawBody) ? req.rawBody : req.body,
        storage()
      );
      return res.json(await adminView(db, actor));
    }
    if (path !== '/api/resources/admin') fail(404, 'Not found.');
    if (!req.is('application/json')) fail(415, 'Use a JSON request.');
    const input = req.body || {};
    if (input.action === 'starters') await addStarters(db, actor, storage());
    else if (Object.hasOwn(ACTIONS, input.action)) await ACTIONS[input.action](db, actor, input);
    else fail(400, 'Choose a valid change.');
    return res.json(await adminView(db, actor));
  } catch (error) {
    if (!error.status)
      console.error('Resources Library request failed:', error.name, error.code || '');
    res.set('Cache-Control', 'no-store');
    return res
      .status(error.status || 503)
      .json({
        error: error.status ? error.message : 'The Resources Library is temporarily unavailable.'
      });
  }
}
module.exports = {
  DOCS,
  TEXTS,
  CATEGORIES,
  MAX_BYTES,
  MAX_FEATURED,
  MAX_KHADIM_CHARS,
  slugOf,
  details,
  upload,
  ACTIONS,
  adminView,
  textView,
  addStarters,
  starters,
  forKhadim,
  approvedText,
  handle
};
