# MWA Membership backup and recovery runbook

This runbook separates a synthetic native recovery drill from a production recovery plan. Membership XLSX exports support authorised operations; they do not contain managed Auth credentials, all Firestore subcollections, binary attachments or infrastructure configuration. Current actual test/Git/deployment results belong in the [canonical handover](<MWA Web Project - Codex and Copilot Handover.md>).

Current environment decision: MWA is using its existing Firebase project for pre-launch functional/provider testing, with real member import deferred until tests pass and are reviewed. No second Firebase project is required for that functional acceptance. This does not authorise overwriting the shared project to test restoration. Keep the native recovery drill in its demo emulators; any eventual hosted recovery drill needs separately approved isolated resources and a preservation/rollback plan. The general recovery procedures below are conditional future procedures, not a pending request to create a second functional test project.

## Local native drill

Use Node22, the installed official Firebase Tools CLI, the existing Functions dependencies and Java. Run from the repository root:

```text
npm run test:membership-recovery -- --firebase-cli "<absolute installed firebase-tools/lib/bin/firebase.js>"
```

The helper accepts only that CLI path and an optional absolute `--output-root`. It cannot select a live project or override service endpoints. It uses `demo-mwa-backup-drill` on127.0.0.1 ports9197/8187/9297, with a separate local hub. Functions, delivery workers and payment integrations are not started. Output uses a new directory outside every Git checkout; existing snapshots are neither overwritten nor deleted. Environment credentials and operational feature flags are removed from the child processes.

The first emulator session seeds synthetic records and exports native Auth, Firestore and Storage data. A second session imports that snapshot without reseeding. Native emulator import/export is supported for these three services; it is a local test format, not a production managed-export procedure. [Firebase emulator export/import](https://firebase.google.com/docs/emulator-suite/install_and_configure#export_and_import_emulator_data).

| Check | Required evidence |
| --- | --- |
| Identity | Same permanent person IDs, text membership number000042, one primary Auth UID and the same managed password after import |
| Restricted identities | Disabled Auth account cannot sign in; revoked community link stays revoked; native session-revocation cutoffs cannot move backwards (newer invalidation is permitted) |
| Firestore | Exact document and nested-subcollection hashes, timestamps, bytes, document references and original financial/source/history records |
| Money | Preserved receipt allocation/returned-funds budget and original source IDs; no financial activation is inferred from synthetic imported status |
| Files | Exact linked binary fixture bytes/checksum and selected content type/case metadata |
| Privacy | Private Firestore reads/writes and unauthorised Storage reads/uploads stay denied after import |
| Integrity | Native component paths remain local, export files keep their checksums before/after import, and `recovery-manifest.json` becomes `restoreVerified:true` only after every assertion passes |

Read the safe summary/manifest; do not publish `auth_export/accounts.json`, credential fields, tokens or binary backup contents. Even this local Auth export is credential-bearing, although all its users/passwords are synthetic. Failed runs retain `restoreVerified:false` and their original files for diagnosis. A dirty worktree is explicitly recorded; clean committed-source evidence is required for release review.

The drill does not test production IAM, KMS, OAuth/SMS/email configuration, secret recovery, object version history, real accounting/Stripe state, or changes after the backup cutoff. Storage emulation does not model production IAM. [Storage emulator limits](https://firebase.google.com/docs/emulator-suite/connect_storage#how_the_cloud_storage_for_firebase_emulator_differs_from_production).

## Decisions required before any live backup job

MWA must approve the backup owner, source/destination projects and buckets, encryption/key custodians, recovery operators, backup frequency/retention, recovery point/time objectives, restoration scope and a maintenance/rollback plan. None is configured by this change. Seven-day import-file retention does not define infrastructure-backup or retained financial/audit policy.

Infrastructure recovery access is separate from CMS module/Tools/Finance grants. A financial officer's module access does not authorise exporting raw Auth credentials or granting cloud IAM. Use approved restricted infrastructure identities and audit access. Never place real credential-bearing exports in Git, public URLs, an unencrypted ordinary shared folder or a member-facing workbook.

## Approved staging recovery procedure

1. Identify a coherent recovery cutoff and inventory the shared community identity master, original module/source records, reviewed Form Insights identities, all membership periods/decisions/allocations/returns, fee/notice versions, source aliases/recovery evidence, contacts/consent and necessary audit. Include subcollections and external object references. Coordinate every writer to shared records; a Membership-only freeze cannot make another module's writes consistent.
2. Under the separately approved maintenance plan, stop application writes and delivery/payment/background workers before capturing or restoring state. Record outstanding events/jobs, last verified external transactions and current revocations/role changes. Restoring an old snapshot must not reinstate a subsequently revoked account or replay a payment/message.
3. Capture Firestore through the reviewed production export/backup mechanism, with an explicit source project, approved encrypted destination and complete collection-group scope. Preserve operation IDs, counts and cutoff evidence. Managed Firestore export/import is a separate service from emulator snapshots; validate its permissions, consistency and operation result in staging. [Managed Firestore export/import](https://firebase.google.com/docs/firestore/manage-data/export-import).
4. Capture managed Auth users with their stable UIDs and approved credential-recovery materials. Protect password hash parameters separately. Firebase's CLI export/import has algorithm and encoding requirements; do not assume every imported account's password is recoverable from a user JSON file. Prove representative password/provider accounts in staging without placing passwords/hashes in Firestore or logs. [Firebase Auth account recovery format](https://firebase.google.com/docs/auth/import-export-users-cli).
5. Capture required Storage objects, selected versions and metadata, plus attachment-reference/checksum inventories. Recover bucket configuration/rules/IAM/encryption/lifecycle separately. A file list or XLSX receipt reference alone is not the receipt. Independently recover approved provider secrets from their managed secret system; never append secret values to the project handover or backup manifest.
6. Preserve the exact reviewed code/artifacts, rules, indexes, Firebase/Auth/App Check configuration, service identities, IAM, scheduled/task/trigger configuration and Hosting/function release references. Verify the rollback artifacts actually exist and can be restored. Pointer names or an assumed retained Cloud Functions source generation are insufficient.
7. Restore first to an isolated approved staging project with outbound delivery/payment workers disabled. Compare complete IDs/counts/types, original membership numbers, duplicate-person/UID indexes, fee snapshots/notices, original histories and receipt/allocation/refund sums. Verify disabled/revoked identities, current explicit module/office grants and private raw-client denials. Preserve original staging-expiry timestamps; do not restart a seven-day retention clock by restoring or reuploading old jobs.
8. Reconcile post-cutoff Auth/role revocations, opt-outs, native module changes and accounting/Stripe payments/refunds/disputes against authoritative current evidence. Retain original source/financial events and flag uncertainty for review; never repair by deleting canonical people, inventing paid flags, merging Auth accounts or reusing receipt/person IDs. Recheck current eligibility separately from historical financial settlement.
9. Have the approved reviewer inspect the manifest, financial/source reconciliation, secure account sign-in, private rule tests, provider configuration and tested rollback. Keep workers frozen while any acceptance item fails. Production promotion, an actual restore, IAM changes, real imports, payments/refunds/waivers or member messages require their explicit approval; this runbook and a passing local drill do not grant it.
