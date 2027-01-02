# MWA Expenses Management — Volunteer Claimant Guide

- **Audience:** Registered MWA Volunteers and Portfolio/Event Claimants
- **Portal URL:** `/expenses/` (verified Google sign-in; no Admin Console access required)
- **Environment Notice:** While the module displays the **MWA · UAT TEST ENVIRONMENT** banner (`live: false`), use it for testing and rehearsal only. Do not submit real claims or rely on UAT payments until MWA formally announces Production go-live.

---

## 1. Getting Access

1. Visit `/expenses/` and sign in with your verified **Google** account registered with MWA.
2. You must have an active Expenses role (`volunteer`, `portfolio_manager`, or an office-bearer role) with **Claimant Eligibility** enabled in *Expenses → Settings*.
3. If you see *"No Expenses role is assigned"*, ask the MWA Treasurer or Super Admin to activate your claimant profile.
4. Volunteers only see their **own** claims, purchase requests, and reimbursement bank details (`Overview`, `New Expense`, `My Expenses`, `Purchase Requests`).

---

## 2. Setting Up Your Reimbursement Bank Details

You only need bank details if you are claiming **Personal Reimbursement** (money you spent out of pocket).

1. Open **My Expenses → My Reimbursement Bank Details** (or the link shown on the New Expense form).
2. Enter:
   - **Account Holder Name** (exactly as held by your bank)
   - **BSB** (6 digits, e.g. `062-000`)
   - **Account Number** (5–9 digits)
3. Click **Save Bank Details**.
4. Your bank details are encrypted immediately using **AES-256-GCM** and displayed in masked form only (e.g. `***-000` / `****6789`).
5. An independent MWA office-bearer (**Treasurer, President, or Secretary**) must verify your bank details before any reimbursement can be paid. Until verified, the status shows **Pending Verification**.
6. If you edit your bank details later, verification resets automatically and must be confirmed again by an officer.

> **Security rule:** Enter bank details **only** inside `/expenses/`. Never send BSB or account numbers by email, SMS, WhatsApp, or MWA Khadim.

---

## 3. Optional Purchase Requests (Pre-Approval Before Spending)

If your portfolio or event requires pre-approval before making a purchase:

1. Open **Purchase Requests → New Purchase Request**.
2. Choose the **MWA Portfolio**, optional **Calendar Event**, optional **Supplier**, estimated amount, category, and justification.
3. Save as draft or click **Submit Purchase Request**.
4. Once approved by an officer, open the approved Purchase Request and click **Convert to Draft Claim** to pre-fill a new expense claim when you are ready to attach receipts.

---

## 4. Submitting an Expense Claim

1. Open **New Expense** (or use the **+ New Expense** link directly from a Calendar Event card to pre-fill the Event).
2. Choose the correct **Settlement Mode**:

| Settlement Mode | When to Use It |
| --- | --- |
| **Personal Reimbursement** | You paid with your own personal funds and MWA needs to reimburse you via EFT. |
| **Direct Supplier Invoice** | The supplier has not been paid yet; MWA will pay the supplier directly using the invoice/supplier bank details. |
| **Already Paid by MWA / Petty Cash Acquittal** | Paid using an MWA card or MWA petty cash; you are submitting the receipt/proof to acquit the spend (no reimbursement is paid). |

3. Select the **MWA Portfolio** and (if relevant) link the **Calendar Event**.
4. Enter the **Incurred Date**, a clear **Claim Summary**, and the **Supplier** (pick from MWA's supplier directory or enter the vendor name, plus Invoice Number for supplier invoices).
5. Add one or more **Line Items** (category, item description, AUD amount, and tick **GST** only if the tax invoice shows GST).
6. Attach supporting evidence (Section 5) or complete a No-Receipt Declaration (Section 6).
7. Review the total and click **Submit Claim** (or **Save Draft** to finish later).

---

## 5. Uploading Receipts & Tax Invoices

- **Accepted formats:** PDF (`application/pdf`), JPEG, PNG, WebP, and iPhone HEIC/HEIF photos.
- **Limits (configurable by Treasurer):** Default up to **10 MB per file**, **10 files per claim**, and **25 MB total per claim**.
- **Mobile capture:** On a phone, tap **Take Receipt Photo** to open your camera directly, or **Choose PDF or Image** to pick a file.
- **Quality check:** Ensure the supplier name, purchase date, items, GST (if applicable), and total amount are clearly legible.
- **7-Year Statutory Retention:** Original PDFs and images are stored untouched in private storage. Once a claim is submitted, attachments **cannot be deleted** (required for 7-year ACNC & NSW statutory record-keeping). If a claim is returned for correction, you can upload replacement/additional evidence while the original trail is preserved.

---

## 6. What If You Do Not Have a Receipt?

Always ask the merchant for a duplicate receipt or tax invoice first. If a receipt genuinely cannot be obtained:

1. On the draft or returned claim, tick **No receipt available — complete Statutory / Expense Declaration**.
2. The form automatically loads the declaration template matching your claim's **Settlement Mode**.
3. Select the **Reason**, enter who you paid and how, and write a clear explanation (minimum 15 characters) describing what was purchased, for which MWA activity, and why no receipt exists.
4. Type your **Full Legal Name** (digital signature) and tick the attestation checkbox only if the declaration is true and accurate.
5. Click **Generate & Preview Certificate PDF** to create the official **Certificate of Expense** PDF, verify it looks right, and submit the claim.

> **Important:** If you change the claim amount, settlement mode, or line items after generating a Certificate, the Certificate becomes stale and must be regenerated before submission.

---

## 7. Tracking, Editing Returned Claims & Withdrawing

Open **My Expenses** and click any claim to see its status timeline and activity log:

| Status | Meaning & Next Step |
| --- | --- |
| **Draft** | Only visible to you. Edit or delete draft, or submit when ready. |
| **Submitted / Under Portfolio Review / Pending Approval** | With MWA officers for review. You will receive email updates on decisions. |
| **Returned for Correction** | Open the claim, read the reviewer's note, click **Edit Claim**, fix the issue or add evidence, and click **Resubmit Claim**. |
| **Approved (Awaiting Gate)** | Initially approved; MWA officers are completing constitutional / bank-verification checks. |
| **Payable** | All checks passed; queued for Treasurer payment. |
| **Payment Initiated** | Entered in MWA online banking and awaiting bank authorisation/release. |
| **Paid** | Reimbursed, supplier paid, or card/petty cash acquittal recorded. |
| **Rejected** | Closed with reason. Read the explanation; submit a new claim only if instructed. |
| **Withdrawn** | Cancelled by you while still open (paid claims cannot be withdrawn). |
