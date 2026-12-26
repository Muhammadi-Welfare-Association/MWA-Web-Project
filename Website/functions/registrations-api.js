const V = require('./responseViewer');
const { createHash, randomUUID } = require('node:crypto');
const { resolveAdmin } = require('./moduleAccess');
const { requireAppCheck } = require('./app-check-gate');
const { OWNER_EMAIL } = require('./adminAccess');
const { midnight, validDate, publicEvent, eventList } = require('./donation-records');
const { bumpSourceVersionTx, formsVersionRef } = require('./insights-state');
const Poster = require('./registration-poster');
const { extractClientIp } = require('./clientIp');
const Attachment = require('./registration-attachment');
const CompetitionIdentity = require('./competition-identity');
const CompetitionAccess = require('./competition-access');
const CompetitionEligibility = require('./competition-eligibility');
const CompetitionQuiz = require('./competition-quiz');
const QuizAttempts = require('./competition-quiz-attempts');
const FormTargets = require('./form-targets');
const model = import('./registration-model.mjs');
const Family = require('./registration-family');
const fault = (status, message) => Object.assign(Error(message), { status });
const hash = (value) => createHash('sha256').update(value).digest('hex');
function text(value, label, max, required = false) {
  if (typeof value !== 'string' || value.length > max || (required && !value.trim()))
    throw fault(400, 'Check ' + label + '.');
  return value.trim();
}
// Shown in the public Registrations list (and so to MWA Khadim): open, listed and not a competition.
function isListed(form) {
  return form?.published === true && form.listed !== false && !form.competitionId;
}
function listing(form, id) {
  const description = form.description || '',
    descriptionRuns = Array.isArray(form.descriptionRuns)
      ? form.descriptionRuns
      : description
        ? [{ text: description, bold: false }]
        : [];
  return {
    id,
    title: form.title,
    description,
    descriptionRuns,
    expiryDate: form.expiryDate,
    expiresAt: form.expiresAt
  };
}
const MAX_NOTIFY_EMAILS = 3;
/** Addresses that receive a full copy of each new response (#357). Admin-only; never public. */
function notifyEmails(value) {
  if (value === undefined || value === null || value === '') return [];
  const list = Array.isArray(value) ? value : String(value).split(/[,;\s]+/);
  const clean = [
    ...new Set(
      list
        .map((item) => (typeof item === 'string' ? item.trim().toLowerCase() : ''))
        .filter(Boolean)
    )
  ];
  if (clean.length > MAX_NOTIFY_EMAILS)
    throw fault(400, 'Enter no more than 3 email addresses for response emails.');
  for (const address of clean)
    if (address.length > 254 || !/^[^\s@,;<>"]+@[^\s@,;<>"]+\.[^\s@,;<>"]+$/.test(address))
      throw fault(400, 'Enter valid email addresses for response emails.');
  return clean;
}
function open(form, time = Date.now()) {
  return form?.published === true && form.expiresAt > new Date(time).toISOString();
}
async function adminFor(req, db, getAuth) {
  const match = /^Bearer (.+)$/.exec(req.get('Authorization') || '');
  if (!match) throw fault(401, 'Sign in with an approved MWA admin account.');
  let token;
  try {
    token = await getAuth().verifyIdToken(match[1], true);
  } catch {
    throw fault(401, 'Your session expired. Please sign in again.');
  }
  const actor = await resolveAdmin(db, token.uid, token, 'form-builder');
  if (!actor) {
    const viewer = await V.resolveViewer(db, token.uid, token);
    if (viewer) return viewer;
    throw fault(403, 'Form Builder access is required to manage registration forms and responses.');
  }
  return actor;
}
function audit(db, tx, actor, id, action, details = {}) {
  tx.create(db.collection('auditLog').doc(), {
    module: 'form-builder',
    entityType: 'registration-form',
    entityId: id,
    action,
    userId: actor.uid,
    userEmail: actor.email,
    timestamp: new Date().toISOString(),
    ...details
  });
}
function exportCutoff(value) {
  if (
    typeof value !== 'string' ||
    !Number.isFinite(Date.parse(value)) ||
    new Date(value).toISOString() !== value ||
    Date.parse(value) > Date.now() + 60000
  )
    throw fault(400, 'Invalid export start time.');
  return value;
}
function responseData(id, data) {
  const { digest, originalAnswers, attachments, ...response } = data;
  return { id, ...response };
}
async function editResponse(db, formId, responseId, input, actor) {
  if (!input || !Number.isSafeInteger(input.editRevision) || input.editRevision < 0)
    throw fault(400, 'A valid response edit revision is required.');
  if (
    !input.answers ||
    typeof input.answers !== 'object' ||
    Array.isArray(input.answers) ||
    Buffer.byteLength(JSON.stringify(input.answers)) > 80000
  )
    throw fault(400, 'Check the size and format of your answers.');
  const ref = db.doc('registrationForms/' + formId + '/responses/' + responseId);
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) throw fault(404, 'Response not found.');
    const current = snap.data();
    if ((current.editRevision || 0) !== input.editRevision)
      throw fault(409, 'This response changed. Reload responses before editing it again.');
    for (const field of current.fields)
      if (
        ['consent', 'image', 'document'].includes(field.type) &&
        JSON.stringify(current.answers[field.id]) !== JSON.stringify(input.answers[field.id])
      )
        throw fault(400, 'Submitted consent and attachments cannot be changed by an admin.');
    const errors = (await model).validateAnswers(current.fields, input.answers);
    if (Object.keys(errors).length) throw fault(400, Object.values(errors)[0]);
    const changedFields = current.fields
      .filter(
        (field) =>
          JSON.stringify(current.answers[field.id]) !== JSON.stringify(input.answers[field.id])
      )
      .map((field) => field.id);
    if (!changedFields.length) return { response: responseData(responseId, current) };
    const update = {
      answers: input.answers,
      originalAnswers: current.originalAnswers || current.answers,
      editRevision: input.editRevision + 1,
      editedAt: new Date().toISOString(),
      editedBy: actor.uid
    };
    await bumpSourceVersionTx(tx, db, formId);
    tx.update(ref, update);
    audit(db, tx, actor, formId, 'registration.response_updated', {
      responseId,
      changedFields,
      editRevision: update.editRevision
    });
    return { response: responseData(responseId, { ...current, ...update }) };
  });
}
async function save(db, id, input, actor, posterStorage, reauthorize) {
  if (!input || !Number.isSafeInteger(input.revision) || input.revision < 0)
    throw fault(400, 'A valid form revision is required.');
  if (!validDate(input.expiryDate))
    throw fault(400, 'Choose an expiry date. Forms close at the end of that day in Sydney.');
  const nextDay = new Date(Date.parse(input.expiryDate + 'T00:00:00Z') + 86400000)
    .toISOString()
    .slice(0, 10);
  const expiresAt = new Date(midnight(nextDay)).toISOString();
  if (typeof input.published !== 'boolean')
    throw fault(400, 'Choose whether to publish this form.');
  // #349: an open form can be shared by link only. Older clients don't send `listed`; they keep
  // the earlier behaviour, where every published form is listed.
  if (input.listed !== undefined && typeof input.listed !== 'boolean')
    throw fault(400, 'Choose whether to show this form in the public Registrations list.');
  if (input.posterSize !== undefined && !['small', 'medium', 'large'].includes(input.posterSize))
    throw fault(400, 'Choose a valid poster size.');
  if (
    input.posterAlt !== undefined &&
    (typeof input.posterAlt !== 'string' || input.posterAlt.length > 300)
  )
    throw fault(400, 'Poster description must be no more than 300 characters.');
  if (input.removePoster !== undefined && typeof input.removePoster !== 'boolean')
    throw fault(400, 'Choose whether to remove the poster.');
  if (input.removePoster && input.posterUpload)
    throw fault(400, 'Choose either a replacement poster or remove the current poster.');
  if (input.published && expiresAt <= new Date().toISOString())
    throw fault(400, 'Choose an expiry date that has not passed.');
  let fields, introduction, children, tableColumns;
  try {
    const registrationModel = await model;
    fields = registrationModel.cleanFields(input.fields);
    children = registrationModel.cleanChildren(input.children, fields);
    tableColumns = registrationModel.cleanTableColumns(input.tableColumns, fields);
    introduction = registrationModel.cleanIntroduction(input.description, input.descriptionRuns);
  } catch (error) {
    throw fault(400, error.message);
  }
  const form = {
    title: text(input.title, 'the form title', 160, true),
    ...introduction,
    purpose: text(input.purpose, 'why answers are collected', 1000, true),
    expiryDate: input.expiryDate,
    expiresAt,
    eventId: text(input.eventId ?? '', 'the linked event', 128),
    competitionId: text(input.competitionId ?? '', 'the linked competition', 80),
    competitionPhase: text(input.competitionPhase ?? '', 'the competition phase', 20),
    published: input.published,
    listed: input.listed !== false,
    fields,
    ...(children ? { children } : {}),
    ...(tableColumns.length ? { tableColumns } : {})
  };
  if (children && form.competitionId)
    throw fault(
      400,
      'Competition forms take one entrant, so no question can be asked for each child.'
    );
  if (form.eventId && form.competitionId)
    throw fault(400, 'Choose either an event or a competition.');
  if (form.eventId && !/^[A-Za-z0-9_-]{1,128}$/.test(form.eventId))
    throw fault(400, 'Choose a valid calendar event.');
  if (form.competitionId && !/^[A-Za-z0-9_-]{1,80}$/.test(form.competitionId))
    throw fault(400, 'Choose a valid competition.');
  if (
    (form.competitionPhase && !['registration', 'submission'].includes(form.competitionPhase)) ||
    (form.competitionPhase && !form.competitionId)
  )
    throw fault(400, 'Choose registration or submission for a linked competition form.');
  if (form.competitionId && form.published && !form.competitionPhase)
    throw fault(400, 'Choose the competition stage before publishing this form.');
  form.notifyEmails = notifyEmails(input.notifyEmails);
  if (form.notifyEmails.length && form.competitionId)
    throw fault(400, 'Competition forms use competition notifications, not response emails.');
  const ref = db.doc('registrationForms/' + id);
  let uploadedKey, store, cleanupRef, uploadIntent, image;
  if (input.posterUpload) {
    image = await Poster.validateImage(input.posterUpload);
    store = posterStorage || Poster.storage();
    uploadedKey = Poster.newKey(id);
  }
  let saved;
  try {
    if (uploadedKey) {
      uploadIntent = db.collection('_registrationPosterCleanup').doc();
      await uploadIntent.create({
        key: uploadedKey,
        formId: id,
        state: 'upload_pending',
        createdAt: new Date().toISOString()
      });
      await store.put(uploadedKey, image);
    }
    if (reauthorize) {
      const current = await reauthorize();
      if (current.viewer || current.uid !== actor.uid)
        throw fault(403, 'Form Builder access changed. Sign in again.');
    }
    saved = await db.runTransaction(async (tx) => {
      const current = await tx.get(ref);
      const competition = form.competitionId
        ? await tx.get(db.doc('competitions/' + form.competitionId))
        : null;
      const oldCompetition =
        current.data()?.competitionId && current.data().competitionId !== form.competitionId
          ? await tx.get(db.doc('competitions/' + current.data().competitionId))
          : null;
      const event = form.eventId ? await tx.get(db.doc('events/' + form.eventId)) : null;
      const intent = uploadIntent ? await tx.get(uploadIntent) : null;
      if (
        uploadIntent &&
        (!intent.exists ||
          intent.data().key !== uploadedKey ||
          intent.data().state !== 'upload_pending')
      )
        throw fault(409, 'Poster upload state changed. Reopen the form before saving.');
      // Form Builder access must not expose private calendar bookings.
      if (event && !publicEvent(event.data(), form.eventId))
        throw fault(400, 'Choose a confirmed public calendar event.');
      if (
        form.competitionId &&
        (!competition?.exists || !['draft', 'coming-soon'].includes(competition.data().status))
      )
        throw fault(400, 'Competition forms can be edited only before entries open.');
      for (const linked of [competition, oldCompetition])
        if (
          linked &&
          (!actor.modules?.includes('competitions') ||
            (actor.email !== OWNER_EMAIL && !linked.data().adminUids?.includes(actor.uid)))
        )
          throw fault(403, 'Competition Management access is required for this form.');
      if ((current.exists ? current.data().revision : 0) !== input.revision)
        throw fault(409, 'This form changed. Reopen it before saving.');
      if (
        current.data()?.competitionId &&
        current.data().competitionId !== form.competitionId &&
        oldCompetition &&
        !['draft', 'coming-soon'].includes(oldCompetition.data().status)
      )
        throw fault(409, 'This form is already part of a competition accepting entries.');
      const formsVersion = await (!current.exists
        ? tx.get(formsVersionRef(db))
        : Promise.resolve(null));
      await FormTargets.claim(tx, db, id, current.data(), form);
      const previous = current.data()?.poster,
        alt = input.posterAlt !== undefined ? input.posterAlt.trim() : previous?.alt || '',
        poster = input.removePoster
          ? null
          : uploadedKey
            ? { key: uploadedKey, size: input.posterSize || 'medium', alt }
            : previous
              ? { key: previous.key, size: input.posterSize || previous.size || 'medium', alt }
              : null;
      if (previous?.key && previous.key !== poster?.key) {
        cleanupRef = db.collection('_registrationPosterCleanup').doc();
        tx.create(cleanupRef, {
          key: previous.key,
          formId: id,
          state: 'cleanup_pending',
          createdAt: new Date().toISOString()
        });
      }
      const record = {
        ...form,
        ...(poster ? { poster } : {}),
        revision: input.revision + 1,
        createdAt: current.exists ? current.data().createdAt : new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        updatedBy: actor.uid
      };
      if (formsVersion)
        tx.set(formsVersionRef(db), {
          generation: (formsVersion.data()?.generation || 0) + 1,
          updatedAt: new Date().toISOString()
        });
      if (uploadIntent) tx.delete(uploadIntent);
      tx.set(ref, record);
      tx.create(db.doc('registrationFormVersions/' + id + '/versions/' + String(record.revision)), {
        formId: id,
        revision: record.revision,
        title: record.title,
        description: record.description,
        descriptionRuns: record.descriptionRuns,
        purpose: record.purpose,
        fields: record.fields,
        ...(record.children ? { children: record.children } : {}),
        eventId: record.eventId,
        competitionId: record.competitionId,
        competitionPhase: record.competitionPhase,
        expiryDate: record.expiryDate,
        expiresAt: record.expiresAt,
        published: record.published,
        listed: record.listed,
        recordedAt: record.updatedAt,
        recordedBy: actor.uid
      });
      const publicRef = db.doc('registrationListings/' + id);
      if (isListed(record)) tx.set(publicRef, listing(record, id));
      else tx.delete(publicRef);
      audit(
        db,
        tx,
        actor,
        id,
        record.published ? 'registration.published' : 'registration.draft_saved'
      );
      return {
        form: { id, ...record },
        oldPosterKey: previous?.key && previous.key !== poster?.key ? previous.key : null
      };
    });
  } catch (error) {
    if (uploadIntent)
      throw fault(
        error.status || 503,
        (error.status ? error.message : 'The form save could not be confirmed.') +
          ' Refresh the form; poster cleanup may be pending.'
      );
    throw error;
  }
  if (saved.oldPosterKey) {
    try {
      store = store || posterStorage || Poster.storage();
      await store.remove(saved.oldPosterKey);
      await cleanupRef.delete();
    } catch (error) {
      console.error('Poster cleanup remains pending:', error.name);
      return { form: saved.form, posterCleanupPending: true };
    }
  }
  return { form: saved.form };
}
const familyReceipt = ({ reference, children, total, feeNote }) => ({
  reference,
  children,
  total,
  feeNote
});
async function submit(db, id, input, ip, attachmentStorage, competitionSecurity = {}) {
  if (
    !input ||
    !Number.isSafeInteger(input.revision) ||
    typeof input.requestId !== 'string' ||
    !/^[A-Za-z0-9_-]{16,80}$/.test(input.requestId) ||
    input.website
  )
    throw fault(400, 'Reload the form and check your answers.');
  if (
    !input.answers ||
    typeof input.answers !== 'object' ||
    Array.isArray(input.answers) ||
    Buffer.byteLength(JSON.stringify(input.answers)) > 14000000
  )
    throw fault(400, 'Check the size and format of your answers.');
  if (
    input.children !== undefined &&
    (!Array.isArray(input.children) || Buffer.byteLength(JSON.stringify(input.children)) > 200000)
  )
    throw fault(400, 'Check the size and format of your answers.');
  const responseId = hash(id + ':' + input.requestId),
    digest = hash(
      JSON.stringify({
        revision: input.revision,
        answers: input.answers,
        children: input.children,
        eligibility: input.eligibility,
        guardianVerification: input.guardianVerification
      })
    );
  const formRef = db.doc('registrationForms/' + id),
    ref = formRef.collection('responses').doc(responseId);
  const rateRef = db.doc(
    '_registrationRateLimits/' + hash(ip + ':' + Math.floor(Date.now() / 900000))
  );
  const reference = 'MWA-R-' + responseId.slice(0, 12).toUpperCase();
  const [formBefore, existingBefore, rateBefore] = await Promise.all([
    formRef.get(),
    ref.get(),
    rateRef.get()
  ]);
  if (existingBefore.exists) {
    if (existingBefore.data().digest !== digest)
      throw fault(
        409,
        'This submission reference was already used. Reload before sending different answers.'
      );
    return existingBefore.data().family
      ? familyReceipt(existingBefore.data().family)
      : { reference };
  }
  const form = formBefore.data();
  if (!formBefore.exists || !open(form))
    throw fault(410, 'This form is closed or no longer available.');
  if (form.revision !== input.revision)
    throw fault(409, 'The form changed. Reload it and review your answers.');
  let competition = null,
    identity = null,
    challengeRef = null,
    participantRef = null,
    sessionIdHash = null;
  if (form.competitionId) {
    ({ competition, identity, challengeRef, participantRef, sessionIdHash } =
      await CompetitionAccess.verify(db, form, {
        proof: input.verification,
        authorization: competitionSecurity.authorization,
        getAuth: competitionSecurity.getAuth,
        secret: competitionSecurity.secret
      }));
  }
  const judgeExclusionRef = competition
    ? CompetitionAccess.judgeExclusionRef(db, form.competitionId, competition.config, identity)
    : null;
  if (judgeExclusionRef) CompetitionAccess.rejectAssignedJudge(await judgeExclusionRef.get());
  if ((rateBefore.data()?.count || 0) >= 10)
    throw fault(429, 'Too many forms were submitted recently. Please try again later.');
  const registrationModel = await model;
  if (form.children) {
    const errors = registrationModel.validateFamily(
        form.fields,
        input.answers,
        input.children,
        form.children.max
      ),
      child = errors.children.findIndex((list) => Object.keys(list).length);
    if (Object.keys(errors.family).length) throw fault(400, Object.values(errors.family)[0]);
    if (child >= 0)
      throw fault(400, `Child ${child + 1}: ${Object.values(errors.children[child])[0]}`);
  } else {
    if (input.children !== undefined)
      throw fault(400, 'The form changed. Reload it and review your answers.');
    const errors = registrationModel.validateAnswers(form.fields, input.answers);
    if (Object.keys(errors).length) throw fault(400, Object.values(errors)[0]);
  }
  if (identity) CompetitionAccess.validateContactAnswers(form.fields, input.answers, identity);
  const eligibility = competition
    ? CompetitionEligibility.validate(competition.config, input.eligibility)
    : null;
  const selectedCategory = eligibility?.categoryId
    ? competition.config.categories.find((row) => row.id === eligibility.categoryId)
    : null;
  const categoryCountRef = selectedCategory
    ? db.doc(
        'competitionCategoryCounts/' + form.competitionId + '/categories/' + selectedCategory.id
      )
    : null;
  const categoryPersonRef = selectedCategory
    ? db.doc(
        'competitionCategoryParticipants/' +
          form.competitionId +
          '/people/' +
          CompetitionIdentity.participantId(
            competitionSecurity.secret,
            form.competitionId,
            selectedCategory.id,
            identity.method + '\0' + identity.contact
          )
      )
    : null;
  let guardianRef = null,
    guardianSessionHash = null;
  if (eligibility?.minor && eligibility.guardianConsent) {
    if (identity?.method === 'email' && eligibility.guardianEmail === identity.contact)
      throw fault(400, 'Use a separate parent or guardian email address.');
    const guardianProof = input.guardianVerification;
    if (
      !guardianProof ||
      typeof guardianProof.challengeId !== 'string' ||
      !/^[A-Za-z0-9_-]{40,50}$/.test(guardianProof.challengeId)
    )
      throw fault(403, 'Verify the parent or guardian email before submitting.');
    guardianSessionHash = CompetitionIdentity.sessionHash(guardianProof.sessionId);
    guardianRef = db.doc('_competitionGuardianChallenges/' + guardianProof.challengeId);
    if (
      !CompetitionEligibility.challengeValid((await guardianRef.get()).data(), {
        competitionId: form.competitionId,
        phase: form.competitionPhase,
        email: eligibility.guardianEmail,
        sessionIdHash: guardianSessionHash
      })
    )
      throw fault(403, 'Guardian verification expired or does not match. Verify again.');
  }
  const fileFields = form.fields.filter(
    (field) =>
      ['image', 'document'].includes(field.type) &&
      input.answers[field.id] != null &&
      input.answers[field.id] !== ''
  );
  if (
    fileFields.length > 4 ||
    fileFields.some((field) => typeof input.answers[field.id]?.data !== 'string')
  )
    throw fault(400, 'Choose up to two images and two PDFs for this form.');
  const familyRows = form.children
    ? await Family.rows(responseId, form.children, input.children, Date.now())
    : null;
  const safeAnswers = { ...input.answers },
    attachments = {},
    uploaded = [];
  const store = fileFields.length ? attachmentStorage || Attachment.storage() : null;
  try {
    for (const field of fileFields) {
      const prepared = await Attachment.prepare(input.answers[field.id]),
        objectKey = Attachment.key(id, responseId, field.id);
      await store.put(objectKey, prepared);
      uploaded.push(objectKey);
      attachments[field.id] = {
        key: objectKey,
        digest: prepared.digest,
        name: prepared.name,
        type: prepared.type,
        size: prepared.size
      };
      safeAnswers[field.id] = {
        fileId: prepared.digest,
        name: prepared.name,
        type: prepared.type,
        size: prepared.size,
        ...(prepared.width ? { width: prepared.width, height: prepared.height } : {})
      };
    }
    let created = false;
    await db.runTransaction(async (tx) => {
      created = false;
      const [formSnap, existing, limit] = await Promise.all([
        tx.get(formRef),
        tx.get(ref),
        tx.get(rateRef)
      ]);
      const competitionSnap = competition
          ? await tx.get(db.doc('competitions/' + form.competitionId))
          : null,
        challengeSnap = challengeRef ? await tx.get(challengeRef) : null,
        participantSnap = participantRef ? await tx.get(participantRef) : null,
        guardianSnap = guardianRef ? await tx.get(guardianRef) : null,
        categoryCountSnap = categoryCountRef ? await tx.get(categoryCountRef) : null,
        categoryPersonSnap = categoryPersonRef ? await tx.get(categoryPersonRef) : null,
        judgeExclusionSnap = judgeExclusionRef ? await tx.get(judgeExclusionRef) : null;
      if (existing.exists) {
        if (existing.data().digest !== digest)
          throw fault(
            409,
            'This submission reference was already used. Reload before sending different answers.'
          );
        return;
      }
      const current = formSnap.data();
      if (!formSnap.exists || !open(current))
        throw fault(410, 'This form is closed or no longer available.');
      if (current.revision !== input.revision)
        throw fault(409, 'The form changed. Reload it and review your answers.');
      if (competition) {
        const active = competitionSnap?.data(),
          maxEntries = active?.config?.eligibility?.maxEntries || 1;
        if (
          !CompetitionIdentity.phaseOpen(active, current.competitionPhase) ||
          !(active.configVersion > 0)
        )
          throw fault(410, 'This competition is not accepting entries.');
        if (active.config?.eligibility?.excludeAssignedJudges) {
          if (!judgeExclusionRef) throw fault(403, 'Verify your email to enter this competition.');
          CompetitionAccess.rejectAssignedJudge(judgeExclusionSnap);
        }
        if (
          challengeRef &&
          !CompetitionIdentity.challengeValid(challengeSnap?.data(), {
            competitionId: current.competitionId,
            phase: current.competitionPhase,
            method: identity.method,
            selectedContact: identity.contact,
            sessionIdHash
          })
        )
          throw fault(403, 'Your contact verification expired. Verify again.');
        const checked = CompetitionEligibility.validate(active.config, input.eligibility);
        if (
          checked?.guardianConsent &&
          identity?.method === 'email' &&
          checked.guardianEmail === identity.contact
        )
          throw fault(400, 'Use a separate parent or guardian email address.');
        if (
          guardianRef &&
          (!checked?.guardianConsent ||
            !CompetitionEligibility.challengeValid(guardianSnap?.data(), {
              competitionId: current.competitionId,
              phase: current.competitionPhase,
              email: checked.guardianEmail,
              sessionIdHash: guardianSessionHash
            }))
        )
          throw fault(403, 'Guardian verification expired or does not match. Verify again.');
        if (checked?.guardianConsent && !guardianRef)
          throw fault(403, 'Verify the parent or guardian email before submitting.');
        const activeCategory = checked?.categoryId
          ? active.config.categories.find((row) => row.id === checked.categoryId)
          : null;
        if (
          checked?.categoryId !== eligibility?.categoryId ||
          !!activeCategory !== !!selectedCategory
        )
          throw fault(409, 'The competition categories changed. Reload before submitting.');
        if (activeCategory) {
          const categoryCount = participantSnap?.data()?.categoryCounts?.[activeCategory.id] || 0;
          const categoryMax = activeCategory.eligibilityOverride?.maxEntries ?? maxEntries;
          if (categoryCount >= categoryMax)
            throw fault(409, 'The entry limit for this category has been reached.');
          if (
            activeCategory.participantLimit != null &&
            !categoryPersonSnap?.exists &&
            (categoryCountSnap?.data()?.count || 0) >= activeCategory.participantLimit
          )
            throw fault(409, 'This category is full.');
        } else if ((participantSnap?.data()?.count || 0) >= maxEntries)
          throw fault(409, 'The entry limit for this verified contact has been reached.');
      }
      const quizAttempt = competition
        ? await QuizAttempts.getForSubmit(
            tx,
            db,
            current.competitionId,
            id,
            participantRef,
            competitionSnap.data().config,
            Date.now()
          )
        : null;
      if ((limit.data()?.count || 0) >= 10)
        throw fault(429, 'Too many forms were submitted recently. Please try again later.');
      const inOrder = (values) =>
        Object.fromEntries(
          current.fields
            .filter((field) => Object.hasOwn(values, field.id))
            .map((field) => [field.id, values[field.id]])
        );
      const answers = inOrder(safeAnswers);
      await bumpSourceVersionTx(tx, db, id);
      const membershipConsent = require('./membership-consent').capture(input);
      const record = {
        ...(membershipConsent ? { membershipConsent } : {}),
        reference,
        digest,
        answers,
        attachments,
        fields: current.fields,
        formTitle: current.title,
        purpose: current.purpose,
        eventId: current.eventId,
        competitionId: current.competitionId || '',
        competitionPhase: current.competitionPhase || '',
        competitionConfigVersion: competitionSnap?.data()?.configVersion || 0,
        contactVerification: identity,
        eligibility: competition
          ? CompetitionEligibility.validate(competitionSnap.data().config, input.eligibility)
          : null,
        guardianVerification: guardianRef
          ? { challengeId: guardianRef.id, verifiedAt: guardianSnap.data().verifiedAt }
          : null,
        revision: current.revision,
        termsRevision: current.revision,
        automaticScore:
          competitionSnap?.data()?.config?.method === 'online-assessment'
            ? CompetitionQuiz.score(competitionSnap.data().config, current, answers)
            : null,
        createdAt: new Date().toISOString()
      };
      if (familyRows) {
        // One transaction: the whole family is saved, or none of it.
        for (const { id: childId, answers: own, ...row } of familyRows) {
          const saved = { ...record, ...row, answers: inOrder({ ...safeAnswers, ...own }) };
          // The parent agreed once, so the consent is recorded once.
          if (row.family.child > 1) delete saved.membershipConsent;
          tx.create(formRef.collection('responses').doc(childId), saved);
        }
      } else tx.create(ref, record);
      if (participantRef) {
        const previous = participantSnap.data() || {},
          categoryCounts = { ...(previous.categoryCounts || {}) };
        if (eligibility?.categoryId)
          categoryCounts[eligibility.categoryId] =
            (categoryCounts[eligibility.categoryId] || 0) + 1;
        tx.set(participantRef, {
          count: (previous.count || 0) + 1,
          categoryCounts,
          competitionId: current.competitionId,
          phase: current.competitionPhase,
          updatedAt: new Date().toISOString()
        });
        tx.create(participantRef.collection('entries').doc(responseId), {
          competitionId: current.competitionId,
          phase: current.competitionPhase,
          formId: id,
          responseId,
          reference,
          createdAt: new Date().toISOString()
        });
      }
      if (categoryPersonRef && !categoryPersonSnap.exists) {
        tx.create(categoryPersonRef, {
          competitionId: current.competitionId,
          categoryId: eligibility.categoryId,
          createdAt: new Date().toISOString()
        });
        tx.set(categoryCountRef, {
          count: (categoryCountSnap.data()?.count || 0) + 1,
          updatedAt: new Date().toISOString()
        });
      }
      QuizAttempts.finish(tx, quizAttempt, Date.now());
      if (challengeRef) tx.update(challengeRef, { status: 'consumed', consumedAt: Date.now() });
      if (guardianRef) tx.update(guardianRef, { status: 'consumed', consumedAt: Date.now() });
      tx.set(rateRef, {
        count: (limit.data()?.count || 0) + 1,
        expiresAt: new Date(Date.now() + 3600000)
      });
      created = true;
    });
    if (!created && store)
      for (const objectKey of uploaded)
        try {
          await store.remove(objectKey);
        } catch (cleanupError) {
          console.error('Registration duplicate attachment cleanup pending:', cleanupError.name);
        }
    return familyRows ? familyReceipt(familyRows[0].family) : { reference };
  } catch (error) {
    if (store)
      for (const objectKey of uploaded)
        try {
          await store.remove(objectKey);
        } catch (cleanupError) {
          console.error('Registration attachment cleanup pending:', cleanupError.name);
        }
    throw error;
  }
}

async function page(collection, query, after) {
  if (after) {
    if (typeof after !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(after))
      throw fault(400, 'Invalid page reference.');
    const cursor = await collection.doc(after).get();
    if (!cursor.exists) throw fault(400, 'This page is no longer available. Refresh the list.');
    query = query.startAfter(cursor);
  }
  const snap = await query.limit(51).get(),
    docs = snap.docs.slice(0, 50);
  return { docs, next: snap.size > 50 ? docs.at(-1).id : null };
}
async function handle(
  req,
  res,
  { db, getAuth, origins, posterStorage, appCheck, attachmentStorage, competitionSecret }
) {
  try {
    const path = req.path.replace(/^\/api\/registrations/, '').replace(/\/$/, '') || '/';
    if (req.method !== 'GET' && (!origins.has(req.get('Origin')) || !req.is('application/json')))
      throw fault(403, 'Use the MWA website to submit this request.');
    if (path === '/' && req.method === 'GET') {
      const collection = db.collection('registrationListings');
      const { docs, next } = await page(
        collection,
        collection.where('expiresAt', '>', new Date().toISOString()).orderBy('expiresAt'),
        req.query.after
      );
      return res.json({ items: docs.map((doc) => listing(doc.data(), doc.id)), next });
    }
    const publicMatch = /^\/([a-f0-9-]{36})(\/submit|\/poster)?$/.exec(path);
    if (publicMatch) {
      const [, id, action] = publicMatch;
      if (action === '/submit' && req.method === 'POST') {
        await requireAppCheck(req, 'REGISTRATIONS', 'registrations.submit', fault, appCheck);
        return res.status(201).json(
          await submit(db, id, req.body, extractClientIp(req), attachmentStorage, {
            authorization: req.get('Authorization'),
            getAuth,
            secret: competitionSecret
          })
        );
      }
      if (action === '/poster' && req.method === 'GET') {
        const ref = db.doc('registrationForms/' + id),
          before = await ref.get(),
          form = before.data();
        if (!before.exists || !open(form) || !form.poster?.key)
          throw fault(404, 'Poster is not available.');
        const bytes = await (posterStorage || Poster.storage()).get(form.poster.key),
          after = await ref.get(),
          current = after.data();
        if (!after.exists || !open(current) || current.poster?.key !== form.poster.key)
          throw fault(404, 'Poster is not available.');
        res.set('Cache-Control', 'private, no-store');
        res.set('Content-Type', 'image/webp');
        return res.send(bytes);
      }
      if (!action && req.method === 'GET') {
        const snap = await db.doc('registrationForms/' + id).get(),
          form = snap.data();
        if (!snap.exists || !open(form))
          throw fault(410, 'This form is closed or no longer available.');
        let quiz = null;
        if (form.competitionId) {
          const access = await CompetitionAccess.verify(db, form, {
            proof: req.query,
            authorization: req.get('Authorization'),
            getAuth,
            secret: competitionSecret
          });
          quiz = await QuizAttempts.start(
            db,
            form.competitionId,
            id,
            access.participantRef,
            access.competition.config
          );
        }
        let event = null;
        if (form.eventId) {
          const linked = await db.doc('events/' + form.eventId).get();
          event = publicEvent(linked.data(), form.eventId);
        }
        return res.json({
          form: {
            ...listing(form, id),
            ...(form.poster
              ? { poster: { size: form.poster.size, alt: form.poster.alt || '' } }
              : {}),
            purpose: form.purpose,
            fields: form.fields,
            ...(form.children ? { children: form.children } : {}),
            revision: form.revision,
            event
          },
          ...(quiz ? { quiz } : {})
        });
      }
      throw fault(405, 'Method not allowed.');
    }
    const actor = await adminFor(req, db, getAuth);
    if (path === '/admin/session' && req.method === 'GET')
      return res.json({ viewer: !!actor.viewer });
    if (path === '/admin/viewers') {
      if (actor.viewer || actor.email !== 'admin@muhammadiwelfare.org.au')
        throw fault(403, 'Only Super Admin can manage event viewers.');
      if (req.method === 'GET') {
        let q = db.collection('_responseViewers').orderBy('__name__');
        if (req.query.after) {
          if (
            typeof req.query.after !== 'string' ||
            !/^[^\s/@]+@[^\s/@]+\.[^\s/@]+$/.test(req.query.after)
          )
            throw fault(400, 'Invalid page reference.');
          q = q.startAfter(req.query.after);
        }
        const snap = await q.limit(51).get(),
          docs = snap.docs.slice(0, 50);
        return res.json({
          items: docs.map((d) => ({ email: d.id, ...d.data() })),
          next: snap.size > 50 ? docs.at(-1).id : null
        });
      }
      if (req.method !== 'POST') throw fault(405, 'Method not allowed.');
      const email = String(req.body.email || '')
        .trim()
        .toLowerCase();
      if (!/^[^\s/@]+@[^\s/@]+\.[^\s/@]+$/.test(email)) throw fault(400, 'Enter a valid email.');
      const ref = db.doc('_responseViewers/' + email),
        eventId = req.body.eventId,
        formIds = req.body.formIds,
        fields = req.body.fields;
      if (!req.body.revoke) {
        if (
          typeof eventId !== 'string' ||
          !Array.isArray(formIds) ||
          !formIds.length ||
          formIds.length > 30 ||
          new Set(formIds).size !== formIds.length ||
          !Number.isFinite(Date.parse(req.body.expiresAt)) ||
          Date.parse(req.body.expiresAt) <= Date.now()
        )
          throw fault(400, 'Choose one event, forms and a future expiry.');
        if ((await db.doc('adminAllowlist/' + email).get()).exists)
          throw fault(400, 'Existing admins must use module permissions.');
        for (const id of formIds) {
          if (!/^[a-f0-9-]{36}$/.test(id)) throw fault(400, 'Invalid form.');
          const form = (await db.doc('registrationForms/' + id).get()).data();
          if (
            !form ||
            form.eventId !== eventId ||
            !Array.isArray(fields?.[id]) ||
            fields[id].some((key) => !form.fields.some((f) => f.id === key))
          )
            throw fault(400, 'Choose permitted fields from forms belonging to one event.');
        }
      }
      await db.runTransaction(async (tx) => {
        const old = await tx.get(ref);
        if ((old.data()?.revision || 0) !== (req.body.revision || 0))
          throw fault(409, 'Access changed. Refresh first.');
        tx.set(
          ref,
          req.body.revoke
            ? { ...old.data(), revoked: true, revision: (old.data()?.revision || 0) + 1 }
            : {
                eventId,
                formIds,
                fields,
                expiresAt: new Date(req.body.expiresAt).toISOString(),
                uid: null,
                revoked: false,
                revision: (old.data()?.revision || 0) + 1
              }
        );
        audit(
          db,
          tx,
          actor,
          email,
          req.body.revoke ? 'registration.viewer_revoked' : 'registration.viewer_assigned'
        );
      });
      return res.json({ ok: true });
    }
    if (actor.viewer) {
      if (path === '/admin' && req.method === 'GET') {
        const docs = await Promise.all(
          actor.grant.formIds.map((id) => db.doc('registrationForms/' + id).get())
        );
        return res.json({
          items: docs
            .filter((d) => d.exists && V.permitted(actor.grant, d.id, d.data()))
            .map((d) => ({
              id: d.id,
              title: d.data().title,
              eventId: d.data().eventId,
              grantRevision: actor.grant.revision,
              fields: V.project(actor.grant, d.id, { fields: d.data().fields }).fields,
              // Only the columns this viewer may already read.
              tableColumns: (d.data().tableColumns || []).filter((id) =>
                (actor.grant.fields?.[d.id] || []).includes(id)
              )
            })),
          next: null
        });
      }
      const permittedRoute = /^\/admin\/([a-f0-9-]{36})\/(responses|export)$/.exec(path);
      if (
        !permittedRoute ||
        (permittedRoute[2] === 'responses' ? req.method !== 'GET' : req.method !== 'POST')
      )
        throw fault(403, 'Only assigned event responses and downloads are available.');
      if (
        Number(req.method === 'GET' ? req.query.grantRevision : req.body?.grantRevision) !==
        actor.grant.revision
      )
        throw fault(
          409,
          'Your access changed. Refresh the form list before viewing or downloading responses.'
        );
      const f = (await db.doc('registrationForms/' + permittedRoute[1]).get()).data();
      if (!V.permitted(actor.grant, permittedRoute[1], f))
        throw fault(403, 'This form is not assigned to you.');
    }

    const adminFile =
      /^\/admin\/([a-f0-9-]{36})\/responses\/([a-f0-9]{64})\/files\/([A-Za-z0-9_-]{1,128})$/.exec(
        path
      );
    if (adminFile && req.method === 'GET') {
      if (actor.viewer) throw fault(403, 'Form Builder access is required.');
      const [, formId, responseId, fieldId] = adminFile,
        doc = await db.doc('registrationForms/' + formId + '/responses/' + responseId).get(),
        file = doc.data()?.attachments?.[fieldId];
      if (!doc.exists || !file) throw fault(404, 'Attachment not found.');
      const bytes = await (attachmentStorage || Attachment.storage()).get(file.key);
      res.set('Cache-Control', 'private, no-store');
      res.set('X-Content-Type-Options', 'nosniff');
      res.set('Content-Type', 'application/octet-stream');
      res.set('Content-Disposition', 'attachment; filename="mwa-submission-image"');
      return res.send(bytes);
    }
    const adminPoster = /^\/admin\/([a-f0-9-]{36})\/poster$/.exec(path);
    if (adminPoster && req.method === 'GET') {
      const ref = db.doc('registrationForms/' + adminPoster[1]),
        before = await ref.get(),
        form = before.data();
      if (!before.exists || !form.poster?.key) throw fault(404, 'Poster is not available.');
      const bytes = await (posterStorage || Poster.storage()).get(form.poster.key),
        after = await ref.get();
      if (!after.exists || after.data().poster?.key !== form.poster.key)
        throw fault(404, 'Poster is not available.');
      const current = await adminFor(req, db, getAuth);
      if (current.viewer || current.uid !== actor.uid)
        throw fault(403, 'Form Builder access is required.');
      res.set('Cache-Control', 'private, no-store');
      res.set('Content-Type', 'image/webp');
      return res.send(bytes);
    }
    if (path === '/admin/events' && req.method === 'GET') {
      if (req.query.eventId) {
        const eventId = text(req.query.eventId, 'the event reference', 128, true),
          snap = await db.doc('events/' + eventId).get(),
          event = publicEvent(snap.data(), eventId);
        return res.json({ items: event ? [event] : [], more: false });
      }
      if (req.query.month)
        return res.json(
          await FormTargets.events(
            db,
            req.query.month,
            req.query.currentFormId ? String(req.query.currentFormId) : ''
          )
        );
      return res.json({
        items: await eventList(db, text(req.query.date, 'the event date', 10, true))
      });
    }
    if (path === '/admin/competition-targets' && req.method === 'GET') {
      if (!actor.modules?.includes('competitions'))
        throw fault(403, 'Competition Management access is required.');
      return res.json(
        await FormTargets.competitions(
          db,
          actor,
          req.query.currentFormId ? String(req.query.currentFormId) : ''
        )
      );
    }
    if (path === '/admin' && req.method === 'GET') {
      const collection = db.collection('registrationForms');
      const { docs, next } = await page(
        collection,
        collection.orderBy('createdAt', 'desc'),
        req.query.after
      );
      return res.json({ items: docs.map((doc) => ({ id: doc.id, ...doc.data() })), next });
    }
    if (path === '/admin' && req.method === 'POST')
      return res
        .status(201)
        .json(
          await save(db, randomUUID(), req.body, actor, posterStorage, () =>
            adminFor(req, db, getAuth)
          )
        );
    const editMatch = /^\/admin\/([a-f0-9-]{36})\/responses\/([A-Za-z0-9_-]{1,128})$/.exec(path);
    if (editMatch) {
      if (req.method !== 'PUT') throw fault(405, 'Method not allowed.');
      return res.json(await editResponse(db, editMatch[1], editMatch[2], req.body, actor));
    }
    const match = /^\/admin\/([a-f0-9-]{36})(\/responses|\/export)?$/.exec(path);
    if (!match) throw fault(404, 'Registration endpoint not found.');
    const [, id, action] = match;
    if (!action && req.method === 'GET') {
      if (actor.viewer) throw fault(403, 'Form Builder access is required.');
      const snap = await db.doc('registrationForms/' + id).get();
      if (!snap.exists) throw fault(404, 'Form not found.');
      return res.json({ form: { id, ...snap.data() } });
    }
    if (!action && req.method === 'PUT')
      return res.json(
        await save(db, id, req.body, actor, posterStorage, () => adminFor(req, db, getAuth))
      );
    if (action === '/responses' && req.method === 'GET') {
      if (!(await db.doc('registrationForms/' + id).get()).exists)
        throw fault(404, 'Form not found.');
      const collection = db.collection('registrationForms/' + id + '/responses');
      let query = collection.orderBy('createdAt', 'desc');
      if (req.query.asOf !== undefined)
        query = query.where('createdAt', '<=', exportCutoff(req.query.asOf));
      const { docs, next } = await page(collection, query, req.query.after);
      if (actor.viewer)
        await db.runTransaction(async (tx) => audit(db, tx, actor, id, 'registration.viewer_read'));
      return res.json({
        items: docs.map((doc) =>
          actor.viewer
            ? V.project(actor.grant, id, { id: doc.id, ...doc.data() })
            : responseData(doc.id, doc.data())
        ),
        next
      });
    }
    if (action === '/export' && req.method === 'POST') {
      const asOf = exportCutoff(req.body?.asOf),
        count = req.body?.count,
        filtered = req.body?.filtered ?? false;
      if (!Number.isSafeInteger(count) || count < 0 || count > 20000)
        throw fault(400, 'Invalid response export count.');
      if (typeof filtered !== 'boolean')
        throw fault(400, 'Invalid response export filter setting.');
      await db.runTransaction(async (tx) => {
        if (!(await tx.get(db.doc('registrationForms/' + id))).exists)
          throw fault(404, 'Form not found.');
        audit(db, tx, actor, id, 'registration.export_prepared', {
          format: req.body?.format === 'pdf' ? 'pdf' : 'xlsx',
          reportedCount: count,
          asOf,
          filtered
        });
      });
      return res.json({ ok: true });
    }
    throw fault(405, 'Method not allowed.');
  } catch (error) {
    if (!error.status) console.error('Registration service failed', error);
    return res.status(error.status || 503).json({
      error: error.status
        ? error.message
        : 'The registrations service is temporarily unavailable. Please try again.'
    });
  }
}
module.exports = { handle, save, submit, adminFor, open, isListed, notifyEmails };
