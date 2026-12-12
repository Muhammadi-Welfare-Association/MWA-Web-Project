'use strict';
const { randomUUID } = require('node:crypto');
const { resolveAdmin } = require('./moduleAccess');
const { OWNER_EMAIL } = require('./adminAccess');
const M = require('./competition-model');
const now = () => new Date().toISOString();
function fault(status, message) {
  throw Object.assign(new Error(message), { status });
}
function docId(value) {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(value))
    fault(400, 'Choose a valid competition.');
  return value;
}
function audit(db, tx, actor, action, id, details = {}) {
  tx.create(db.collection('auditLog').doc(), {
    module: 'competitions',
    entityType: 'competition',
    entityId: id,
    action,
    userId: actor.uid,
    userEmail: actor.email,
    timestamp: now(),
    ...details
  });
}
function canManage(actor, record) {
  return actor.email === OWNER_EMAIL || record.adminUids?.includes(actor.uid) === true;
}
async function auth(req, getAuth, db) {
  const match = /^Bearer (.+)$/.exec(req.get('Authorization') || '');
  if (!match) fault(401, 'Admin sign-in required.');
  let token;
  try {
    token = await getAuth().verifyIdToken(match[1], true);
  } catch {
    fault(401, 'Your session expired. Sign in again.');
  }
  const actor = await resolveAdmin(db, token.uid, token, 'competitions');
  if (!actor) fault(403, 'Competition Management access is not assigned.');
  return actor;
}
async function handle(req, res, { db, getAuth, origins }) {
  res.set('Cache-Control', 'no-store');
  res.set('X-Content-Type-Options', 'nosniff');
  try {
    if (!['GET', 'POST'].includes(req.method)) fault(405, 'Method not allowed.');
    if (req.method === 'POST' && (!origins.has(req.get('Origin')) || !req.is('application/json')))
      fault(403, 'Use the MWA website and JSON requests.');
    if (req.method === 'POST' && Buffer.byteLength(JSON.stringify(req.body || {})) > 250000)
      fault(413, 'Competition configuration is too large.');
    const actor = await auth(req, getAuth, db),
      path = req.path.replace(/^\/api\/competitions/, '').replace(/\/$/, '') || '/',
      body = req.body || {};
    if (path === '/' && req.method === 'GET') {
      const collection = db.collection('competitions'),
        query =
          actor.email === OWNER_EMAIL
            ? collection
            : collection.where('adminUids', 'array-contains', actor.uid);
      const snap = await query.orderBy('updatedAt', 'desc').limit(101).get();
      return res.json({
        items: snap.docs.slice(0, 100).map((d) => ({
          id: d.id,
          name: d.data().config.name,
          type: d.data().config.type,
          status: d.data().status,
          revision: d.data().revision,
          updatedAt: d.data().updatedAt,
          slug: d.data().slug
        })),
        next: snap.size > 100 ? snap.docs[99].id : null
      });
    }
    if (path === '/forms' && req.method === 'GET') {
      const id = docId(req.query.id),
        competition = await db.doc('competitions/' + id).get();
      if (!competition.exists || !canManage(actor, competition.data()))
        fault(404, 'Competition not found.');
      const forms = await db
        .collection('registrationForms')
        .where('competitionId', '==', id)
        .limit(101)
        .get();
      return res.json({
        items: forms.docs.slice(0, 100).map((d) => ({
          id: d.id,
          title: d.data().title,
          published: d.data().published,
          expiryDate: d.data().expiryDate
        })),
        more: forms.size > 100
      });
    }
    if (path === '/detail' && req.method === 'GET') {
      const snap = await db.doc('competitions/' + docId(req.query.id)).get();
      if (!snap.exists || !canManage(actor, snap.data())) fault(404, 'Competition not found.');
      return res.json({ id: snap.id, ...snap.data() });
    }
    if (path === '/templates' && req.method === 'GET') {
      const collection = db.collection('competitionTemplates'),
        query =
          actor.email === OWNER_EMAIL ? collection : collection.where('createdBy', '==', actor.uid);
      const snap = await query.orderBy('updatedAt', 'desc').limit(101).get();
      return res.json({
        items: snap.docs.slice(0, 100).map((d) => ({ id: d.id, ...d.data() })),
        next: snap.size > 100 ? snap.docs[99].id : null
      });
    }
    if (path === '/create' && req.method === 'POST') {
      const config = M.cleanConfig(body.config),
        id = randomUUID(),
        stamp = now(),
        ref = db.doc('competitions/' + id);
      const record = {
        config,
        slug: M.slug(config.name) + '-' + id.slice(0, 8),
        status: 'draft',
        revision: 1,
        configVersion: 0,
        publicVisibility: false,
        adminUids: [actor.uid],
        createdAt: stamp,
        updatedAt: stamp,
        createdBy: actor.uid,
        updatedBy: actor.uid
      };
      await db.runTransaction(async (tx) => {
        tx.create(ref, record);
        audit(db, tx, actor, 'competition.created', id, { note: 'Unpublished draft created.' });
      });
      return res.status(201).json({ id, ...record });
    }
    if (path === '/save' && req.method === 'POST') {
      const id = docId(body.id),
        config = M.cleanConfig(body.config),
        revision = body.revision;
      if (!Number.isSafeInteger(revision) || revision < 1) fault(400, 'Current revision required.');
      const result = await db.runTransaction(async (tx) => {
        const ref = db.doc('competitions/' + id),
          snap = await tx.get(ref);
        if (!snap.exists || !canManage(actor, snap.data())) fault(404, 'Competition not found.');
        const old = snap.data();
        if (old.status !== 'draft')
          fault(409, 'Published competitions require a new configuration version.');
        if (old.revision !== revision)
          fault(409, 'This competition changed. Reload before saving.');
        const updated = { config, revision: revision + 1, updatedAt: now(), updatedBy: actor.uid };
        tx.update(ref, updated);
        audit(db, tx, actor, 'competition.draft_saved', id, { revision: updated.revision });
        return { id, ...old, ...updated };
      });
      return res.json(result);
    }
    if (path === '/duplicate' && req.method === 'POST') {
      const source = await db.doc('competitions/' + docId(body.id)).get();
      if (!source.exists || !canManage(actor, source.data())) fault(404, 'Competition not found.');
      const config = M.cleanConfig({
          ...source.data().config,
          name: (source.data().config.name + ' — Copy').slice(0, 180)
        }),
        id = randomUUID(),
        stamp = now();
      const record = {
        config,
        slug: M.slug(config.name) + '-' + id.slice(0, 8),
        status: 'draft',
        revision: 1,
        configVersion: 0,
        publicVisibility: false,
        adminUids: [actor.uid],
        createdAt: stamp,
        updatedAt: stamp,
        createdBy: actor.uid,
        updatedBy: actor.uid,
        duplicatedFrom: source.id
      };
      await db.runTransaction(async (tx) => {
        tx.create(db.doc('competitions/' + id), record);
        audit(db, tx, actor, 'competition.duplicated', id, { sourceId: source.id });
      });
      return res.status(201).json({ id, ...record });
    }
    if (path === '/template' && req.method === 'POST') {
      const source = await db.doc('competitions/' + docId(body.id)).get();
      if (!source.exists || !canManage(actor, source.data())) fault(404, 'Competition not found.');
      const id = randomUUID(),
        stamp = now(),
        config = M.cleanConfig(source.data().config);
      await db.runTransaction(async (tx) => {
        tx.create(db.doc('competitionTemplates/' + id), {
          name: config.name,
          type: config.type,
          config,
          sourceId: source.id,
          createdAt: stamp,
          updatedAt: stamp,
          createdBy: actor.uid
        });
        audit(db, tx, actor, 'competition.template_saved', source.id, { templateId: id });
      });
      return res.status(201).json({ id });
    }
    fault(404, 'Competition action not found.');
  } catch (error) {
    return res.status(error.status || 503).json({
      error: error.status ? error.message : 'Competition data is temporarily unavailable.'
    });
  }
}
module.exports = { handle };
