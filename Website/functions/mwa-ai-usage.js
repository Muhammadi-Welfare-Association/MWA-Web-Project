'use strict';
// Daily MWA Khadim limits. Counters hold a Sydney date, totals and a day-scoped address hash only.
const { createHash } = require('node:crypto');
const { HttpsError } = require('firebase-functions/v2/https');
const { dateKey } = require('./donation-records');
// Failed replies are given back, so attempts are capped separately to stop retry abuse.
const LIMITS = { site: 500, network: 100, siteAttempts: 1000, networkAttempts: 200, gapMs: 1000 };
const usageDay = (now) => dateKey(now);
function refsFor(db, identity, day) {
  const hash = createHash('sha256')
    .update(day + '|' + identity)
    .digest('hex');
  return [db.doc('_mwaAiUsage/global'), db.doc('_mwaAiUsage/client-' + hash)];
}
const current = (snap, day) => {
  const data = snap.exists && snap.data().day === day ? snap.data() : {};
  const count = data.count || 0;
  return { count, attempts: data.attempts ?? count, lastAt: data.lastAt || 0 };
};
async function reserve(db, identity, now = Date.now()) {
  const day = usageDay(now),
    refs = refsFor(db, identity, day);
  await db.runTransaction(async (tx) => {
    const [site, network] = (await Promise.all(refs.map((ref) => tx.get(ref)))).map((snap) =>
      current(snap, day)
    );
    if (
      site.count >= LIMITS.site ||
      network.count >= LIMITS.network ||
      site.attempts >= LIMITS.siteAttempts ||
      network.attempts >= LIMITS.networkAttempts
    )
      throw new HttpsError(
        'resource-exhausted',
        'MWA Khadim has reached its usage limit. Please use the website menu or try later.'
      );
    // People sharing one Wi-Fi share this pause, so it is short and never called a usage limit.
    if (now - network.lastAt < LIMITS.gapMs)
      throw new HttpsError(
        'resource-exhausted',
        'MWA Khadim is busy. Please wait a moment and send your question again.'
      );
    [site, network].forEach((value, i) =>
      tx.set(refs[i], {
        day,
        count: value.count + 1,
        attempts: value.attempts + 1,
        lastAt: now,
        expiresAt: new Date(now + 2 * 86400000)
      })
    );
  });
  return day;
}
// Gives a failed reply back to both allowances; the attempt stays counted.
async function release(db, identity, day) {
  const refs = refsFor(db, identity, day);
  await db.runTransaction(async (tx) => {
    const snaps = await Promise.all(refs.map((ref) => tx.get(ref)));
    snaps.forEach((snap, i) => {
      if (snap.exists && snap.data().day === day && snap.data().count > 0)
        tx.set(refs[i], { ...snap.data(), count: snap.data().count - 1 });
    });
  });
}
// Spoken replies have their own daily limit inside the site-wide one. Recordings may be repeated
// after a mishearing, so they are capped separately.
const VOICE_LIMITS = { replies: 100, recordings: 200 };
const voiceRef = (db) => db.doc('_mwaAiUsage/voice');
async function reserveVoice(db, kind, now = Date.now()) {
  const day = usageDay(now);
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(voiceRef(db)),
      saved = snap.exists && snap.data().day === day ? snap.data() : {},
      used = { replies: saved.replies || 0, recordings: saved.recordings || 0 };
    if (used.replies >= VOICE_LIMITS.replies || used[kind] >= VOICE_LIMITS[kind])
      throw new HttpsError(
        'resource-exhausted',
        'Voice has reached its limit for today. You can still type your question.'
      );
    used[kind]++;
    tx.set(voiceRef(db), { day, ...used, expiresAt: new Date(now + 2 * 86400000) });
  });
}
module.exports = { LIMITS, VOICE_LIMITS, usageDay, reserve, release, reserveVoice };
