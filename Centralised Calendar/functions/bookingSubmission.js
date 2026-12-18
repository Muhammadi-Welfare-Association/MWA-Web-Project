const crypto = require('node:crypto');

const AUTH_RATE_LIMIT_MAX = 5;
const AUTH_RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000;
const FALLBACK_IDEMPOTENCY_WINDOW_MS = 5 * 60 * 1000;

function sha256(value) {
  return crypto.createHash('sha256').update(String(value)).digest('hex');
}

function authRateLimitDocId(secret, kind, value) {
  const normalized = String(value || '')
    .trim()
    .toLowerCase();
  if (typeof secret === 'string' && secret.length >= 32) {
    return (
      'auth_' +
      crypto
        .createHmac('sha256', secret)
        .update(`booking-auth-rate\0${kind}\0${normalized}`)
        .digest('hex')
    );
  }
  return 'auth_' + sha256(`booking-auth-rate\0${kind}\0${normalized}`);
}

function createBookingSubmissionService(deps) {
  const {
    db,
    FieldValue,
    Timestamp,
    HttpsError,
    bookingVerification,
    prepareBookingPayload,
    findOverlaps,
    resolveBufferHours,
    refreshConflictNeighborhood,
    issueLink,
    sendAll,
    notify,
    hijriInfoFor,
    dateKeyOf,
    logger
  } = deps;

  return async function createBookingSubmission(data, caller) {
    const { isAdmin: submitterIsAdmin, uid, email, phone } = caller;
    const now = typeof deps.now === 'function' ? deps.now() : Date.now();
    const initialStatus = submitterIsAdmin ? 'confirmed' : 'pending';
    const isAuthPublic = !submitterIsAdmin && !!caller.authenticated;
    const needsVerification = !submitterIsAdmin && !isAuthPublic;
    const {
      prepared: originalPayload,
      venue,
      department,
      overrides
    } = await prepareBookingPayload(data, submitterIsAdmin);

    let boundPayload = originalPayload;
    let authContactVerification = null;
    let authMethod = null;
    let verifiedAuthContact = '';

    if (isAuthPublic) {
      authMethod = caller.authMethod || (email ? 'email' : phone ? 'phone' : null);
      if (!uid || (authMethod !== 'email' && authMethod !== 'phone')) {
        throw new HttpsError(
          'failed-precondition',
          'Verify your selected contact before submitting the booking.'
        );
      }
      if (authMethod === 'email') {
        try {
          verifiedAuthContact = bookingVerification.normalizeEmail(email);
        } catch {
          throw new HttpsError(
            'failed-precondition',
            'Your signed-in account does not have a valid verified email.'
          );
        }
        boundPayload = { ...originalPayload, contactEmail: verifiedAuthContact };
        authContactVerification = {
          method: 'auth-email',
          contact: verifiedAuthContact,
          verifiedAt: new Date(now).toISOString()
        };
      } else {
        try {
          verifiedAuthContact = bookingVerification.normalizePhone(phone);
        } catch {
          throw new HttpsError(
            'failed-precondition',
            'Your signed-in account does not have a valid verified mobile number.'
          );
        }
        boundPayload = { ...originalPayload, contactPhone: verifiedAuthContact };
        authContactVerification = {
          method: 'auth-phone',
          contact: verifiedAuthContact,
          verifiedAt: new Date(now).toISOString()
        };
      }
    }

    const challengeId = needsVerification ? data.verificationChallengeId : null;
    const requestSessionHash = needsVerification
      ? deps.sessionHash(data.verificationSessionId)
      : null;
    if (
      needsVerification &&
      (typeof challengeId !== 'string' || !/^[A-Za-z0-9_-]{40,50}$/.test(challengeId))
    ) {
      throw new HttpsError(
        'failed-precondition',
        'Verify your selected contact before submitting the booking.'
      );
    }

    let idempotencyRef = null;
    let idempotencySessionHash = requestSessionHash;
    let idempotencyTtlMs = 30 * 24 * 60 * 60 * 1000;

    if (challengeId) {
      idempotencyRef = db.collection('_bookingSubmissionKeys').doc(challengeId);
    } else if (isAuthPublic) {
      const rawKey = data.submissionKey;
      idempotencySessionHash = sha256(`auth-uid\0${uid}`);
      if (rawKey !== undefined && rawKey !== null && rawKey !== '') {
        if (typeof rawKey !== 'string' || !/^[A-Za-z0-9_-]{16,100}$/.test(rawKey)) {
          throw new HttpsError(
            'invalid-argument',
            'Invalid submission reference. Reload the form and try again.'
          );
        }
        idempotencyRef = db
          .collection('_bookingSubmissionKeys')
          .doc('auth_' + sha256(`submission-key\0${uid}\0${rawKey}`));
      } else {
        const bucket = Math.floor(now / FALLBACK_IDEMPOTENCY_WINDOW_MS);
        const digest = bookingVerification.payloadDigest(boundPayload);
        idempotencyRef = db
          .collection('_bookingSubmissionKeys')
          .doc('auth_' + sha256(`submission-fallback\0${uid}\0${digest}\0${bucket}`));
        idempotencyTtlMs = 10 * 60 * 1000;
      }
    }

    const challengeRef = challengeId
      ? db.collection('_bookingVerificationChallenges').doc(challengeId)
      : null;
    const rateLimitSecret =
      typeof deps.getRateLimitSecret === 'function' ? deps.getRateLimitSecret() : '';
    const authRateLimitRefs = isAuthPublic
      ? [
          db
            .collection('_bookingVerificationRateLimits')
            .doc(authRateLimitDocId(rateLimitSecret, 'uid', uid)),
          db
            .collection('_bookingVerificationRateLimits')
            .doc(authRateLimitDocId(rateLimitSecret, 'contact', verifiedAuthContact))
        ]
      : [];

    const eventRef = db.collection('events').doc();
    const visibility = submitterIsAdmin
      ? deps.sanitizeVisibility(boundPayload.visibility) || 'private'
      : deps.sanitizeVisibility(boundPayload.visibility) || 'public';
    let result;

    await db.runTransaction(async (tx) => {
      if (idempotencyRef) {
        const existing = await tx.get(idempotencyRef);
        if (existing.exists) {
          const saved = existing.data();
          if (
            !bookingVerification.canReplay(saved, {
              sessionIdHash: idempotencySessionHash,
              payload: boundPayload,
              now
            })
          ) {
            throw new HttpsError(
              'failed-precondition',
              'Booking details changed after verification. Verify the selected contact again.'
            );
          }
          result = {
            id: saved.eventId,
            hasConflict: saved.hasConflict,
            status: 'pending',
            replayed: true
          };
          return;
        }
      }

      let payload = boundPayload;
      let contactVerification = authContactVerification;
      if (challengeRef) {
        const challengeSnapshot = await tx.get(challengeRef);
        const challenge = challengeSnapshot.exists ? challengeSnapshot.data() : null;
        if (
          !challenge ||
          challenge.purpose !== 'public-booking' ||
          challenge.sessionIdHash !== requestSessionHash
        ) {
          throw new HttpsError(
            'failed-precondition',
            'Verify your selected contact again before submitting the booking.'
          );
        }
        let contact;
        try {
          contact = bookingVerification.selectedContact(challenge.method, originalPayload);
        } catch {
          throw new HttpsError(
            'failed-precondition',
            'The selected contact changed. Verify it again before submitting.'
          );
        }
        if (challenge.method === 'mobile') payload = { ...originalPayload, contactPhone: contact };
        if (
          !bookingVerification.isVerifiedChallenge(challenge, {
            method: challenge.method,
            contact,
            payload,
            sessionIdHash: requestSessionHash,
            now
          })
        ) {
          throw new HttpsError(
            'failed-precondition',
            'Booking details or selected contact changed after verification. Verify again.'
          );
        }
        contactVerification = {
          method: challenge.method,
          contact,
          verifiedAt: challenge.verifiedAt
        };
      }

      let rateLimitUpdates = [];
      if (authRateLimitRefs.length) {
        const snapshots = await Promise.all(authRateLimitRefs.map((ref) => tx.get(ref)));
        const windows = snapshots.map((snapshot, index) => {
          const current = snapshot.exists ? snapshot.data() : {};
          const active = Number(current.windowStartedAt) > now - AUTH_RATE_LIMIT_WINDOW_MS;
          return {
            ref: authRateLimitRefs[index],
            count: active ? Number(current.count) || 0 : 0,
            startedAt: active ? current.windowStartedAt : now
          };
        });
        if (windows.some((window) => window.count >= AUTH_RATE_LIMIT_MAX)) {
          throw new HttpsError(
            'resource-exhausted',
            'Too many booking requests were submitted recently. Please wait 15 minutes before trying again.'
          );
        }
        rateLimitUpdates = windows;
      }

      const overlaps = await findOverlaps(
        payload.venueId,
        payload.startAt,
        payload.endAt,
        null,
        tx,
        resolveBufferHours(venue),
        undefined,
        payload.audience
      );
      if (submitterIsAdmin && overlaps.length) {
        throw new HttpsError(
          'failed-precondition',
          'This venue has an overlapping booking. Resolve the clash before confirming an admin booking.'
        );
      }
      const conflictWith = overlaps.map((overlap) => overlap.id);
      const contactEmailVerified =
        contactVerification?.method === 'email' || contactVerification?.method === 'auth-email';
      const contactPhoneVerified =
        contactVerification?.method === 'mobile' || contactVerification?.method === 'auth-phone';
      // The person's own tick only, while switched on; staff never consent on someone's behalf.
      const { membershipConsent: ticked, consentVersion: _version, ...bookingFields } = payload;
      const consent =
        ticked === true &&
        !submitterIsAdmin &&
        process.env.MWA_MEMBERSHIP_CONSENT_ENABLED === 'true'
          ? {
              version: require('./membership-consent.json').version,
              at: new Date(now).toISOString()
            }
          : null;
      const savedBooking = {
        ...bookingFields,
        ...(consent ? { membershipConsent: consent } : {}),
        departmentName: department.name,
        venueName: venue.name,
        status: initialStatus,
        visibility,
        requestedVisibility: visibility,
        hasConflict: overlaps.length > 0,
        conflictWith,
        createdByUid: uid || null,
        contactVerification: contactVerification
          ? {
              method: contactVerification.method,
              contact: contactVerification.contact,
              verifiedAt: contactVerification.verifiedAt
            }
          : null,
        contactEmailVerified,
        contactPhoneVerified,
        createdAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp()
      };
      for (const window of rateLimitUpdates) {
        tx.set(window.ref, {
          count: window.count + 1,
          windowStartedAt: window.startedAt,
          expiresAt: Timestamp.fromMillis(now + AUTH_RATE_LIMIT_WINDOW_MS)
        });
      }
      if (challengeRef)
        tx.update(challengeRef, { status: 'consumed', consumedAt: FieldValue.serverTimestamp() });
      tx.create(eventRef, savedBooking);
      if (deps.deliverSubmission) {
        tx.create(db.collection('_bookingSubmissionJobs').doc(eventRef.id), {
          state: 'pending',
          nextAttempt: now,
          submitterIsAdmin,
          delivery: {},
          createdAt: FieldValue.serverTimestamp()
        });
      }
      if (idempotencyRef) {
        tx.create(idempotencyRef, {
          eventId: eventRef.id,
          sessionIdHash: idempotencySessionHash,
          payloadDigest: bookingVerification.payloadDigest(boundPayload),
          hasConflict: overlaps.length > 0,
          createdAt: FieldValue.serverTimestamp(),
          expiresAt: Timestamp.fromMillis(now + idempotencyTtlMs)
        });
      }
      tx.create(
        db.collection('auditLog').doc(),
        deps.auditEntry({
          entityType: 'event',
          entityId: eventRef.id,
          action: 'submitted',
          userId: uid || null,
          userEmail: uid ? email || payload.contactEmail : payload.contactEmail,
          note: submitterIsAdmin
            ? 'Created and confirmed by an authorised admin.'
            : overlaps.length
              ? 'Submitted as pending with a detected venue overlap.'
              : 'Submitted as pending.'
        })
      );
      result = {
        id: eventRef.id,
        hasConflict: overlaps.length > 0,
        status: initialStatus,
        replayed: false
      };
    });

    if (result.replayed) return result;
    const saved = (await db.collection('events').doc(result.id).get()).data() || {};
    await refreshConflictNeighborhood([{ id: result.id, after: saved }]).catch((error) => {
      logger.error('Booking conflict refresh failed after submission', {
        eventId: result.id,
        error
      });
    });
    if (deps.deliverSubmission) {
      await deps
        .deliverSubmission(result.id)
        .catch(() => logger.error('Booking delivery queued', { eventId: result.id }));
      return { id: result.id, hasConflict: result.hasConflict, status: result.status };
    }
    const hijri = hijriInfoFor(dateKeyOf(saved.startAt), overrides);
    const emailActions = submitterIsAdmin ? null : await issueLink(db, result.id, saved);
    const requesterMail = submitterIsAdmin
      ? notify.decisionRequester(saved, hijri, 'confirmed', 'Created by an authorised admin.')
      : saved.contactEmailVerified
        ? notify.submissionRequester(saved, hijri)
        : null;
    await sendAll([
      requesterMail,
      submitterIsAdmin
        ? null
        : notify.submissionAdmin({ ...saved, id: result.id, emailActions }, hijri, [])
    ]);
    return { id: result.id, hasConflict: result.hasConflict, status: result.status };
  };
}

module.exports = { AUTH_RATE_LIMIT_MAX, AUTH_RATE_LIMIT_WINDOW_MS, createBookingSubmissionService };
