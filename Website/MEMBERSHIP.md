# Membership Management implementation

Status: foundation on `feature/membership-management`, based on main `6cbbc28`. Not deployed; no production migration or account activation. The Version 2.0 brief dated 10 December 2026 is authoritative and is available locally under `Project Documentation/3. Modules/Membership Administration/`. The original workbook is illustrative, not the implemented schema.

## Approved architecture and access

`communityPeople/{personId}` is the permanent individual identity; `memberships/{membershipId}` is separate and holds the preserved human membership number as text. Neither email nor phone is a relational key. Existing source collections stay in place. Reviewed source links connect activities to people, distinguishing roles such as respondent, attendee, payer and beneficiary. Shared contacts are candidate evidence, never ownership proof. Existing Form Insights `_respondents`, `_respondentLinks`, contacts and merges remain authoritative for their existing scope.

The fixed legacy `members` permission grants none of the new permissions. Website and Calendar use identical catalogs; frontend access derives from that catalog. Existing verified owner access remains unchanged. All community/membership data and indexes deny direct Firestore client access, including assigned administrators. Backend APIs verify a non-revoked Firebase token, stored admin identity, UID-bound allowlist, expiry and current module grants. Transactions reread those grants.

| Grant | Intended scope | Foundation implementation |
| --- | --- | --- |
| `membership-community` | Community Database, duplicates, source identity review | Private directory/search, create individual, reviewed respondent bridge |
| `membership-admin` | Register and applications | Private paginated register; applications pending |
| Both of the above | Controlled migration | Identity preview only, no import commit |
| `membership-drive` | Consenting prospect recruitment | Reserved, no sending or UI yet |
| `membership-approval` | Final authorised decisions | Reserved, no decision workflow yet |
| `membership-finance` | Renewals/payment reconciliation | Reserved, no financial implementation yet |
| `membership-export` | Authorised exports | Reserved, no complete export yet |
| `form-insights-people` plus community | Reviewed respondent bridge | Preview and confirmation API; review UI pending |

## Native screen and design inventory

The existing `AdminEntry.jsx` lazy router and `AdminConsole.jsx` card open `/admin-login?module=membership`. Reuse `AuthContext`, Firebase session, `AdminBackButton`, the existing admin-console layout, document typography and central `--ink`, `--muted`, `--surface`, `--paper`, `--soft`, `--line`, `--primary` and `--on-primary` tokens. `membership.css` is restricted to this screen, uses inherited fonts and relative sizing, and adds responsive form fields and a contained scrolling table. No new shell, theme framework, fonts or global style overrides.

Current sections: Community Database, Membership Register, Migration preview (both grants required). Each has permission, loading, empty and error states. Manual person creation requires explicit save, keeps contacts unverified, checks existing contact index and writes an audit record. A retry uses the same request ID; changing the payload with that ID is rejected. Identical contacts racing in separate requests cannot create two people.

Remaining screens map to the same admin route: profile/history; duplicates and merge recovery; applications/assistance; separate EC decisions; recruitment; renewal/reconciliation; full import/export and reports/settings. Public activation, application, benefits and My MWA routes will reuse the existing website chrome, AuthContext and theme. Their routes are not yet registered. Existing donation, Niaz, booking, Forms and accounting functions are reused through scoped adapters, not duplicate ledgers.

## Foundation schema and API contracts

- `communityPeople`: immutable person ID, six projected profile fields (first/last/preferred names, email, mobile, suburb), revision, independent unverified contact flags, creation/update metadata. No password, entitlement, financial status or marketing consent is inferred.
- `_communityContactIndex/{hash}`: restricted digest of `[contact type, normalised contact]`, person IDs. Every future person/contact migration writer must maintain this index and the community generation transactionally. It is a collision index, not a verified-login identifier index. Avoid seeding profiles directly outside the controlled migration.
- `_communityRequests/{hash}`: actor/request ID fingerprint, resulting person ID and creation time for idempotent manual creation. These contain no credential; retention policy remains to be approved before release.
- `_communitySourceLinks/{hash}`: stable tuple of module/source ID/person role, canonical person ID, review actor/time and source version. Current adapter links a reviewed Form Insights respondent identity, not all attendees or household members. It never grants portal access to linked activities.
- `_communityState/identity`: generation marker for all community/membership writers. Preview captures before/after generation; writers must increment it atomically. A complete inventory exceeds the foundation's bound by failing explicitly, never returning a truncated match universe.
- Existing `auditLog`: person-created and respondent-bridged entries with identifiers/counts only, no raw profile/contact/answer values. Sensitive read/export auditing remains a release requirement; current directory reads are not individually audited.
- Future separate collections: memberships, membershipPeriods, applications/referrals, benefits, recruitment, import/merge jobs and verified account links. Their direct client paths already fail closed; their workflows are not claimed implemented.

`GET /api/membership/people` returns at most 50 projected records, a cursor and optional server-side name/exact-contact search. Search and migration preview scan at most 5,000 people and 5,000 memberships, then fail explicitly with 422 if a complete comparison would exceed that bound. `GET /memberships` returns 50 register rows and cursor. No community-only caller receives financial history, membership export or application decisions.

`POST /people` takes `{profile, requestId}`. `POST /migration-preview` takes `{rows}` (1–500), requires both community and admin grants and returns row classifications, candidates, conflicts, nonblank field differences, complete comparison counts and a review fingerprint. This fingerprint is not a commit authorisation. Contacts, membership numbers and migration references repeated within the upload require review. No fuzzy/name-only matching. Unique exact contact/full-name or membership-number matches are proposals only; conflicting identifiers require review. No data is committed by preview.

`POST /respondent-preview` takes a respondent ID; `POST /respondent-link` takes its preview token, canonical person ID and current person revision. Only fresh reviewed respondent links qualify. Confirmation revalidates every source snapshot, reviewed field mapping and source generation in the write transaction, as well as respondent version, global respondent identity version, canonical revision and grants. Existing bridge to another person conflicts. A retry to the same person is idempotent. The original records and answers do not change. There is no general bulk backfill, reassignment, automatic contact claim or merge implementation yet.

The preview-only ExcelJS workbook uses `Instructions` and `Membership Import`. Schema `membership-preview-v1` supports text columns `personId`, `membershipNumber`, `firstName`, `lastName`, `preferredName`, `email`, `mobile`, `suburb`, `migrationReference`. The upload rejects formulas/nontext cells, unknown headers, over 500 rows and files over 2 MB. It does not replace the future complete versioned migration template. Blank values never propose clearing populated fields. Original display values are retained apart from trimming; normalised matching values do not verify imported contacts. Workbook parsing currently occurs in the browser; production import requires server-side XLSX parsing/validation, compressed-content limits, staging and job retention.

## Delivery gates and pending policy

1. Foundation: current identity service, explicit grants, native screens and private rules. Complete focused/unit/render/browser/emulator checks; record actual results in the single authoritative handover.
2. Complete migration: source adapters and inventory; staged server-side XLSX upload/mapping; all original profile/history fields; explicit create/update/upsert modes; per-row/manual shared-contact review; confirm transaction/job, membership number uniqueness, audit, retries, conflict report, complete protected export, backup/recovery and resumable merges with aliases. Test thousands of records with no silent truncation. Original ~250 member import still requires readiness and administrator confirmation. Snapshot/export must reconcile historical/guest records; Excel alone is not Auth/storage/rules backup.
3. Account claim/portal: independently verified contacts, one UID and managed password, safe shared/stale/minor claims, recent reauthentication and collision-safe identifier linking. Firebase phone OTP is distinct from email/password: mobile/password resolution needs a reviewed secure implementation and staging provider tests. No private alias lookup, Firestore password hashes or automatic secondary accounts. Decide unknown-person registration and claim/recovery policy first.
4. Applications: zero/one/two nominations accepted according to pathway; each referral manually verified by Secretary. Replacements reset verification; two distinct currently eligible verified referrers required before ready for approval. Final authorised EC decision remains separate. No invented referral exceptions.
5. Renewals/finance: policy-configured fees, periods, due/grace/late rules and approval/payment ordering; immutable history, authoritative reconciliation/webhooks, independent donations, auditable adjustments and receipts.
6. Drive/reporting: explicit outreach permission, consent suppression (activity is not consent), no children/opt-outs in outreach, recruitment status separate from membership, mutually exclusive membership categories and reconciled denominators, approved benefits only. No invitations or bulk messages until authorised.

Unresolved policy values from brief section 15 stay unset: fees/year/late trigger; approval authority; referrer eligibility; payment sequencing; historical evidence; profile/minor/shared-contact claims; unknown self-registration; recovery; communication consent/channels; benefits; export authority/retention; constitution/voting and DGR wording.

## Deferred venue contract

Venue payment phase must call a server entitlement service with authenticated person and effective date, load configured/versioned public/member rates, validate authoritative totals and snapshot eligibility/rate/quote/line items. Separate hire/extras/refundable deposit. Public checkout remains available. Preserve selections through login/application, show accurate configured savings, never infer discounts from login or pending applications, reject tampering and handle stale quotes. No current changes to Stripe, booking approvals, deposits or refunds.

## Local verification and rollback

Run `npm run lint`, `npm --prefix Website run build`, Website/Calendar unit/render tests and Functions tests. Website `test:emulator` includes the new community transaction suite and server-only rules assertions. Use only demo projects for emulator tests. Browser fixture checks use synthetic data and the actual component/shared theme controls; they do not prove live Auth/App Check acceptance. Production checks, backup/recovery and release approval remain required.

The branch contains additive server services, private rules and one guarded admin route. Before any release, confirm approved migrations and snapshots and reconcile parallel development against current main. Do not roll back live records by deleting person documents. A future rollback must preserve immutable source/financial records, remove/reverse only reviewed linkage jobs and audit downstream effects. No live migration has occurred in this foundation.
