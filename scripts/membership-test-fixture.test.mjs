import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import {
  parseArgs,
  checkProject,
  run,
  MAX_FIXTURE_HOURS,
  MAX_PERMIT_HOURS
} from './membership-test-fixture.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(path.join(root, 'Website', 'functions', 'package.json'));
const T = require('./membership-test-activation');
const { PRODUCTION_PROJECT } = require('./membership-payment-config');
const Evidence = require('./membership-payment-evidence');

// Minimal in-memory Firestore stand-in: enough for the tool and T.check().
function fakeDb(projectId = PRODUCTION_PROJECT) {
  const docs = new Map();
  const ref = (p) => ({ path: p, get: async () => snap(p) });
  const snap = (p) => ({
    exists: docs.has(p),
    data: () => (docs.has(p) ? structuredClone(docs.get(p)) : undefined)
  });
  return {
    projectId,
    docs,
    doc: ref,
    seed: (p, v) => docs.set(p, structuredClone(v)),
    async runTransaction(fn) {
      const writes = [];
      const tx = {
        get: async (r) => snap(r.path),
        create: (r, v) => writes.push(['create', r.path, v]),
        update: (r, v) => writes.push(['update', r.path, v])
      };
      const result = await fn(tx);
      for (const [kind, p, v] of writes) {
        if (kind === 'create' && docs.has(p)) throw Error('already exists: ' + p);
        if (kind === 'update' && !docs.has(p)) throw Error('missing: ' + p);
        docs.set(p, structuredClone(kind === 'update' ? { ...docs.get(p), ...v } : v));
      }
      return result;
    }
  };
}

const NOW = Date.parse('2026-12-15T00:00:00.000Z');
const quiet = () => {};

function seedIdentity(db, id, { withApplication = true } = {}) {
  const uid = 'uid-' + id,
    personId = 'person-' + id,
    membershipId = 'member-' + id;
  db.seed('communityPeople/' + personId, { profile: { firstName: id, lastName: 'Synthetic' } });
  db.seed('_communityAccountLinks/' + uid, {
    status: 'active',
    personId,
    uid,
    verifiedContacts: { email: uid + '@example.invalid' }
  });
  db.seed('_communityPersonAccounts/' + personId, { uid });
  db.seed('memberships/' + membershipId, { personId, status: 'approved_pending_payment' });
  if (withApplication)
    db.seed('membershipApplications/' + id, {
      applicantPersonId: personId,
      applicantUid: uid,
      membershipId,
      state: 'approved_pending_payment'
    });
  const checkout = {
    applicationId: id,
    uid,
    attemptId: 'attempt-' + id,
    feeHash: Evidence.hash({ fee: 14000 }),
    totalCents: 14000,
    sessionId: 'cs_test_' + id,
    status: 'open',
    mode: 'test'
  };
  db.seed('_membershipStripeCheckouts/' + id, checkout);
  return { uid, personId, membershipId, checkout };
}

const options = (uid) => ({
  mode: 'test',
  now: NOW + 1000,
  prelaunchTestActivation: { projectId: PRODUCTION_PROJECT, uids: [uid] }
});
const check = (db, checkout, opts) => db.runTransaction((tx) => T.check(db, tx, checkout, opts));

test('arguments and project guard', () => {
  assert.equal(parseArgs(['--help']).help, true);
  assert.throws(() => parseArgs(['delete']), /Unknown command/);
  assert.throws(() => parseArgs(['fixture', '--uid']), /incomplete/);
  assert.throws(() => parseArgs(['fixture', '--hours', '-1']), /positive/);
  const o = parseArgs(['permit', '--application', 'a1', '--hours', '2', '--commit']);
  assert.deepEqual([o.command, o.applicationId, o.hours, o.commit], ['permit', 'a1', 2, true]);
  assert.throws(() => checkProject('another-project', {}), /exactly/);
  assert.throws(
    () => checkProject(PRODUCTION_PROJECT, { FIRESTORE_EMULATOR_HOST: 'example.com:8080' }),
    /loopback/
  );
  assert.equal(checkProject(PRODUCTION_PROJECT, {}), PRODUCTION_PROJECT);
});

test('documented order activates the approved synthetic checkout exactly', async () => {
  const db = fakeDb(),
    s = seedIdentity(db, 'ordinary'),
    fid = T.fixtureId(s.uid),
    pid = T.permitId(s.checkout);
  const base = { uid: s.uid, personId: s.personId, membershipId: s.membershipId };

  // Dry runs write nothing.
  await run(
    db,
    { command: 'fixture', ...base, approvedBy: 'operator-1', hours: 48 },
    { now: NOW, log: quiet }
  );
  assert.equal(db.docs.has('_membershipTestFixtures/' + fid), false);

  await run(
    db,
    { command: 'fixture', ...base, approvedBy: 'operator-1', hours: 48, commit: true },
    { now: NOW, log: quiet }
  );
  const fixture = db.docs.get('_membershipTestFixtures/' + fid);
  assert.equal(fixture.synthetic, true);
  assert.equal(fixture.identityHash.length, 64);

  // Evidence is incomplete until the permit exists.
  await assert.rejects(
    check(db, s.checkout, options(s.uid)),
    /missing, expired, revoked or changed/
  );

  await run(
    db,
    { command: 'permit', applicationId: 'ordinary', approvedBy: 'operator-1', hours: 6 },
    { now: NOW, log: quiet }
  );
  assert.equal(db.docs.has('_membershipTestActivationPermits/' + pid), false);
  await run(
    db,
    {
      command: 'permit',
      applicationId: 'ordinary',
      approvedBy: 'operator-1',
      hours: 6,
      commit: true
    },
    { now: NOW, log: quiet }
  );
  const history = db.docs.get('_membershipTestActivationHistory/' + pid);
  assert.deepEqual(history.permit, db.docs.get('_membershipTestActivationPermits/' + pid));
  assert.deepEqual(history.fixture, fixture);

  const result = await check(db, s.checkout, options(s.uid));
  assert.deepEqual(result, { fixtureId: fid, permitId: pid, testOnly: true });

  // Never overwritten, and a second permit for the same attempt is refused.
  await assert.rejects(
    run(
      db,
      { command: 'fixture', ...base, approvedBy: 'operator-1', hours: 1, commit: true },
      { now: NOW, log: quiet }
    ),
    /already exists/
  );
  await assert.rejects(
    run(
      db,
      {
        command: 'permit',
        applicationId: 'ordinary',
        approvedBy: 'operator-1',
        hours: 1,
        commit: true
      },
      { now: NOW, log: quiet }
    ),
    /already exists/
  );

  // Revocation changes only the head; history stays as recorded and activation is refused.
  await run(
    db,
    { command: 'revoke', permitApplicationId: 'ordinary', approvedBy: 'operator-1', commit: true },
    { now: NOW + 500, log: quiet }
  );
  assert.equal(db.docs.get('_membershipTestActivationPermits/' + pid).active, false);
  assert.deepEqual(db.docs.get('_membershipTestActivationHistory/' + pid), history);
  await assert.rejects(
    check(db, s.checkout, options(s.uid)),
    /missing, expired, revoked or changed/
  );
});

test('an unapproved account cannot be activated or given a permit', async () => {
  const db = fakeDb(),
    approved = seedIdentity(db, 'approved'),
    other = seedIdentity(db, 'unapproved');
  await run(
    db,
    {
      command: 'fixture',
      uid: approved.uid,
      personId: approved.personId,
      membershipId: approved.membershipId,
      approvedBy: 'operator-1',
      hours: 24,
      commit: true
    },
    { now: NOW, log: quiet }
  );
  await assert.rejects(
    run(
      db,
      {
        command: 'permit',
        applicationId: 'unapproved',
        approvedBy: 'operator-1',
        hours: 2,
        commit: true
      },
      { now: NOW, log: quiet }
    ),
    /No active approved fixture/
  );
  // Not on the server UID allowlist, and no evidence even if it were.
  await assert.rejects(check(db, other.checkout, options(approved.uid)), /no approved pre-launch/);
  await assert.rejects(
    check(db, other.checkout, options(other.uid)),
    /missing, expired, revoked or changed/
  );
});

test('refuses unsafe inputs and states', async () => {
  const db = fakeDb(),
    s = seedIdentity(db, 'guarded');
  const base = {
    command: 'fixture',
    uid: s.uid,
    personId: s.personId,
    membershipId: s.membershipId,
    approvedBy: 'op'
  };
  await assert.rejects(
    run(db, { ...base, hours: MAX_FIXTURE_HOURS + 1 }, { now: NOW, log: quiet }),
    /<= 168/
  );
  await assert.rejects(
    run(db, { ...base, personId: 'person-other', hours: 1 }, { now: NOW, log: quiet }),
    /does not exist/
  );
  await assert.rejects(
    run(fakeDb('other-project'), { ...base, hours: 1 }, { now: NOW, log: quiet }),
    /canonical project/
  );

  await run(db, { ...base, hours: 2, commit: true }, { now: NOW, log: quiet });
  const permit = { command: 'permit', applicationId: 'guarded', approvedBy: 'op', commit: true };
  await assert.rejects(
    run(db, { ...permit, hours: MAX_PERMIT_HOURS + 1 }, { now: NOW, log: quiet }),
    /<= 24/
  );

  db.seed('_membershipStripeCheckouts/guarded', { ...s.checkout, status: 'complete' });
  await assert.rejects(run(db, { ...permit, hours: 1 }, { now: NOW, log: quiet }), /not open/);
  db.seed('_membershipStripeCheckouts/guarded', { ...s.checkout, mode: 'live' });
  await assert.rejects(run(db, { ...permit, hours: 1 }, { now: NOW, log: quiet }), /test-mode/);
  db.seed('_membershipStripeCheckouts/guarded', s.checkout);
  db.seed('membershipApplications/guarded', {
    applicantPersonId: 'someone-else',
    applicantUid: s.uid,
    membershipId: s.membershipId
  });
  await assert.rejects(run(db, { ...permit, hours: 1 }, { now: NOW, log: quiet }), /not bound/);

  // Permit never outlives the fixture.
  db.seed('membershipApplications/guarded', {
    applicantPersonId: s.personId,
    applicantUid: s.uid,
    membershipId: s.membershipId
  });
  await run(db, { ...permit, hours: 20 }, { now: NOW, log: quiet });
  const written = db.docs.get('_membershipTestActivationPermits/' + T.permitId(s.checkout));
  assert.equal(
    written.expiresAt,
    db.docs.get('_membershipTestFixtures/' + T.fixtureId(s.uid)).expiresAt
  );

  // An identity change after approval holds activation.
  db.seed('communityPeople/' + s.personId, {
    profile: { firstName: 'changed', lastName: 'Synthetic' }
  });
  await assert.rejects(
    check(db, s.checkout, options(s.uid)),
    /identity or account binding changed/
  );
});
