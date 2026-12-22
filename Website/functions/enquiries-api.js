const { resolveAdmin } = require('./moduleAccess');
const { randomBytes } = require('node:crypto');
const C = require('./enquiries-core');
const { requireAppCheck } = require('./app-check-gate');
const G = require('./enquiries-gmail');
const { extractClientIp } = require('./clientIp');
const now = () => new Date().toISOString();
async function adminFor(req, db, getAuth) {
  const match = /^Bearer (.+)$/.exec(req.get('Authorization') || '');
  if (!match) throw C.fault(401, 'Sign in with an approved Admin Team account.');
  let token;
  try {
    token = await getAuth().verifyIdToken(match[1], true);
  } catch {
    throw C.fault(401, 'Your session expired. Please sign in again.');
  }
  const actor = await resolveAdmin(db, token.uid, token, 'enquiries');
  if (!actor)
    throw C.fault(403, 'Contact & Enquiries access has not been assigned to your account.');
  return actor;
}

async function submit(db, input, ip) {
  const consent = require('./membership-consent').capture(input),
    clean = C.submission(input),
    id = C.hash('submission:' + clean.key).slice(0, 32),
    ref = db.doc('enquiries/' + id),
    timestamp = now(),
    bucket = Math.floor(Date.now() / 900000),
    limitRef = db.doc('_enquiryRateLimits/' + C.hash(ip + ':' + bucket)),
    reference = 'MWA-' + id.slice(0, 10).toUpperCase();
  await db.runTransaction(async (tx) => {
    const [existing, limit] = await Promise.all([tx.get(ref), tx.get(limitRef)]);
    if (existing.exists) {
      if (existing.data().submissionHash !== C.hash(JSON.stringify(clean)))
        throw C.fault(409, 'Reload the form before sending a different enquiry.');
      return;
    }
    if ((limit.data()?.count || 0) >= 5)
      throw C.fault(
        429,
        'Too many enquiries were submitted recently. Please try again later or email MWA.'
      );
    const thread = {
      reference,
      name: clean.name,
      email: clean.email,
      topic: clean.topic,
      subject: `MWA enquiry ${reference} — ${clean.topic}`,
      status: 'new',
      version: 1,
      createdAt: timestamp,
      updatedAt: timestamp,
      lastIncomingAt: timestamp,
      lastMessagePreview: clean.body.slice(0, 180),
      assignee: null,
      submissionHash: C.hash(JSON.stringify(clean)),
      // Optional membership consent box (#282); unticked stores nothing.
      ...(consent ? { membershipConsent: consent } : {}),
      gmailThreadIds: []
    };
    tx.create(ref, thread);
    tx.create(ref.collection('messages').doc('initial'), {
      kind: 'customer',
      body: clean.body,
      createdAt: timestamp,
      authorName: clean.name,
      authorEmail: clean.email,
      source: 'webform'
    });
    tx.set(limitRef, {
      count: (limit.data()?.count || 0) + 1,
      expiresAt: new Date(Date.now() + 3600000)
    });
    tx.create(
      db.doc('enquiryOutbox/new_' + id),
      C.notifyJob(thread, id, 'New website enquiry', clean.body)
    );
    C.audit(db, tx, null, id, 'enquiry.submitted', 'Website contact form');
  });
  return { reference };
}
async function sendMessage(db, id, input, actor) {
  const data = C.messageInput(input);
  if (!/^[a-zA-Z0-9_-]{16,64}$/.test(data.requestId))
    throw C.fault(400, 'Invalid message reference.');
  const ref = db.doc('enquiries/' + id),
    messageId = C.hash(actor.uid + ':' + data.requestId).slice(0, 32),
    messageRef = ref.collection('messages').doc(messageId),
    timestamp = now();
  await db.runTransaction(async (tx) => {
    const [snap, existing] = await Promise.all([tx.get(ref), tx.get(messageRef)]);
    if (!snap.exists) throw C.fault(404, 'Enquiry not found.');
    if (existing.exists) {
      if (existing.data().body !== data.body || existing.data().kind !== data.kind)
        throw C.fault(409, 'Use a new message reference.');
      return;
    }
    const thread = snap.data();
    if (thread.version !== input.version)
      throw C.fault(409, 'This thread changed. Review the latest messages before sending.');
    if (thread.pendingReplyId && data.kind === 'reply')
      throw C.fault(
        409,
        'An earlier reply is still awaiting delivery. Retry it if necessary before sending another.'
      );
    if (thread.status === 'spam' && data.kind === 'reply')
      throw C.fault(409, 'Restore this enquiry from Spam before replying.');
    tx.create(messageRef, {
      ...data,
      createdAt: timestamp,
      authorUid: actor.uid,
      authorEmail: actor.email,
      authorName: actor.name || actor.email,
      source: 'dashboard',
      ...(data.kind === 'reply' ? { delivery: 'queued' } : {})
    });
    tx.update(ref, {
      version: thread.version + 1,
      updatedAt: timestamp,
      ...(data.kind === 'reply'
        ? {
            pendingReplyId: messageId,
            status: 'awaiting_visitor',
            lastMessagePreview: data.body.slice(0, 180)
          }
        : {})
    });
    if (data.kind === 'reply')
      tx.create(db.doc('enquiryOutbox/reply_' + id + '_' + messageId), {
        threadId: id,
        messageId,
        kind: 'reply',
        to: thread.email,
        subject: thread.subject,
        body:
          data.body +
          `\n\nMuhammadi Welfare Association\nReference: ${thread.reference}\nReply to this email to continue this conversation.`,
        status: 'queued',
        attempts: 0,
        createdAt: timestamp,
        nextAttemptAt: timestamp
      });
    C.audit(
      db,
      tx,
      actor,
      id,
      data.kind === 'reply' ? 'enquiry.reply_queued' : 'enquiry.note_added'
    );
  });
  return { messageId };
}
async function updateThread(db, id, input, actor) {
  const ref = db.doc('enquiries/' + id);
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) throw C.fault(404, 'Enquiry not found.');
    const before = snap.data();
    if (before.version !== input.version)
      throw C.fault(409, 'This thread changed. Reload it before updating.');
    let patch = {};
    if (input.action === 'status') {
      if (!C.STATES.includes(input.status)) throw C.fault(400, 'Choose a valid status.');
      patch.status = input.status;
    } else if (input.action === 'assign') {
      patch.assignee = input.assignToMe ? { uid: actor.uid, email: actor.email } : null;
    } else throw C.fault(400, 'Unknown enquiry action.');
    tx.update(ref, { ...patch, version: before.version + 1, updatedAt: now() });
    C.audit(
      db,
      tx,
      actor,
      id,
      'enquiry.' + input.action,
      '',
      Object.fromEntries(
        Object.keys(patch).map((key) => [key, { before: before[key] ?? null, after: patch[key] }])
      )
    );
  });
  return { ok: true };
}
async function handle(req, res, { db, getAuth, origins, appCheck }) {
  const path = req.path.replace(/^\/api\/enquiries/, '').replace(/\/$/, '') || '/';
  try {
    if (path === '/oauth/callback' && req.method === 'GET') {
      res.set('Referrer-Policy', 'no-referrer');
      res.set('Cache-Control', 'no-store');
      return res.status(410).json({
        error:
          'In-app OAuth callback has been retired. Manage Gmail OAuth credentials in Google Cloud Secret Manager.'
      });
    }
    if (req.method !== 'GET' && (!origins.has(req.get('Origin')) || !req.is('application/json')))
      throw C.fault(403, 'Use the MWA website to submit this request.');
    if (path === '/submit' && req.method === 'POST') {
      await requireAppCheck(req, 'ENQUIRIES', 'enquiries.submit', C.fault, appCheck);
      return res.status(201).json(await submit(db, req.body, extractClientIp(req)));
    }
    const actor = await adminFor(req, db, getAuth);
    if (path === '/mailbox') {
      if (req.method === 'GET') return res.json(await G.status(db, actor));
      if (actor.email !== C.OWNER)
        throw C.fault(403, 'Only the Super Admin can manage the mailbox connection.');
      if (req.method === 'POST') return res.json(await G.mailboxAction(db, actor, req.body));
    }
    if (path === '/' && req.method === 'GET') {
      let query = db.collection('enquiries').orderBy('updatedAt', 'desc');
      if (req.query.cursor) {
        const cursor = await db
          .doc('enquiries/' + C.text(req.query.cursor, 'page cursor', 40))
          .get();
        if (cursor.exists) query = query.startAfter(cursor);
      }
      const list = await query.limit(50).get();
      const readers = list.empty
        ? []
        : await db.getAll(...list.docs.map((d) => d.ref.collection('readers').doc(actor.uid)));
      const entries = list.docs.map((d, i) => {
        const { submissionHash, ...value } = d.data();
        return {
          id: d.id,
          ...value,
          unread:
            !readers[i]?.exists || (readers[i].data().readAt || '') < (value.lastIncomingAt || '')
        };
      });
      return res.json({ entries, cursor: list.size === 50 ? list.docs.at(-1).id : null });
    }
    if (path === '/activity' && req.method === 'POST') {
      await db.runTransaction((tx) => {
        C.audit(db, tx, actor, 'dashboard', 'enquiry.dashboard_viewed');
        return Promise.resolve();
      });
      return res.json({ ok: true });
    }
    const match = /^\/([a-f0-9]{32})(?:\/(messages|read|retry))?$/.exec(path);
    if (!match) throw C.fault(404, 'Enquiry endpoint not found.');
    const [, id, action] = match,
      ref = db.doc('enquiries/' + id);
    if (!action && req.method === 'GET') {
      const snap = await ref.get();
      if (!snap.exists) throw C.fault(404, 'Enquiry not found.');
      let query = ref.collection('messages').orderBy('createdAt', 'desc');
      if (req.query.before) {
        const cursor = await ref
          .collection('messages')
          .doc(C.text(req.query.before, 'message cursor', 100))
          .get();
        if (cursor.exists) query = query.startAfter(cursor);
      }
      const rows = await query.limit(100).get();
      const { submissionHash, ...thread } = snap.data();
      return res.json({
        thread: { id, ...thread },
        messages: rows.docs.map((d) => ({ id: d.id, ...d.data() })).reverse(),
        cursor: rows.size === 100 ? rows.docs.at(-1).id : null
      });
    }
    if (action === 'read' && req.method === 'POST') {
      if (
        typeof req.body.readAt !== 'string' ||
        !/^\d{4}-\d{2}-\d{2}T/.test(req.body.readAt) ||
        req.body.readAt > now()
      )
        throw C.fault(400, 'Invalid read receipt.');
      if (!(await ref.get()).exists) throw C.fault(404, 'Enquiry not found.');
      await ref.collection('readers').doc(actor.uid).set({ readAt: req.body.readAt });
      return res.json({ ok: true });
    }
    if (action === 'messages' && req.method === 'POST')
      return res.status(201).json(await sendMessage(db, id, req.body, actor));
    if (!action && req.method === 'PATCH')
      return res.json(await updateThread(db, id, req.body, actor));
    if (action === 'retry' && req.method === 'POST') {
      const mid = C.text(req.body.messageId, 'message reference', 64);
      if (!/^[a-f0-9]{32}$/.test(mid)) throw C.fault(400, 'Invalid message.');
      const job = db.doc('enquiryOutbox/reply_' + id + '_' + mid);
      await db.runTransaction(async (tx) => {
        const [j, t] = await Promise.all([tx.get(job), tx.get(ref)]);
        if (!j.exists || !t.exists) throw C.fault(404, 'Message not found.');
        if (t.data().status === 'spam') throw C.fault(409, 'Restore the enquiry before retrying.');
        if (!['failed', 'uncertain'].includes(j.data().status))
          throw C.fault(409, 'Only failed messages can be retried.');
        tx.update(job, { status: 'queued', attempts: 0, nextAttemptAt: now() });
        tx.update(ref.collection('messages').doc(mid), { delivery: 'queued', deliveryError: null });
        C.audit(db, tx, actor, id, 'enquiry.reply_retry');
      });
      return res.json({ ok: true });
    }
    throw C.fault(405, 'Method not allowed.');
  } catch (error) {
    return res.status(error.status || 503).json({
      error: error.status
        ? error.message
        : 'The enquiries service is temporarily unavailable. Please try again.'
    });
  }
}
module.exports = { handle, submit, sendMessage, updateThread, adminFor };
