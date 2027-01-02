const { FieldValue } = require('firebase-admin/firestore');
const { defineSecret } = require('firebase-functions/params');
const { randomBytes } = require('node:crypto');
const C = require('./enquiries-core');
const Recipients = require('./notification-recipients');
const CONFIG = '_enquiryPrivate/mailbox';
const SCOPES = [
  'https://www.googleapis.com/auth/gmail.readonly',
  'https://www.googleapis.com/auth/gmail.send'
];
const GMAIL_OAUTH_CLIENT_ID = defineSecret('GMAIL_OAUTH_CLIENT_ID');
const GMAIL_OAUTH_CLIENT_SECRET = defineSecret('GMAIL_OAUTH_CLIENT_SECRET');
const GMAIL_OAUTH_REFRESH_TOKEN = defineSecret('GMAIL_OAUTH_REFRESH_TOKEN');
const mailSecrets = [GMAIL_OAUTH_CLIENT_ID, GMAIL_OAUTH_CLIENT_SECRET, GMAIL_OAUTH_REFRESH_TOKEN];
const iso = () => new Date().toISOString();
let tokenCache = { accessToken: '', expiresAt: 0, credentialKey: '' };
function resetTokenCache() {
  tokenCache = { accessToken: '', expiresAt: 0, credentialKey: '' };
}
function readSecret(secret) {
  try {
    return String(secret.value() || '').trim();
  } catch {
    return '';
  }
}
function credentials() {
  return {
    clientId: readSecret(GMAIL_OAUTH_CLIENT_ID),
    clientSecret: readSecret(GMAIL_OAUTH_CLIENT_SECRET),
    refreshToken: readSecret(GMAIL_OAUTH_REFRESH_TOKEN)
  };
}
function hasCredentials(creds = credentials()) {
  return !!(creds.clientId && creds.clientSecret && creds.refreshToken);
}
async function google(url, options = {}) {
  const response = await fetch(url, { ...options, signal: AbortSignal.timeout(25000) });
  const body = await response.json().catch(() => ({}));
  if (!response.ok)
    throw Object.assign(new Error('Google mail request failed'), {
      googleStatus: response.status,
      oauthError: body.error?.status || body.error
    });
  return body;
}
async function api(token, path, options = {}) {
  return google('https://gmail.googleapis.com/gmail/v1/users/me/' + path, {
    ...options,
    headers: {
      Authorization: 'Bearer ' + token,
      'Content-Type': 'application/json',
      ...options.headers
    }
  });
}
async function tokenFor(db, options = {}) {
  const creds = options.credentials || credentials();
  if (!hasCredentials(creds))
    throw C.fault(409, 'Configure the Gmail OAuth secrets in Secret Manager before sending email.');
  const now = options.now ?? Date.now();
  const key = C.hash(`${creds.clientId}:${creds.refreshToken}`);
  if (
    tokenCache.accessToken &&
    tokenCache.credentialKey === key &&
    tokenCache.expiresAt > now + 60000
  )
    return tokenCache.accessToken;
  try {
    const data = await google('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: creds.clientId,
        client_secret: creds.clientSecret,
        refresh_token: creds.refreshToken,
        grant_type: 'refresh_token'
      }).toString()
    });
    if (!data.access_token)
      throw Object.assign(new Error('Google mail token response incomplete'), {
        oauthError: 'invalid_token'
      });
    tokenCache = {
      accessToken: data.access_token,
      expiresAt: now + (data.expires_in || 3600) * 1000,
      credentialKey: key
    };
    return tokenCache.accessToken;
  } catch (error) {
    resetTokenCache();
    if (error.oauthError === 'invalid_grant' && db) {
      await db
        .doc(CONFIG)
        .set(
          {
            connected: false,
            lastError:
              'Google access expired or was revoked. Rotate GMAIL_OAUTH_REFRESH_TOKEN in Secret Manager.'
          },
          { merge: true }
        )
        .catch(() => {});
    }
    throw error;
  }
}
async function status(db, actor) {
  const value = (await db.doc(CONFIG).get()).data() || {};
  const sender = C.mailboxAddress(),
    lists = await Promise.all(
      C.TEAM_MAILBOXES.map(async (m) => ({
        m,
        list: await Recipients.read(db, C.recipientGroup(m.topics[0]))
      }))
    );
  return {
    owner: actor.email === C.OWNER,
    configured: !!(value.connected || value.lastSyncedAt),
    connected: !!value.connected,
    mailbox: value.mailbox || sender,
    sender,
    notifications: C.INFO,
    // Team mailboxes get topic alerts and can answer by email with the service mailbox copied
    // (#378). Reading them directly needs a per-mailbox key in Secret Manager (not set up yet).
    teamMailboxes: lists.map(({ m, list }) => ({
      // Only the Super Admin sees addresses saved in Notification Settings.
      alertsChanged: list.custom,
      alertsTo: list.custom ? (actor.email === C.OWNER ? list.emails : null) : [m.address],
      key: m.key,
      address: m.address,
      team: m.team,
      topics: m.topics,
      connected: false,
      capture: 'copy-to-service-mailbox',
      secretName: 'GMAIL_OAUTH_REFRESH_TOKEN_' + m.key.toUpperCase()
    })),
    managedVia: 'secret-manager',
    lastSyncedAt: value.lastSyncedAt || null,
    lastError: value.lastError || null,
    syncInterval: 'Every 2 minutes',
    failed: (
      await db
        .collection('enquiryOutbox')
        .where('status', 'in', ['failed', 'uncertain'])
        .count()
        .get()
    ).data().count,
    queued: (
      await db.collection('enquiryOutbox').where('status', '==', 'queued').count().get()
    ).data().count
  };
}
async function mailboxAction(db, actor, input = {}) {
  if (input.action === 'retry-notifications') {
    const failed = await db
      .collection('enquiryOutbox')
      .where('status', 'in', ['failed', 'uncertain'])
      .limit(100)
      .get();
    await db.runTransaction(async (tx) => {
      for (const doc of failed.docs)
        if (doc.data().kind === 'notification')
          tx.update(doc.ref, { status: 'queued', attempts: 0, nextAttemptAt: iso() });
      C.audit(db, tx, actor, 'mailbox', 'enquiry.notifications_retry');
    });
    return { ok: true };
  }
  if (['configure', 'connect', 'disconnect'].includes(input.action)) {
    throw C.fault(
      410,
      'Mailbox OAuth credentials are managed in Google Cloud Secret Manager. Update GMAIL_OAUTH_* secrets via Firebase CLI.'
    );
  }
  throw C.fault(400, 'Choose a mailbox action.');
}
async function importMessage(db, gmail) {
  if (await require('./membership-mail-bounces').record(db, gmail)) return true;
  const mail = gmail.payload || {},
    refs =
      (C.header(mail, 'In-Reply-To') + ' ' + C.header(mail, 'References')).match(
        /<[^<>\s]{1,250}>/g
      ) || [];
  let link = (await db.doc('_enquiryMailThreads/' + gmail.threadId).get()).data();
  if (!link) {
    for (const r of refs.reverse()) {
      const found = (await db.doc('_enquiryMailMessages/' + C.hash(r)).get()).data();
      if (found) {
        link = found;
        break;
      }
    }
  }
  if (!link) return false;
  const ref = db.doc('enquiries/' + link.threadId),
    messageRef = ref.collection('messages').doc('gmail_' + gmail.id);
  const staff = (
    await Promise.all(
      C.TEAM_MAILBOXES.map((m) => Recipients.read(db, C.recipientGroup(m.topics[0])))
    )
  ).flatMap((list) => list.emails);
  await db.runTransaction(async (tx) => {
    const [threadSnap, existing] = await Promise.all([tx.get(ref), tx.get(messageRef)]);
    if (!threadSnap.exists || existing.exists) return;
    const thread = threadSnap.data(),
      decision = C.inboundDecision(thread, gmail, staff);
    if (decision === 'ignore') return;
    const parsed = C.mailText(mail),
      timestamp = iso(),
      from = C.sender(C.header(mail, 'From')),
      team = decision === 'team' || decision === 'team_internal';
    tx.create(messageRef, {
      ...parsed,
      kind:
        decision === 'review'
          ? 'review'
          : decision === 'team'
            ? 'team'
            : decision === 'team_internal'
              ? 'note'
              : 'customer',
      source: 'email',
      authorEmail: from,
      authorName: from,
      createdAt: timestamp,
      receivedAt: new Date(Number(gmail.internalDate) || Date.now()).toISOString(),
      gmailId: gmail.id,
      suppressed: decision === 'suppressed',
      ...(team ? { teamEmail: true } : {})
    });
    tx.set(db.doc('_enquiryMailThreads/' + gmail.threadId), { threadId: ref.id });
    const patch = { version: thread.version + 1, updatedAt: timestamp };
    if (decision === 'accept') {
      Object.assign(patch, {
        status: 'new',
        lastIncomingAt: timestamp,
        lastMessagePreview: parsed.body.slice(0, 180)
      });
      tx.create(
        db.doc('enquiryOutbox/incoming_' + gmail.id),
        C.notifyJob(
          { ...thread, lastMessagePreview: parsed.body.slice(0, 180) },
          ref.id,
          'Customer replied',
          parsed.body
        )
      );
    }
    // A team member's emailed answer to the visitor counts like a dashboard reply; no alert.
    if (decision === 'team') {
      patch.lastMessagePreview = parsed.body.slice(0, 180);
      if (thread.status !== 'spam') patch.status = 'awaiting_visitor';
    }
    if (decision === 'review') patch.needsReview = true;
    tx.update(ref, patch);
    C.audit(
      db,
      tx,
      null,
      ref.id,
      decision === 'suppressed'
        ? 'enquiry.spam_reply_suppressed'
        : decision === 'team'
          ? 'enquiry.team_email_reply'
          : decision === 'team_internal'
            ? 'enquiry.team_email_note'
            : decision === 'review'
              ? 'enquiry.sender_review'
              : 'enquiry.customer_replied',
      'Incoming email'
    );
  });
  return true;
}
async function syncMailbox(db, token) {
  const ref = db.doc(CONFIG),
    config = (await ref.get()).data() || {};
  if (config.recoveryAfter) {
    await recover(db, token, config);
    return;
  }
  if (!config.historyId) {
    const profile = await api(token, 'profile');
    await ref.set(
      { historyId: profile.historyId, lastSyncedAt: iso(), lastError: null },
      { merge: true }
    );
    return;
  }
  let page = config.historyPage || null;
  try {
    for (let n = 0; n < 3; n++) {
      const q = new URLSearchParams({
        startHistoryId: config.historyId,
        historyTypes: 'messageAdded',
        maxResults: '100'
      });
      if (page) q.set('pageToken', page);
      const data = await api(token, 'history?' + q);
      const ids = [
        ...new Set(
          (data.history || []).flatMap((h) => (h.messagesAdded || []).map((m) => m.message.id))
        )
      ];
      for (const id of ids) {
        let message;
        try {
          message = await api(token, 'messages/' + id + '?format=full');
        } catch (e) {
          if (e.googleStatus === 404) continue;
          throw e;
        }
        await importMessage(db, message);
      }
      page = data.nextPageToken || null;
      if (!page) {
        await ref.set(
          {
            historyId: data.historyId || config.historyId,
            historyPage: null,
            lastSyncedAt: iso(),
            lastError: null
          },
          { merge: true }
        );
        return;
      }
      await ref.set({ historyPage: page }, { merge: true });
    }
  } catch (error) {
    if (error.googleStatus === 404) {
      const profile = await api(token, 'profile');
      await ref.set(
        {
          recoveryAfter: '',
          recoveryActive: true,
          recoveryHistoryId: profile.historyId,
          historyPage: null
        },
        { merge: true }
      );
      await recover(db, token, {
        ...config,
        recoveryActive: true,
        recoveryAfter: '',
        recoveryHistoryId: profile.historyId
      });
      return;
    }
    throw error;
  }
}
async function recover(db, token, config) {
  let q = db.collection('_enquiryMailThreads').orderBy('__name__');
  if (config.recoveryAfter) q = q.startAfter(config.recoveryAfter);
  const batch = await q.limit(30).get();
  for (const record of batch.docs) {
    try {
      const thread = await api(token, 'threads/' + record.id + '?format=full');
      for (const message of thread.messages || []) await importMessage(db, message);
    } catch (e) {
      if (e.googleStatus !== 404) throw e;
    }
  }
  if (batch.size === 30)
    await db
      .doc(CONFIG)
      .set({ recoveryAfter: batch.docs.at(-1).id, recoveryActive: true }, { merge: true });
  else
    await db.doc(CONFIG).set(
      {
        historyId: config.recoveryHistoryId,
        recoveryAfter: null,
        recoveryActive: false,
        historyPage: null,
        lastSyncedAt: iso(),
        lastError: null
      },
      { merge: true }
    );
}
async function deliver(db, token, doc) {
  const jobRef = doc.ref;
  let job, thread;
  const lease = randomBytes(16).toString('hex');
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(jobRef);
    job = snap.data();
    if (
      !job ||
      !['queued', 'sending'].includes(job.status) ||
      job.nextAttemptAt > iso() ||
      (job.leaseUntil || 0) > Date.now()
    ) {
      job = null;
      return;
    }
    const t = await tx.get(db.doc('enquiries/' + job.threadId));
    if (
      !t.exists ||
      t.data().status === 'spam' ||
      (job.kind === 'notification' && t.data().status === 'resolved')
    ) {
      tx.update(jobRef, { status: 'suppressed', nextAttemptAt: FieldValue.delete() });
      if (job.messageId && t.exists) {
        tx.update(t.ref.collection('messages').doc(job.messageId), { delivery: 'suppressed' });
        tx.update(t.ref, { pendingReplyId: null });
      }
      job = null;
      return;
    }
    thread = t.data();
    if (
      job.kind === 'notification' &&
      !(
        await require('./notification-runtime-policy').read(db, 'enquiries.team-alert', {
          reader: tx
        })
      ).enabled
    ) {
      tx.update(jobRef, {
        status: 'suppressed',
        nextAttemptAt: FieldValue.delete(),
        suppressionReason: 'notification-rule-disabled'
      });
      job = null;
      return;
    }
    tx.update(jobRef, {
      status: 'sending',
      lease,
      leaseUntil: Date.now() + 180000,
      attempts: (job.attempts || 0) + 1
    });
  });
  if (!job) return;
  const mid = C.rfcId(doc.id);
  try {
    const found = await api(
      token,
      'messages?' + new URLSearchParams({ q: 'rfc822msgid:' + mid, maxResults: '1' })
    );
    let sent;
    if (found.messages?.length) sent = found.messages[0];
    else {
      if (
        job.kind === 'notification' &&
        !(await require('./notification-runtime-policy').read(db, 'enquiries.team-alert')).enabled
      ) {
        await jobRef.update({
          status: 'suppressed',
          nextAttemptAt: FieldValue.delete(),
          leaseUntil: 0,
          suppressionReason: 'notification-rule-disabled'
        });
        return;
      }
      const raw = C.rawEmail({
        // Alerts go to the topic's current Send to list, one email for the whole team.
        to:
          job.kind === 'notification'
            ? (await Recipients.read(db, C.recipientGroup(thread.topic))).emails
            : job.to,
        subject: job.subject,
        body: job.body,
        buttonUrl: job.buttonUrl,
        messageId: mid,
        // Team alerts: Reply answers the visitor and copies the service mailbox (#378).
        replyTo: job.kind === 'notification' ? [thread.email, C.mailboxAddress()] : null,
        inReplyTo: job.kind === 'reply' ? thread.lastSentRfcId : null,
        references: job.kind === 'reply' ? thread.lastSentRfcId : null
      });
      sent = await api(token, 'messages/send', {
        method: 'POST',
        body: JSON.stringify({
          raw,
          ...(job.kind === 'reply' && thread.customerGmailThreadId
            ? { threadId: thread.customerGmailThreadId }
            : {})
        })
      });
    }
    await db.runTransaction(async (tx) => {
      const [current, t] = await Promise.all([
        tx.get(jobRef),
        tx.get(db.doc('enquiries/' + job.threadId))
      ]);
      if (current.data()?.lease !== lease) return;
      tx.update(jobRef, {
        status: 'sent',
        nextAttemptAt: FieldValue.delete(),
        sentAt: iso(),
        gmailId: sent.id,
        gmailThreadId: sent.threadId,
        leaseUntil: 0,
        lastError: null
      });
      if (job.kind === 'reply') {
        tx.update(t.ref.collection('messages').doc(job.messageId), {
          delivery: 'sent',
          sentAt: iso(),
          gmailId: sent.id,
          deliveryError: null
        });
        tx.set(db.doc('_enquiryMailThreads/' + sent.threadId), { threadId: job.threadId });
        tx.set(db.doc('_enquiryMailMessages/' + C.hash(mid)), { threadId: job.threadId });
        tx.update(t.ref, {
          customerGmailThreadId: sent.threadId,
          lastSentRfcId: mid,
          emailIssue: false,
          pendingReplyId: null
        });
      }
      // Links a team alert to its enquiry, so a team member's emailed reply to it (and the
      // visitor's answer) is matched through its References header (#378).
      if (job.kind === 'notification') {
        tx.set(db.doc('_enquiryMailMessages/' + C.hash(mid)), { threadId: job.threadId });
        if (sent.threadId)
          tx.set(db.doc('_enquiryMailThreads/' + sent.threadId), { threadId: job.threadId });
      }
      C.audit(
        db,
        tx,
        null,
        job.threadId,
        job.kind === 'reply' ? 'enquiry.reply_sent' : 'enquiry.notification_sent'
      );
    });
    if (job.kind === 'reply') {
      try {
        const full = await api(token, 'threads/' + sent.threadId + '?format=full');
        for (const message of full.messages || []) await importMessage(db, message);
      } catch {
        await db.doc(CONFIG).set(
          {
            recoveryActive: true,
            recoveryAfter: '',
            recoveryHistoryId: (await db.doc(CONFIG).get()).data()?.historyId || null
          },
          { merge: true }
        );
      }
    }
  } catch (error) {
    const attempts = (job.attempts || 0) + 1,
      uncertain = !error.googleStatus,
      final = attempts >= 5;
    await db.runTransaction(async (tx) => {
      const current = await tx.get(jobRef);
      if (current.data()?.lease !== lease) return;
      const message =
        error.googleStatus === 401 || error.googleStatus === 403
          ? 'Mailbox access needs attention.'
          : 'Email delivery failed. It will be checked before another attempt.';
      tx.update(jobRef, {
        status: final ? (uncertain ? 'uncertain' : 'failed') : 'queued',
        nextAttemptAt: final
          ? FieldValue.delete()
          : new Date(Date.now() + Math.min(60, 2 ** attempts) * 60000).toISOString(),
        leaseUntil: 0,
        lastError: message
      });
      if (job.messageId) {
        tx.update(db.doc('enquiries/' + job.threadId + '/messages/' + job.messageId), {
          delivery: final ? (uncertain ? 'uncertain' : 'failed') : 'queued',
          deliveryError: message
        });
        tx.update(db.doc('enquiries/' + job.threadId), { emailIssue: true });
      }
      if (final) C.audit(db, tx, null, job.threadId, 'enquiry.email_failed', message);
    });
  }
}
async function run(db) {
  const lock = db.doc('_enquiryPrivate/workerLock'),
    lease = randomBytes(16).toString('hex');
  let acquired = false;
  await db.runTransaction(async (tx) => {
    const previous = await tx.get(lock);
    if ((previous.data()?.until || 0) > Date.now()) return;
    tx.set(lock, { lease, until: Date.now() + 240000 });
    acquired = true;
  });
  if (!acquired) return;
  try {
    for (const [collection, field, cutoff] of [
      ['_enquiryRateLimits', 'expiresAt', new Date()],
      ['_enquiryOAuthStates', 'expiresAt', Date.now()]
    ]) {
      const old = await db.collection(collection).where(field, '<', cutoff).limit(100).get();
      if (!old.empty) {
        const batch = db.batch();
        old.docs.forEach((d) => batch.delete(d.ref));
        await batch.commit();
      }
    }
    const expectedMailbox = C.mailboxAddress();
    if (!hasCredentials()) {
      await db.doc(CONFIG).set(
        {
          connected: false,
          mailbox: expectedMailbox,
          lastError: 'Gmail OAuth secrets are not configured in Secret Manager.'
        },
        { merge: true }
      );
      return;
    }
    const token = await tokenFor(db);
    const config = (await db.doc(CONFIG).get()).data() || {};
    if (
      !config.connected ||
      String(config.mailbox || '').toLowerCase() !== expectedMailbox ||
      !config.historyId
    ) {
      const profile = await api(token, 'profile');
      const actualMailbox = String(profile.emailAddress || '').toLowerCase();
      if (actualMailbox !== expectedMailbox) {
        await db.doc(CONFIG).set(
          {
            connected: false,
            mailbox: expectedMailbox,
            lastError: 'Configured Gmail OAuth token does not match the dedicated service mailbox.'
          },
          { merge: true }
        );
        return;
      }
      await db.doc(CONFIG).set(
        {
          connected: true,
          mailbox: actualMailbox,
          historyId: config.historyId || profile.historyId,
          lastError: null
        },
        { merge: true }
      );
    }
    const latest = (await db.doc(CONFIG).get()).data() || {};
    try {
      if (latest.recoveryActive) await recover(db, token, latest);
      else await syncMailbox(db, token);
    } catch {
      await db
        .doc(CONFIG)
        .set(
          { lastError: 'Incoming email sync is delayed. The next scheduled run will retry.' },
          { merge: true }
        );
    }
    const jobs = await db
      .collection('enquiryOutbox')
      .where('nextAttemptAt', '<=', iso())
      .orderBy('nextAttemptAt')
      .limit(30)
      .get();
    let count = 0;
    for (const doc of jobs.docs) {
      if (doc.data().nextAttemptAt <= iso()) {
        await deliver(db, token, doc);
        if (++count >= 15) break;
      }
    }
  } catch {
    await db.doc(CONFIG).set(
      {
        lastError:
          'Mailbox processing is delayed. Check the Secret Manager Gmail OAuth credentials and retry.'
      },
      { merge: true }
    );
  } finally {
    await db.runTransaction(async (tx) => {
      const current = await tx.get(lock);
      if (current.data()?.lease === lease) tx.set(lock, { until: 0, lease: '' });
    });
  }
}
async function sendServiceNotice(
  db,
  {
    to,
    subject,
    body,
    html,
    key,
    receipt,
    applicantEmail,
    standingEmail,
    unsubscribeUrl,
    attachments,
    service = 'niaz'
  }
) {
  if (!['niaz', 'membership', 'registrations', 'reciters', 'volunteers', 'aalim'].includes(service))
    throw C.fault(400, 'Choose a supported notice service.');
  const token = await tokenFor(db),
    messageId = C.rfcId('service-' + C.hash(key));
  const found = await api(
    token,
    'messages?' + new URLSearchParams({ q: 'rfc822msgid:' + messageId, maxResults: '1' })
  );
  if (found.messages?.length) return { gmailId: found.messages[0].id, reconciled: true };
  const raw = C.rawEmail({
    to,
    subject,
    body,
    html,
    messageId,
    unsubscribeUrl,
    attachments
  });
  const intent = db.doc(
    (service === 'membership'
      ? '_membershipServiceNotices/'
      : service === 'registrations'
        ? '_registrationResponseNotices/'
        : service === 'reciters'
          ? '_reciterServiceNotices/'
          : service === 'volunteers'
            ? '_volunteerServiceNotices/'
            : service === 'aalim'
              ? '_aalimServiceNotices/'
              : '_niazServiceNotices/') + C.hash(key)
  );
  const firstAttempt = await db.runTransaction(async (tx) => {
    const current = await tx.get(intent);
    if (current.exists) return false;
    tx.create(intent, {
      state: 'attempted',
      createdAt: iso(),
      // Lets a returned-mail notice be matched to this message without keeping the address.
      ...(service === 'membership'
        ? {
            messageId,
            recipientHash: require('./community-identity').hash(['email', C.email(to)]),
            ...(receipt ? { receipt } : {}),
            ...(applicantEmail ? { applicantEmail } : {}),
            ...(standingEmail ? { standingEmail } : {})
          }
        : {})
    });
    return true;
  });
  if (!firstAttempt)
    throw Object.assign(Error('Service email delivery needs reconciliation; no blind resend.'), {
      deliveryUncertain: true
    });
  let sent;
  try {
    sent = await api(token, 'messages/send', { method: 'POST', body: JSON.stringify({ raw }) });
  } catch (error) {
    throw Object.assign(error, { deliveryUncertain: true });
  }
  await intent.set({ state: 'sent', gmailId: sent.id, completedAt: iso() }, { merge: true });
  return { gmailId: sent.id, reconciled: false };
}
module.exports = {
  SCOPES,
  mailSecrets,
  credentials,
  hasCredentials,
  resetTokenCache,
  status,
  mailboxAction,
  tokenFor,
  importMessage,
  run,
  deliver,
  syncMailbox,
  recover,
  sendServiceNotice
};
