// Operator tool for pre-launch synthetic Membership test-activation evidence.
// See "Synthetic payment activation controls" in Website/MEMBERSHIP.md.
//
// Dry run by default: prints a redacted plan and writes nothing. Pass --commit to write.
// Never overwrites: fixtures, permits and history are created once. Revocation only
// changes the active head (history is immutable). No passwords, tokens or secrets.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(path.join(root, 'Website', 'functions', 'package.json'));
const T = require('./membership-test-activation');
const { PRODUCTION_PROJECT } = require('./membership-payment-config');
const { validId } = require('./community-identity');

export const FIXTURE_SCHEMA = 'mwa-synthetic-membership-fixture-v1';
export const PERMIT_SCHEMA = 'mwa-synthetic-membership-permit-v1';
const HOUR = 3600000;
export const MAX_FIXTURE_HOURS = 7 * 24;
export const MAX_PERMIT_HOURS = 24;

const USAGE = `Usage:
  node scripts/membership-test-fixture.mjs fixture --project ${PRODUCTION_PROJECT} --uid UID --person PERSON_ID --membership MEMBERSHIP_ID --approved-by OPERATOR --hours N [--commit]
  node scripts/membership-test-fixture.mjs permit  --project ${PRODUCTION_PROJECT} --application CHECKOUT_KEY --approved-by OPERATOR --hours N [--commit]
  node scripts/membership-test-fixture.mjs revoke  --project ${PRODUCTION_PROJECT} (--fixture-uid UID | --permit-application CHECKOUT_KEY) --approved-by OPERATOR [--commit]
  node scripts/membership-test-fixture.mjs show    --project ${PRODUCTION_PROJECT} --uid UID

Uses Application Default Credentials. Dry run unless --commit is given.
Fixture window <= ${MAX_FIXTURE_HOURS}h; permit window <= ${MAX_PERMIT_HOURS}h and never beyond the fixture.`;

const fail = (message) => {
  throw Object.assign(new Error(message), { operator: true });
};

export function parseArgs(argv) {
  const [command, ...rest] = argv;
  if (!command || command === '--help' || command === 'help') return { help: true };
  if (!['fixture', 'permit', 'revoke', 'show'].includes(command)) fail('Unknown command.');
  const known = {
    '--project': 'project',
    '--uid': 'uid',
    '--person': 'personId',
    '--membership': 'membershipId',
    '--approved-by': 'approvedBy',
    '--hours': 'hours',
    '--application': 'applicationId',
    '--fixture-uid': 'fixtureUid',
    '--permit-application': 'permitApplicationId'
  };
  const options = { command, commit: false };
  for (let i = 0; i < rest.length; i++) {
    const key = rest[i];
    if (key === '--commit') {
      options.commit = true;
      continue;
    }
    if (!known[key] || rest[i + 1] === undefined || rest[i + 1].startsWith('--'))
      fail('Unknown or incomplete option: ' + key);
    options[known[key]] = rest[++i];
  }
  if (options.hours !== undefined) {
    const hours = Number(options.hours);
    if (!Number.isFinite(hours) || hours <= 0) fail('Use a positive number of hours.');
    options.hours = hours;
  }
  return options;
}

export function checkProject(project, env = process.env) {
  if (project !== PRODUCTION_PROJECT)
    fail('Use --project ' + PRODUCTION_PROJECT + ' exactly; other projects are not supported.');
  // An emulator host is allowed only for local rehearsal and must be loopback.
  if (
    env.FIRESTORE_EMULATOR_HOST &&
    !/^(127\.0\.0\.1|localhost):[0-9]+$/.test(env.FIRESTORE_EMULATOR_HOST)
  )
    fail('FIRESTORE_EMULATOR_HOST must be a loopback address.');
  return project;
}

const iso = (ms) => new Date(ms).toISOString();
const data = async (reader, db, p) => {
  const snap = await reader.get(db.doc(p));
  return snap.exists ? snap.data() : undefined;
};

// Read and validate the exact current synthetic identity; returns the fixture document.
export async function buildFixture(db, reader, o, now) {
  for (const [k, label] of [
    ['uid', '--uid'],
    ['personId', '--person'],
    ['membershipId', '--membership'],
    ['approvedBy', '--approved-by']
  ])
    if (!validId(o[k])) fail('Provide a valid ' + label + '.');
  if (!(o.hours > 0 && o.hours <= MAX_FIXTURE_HOURS))
    fail('Fixture --hours must be > 0 and <= ' + MAX_FIXTURE_HOURS + '.');
  const person = await data(reader, db, 'communityPeople/' + o.personId),
    account = await data(reader, db, '_communityAccountLinks/' + o.uid),
    owner = await data(reader, db, '_communityPersonAccounts/' + o.personId),
    member = await data(reader, db, 'memberships/' + o.membershipId);
  if (!person) fail('The person record does not exist.');
  if (person.mergedInto) fail('The person record has been merged.');
  if (account?.status !== 'active' || account.identityAssistancePending)
    fail('The account link is not active and clear.');
  if (account.personId !== o.personId || account.uid !== o.uid)
    fail('The account link is not bound to this person and UID.');
  if (owner?.uid !== o.uid) fail('The person is not owned by this UID.');
  if (member?.personId !== o.personId) fail('The membership is not bound to this person.');
  return {
    schema: FIXTURE_SCHEMA,
    projectId: db.projectId,
    active: true,
    synthetic: true,
    uid: o.uid,
    personId: o.personId,
    membershipId: o.membershipId,
    approvedBy: o.approvedBy,
    approvedAt: iso(now),
    expiresAt: iso(now + o.hours * HOUR),
    identityHash: T.identityHash(person, account)
  };
}

// Bind a permit to the exact persisted open test checkout; returns { permitId, permit, fixture }.
export async function buildPermit(db, reader, o, now) {
  if (!validId(o.applicationId)) fail('Provide a valid --application checkout key.');
  if (!validId(o.approvedBy)) fail('Provide a valid --approved-by.');
  if (!(o.hours > 0 && o.hours <= MAX_PERMIT_HOURS))
    fail('Permit --hours must be > 0 and <= ' + MAX_PERMIT_HOURS + '.');
  const checkout = await data(reader, db, '_membershipStripeCheckouts/' + o.applicationId);
  if (!checkout) fail('No persisted checkout exists for that key. Open the test checkout first.');
  if (checkout.mode !== 'test') fail('The checkout is not a Stripe test-mode checkout.');
  if (checkout.status !== 'open') fail('The checkout is not open; do not pay before the permit.');
  if (!validId(checkout.uid) || !validId(checkout.attemptId) || !validId(checkout.sessionId))
    fail('The checkout is incomplete.');
  if (typeof checkout.feeHash !== 'string' || !/^[a-f0-9]{64}$/.test(checkout.feeHash))
    fail('The checkout fee hash is invalid.');
  const fixtureId = T.fixtureId(checkout.uid),
    fixture = await data(reader, db, '_membershipTestFixtures/' + fixtureId);
  if (!fixture || fixture.active !== true || fixture.schema !== FIXTURE_SCHEMA)
    fail('No active approved fixture exists for the checkout UID.');
  if (!T.windowValid(fixture, now, MAX_FIXTURE_HOURS * HOUR)) fail('The fixture is not current.');
  const target = checkout.target || 'application';
  const source =
    target === 'renewal'
      ? await data(reader, db, 'membershipPeriods/' + checkout.periodId)
      : target === 'reinstatement'
        ? await data(reader, db, 'membershipReinstatements/' + checkout.applicationId.slice(3))
        : await data(reader, db, 'membershipApplications/' + checkout.applicationId);
  const bound =
    source &&
    (target === 'renewal'
      ? source.personId === fixture.personId && source.membershipId === fixture.membershipId
      : source.applicantPersonId === fixture.personId &&
        source.applicantUid === fixture.uid &&
        source.membershipId === fixture.membershipId);
  if (!bound) fail('The checkout is not bound to the fixture person and membership.');
  const expires = Math.min(now + o.hours * HOUR, Date.parse(fixture.expiresAt));
  const permit = {
    schema: PERMIT_SCHEMA,
    projectId: db.projectId,
    active: true,
    uid: checkout.uid,
    personId: fixture.personId,
    membershipId: fixture.membershipId,
    fixtureId,
    approvedBy: o.approvedBy,
    approvedAt: iso(Math.max(now, Date.parse(fixture.approvedAt))),
    expiresAt: iso(expires),
    target,
    applicationId: checkout.applicationId,
    attemptId: checkout.attemptId,
    sessionId: checkout.sessionId,
    feeHash: checkout.feeHash,
    totalCents: checkout.totalCents
  };
  if (!T.windowValid(permit, now, MAX_PERMIT_HOURS * HOUR)) fail('The permit window is invalid.');
  return { permitId: T.permitId(checkout), permit, fixture, fixtureId };
}

// Redacted summary: IDs and windows only, never profile or contact values.
export function summary(kind, id, doc) {
  const keep = [
    'schema',
    'projectId',
    'active',
    'uid',
    'personId',
    'membershipId',
    'fixtureId',
    'target',
    'applicationId',
    'attemptId',
    'sessionId',
    'totalCents',
    'approvedBy',
    'approvedAt',
    'expiresAt',
    'revokedAt',
    'revokedBy'
  ];
  return { kind, id, ...Object.fromEntries(keep.filter((k) => k in doc).map((k) => [k, doc[k]])) };
}

export async function run(db, options, { now = Date.now(), log = console.log } = {}) {
  if (db.projectId !== PRODUCTION_PROJECT)
    fail('The Firestore client is not the canonical project.');
  const write = options.commit === true;
  if (options.command === 'show') {
    if (!validId(options.uid)) fail('Provide a valid --uid.');
    const id = T.fixtureId(options.uid),
      fixture = await data({ get: (ref) => ref.get() }, db, '_membershipTestFixtures/' + id);
    log(
      JSON.stringify(
        fixture ? summary('fixture', id, fixture) : { kind: 'fixture', id, exists: false }
      )
    );
    return { fixtureId: id, exists: Boolean(fixture) };
  }
  if (options.command === 'fixture') {
    return db.runTransaction(async (tx) => {
      const fixture = await buildFixture(db, tx, options, now),
        id = T.fixtureId(options.uid);
      if (await data(tx, db, '_membershipTestFixtures/' + id))
        fail('A fixture already exists for this UID; revoke it and review a new identity instead.');
      log(JSON.stringify({ commit: write, ...summary('fixture', id, fixture) }));
      if (write) tx.create(db.doc('_membershipTestFixtures/' + id), fixture);
      return { fixtureId: id, fixture, written: write };
    });
  }
  if (options.command === 'permit') {
    return db.runTransaction(async (tx) => {
      const { permitId, permit } = await buildPermit(db, tx, options, now);
      if (
        (await data(tx, db, '_membershipTestActivationPermits/' + permitId)) ||
        (await data(tx, db, '_membershipTestActivationHistory/' + permitId))
      )
        fail('A permit already exists for this checkout attempt.');
      const fixture = await data(tx, db, '_membershipTestFixtures/' + permit.fixtureId);
      log(JSON.stringify({ commit: write, ...summary('permit', permitId, permit) }));
      if (write) {
        tx.create(db.doc('_membershipTestActivationPermits/' + permitId), permit);
        tx.create(db.doc('_membershipTestActivationHistory/' + permitId), { fixture, permit });
      }
      return { permitId, permit, written: write };
    });
  }
  if (options.command === 'revoke') {
    if (!validId(options.approvedBy)) fail('Provide a valid --approved-by.');
    if (Boolean(options.fixtureUid) === Boolean(options.permitApplicationId))
      fail('Revoke exactly one of --fixture-uid or --permit-application.');
    return db.runTransaction(async (tx) => {
      let target;
      if (options.fixtureUid) {
        if (!validId(options.fixtureUid)) fail('Provide a valid --fixture-uid.');
        target = '_membershipTestFixtures/' + T.fixtureId(options.fixtureUid);
      } else {
        if (!validId(options.permitApplicationId)) fail('Provide a valid --permit-application.');
        const checkout = await data(
          tx,
          db,
          '_membershipStripeCheckouts/' + options.permitApplicationId
        );
        if (!checkout) fail('No checkout exists for that key.');
        target = '_membershipTestActivationPermits/' + T.permitId(checkout);
      }
      const current = await data(tx, db, target);
      if (!current) fail('Nothing to revoke.');
      const change = { active: false, revokedAt: iso(now), revokedBy: options.approvedBy };
      log(JSON.stringify({ commit: write, revoke: target, ...change }));
      // Only the head changes; the immutable history snapshot is untouched.
      if (write) tx.update(db.doc(target), change);
      return { target, written: write };
    });
  }
  fail('Unknown command.');
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    console.log(USAGE);
    return;
  }
  checkProject(options.project);
  const { initializeApp } = require('firebase-admin/app');
  const { getFirestore } = require('firebase-admin/firestore');
  const db = getFirestore(initializeApp({ projectId: options.project }, 'mwa-test-fixture'));
  if (!options.commit) console.log('Dry run: nothing will be written. Add --commit to write.');
  await run(db, options);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  main().catch((error) => {
    console.error(error.operator ? error.message : 'Failed: ' + (error.code || error.message));
    process.exit(1);
  });
