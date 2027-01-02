const { resolveAdmin } = require('./moduleAccess');
const { initializeApp } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');
const { getAuth } = require('firebase-admin/auth');
const { getAppCheck } = require('firebase-admin/app-check');
const { onRequest } = require('firebase-functions/v2/https');
const { defineSecret } = require('firebase-functions/params');
const { validateContent } = require('./validateContent');
const model = require('./content-model.json');
const { sessionAllowed } = require('./adminAccess');
const { sources, selectedPosts, setVisibility, cleanVisibility } = require('./socialModeration');
const { buildWebsiteCorsOrigins } = require('./corsOrigins');
initializeApp();
const db = getFirestore();
const origins = buildWebsiteCorsOrigins();
async function editorFor(req, moduleId = 'website-cms') {
  try {
    const match = /^Bearer (.+)$/.exec(req.get('Authorization') || '');
    if (!match) return null;
    const token = await getAuth().verifyIdToken(match[1], true);
    return await resolveAdmin(db, token.uid, token, moduleId);
  } catch {
    return null;
  }
}

const posterAccessKey = defineSecret('MWA_R2_ACCESS_KEY_ID'),
  posterSecretKey = defineSecret('MWA_R2_SECRET_ACCESS_KEY');
const competitionOtpKey = defineSecret('BOOKING_OTP_HMAC_KEY');
const galleryAccessKey = defineSecret('MWA_GALLERY_R2_ACCESS_KEY_ID'),
  gallerySecretKey = defineSecret('MWA_GALLERY_R2_SECRET_ACCESS_KEY');
exports.galleryUploadApi = onRequest(
  {
    region: 'australia-southeast1',
    memory: '1GiB',
    concurrency: 1,
    maxInstances: 2,
    timeoutSeconds: 120,
    secrets: [galleryAccessKey, gallerySecretKey]
  },
  async (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.set('X-Content-Type-Options', 'nosniff');
    const origin = req.get('Origin');
    if (origin && origins.has(origin)) {
      res.set('Access-Control-Allow-Origin', origin);
      res.set('Vary', 'Origin');
      res.set('Access-Control-Allow-Headers', 'Authorization, Content-Type');
      res.set('Access-Control-Allow-Methods', 'POST, OPTIONS');
    }
    if (req.method === 'OPTIONS')
      return res.status(origin && origins.has(origin) ? 204 : 403).end();
    if (req.path.replace(/\/$/, '') !== '/api/gallery/admin/upload')
      return res.status(404).json({ error: 'Gallery upload route not found.' });
    try {
      return await require('./gallery-api').handle(req, res, { db, editorFor, origins });
    } catch (e) {
      return res
        .status(e.status || 503)
        .json({ error: e.status ? e.message : 'Gallery upload is temporarily unavailable.' });
    }
  }
);
// Sensitive XLSX generation has no CMS, mailbox or provider secrets.
exports.membershipExportApi = onRequest(
  {
    region: 'australia-southeast1',
    memory: '1GiB',
    maxInstances: 2,
    concurrency: 1,
    timeoutSeconds: 120
  },
  async (req, res) => {
    if (req.path.replace(/\/$/, '') !== '/api/membership/exports')
      return res.status(404).json({ error: 'Export action not found.' });
    return require('./membership-api').handle(req, res, {
      db,
      getAuth,
      origins,
      allowExport: true
    });
  }
);
// Workbook parsing is isolated from CMS and mailbox secrets and has bounded upload memory.
exports.membershipImportApi = onRequest(
  {
    region: 'australia-southeast1',
    memory: '1GiB',
    maxInstances: 2,
    concurrency: 1,
    timeoutSeconds: 120
  },
  async (req, res) => {
    if (
      !/^\/api\/membership\/import-staging\/(upload|row-preview|row-commit|batch-preview|batch-commit|error-workbook|corrections-preview|corrections-commit|people-decide|people-correct|people-keep|people-confirm)$/.test(
        req.path
      )
    )
      return res.status(404).json({ error: 'Import action not found.' });
    return require('./membership-api').handle(req, res, {
      db,
      getAuth,
      origins,
      allowImportUpload: true
    });
  }
);
exports.membershipImportCleanup = require('firebase-functions/v2/scheduler').onSchedule(
  {
    schedule: 'every 5 minutes',
    region: 'australia-southeast1',
    timeoutSeconds: 120,
    maxInstances: 1,
    concurrency: 1,
    retryCount: 3
  },
  async () => {
    let total = 0,
      result;
    await require('./membership-alerts').track(db, 'import-cleanup', async () => {
      for (let page = 0; page < 10; page++) {
        result = await require('./import-staging').cleanup(db);
        total += result.deleted;
        if (!result.more) break;
      }
    });
    console.info('Membership staging cleanup', { deleted: total, more: result.more });
  }
);
// Community password verification runs without CMS, R2 or mailbox secrets.
exports.communityPasswordApi = onRequest(
  {
    region: 'australia-southeast1',
    maxInstances: 2,
    concurrency: 10,
    timeoutSeconds: 30,
    ...(process.env.MWA_COMMUNITY_AUTH_SERVICE_ACCOUNT
      ? { serviceAccount: process.env.MWA_COMMUNITY_AUTH_SERVICE_ACCOUNT }
      : {})
  },
  async (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.set('X-Content-Type-Options', 'nosniff');
    const origin = req.get('Origin');
    if (origin && origins.has(origin)) {
      res.set('Access-Control-Allow-Origin', origin);
      res.set('Vary', 'Origin');
      res.set('Access-Control-Allow-Headers', 'Authorization, Content-Type, X-Firebase-AppCheck');
      res.set('Access-Control-Allow-Methods', 'POST, OPTIONS');
    }
    if (req.method === 'OPTIONS')
      return res.status(origin && origins.has(origin) ? 204 : 403).end();
    if (!['/api/my-mwa/password-login', '/api/my-mwa/mobile-password'].includes(req.path))
      return res.status(404).json({ error: 'My MWA action not found.' });
    if (req.method !== 'POST')
      return res.status(405).json({ error: 'Only POST is supported for password sign-in.' });
    if (!process.env.MWA_COMMUNITY_AUTH_SERVICE_ACCOUNT && !process.env.FIREBASE_AUTH_EMULATOR_HOST)
      return res.status(503).json({ error: 'My MWA secure sign-in is not configured.' });
    return require('./my-mwa-api').handle(req, res, {
      db,
      getAuth,
      origins,
      allowPasswordLogin: true
    });
  }
);
// Emailed verification codes: mailbox and code-signing secrets only, no CMS, payment or R2 access.
const emailCodeKey = defineSecret('BOOKING_OTP_HMAC_KEY');
exports.communityEmailCodeApi = onRequest(
  {
    region: 'australia-southeast1',
    maxInstances: 2,
    concurrency: 10,
    timeoutSeconds: 60,
    secrets: [...require('./enquiries-gmail').mailSecrets, emailCodeKey]
  },
  async (req, res) => {
    // Officers collect a recovery code here because only this service holds the signing key.
    if (req.path === '/api/membership/contact-approval/code')
      return require('./membership-api').handle(req, res, {
        db,
        getAuth,
        origins,
        recoveryKey: emailCodeKey.value()
      });
    if (
      ![
        '/api/my-mwa/email-code/send',
        '/api/my-mwa/email-code/confirm',
        '/api/my-mwa/recovery/start',
        '/api/my-mwa/recovery/confirm'
      ].includes(req.path)
    )
      return res.status(404).json({ error: 'My MWA action not found.' });
    return require('./my-mwa-api').handle(req, res, {
      db,
      getAuth,
      origins,
      allowEmailCode: true,
      emailCode: {
        key: emailCodeKey.value(),
        deliver: (message) =>
          require('./enquiries-gmail').sendServiceNotice(db, { ...message, service: 'membership' })
      }
    });
  }
);
// Isolated Expenses Management API (#174 / #175): binds ONLY Expenses payee secret.
const expensesPayeeKey = defineSecret('MWA_EXPENSES_PAYEE_KEY');
exports.expensesApi = onRequest(
  {
    region: 'australia-southeast1',
    memory: '512MiB',
    timeoutSeconds: 120,
    maxInstances: 3,
    secrets: [expensesPayeeKey]
  },
  async (req, res) => {
    try {
      return await require('./expenses-api').handle(req, res, {
        db,
        getAuth,
        origins,
        payeeKey: () => expensesPayeeKey.value()
      });
    } catch (e) {
      return res
        .status(e?.status || 503)
        .json({ error: e?.status ? e.message : 'Expenses service is temporarily unavailable.' });
    }
  }
);

// Isolated Expenses Document & R2 Evidence API (#177 / VS-4): 1GiB memory, binds ONLY Expenses R2 secrets.
const expensesR2AccessKey = defineSecret('MWA_EXPENSES_R2_ACCESS_KEY_ID');
const expensesR2SecretKey = defineSecret('MWA_EXPENSES_R2_SECRET_ACCESS_KEY');
exports.expensesDocumentsApi = onRequest(
  {
    region: 'australia-southeast1',
    memory: '1GiB',
    concurrency: 2,
    maxInstances: 3,
    timeoutSeconds: 120,
    secrets: [expensesR2AccessKey, expensesR2SecretKey]
  },
  async (req, res) => {
    try {
      return await require('./expenses-documents-api').handle(req, res, {
        db,
        getAuth,
        origins,
        r2AccessKeyId: () => expensesR2AccessKey.value(),
        r2SecretAccessKey: () => expensesR2SecretKey.value()
      });
    } catch (e) {
      return res.status(e?.status || 503).json({
        error: e?.status ? e.message : 'Expenses document service is temporarily unavailable.'
      });
    }
  }
);

// Resources Library (#411): larger memory, because it receives and reads PDFs of up to 20 MB.
exports.resourcesApi = onRequest(
  {
    region: 'australia-southeast1',
    memory: '1GiB',
    concurrency: 4,
    maxInstances: 3,
    timeoutSeconds: 120,
    secrets: [posterAccessKey, posterSecretKey]
  },
  (req, res) =>
    require('./resources-library').handle(req, res, {
      db,
      getAuth,
      origins,
      storage: require('./resource-storage').storage
    })
);

exports.websiteCmsApi = onRequest(
  {
    region: 'australia-southeast1',
    maxInstances: 3,
    secrets: [
      posterAccessKey,
      posterSecretKey,
      galleryAccessKey,
      gallerySecretKey,
      competitionOtpKey
    ]
  },
  async (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.set('X-Content-Type-Options', 'nosniff');
    const origin = req.get('Origin');
    if (origin && origins.has(origin)) {
      res.set('Access-Control-Allow-Origin', origin);
      res.set('Vary', 'Origin');
      res.set('Access-Control-Allow-Headers', 'Authorization, Content-Type, X-Firebase-AppCheck');
      res.set('Access-Control-Allow-Methods', 'GET, PUT, POST, PATCH, OPTIONS');
    }
    if (req.method === 'OPTIONS')
      return res.status(origin && origins.has(origin) ? 204 : 403).end();
    try {
      if (req.path.replace(/\/$/, '') === '/api/gallery/admin/upload')
        return res.status(404).json({ error: 'Use the website gallery upload route.' });
      if (/^\/api\/gallery(?:\/|$)/.test(req.path)) {
        try {
          return await require('./gallery-api').handle(req, res, { db, editorFor, origins });
        } catch (e) {
          return res
            .status(e.status || 503)
            .json({ error: e.status ? e.message : 'Gallery is temporarily unavailable.' });
        }
      }
      if (req.path.replace(/\/$/, '') === '/api/notification-settings')
        return require('./notification-settings').handle(req, res, { db, getAuth, origins });
      if (req.path.replace(/\/$/, '') === '/api/sms-settings')
        return require('./sms-settings').handle(req, res, { db, getAuth, origins });
      if (req.path.replace(/\/$/, '') === '/api/khadim-status' && req.method === 'GET')
        return require('./mwa-ai-settings').status(db, res);
      if (req.path.replace(/\/$/, '') === '/api/khadim-settings')
        return require('./mwa-ai-settings').handle(req, res, { db, getAuth, origins });
      if (req.path.replace(/\/$/, '') === '/api/khadim-notes')
        return require('./mwa-ai-notes').handle(req, res, { db, getAuth, origins });
      if (req.path.replace(/\/$/, '') === '/api/khadim-questions')
        return require('./mwa-ai-questions').handle(req, res, { db, getAuth, origins });
      if (/^\/api\/aalim-board(?:\/|$)/.test(req.path))
        return require('./aalim-board').handle(req, res, {
          db,
          getAuth,
          origins,
          verifyAppCheck: async (token) => {
            try {
              await getAppCheck().verifyToken(token || '');
            } catch {
              throw Object.assign(
                Error('Refresh the page to complete the MWA security check, then try again.'),
                { status: 403 }
              );
            }
          }
        });
      if (/^\/api\/my-mwa(?:\/|$)/.test(req.path))
        return require('./my-mwa-api').handle(req, res, { db, getAuth, origins });
      if (req.path.replace(/\/$/, '') === '/api/membership-info')
        return require('./membership-public').serve(db, req, res);
      if (req.path.replace(/\/$/, '') === '/api/membership-unsubscribe')
        return require('./membership-unsubscribe').serve(db, req, res);
      if (/^\/api\/membership(?:\/|$)/.test(req.path))
        return require('./membership-api').handle(req, res, { db, getAuth, origins });
      if (/^\/api\/form-insights(?:\/|$)/.test(req.path))
        return require('./form-insights').handle(req, res, { db, getAuth, origins });
      if (/^\/api\/insights-detail(?:\/|$)/.test(req.path))
        return require('./insights-detail-api').handle(req, res, { db, getAuth, origins });
      if (/^\/api\/site-images(?:\/|$)/.test(req.path)) {
        try {
          return await require('./site-images').handle(req, res, { db, editorFor, origins });
        } catch (e) {
          return res.status(e.status || 503).json({
            error: e.status ? e.message : 'Photograph storage is temporarily unavailable.'
          });
        }
      }
      if (req.path === '/api/youtube-feed' && req.method === 'GET')
        return require('./youtube-feed').serve(db, res);
      // The Super Admin clears test records before go-live (#458).
      if (/^\/api\/test-data(?:\/|$)/.test(req.path))
        return require('./test-data').handle(req, res, { db, getAuth, origins });
      if (/^\/api\/registrations(?:\/|$)/.test(req.path))
        return require('./registrations-api').handle(req, res, {
          db,
          getAuth,
          origins,
          competitionSecret: competitionOtpKey.value()
        });
      if (/^\/api\/competitions\/judge-auth(?:\/|$)/.test(req.path))
        return require('./competition-judge-auth').handle(req, res, {
          db,
          getAuth,
          origins,
          secret: competitionOtpKey.value(),
          verifyAppCheck: async (token) => {
            if (!token)
              throw Object.assign(Error('Refresh the page to complete the MWA security check.'), {
                status: 403
              });
            try {
              await getAppCheck().verifyToken(token);
            } catch {
              throw Object.assign(Error('The MWA security check could not be verified.'), {
                status: 403
              });
            }
          },
          sendEmail: (mail) => require('./enquiries-gmail').sendServiceNotice(db, mail)
        });
      if (/^\/api\/competitions\/verify(?:\/|$)/.test(req.path))
        return require('./competition-verification').handle(req, res, {
          db,
          getAuth,
          origins,
          secret: competitionOtpKey.value(),
          verifyAppCheck: async (token) => {
            if (!token)
              throw Object.assign(Error('Refresh the page to complete the MWA security check.'), {
                status: 403
              });
            try {
              await getAppCheck().verifyToken(token);
            } catch {
              throw Object.assign(Error('The MWA security check could not be verified.'), {
                status: 403
              });
            }
          },
          sendEmail: (mail) => require('./enquiries-gmail').sendServiceNotice(db, mail)
        });
      if (/^\/api\/competitions(?:\/|$)/.test(req.path))
        return require('./competitions-api').handle(req, res, {
          db,
          getAuth,
          origins,
          competitionSecret: competitionOtpKey.value(),
          verifyAppCheck: async (token) => {
            if (!token)
              throw Object.assign(Error('Refresh the page to complete the MWA security check.'), {
                status: 403
              });
            try {
              await getAppCheck().verifyToken(token);
            } catch {
              throw Object.assign(Error('The MWA security check could not be verified.'), {
                status: 403
              });
            }
          }
        });
      if (/^\/api\/niaz(?:\/|$)/.test(req.path))
        return require('./niaz-api').handle(req, res, { db, getAuth, origins });
      if (/^\/api\/reciters(?:\/|$)/.test(req.path))
        return require('./reciters-api').handle(req, res, { db, getAuth, origins });
      if (/^\/api\/volunteers(?:\/|$)/.test(req.path))
        return require('./volunteers-api').handle(req, res, { db, getAuth, origins });
      if (/^\/api\/enquiries(?:\/|$)/.test(req.path))
        return require('./enquiries-api').handle(req, res, { db, getAuth, origins });
      const socialRoute = req.path.replace(/\/$/, '').endsWith('/social-moderation');
      if (socialRoute) {
        const actor = await editorFor(req, 'social-media');
        if (!actor)
          return res.status(401).json({ error: 'Sign in with an approved MWA admin account.' });
        if (req.method === 'GET') {
          const [content, moderation] = await Promise.all([
            db.doc('websiteContent/main').get(),
            db.doc('calendarSettings/socialModeration').get()
          ]);
          const hidden = moderation.exists ? moderation.data().hiddenPostIds || [] : [];
          const posts = selectedPosts(
            content.exists ? content.data().document?.content : model.defaults.content
          ).map((post) => ({ ...post, hidden: hidden.includes(post.id) }));
          return res.json({ sources, posts });
        }
        if (req.method !== 'PUT') return res.status(405).json({ error: 'Method not allowed.' });
        if (!origin || !origins.has(origin))
          return res.status(403).json({ error: 'Request origin is not allowed.' });
        if (!req.is('application/json'))
          return res.status(415).json({ error: 'Use a JSON visibility setting.' });
        try {
          cleanVisibility(req.body);
        } catch {
          return res.status(400).json({ error: 'Choose a valid post and visibility.' });
        }
        await setVisibility(db, actor, req.body);
        return res.json({ ok: true });
      }
      const ref = db.doc('websiteContent/main');
      if (req.method === 'GET') {
        const snapshot = await ref.get();
        const record = snapshot.exists ? snapshot.data() : null;
        const stored = record?.document || model.defaults;
        const document = {
          ...model.defaults,
          ...stored,
          content: { ...model.defaults.content, ...stored.content }
        };
        return res.json({
          document,
          revision: record?.revision || 0,
          updatedAt: record?.updatedAt || null,
          canEdit: !!(await editorFor(req))
        });
      }
      if (req.method !== 'PUT') return res.status(405).json({ error: 'Method not allowed.' });
      if (!origin || !origins.has(origin))
        return res.status(403).json({ error: 'Request origin is not allowed.' });
      const editor = await editorFor(req);
      if (!editor)
        return res.status(401).json({ error: 'Sign in with an approved MWA admin account.' });
      if (!req.is('application/json'))
        return res.status(415).json({ error: 'Use a JSON content document.' });
      const input = req.body;
      if (!input || !Number.isSafeInteger(input.revision) || input.revision < 0)
        return res.status(400).json({ error: 'A valid content revision is required.' });
      const previousContent = await ref.get();
      const document = validateContent({
        ...input.document,
        content: {
          ...(previousContent.exists ? previousContent.data().document?.content : {}),
          ...input.document?.content
        }
      });
      if (!document)
        return res
          .status(400)
          .json({ error: 'Check the content fields, logo and colour settings.' });
      const timestamp = new Date().toISOString();
      let revision;
      try {
        revision = await db.runTransaction(async (transaction) => {
          const current = await transaction.get(ref);
          const existing = current.exists ? current.data().revision : 0;
          if (existing !== input.revision)
            throw Object.assign(new Error('revision-conflict'), { conflict: true });
          const next = existing + 1;
          transaction.set(ref, {
            document,
            revision: next,
            updatedAt: timestamp,
            updatedBy: editor.uid
          });
          transaction.set(db.doc('calendarSettings/websiteAppearance'), {
            palette: document.palette,
            mode: document.mode,
            customPrimary: document.customPrimary,
            useCustomPrimary: document.useCustomPrimary,
            logo: document.logo,
            websiteUrl: 'https://mwa-community-web.web.app',
            revision: next,
            updatedAt: timestamp
          });
          const previous = current.exists ? current.data().document : model.defaults;
          const changes = {};
          for (const key of ['palette', 'mode', 'customPrimary', 'useCustomPrimary'])
            if (previous?.[key] !== document[key])
              changes[key] = { before: previous?.[key] ?? null, after: document[key] };
          if (previous?.logo !== document.logo)
            changes.logo = { before: 'Previous logo', after: 'Updated logo' };
          for (const [key, value] of Object.entries(document.content))
            if (previous?.content?.[key] !== value)
              changes['content.' + key] = {
                before: previous?.content?.[key] ?? null,
                after: value
              };
          transaction.set(db.collection('auditLog').doc(), {
            module: 'website-cms',
            entityType: 'website',
            entityId: 'main',
            action: 'website.published',
            userId: editor.uid,
            userEmail: (editor.email || '').toLowerCase(),
            timestamp,
            note: 'Published website revision ' + next,
            diff: changes
          });
          return next;
        });
      } catch (error) {
        if (error.conflict)
          return res.status(409).json({
            error:
              'Newer content has been published. Export your draft and reload before publishing.'
          });
        throw error;
      }
      return res.json({ revision, updatedAt: timestamp });
    } catch {
      return res.status(503).json({
        error: 'The website content store is unavailable. Your changes have not been published.'
      });
    }
  }
);

const { mailSecrets } = require('./enquiries-gmail');
exports.enquiriesMailWorker = require('firebase-functions/v2/scheduler').onSchedule(
  {
    schedule: 'every 2 minutes',
    region: 'australia-southeast1',
    timeoutSeconds: 240,
    maxInstances: 1,
    secrets: mailSecrets
  },
  // Also tells the Resident Aalim that questions are waiting on his page (#509).
  async () => {
    const mail = require('./enquiries-gmail'),
      done = await Promise.allSettled([
        mail.run(db),
        require('./aalim-board').notify(db, (message) => mail.sendServiceNotice(db, message))
      ]),
      failed = done.find((r) => r.status === 'rejected');
    if (failed) throw failed.reason;
  }
);

// Isolated Expenses Notification Outbox Worker (#179 / VS-6): binds ONLY Gmail OAuth mailSecrets.
exports.expensesWorker = require('firebase-functions/v2/scheduler').onSchedule(
  {
    schedule: 'every 2 minutes',
    region: 'australia-southeast1',
    timeoutSeconds: 240,
    maxInstances: 1,
    concurrency: 1,
    secrets: mailSecrets
  },
  () => require('./expensesNotifications').runExpensesWorker(db)
);

// Scheduled Monthly Reconciliation & Overdue-Approval Reminder Worker (#187 / VS-14):
// Runs 09:00 Australia/Sydney on days 1-5, evaluates 1st Mon-Fri business day (skipping Jan 1),
// and enqueues idempotent digests into _expenseOutbox (zero mail secrets required).
exports.expensesMonthlyReminder = require('firebase-functions/v2/scheduler').onSchedule(
  {
    schedule: '0 9 1-5 * *',
    timeZone: 'Australia/Sydney',
    region: 'australia-southeast1',
    timeoutSeconds: 180,
    maxInstances: 1,
    concurrency: 1
  },
  () => require('./expensesReminders').runExpensesMonthlyReminder(db)
);

exports.insightsMultiSnapshotCleanup = require('firebase-functions/v2/scheduler').onSchedule(
  {
    schedule: 'every 15 minutes',
    region: 'australia-southeast1',
    timeoutSeconds: 240,
    maxInstances: 1,
    concurrency: 1,
    retryCount: 3,
    secrets: [posterAccessKey, posterSecretKey]
  },
  // Also deletes questions asked to Khadim once they are 30 days old (#439), and test records
  // that have been in the Super Admin's bin for 30 days, with their uploaded files (#458). Questions
  // for the Resident Aalim that stay unanswered or off the board go after 90 days (#509).
  async () => {
    const done = await Promise.allSettled([
      require('./insights-multi-cleanup').run(db, {
        enabled: process.env.MWA_INSIGHTS_MULTI_CLEANUP_ENABLED === 'true'
      }),
      require('./mwa-ai-questions').cleanup(db),
      require('./aalim-board').cleanup(db),
      require('./test-data').purge(db)
    ]);
    const failed = done.find((r) => r.status === 'rejected');
    if (failed) throw failed.reason;
  }
);

exports.stripeSandboxWebhook = require('./stripe-sandbox').stripeSandboxWebhook;

Object.assign(exports, require('./donations-runtime'));

const youtubeKey = require('firebase-functions/params').defineSecret('YOUTUBE_DATA_API_KEY');
exports.youtubeFeedRefresh = require('firebase-functions/v2/scheduler').onSchedule(
  {
    schedule: 'every 15 minutes',
    region: 'australia-southeast1',
    timeoutSeconds: 240,
    maxInstances: 1,
    secrets: [youtubeKey]
  },
  () => require('./youtube-feed').refresh(db, youtubeKey.value())
);

const firestore = require('firebase-functions/v2/firestore');
// Warns the old or remaining contact as soon as a verified contact is replaced.
exports.communityContactNotice = firestore.onDocumentCreated(
  {
    document: '_communityContactNotices/{noticeId}',
    region: 'australia-southeast1',
    retry: true,
    secrets: require('./enquiries-gmail').mailSecrets
  },
  async (event) => {
    // A retry never blindly resends: the mail service reconciles by this notice's own key.
    await require('./community-contact-change').deliver(db, event.params.noticeId, (message) =>
      require('./enquiries-gmail').sendServiceNotice(db, { ...message, service: 'membership' })
    );
  }
);
// #357: emails each new Form Builder response in full to the addresses set on its form.
// A retry never blindly resends: the mail service reconciles each address by its own key.
exports.registrationResponseEmail = firestore.onDocumentCreated(
  {
    document: 'registrationForms/{formId}/responses/{responseId}',
    region: 'australia-southeast1',
    retry: true,
    maxInstances: 3,
    memory: '512MiB', // makes a PDF for each child (#449)
    secrets: require('./enquiries-gmail').mailSecrets
  },
  async (event) => {
    await require('./registration-response-email').deliver(
      db,
      event.params.formId,
      event.params.responseId
    );
  }
);
exports.onNiazEventChanged = firestore.onDocumentWritten(
  { document: 'events/{eventId}', region: 'australia-southeast1', retry: true },
  async (event) => {
    const latest = await db.doc('events/' + event.params.eventId).get();
    const lifecycle = require('./niaz-lifecycle');
    await lifecycle.triggerAction(db, 'event', event.params.eventId, () =>
      lifecycle.onEventChanged(
        db,
        event.params.eventId,
        event.data.before.data(),
        latest.exists ? latest.data() : undefined
      )
    );
    if (latest.exists)
      await lifecycle.triggerAction(db, 'annual-carryover', event.params.eventId, () =>
        require('./niaz-carryover').carryoverForEvent(db, event.params.eventId, latest.data())
      );
  }
);
exports.niazSandboxDonationProjection = firestore.onDocumentWritten(
  { document: '_stripeSandboxDonations/{donationId}', region: 'australia-southeast1', retry: true },
  async (event) => {
    if (!event.data.after.exists) return;
    // A delayed delivery re-reads the source to avoid replaying older settlement state.
    const source = await event.data.after.ref.get();
    if (source.exists) {
      const lifecycle = require('./niaz-lifecycle');
      await lifecycle.triggerAction(db, 'sandbox-donation', event.params.donationId, () =>
        lifecycle.projectSandboxDonation(db, event.params.donationId, source.data())
      );
    }
  }
);
exports.niazReminderPreparation = require('firebase-functions/v2/scheduler').onSchedule(
  {
    schedule: 'every 60 minutes',
    region: 'australia-southeast1',
    timeoutSeconds: 240,
    maxInstances: 1
  },
  () => require('./niaz-lifecycle').prepareNotices(db)
);
exports.niazAnnualCarryoverScan = require('firebase-functions/v2/scheduler').onSchedule(
  {
    schedule: 'every 60 minutes',
    region: 'australia-southeast1',
    timeoutSeconds: 240,
    maxInstances: 1,
    concurrency: 1
  },
  () => require('./niaz-carryover').scanExistingEvents(db)
);
exports.membershipStandingPreparation = require('firebase-functions/v2/scheduler').onSchedule(
  {
    schedule: 'every 30 minutes',
    timeZone: 'Australia/Sydney',
    region: 'australia-southeast1',
    timeoutSeconds: 240,
    maxInstances: 1,
    concurrency: 1
  },
  () =>
    require('./membership-alerts').track(db, 'standing', () =>
      require('./membership-standing-automation').run(db)
    )
);
exports.membershipRenewalRollover = require('firebase-functions/v2/scheduler').onSchedule(
  {
    schedule: 'every 5 minutes',
    timeZone: 'Australia/Sydney',
    region: 'australia-southeast1',
    timeoutSeconds: 240,
    maxInstances: 1,
    concurrency: 1
  },
  () =>
    require('./membership-alerts').track(db, 'renewal-payments', () =>
      require('./membership-renewal-payments').rolloverRun(db)
    )
);
exports.membershipRenewalBillPreparation = require('firebase-functions/v2/scheduler').onSchedule(
  {
    schedule: 'every 5 minutes',
    timeZone: 'Australia/Sydney',
    region: 'australia-southeast1',
    timeoutSeconds: 240,
    maxInstances: 1,
    concurrency: 1
  },
  () =>
    require('./membership-alerts').track(db, 'renewal-bills', () =>
      require('./membership-renewal-automation').run(db)
    )
);
exports.membershipNotificationPreparation = require('firebase-functions/v2/scheduler').onSchedule(
  {
    schedule: 'every 30 minutes',
    timeZone: 'Australia/Sydney',
    region: 'australia-southeast1',
    timeoutSeconds: 240,
    maxInstances: 1,
    concurrency: 1
  },
  () =>
    require('./membership-alerts').track(db, 'reminder-preparation', async () => {
      await require('./membership-renewal-automation').run(db);
      return require('./membership-notifications').prepare(db);
    })
);
exports.membershipNotificationWorker = require('firebase-functions/v2/scheduler').onSchedule(
  {
    schedule: 'every 5 minutes',
    region: 'australia-southeast1',
    timeoutSeconds: 240,
    maxInstances: 1,
    concurrency: 1,
    secrets: mailSecrets
  },
  async () => {
    // Receipts and reminders have their own switches; one failing never stops the other.
    const { track } = require('./membership-alerts'),
      attempt = (name, job) => track(db, name, job).catch(() => ({ failed: true }));
    const receipts = await attempt('receipts', () => require('./membership-receipts').run(db));
    const returnLinks = await attempt('return-links', () =>
      require('./membership-return-links').run(db)
    );
    const invitations = await attempt('invitations', () =>
      require('./membership-invitations').run(db)
    );
    const driveInvitations = await attempt('drive-invitations', () =>
      require('./membership-campaigns').run(db)
    );
    const applicants = await attempt('applicant-emails', async () => {
      const result = await require('./membership-applicant-emails').run(db);
      await require('./membership-staff-alert').run(db);
      return result;
    });
    const standing = await attempt('standing-emails', () =>
      require('./membership-standing-emails').run(db)
    );
    return {
      receipts,
      returnLinks,
      invitations,
      driveInvitations,
      applicants,
      standing,
      reminders: await track(db, 'reminders', () => require('./membership-notifications').run(db))
    };
  }
);
// D19: withdrawn applications are kept for two years. Unfinished ones expire through Firestore TTL.
exports.membershipApplicationCleanup = require('firebase-functions/v2/scheduler').onSchedule(
  {
    schedule: 'every 30 minutes',
    region: 'australia-southeast1',
    timeoutSeconds: 240,
    maxInstances: 1,
    concurrency: 1
  },
  () =>
    require('./membership-alerts').track(db, 'application-cleanup', () =>
      require('./membership-application-lifecycle').cleanup(db)
    )
);
// Hourly, so a stopped check is noticed the same morning; it emails at most once a day.
exports.membershipAlertCheck = require('firebase-functions/v2/scheduler').onSchedule(
  {
    schedule: 'every 60 minutes',
    timeZone: 'Australia/Sydney',
    region: 'australia-southeast1',
    timeoutSeconds: 120,
    maxInstances: 1,
    concurrency: 1,
    secrets: mailSecrets
  },
  () => require('./membership-alerts').run(db)
);
exports.niazNotificationWorker = require('firebase-functions/v2/scheduler').onSchedule(
  {
    schedule: 'every 5 minutes',
    region: 'australia-southeast1',
    timeoutSeconds: 240,
    maxInstances: 1,
    concurrency: 1,
    secrets: mailSecrets
  },
  () => require('./niaz-notifications').run(db)
);
// Reciters (#453, #454): emails and SMS to reciters, reminders and drop-out alerts. SMS stays off until
// the Super Admin turns it on in Notification Settings.
const smsToken = defineSecret('DATAFLOWS_API_TOKEN');
exports.reciterNotificationWorker = require('firebase-functions/v2/scheduler').onSchedule(
  {
    schedule: 'every 5 minutes',
    region: 'australia-southeast1',
    timeoutSeconds: 240,
    maxInstances: 1,
    concurrency: 1,
    secrets: [...mailSecrets, smsToken]
  },
  () => require('./reciters-notifications').run(db)
);
// Volunteers (#473, #490): emails and texts to volunteers and Leads, and event lists still to be
// refreshed. Texts stay off until the Super Admin turns them on in Notification Settings.
exports.volunteerNotificationWorker = require('firebase-functions/v2/scheduler').onSchedule(
  {
    schedule: 'every 5 minutes',
    region: 'australia-southeast1',
    timeoutSeconds: 240,
    maxInstances: 1,
    concurrency: 1,
    secrets: [...mailSecrets, smsToken]
  },
  () => require('./volunteers-notifications').run(db)
);
// Automatic community recording (B6): each new submission is matched once, and only while
// MWA_COMMUNITY_RECORDING_ENABLED is 'true'. Retries are safe: a record is never processed twice.
const communityRecorder = (document, kind) =>
  firestore.onDocumentCreated(
    { document, region: 'australia-southeast1', retry: true, maxInstances: 2 },
    async (event) => {
      const Rec = require('./community-recording');
      if (!Rec.flag()) return;
      const id =
        kind === 'registration-response'
          ? require('./community-recording-model').responseId(
              event.params.formId,
              event.params.responseId
            )
          : event.params.id;
      const resolved =
        kind === 'enquiries'
          ? require('./community-recording-model').kindOf('enquiries', event.data?.data())
          : kind;
      await Rec.record(db, resolved, id);
    }
  );
exports.communityRecordNiazSponsor = communityRecorder('niazSponsors/{id}', 'niaz-sponsor');
exports.communityRecordNiazEoi = communityRecorder('niazEOIs/{id}', 'niaz-eoi');
exports.communityRecordEnquiry = communityRecorder('enquiries/{id}', 'enquiries');
exports.communityRecordBooking = communityRecorder('events/{id}', 'event-contact');
exports.communityRecordRegistration = communityRecorder(
  'registrationForms/{formId}/responses/{responseId}',
  'registration-response'
);

exports.competitionNotificationWorker = require('firebase-functions/v2/scheduler').onSchedule(
  {
    schedule: 'every 5 minutes',
    region: 'australia-southeast1',
    timeoutSeconds: 240,
    maxInstances: 1,
    concurrency: 1
  },
  () => require('./competition-notifications').run(db)
);
exports.competitionDeliverableNotice = firestore.onDocumentWritten(
  {
    document: 'competitionDeliverables/{competitionId}/entries/{entryId}/items/{deliverableId}',
    region: 'australia-southeast1',
    retry: true
  },
  async (event) => {
    await require('./competition-notifications').queueDeliverable(
      db,
      event.params.competitionId,
      event.params.entryId,
      event.params.deliverableId,
      event.data.before.data(),
      event.data.after.data()
    );
  }
);
exports.competitionCertificateNotice = firestore.onDocumentWritten(
  {
    document: 'competitionCertificates/{competitionId}/entries/{entryId}/items/{kind}',
    region: 'australia-southeast1',
    retry: true
  },
  async (event) => {
    await require('./competition-notifications').queueCertificate(
      db,
      event.params.competitionId,
      event.params.entryId,
      event.params.kind,
      event.data.before.data(),
      event.data.after.data()
    );
  }
);
exports.registrationInsightsIndex = firestore.onDocumentWritten(
  {
    document: 'registrationForms/{formId}/responses/{responseId}',
    region: 'australia-southeast1',
    retry: true
  },
  async (event) => {
    const insights = require('./form-insights'),
      state = require('./insights-state');
    await require('./competition-notifications').queueEntry(
      db,
      event.params.formId,
      event.params.responseId,
      event.data.before.data(),
      event.data.after.data()
    );
    await state.recordSourceChange(db, event.params.formId);
    if ((await db.doc('_insightsState/config').get()).data()?.enabled === true)
      await insights.indexResponse(db, event.params.formId, event.params.responseId);
  }
);
exports.registrationInsightsFormCatalog = firestore.onDocumentWritten(
  { document: 'registrationForms/{formId}', region: 'australia-southeast1', retry: true },
  async (event) => {
    if (event.data.before.exists === event.data.after.exists) return;
    await require('./insights-state').recordFormCatalogChange(db);
  }
);

// Asked for only when OpenAI is switched on, so other releases do not need the key.
const openAiKey = require('./mwa-ai-openai').on() ? [defineSecret('OPENAI_API_KEY')] : [];
// MWA.ai is a read-only website guide. Explicit activation and model configuration required.
exports.mwaAiChat = require('firebase-functions/v2/https').onCall(
  {
    region: 'australia-southeast1',
    serviceAccount: '178942309467-compute@developer.gserviceaccount.com',
    enforceAppCheck: true,
    secrets: openAiKey,
    maxInstances: 2,
    concurrency: 10,
    // Room for several recordings and spoken replies at once.
    memory: '512MiB',
    // A written reply takes at most about 30 seconds; a spoken one adds its voice.
    timeoutSeconds: 90
  },
  async (request, response) => {
    try {
      return await require('./mwa-ai').handle(request, {
        db,
        send: request.acceptsStreaming ? (part) => response.sendChunk(part) : null,
        token: async () => {
          const credentials = require('firebase-admin/app').applicationDefault();
          return (await credentials.getAccessToken()).access_token;
        }
      });
    } catch (error) {
      if (error instanceof require('firebase-functions/v2/https').HttpsError) throw error;
      throw new (require('firebase-functions/v2/https').HttpsError)(
        'unavailable',
        'MWA Khadim is temporarily unavailable. Please use the website menu.'
      );
    }
  }
);

Object.assign(exports, require('./membership-payment-runtime'));
