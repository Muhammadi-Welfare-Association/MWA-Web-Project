'use strict';
const { randomUUID } = require('node:crypto');
const { resolveAdmin } = require('./moduleAccess');
const { OWNER_EMAIL } = require('./adminAccess');
const M = require('./competition-model');
const Public = require('./competition-public');
const Lifecycle = require('./competition-lifecycle');
const EntryReview = require('./competition-entry-review');
const JudgeSetup = require('./competition-judge-setup');
const JudgeRegistration = require('./competition-judge-registration');
const Assessments = require('./competition-assessments');
const Voting = require('./competition-voting');
const Results = require('./competition-results');
const Participant = require('./competition-participant');
const Deliverables = require('./competition-deliverables');
const PrizeClearance = require('./competition-prize-clearance');
const Certificates = require('./competition-certificates');
const Notifications = require('./competition-notifications');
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
async function handle(
  req,
  res,
  { db, getAuth, origins, attachmentStorage, verifyAppCheck, competitionSecret }
) {
  res.set('Cache-Control', 'no-store');
  res.set('X-Content-Type-Options', 'nosniff');
  try {
    if (!['GET', 'POST'].includes(req.method)) fault(405, 'Method not allowed.');
    if (req.method === 'POST' && (!origins.has(req.get('Origin')) || !req.is('application/json')))
      fault(403, 'Use the MWA website and JSON requests.');
    if (
      req.method === 'POST' &&
      Buffer.byteLength(JSON.stringify(req.body || {})) >
        (req.path.endsWith('/deliverables/upload') ? 21000000 : 250000)
    )
      fault(413, 'Competition request is too large.');
    const path = req.path.replace(/^\/api\/competitions/, '').replace(/\/$/, '') || '/';
    if (req.method === 'GET' && path === '/public') return res.json(await Public.list(db));
    const publicDetail = /^\/public\/([a-z0-9-]{1,100})$/.exec(path);
    if (req.method === 'GET' && publicDetail) {
      const item = await Public.get(db, publicDetail[1]);
      if (!item) fault(404, 'Competition not found.');
      return res.json({ competition: item });
    }
    if (path === '/certificate/verify' && req.method === 'GET')
      return res.json(await Certificates.verify(db, req.query.reference));
    if (path === '/certificate/check-name' && req.method === 'POST') {
      if (!verifyAppCheck) fault(503, 'Competition security check is unavailable.');
      await verifyAppCheck(req.get('X-Firebase-AppCheck'));
      return res.json(
        await Certificates.verifyName(
          db,
          req.body?.reference,
          req.body?.name,
          req.ip,
          competitionSecret
        )
      );
    }
    if (
      (path === '/mine' && req.method === 'GET') ||
      (['/mine/edit', '/mine/withdraw'].includes(path) && req.method === 'POST')
    ) {
      if (!verifyAppCheck) fault(503, 'Competition security check is unavailable.');
      await verifyAppCheck(req.get('X-Firebase-AppCheck'));
      const match = /^Bearer (.+)$/.exec(req.get('Authorization') || '');
      if (!match) fault(401, 'Sign in to see your entries.');
      let identity;
      try {
        identity = await getAuth().verifyIdToken(match[1], true);
      } catch {
        fault(401, 'Your sign-in expired. Verify your contact again.');
      }
      if (path === '/mine')
        return res.json(
          await Participant.mine(db, identity, docId(req.query.id), competitionSecret)
        );
      return res.json(
        await Participant.change(
          db,
          identity,
          docId(req.body?.id),
          req.body || {},
          path === '/mine/edit' ? 'edit' : 'withdraw'
        )
      );
    }
    if (path === '/results/public' && req.method === 'GET')
      return res.json(await Results.current(db, docId(req.query.id), true));
    if (path === '/ballot' && req.method === 'GET')
      return res.json(await Voting.list(db, docId(req.query.id)));
    if (path === '/ballot-image' && req.method === 'GET') {
      const bytes = await Voting.image(db, docId(req.query.id), req.query.entryId);
      res.set('Cache-Control', 'private, no-store');
      res.set('Content-Type', 'image/webp');
      return res.send(bytes);
    }
    if (path === '/vote' && req.method === 'POST') {
      if (!verifyAppCheck) fault(503, 'Voting security check is unavailable.');
      await verifyAppCheck(req.get('X-Firebase-AppCheck'));
      const match = /^Bearer (.+)$/.exec(req.get('Authorization') || '');
      if (!match) fault(401, 'Verify your email to vote.');
      let identity;
      try {
        identity = await getAuth().verifyIdToken(match[1], true);
      } catch {
        fault(401, 'Your sign-in expired. Verify your email again.');
      }
      return res.json(await Voting.cast(db, identity, docId(req.body?.id), req.body?.entryId));
    }
    if (['/deliverables/mine', '/deliverables/upload'].includes(path)) {
      if (!verifyAppCheck) fault(503, 'Competition security check is unavailable.');
      await verifyAppCheck(req.get('X-Firebase-AppCheck'));
      const match = /^Bearer (.+)$/.exec(req.get('Authorization') || '');
      if (!match) fault(401, 'Verify the winning entry contact.');
      let identity;
      try {
        identity = await getAuth().verifyIdToken(match[1], true);
      } catch {
        fault(401, 'Your sign-in expired. Verify your contact again.');
      }
      if (path === '/deliverables/mine' && req.method === 'GET')
        return res.json(
          await Deliverables.mine(db, identity, docId(req.query.id), req.query.entryId)
        );
      if (path === '/deliverables/upload' && req.method === 'POST')
        return res.json(
          await Deliverables.upload(
            db,
            identity,
            docId(req.body?.id),
            req.body?.entryId,
            req.body?.deliverableId,
            req.body?.file,
            attachmentStorage
          )
        );
      fault(405, 'Method not allowed.');
    }
    if (path === '/certificates/mine' && req.method === 'GET') {
      if (!verifyAppCheck) fault(503, 'Competition security check is unavailable.');
      await verifyAppCheck(req.get('X-Firebase-AppCheck'));
      const match = /^Bearer (.+)$/.exec(req.get('Authorization') || '');
      if (!match) fault(401, 'Verify the entry contact.');
      let identity;
      try {
        identity = await getAuth().verifyIdToken(match[1], true);
      } catch {
        fault(401, 'Your sign-in expired. Verify your contact again.');
      }
      return res.json(
        await Certificates.mine(
          db,
          identity,
          docId(req.query.id),
          docId(req.query.formId),
          req.query.entryId
        )
      );
    }
    if (path === '/judge-invitation' || path === '/judge-declaration') {
      const match = /^Bearer (.+)$/.exec(req.get('Authorization') || '');
      if (!match) fault(401, 'Sign in with the email that received the invitation.');
      let identity;
      try {
        identity = await getAuth().verifyIdToken(match[1], true);
      } catch {
        fault(401, 'Your session expired. Sign in again.');
      }
      if (path === '/judge-invitation' && req.method === 'GET')
        return res.json({
          invitation: await JudgeRegistration.invitation(db, identity, docId(req.query.id))
        });
      if (path === '/judge-declaration' && req.method === 'POST')
        return res.json({
          invitation: await JudgeRegistration.declare(
            db,
            identity,
            docId(req.body?.id),
            req.body || {}
          )
        });
      fault(405, 'Method not allowed.');
    }
    if (path === '/judge-work' || path === '/judge-score' || path === '/judge-image') {
      const match = /^Bearer (.+)$/.exec(req.get('Authorization') || '');
      if (!match) fault(401, 'Judge sign-in required.');
      let identity;
      try {
        identity = await getAuth().verifyIdToken(match[1], true);
      } catch {
        fault(401, 'Your session expired. Sign in again.');
      }
      if (path === '/judge-work' && req.method === 'GET')
        return res.json(await Assessments.list(db, identity, docId(req.query.id)));
      if (path === '/judge-score' && req.method === 'POST')
        return res.json(await Assessments.save(db, identity, docId(req.body?.id), req.body || {}));
      if (path === '/judge-image' && req.method === 'GET') {
        const bytes = await Assessments.image(db, identity, docId(req.query.id), req.query.entryId);
        res.set('Cache-Control', 'private, no-store');
        res.set('Content-Type', 'image/webp');
        return res.send(bytes);
      }
      fault(405, 'Method not allowed.');
    }
    const actor = await auth(req, getAuth, db),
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
          competitionPhase: d.data().competitionPhase || '',
          expiryDate: d.data().expiryDate,
          fields: d.data().fields || []
        })),
        more: forms.size > 100
      });
    }
    if (path === '/deliverables' && req.method === 'GET') {
      const id = docId(req.query.id),
        competition = await db.doc('competitions/' + id).get();
      if (!competition.exists || !canManage(actor, competition.data()))
        fault(404, 'Competition not found.');
      return res.json(await Deliverables.list(db, null, id, req.query.entryId));
    }
    if (path === '/deliverables/review' && req.method === 'POST')
      return res.json(
        await Deliverables.review(
          db,
          actor,
          docId(body.id),
          body.entryId,
          body.deliverableId,
          body,
          canManage
        )
      );
    if (path === '/deliverables/file' && req.method === 'GET') {
      const id = docId(req.query.id),
        bytes = await Deliverables.privateFile(
          db,
          actor,
          id,
          req.query.entryId,
          req.query.deliverableId,
          canManage,
          attachmentStorage
        );
      res.set('Cache-Control', 'private, no-store');
      res.set('Content-Type', 'application/octet-stream');
      res.set('Content-Disposition', 'attachment; filename="mwa-competition-deliverable"');
      return res.send(bytes);
    }
    if (path === '/prize-clearances' && req.method === 'GET')
      return res.json(
        await PrizeClearance.list(db, actor, docId(req.query.id), req.query.entryId, canManage)
      );
    if (path === '/prize-clearances/decide' && req.method === 'POST')
      return res.json(
        await PrizeClearance.record(
          db,
          actor,
          docId(body.id),
          body.entryId,
          body.prizeId,
          body,
          canManage
        )
      );
    if (path === '/notifications' && req.method === 'GET')
      return res.json(await Notifications.settings(db, actor, docId(req.query.id), canManage));
    if (path === '/notifications' && req.method === 'POST')
      return res.json(await Notifications.saveSettings(db, actor, docId(body.id), body, canManage));
    if (path === '/certificates' && req.method === 'GET')
      return res.json(
        await Certificates.list(
          db,
          actor,
          docId(req.query.id),
          docId(req.query.formId),
          req.query.entryId,
          canManage
        )
      );
    if (path === '/certificates/issue' && req.method === 'POST')
      return res.json(
        await Certificates.issue(
          db,
          actor,
          { ...body, competitionId: docId(body.competitionId) },
          canManage
        )
      );
    if (path === '/certificates/revoke' && req.method === 'POST')
      return res.json(
        await Certificates.revoke(
          db,
          actor,
          { ...body, competitionId: docId(body.competitionId) },
          canManage
        )
      );
    if (path === '/ballots' && req.method === 'GET') {
      const id = docId(req.query.id),
        competition = await db.doc('competitions/' + id).get();
      if (!competition.exists || !canManage(actor, competition.data()))
        fault(404, 'Competition not found.');
      return res.json(await Voting.reviewBallots(db, id, req.query.after || ''));
    }
    if (path === '/ballots/invalidate' && req.method === 'POST')
      return res.json(
        await Voting.invalidate(db, actor, docId(body.id), body.ballotId, body.reason, canManage)
      );
    if (path === '/results' && req.method === 'GET') {
      const id = docId(req.query.id),
        competition = await db.doc('competitions/' + id).get();
      if (!competition.exists || !canManage(actor, competition.data()))
        fault(404, 'Competition not found.');
      return res.json(await Results.current(db, id));
    }
    if (path === '/results/calculate' && req.method === 'POST')
      return res.json(
        await Results.savePreview(db, actor, docId(body.id), body.revision, canManage)
      );
    if (path === '/results/approve' && req.method === 'POST')
      return res.json(await Results.approve(db, actor, docId(body.id), body, OWNER_EMAIL));
    if (path === '/judges' && req.method === 'GET') {
      const id = docId(req.query.id),
        competition = await db.doc('competitions/' + id).get();
      if (!competition.exists || !canManage(actor, competition.data()))
        fault(404, 'Competition not found.');
      return res.json(await JudgeSetup.roster(db, id));
    }
    if (path === '/judge' && req.method === 'POST')
      return res.json(await JudgeSetup.setJudge(db, actor, docId(body.id), body, canManage));
    if (path === '/judging-packets' && req.method === 'GET') {
      const id = docId(req.query.id),
        competition = await db.doc('competitions/' + id).get();
      if (!competition.exists || !canManage(actor, competition.data()))
        fault(404, 'Competition not found.');
      return res.json(await JudgeSetup.packets(db, id));
    }
    if (path === '/judging-packet' && req.method === 'POST')
      return res.json(await JudgeSetup.savePacket(db, actor, docId(body.id), body, canManage));
    if (path === '/entries' && req.method === 'GET') {
      const id = docId(req.query.id),
        formId = docId(req.query.formId),
        competition = await db.doc('competitions/' + id).get();
      if (!competition.exists || !canManage(actor, competition.data()))
        fault(404, 'Competition not found.');
      return res.json(await EntryReview.list(db, id, formId, req.query.after || ''));
    }
    if (path === '/entries/export' && req.method === 'GET') {
      const id = docId(req.query.id),
        formId = docId(req.query.formId),
        competition = await db.doc('competitions/' + id).get();
      if (!competition.exists || !canManage(actor, competition.data()))
        fault(404, 'Competition not found.');
      res.set('Cache-Control', 'private, no-store');
      return res.json(await EntryReview.exportPage(db, id, formId, req.query.after || ''));
    }
    if (path === '/entry' && req.method === 'GET') {
      const id = docId(req.query.id),
        formId = docId(req.query.formId),
        competition = await db.doc('competitions/' + id).get();
      if (!competition.exists || !canManage(actor, competition.data()))
        fault(404, 'Competition not found.');
      return res.json({ entry: await EntryReview.detail(db, id, formId, req.query.entryId) });
    }
    if (path === '/entry-file' && req.method === 'GET') {
      const id = docId(req.query.id),
        formId = docId(req.query.formId),
        competition = await db.doc('competitions/' + id).get();
      if (!competition.exists || !canManage(actor, competition.data()))
        fault(404, 'Competition not found.');
      const bytes = await EntryReview.file(
        db,
        id,
        formId,
        req.query.entryId,
        req.query.fieldId,
        attachmentStorage
      );
      res.set('Cache-Control', 'private, no-store');
      res.set('Content-Type', 'application/octet-stream');
      res.set('Content-Disposition', 'attachment; filename="mwa-competition-entry-image"');
      return res.send(bytes);
    }
    if (path === '/entry-decision' && req.method === 'POST') {
      const id = docId(body.id),
        result = await EntryReview.decide(
          db,
          actor,
          {
            competitionId: id,
            formId: body.formId,
            id: body.entryId,
            status: body.status,
            reason: body.reason,
            revision: body.revision
          },
          canManage
        );
      return res.json(result);
    }
    if (path === '/entry-withdrawal' && req.method === 'POST') {
      const id = docId(body.id),
        result = await EntryReview.decideWithdrawal(
          db,
          actor,
          {
            competitionId: id,
            formId: body.formId,
            id: body.entryId,
            decision: body.decision,
            note: body.note,
            revision: body.revision
          },
          canManage
        );
      return res.json(result);
    }
    if (path === '/entry-attendance' && req.method === 'POST') {
      const id = docId(body.id),
        result = await EntryReview.attendance(
          db,
          actor,
          {
            competitionId: id,
            formId: body.formId,
            id: body.entryId,
            status: body.status,
            note: body.note,
            revision: body.revision
          },
          canManage
        );
      return res.json(result);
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
    if (path === '/publish' && req.method === 'POST') {
      if (actor.email !== OWNER_EMAIL)
        fault(403, 'Only the MWA Super Admin can publish a competition.');
      const id = docId(body.id),
        revision = body.revision;
      if (!Number.isSafeInteger(revision) || revision < 1 || body.confirmName === undefined)
        fault(400, 'Review and confirm the competition before publishing.');
      const result = await db.runTransaction(async (tx) => {
        const ref = db.doc('competitions/' + id),
          snap = await tx.get(ref);
        if (!snap.exists || !canManage(actor, snap.data())) fault(404, 'Competition not found.');
        const previous = snap.data();
        if (previous.status !== 'draft' || previous.revision !== revision)
          fault(409, 'This draft changed. Reload before publishing.');
        if (body.confirmName !== previous.config.name)
          fault(400, 'Type the exact competition name to confirm publication.');
        const linked = await tx.get(
          db.collection('registrationForms').where('competitionId', '==', id).limit(31)
        );
        if (linked.size > 30) fault(409, 'Too many linked forms. Contact the MWA administrator.');
        const status = Lifecycle.publishReadiness(
          previous.config,
          linked.docs.map((row) => row.data())
        );
        const stamp = now(),
          configVersion = 1,
          updated = {
            status,
            publicVisibility: true,
            configVersion,
            revision: revision + 1,
            publishedAt: stamp,
            updatedAt: stamp,
            updatedBy: actor.uid
          };
        tx.create(db.doc('competitionConfigs/' + id + '/versions/' + configVersion), {
          competitionId: id,
          version: configVersion,
          config: previous.config,
          recordedAt: stamp,
          recordedBy: actor.uid
        });
        tx.update(ref, updated);
        audit(db, tx, actor, 'competition.published', id, {
          status,
          configVersion,
          revision: updated.revision
        });
        return { id, ...previous, ...updated };
      });
      return res.json(result);
    }
    if (path === '/wording' && req.method === 'POST') {
      if (actor.email !== OWNER_EMAIL)
        fault(403, 'Only the MWA Super Admin can change published wording.');
      const id = docId(body.id),
        revision = body.revision;
      if (!Number.isSafeInteger(revision) || revision < 1 || body.confirmName === undefined)
        fault(400, 'Confirm the current competition name and revision.');
      const result = await db.runTransaction(async (tx) => {
        const ref = db.doc('competitions/' + id),
          snap = await tx.get(ref);
        if (!snap.exists || !canManage(actor, snap.data())) fault(404, 'Competition not found.');
        const previous = snap.data();
        if (
          previous.status === 'draft' ||
          previous.revision !== revision ||
          !previous.configVersion
        )
          fault(409, 'This published competition changed. Reload before saving.');
        if (body.confirmName !== previous.config.name)
          fault(400, 'Type the exact competition name to confirm.');
        const config = M.cleanConfig({
          ...previous.config,
          description: body.description,
          instructions: body.instructions,
          terms: body.terms
        });
        if (!config.description || !config.instructions || !config.terms)
          fault(400, 'Description, instructions and terms are required.');
        const stamp = now(),
          version = previous.configVersion + 1,
          updated = {
            config,
            configVersion: version,
            revision: revision + 1,
            updatedAt: stamp,
            updatedBy: actor.uid
          };
        tx.create(db.doc('competitionConfigs/' + id + '/versions/' + version), {
          competitionId: id,
          version,
          config,
          recordedAt: stamp,
          recordedBy: actor.uid
        });
        tx.update(ref, updated);
        audit(db, tx, actor, 'competition.public_wording_updated', id, {
          configVersion: version,
          revision: updated.revision
        });
        return { id, ...previous, ...updated };
      });
      return res.json(result);
    }
    if (path === '/advance' && req.method === 'POST') {
      if (actor.email !== OWNER_EMAIL)
        fault(403, 'Only the MWA Super Admin can advance the competition stage.');
      const id = docId(body.id),
        revision = body.revision;
      if (
        !Number.isSafeInteger(revision) ||
        revision < 1 ||
        typeof body.next !== 'string' ||
        typeof body.reason !== 'string' ||
        body.reason.length > 1000
      )
        fault(400, 'Choose a stage and provide the current revision.');
      const result = await db.runTransaction(async (tx) => {
        const ref = db.doc('competitions/' + id),
          snap = await tx.get(ref);
        if (!snap.exists || !canManage(actor, snap.data())) fault(404, 'Competition not found.');
        const previous = snap.data();
        if (
          previous.status === 'draft' ||
          !previous.configVersion ||
          previous.revision !== revision
        )
          fault(409, 'This competition changed. Reload before advancing.');
        const linked = await tx.get(
          db.collection('registrationForms').where('competitionId', '==', id).limit(31)
        );
        if (linked.size > 30) fault(409, 'Too many linked forms. Contact the MWA administrator.');
        const packets = await tx.get(
          db
            .collection('competitionJudgingPackets/' + id + '/entries')
            .where('approved', '==', true)
            .limit(1)
        );
        const scores = await tx.get(
          db
            .collection('competitionAssessments/' + id + '/scores')
            .where('final', '==', true)
            .limit(1)
        );
        let resultApproved = false;
        if (body.next === 'results-published') {
          const result = await tx.get(db.doc('competitionResults/' + id));
          resultApproved =
            result.exists &&
            !!result.data().approvedAt &&
            result.data().competitionRevision === previous.revision &&
            result.data().configVersion === previous.configVersion;
          if (!resultApproved)
            fault(409, 'Approve a current result calculation before publishing.');
        }
        const change = Lifecycle.advance(
          previous.config,
          previous.status,
          body.next,
          linked.docs.map((row) => row.data()),
          {
            reason: body.reason,
            approvedPackets: packets.size,
            finalScores: scores.size,
            approved: resultApproved
          }
        );
        const updated = {
          status: change.to,
          revision: revision + 1,
          updatedAt: now(),
          updatedBy: actor.uid
        };
        tx.update(ref, updated);
        audit(db, tx, actor, 'competition.stage_advanced', id, {
          from: change.from,
          to: change.to,
          reason: change.reason,
          configVersion: previous.configVersion,
          revision: updated.revision
        });
        return { id, ...previous, ...updated };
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
