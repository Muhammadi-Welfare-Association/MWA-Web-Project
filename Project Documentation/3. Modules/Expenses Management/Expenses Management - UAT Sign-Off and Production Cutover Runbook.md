# MWA Expenses Management — UAT Sign-Off & Production Cutover Runbook

- **Module Version:** `v1.0` (Vertical Slices `VS-1` through `VS-20` complete, Master Epic `#166`)
- **Current Environment Gate:** **LOCKED TO UAT** (`MWA_EXPENSES_ENV=uat` default, R2 bucket `expense-documents-uat`, `adminModules.json` `"expenses": { "live": false }` in both Website and Centralised Calendar).
- **Authorisation Policy:** **Do not execute any live Firebase deployment, Secret Manager mutation, R2 bucket switch, or `expenses.live: true` flip without explicit formal approval from MWA.**

---

## 1. Automated Pre-Flight Verification

Before any UAT deployment or Production cutover, run the automated read-only pre-flight check and full regression suite:

```powershell
# 1. Read-only pre-flight parity & security check (UAT target)
npm run verify:expenses-cutover
# Or for Production cutover readiness (fails until expenses.live === true in both adminModules.json):
node scripts/verify-expenses-cutover.mjs --target=production

# 2. Full code quality, unit, SSR & build verification
npm run format:check
npm run lint
npm run lint:syntax
npm --prefix Website/functions test
npm --prefix "Centralised Calendar/functions" test
npm --prefix Website test
npm --prefix "Centralised Calendar" test
VITE_MWA_AI_ENABLED=false npm --prefix Website run build
```

And execute the **Firestore Emulator acceptance & rules suites** (run automatically in GitHub CI under `Cloud Functions & Firestore Emulator Tests`):

```powershell
Push-Location "Website/functions"
try {
  npx firebase-tools emulators:exec --config "../../Centralised Calendar/firebase.json" --only firestore --project demo-mwa "node --test --test-concurrency=1 expensesSchema.emulator.test.js expensesPayments.emulator.test.js expensesBankImports.emulator.test.js expensesReconciliation.emulator.test.js expensesReminders.emulator.test.js expensesSuppliers.emulator.test.js expensesPurchaseRequests.emulator.test.js expensesReports.emulator.test.js expensesBackups.emulator.test.js expensesAcceptance.emulator.test.js"
} finally { Pop-Location }

Push-Location "Centralised Calendar/functions"
try {
  npx firebase-tools emulators:exec --config "../firebase.json" --only firestore --project demo-mwa-merge "node --test eventMergeService.emulator.test.js"
} finally { Pop-Location }
```

---

## 2. Infrastructure & Least-Privilege Isolation Matrix

| Component | UAT Value (Current Default) | Production Value (Cutover Target) | Notes / Guardrail |
| --- | --- | --- | --- |
| **Namespace Env Var** | `MWA_EXPENSES_ENV=uat` (or unset) | `MWA_EXPENSES_ENV=production` | Must be set identically on Website Functions **and** Centralised Calendar Functions (`eventMergeService`). |
| **Firestore Collections** | 21 flat `_expensesUat_*` collections | 21 canonical production collections (`expenses`, `financeAudit`, `_expensePayeeVault`, etc.) | 100% isolated; zero collectionGroup collisions. |
| **Firestore Rules** | All 21 UAT collections `allow read, write: if false` | All 21 Prod collections `allow read, write: if false` | Verified by `verify-expenses-cutover.mjs` & `expensesAcceptance.emulator.test.js`. |
| **Firestore Indexes** | 25 UAT composite indexes | 25 symmetrical Prod composite indexes | 1:1 field parity verified automatically. |
| **Cloudflare R2 Bucket** | `expense-documents-uat` (`MWA_EXPENSES_R2_UAT_BUCKET`) | `expense-documents` (`MWA_EXPENSES_R2_PROD_BUCKET`) | Cross-environment misconfiguration throws hard `500` in `resolveBucketConfig`. |
| **R2 Access Token** | Bucket-scoped UAT token | Separate bucket-scoped Production token | Never reuse a single token across UAT & Prod buckets. |
| **Payee Encryption Key** | UAT `MWA_EXPENSES_PAYEE_KEY` (`v1:<64-hex>`) | Dedicated Production `MWA_EXPENSES_PAYEE_KEY` (`v1:<64-hex>`) | Stored in GCP Secret Manager; key-versioned for rotation. |
| **Module Live Flag** | `expenses.live: false` | `expenses.live: true` | Must match in **both** `Website/functions/adminModules.json` and `Centralised Calendar/functions/adminModules.json`. |

### Cloud Functions Secret Isolation (`Website/functions/index.js`, region `australia-southeast1`)

| Cloud Function | Memory / Trigger | Hosting Rewrite | Bound Secrets (Strict Least Privilege) |
| --- | --- | --- | --- |
| `expensesApi` | `512MiB` HTTPS | `/api/expenses/**` | `MWA_EXPENSES_PAYEE_KEY` **only** |
| `expensesDocumentsApi` | `1GiB` HTTPS | `/api/expenses/documents`, `/api/expenses/documents/**`, `/api/expenses/backups`, `/api/expenses/backups/**` | `MWA_EXPENSES_R2_ACCESS_KEY_ID`, `MWA_EXPENSES_R2_SECRET_ACCESS_KEY` **only** |
| `expensesWorker` | Scheduled (`every 2 minutes`) | N/A | `mailSecrets` (Gmail OAuth) **only** |
| `expensesMonthlyReminder` | Scheduled (`0 9 1-5 * *`, `Australia/Sydney`) | N/A | **None** (writes to `_expenseOutbox`) |

---

## 3. Mandatory Brief §10 Acceptance Matrix & Stakeholder UAT Sign-Off

Every Brief §10 requirement is covered by automated tests **and** must be witnessed in the live UAT rehearsal before Production cutover:

| §10 Area | Automated Verification | Live UAT Stakeholder Check | Sign-Off |
| --- | --- | --- | --- |
| **1. Server-Only Firestore Rules (42 Collections)** | `expensesCutoverReadiness.test.js` + `expensesAcceptance.emulator.test.js` | Direct client read/write to `_expensesUat_*` & prod collections returns `403`. | [ ] Super Admin |
| **2. 6-Role RBAC & Hard SoD Locks** | `expensesRbac.test.js` + `expensesAcceptance.emulator.test.js` + `expenses-entry.test.mjs` | Volunteer accesses `/expenses/` only; SoD-only Super Admin blocked from approval/payment/reports/Transfer PDF; Auditor read-only & blocked from Transfer PDF; self-approval blocked. | [ ] Treasurer / Super Admin |
| **3. Dual-Control AES-256-GCM Payee Vault** | `expensesPayeeVault.test.js` + `expensesAcceptance.emulator.test.js` | Volunteer enters bank details (masked `***-456` / `****7890`); independent officer verifies (`verifierUid !== editorUid`); re-edit resets verification. | [ ] President / Secretary |
| **4. 3 Settlement Modes + Untouched PDF/HEIC + 7-Yr Retention** | `expensesClaims.test.js` + `expensesDocuments.test.js` + `expensesAcceptance.emulator.test.js` | Submit Personal Reimbursement, Direct Supplier Invoice, and Petty Cash Acquittal with PDF & mobile photo/HEIC; confirm original PDF SHA-256 preserved and submitted receipt cannot be deleted. | [ ] Volunteer / Treasurer |
| **5. 3-Variant No-Receipt Certificates (Vector PDF)** | `expensesDeclarations.test.js` + `expensesAcceptance.emulator.test.js` | Generate & preview Certificate PDF for each mode; confirm amount change invalidates stale certificate until regenerated. | [ ] Treasurer / Secretary |
| **6. 4-Band Approvals & Two-Step Constitutional Gate** | `expensesApprovalPolicies.test.js` + `expensesApprovals.test.js` + `expensesAcceptance.emulator.test.js` | Test Band 1 (`<= $100`), Band 2 (`$100.01–$500`), Band 3 (`$500.01–$2,000` with EC minutes), Band 4 (`> $2,000`); confirm `approved` claims stay blocked from `payable` until bank + constitutional gates pass. | [ ] Treasurer + President + Secretary |
| **7. Restricted Bank Transfer Statement PDF** | `expensesTransferStatements.test.js` + `expensesAcceptance.emulator.test.js` | Treasurer generates PDF showing unmasked BSB/Account for Payable claims + *Excluded Claims* reasons; Auditor & SoD Super Admin blocked (`403`). | [ ] Treasurer |
| **8. Manual EFT & Acquittal Payments + Reversals** | `expensesPayments.test.js` + `expensesPayments.emulator.test.js` | Record single & grouped EFT (`payment_initiated` → `paid`), part-payment, Acquittal, and non-destructive Reversal returning claim to `payable`. | [ ] Treasurer |
| **9. CBA NetBank & CommBiz Import + Reconciliation** | `expensesBankImports*.test.js` + `expensesReconciliation*.test.js` | Import real-format CBA NetBank CSV & CommBiz XLSX (with overlap dedup), confirm 1:1 match, split allocation, unlink reversal, exclusion, and wrong-file void. | [ ] Treasurer |
| **10. Notifications & Monthly Reconciliation Reminder** | `expensesNotifications.test.js` + `expensesReminders*.test.js` | Confirm claim lifecycle emails send cleanly via `expensesWorker` (with UAT domain allowlist) and Reconciliation Health Banner reflects unmatched debits. | [ ] Treasurer / Super Admin |
| **11. Suppliers (ABN) + Purchase Requests + 3-Level Budgets** | `expensesSuppliers*.test.js` + `expensesPurchaseRequests*.test.js` + `expensesBudgets` + `expensesAcceptance.emulator.test.js` | Validate ABN checksum, duplicate supplier invoice warning, PR approval → claim conversion, and Annual/Portfolio/Event budget utilisation rollups. | [ ] Treasurer / Portfolio Manager |
| **12. Filtered Operational Reports (PDF & OBA CSV/XLSX)** | `expensesReports*.test.js` + `expensesAcceptance.emulator.test.js` | Filter by FY/Portfolio/Event/Status, toggle Claim vs Line-Item, test custom OBA preset, download CSV/XLSX/Vector PDF, verify zero raw bank numbers & clean Excel import. | [ ] Treasurer + Auditor |
| **13. R2 ZIP Backup (`manifest.csv`) & 7-Day Expiry** | `expensesBackups*.test.js` + `expensesAcceptance.emulator.test.js` | Trigger FY ZIP backup, download & extract ZIP, verify `manifest.csv` SHA-256 matches untouched receipts and zero bank secrets appear; verify expired archive purge leaves source evidence intact. | [ ] Treasurer + Super Admin |
| **14. Calendar `<EventExpensesSummary>` & Event Merge** | `programExtras.test.js` + `EventExpensesSummary.render.test.js` + `eventMergeService.emulator.test.js` | Confirm Event card rollup & `?eventId=` deep links; test merging two UAT events re-links claims/PRs/budgets and writes `event.merged_relinked` audit entry. | [ ] Treasurer / Events Admin |

### Formal UAT Sign-Off Record

- **Treasurer:** ___________________________ **Date:** ______________
- **President:** ___________________________ **Date:** ______________
- **Secretary:** ___________________________ **Date:** ______________
- **Auditor (Read-Only Verification):** ___________________________ **Date:** ______________
- **Super Admin (Cutover Authorisation):** ___________________________ **Date:** ______________

---

## 4. Phase 1 — Hosted UAT Deployment & Rehearsal (Authorised Only)

> **Prerequisite:** Explicit owner approval for UAT deployment. All switches stay in UAT (`MWA_EXPENSES_ENV=uat`, `expenses.live: false`).

1. **Provision UAT Cloudflare R2 Bucket & Scoped Credentials:**
   - Create private Cloudflare R2 bucket `expense-documents-uat` (zero public URL, zero custom domain).
   - Create an R2 API token scoped **only** to `expense-documents-uat` (Object Read & Write).
2. **Store UAT Secrets in GCP Secret Manager** (never commit to git):
   - `MWA_EXPENSES_PAYEE_KEY` — generate fresh 32-byte hex key prefixed `v1:` (e.g. `v1:<64 lowercase hex chars>`).
   - `MWA_EXPENSES_R2_ACCESS_KEY_ID` — UAT R2 Access Key ID.
   - `MWA_EXPENSES_R2_SECRET_ACCESS_KEY` — UAT R2 Secret Access Key.
3. **Configure UAT Runtime Env Vars** on `Website/functions` (`MWA_EXPENSES_ENV=uat`, `MWA_EXPENSES_R2_ACCOUNT_ID=<32-hex-account-id>`, `MWA_EXPENSES_R2_UAT_BUCKET=expense-documents-uat`) and `Centralised Calendar/functions` (`MWA_EXPENSES_ENV=uat`).
4. **Deploy UAT Artifacts (only after explicit authorisation):**
   - Firestore rules & indexes (`Centralised Calendar/firestore.rules`, `Centralised Calendar/firestore.indexes.json`).
   - Website Functions: `expensesApi`, `expensesDocumentsApi`, `expensesWorker`, `expensesMonthlyReminder`.
   - Calendar Functions: `updateProgramExtras`, `previewEventMerge`, `mergeEvents`.
   - Hosting bundles (Website + embedded Calendar).
5. **Run UAT Rehearsal:**
   - Confirm banner displays **MWA · UAT TEST ENVIRONMENT**.
   - Execute all 14 checks in Section 3 using synthetic UAT claims, receipts, and bank statements.
   - Collect written sign-off from Treasurer, President, Secretary, Auditor, and Super Admin.

---

## 5. Phase 2 — Authorised Production Cutover Procedure

> **Hard Gate:** Execute ONLY after all 14 Section 3 checks are signed off AND MWA explicitly authorises Production cutover. Never migrate synthetic `_expensesUat_*` test records into Production collections — Production starts completely clean.

1. **Provision Isolated Production R2 Bucket & Fresh Keys:**
   - Create private Cloudflare R2 bucket **`expense-documents`** (zero public access).
   - Issue a **new, separate** R2 API token scoped **only** to `expense-documents`.
   - Generate a **brand-new** 32-byte AES-256-GCM Production key (`v1:<64-hex>`) for `MWA_EXPENSES_PAYEE_KEY` (store a sealed break-glass recovery copy in MWA's offline officer vault — losing this key makes encrypted bank records unreadable and requires re-entry/re-verification).
   - Update GCP Secret Manager versions for `MWA_EXPENSES_PAYEE_KEY`, `MWA_EXPENSES_R2_ACCESS_KEY_ID`, and `MWA_EXPENSES_R2_SECRET_ACCESS_KEY`.
2. **Prepare Production Cutover PR (Branch off `main`, CI + Approval Required):**
   - Flip `"live": false` → `"live": true` for `"id": "expenses"` in **both**:
     - `Website/functions/adminModules.json`
     - `Centralised Calendar/functions/adminModules.json`
   - Refresh `Website/guides/expenses.guide.mjs` with final UAT-approved Help Centre wording, update `Website/guides/approvals.json` with formal approval date/role, rebuild PDF & Khadim assets via `node Website/guides/build.mjs`, and verify `Website/guides/guides.test.mjs` passes.
   - Run `node scripts/verify-expenses-cutover.mjs --target=production` and confirm **9/9 PASS**.
   - Run full CI + CodeQL + owner review and merge into `main`.
3. **Switch Production Environment Variables & Deploy (Authorised):**
   - Set `MWA_EXPENSES_ENV=production` and `MWA_EXPENSES_R2_PROD_BUCKET=expense-documents` on Website Functions (`expensesApi`, `expensesDocumentsApi`, `expensesWorker`, `expensesMonthlyReminder`) **and** `MWA_EXPENSES_ENV=production` on Centralised Calendar Functions (`mergeEvents`, `previewEventMerge`, `updateProgramExtras`).
   - Deploy Firestore rules & indexes (already 100% symmetrical across all 21 production collections & 25 production indexes), Website Functions, Calendar Functions, and both Hosting sites.
4. **Post-Cutover Live Production Smoke Checks (Zero Real Payouts Until Verified):**
   - Confirm the `MWA · UAT TEST ENVIRONMENT` banner is **gone** on `/expenses/` and `/admin-login?module=expenses`.
   - Confirm `/api/expenses/health` (or `/api/expenses/me`) reports `environment: "production"` and rejects unauthenticated requests (`401`).
   - Confirm direct client reads/writes to `expenses`, `_expensePayeeVault`, and `financeAudit` return `403`.
   - Seed initial Production roles (`Treasurer`, `President`, `Secretary`, `Auditor`, initial `Portfolio Managers` & `Volunteer Claimants`), verify default 4-band Approval Policy, configure MWA's real CBA account label + masked last-4 digits in Bank Reconciliation, and verify Calendar Event cards show `<EventExpensesSummary>` without the `UAT` badge and legacy inline `ProgramExtras` expense inputs are read-only.
   - Update `Project Documentation/2. Tech Docs/MWA Web Project - Codex and Code Handover.md` with exact live deployment timestamps, commit SHA, and smoke-test evidence.

---

## 6. Rollback & Emergency Stop Procedure

If any issue arises during or after Production cutover:

1. **Immediate Feature Freeze (Non-Destructive):**
   - Revert `"live": true` → `"live": false` in both `Website/functions/adminModules.json` and `Centralised Calendar/functions/adminModules.json` and redeploy Hosting + Calendar Functions. This immediately hides live Expenses entry surfaces and restores legacy Calendar `ProgramExtras` fallback while preserving every Production Firestore & R2 record untouched.
2. **Backend Isolation (If Required):**
   - Roll back `MWA_EXPENSES_ENV` to `uat` (or pause `expensesWorker` / `expensesMonthlyReminder` Cloud Scheduler jobs) so no further Production writes or emails occur while investigating.
3. **Zero Destructive Deletes:**
   - Never delete documents from `expenses`, `expenseAttachments`, `expensePayments`, or `financeAudit`, and never delete objects from `expense-documents` (`claims/...`) — all submitted financial records are subject to 7-year ACNC & NSW statutory retention.
