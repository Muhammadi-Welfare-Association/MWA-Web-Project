# MWA Competition Management — architecture and delivery plan

Status: design and implementation in progress, 29 November 2026. The Logo Design Competition must remain an unpublished draft until MWA approves its launch.

## Existing services to reuse

| Need | Existing MWA service | Integration boundary |
| --- | --- | --- |
| Administration | Firebase Auth, `resolveAdmin`, module catalog, Admin Console | Add a distinct competition module grant; competition assignments further narrow category and role. Super Admin retains full access. |
| Forms | Form Builder field schema and validation | Share field definitions/renderer where practical, but version competition forms and terms independently from calendar registration forms. |
| Files | Private Cloudflare R2 pattern used by Gallery | Separate competition bucket or isolated credentials/prefix; original entries private; generate safe approved previews. Do not place submissions in the public Gallery. |
| Payments | Stripe Sandbox donation integration and Treasurer dashboard | Competition fees need their own Checkout intent and webhook reconciliation linked to Treasurer; no parallel ledger. Live fees must wait for live Stripe approval/configuration. |
| Mail | Existing notification/outbox and Google Workspace integration | Add versioned templates, idempotent jobs and delivery log; no bulk messages until reviewed. |
| Audit | Shared `auditLog` collection and Tools & Automation view | Record actor, competition, entity, before/after revision, reason and timestamp for each material decision. |
| Public website | Website Hosting + React modules | Add dynamically configured competition listing, detail, participant, voting and verification routes. |

## Data model and security

Use `competitions/{competitionId}` for a bounded index document and versioned configuration snapshots in `competitionConfigs/{competitionId}/versions/{version}`. Use separate collections for templates, registrations, teams, submissions, file versions, eligibility decisions, judge assignments, assessments, votes, calculations, results, approvals, awards, deliverables, agreements, certificate templates/certificates, notifications and audit references. Every child record carries competition ID and category ID where applicable. Published versions are immutable; cloning a template creates a snapshot. Use deterministic participant and vote uniqueness keys, and Firestore transactions for limits, stage transitions and result approval. Keep all competition collections denied to direct client writes; public API returns explicit safe projections only. Server permissions require both an MWA module grant and a competition-specific role grant, except Super Admin.

Store original uploads privately. Validate MIME from bytes, size, dimensions, extension and per-competition policy; quarantine risky formats, sanitise SVG or render it as raster, and do not serve submitted originals publicly. Approved previews have no personal metadata. Child and guardian data stay behind scoped APIs. Include purpose-specific email/mobile verification, rate limits, App Check, retention and deletion policy, and backup/recovery runbook before public opening.

## Generic engine and lifecycle

1. Draft CRUD, duplicate, reusable templates, validation, audit and admin grants.
2. Published immutable configurations, stage dependencies, Sydney time defaults, manual/automatic transitions, public pages, preview and versioned terms/forms.
3. Participation methods: online submissions, in-person attendance, timed online assessment/quiz, hybrid. Guest and MWA account participation, guardian flow, uniqueness, edit/withdrawal.
4. Private files, eligibility review, judge assignment/COI, assessments and optional verified community voting.
5. Deterministic scoring snapshots, 100% weight validation, tie rules, independent approver, prizes, optional deliverables and certificate/QR verification.
6. Treasurer-linked fees/refunds, notification outbox, exports, analytics and operational security/retention acceptance.

Publish is a separate, audited operation. Creation or configuration never publishes a competition. Results likewise require explicit approval/publish unless a competition version expressly enables automatic release.

## First configuration and acceptance fixtures

| Fixture | Distinct behavior to demonstrate |
| --- | --- |
| Logo Design 2026–2027 | Draft; free Australian individual entry, one entry, minors' guardian consent, limited disclosed AI, private design uploads, anonymous weighted judging 100% in one round (no public vote, shortlisting or final-judging stage, per the owner's 21 December 2026 decision), EC approval, $1,000 award, winner deliverables and IP agreement. Target dates and all policy belong to configuration. |
| Quran Recitation | In-person check-in, age categories, live mobile judging and category prizes. |
| Photography | Image originals privately stored, safe approved public previews and verified voting. |
| Islamic Knowledge Quiz | Timed attempts, question bank, automatic scoring and manual review exceptions. |
| Children's Art | Guardian consent, image uploads, privacy-safe gallery and participation certificates. |

For each fixture, test simultaneous operation and isolation of participants, submissions, judges, votes, results and exports. Run model/API tests, Firestore emulator rule and transaction tests, React render/browser tests, and site/functions builds. Do not mark production ready until the five fixtures pass. Avoid storing real participant data in fixtures.

## Initial release constraints

The current Stripe path is Sandbox, so paid competitions cannot accept live fees yet. Dedicated private competition file storage and operational malware scanning need provisioning. Email/mobile proof must be purpose scoped rather than reusing a booking approval token. Registration and public voting must stay closed until the privacy, abuse and data retention checks pass. This plan does not authorise publishing the logo competition or sending announcements.
