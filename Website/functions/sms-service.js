// Shared SMS service through DataFlows (#454). Any module sends through here, so the switch for each
// module, the monthly limit and the protection against sending twice are the same for all of them.
// Mobile numbers and message words are never stored here: only a fingerprint of them.
'use strict';
const { createHash } = require('node:crypto');
const { dateKey } = require('./donation-records');
const API = 'https://sms.dataflows.com.au/api/http',
  SETTINGS = '_smsSettings/main',
  DAY = 86400000,
  TIMEOUT_MS = 20000;
/** Modules that can send SMS. Each one has its own switch, off until the Super Admin turns it on. */
const MODULES = { reciters: 'Speakers & Reciters', volunteers: 'Volunteers' };
/** The longest text that costs one credit. Nothing longer is ever sent (#490). */
const ONE = 160;
const hash = (...parts) => createHash('sha256').update(parts.join('\n')).digest('hex');
const month = (now) => dateKey(new Date(now).toISOString()).slice(0, 7);
const usageRef = (db, now) => db.doc('_smsUsage/' + month(now));
/** 61412345678 for an Australian mobile; anything else is not sent to. */
const recipient = (mobile) =>
  /^\+614\d{8}$/.test(String(mobile || '')) ? String(mobile).slice(1) : '';

// ── Message words ───────────────────────────────────────────────────────────
const GSM = /^[A-Za-z0-9 \r\n@£$¥!"#%&'()*+,\-./:;<=>?_]*$/;
/** Plain letters only: one unusual character more than halves what fits in an SMS. */
const plain = (value) =>
  String(value || '')
    .normalize('NFKD')
    .replace(/[‘’ʼ`´]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[‐-―]/g, '-')
    .replace(/…/g, '...')
    .replace(/[^A-Za-z0-9 @£$¥!"#%&'()*+,\-./:;<=>?_]/g, '')
    .replace(/ {2,}/g, ' ')
    .trim();
/** How many SMS the message is charged as. */
function parts(text) {
  const [one, more] = GSM.test(text) ? [ONE, 153] : [70, 67];
  return text.length <= one ? 1 : Math.ceil(text.length / more);
}

// ── Settings ────────────────────────────────────────────────────────────────
function parse(data = {}) {
  return {
    modules: Object.fromEntries(
      Object.keys(MODULES).map((id) => [id, data.modules?.[id] === true])
    ),
    senderId: typeof data.senderId === 'string' ? data.senderId : '',
    monthlyLimit: Number.isSafeInteger(data.monthlyLimit) ? data.monthlyLimit : 0,
    coordinatorMobiles: Array.isArray(data.coordinatorMobiles) ? data.coordinatorMobiles : [],
    test: data.test || null,
    revision: Number.isSafeInteger(data.revision) ? data.revision : 0,
    updatedAt: data.updatedAt || null
  };
}
const settings = async (db) => parse((await db.doc(SETTINGS).get()).data());
/** A module may text only when its switch, the sender name and the monthly limit are all set. */
const isOn = (value, service) =>
  value.modules[service] === true && !!value.senderId && value.monthlyLimit > 0;

// ── DataFlows ───────────────────────────────────────────────────────────────
/**
 * Their errors often come back as HTTP 200, so `status` decides. `refused` means it was certainly not
 * sent. Anything unclear is an exception, because the SMS may have gone out.
 */
async function call(path, { token, fetch: get = fetch, body } = {}) {
  const response = await get(API + path, {
    method: body ? 'POST' : 'GET',
    headers: {
      Authorization: 'Bearer ' + token,
      Accept: 'application/json',
      ...(body ? { 'Content-Type': 'application/json' } : {})
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
    redirect: 'error',
    signal: AbortSignal.timeout(TIMEOUT_MS)
  });
  if (response.status === 429) return { refused: 'Too many requests. Try again later.' };
  if (response.status >= 500) throw Error('DataFlows answered ' + response.status);
  // A page of HTML with a 4xx code is still a clear refusal.
  const result = await response.json().catch((error) => {
    if (response.status >= 400) return null;
    throw error;
  });
  if (result?.status === 'error')
    return {
      // Their wording may repeat the number, so long runs of digits are removed.
      refused: String(result.message || 'Refused')
        .replace(/\+?\d{6,}/g, '[number]')
        .slice(0, 200)
    };
  if (response.status >= 400) return { refused: 'DataFlows answered ' + response.status };
  if (result?.status !== 'success') throw Error('DataFlows sent an answer we do not recognise.');
  return { data: result.data };
}

/**
 * Sends one SMS, once. The same `key` never sends again, whatever happened the first time.
 * Returns { id, state }: sent, failed (certainly not sent), check (may have gone), limit, no-mobile or off.
 */
async function send(
  db,
  { to, text, key, service },
  { now = Date.now(), token = process.env.DATAFLOWS_API_TOKEN, fetch: get, test = false } = {}
) {
  const number = recipient(to),
    id = hash('sms', service, key),
    ref = db.doc('_smsMessages/' + id),
    usage = usageRef(db, now),
    count = parts(text),
    stamp = () => new Date().toISOString();
  if (!number) return { id: '', state: 'no-mobile' };
  if (count > 1) {
    console.error('An SMS of more than one credit was not sent.', service, text.length);
    return { id: '', state: 'failed' };
  }
  const start = await db.runTransaction(async (tx) => {
    const [found, saved, used] = [
        await tx.get(ref),
        parse((await tx.get(db.doc(SETTINGS))).data()),
        (await tx.get(usage)).data() || {}
      ],
      total = used.parts || 0;
    // Tried before. `attempted` means we stopped part-way, so it may have gone.
    if (found.exists)
      return {
        state: { attempted: 'check', delivered: 'sent' }[found.data().state] || found.data().state
      };
    if (test ? !saved.senderId || !saved.monthlyLimit : !isOn(saved, service))
      return { state: 'off' };
    if (!token) {
      tx.set(
        usage,
        { problem: 'The DataFlows key is not connected.', problemAt: stamp() },
        { merge: true }
      );
      return { state: 'failed' };
    }
    if (total + count > saved.monthlyLimit) {
      tx.set(usage, { month: month(now), blocked: (used.blocked || 0) + 1 }, { merge: true });
      return { state: 'limit' };
    }
    tx.create(ref, {
      service,
      state: 'attempted',
      month: month(now),
      parts: count,
      // Finds this message in DataFlows' own list without keeping the number or the words.
      match: hash('match', number, text.trim()),
      sentAt: now,
      createdAt: stamp()
    });
    tx.set(
      usage,
      { month: month(now), parts: total + count, messages: (used.messages || 0) + 1 },
      { merge: true }
    );
    return { senderId: saved.senderId };
  });
  if (start.state)
    return { id: start.state === 'off' || start.state === 'limit' ? '' : id, state: start.state };
  let answer;
  try {
    answer = await call('/sms/send', {
      token: token.trim(),
      fetch: get,
      body: { recipient: number, sender_id: start.senderId, message: text }
    });
  } catch (error) {
    // Never tried again: it may already be on its way. `refresh` looks for it later.
    console.error('SMS outcome unknown', error.name);
    await ref.update({ state: 'check', updatedAt: stamp() });
    return { id, state: 'check' };
  }
  const charged = Number(answer.data?.sms_count),
    extra = answer.refused
      ? -count
      : Number.isSafeInteger(charged) && charged > 0 && charged < 20
        ? charged - count
        : 0;
  await db.runTransaction(async (tx) => {
    const used = (await tx.get(usage)).data() || {};
    tx.update(ref, {
      state: answer.refused ? 'failed' : 'sent',
      ...(answer.refused ? { reason: answer.refused } : { parts: count + extra }),
      updatedAt: stamp()
    });
    tx.set(
      usage,
      {
        parts: Math.max(0, (used.parts || 0) + extra),
        ...(answer.refused
          ? {
              messages: Math.max(0, (used.messages || 0) - 1),
              problem: answer.refused,
              problemAt: stamp()
            }
          : {})
      },
      { merge: true }
    );
  });
  return { id, state: answer.refused ? 'failed' : 'sent' };
}

// ── Delivery ────────────────────────────────────────────────────────────────
const outcome = (status) =>
  /fail|undeliver|not deliver|reject|expired|block|invalid/i.test(status)
    ? 'failed'
    : /deliver/i.test(status)
      ? 'delivered'
      : '';
/**
 * Looks up messages from the last three days whose result is not known yet. "Delivered" from DataFlows
 * means the phone company accepted it, not that it reached the phone. Returns the ones that changed.
 */
async function refresh(
  db,
  service,
  { now = Date.now(), token = process.env.DATAFLOWS_API_TOKEN, fetch: get } = {}
) {
  if (!token) return [];
  const found = await db
      .collection('_smsMessages')
      .where('service', '==', service)
      .where('state', 'in', ['sent', 'check', 'attempted'])
      .get(),
    waiting = new Map();
  for (const doc of found.docs) {
    const row = doc.data();
    if (now - row.sentAt < 3 * DAY)
      waiting.set(row.match, [...(waiting.get(row.match) || []), doc]);
  }
  const changed = [];
  for (let page = 1; waiting.size && page <= 5; page++) {
    const { data } = await call(`/sms?page=${page}&limit=100`, { token: token.trim(), fetch: get }),
      rows = Array.isArray(data?.data) ? data.data : [];
    for (const row of rows) {
      const match = hash(
          'match',
          String(row.to || '').replace(/\D/g, ''),
          String(row.message || '').trim()
        ),
        docs = waiting.get(match);
      if (!docs) continue;
      waiting.delete(match);
      for (const doc of docs) {
        // Being in their list proves it was sent, even if we never got their answer.
        const state = outcome(String(row.customer_status || '')) || 'sent';
        if (state === doc.data().state) continue;
        await doc.ref.update({ state, updatedAt: new Date().toISOString() });
        changed.push({ id: doc.id, state });
      }
    }
    if (rows.length < 100) break;
  }
  return changed;
}

// ── Limit alerts and the test message ───────────────────────────────────────
/** Emails the Super Admin once at 80% of the month's limit and once when it stops messages. */
async function alertOwner(db, { send: mail, now = Date.now() }) {
  const saved = await settings(db),
    ref = usageRef(db, now),
    used = (await ref.get()).data();
  if (!used || !saved.monthlyLimit) return 0;
  const level =
    used.blocked || used.parts >= saved.monthlyLimit
      ? 'reached'
      : used.parts >= saved.monthlyLimit * 0.8
        ? 'near'
        : '';
  const mark = level && `${level}:${saved.monthlyLimit}`;
  if (!level || (used.alerted || []).includes(mark)) return 0;
  try {
    await mail(db, {
      to: require('./adminAccess').OWNER_EMAIL,
      subject:
        level === 'reached'
          ? 'MWA SMS - Monthly limit reached'
          : 'MWA SMS - 80% of the monthly limit used',
      body:
        `${used.parts} of ${saved.monthlyLimit} SMS have been used this month.\n\n` +
        (level === 'reached'
          ? 'Messages that do not fit in the limit are not sent as SMS. Emails still go out, and coordinators are asked to call people who could not be reached.\n\n'
          : '') +
        'To change the limit, open Tools & Automation, Notification Settings, SMS.',
      key: `sms:limit:${month(now)}:${mark}`,
      service: 'reciters'
    });
  } catch (error) {
    if (!error.deliveryUncertain) throw error;
  }
  await ref.set({ alerted: [...(used.alerted || []), mark] }, { merge: true });
  return 1;
}
/** Sends the test SMS the Super Admin asked for. A request more than an hour old is dropped. */
async function runTest(db, options = {}) {
  const now = options.now || Date.now(),
    { test } = await settings(db);
  if (!test?.to) return null;
  const { state } =
    now - test.at > 3600000
      ? { state: 'failed' }
      : await send(
          db,
          {
            to: test.to,
            text: 'MWA: This is a test SMS from the MWA website.',
            key: 'test:' + test.id,
            service: 'test'
          },
          { ...options, now, test: true }
        );
  await db.runTransaction(async (tx) => {
    const ref = db.doc(SETTINGS),
      current = (await tx.get(ref)).data()?.test;
    // The number is removed as soon as it is no longer needed.
    if (current?.id === test.id) tx.update(ref, { test: { id: test.id, at: test.at, state } });
  });
  return state;
}
module.exports = {
  MODULES,
  ONE,
  SETTINGS,
  plain,
  parts,
  recipient,
  parse,
  settings,
  isOn,
  month,
  usageRef,
  send,
  refresh,
  alertOwner,
  runTest
};
