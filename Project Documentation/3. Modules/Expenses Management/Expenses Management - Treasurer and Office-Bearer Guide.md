# MWA Expenses Management — Treasurer & Office-Bearer Guide

- **Audience:** Treasurer, President, Secretary, Portfolio Managers, Auditor, and Super Admin
- **Admin Entry URL:** `/admin-login?module=expenses` (Admins with the `expenses` module grant)
- **Accounting Boundary:** **OBA remains MWA's authoritative accounting, general ledger, GST, and statutory financial reporting system.** Expenses Management manages operational expense evidence, approvals, constitutional payability gates, restricted Bank Transfer Statements, manual payment tracking, bank-statement reconciliation, budgets/PRs, and OBA/backup exports. It never moves funds automatically or posts directly to OBA.

---

## 1. Roles & Separation-of-Duties (SoD) Matrix

Roles are assigned inside **Expenses → Settings & Backups → Roles & Volunteer Claimants** (by Treasurer or Super Admin).

| Role | Scope & Core Capabilities | Hard Safety Locks |
| --- | --- | --- |
| **Volunteer Claimant** | Submit, edit returned, and withdraw **own** claims & purchase requests; manage own encrypted bank details. | Zero Admin Console access; cannot view other people's claims. |
| **Portfolio Manager** | View & **Endorse** claims/PRs within assigned `portfolioIds`; submit own claims. | Cannot approve, pay, verify bank details, or generate Transfer Statements. |
| **Treasurer** | Full operational finance workflow: approve claims, record constitutional evidence, verify payee bank details, generate Bank Transfer Statement PDFs, record/reverse payments, import & reconcile CBA bank statements, manage suppliers/budgets/policies/settings, export Reports & R2 ZIP backups. | Cannot approve own claims; cannot verify bank details they themselves entered/edited (`verifierUid !== editorUid`). |
| **President / Secretary** | Approve claims, record constitutional evidence (2nd office-bearer co-authorisation, EC resolution minutes, dual payment authority), verify payee bank details, generate restricted Bank Transfer Statement PDFs, view Payments/Bank Register/Reports/Audit. | Cannot approve own claims; cannot verify bank details they entered/edited; cannot mutate bank imports/reconciliation or payment execution (Treasurer-scoped). |
| **Auditor** | Read-only access across all claims, approvals, payments, bank register, suppliers, budgets, filtered Reports (CSV/XLSX/PDF), backup job history, and `financeAudit`. | Strictly read-only; **blocked (`403`)** from generating unmasked Bank Transfer Statements. |
| **Super Admin (SoD-only)** | Manage roles, settings, and trigger/download R2 ZIP evidence backups. | Hard Separation-of-Duties locks: **blocked (`403`)** from approving claims, verifying bank details, reading raw financial reports, recording payments, or generating unmasked Bank Transfer Statements unless also explicitly assigned an office-bearer role. |

---

## 2. The 11-Tab Operational Workspace

1. **Overview:** Live KPI cards (Submitted/In Review, Returned, Approved Awaiting Gate, Payable, Payment Initiated, Paid, Unmatched Bank Debits), Reconciliation Health Banner, and quick navigation.
2. **New Expense:** Create 3-mode claims on behalf of yourself (or pre-filled via `?eventId=` from Calendar).
3. **My Expenses:** Your personal claims & personal encrypted bank details.
4. **Pending Approvals:** Portfolio endorsement, Officer approval, Return for Correction, Reject, Bulk actions, and Constitutional Evidence recording.
5. **Payments:** Payable queue, Excluded/Gate-Blocked claims list, restricted **Bank Transfer Statement PDF** generator, manual EFT/Acquittal recording, and non-destructive Payment Reversals.
6. **Bank Reconciliation:** MWA bank account register (masked suffix only), CBA NetBank & CommBiz CSV/XLSX import wizard, multi-factor auto-match suggestions, 1:1 & split/grouped reconciliation, unlink reversals, and non-expense exclusions.
7. **Suppliers:** Supplier directory with Australian **ABN checksum validation**, encrypted supplier bank vault, duplicate invoice detection, and active/inactive lifecycle.
8. **Purchase Requests:** Optional pre-spend approvals and one-click conversion to Draft Claim.
9. **Budgets:** 3-level operational budgets (**Annual**, **Portfolio**, **Event**) per AU Financial Year (`1 Jul – 30 Jun`) with committed/approved/paid utilisation rollups and soft warnings.
10. **Reports:** Multi-dimensional filtered operational register (Claim-level or Line-Item), 3 built-in + custom saveable OBA column presets, UTF-8 BOM formula-safe CSV, 2-sheet XLSX, and A4 Landscape server vector PDF.
11. **Settings & Backups:** Role & volunteer claimant management, versioned 4-band Approval Policies, Payee Bank Verification queue, Monthly Reconciliation Reminder settings, and Server-Side R2 ZIP Evidence Backups.

---

## 3. Verifying Payee Bank Details (Dual Control)

1. Open **Settings & Backups → Payee Bank Verification** (or inspect via **Suppliers**).
2. Confirm the volunteer or supplier's bank details out-of-band (e.g. official supplier tax invoice, verified phone confirmation).
3. Click **Verify** (or **Reject** with a reason so the claimant/supplier can re-enter).
4. **Dual-control rule:** The officer verifying the bank record must be a **different user** from the person who entered/edited it (`verifierUid !== editorUid`).

---

## 4. Reviewing Claims & Two-Step Constitutional Payability Gate

MWA enforces an **"Approve First, Gate Before Payout"** workflow configured under **Settings & Backups → Approval Policies** (versioned; historical approvals remain pinned to the policy version active when approved):

- **Default 4 Amount Bands:** `<= $100`, `$100.01–$500`, `$500.01–$2,000`, `> $2,000`.
- **Step 1 — Initial System Approval:**
  1. Open **Pending Approvals**, inspect every attachment/certificate, check totals, GST, supplier/duplicate invoice warnings, and budget indicators.
  2. Portfolio Managers click **Endorse Portfolio** (optional pre-check).
  3. Any one of **Treasurer, President, or Secretary** clicks **Approve Claim** (or **Return for Correction** / **Reject** with a mandatory reason).
  4. Nobody may approve their own claim.
- **Step 2 — Constitutional Payability Gate:**
  - After Step 1, the claim moves to **Approved (Awaiting Gate)** until all policy gates pass:
    1. **Payee Bank Verification** (required for `personal_reimbursement` and `direct_supplier_invoice`; not required for `already_paid_acquittal`).
    2. **Constitutional Expenditure Authority:**
       - `<= $500`: Independent co-authorisation by a **second distinct office-bearer** (Treasurer, President, or Secretary).
       - `> $500`: **Executive Committee (EC) Resolution** minutes reference, resolution date, and optional signed minutes PDF upload.
    3. **Dual Payment Authority (`> $200` default):** Independent payment co-authorisation recorded by a second office-bearer.
  - Once all required items are satisfied, the claim automatically advances to **Payable**. Any claim still missing a gate appears under **Excluded / Gate-Blocked Claims** with the exact missing requirement(s).

---

## 5. Restricted Bank Transfer Statement PDF & Recording Payments

> **Handling sensitive PDFs:** The Bank Transfer Statement PDF decrypts verified BSB and account numbers **in server memory only** for **Treasurer, President, or Secretary**. Download only when ready to enter transfers in CBA NetBank/CommBiz, then **permanently delete the local PDF file**. Never email, message, or archive unmasked Bank Transfer Statements.

1. Open **Payments**, select specific Payable claims (or leave unselected for all eligible claims), and click **Preview / Generate Bank Transfer Statement PDF**.
2. Review both the **Payable Transfer Table** and the **Excluded / Gate-Blocked Claims** section.
3. Enter the transfers manually in MWA's online banking (CBA NetBank / CommBiz) using the suggested EFT reference.
4. Back in **Payments**:
   - **For EFT reimbursements / supplier payments:** Click **Record EFT** (single or grouped for the same payee), enter the bank reference, date, and AUD amount, and choose **Payment Initiated** (if awaiting 2nd bank signatory) or **Paid**. When a pending transfer clears, click **Mark Paid**.
   - **For Card / Petty Cash Acquittals:** Select Acquittal claims separately and click **Record Acquittal** with the card/voucher reference.
5. **Reversing a Mistake:** To correct a recording error, open the payment in Payment History and click **Reverse** with a reason. The payment is preserved as `reversed` in the audit trail and linked claims return to `payable`. *(Reversing a record does **not** recall money from the bank.)*

---

## 6. Bank Statement Import, Reconciliation & Monthly Reminders

1. **Upload Statement (Treasurer only):**
   - Open **Bank Reconciliation → Upload Statement**.
   - Select the MWA Bank Account (stored with masked last-4 digits only — never full BSB/account numbers) and format preset (**CBA NetBank headerless 4-column CSV**, **CBA CommBiz CSV/XLSX**, Westpac, NAB, ANZ, St.George, or saveable **Custom Mapping**).
   - Upload CSV or `.xlsx` (up to 2 MB / 2,000 rows), click **Parse & Preview Statement** to inspect duplicates/totals, then **Commit Import**.
   - Overlapping statements automatically skip duplicate rows by cryptographic fingerprint + sequence. Wrong files can be non-destructively **Voided** from Import History.
2. **Reconcile Debits:**
   - Review the **Suggested Matches** queue (scored by amount, reference, payee, and date proximity) and click **Confirm Match** for 1:1 matches.
   - Use **Split / Grouped Allocation** when one bank debit settles multiple payments/claims or includes bank fees/adjustments.
   - Use **Unlink** (with reason) to reverse an incorrect match, or **Exclude** (with category & reason) for non-expense debits (e.g. internal transfers).
3. **Monthly Automated Reminder:**
   - `expensesMonthlyReminder` runs on the **1st business day of each month (`09:00 Australia/Sydney`, skipping Jan 1)** and enqueues an idempotent digest to configured officers summarising prior-month unmatched bank debits and overdue approvals. Configure recipients/thresholds in **Settings & Backups**.

---

## 7. Operational Reports (OBA Entry) & R2 ZIP Backups

- **Filtered Reports (`Reports` tab — Treasurer, President, Secretary, Auditor):**
  - Filter by AU Financial Year, Date Range, Portfolio, Calendar Event (including *Unlinked* or deep-linked from Calendar `?eventId=`), Supplier, Category, Status, Settlement Mode, Reconciliation State, or search text.
  - Toggle between **Claim-Level** (default) and **Line-Item** granularity. `Draft` and `Withdrawn` claims are excluded by default unless toggled on.
  - Choose one of 3 built-in OBA presets (*Standard OBA Claim Register*, *OBA Line-Item Account Coding*, *Auditor Governance & Reconciliation Pack*) or create/archive custom column presets (`settings.manage`).
  - Export **CSV** (UTF-8 BOM, formula-injection neutralised), **XLSX** (2 sheets: `OBA Export` + `Summary & Filters`), or **Vector PDF** (A4 Landscape branded report). **Masked bank indicators only** — zero decrypted bank numbers ever appear in reports.
- **R2 ZIP Evidence Backups (`Settings & Backups` — Treasurer & Super Admin trigger/download; Auditor/President/Secretary read-only history):**
  - Scope by **AU Financial Year**, **Date Range**, or **All Financial Years**, with toggles for *Include Superseded Evidence* (default ON for 7-year trail) and *Include Drafts/Withdrawn* (default OFF).
  - Generates a server-side ZIP containing untouched original PDFs/images verified against stored SHA-256 (`evidence/{FY}/{claimNumber}/...`), `manifest.csv`, `claims-index.csv`, and `README.txt`. **Zero `_expensePayeeVault` reads and zero bank details.**
  - Temporary ZIP archives expire after **7 days** (`410 backup-expired`); expiring or purging a backup removes only temporary `backups/...` objects and never touches source `claims/...` evidence.

---

## 8. Calendar Event Integration

- Every Calendar Event card displays a read-only **`<EventExpensesSummary>`** section (Pending/Committed, Approved/Payable, Paid/Reconciled totals + optional Event Budget pill + **View Event Report** and **+ New Expense** deep links).
- During UAT (`expenses.live: false`), `<EventExpensesSummary>` displays a **UAT** badge for `expenses`-authorised admins while legacy inline `ProgramExtras` expense notes remain untouched.
- Once **Production cutover** sets `expenses.live: true`, new inline `ProgramExtras` expense edits are automatically retired while any pre-existing historical `event.expenses` notes remain preserved read-only.
- Merging two Calendar Events (`EventMergeModal`) enforces `expenses` module access whenever linked expense records exist, previews linked counts and duplicate active budget warnings, transactionally re-links all `expenses`, `lineItems`, `purchaseRequests`, and `budgets` to the surviving event, closes any duplicate same-FY active Event budget, and records an immutable `event.merged_relinked` audit entry.
