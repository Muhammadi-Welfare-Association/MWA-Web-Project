# MWA Expenses Management — Architecture and Delivery Plan

- **Status:** Approved planning & vertical-slice roadmap baseline, 15 December 2026 (`priority:p0-active-release` — #1 active delivery queue; reorganised into 20 `API + UI` thin vertical slices under `#159` and migrated to visible org-owner issues `#166`–`#193`).
- **Source Specification:** *MWA Treasurer Dashboard — Expenses Management Development Brief v2.2 (10 December 2026)*.
- **GitHub Master Umbrella Epic:** `#166` (`[P0][Epic] Treasurer's Dashboard — Expenses Management Module Roadmap (v0.1 -> v1.0)`, supersedes `#95`).
- **Production Gate:** Module remains `"live": false` on public surfaces and runs against isolated UAT resources (`_expensesUat_*` collections + separate private UAT Cloudflare R2 bucket + explicit `MWA · UAT TEST ENVIRONMENT` banner) until all mandatory Brief §10 acceptance tests pass and MWA formally authorises production cutover.

---

## 1. Purpose, Scope Boundary & Non-Negotiables

- **OBA Remains Authoritative:** OBA remains MWA's authoritative accounting, general ledger, GST, and statutory financial reporting system. Expenses Management captures operational expense evidence, configurable officer approvals, constitutional authorisation records, restricted Bank Transfer Statement PDFs, manual payment progress, bank-statement debit reconciliation, operational budget/PO monitoring, and backup/OBA export packages — with zero duplicate double-entry accounting ledgers, automated bank payouts, or direct OBA API postings.
- **Thin Vertical Slices (`API + UI` Stakeholder Progress, `#159`):** Following completion of the non-UI RBAC (PR `#152` / legacy `#67`) and canonical Firestore schema/rules/audit (PR `#158` / legacy `#68`) foundations, every subsequent task (`#174` `VS-1` through `#193` `VS-20`) ships backend API + MWA-design-system UI together so stakeholders see a working screen light up after every merged PR.
- **Strict MWA Design Language:** Reuse 100% of existing MWA CSS tokens, palettes, light/dark appearance variables, typography, `lucide-react` icons, forms, tables, dialogs, `AdminBackButton`, and `360px`/`390px` + `1440px` responsive layouts inside `Website/website/` — zero visual deviations or separate design system.
- **Zero Direct Client Writes:** Every financial collection enforces `allow read, write: if false` in `firestore.rules` (authored via the specialist `firestore-rules-author` workflow). All reads and mutations execute through authenticated 2nd Gen Cloud Functions in `australia-southeast1` using Firestore transactions, integer AUD cents, server timestamps, optimistic concurrency (`version`), idempotency keys, and immutable `financeAudit` entries (no destructive deletes; voids/reversals only).

---

## 2. Existing MWA Services Reused & Integration Boundaries

| Capability | Existing MWA Service | Expenses Integration Boundary |
| --- | --- | --- |
| **Authentication & Admin Entry** | Firebase Auth (verified Google sign-in), `resolveAdmin`, `adminModules.json` (`"expenses"`), `TreasurerDashboard.jsx` | Keep existing `adminAllowlist` and unrelated live modules untouched. Enforce the 6 Brief §3 roles inside Expenses capability RBAC (PR `#152`), open `/admin-login?module=expenses` (`UAT Preview` badged) for `expenses`-authorised admins (`#174`), and let active registered Volunteers sign in at `/expenses/` (`My Expenses` / `New Expense`) with zero Admin Console access. |
| **Cloud Functions & Secret Isolation** | Node.js 22 2nd Gen Functions (`Website/functions`), GCP Secret Manager (`defineSecret`), `Website/firebase.json` rewrites | Deploy dedicated `/api/expenses/**` functions (`expensesApi`, `expensesDocumentsApi` `1GiB`, `expensesWorker`, `expensesMonthlyReminder`) binding **only** Expenses R2 & payee-encryption secrets — never bloating `websiteCmsApi` (aligned with `#61` `ARCH-05`). |
| **Private File Storage** | `@aws-sdk/client-s3` + `sharp` pattern in `gallery-storage.js` & `registration-poster.js` | Dedicated private Cloudflare R2 bucket (`expense-documents` in prod; separate `expense-documents-uat` bucket + bucket-scoped credentials in dev/UAT). Preserve original PDFs untouched (`application/pdf`), retain original images (with optional WebP preview for HEIC), enforce magic-byte/MIME/size/SHA-256 checks, and prevent deletion of submitted financial evidence (`#177`). |
| **Payee Bank Security** | `_expensesUat_payeeVault` / `_expensePayeeVault` server-only collection | Encrypt payee account holder, BSB, and account number at rest via **AES-256-GCM** (key-versioned Secret Manager key `MWA_EXPENSES_PAYEE_KEY`), mask by default (`***-456` / `****7890`), require independent officer verification on bank changes (`verifierUid !== editorUid`), and decrypt **only** in server memory when generating restricted Bank Transfer Statements for `Treasurer`, `President`, or `Secretary` (`#175`, `#182`). |
| **PDF, Spreadsheet & ZIP Engine** | Brand header/footer geometry in `pdfBranding.js`, `exceljs@^4.4.0` | Generate all 3 PDFs (**Certificate of Expense**, **Bank Transfer Statement**, **Filtered Operational Report**) **server-side as native vector PDFs** (`pdf-lib`), parse CSV & XLSX bank statements server-side (`exceljs`), and stream R2 backup ZIP packages + `manifest.csv` server-side via `exportJobs` (`#178`, `#182`, `#190`, `#191`). |
| **Notifications & Reminders** | Secret Manager Gmail OAuth (`mailSecrets` in `enquiries-gmail.js`) | Idempotent `_expenseOutbox` notifications for claim submission, return/reject, approval, and payment reconciliation (`#179`), plus a scheduled 1st-business-day (`Australia/Sydney`) monthly reconciliation & overdue-approval reminder (`#187`). |
| **Calendar Events, Portfolios & Modules** | `events`, `departments`, Donations, Niaz, Competitions, `ProgramExtras.jsx`, `eventMergeService.js` | Reuse canonical IDs. Follow the `NiazCardSponsors` precedent (`#192`): once Expenses goes live, retire new inline `event.expenses` edits in `updateProgramExtras`, render read-only `<EventExpensesSummary>` (approved/paid totals + deep link) on Event cards, keep pre-existing `event.expenses` notes read-only as legacy notes, and re-link `expenses.eventId` on event merges. |

---

## 3. Locked Architectural & Governance Decisions (`/grill-me` Baseline — 12–15 Dec 2026)

1. **Decision 1 — Expenses-Scoped 6-Role RBAC & Non-Admin Volunteer Portal (PR `#152`, Done):** Support the 6 exact Brief §3 roles (`volunteer`, `portfolio_manager` scoped by `portfolioIds`, `treasurer`, `president`, `secretary`, `auditor`, plus `super_admin` barred via hard Separation-of-Duties locks from automatic approval, payment, raw claim reads, or unmasked Bank Transfer Statements). Manage roles and active-volunteer claimant eligibility in *Expenses -> Settings* (`#174`). Future platform-wide RBAC across Volunteers, Members, and Admin Console is parked separately in `[P3]` Epic `#173` (supersedes `#96`).
2. **Decision 2 — Two-Step Constitutional Safeguard ("Approve First, Gate Before Payout", `#180`–`#182`):** Any one of `Treasurer`, `President`, or `Secretary` completes initial system approval across all 4 amount bands (`<= $100`, `$100.01-$500`, `$500.01-$2,000`, `> $2,000`). Approved claims are gated from payable inclusion and `Payment initiated` until **both** payee bank details are independently verified **and** constitutional expenditure/payment authorisation is recorded (`<= $500` two office bearers; `> $500` EC resolution/minutes; `> $200` dual-signatory/electronic authority — configurable & versioned in *Settings*). Missing items appear explicitly in the Bank Transfer Statement's *"Excluded Claims & Reasons"* section.
3. **Decision 3 — Legacy Inline `events/{eventId}.expenses` Handling (`#192`):** Follow the `NiazCardSponsors` precedent gated behind the Expenses live flag (retire new inline `ProgramExtras` expense writes, show `<EventExpensesSummary>` approved/paid totals, preserve historical inline notes read-only, and re-link `expenses.eventId` in `eventMergeService.js`).
4. **Decision 4 — CBA Primary Bank Presets, Canonical Bank Register & OBA Export (`#184`–`#186` & `#190`):** Establish `bankImports` + `bankTransactions` as MWA's shared canonical bank register. Ship **Commonwealth Bank of Australia (CBA NetBank headerless 4-column CSV with fingerprint + statement-sequence dedup, and CBA CommBiz CSV/XLSX)** as primary default presets alongside Westpac/NAB/ANZ/St.George presets + saveable custom per-account column mapping, plus configurable operational CSV/XLSX exports for manual OBA entry.
5. **Decision 5 — Isolated Functions, Flat 21-Collection UAT Namespace & Private R2 (PR `#158`, `#174`, `#177`):** 21 flat top-level UAT-namespaced collections (`_expensesUat_*` -> `PRODUCTION_COLLECTIONS` with 100% server-only `firestore.rules` and symmetrical composite indexes), dedicated 2nd Gen Cloud Functions with least-privilege Secret Manager bindings, and separate private `expense-documents-uat` R2 bucket + bucket-scoped token prior to clean production cutover to `expense-documents`.
6. **Decision 6 — 100% Server-Side Vector PDFs, Streaming ZIPs & No External AI/OCR in v1.0 (`#178`, `#182`, `#190`, `#191`):** Pure server-side vector PDFs (`pdf-lib`) and server streaming ZIP backups; external AI/OCR receipt extraction excluded/disabled in v1.0 to avoid external PII/privacy blockers.
7. **Decision 7 — 3-Variant Versioned Declarations & 7-Year ACNC/NSW Retention (PR `#158`, `#178`, `#193`):** Seed configurable `v1` No-Receipt Declaration templates for (a) *Personal Reimbursement*, (b) *Unpaid Direct Supplier Invoice*, and (c) *Already Paid by MWA / Petty Cash Acquittal*; enforce **7-year (84-month)** statutory retention from AU financial year close (`1 Jul - 30 Jun`) per ACNC Act 2012 s 55-5 & NSW Associations Incorporation Act 2009 s 50 with zero deletion of submitted evidence; default configurable upload caps of `10 MB`/file and `10` files / `25 MB`/claim.
8. **Decision 8 — P0 Active Roadmap Priority, 20 Thin Vertical Slices & Visible Owner Issue IDs (`#159`, `#166`–`#193`):** Reorganised the remaining 20 tasks into `API + UI` vertical slices across Milestones `#2`, `#3`, and `#4` and migrated all open Epics/Tasks to org-owner account `abulhasanlakhani` (`#166`–`#193`) so the entire backlog is visible in GitHub Web/App while `dev-mwasyd` awaits GitHub Support unflagging.

---

## 4. Releases, Milestones, Epics & Thin Vertical Slices Matrix (`API + UI`)

### Release 0.1 — UAT Shell, Roles/Payees, Claim Submission, Receipts & Certificates · GitHub Milestone `#2`
- **Epic E1 (`#167`, supersedes `#89`): Foundation, RBAC/Schema, UAT Expenses Shell & Encrypted Payee Bank Verification**
  - PR `#152` (`E1-1`, legacy `#67`, **Done**): Expenses-scoped 6-role capability RBAC, Volunteer claimant eligibility & `/expenses/` session bridge
  - PR `#158` (`E1-2`, legacy `#68`, **Done**): Canonical 21-collection Firestore schema, composite indexes, UAT namespace router, `firestore.rules` & `financeAudit`
  - `#174` (`VS-1`, supersedes `#69`): UAT Expenses Shell (`/admin-login?module=expenses` `UAT Preview`), isolated `expensesApi` scaffold & live `Settings -> Roles & Volunteer Claimants` UI
  - `#175` (`VS-2`, supersedes `#70`): AES-256-GCM encrypted payee bank vault (`_expensePayeeVault`) + Claimant Bank Form & Dual-Control Officer Verification UI
- **Epic E2 (`#168`, supersedes `#90`): End-to-End 3-Mode Claim Submission, R2 Receipt Uploads, Certificate PDFs & Notifications**
  - `#176` (`VS-3`, supersedes `#71`): Core 3-mode claim submission API + `New Expense`, `My Expenses`, Status Timeline & `Overview` KPIs UI
  - `#177` (`VS-4`, supersedes `#72`): Private Cloudflare R2 adapter (`expensesDocumentsApi`) + Receipt Upload, Mobile Camera Capture & HEIC Preview UI
  - `#178` (`VS-5`, supersedes `#73`): 3-variant No-Receipt Declaration UI + server vector Certificate of Expense PDF preview & download
  - `#179` (`VS-6`, supersedes `#74`): Idempotent `_expenseOutbox` email notifications (`expensesWorker`) + in-app Claim Activity & Notification Status UI

### Release 0.2 — Approvals, Transfer Statement PDF, Payments & CBA Reconciliation (UAT) · GitHub Milestone `#3`
- **Epic E3 (`#169`, supersedes `#91`): Approval Policy UI, Pending Approvals, Restricted Transfer Statement PDF & Payments**
  - `#180` (`VS-7`, supersedes `#75`): Configurable Approval Policy `Settings` UI + Two-Step Constitutional Gate engine
  - `#181` (`VS-8`, supersedes `#76`): `Pending Approvals` workspace UI, bulk/per-item Officer review & Constitutional Evidence recording
  - `#182` (`VS-9`, supersedes `#77`): Restricted vector Bank Transfer Statement PDF + immediate post-approval download modal UI
  - `#183` (`VS-10`, supersedes `#78`): `Payments` workspace UI, manual payment initiation & multi-claim allocation safeguards
- **Epic E4 (`#170`, supersedes `#92`): Bank Reconciliation Wizard, CBA Presets, Auto-Matching, Splits & Monthly Reminders**
  - `#184` (`VS-11`, supersedes `#79`): `Bank Reconciliation` Part 1 — CBA CSV/XLSX upload wizard, mapping presets & canonical Bank Register UI
  - `#185` (`VS-12`, supersedes `#80`): `Bank Reconciliation` Part 2 — Multi-factor auto-matching & `Suggested` / `Unmatched` debit queues UI
  - `#186` (`VS-13`, supersedes `#81`): `Bank Reconciliation` Part 3 — Partial, grouped & split debit allocations + reversal workflow UI
  - `#187` (`VS-14`, supersedes `#82`): Scheduled monthly reconciliation & overdue-approval reminder worker (`Australia/Sydney`) + Reconciliation Health Banner UI

### Release 1.0 — Suppliers, Budgets/PRs, Reports, ZIP Backups, Calendar Rollups & Go-Live · GitHub Milestone `#4` (Master Epic `#166`)
- **Epic E5 (`#171`, supersedes `#93`): Suppliers, Optional Purchase Requests, 3-Level Budgets, Reports & R2 ZIP Backups**
  - `#188` (`VS-15`, supersedes `#83`): `Suppliers` workspace UI, ABN checksum validation, duplicate invoice checks & payee verification links
  - `#189` (`VS-16`, supersedes `#84`): Optional `Purchase Requests` & 3-level operational `Budgets` (Annual, Portfolio, Event) workspace UI
  - `#190` (`VS-17`, supersedes `#85`): Filtered `Reports` workspace UI, full-dataset server vector PDF export & configurable OBA CSV/XLSX export
  - `#191` (`VS-18`, supersedes `#86`): `Backups` workspace UI & server-side streaming R2 ZIP + `manifest.csv` export jobs
- **Epic E6 (`#172`, supersedes `#94`): Calendar Event `<EventExpensesSummary>` Rollups, Brief §10 Acceptance Suite & Production Cutover**
  - `#192` (`VS-19`, supersedes `#87`): Calendar Event `<EventExpensesSummary>` rollups, legacy `ProgramExtras` retirement & `eventMergeService` re-linking
  - `#193` (`VS-20`, supersedes `#88`): Mandatory Brief §10 end-to-end acceptance suite, UAT runbook, user guides & authorised production cutover
