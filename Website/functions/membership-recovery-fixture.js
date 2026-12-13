'use strict';
// Synthetic demo-only native export/import fixture. Never accepts production endpoints.
const assert = require('node:assert/strict'),
  fs = require('node:fs/promises'),
  path = require('node:path'),
  { createHash } = require('node:crypto');
const PROJECT = 'demo-mwa-backup-drill',
  hosts = {
    FIREBASE_AUTH_EMULATOR_HOST: '127.0.0.1:9197',
    FIRESTORE_EMULATOR_HOST: '127.0.0.1:8187',
    FIREBASE_STORAGE_EMULATOR_HOST: '127.0.0.1:9297'
  };
function guard(env = process.env) {
  assert.equal(env.GCLOUD_PROJECT, PROJECT, 'This fixture runs only in the named demo project.');
  for (const [key, value] of Object.entries(hosts))
    assert.equal(env[key], value, 'Missing/unsafe local emulator endpoint: ' + key);
  if (env.STORAGE_EMULATOR_HOST)
    assert.equal(env.STORAGE_EMULATOR_HOST, 'http://' + hosts.FIREBASE_STORAGE_EMULATOR_HOST);
}
const hash = (v) => createHash('sha256').update(v).digest('hex');
async function main() {
  guard();
  const phase = process.argv[2],
    manifestPath = process.argv[3];
  assert.ok(['seed', 'verify'].includes(phase));
  assert.ok(path.isAbsolute(manifestPath));
  const { initializeApp, deleteApp } = require('firebase-admin/app'),
    { getFirestore, Timestamp, GeoPoint } = require('firebase-admin/firestore'),
    { getAuth } = require('firebase-admin/auth'),
    { getStorage } = require('firebase-admin/storage'),
    E = require('./membership-payment-evidence'),
    Budget = require('./membership-source-budget'),
    Fee = require('./membership-fees-model');
  const app = initializeApp(
      { projectId: PROJECT, storageBucket: PROJECT + '.appspot.com' },
      'membership-recovery'
    ),
    db = getFirestore(app),
    auth = getAuth(app),
    bucket = getStorage(app).bucket(),
    password = 'Synthetic-Only.Recovery.2026!',
    uid = 'fixture-member',
    disabledUid = 'fixture-disabled',
    personId = 'fixture-person',
    membershipId = 'fixture-membership',
    fee = Fee.quote('ordinary', 2026, 'new-member'),
    periodId = E.hash([membershipId, 2026]),
    referenceId = E.hash(['manual', 'cash', 'SYNTHETIC-0001']),
    allocationId = E.hash([referenceId, 'fixture-application']),
    returnId = E.hash(['fixture-return']),
    objectPath = 'membership-drill/receipt-000042.bin',
    bytes = Buffer.from([0, 255, 37, 80, 68, 70, 45, 83, 89, 78, 84, 72, 69, 84, 73, 67, 10]),
    at = '2026-08-02T00:00:00.000Z';
  function normalize(value) {
    if (value instanceof Timestamp)
      return { $type: 'timestamp', seconds: value.seconds, nanoseconds: value.nanoseconds };
    if (value instanceof GeoPoint)
      return { $type: 'geopoint', latitude: value.latitude, longitude: value.longitude };
    if (Buffer.isBuffer(value) || value instanceof Uint8Array)
      return { $type: 'bytes', sha256: hash(Buffer.from(value)) };
    if (value?.firestore && typeof value.path === 'string')
      return { $type: 'reference', path: value.path };
    if (Array.isArray(value)) return value.map(normalize);
    if (value && typeof value === 'object')
      return Object.fromEntries(
        Object.keys(value)
          .sort()
          .map((key) => {
            assert.ok(
              !['password', 'passwordHash', 'passwordSalt', 'rawPassword'].includes(key),
              'Credentials must not exist in Firestore.'
            );
            return [key, normalize(value[key])];
          })
      );
    return value;
  }
  async function documents() {
    const out = {};
    async function visit(collections) {
      for (const collection of collections.sort((a, b) => a.path.localeCompare(b.path))) {
        const page = await collection.orderBy('__name__').limit(101).get();
        assert.ok(page.size <= 100);
        for (const doc of page.docs) {
          assert.ok(Object.keys(out).length < 100);
          out[doc.ref.path] = E.hash(normalize(doc.data()));
          await visit(await doc.ref.listCollections());
        }
      }
    }
    await visit(await db.listCollections());
    return Object.fromEntries(Object.entries(out).sort(([a], [b]) => a.localeCompare(b)));
  }
  function authProjection(u) {
    return {
      uid: u.uid,
      email: u.email ?? null,
      emailVerified: u.emailVerified,
      phoneNumber: u.phoneNumber ?? null,
      disabled: u.disabled,
      customClaims: u.customClaims ?? {},
      providers: u.providerData
        .map((p) => ({
          providerId: p.providerId,
          uid: p.uid,
          email: p.email ?? null,
          phoneNumber: p.phoneNumber ?? null
        }))
        .sort((a, b) => a.providerId.localeCompare(b.providerId)),
      createdAt: u.metadata.creationTime
    };
  }
  async function users() {
    const all = await auth.listUsers(10);
    assert.ok(!all.pageToken);
    return Object.fromEntries(
      all.users
        .sort((a, b) => a.uid.localeCompare(b.uid))
        .map((u) => [u.uid, E.hash(authProjection(u))])
    );
  }
  async function authRevocations() {
    const page = await auth.listUsers(10);
    return Object.fromEntries(
      page.users.map((user) => {
        const cutoff = Date.parse(user.tokensValidAfterTime);
        assert.ok(
          Number.isFinite(cutoff) && cutoff >= 0,
          'A native revocation baseline is required.'
        );
        return [user.uid, cutoff];
      })
    );
  }
  async function authFields() {
    const page = await auth.listUsers(10);
    return Object.fromEntries(
      page.users.map((user) => [
        user.uid,
        Object.fromEntries(
          Object.entries(authProjection(user)).map(([key, value]) => [key, E.hash(value)])
        )
      ])
    );
  }
  async function signIn(email) {
    const response = await fetch(
      'http://' +
        hosts.FIREBASE_AUTH_EMULATOR_HOST +
        '/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=synthetic-emulator-key',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password, returnSecureToken: true })
      }
    );
    const value = await response.json();
    return { status: response.status, value };
  }
  async function security() {
    const signed = await signIn('member@example.invalid');
    assert.equal(signed.status, 200);
    assert.equal(signed.value.localId, uid);
    const disabled = await signIn('disabled@example.invalid');
    assert.equal(disabled.status, 400);
    assert.match(disabled.value.error.message, /USER_DISABLED/);
    const docUrl =
      'http://' +
      hosts.FIRESTORE_EMULATOR_HOST +
      '/v1/projects/' +
      PROJECT +
      '/databases/(default)/documents/_communityAccountLinks/';
    assert.equal(
      (await fetch(docUrl + uid, { headers: { Authorization: 'Bearer ' + signed.value.idToken } }))
        .status,
      403
    );
    assert.equal(
      (
        await fetch(docUrl + 'injected', {
          method: 'PATCH',
          headers: {
            Authorization: 'Bearer ' + signed.value.idToken,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ fields: { unsafe: { booleanValue: true } } })
        })
      ).status,
      403
    );
    const storageUrl =
      'http://' + hosts.FIREBASE_STORAGE_EMULATOR_HOST + '/v0/b/' + bucket.name + '/o/';
    assert.equal(
      (await fetch(storageUrl + encodeURIComponent(objectPath) + '?alt=media')).status,
      403
    );
    assert.equal(
      (
        await fetch(storageUrl + encodeURIComponent(objectPath) + '?alt=media', {
          headers: { Authorization: 'Firebase ' + signed.value.idToken }
        })
      ).status,
      403
    );
    assert.equal(
      (
        await fetch(storageUrl.slice(0, -1) + '?uploadType=media&name=injected.bin', {
          method: 'POST',
          headers: {
            Authorization: 'Firebase ' + signed.value.idToken,
            'Content-Type': 'application/octet-stream'
          },
          body: Buffer.from('SYNTHETIC denied')
        })
      ).status,
      403
    );
  }
  try {
    if (phase === 'seed') {
      assert.equal((await db.listCollections()).length, 0, 'Refuse to seed a nonempty emulator.');
      assert.equal(
        (await auth.listUsers(1)).users.length,
        0,
        'Refuse to seed existing Auth users.'
      );
      await auth.createUser({
        uid,
        email: 'member@example.invalid',
        emailVerified: true,
        phoneNumber: '+61400000042',
        password
      });
      await auth.setCustomUserClaims(uid, { memberPortal: true });
      await auth.createUser({
        uid: disabledUid,
        email: 'disabled@example.invalid',
        disabled: true,
        password
      });
      await auth.revokeRefreshTokens(uid);
      await auth.revokeRefreshTokens(disabledUid);
      const rows = {
        ['communityPeople/' + personId]: {
          personId,
          profile: {
            firstName: 'Synthetic',
            lastName: 'Recovery',
            email: 'member@example.invalid',
            mobile: '+61400000042'
          },
          createdAt: Timestamp.fromDate(new Date(at)),
          referenceProbe: db.doc('memberships/' + membershipId),
          locationProbe: new GeoPoint(0, 0),
          bytesProbe: Buffer.from([0, 255, 42])
        },
        ['communityPeople/' + personId + '/activity/interaction-0001']: {
          sourceId: '000001',
          kind: 'synthetic',
          recordedAt: Timestamp.fromDate(new Date(at))
        },
        ['_communityAccountLinks/' + uid]: {
          uid,
          personId,
          status: 'active',
          verifiedContacts: { email: 'member@example.invalid', mobile: '+61400000042' },
          passwordSetupRequired: false
        },
        ['_communityPersonAccounts/' + personId]: { uid },
        ['_communityMembershipIndex/' + personId]: { membershipId },
        ['_membershipNumbers/' + E.hash('000042')]: { membershipId },
        ['memberships/' + membershipId]: {
          membershipId,
          personId,
          membershipNumber: '000042',
          category: 'ordinary',
          status: 'active',
          currentPeriodId: periodId,
          joinedAt: at,
          admissionDecisionId: 'fixture-admission'
        },
        ['membershipPeriods/' + periodId]: {
          periodId,
          membershipId,
          personId,
          feeSnapshot: fee,
          startDate: fee.period.startDate,
          endDate: fee.period.endDate,
          expectedCents: 14000,
          verifiedPaidCents: 14000,
          paymentStatus: 'verified',
          allocationIds: [allocationId]
        },
        ['_membershipPaymentReferences/' + referenceId]: {
          method: 'cash',
          reference: 'SYNTHETIC-0001',
          sourceTotalCents: 15000,
          allocatedCents: 14000,
          returnedExcessCents: 1000,
          excessReturnRevision: 1,
          receivedDate: '2026-08-01',
          verifiedBy: 'synthetic-treasurer',
          verifiedAt: at
        },
        ['_membershipPaymentAllocations/' + allocationId]: {
          allocationId,
          referenceId,
          applicationId: 'fixture-application',
          membershipId,
          personId,
          periodId,
          amountCents: 14000,
          currency: 'AUD',
          method: 'cash',
          verifiedBy: 'synthetic-treasurer',
          verifiedAt: at
        },
        ['_membershipExcessReturns/' + returnId]: {
          returnId,
          referenceId,
          amountCents: 1000,
          currency: 'AUD',
          method: 'cash',
          reason: 'overpayment',
          status: 'verified-return-recorded',
          returnReference: 'SYNTHETIC-RETURN-0001',
          unallocatedFundsVerified: true,
          recordedAt: at
        },
        ['_membershipPaymentRequests/' + returnId]: {
          kind: 'synthetic-recovery-example',
          returnId,
          referenceId,
          before: { sourceTotalCents: 15000, allocatedCents: 14000, returnedExcessCents: 0 },
          after: { returnedExcessCents: 1000 }
        },
        ['_membershipReturnReferences/' +
        E.hash(['manual-excess-return', 'SYNTHETIC-RETURN-0001'])]: {
          returnId,
          referenceId,
          amountCents: 1000
        },
        ['_membershipDecisions/fixture-suspension']: {
          state: 'suspended',
          reason: 'annual-fee-nonpayment',
          membershipId,
          personId,
          effectiveDate: '2025-08-01',
          overduePeriodId: 'synthetic-older-period',
          previousAdmissionDecisionId: 'synthetic-older-admission'
        },
        ['_membershipDecisions/fixture-cessation']: {
          state: 'ceased',
          reason: 'annual-fee-nonpayment',
          membershipId,
          personId,
          effectiveDate: '2025-10-01',
          overduePeriodId: 'synthetic-older-period',
          previousAdmissionDecisionId: 'synthetic-older-admission'
        },
        ['_membershipDecisions/fixture-admission']: {
          state: 'approved',
          admissionType: 'ordinary-reinstatement',
          membershipId,
          personId,
          createdAt: at
        },
        ['_membershipReceiptFiles/fixture-file']: {
          referenceId,
          objectPath,
          bucket: bucket.name,
          sha256: hash(bytes),
          synthetic: true
        },
        ['communityPeople/revoked-person']: {
          personId: 'revoked-person',
          profile: { firstName: 'Synthetic', lastName: 'Revoked' }
        },
        ['_communityAccountLinks/' + disabledUid]: {
          uid: disabledUid,
          personId: 'revoked-person',
          status: 'revoked'
        },
        ['_communityPersonAccounts/revoked-person']: { uid: disabledUid }
      };
      const batch = db.batch();
      for (const [p, data] of Object.entries(rows)) batch.create(db.doc(p), data);
      await batch.commit();
      await bucket.file(objectPath).save(bytes, {
        resumable: false,
        metadata: {
          contentType: 'application/octet-stream',
          metadata: { caseReference: '000042', synthetic: 'true' }
        }
      });
      await security();
      const expected = {
        schema: 'mwa-synthetic-recovery-v2',
        projectId: PROJECT,
        documents: await documents(),
        auth: await users(),
        authFieldHashes: await authFields(),
        authRevocationTimes: await authRevocations(),
        binarySha256: hash(bytes),
        binaryCount: 1
      };
      await fs.writeFile(manifestPath, JSON.stringify(expected, null, 2), {
        flag: 'wx',
        mode: 0o600
      });
      console.log(
        JSON.stringify({
          phase: 'seed',
          firestoreDocuments: Object.keys(expected.documents).length,
          authUsers: Object.keys(expected.auth).length,
          binaryObjects: 1,
          privateRuleDenials: 5,
          syntheticOnly: true
        })
      );
    } else {
      const expected = JSON.parse(await fs.readFile(manifestPath, 'utf8'));
      assert.equal(expected.schema, 'mwa-synthetic-recovery-v2');
      assert.equal(expected.projectId, PROJECT);
      assert.deepEqual(await documents(), expected.documents);
      if (expected.authFieldHashes) {
        const current = await authFields(),
          changed = new Set();
        let affected = 0;
        for (const [uid, fields] of Object.entries(expected.authFieldHashes)) {
          let mismatch = false;
          for (const [key, digest] of Object.entries(fields))
            if (current[uid]?.[key] !== digest) {
              changed.add(key);
              mismatch = true;
            }
          if (mismatch) affected++;
        }
        if (changed.size)
          console.error(
            JSON.stringify({
              authMetadataDifferenceFields: [...changed].sort(),
              affectedUsers: affected
            })
          );
      }
      assert.deepEqual(await users(), expected.auth);
      const cutoffs = await authRevocations();
      for (const [uid, cutoff] of Object.entries(expected.authRevocationTimes)) {
        assert.ok(
          cutoffs[uid] >= cutoff,
          'Restoration must never roll back native session revocation.'
        );
        assert.ok(cutoffs[uid] <= Date.now() + 60000, 'Native revocation watermark must be valid.');
      }

      const restored = (await bucket.file(objectPath).download())[0],
        meta = (await bucket.file(objectPath).getMetadata())[0],
        files = (await bucket.getFiles({ autoPaginate: false }))[0];
      assert.equal(files.length, 1);
      assert.equal(hash(restored), expected.binarySha256);
      assert.deepEqual(restored, bytes);
      assert.equal(meta.contentType, 'application/octet-stream');
      assert.equal(meta.metadata.caseReference, '000042');
      assert.equal(
        (await db.doc('memberships/' + membershipId).get()).data().membershipNumber,
        '000042'
      );
      assert.equal((await db.doc('_communityPersonAccounts/' + personId).get()).data().uid, uid);
      assert.equal(
        (await db.doc('_communityAccountLinks/' + disabledUid).get()).data().status,
        'revoked'
      );
      assert.equal(
        Budget.valid((await db.doc('_membershipPaymentReferences/' + referenceId).get()).data()),
        true
      );
      await security();
      assert.deepEqual(await documents(), expected.documents);
      console.log(
        JSON.stringify({
          phase: 'restore-verified',
          firestoreDocuments: Object.keys(expected.documents).length,
          authUsers: Object.keys(expected.auth).length,
          binaryObjects: 1,
          sameUidPassword: true,
          disabledIdentityPreserved: true,
          revocationWatermarkMonotonic: true,
          privateRuleDenials: 5,
          financialAndHistoryHashes: true,
          syntheticOnly: true
        })
      );
    }
  } finally {
    await db.terminate();
    await deleteApp(app);
  }
}
if (require.main === module)
  main().catch((error) => {
    console.error(
      'Synthetic native recovery fixture failed; no production operation was attempted.'
    );
    console.error(
      JSON.stringify({
        name: error.name,
        code: error.code ?? null,
        operator: error.operator ?? null,
        frames: error.stack
          ?.split('\n')
          .filter((line) => /^\s+at /.test(line))
          .slice(0, 4)
      })
    );
    process.exitCode = 1;
  });
module.exports = { guard };
