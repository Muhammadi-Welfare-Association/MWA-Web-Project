# Membership Management

Implementation is on Issue [#123](https://github.com/Muhammadi-Welfare-Association/MWA-Web-Project/issues/123), merged into `main` on 16 December 2026 through PR [#127](https://github.com/Muhammadi-Welfare-Association/MWA-Web-Project/pull/127). Later work uses one issue and branch per item. No Membership or My MWA function is live, and it is not release-complete. Do not merge without review/approval or enable live providers, imports, notices, financial changes or production deployment without the required approval.

The Version 2.0 master brief, original prompt, Word companion and reference XLSX are in the original canonical checkout's `Project Documentation/3. Modules/Membership Administration/`. Approved chat decisions override earlier proposals in those documents. The single authoritative change history, actual test results and remaining work are in [the shared handover](<../Project Documentation/2. Tech Docs/MWA Web Project - Codex and Code Handover.md>). This guide describes current behavior; earlier checkpoint descriptions remain in Git history and the handover.

## Identity and access

`communityPeople/{personId}` is the permanent individual identity. `memberships/{membershipId}` stores a separate membership and its original human membership number as text, including leading zeros. Email, mobile and membership number are not relational person keys. Preserve original module records and link their reviewed identities through private `_communitySourceLinks`; existing Form Insights respondents, reviewed links, contacts and merges remain authoritative in their original scope. A source activity never grants marketing consent, admission, financial clearance or account ownership.

One person retains one Firebase UID and managed password. Never automatically merge/delete active Auth accounts. Shared, ambiguous, conflicting or stale identities go to assisted review. Approved historical membership certification is separate from new-applicant admission and from financial reconciliation. Imported `paid`/`active` flags alone cannot grant financial benefits.

Raw community, identity-index, approval, financial, audit and job stores deny direct client access, including administrator clients. Server handlers verify native nonrevoked Auth tokens and current UID-bound admin grants; privileged transactions reread authority. Owner protection remains unchanged. Fixed legacy `members` permissions inherit none of the new grants.

| Explicit grant | Scope |
| --- | --- |
| `membership-community` | Community directory, corrections, identity/source review |
| `membership-admin` | Membership register, application administration, controlled imports |
| `membership-approval` | Admission/historical certification and final reinstatement decisions |
| `membership-finance` | Fees, receipts/reconciliation, dues and financial benefits configuration |
| `membership-export` | Protected exports, also requiring each independent source scope |
| `membership-drive` | Consented recruitment tracking and scoped reporting |
| `membership-election` | Read-only constitutional standing/eligibility history, without private finance |

Finance and export additionally require explicitly assigned President, Secretary or Treasurer `membershipOffice`, or Super Admin. Mere module access is insufficient. Notification settings require Tools & Automation **and** the respective module scope; membership financial notifications preserve protected financial-office checks.

## Registration, sign-in and account security

My MWA routes `/my-mwa` and `/member-login` preserve public website access. Verified conflict-free registrations may create a community person; existing/ambiguous contacts require assisted identity review before linking. Nonmembers receive profile/application/status choices without member-only details or benefits. Admission and payment continue on the same UID/person.

The isolated `communityPasswordApi` brokers verified email or linked mobile plus the same Firebase-managed password. It binds no mailbox/R2 secrets and exposes no public email lookup. Raw passwords go only to Firebase Auth; no passwords or password hashes are stored in Firestore. Rate keys hash identifiers/network information, never credentials. The server derives the trusted GFE client-IP hop. App Check, website Origin and JSON guards apply.

Mobile-first setup/recovery uses fresh native SMS proof, verified same-account ownership and an explicit own-account/password confirmation. A private unroutable `@mwa-login.invalid` identifier enables Firebase's managed password for mobile-only accounts; it is not a verified contact or public sign-in lookup. The private operation lock/lease handles concurrent/interrupted requests. Recovery cannot overwrite a real email or protected administrator account. SMS alone never opens private membership data; subsequent managed-password sign-in is required. Refresh tokens are revoked after an authorised password change.

Verified-email additions/changes require recent managed-password proof, a private 24-hour UID/person/source-bound intent, native Firebase verification of the exact new address and another recent password proof. Current contact indexes, native Auth collisions and protected identities are rechecked. Completion preserves UID/person/password, retains private old-contact provenance, replaces active indexes and revokes sessions. The finish control remains reachable when an email-only account's old profile projection is held after native verification. Expired/stale/conflicting requests require assistance. Existing verified-email users use email recovery; mobile-only SMS recovery is unavailable after verified email is linked. Verified-mobile replacement remains assisted rather than an uncontrolled overwrite.

Relevant default-off flags: `MWA_COMMUNITY_PASSWORD_GATEWAY_ENABLED`, `MWA_COMMUNITY_MOBILE_PASSWORD_ENABLED`, `MWA_COMMUNITY_EMAIL_CONTACT_ENABLED`; client `VITE_MWA_MOBILE_REGISTRATION_ENABLED`, `VITE_MWA_EMAIL_CONTACT_ENABLED`. The broker also requires reviewed `MWA_COMMUNITY_AUTH_SERVICE_ACCOUNT`, correct public `MWA_FIREBASE_WEB_API_KEY`, App Check and provider configuration. Never put private keys in source, client configuration or chat.

## Applications and constitutional membership

Ordinary membership is applied for. Honorary membership is awarded through the approved constitutional nomination/resolution process and is not an application choice. Honorary fee exemption does not create voting or office rights.

New applicants may submit zero, one or two nominations to request assistance. Two distinct, eligible, officer-verified referees (at least one Ordinary Member, clause 5.1) are always mandatory before approval. **Meeting rule (user decision, 15 December 2026, Issue #196):** an applicant who names two existing members does not need a personal meeting. A meeting is required when fewer than two are named, or when a nominee is refused, removed or replaced; that requirement stays until a meeting is recorded, even if the same nominee is verified later. Replacement nominees can be arranged only after the meeting, and recording or invalidating a meeting resets verifications. Meeting, referee and decision writes require a current protected `membershipOffice` of `secretary`, `president` or `treasurer` plus explicit `membership-admin`, or the Super Admin owner exception; the acting office is recorded. The `membership-approval` module gives read access to the queue but cannot record decisions. **The Executive Committee decides every application (clause 5.2):** the officer records its approval or rejection with the resolution date and reference, and a private internal note. The same officer may verify referees and record the EC decision. Older evidence without a trusted recorded authority requires officer rereview. Applicant views omit private meeting/referee evidence.

**Accounts and verified contacts (user decision, 15 December 2026, Issue #198):** Sign in and Create account offer Mobile and Email. Email offers Google first, then other addresses; Microsoft and Apple are shown as coming soon and do nothing. A verified Google sign-in opens My MWA for everyone without an MWA password, and SMS alone never opens an account. Both a verified email and a verified mobile are required before a membership application; the server enforces this at submission. The second contact can be skipped until then. An unverified contact gives no access. A contact that belongs to someone else goes to the Secretary and is only disclosed after its code has been proven; accounts are never merged. **Admin stays separate (user decision, 15 December 2026):** the Admin console opens only through Google with an email registered in Admin Team, never by phone. An admin email used in My MWA is an ordinary community account, and its My MWA password or SMS session is refused by Admin. An admin's sign-in email cannot be changed from My MWA.

Emailed codes are six digits, last 10 minutes, allow five wrong attempts and can be resent after 60 seconds. Limits are five per email and per account each hour, 20 per network each hour and 400 a day overall. They run in the isolated `communityEmailCodeApi`, which binds only the mailbox secrets and the existing `BOOKING_OTP_HMAC_KEY`. Default-off gates: `MWA_COMMUNITY_EMAIL_CODE_ENABLED` and `VITE_MWA_EMAIL_CODE_ENABLED`. With them off, email sign-up keeps the verification link. The page header shows each signed-in contact and role for display only; it is never used for access decisions.

**Identity review and contact changes (user decision, December 2026, Issue #210):** when someone's My MWA contacts differ from their membership record, the Secretary identifies them (see #204 below for how) and chooses one of three outcomes. (1) Link the membership: its contacts are updated from those already verified in My MWA, never typed in. (2) Ask the person to update My MWA first: the request stays open and is finished later. (3) Reject: the person can use another contact or apply. Linking needs a protected `membershipOffice`, or the existing Super Admin exception. The number, join date and standing are unchanged; accounts are never merged; a record that already has an account, or an account with its own application or membership, is refused. Closing a request releases the account unless another open request still holds it.

A verified email or mobile can be replaced one at a time, after a fresh password or Google sign-in and a code to the new contact. The other contact is then locked for seven days. The server counts this from when the other contact was last verified, so adding a first contact also delays replacing the existing one. The old email is warned of an email change; the verified email is warned of a mobile change. My MWA shows a notice for seven days and other sessions are signed out. Google sign-in for the old mailbox is unlinked.

The wait can be waived only by the Secretary (face-to-face check) and then the President or Treasurer: two different people, one change, 24 hours. Someone who has lost both contacts needs the same two approvals; the Secretary then hands over a one-time recovery code. It is stored only as a keyed hash, lasts 24 hours and allows five wrong attempts. The person proves a new email and sets their own password or uses Google. The Super Admin has no exception for these approvals. Administrator accounts cannot use any of these routes.

Default-off gates: `MWA_COMMUNITY_CONTACT_CHANGE_ENABLED` with `VITE_MWA_CONTACT_CHANGE_ENABLED` (also needs both email-code gates), and `MWA_COMMUNITY_MEMBERSHIP_CLAIM_ENABLED` with `VITE_MWA_MEMBERSHIP_CLAIM_ENABLED`. The release of accounts after a closed request, and the seven-day wait in the older email-link flow, are not gated. Warnings are sent by the `communityContactNotice` trigger, which must be deployed before either contact-change flow is switched on.

**Existing members reclaiming a membership (user decisions, 15–16 December 2026, Issue #204, amends #198 and #210):** someone whose verified contact is on an unclaimed member record, and whose name matches exactly one such record, signs up normally instead of being stopped. Nothing about the record is shown at that point. Once email and mobile are both verified, My MWA offers the membership if both contacts and the name match one record and neither contact is shared. It shows only a first name, surname initial and the last characters of the number. After the person confirms, the account moves to that record with no officer step; number, join date and standing are unchanged and nothing is charged. A different name, a different contact or a shared contact goes to the Secretary, and a rejected claim can be sent again but is never completed automatically. The Secretary may check a claim face to face, or by phone or email using a contact already on the old record that is neither shared nor claimed. A contact still listed on an unclaimed family record no longer blocks the Secretary's link; a contact belonging to another account does. Same default-off claim gates as above.

**Inviting existing members (Issue #204, D14):** `membership-invitations.js` at `/api/membership/invitations`, screen "Invitations" under People.

- **Who:** current members (approved, active or suspended) with no My MWA account. The page first lists missing, shared or returned contacts and repeated names.
- **Sending:** only the Secretary or President, and only for exactly the people and number shown. One pilot group first (about 10, at most 15), then everyone else (at most 300 per send). Each person is checked again just before their email goes out, and an uncertain send is never repeated automatically.
- **Reminders:** at most two, each due two weeks after the previous email and each confirmed like any other send. Nobody who has an account is reminded.
- **Phone list:** members who cannot be emailed, or who have not connected two weeks after the second reminder. Only the Secretary records calls. "Does not want to use My MWA" ends all contact. The Treasurer and Super Admin can view the page.
- **Email:** gives no membership details, in case an address is out of date.
- **Gates:** sending needs `MWA_MEMBERSHIP_INVITATIONS_ENABLED` and `MWA_COMMUNITY_MEMBERSHIP_CLAIM_ENABLED`, both default off. The list can be checked while sending is off. Private collections `_membershipInvitationEmails`, `_membershipInvitationCalls` and `_membershipInvitationBatches`.

**Membership Register (Issue #234, access agreed 16 December 2026):** `membership-register.js`, routes `POST /api/membership/memberships/search` and `/detail`. Search by name or number, with filters for standing, category and My MWA account. Each search covers the whole register and gives the true total; above 5,000 memberships it stops with a message instead of showing part of the list. Membership Admin sees standing and dates. Fees are added only with Membership Finance (which also needs an office), and email and mobile only with Community Database access. The amount due comes from the payment service; when that cannot confirm it, no amount is shown. Opening a member is audited without personal details, and search text is never put in a web address.

**Online application form (user decision, 15 December 2026, Issue #197):** covers the EC-approved manual form v1.0 (4 July 2012). Address, age in years (18 or over) and date living in NSW since (at least six months) are required; home phone and alternate email are optional. It asks about previous MWA membership, any expulsion in the last 10 years and up to three other organisations. Declarations cite clause 3.1 of the 2026 constitution, and a typed name with the server's Sydney date replaces the signature. The answers are the applicant's own statements: they are highlighted for officers, never block an application and never prove eligibility. They are stored privately on the application, returned only with `membership-admin`, and left out of audit entries, applicant views and the workbook export. Renewals do not repeat the form.

Ordinary applicants pay **after EC approval, before activation**. Never-paid approvals carry over 30 June, with a protected officer reviewing/issuing the new-year fee snapshot; no repeat referral process or invented approval expiry is imposed. Historical register certification uses separately reviewed original-register/join-date evidence and grants no financial clearance from an imported status.

## Annual fees, renewal and reinstatement

Approved baseline: AUD 140 annual fee; joining fee AUD 0, with an option for a future approved EC charge. Future fee schedules are versioned/editable. Principal cannot be waived. Fee snapshots and source evidence are retained; client prices and imported paid tags are never authoritative.

Renewals open 90 days before 30 June (1 April). Eligible verified Ordinary memberships receive a next-year bill automatically; duplicates, arrears, uncertain identity or source history go to officer review. July is grace; constitutional fee suspension starts 1 August, and unpaid annual principal results in cessation on 1 October. Maintain immutable suspension/cessation/restoration history. Actual principal payment prevents nonpayment cessation; disciplinary or unrelated standing restrictions are never automatically cleared by a payment.

Daily late fee remains **AUD 0**. Any future EC-approved nonzero rate requires at least **six calendar months' documented member notice**, by 1 February for a 1 August start. Saving a setting is not delivery of notice. Immutable notice evidence binds the approved rate/period. Accrual begins 1 August, stops at principal clearance or cessation, and never extends beyond 30 September for that annual obligation. Receipts apply to annual principal first, then late fees. Accrued late fee must be paid or separately EC-waived; annual principal remains non-waivable. Preserve historical bill versions and rate evidence; do not retrospectively invent debt.

After cessation, return requires the member's explanation, verified recorded outstanding dues plus the current year's annual fee, then separate authorised office-bearer approval. No repeat application/referees or automatic charge for intervening ceased years. Retain the original UID/person/membership number/join date and a separate reinstatement decision/date. Newly issued current-year reinstatement principal does not accrue late fees while the person was ceased. Old-year late-only balances and exceptional historical sources remain review holds where an automatic settlement is not implemented.

Relevant gates include `MWA_MEMBERSHIP_FEES_CONFIG_ENABLED`, `MWA_MEMBERSHIP_FEE_ROLLOVER_ENABLED`, `MWA_MEMBERSHIP_MANUAL_PAYMENTS_ENABLED`, `MWA_MEMBERSHIP_DAILY_FEES_ENABLED`, `MWA_MEMBERSHIP_REINSTATEMENT_ENABLED`, `MWA_MEMBERSHIP_STANDING_AUTOMATION_ENABLED` and the specific renewal/automation gates in source. They require reviewed pre-launch acceptance before release.

## Payments, receipts and own history

Protected President/Secretary/Treasurer officers can attest/allocate existing cash, EFTPOS or bank transfer receipts with source reference, amount and actual receipt date. The accepted methods are listed once in `membership-payment-methods.js`. A bank transfer (`bank-transfer`) is checked against the MWA bank statement and uses the reference shown there; importing the statement as a file (D22) is not built. Stable request IDs, preview hashes, receipt budgets and immutable decisions prevent duplicate allocation and stale verification. Partial receipts, principal-first daily settlement and late-fee-only EC waivers are separate from final financial clearance. No second accounting ledger or fictitious receipt number is created.

Membership Stripe uses isolated payment services, authoritative totals/snapshots, signed webhook events, provider retrieval, idempotent allocations and source-bound activation. A captured mismatch/refund/dispute is held for review and must not invite another collection or silent activation. Default mode is test. Test payments never activate memberships in the canonical production project; any synthetic activation requires an explicitly approved test context; the existing canonical-project block remains until a tested synthetic-account exception is implemented and approved. Live requires reviewed service identity/IAM, `MWA_MEMBERSHIP_STRIPE_ENABLED`, `MWA_MEMBERSHIP_STRIPE_MODE=live`, `MWA_MEMBERSHIP_STRIPE_LIVE_ENABLED` and separately configured secret bindings `MWA_MEMBERSHIP_STRIPE_SECRET_KEY` / `MWA_MEMBERSHIP_STRIPE_WEBHOOK_SECRET`.

Own history uses default-off `MWA_MEMBERSHIP_OWN_HISTORY_ENABLED` and `VITE_MWA_OWN_HISTORY_ENABLED`: password-authenticated canonical-owner/verified-contact checks, 20-record cursor pages in stable record-ID order, source-confirmed/sandbox/held labels. Suspended/ceased people retain their own allocation history. Shared receipt totals, original reference/payer details, officer notes and membership number are omitted. This confers no admin finance access and does not generate a tax receipt or replace original accounts receipt copies. Donations remain separate from membership payment/voting. The repository's existing donation ledger is explicitly sandbox; do not describe it as a live donation ledger or assert DGR/tax-deductible wording without approved evidence.

**Paying a fee without My MWA (user decision, December 2026, Issue #220):** a member who will not use My MWA, or anyone paying for them, pays from the existing Donate form by choosing **Membership Fee** in the fund dropdown, or from a private link. There is no separate page. It is a membership payment against the member's own bill and never enters the donation ledger.

- **Finding the member:** the full mobile or email on the record plus the surname. One exact person shows a first name, surname initial, membership year and total due. Every other case (no match, several matches, nothing due, ceased, suspended for another reason, under review) gives the same "contact the Membership Secretary" answer. Attempts are limited per contact, per network and overall.
- **Who can pay:** whoever the existing renewal rules allow: fee due, July grace, or suspended for non-payment. Always the full amount, read from the bill on the server; if it changes, the new amount is shown and confirmed again.
- **Private links** open one bill, expose nothing else and stop working when the bill is paid or can no longer be paid online. Only a hash is stored, and the token sits after `#`, so it does not reach server logs.
- **One open checkout per bill:** a different payer starting a payment closes the earlier unpaid Stripe page. If that page was already paid, its payment is recorded and no second one opens. Refunds and disputes go to officer review as before.
- **Service:** `membership-guest-payments.js` through `membershipPaymentApi` at `/api/membership-fee/{find,open,checkout,status}`, App Check required. Private collections `_membershipFeeTokens` and `_membershipFeeLimits`.
- **Gates (default off):** `MWA_MEMBERSHIP_GUEST_PAYMENTS_ENABLED` with `VITE_MWA_MEMBERSHIP_FEE_ENABLED`; also needs `MWA_MEMBERSHIP_RENEWAL_PAYMENTS_ENABLED` and the Membership Stripe gates. On the prelaunch project a test payment can be settled only for an approved synthetic member who has an account.
- **Receipts (`membership-receipts.js`):** every verified renewal payment, online or recorded by an officer, gets one numbered receipt (`MWA-M-<year>-<6 digits>`; test payments use a separate `MWA-TEST-` series and say so). The member and the payer each get a copy, in which the other person appears only as first name and surname initial and the membership number shows only its ending. The payer's copy never shows the late-fee breakdown or the member's contacts. Someone paying with the email on their own record gets one copy.
- **Receipt delivery:** the receipt is created in the same transaction as the payment and emailed by `membershipNotificationWorker`. A failed send is retried; an uncertain one is held for an officer and never resent blindly. If the member has no email, or their email is also on another person's record, their copy is held as `not-sent` with the reason. Private collections `_membershipReceipts` and `_membershipReceiptState`. Gate: `MWA_MEMBERSHIP_RECEIPTS_ENABLED`, default off; payments made while it is off get no receipt later.
- **Reminder links:** with guest payments on, each renewal reminder carries a private link to pay that bill. Members without a My MWA account are then included, using the email on their record if nobody else shares it. Opted-out members are still skipped. With guest payments off, reminders work as before.
- **Joining and return receipts:** a joining payment and a verified return-after-cessation payment also create a receipt. The return receipt says the return still needs an office-bearer's review.
- **Fee follow-up (Finance, "Fee follow-up"):** `membership-fee-follow-up.js` at `/api/membership/fee-follow-up`. Shows every unpaid annual fee with account, last reminder, calls and payment status; a phone list of members who cannot be emailed (no email, an email also on another person's record, or a returned email); and receipts that were not emailed. The mobile number is shown only for members on the phone list.
- **Who can use it:** Membership Admin access held with the Secretary, President or Treasurer office, or the owner, can view. Only the Secretary office can record a call, print a held receipt or mark it as done; the owner account can only view.
- **Calls:** before 30 June, in July, and a final call in September. A date and one of five set results are kept; there is no free-text box, so card details cannot be typed in. A member leaves the list once the fee is paid or membership ends.
- **Returned emails:** the mailbox sync matches Gmail's failure notice to a membership email we sent, then marks that address as undeliverable (`membership-mail-bounces.js`). A later reminder that gets through clears it. "Still trying" notices are ignored.
- **Private collections:** `_membershipFeeCalls` and `_membershipEmailProblems`. **Gate:** `MWA_MEMBERSHIP_FEE_FOLLOW_UP_ENABLED`, default off.
- **Returns for members without My MWA (decided 16 December 2026):** on the Fee follow-up page, only the Secretary finds the ended membership by its full number and records the explanation, how it was given (in person, by phone, in writing), the date, and that the person was confirmed. The Treasurer confirms the dues in Reinstatements as for any return. `membership-return-links.js` then emails a private link for exactly that confirmed amount; confirming the amount again closes the earlier link. Payment never restores the membership: an office-bearer still approves. Members with an account must request their own return in My MWA; if one opens an account meanwhile, the same return appears there.
- **No usable email:** nothing is sent when there is no email or it is also on another person's record. The page then shows the mobile number so the Secretary can phone; payment is recorded manually. A returned link email shows the same way.
- **Return gates:** `MWA_MEMBERSHIP_REINSTATEMENT_ENABLED` and the fee follow-up gate to start a return; the guest payment, renewal payment and notification gates as well for the link. Private collection `_membershipReturnLinks`. The hosted pre-launch test permits need an account, so this payment cannot be tested on the hosted site with them yet.

### Privacy notice on applications (decided 17 December 2026, Issue #244)

- **On the form:** the notice has its own required tick box. `membership-application.js` refuses an application without it, or with an older version of the notice. The applicant then sees the new wording, must tick again and keeps their other answers. Each application saves `privacy: { version, acceptedAt }`; applications sent before this show "Not recorded".
- **Changing it:** Admissions, "Privacy notice" (`MembershipPrivacyNotice.jsx`, `membership-privacy-notice.js` at `/api/membership/privacy-notice`). The President, Secretary or Treasurer can publish new wording with the EC meeting date or reference; one person is enough. Others with Admissions access, and the Super Admin account, can only read it.
- **Versions:** each change adds `_membershipPrivacyNotices/v<number>` (private) and never alters an earlier one. Version 1 is the starting wording in the code. Plain text only.
- **Gate:** none of its own. It comes into use with the application form, so deploy the functions and Hosting together.
- **Not stated in the notice:** how long forms are kept, until the committee confirms the retention periods (D29).

### Payments on hold (decided 17 December 2026, Issue #242)

- **What it is:** a card payment Stripe could not confirm, that was refunded or disputed, or that no longer matches the member's record is held and not counted. Finance, "Payments on hold" (`MembershipPaymentHolds.jsx`, `membership-payment-holds.js` at `/api/membership/payments/holds` and `/hold-*`) is where officers clear it.
- **Two people:** the Treasurer proposes; the President or Secretary approves or refuses. Nobody can approve their own proposal. The Super Admin account can only view, even if an office is recorded for it. The President and Secretary need Membership Admin or Membership Finance access.
- **Accept the payment:** Stripe, the member's record and both officers' access are read again at approval. It counts only if everything matches; if not, it goes back on hold and the page says what needs fixing. A dispute MWA won can be accepted; a new dispute or any refund holds it again.
- **The money went back:** only when Stripe shows a full refund, a lost dispute, or that the money was never taken. Part refunds and open disputes stay on hold.
- **If it was already counted,** it is undone exactly: `_membershipPaymentBaselines/{allocationId}`, saved when each card payment is counted, holds the fee records as they were. First payment: back to approved and waiting for payment, keeping the Executive Committee approval and number. Annual fee: unpaid again; suspended if it is 1 August or later. Return: waiting for payment again, and suspended if it had been approved; paying again restores it without a second approval.
- **Never ends by itself:** after a returned annual fee the 1 October ending and the 30 September payment cut-off are paused for that bill. From 1 October the Secretary or President can choose "Let the membership end"; the daily standing check then records it.
- **When undoing is refused:** if a later year's bill exists, the paid year has finished, or anything else was recorded on top of the payment, it stays on hold for technical help. Payments counted before this feature have no saved copy and are refused too.
- **Records:** nothing is deleted from the payment record: the payment is marked returned, its receipt can no longer be emailed or printed, and every proposal, approval, refusal and note keeps the name, date and reason under `_membershipPaymentHolds/{id}/history`. No email is sent; the page lists who to phone.
- **Gate:** `MWA_MEMBERSHIP_PAYMENT_HOLDS_ENABLED`, default off. Holding payments and saving the copies do not depend on it.

## Eligibility, benefits and digital card

The dashboard separates admission, current financial status, voting and holding office. Reviewed constitutional rules require twelve months' Ordinary membership and all money due paid for voting, including EC elections; office eligibility requires two consecutive years in good standing. Member tags/countdowns are calendar-based projections, never authority inferred from login or paid tags. Election officers can inspect immutable standing history through read-only scope. Post-cessation voting tenure and how temporary suspension affects consecutive good standing retain explicit manual source/constitutional review holds; no automatic reset or continuity credit is invented.

Benefits are empty until authorised configuration. Versioned benefit rules bind category, admission/financial basis and dates; actual receipt/source budgets are rechecked for financial benefits. Nonmembers never receive member-only benefit details. Benefits configuration sends no marketing messages and applies no venue price. Gates: `MWA_MEMBERSHIP_BENEFITS_CONFIG_ENABLED` and `MWA_MEMBERSHIP_BENEFITS_ENABLED`.

Digital card gates `MWA_MEMBERSHIP_CARD_ENABLED` / `VITE_MWA_MEMBERSHIP_CARD_ENABLED` require a password-authenticated own active source-verified current Ordinary membership. The own card shows original text membership number/name and a five-minute QR. Only a nonce hash is retained, one current private card per UID; issuance invalidates the old code. QR uses a fragment URL, contains no identity and does not send the nonce in page/referrer requests. Anonymous status verification still requires App Check and approved website Origin, is rate-limited and rechecks financial sources, refunds, standing, identity/owner and expiry. Response contains only validity/check time/expiry, never name/contact/number/UID. This status check does not establish bearer identity, voting rights or discounts. One private `kind`/`tokenHash` query index is required; no public directory rule is introduced.

## Imports, corrections, duplicate recovery and exports

Staging retains uploaded files and uncommitted row PII for seven days; expired jobs cannot be revived by API retries. Cleanup is bounded/scheduled with TTL fallback, but physical deletion needs deployment/monitoring acceptance. Necessary committed source/admission history is retained separately. Dedicated parsers isolate uploads from CMS/mailbox secrets, validate actual ZIP expansion/cells/types/external-link/macro/formula hazards and preserve text IDs/phones. Current historical schema is `membership-historical-v2`, 21 columns and at most 500 rows; use the generated template. The illustrative original XLSX is not the executable schema.

Preview supports create/update/upsert proposals, conservative matching, per-row conflicts, explicit canonical IDs and independent review. Commit uses immutable migration references/source keys, expected revisions and separate historical certification to avoid repeated uploads creating duplicates. Imported flags are retained as history, never payment authority. Profile correction requires explicit set/clear, reviewed diffs, source references and fresh revision/hash; verified login contacts and admission/financial fields cannot be overwritten by this admin correction. The simple duplicate merge/recovery is conservative and holds account/member-bound cases; those use the separate approved workflow below (#289). Every attached source on both profiles additionally requires its current native module permission; sandbox donation links require protected Finance and reviewed Forms links require Form Insights People. Historical retries and recovery replays preserve those intersections. Unknown or inconsistent source metadata is held for assisted review.

**Duplicates with an account or a membership (B8 part 1, Issue #289, user decisions of 18 December 2026):** `community-account-merge.js` (requests, approval, sign-in step), `community-account-merge-context.js` (both records and every refusal) and `community-account-merge-undo.js` (writes as before/after, undo checks). Routes are under `/api/membership/duplicates/accounts`; the screen is `MembershipAccountMerge.jsx` on the Duplicates page. Default-off gate: `MWA_COMMUNITY_ACCOUNT_MERGE_ENABLED`.

- **People:** only the assigned Secretary prepares (President and Treasurer may look, not act). Only the Super Admin approves or rejects. The Secretary records how the person was identified; a recorded contact is accepted only if it does not belong to the account being kept.
- **Request:** nothing changes before approval. Everything is read and checked again at approval; if profiles, accounts, membership, bills or applications changed, the request goes back to the Secretary. Ordinary new activity does not send it back. Requests expire after 14 days.
- **Which record stays:** the one with the membership; if neither has one, the one whose account is kept. The membership, its number, join date and standing are not touched. Two memberships follow the part 2 rules below.
- **Two accounts:** the person chooses. The kept account must have been used in the 30 days before the request, and its UID, password, email and mobile never change. The other is closed: `_communityAccountLinks/{uid}` becomes `status: 'closed'` (every My MWA path requires `active`), its login identifiers are removed, and then the Firebase user is disabled, signed out, and its email, mobile and Google sign-in released. Nothing is deleted. The contacts stay recorded against the same person, so nobody else can register with them, and the person can add them to the kept account in the usual way.
- **If Firebase fails after approval,** the decision stands, the closed account is already refused by the database, and officers see "Finish the account step".
- **Refused:** open application or return, payment on hold or in progress, open identity request, an Admin Team member, a contact shared with a third person, more than 200 linked activities, or activity from a module the Secretary cannot open.
- **Do not contact:** an opt-out on either record carries over to the one that stays, and an undo does not lift it.
- **Undo (30 days, same two people's steps):** puts back both records, the account links and the closed sign-in with its old password. Refused after a payment, bill, application or standing change, a changed or reused contact, or another merge. New activity stays with the kept record and is listed first. The simple "Recover a mistaken merge" refuses these merges.
- **Notices:** the verified email of each account gets a short notice when an account is closed or reopened, through the existing `communityContactNotice` trigger. Contacts are masked.
- **Private data:** `_communityAccountMerges` and `_communityMergeHistory` are server-only. Needs the Firestore rules, `websiteCmsApi` and `communityContactNotice` deployed before it is switched on.

**Two memberships for one person (B8 part 2, Issue #292, user decisions of 18 December 2026):** `community-membership-merge.js` (rules, plan, settlement and undo) and `community-membership-merge-fees.js` (the Treasurer's step). Routes are `/api/membership/duplicates/fees*`; the screen is `MembershipMergeFees.jsx` under Finance, "Fees in merges". Same gate and request record as part 1.

- **Kept membership:** the earlier confirmed joining date, with its own number, date and standing. If it has ended and the later one is current, the later one is kept. If both have ended, the earlier is kept and stays ended. On the same date the lower number is kept. A missing or unconfirmed joining date stops the merge.
- **The other membership** becomes `status: 'duplicate'` with `duplicateOfMembershipId`. It is never deleted and its number stays reserved. Billing, reminders, standing changes, voting lists, member counts and the register export skip it. Searching its number in the Register opens the kept membership, which shows the old number, years and original receipts. Unpaid bills on it become `closed-duplicate`.
- **Fees on the duplicate, per year:** `counted` means the kept membership needs that year, so the annual fee (and any late fee due) counts once from the original payment and receipt; `recorded` means the kept membership has no bill for that earlier year, so it stays as history; `extra` means it is not needed. Any amount not needed is listed for the Treasurer.
- **Payment records:** a payment that counts in full moves with its own allocation record; one that counts in part is split. The total received never changes and no second receipt is issued. A suspended member whose outstanding bill is paid this way becomes active again.
- **Treasurer:** only the assigned Treasurer, never the person who prepared the request. Chooses "MWA keeps it" or "Return it to the payer" for each extra amount, with a reason, or sends the request back. The Super Admin cannot approve before this, and must be a different person from both. Skipped when the duplicate has no paid years.
- **Returning an extra payment** happens outside this system. The Treasurer then records the date and reference. No money moves from these screens.
- **Refused:** one Honorary and one Ordinary membership, a test membership with a real one, fee records waiting for financial review, a needed payment without original receipt evidence, reinstatement payments, one receipt covering both, or more than one year to count.
- **Undo:** puts back both memberships, bills and payment records; the approval made by the merge is kept as `undone-merge`. Also refused once an extra payment was returned.
- **Known limits:** income reports keep showing an extra payment until its return is handled through the existing refund records; a card refund on a payment that moved is held for assisted review; a membership made current this way still needs the normal voting eligibility review; an open application naming the duplicate as a referee needs another referee.

Protected officers can download a current uploader-owned review workbook through the isolated import service, using the default-off export gate. It contains exact original worksheet rows, field/review group, result, proposed action and validation/conflict reason; source names/contacts/candidate IDs/notes/payment values are excluded. It is not a reimport template or approval. Protected export plus community/admin and applicable financial grants are rechecked after actual encoding, together with expiry/discard/integrity. Purpose/confirmation, metadata-only audit, literal XLSX text, bounded memory and no retained public/server file apply. Job/account/export-scope changes suppress pending client delivery and clear old confirmation. The seven-day staging clock is never extended by a report.

Gates include `MWA_MEMBERSHIP_IMPORT_STAGING_ENABLED`, `MWA_MEMBERSHIP_IMPORT_COMMIT_ENABLED`, `MWA_MEMBERSHIP_HISTORICAL_ADMISSION_ENABLED`, `MWA_COMMUNITY_PROFILE_CORRECTIONS_ENABLED` and `MWA_COMMUNITY_MERGE_ENABLED`. The default-off `MWA_COMMUNITY_SOURCE_REVIEW_ENABLED` workflow exposes reviewed Form Insights bridging plus fixed-schema Niaz sponsor/EOI, sandbox donation-payer and event/booking-contact adapters in community rows. Community plus each native module scope is mandatory; donation linkage additionally needs protected membership-finance. Independent evidence/reference/confirmation, source/person/index-bound previews and immutable private operations protect linking/rereview. Source/native person or account conflicts, shared contacts and Niaz name discrepancies require assistance. Revoking an association preserves original sources and review history, including when a native record disappears; foreign-person reassignment is held. Form Insights source/mapping/generation checks retain original responses/respondents/reviewed links. No account, membership, finance or consent authority is inferred. Other source adapters, automatic ingestion and safe account-bound duplicate cases remain incomplete.

Exports require protected export authority plus independent source scopes. Complete `mwa-membership-export-v1` workbook has no status filter and includes person/member/period/application/referral/source/payment/standing/recruitment/receipt/audit metadata with whitelisted fields; directory/register/outreach are separate scopes. Donation data is labelled sandbox. Sensitive downloads require confirmation/purpose, audit and no-store authenticated in-memory delivery; no public URL/server export file is retained. All strings remain native XLSX text, including formula-looking prefixes and `+61`/leading-zero identifiers. Synchronous limits are 5,000 per collection / 15,000 overall, outreach 2,000; excess fails explicitly, never silently truncates. Larger asynchronous export jobs, further historical/financial corrections and complete recovery acceptance remain unfinished. Gate `MWA_MEMBERSHIP_EXPORT_ENABLED` remains subject to release approval.

## Old records and permanent member numbers (#260)

The old-records template (`membership-historical-v3`, sheet `Members`, up to 500 rows) has one row per old record: old member ID, names, email, mobile, other phone, address, category, joining date, last fee paid date and notes. Dates may be real Excel dates or DD/MM/YYYY text; formulas are refused. Uploading it goes through the same seven-day staging as other imports.

`import-people-model.js` groups records into people. Name, email and mobile all matching (ignoring case, spaces, accents and mobile format) merges records automatically; one or two matching makes a conflict an officer decides as the same person or different people; none matching keeps them separate. Blanks never count as a match. Different people cannot share a sign-in email or mobile, so the officer chooses who keeps each shared one and the others are imported without it (flagged in the preview).

Status comes from the latest last-fee date across a person's records, with the membership year running 1 July to 30 June: current year is Active; last year only is Active with fee due in July, Suspended in August and September and Lapsed from 1 October; earlier is Lapsed; no date needs review. Payments from April to June are flagged to check. Officers can correct the date or status with a recorded reason. No payments or receipts are created from old data.

`import-people.js` records conflict decisions, shared-contact owners and corrections (each audited), then, once everything is decided, confirms numbers: people get the next `MWA-0001`-style numbers in order of first joining date then surname, from the counter `_membershipNumberState/counter` (server-only; numbers are never reused, limit 9999). The confirmed people then go through the existing reviewed import and historical admission. Old IDs are kept on the membership as `legacyIds`; the register search finds them and the member detail shows them, but the card does not. EC approval now gives the next number automatically from the same counter instead of a typed number. The Super Admin cannot make import decisions.

## Member profile and register search (#262)

Opening a member in the register (`membership-register.js` `detail`, sections from `membership-profile.js`) shows, for Membership Admin: Joining (application date, referee names, EC decision date and reference; never form answers or internal reasons), Contact history (applicant emails, receipts, fee reminders and invitations, plus recorded fee and invitation calls: dates and outcomes only, never email text or addresses), a Changes timeline (from `_membershipDecisions` by membership and `membership.profile_corrected` / `membership.email_identifier_changed` audit entries by person) and Notes. Receipts with a member-copy PDF (`POST /memberships/receipt-pdf`, audited) need finance access with an office. Notes (`POST /memberships/notes`, `_membershipNotes`, server-only) are up to 1,000 characters, keep author and date, cannot be edited or deleted, are never shown to members, and are audited; the Super Admin can read but not write them. Every open is audited.

Register search covers the whole register. Officers with membership-community access can also find someone by exact email or mobile (normalised); results never include contact details. Filters add a joining year; sort is by name (default), membership number, joined newest or oldest first, or standing.

## Community Database tags and filters (decided 18 December 2026, #277, B5)

The Community tab now loads through `POST /people/directory` (`functions/community-directory.js`, pure logic in `community-directory-model.js`; screen `website/CommunityDirectoryFilters.jsx` in `MembershipAdmin.jsx`). Search words and filters travel in the request body. Everything is worked out from linked records on each load. Officers never type tags in.

- **Engagement tags.** These come from reviewed source links:
  - Niaz Sponsor
  - Niaz Applicant (Niaz EOI)
  - Event Contact
  - Form Respondent

  Registered Website User comes from an account whose sign-in link is active. Test (sandbox) donations never count.
- **Membership tag.** Each person gets exactly one:
  - Financial Member: the same paid-current-year rule as My MWA and renewals.
  - Member (not financial): active, approved or suspended. Honorary members are counted here.
  - Membership Applicant: an application that is not approved, rejected or withdrawn.
  - Lapsed or Former Member.
  - Never Member.

  Synthetic test memberships are ignored. Merged people are left out.
- **First and last activity.** These use each linked record's own date:
  - Niaz sponsor or EOI created date
  - event start
  - each linked registration response's created date
  - membership joining date
  - application submitted date
- **Filters.** They combine with search:
  - suburb (from the suburbs on profiles)
  - engagement tags (every ticked tag)
  - membership tag
  - last activity: 12 months, 2 years, none in 2 years or more, or no linked activity
- **Access.**
  - Niaz tags need `niaz`; Event Contact needs `events-bookings`; Form Respondent needs `form-insights-people`.
  - Registered Website User needs only `membership-community`.
  - Membership tags need `membership-admin`.
  - A tag an officer cannot see is left out of their rows, activity dates, filter choices and counts. Asking for it is refused. Access is checked again after reading.
- **Counts.** The summary shows people matching, with the time. Membership counts add up to that total. Engagement counts can overlap.
- **Logging and limits.** Each view is logged as `membership.community_directory_viewed` with the filters used, but never the search words. Reads are bounded at 5,000 records of each kind, with a clear message above that.
- **What comes next.** Automatic recording of new activity is B6 (below).

## Automatic community recording and review queue (decided 18 December 2026, #280, B6)

Every community interaction is recorded against the right person. Code: `functions/community-recording-model.js` (rules), `community-recording.js` (processing and Catch up), `community-review-queue.js` (queue), `website/MembershipCommunityReview.jsx` (People › Community review).

- **Switch.** `MWA_COMMUNITY_RECORDING_ENABLED` (off unless `'true'`). While off, the triggers do nothing and Catch up is refused. Turning it on, and the first Catch up, on the live site each need separate approval.
- **Recorded automatically** (`communityRecord*` Firestore triggers, on create):
  - Niaz EOIs (Niaz Applicant). Contact comes from the EOI's sponsor record.
  - Niaz sponsors added by a coordinator (`verification: 'coordinator-recorded'`) (Niaz Sponsor). Sponsor records an EOI creates are left to the EOI.
  - Registration form responses (Form Respondent), only when the form's fields have a reviewed Form Insights mapping; otherwise skipped and picked up later by Catch up.
  - Enquiries about Tutoring or Saturday School (Education Enquirer).
  - Real donations (Donor): the rule and tag exist; there is no live donation record to connect yet. Test (sandbox) and anonymous donations never count.
- **Always sent to the review queue:** all other enquiry topics (Enquirer once confirmed) and venue/event bookings (Event Contact once confirmed; a repeating booking is one item).
- **Not connected yet:** tutor fees, Madrasa fees and volunteer call responses. They use the same rule when their modules exist.
- **Matching rule.**
  - Same name (ignoring case, spacing and punctuation) plus same email or mobile, fitting exactly one person: recorded against them. The profile is never changed; different contact details are put in the queue as a suggestion.
  - Email and mobile pointing to different people, a shared contact, a different name, an officer's email, a merged record or another person's My MWA sign-in: queued.
  - No match: a new person with name, email, mobile and suburb only, contacts unverified, `createdBy: system:community-recording`, no consent assumed. Same name as an existing person: created and flagged "possible duplicate". A single-word name is queued.
  - Each record is processed once (`_communityRecording/{key}`); a retried trigger changes nothing. A source already linked by hand is left alone.
- **Review queue** (`_communityReviewQueue`).
  - Viewing needs `membership-community`; each item also needs its source's module (`enquiries`, `events-bookings`, `niaz`, `form-insights-people`).
  - Acting needs `membership-community` and `membership-admin`: add as new person, link to a person, merge (opens Duplicates with the pair filled in; needs `MWA_COMMUNITY_MERGE_ENABLED`), keep, or dismiss with a reason. Dismissed items can be reopened.
  - Shows name, email, mobile, suburb, source, date and enquiry topic. Never message text or donation amounts.
  - The Community Database shows how many items are waiting.
- **Catch up.** Per source: a preview of counts (recorded, created, queued, skipped, already done), then an explicit confirmation. Up to 200 records are recorded per call; the screen repeats until done. Bounded at 5,000 records per source.
- **Logging.** `membership.community_activity_recorded`, `community_person_auto_created`, `community_review_queued`, `community_review_<action>`, `community_review_viewed`, `community_catch_up_previewed`, `community_catch_up_run`. Source type and ids only, never contact details or message text.
- **Links.** Automatic and queue links are `_communitySourceLinks` with `origin: 'automatic'` or `'review-queue'`. Their kinds are marked `manual: false`, so manual source review cannot use them. My MWA checks each linked record itself before showing it (see "My MWA activity").

## Public Membership page (decided 18 December 2026, #270, B9)

`/membership` (`website/membership-page.js`, `membership-page.css`) is a public page with no sign-in. The "Become a member" buttons on the home page and footer open it. It shows:

- a welcome and an Apply button to `/my-mwa?view=application`;
- **What members receive**: only benefits that are enabled, marked for promotion and in effect today, as title and short description. Discounts and links stay in My MWA. The section is left out when there are none or when `MWA_MEMBERSHIP_BENEFITS_ENABLED` is off;
- **Who can join**: the four clause 3.1 rules from `website/membership-join-rules.js`, the same list the application form uses for its declarations;
- **Fees**: the current Ordinary annual fee, and the joining fee only when above $0, read live from the fee settings, plus "The membership year runs from 1 July to 30 June". If the fees cannot be read: "Fees are confirmed when your application is approved";
- **How to join** in four steps.

The page wording is fixed in code and approved through review. Its information comes from `GET /api/membership-info` (`functions/membership-public.js`, served by `websiteCmsApi`). That read returns only `{benefits:[{title,description}], fees:{annualFeeCents, joiningFeeCents, yearStart, yearEnd} | null}`. It never returns discount rules, links, approval references, eligibility settings or member data. It is cached for 5 minutes (in the function and in browsers) and records nothing about the reader. A benefit configuration that fails its history check, or fee settings that do not match their evidence, leave that part out rather than failing the page.

## Reports (decided 17 December 2026, #265, B2)

The Reports tab (`MembershipReportLists.jsx`; `POST /reports/view`, `POST /reports/download`; `membership-report-lists.js`, `membership-reports-model.js`, `membership-report-files.js`) has five reports. Test receipts and synthetic members are always left out.

- **Renewal arrears** (as of today): Ordinary members, Active or Suspended, with a due annual fee or late fee still owed. Honorary, ceased and lapsed members are not included. Shows fee and late fee owed, days overdue, due since, last fee call, last reminder emailed, and "Amounts need checking" where a bill's figures are not reliable (no amounts are guessed). Longest overdue first; Active, Suspended or both.
- **Application progress:** every open application, plus finished ones (approved, not approved, withdrawn) closed within the dates; counts by stage and days waiting. "Approved, awaiting joining fee" counts as open.
- **New members:** joining date within the dates, with a count per month.
- **Receipt register:** issued receipts paid within the dates; cancelled ones are listed but kept out of the totals.
- **EC summary:** one membership year (1 July to 30 June), defaulting to the last completed year; the current year is marked "year not finished" and counts to today. Members at the start and end (suspended members count; ended members count again only after a return), joined, returned, suspended, ended, fees collected, receipts issued, applications received, approved, not approved and withdrawn.
- **Dates:** start on the current membership year; any From and To up to 5 years apart.
- **Access:** viewing needs Membership Admin. The receipt register and every amount need Membership Finance (with an office); email and mobile in arrears need Membership Community. Columns the officer may not see are removed on the server. Access is checked again after reading.
- **Downloads:** Excel and CSV for all, PDF also for the EC summary and the receipt register. Needs Membership Export, a reason of up to 300 characters and a tick, and the exports switch `MWA_MEMBERSHIP_EXPORT_ENABLED`. Made in memory, never stored; CSV text that starts like a formula is prefixed with an apostrophe. Every view (`membership.report_viewed`) and download (`membership.report_downloaded`, with reason and format) is logged.
- **Limits:** up to 5,000 records per collection read; beyond that the report refuses rather than showing part of it. Not included: bank reconciliation, donation totals and charts.

## Dashboard (agreed 19 December 2026, #294)

`GET /dashboard`, `membership-dashboard.js`, `MembershipDashboard.jsx`. The first page for anyone with Community, Membership Admin, Approval or Finance access. It replaces the membership and money parts of "Summary counts"; recruitment results stay under Reports.

- **Needs action:** one line per queue, with a number, opening its page: applications that need referees, wait for the Secretary's checks or are ready for the EC; approved applicants who have not paid; unpaid yearly fees; members to phone about a suspension or ending; payments on hold; identity requests; Community review items; merges waiting for the Treasurer or the Super Admin. An officer gets only the lines for pages they can open. An application counts once, and "needs referees" comes first.
- **Membership today:** total members = paid for this year + not paid + suspended + honorary (no fee). Ended memberships, and records with another status, are shown apart. "Paid" is the same rule as My MWA. Needs Membership Admin.
- **Money** (Finance only): verified fees received since 1 July, and yearly fees current members still owe and that are due. Test payments are left out, and late fees still owing are not added. Refunded payments and payments that need checking are left out and their number is shown.
- **Accuracy:** counted when the page opens, with the time shown. If a count fails or passes 5,000 records, that line says it could not be counted; no partial number is sent. Views are logged (`membership.dashboard_viewed`).
- Donations by fund wait for live donations.

## Suspension and ending emails (agreed 19 December 2026, #294)

`membership-standing-emails.js`. One email when unpaid fees suspend a membership (1 August) and one when they end it (1 October).

- **Switch:** `MWA_MEMBERSHIP_STANDING_EMAILS_ENABLED`, default off. **Keep it off until the Membership Secretary approves the wording below.** While off nothing is queued, so changes made during that time are never emailed later. Officers can also turn each email off in Notification Settings (`membership.standing-suspended`, `membership.standing-ended`).
- **Sent once:** queued in the same transaction as the change, one job per decision, in the private collection `_membershipStandingEmails`. A membership that ends without an earlier suspension gets only the ending email. The membership, rule and address are read again before sending, so someone who has paid is not emailed. Test members are never emailed. Retries, uncertain sends and returned mail work as for applicant emails.
- **Payment:** the suspension email has a private payment link only when the bill can be paid online at that moment; otherwise it names the Membership Secretary.
- **Phone list:** Fee follow-up, "Tell them about a suspension or ending": members with no email, a shared or returned email, or an email that may not have been sent. Only the Secretary marks them as told (`POST /fee-follow-up/standing-handled`). Someone whose membership has since changed drops off.

Draft wording, to be approved (`compose()` must match the approved text):

> **Your MWA membership is suspended.** Assalamu Alaikum [first name], Your MWA membership was suspended on 1 August 2027 because the annual membership fee for 2027-2028 has not been paid. Member benefits are not available while it is suspended. / Amount owing on 1 August 2027: Annual fee for 2027-2028: $140.00. [Late fee: $0.00.] Total: $140.00. / You can pay here. You do not need to sign in: [link]. To pay another way, please contact the Membership Secretary. / Your membership becomes active again once the annual fee is paid. If it is not paid before 1 October 2027, your membership will end. / If you have already paid, or paying is difficult at the moment, please reply to this email so we can help. / Membership Secretary, Muhammadi Welfare Association

> **Your MWA membership has ended.** Assalamu Alaikum [first name], Your MWA membership ended on 1 October 2027 because the annual membership fee for 2027-2028 was not paid. / Amount owing on 1 October 2027: [as above]. / You are welcome to return. Sign in to My MWA to ask, and we will confirm the amount to pay: [My MWA link]. [Without an account: Please contact the Membership Secretary, who will confirm the amount to pay.] / If you have already paid, please reply to this email. You are still welcome at our programs. / Membership Secretary, Muhammadi Welfare Association

## My MWA activity (agreed 19 December 2026, #294)

`my-mwa-activity.js`, `MembershipOwnActivity.jsx`. Shows the type of record, its date, and the form or event title where there is one: Niaz sponsorship or application, registration form, enquiry (by topic), venue booking request, test donation.

- **Shown only when** the record is linked to the person, the name on it matches their profile, and its email or mobile is one they have verified in My MWA. A contact that is only on their profile is not enough. This is read from the original record every time the page opens, whether the link was automatic or made by an officer.
- **Otherwise hidden**, with no "needs review" row. Officers still see it in the Community Database.
- **Never sent:** answers, message text, officer notes, contact details, record ids or amounts.
- Newest first. Up to 200 links are read; beyond that the page says older activity is not listed.

## Issued receipts in the complete export (agreed 19 December 2026, #294)

The complete export has an "Issued Receipts" sheet: receipt number, member, membership number and id, membership year, amount, date paid, cancelled, test. Receipts without a number yet are left out. No email addresses, payer details or PDF copies. Permissions and other sheets are unchanged.

## Applicant emails (#236)

`membership-applicant-emails.js` sends five plain service emails to the applicant's verified email, from info@muhammadiwelfare.org.au. The wording of the four status emails was approved on 17 December 2026; keep `compose()` and the approved text in step.

| Email | Queued when | Notification rule |
| --- | --- | --- |
| Application received (three versions: two, one or no referees named) | the application is submitted | `membership.application-received` |
| Referee could not be confirmed | a referee is marked not verified, unless one is already waiting to be replaced | `membership.application-referee` |
| Approved and ready to pay | the EC approval is recorded | `membership.application-approved` |
| Missed call about referees (#248) | the Secretary, President, Treasurer or Super Admin presses the button after a missed call; at most once a day, and only while referees are needed | `membership.application-contact` |
| Not approved | the EC refusal is recorded | `membership.application-not-approved` |

- **Needs referees (decided 17 December 2026, #248):** the Applications page can show only open applications short of referees, longest waiting first. The Secretary phones them. There is no queue, assigned officer, due date or reminder; this replaces D20.
- **Switch:** `MWA_MEMBERSHIP_NOTIFICATIONS_ENABLED`, the same one as renewal reminders. While off, nothing is queued, so applicants who pass a step during that time are not emailed about it later.
- **Delivery:** queued in the same transaction as the step, in the private collection `_membershipApplicantEmails`, and sent by `membershipNotificationWorker`. The application, rule, account link and sign-in email are read again before sending; an email that is out of date is cancelled. Clear failures are retried up to five times. An uncertain send is never repeated.
- **Approved email:** offers My MWA payment only when Membership card payments are on; otherwise it asks the applicant to contact the Secretary. It is not sent once the fee year has ended, because the fee then needs review.
- **Privacy:** no referee name, officer note or Committee reason appears in any email.
- **Officer view:** each application lists its emails and says when to phone the applicant instead. Returned mail is matched to its application.
- **Known gap:** the website does not let someone apply again after a refusal, so the refusal email does not invite it.

## Saving, withdrawing and applying again (decided 17 December 2026, #256, D19)

- **Save and finish later:** saved only when the applicant presses the button, in `_membershipApplicationDrafts/{personId}` (server-only). Answers and chosen referees return on any device; the privacy box must be ticked again. A draft is deleted when the person applies, and 90 days after it was last saved (Firestore TTL on `expiresAt`; the server also ignores an expired draft). Officers never see drafts.
- **Withdraw:** only the applicant, from My MWA, while the application is open (before the EC decision). Optional reason, shown to officers only. The application becomes `withdrawn`, officer actions stop, and the confirmation email `membership.application-withdrawn` is sent under the usual applicant email switch. Officers see "Withdrawn by the applicant" and the date.
- **Apply again:** after withdrawing, straight away, but not after a third withdrawal within 12 months (the person is asked to contact the Membership Secretary). After a refusal, from 12 months after the EC decision date (`decidedOn` on the applicant index). Earlier applications are listed on the new one for officers (`earlier`); `_membershipApplicantHistory/{personId}` holds the withdrawal dates.
- **Deletion:** `membershipApplicationCleanup` (every 30 minutes) deletes withdrawn applications two years after withdrawal, with their emails, and logs `membership.withdrawn_application_deleted`. Refusals made before this change have no `decidedOn`; those applicants are asked to contact the Secretary.
- **Before deploying:** the TTL policy in `firestore.indexes.json` must be deployed with the indexes.

## PDF receipts and receipts in My MWA (decided 17 December 2026, #258, D23)

- **My MWA:** the Payments tab lists the member's own membership fee receipts (`GET /api/my-mwa/receipts`), newest first, with "Download PDF" (`POST /receipt-pdf`). Same switch as payment history (`MWA_MEMBERSHIP_OWN_HISTORY_ENABLED` / `VITE_MWA_OWN_HISTORY_ENABLED`). Receipts paid for someone else are not listed; test receipts appear only for synthetic test members; returned (voided) receipts show as no longer valid, without a download. Each view and download is audited.
- **Officers:** "Download PDF" beside "Print this copy" in Fee follow-up (`POST /fee-follow-up/receipt-pdf`, same permission as printing).
- **The PDF** (`membership-receipt-pdf.js`, `pdf-lib`): A4, logo, the approved wording and privacy rules of the emailed copy, made fresh on each download and not stored. The standard PDF font prints Western European letters only; other characters are left out of the PDF (a name left empty reads "Member"). The emailed copy is unchanged.
- **Email:** the member's copy now says the receipt can be downloaded as a PDF from My MWA.

## Daily alert email (decided 17 December 2026, #254)

`membership-alerts.js`, run by `membershipAlertCheck`, emails officers when something needs attention. No email means nothing does.

- **When:** once a day from 7 am Sydney time, repeating each morning until fixed. The function runs hourly, so a missed morning is caught up and a stopped check is noticed quickly.
- **Who:** the Super Admin gets everything. Each Treasurer with `membership-finance` gets a separate email with payment items only.
- **What:** payments on hold; card payment updates that failed three or more times; emails that may not have been sent in the last 7 days; Membership background jobs whose latest run failed, or that have not finished for 2 hours; and no good database backup in 36 hours. A check that cannot finish is listed too.
- **Privacy:** counts and a link only. No names, amounts, contact details or error text.
- **Job records:** `track()` wraps each job and notes its last good run in the private collection `_membershipAlerts`. Jobs whose own switch is off still check in, so they are not reported. Wrap any new scheduled Membership job and add it to `JOBS`.
- **Switch:** `MWA_MEMBERSHIP_ALERTS_ENABLED`, default off. While off, nothing is recorded or sent.
- **Permission needed:** the functions' service account must be able to list Firestore backups (`datastore.backups.list`, for example through the Cloud Datastore Backups Viewer role). Without it, each email says the backups could not be checked.

**Google's safety-net alert (not set up yet; needs approval).** After the function is deployed and switched on, in Google Cloud console for the project:

1. Monitoring, Alerting, Edit notification channels: add the Super Admin's email address.
2. Create a policy on the metric *Cloud Run Revision, Request Count*, filtered to service `membershipalertcheck` and response code class other than `2xx`. Alert when the count is above 0 in an hour.
3. Add a second condition on the same metric and service with no response filter: alert when the metric is absent for 3 hours. Trigger when **any** condition is met.
4. Name it "MWA Membership alert check", choose the email channel, and save.
5. Confirm it works by checking that an hourly run appears on the chart.

## Drive stages and consent on every public form (#282, B7 part 1)

Decided with the Membership owner on 18 December 2026.

**Eight stages.** Not contacted, Invitation sent, Interested, Follow-up required, Application submitted, Approved / joined, Declined, Do not contact.

- Officers set four: Not contacted, Interested, Follow-up required, Declined.
- The rest follow the person: Application submitted while an application is open; Approved / joined once admitted; Do not contact once they opt out; Invitation sent when an invitation is sent (part 2).
- Older records read as: prospect → Not contacted, contacted → Invitation sent, closed → Declined. Nothing is rewritten.
- An officer cannot lift an opt-out. Only the person's own new tick on a website form does.

**Consent box.** An optional, unticked box on the Contact/Enquiries form, Niaz application, Donate form, public booking form, My MWA sign-up and every registration form:

> I am 18 or over and I'd like MWA to email me about becoming a member. I can unsubscribe at any time.

- Wording and version live in `functions/membership-consent.json` (copy in `Centralised Calendar/functions/membership-consent.json`; a test keeps them equal). A change of wording needs a new version.
- Shown and stored only while `MWA_MEMBERSHIP_CONSENT_ENABLED` is `true` (Website functions and Calendar functions). Off by default. `/api/membership-info` tells forms whether to show it.
- Stored on the submission as `{ version, at }`. Unticked is never consent; taking part is never consent.
- Applied through B6 recording: a non-member matched or created from the submission gets a Drive record at Not contacted with email consent (adult confirmed by the tick). Members are not added. Queued submissions keep the tick until an officer adds or links the person. The tick applies only when the submitted email equals the person's profile email. Email only, single opt-in.
- My MWA sign-up applies the tick to the new account's person straight away. A sign-up that collides with an existing person keeps the tick on the claim review but does not apply it.
- Donations are sandbox-only, so their tick is stored but never applied until live donations are recorded.

## Drive campaigns, invitations, unsubscribe and results (#284, B7 part 2)

Decided with the Membership owner on 18 December 2026.

**Who does what.** The Secretary prepares a named campaign with Community Database filters and sees how many match, how many are left out and why, and how many will receive it. The Secretary or President confirms that exact list. Others with Membership Drive access can view campaigns and results, without names.

**Who can be emailed.** People who are not members, with current email consent and confirmed 18 or over. Left out: Do not contact, Declined, members, open applications, shared emails, changed contact details, records needing review, and addresses that returned an earlier email. Everyone is checked again just before their email goes.

**Limits.** One invitation every 90 days across all campaigns; one reminder per campaign, at least 14 days after the invitation, only while the stage is still Invitation sent. Up to 400 people per campaign. A prepared list expires after 7 days.

**Sending.** `MWA_MEMBERSHIP_DRIVE_SENDING_ENABLED` (with `MWA_MEMBERSHIP_DRIVE_ENABLED`), off by default. The existing `membershipNotificationWorker` sends up to 20 every 5 minutes. An email that may or may not have gone is never repeated; it shows as Unconfirmed and in the daily alert email. The wording is in `functions/membership-campaign-model.js`.

**Unsubscribe.** Each email has its own private link (`/api/membership-unsubscribe`) and the mail-app unsubscribe header. Opening it completes the unsubscribe without signing in. The page submits itself, so link checkers that only fetch it change nothing. It sets Do not contact at once, works while the switches are off, and follows merged records. Only a fingerprint of the link is stored.

**Results** (Reports › Recruitment results). Counts only. Rates are of invitations sent and not returned. An application is credited to the latest email the person received in the 180 days before applying. Also shown: people at each stage, and consent by form with how many later joined.

Collections (no client access): `membershipCampaigns`, `_membershipDriveSends`, `_membershipUnsubscribe`.

## Recruitment, reports and notifications

Membership Drive is independently assigned. Track explicit adult outreach consent, methods, source evidence, outcomes and source-derived conversion; suppress revoked/stale/shared contacts and identity holds. Existing activity or membership is not recruitment consent. Invitation emails are described in the campaigns section above and have their own switch. Reports separate record counts from unique canonical people, use declared denominators and distinguish verified receipts/allocations from issued balances and held sources. Private cached finance is cleared on account/grant revocation. Gate `MWA_MEMBERSHIP_DRIVE_ENABLED`.

Tools & Automation has one Notification Settings tab with module sections. Enabling a rule reveals Edit; Edit expands scheduling/channel controls. Save/Cancel collapse; clearing a field does not. Current email channels and future SMS/WhatsApp configuration are distinct from live provider delivery. Renewal milestones: 90/60/30/7 days before 30 June and seven days before 31 July grace ends; schedule/frequency/channel/enabled state are configurable and paid obligations stop reminders. Central editing requires Tools plus respective module permission, with finance restrictions preserved. No real sending is authorised by enabling a source-code feature.

## Validation, recovery and release

Use actual Node22 for the Functions runtime. Run root `npm test`, `npm run lint`, `npm run format:check` and `npm run build`; the latter builds Website/embedded Calendar and parses emitted JavaScript. Admin Team owner/read-only renders are mandatory when shared admin code changes. Functions `test:emulator` / `test:account-emulator` list transactional, source-preservation, account and direct-access rule checks. Actual phone/email fixtures require local Auth/Firestore demo project `demo-mwa-auth`; never use live data in tests. Synthetic browser matrices cover central palettes, light/dark, 100/105/110% text and 360/768/1440 widths. QR PNG is independently decoded. These tests do not establish live App Check/SMS/email/Stripe readiness.

Excel exports exclude Firebase Auth, security rules/configuration, binary receipts and attachments. They are not disaster recovery. Before rollout, approve and test a separate restricted encrypted backup/restore procedure for managed Firestore data/indexes, Auth identities/provider configuration, Storage objects, rules, deployed configuration and external accounting references. Use an isolated staging project, compare stable IDs/counts/source/receipt budgets, test disabled/revoked identities and rule denials, and prohibit outbound messages/payment actions during a restore drill. Provider credentials require independent secret recovery. Restore/rollback must preserve original financial/source events and membership history; never repair by deleting canonical people or reusing IDs. Use the separate [Membership backup and recovery runbook](<../Project Documentation/2. Tech Docs/MWA Membership Backup and Recovery Runbook.md>) and explicit demo-only `test:membership-recovery` command. Its native Auth exports stay outside Git and its manifest cannot report success until restore assertions pass. No live backup/restore has been performed by this feature.

### Existing-project pre-launch acceptance plan

User decision: MWA's existing Firebase project is still in pre-launch testing. No separate test project is required, and the real membership database will be added only after testing. Use the existing project `project-7a4fb531-414f-4ade-88e` and its existing pay-as-you-go billing arrangement. The earlier proposal to create a separate staging project/link billing/set an AUD10 budget alert is superseded; none was created or configured. Historical code/configuration may call this project production; that naming is not evidence that MWA has launched. Do not remove its protective guards merely because it is currently a test environment.

1. Continue local unit/emulator/browser verification first. For later approved hosted tests, use clearly identified synthetic people, accounts, applications, fees and receipts. Keep real member import disabled until testing/review is complete and the administrator approves the actual workbook preview. Preserve existing users, original module records and other developers' work; other modules may already contain valuable records even though real memberships have not been imported.
2. Prepare an exact fixture inventory and reviewed cleanup plan. Do not clear collections, reset Auth, overwrite shared data from an emulator snapshot or infer permission to delete existing records. Only explicitly identified synthetic test records can be considered for separately reviewed cleanup; retain evidence needed to distinguish test and real source history. Native recovery drills continue in local demo emulators; a shared-project overwrite/restore is outside this acceptance plan.
3. Reuse the existing canonical project configuration and verify built project/Auth/bucket/API origins and Hosting targets before any eventual deployment. The existing `scripts/setup-env.mjs` deliberately validates/fetches the canonical project; no alternate-project selector or repointing of production aliases is needed for this chosen approach. Review imported service dependencies and secret bindings, deploy only the reviewed scope, preserve unrelated modules and retain rollback artifacts. Merge, hosted deployment, IAM/role/provider changes and outbound delivery still require their respective approval; choosing this test environment does not execute them.
4. Keep Stripe in test mode and all live charges/refunds disabled. Canonical-project test activation remains blocked by default, including a legacy `allowTestActivation:true` boolean. The implemented default-off pre-launch exception requires all of the server configuration and private permit evidence below. It applies to original Ordinary applications, renewal payment settlement and reinstatement settlement; delayed renewal rollover and reinstatement officer approval/replay also recheck current authorisation. It does not enable hosted features, configure providers, create a test fixture or change cloud data by itself.
5. Use approved test credentials and exact hosted App Check/origin configuration. Begin phone Auth with Firebase fictional test numbers (no SMS), then validate actual email/SMS only with approved test recipients. Keep member notifications, bulk sending, real imports and unattended financial/lifecycle mutations disabled; enable only the reviewed test capability for its acceptance case. Fictional-number tests do not prove SMS delivery. [Firebase phone testing](https://firebase.google.com/docs/auth/web/phone-auth#test-with-fictional-phone-numbers).
6. Run the matrix below using synthetic records; retain exact commit/project/fixture/results and identify remaining failures or mocked providers. After tests pass and MWA reviews the workflow, preview the real member workbook against the entire community database, resolve conflicts and independently confirm the import. Go-live must remove/disable test activation exceptions and prevent synthetic histories from becoming real financial/election/benefit evidence, with release and deployment review retained.

A separate project remains a possible future isolation improvement, not a prerequisite imposed on the user's current pre-launch plan. Firebase recommends separate environments because apps within a project share resources; the chosen shared-project approach therefore requires preserving existing records and carefully scoping test mutations. [Firebase environment guidance](https://firebase.google.com/docs/projects/dev-workflows/general-best-practices). No new billing or cost-monitoring configuration is authorised or required by this plan.


#### Synthetic payment activation controls

The actual Firestore SDK project must match the canonical project. Configure the following **server-side only**, in addition to the existing Stripe/test-mode/provider gates:

| Setting | Required value |
| --- | --- |
| `MWA_MEMBERSHIP_PRELAUNCH_TEST_ACTIVATION_ENABLED` | `true` for the reviewed test window; absent/false keeps the canonical block |
| `MWA_MEMBERSHIP_PRELAUNCH_TEST_ACTIVATION_PROJECT` | Exact canonical project ID, never a client-supplied project |
| `MWA_MEMBERSHIP_PRELAUNCH_TEST_UIDS` | JSON array of 1–20 unique independently reviewed synthetic Firebase UIDs; malformed/missing lists fail configuration |

An approved infrastructure operator must review the synthetic fixture inventory before recording any private evidence. Existing office/module permissions alone cannot enrol a test identity. There is no public/CMS enrolment endpoint, and browser fields/import flags cannot grant it. Preserve existing records; do not label a real person as synthetic to get around a payment hold.

- `_membershipTestFixtures/{fixtureId}`: schema `mwa-synthetic-membership-fixture-v1`, active/synthetic confirmation, exact project/UID/person/membership IDs, operator `approvedBy`, UTC approval/expiry (maximum seven days), and exact identity hash of the current person profile/account UID/person/verified contacts. ID and identity-hash builders are exported from `membership-test-activation.js` for reviewed operator tooling.
- `_membershipTestActivationPermits/{permitId}`: schema `mwa-synthetic-membership-permit-v1`, active confirmation, same fixture/project/UID/person/membership, exact application/payment target, attempt, fee hash, amount and Stripe session, operator approval and expiry (maximum24 hours and never beyond fixture expiry). Permit ID is derived from the application key and checkout attempt, so another checkout/UID cannot reuse it.
- `_membershipTestActivationHistory/{permitId}`: immutable exact `fixture` and `permit` snapshots. Any missing, inconsistent or changed evidence holds the payment. Revocation changes the active head; it does not edit the retained original history or extend its lifetime. A changed test identity requires independent review, not an in-place evidence rewrite.

Operational order: independently approve the synthetic identity fixture, open an unpaid Stripe test checkout, bind the permit/history to its persisted exact attempt/session/fee, then complete the test payment and reconcile. Do not pay first or preauthorise an unknown future checkout. The guard runs before and inside the financial transaction, including successful retries. Current source/owner/account binding and exact current checkout are rechecked. All three collections explicitly deny raw-client reads/writes, including administrator clients. Their contents are not included in whitelisted member exports. No passwords, tokens or secret values belong in these records.

Canonical test receipts/allocations and the member retain `syntheticTestActivation` provenance. The portal financial projection is `test-payment-only`; these records cannot establish real benefits, digital-card financial proof, financial voting/office eligibility or new referee selection. Turning the flag off or expiring a permit does not remove that classification. Existing demo/emulator tests outside the canonical project retain their established explicit test opt-in. Test classification is not a payment, waiver, refund, real membership import or authority to consume a real benefit.

Hosted prerequisites currently identified: Membership feature functions are not deployed, and `MWA_MEMBERSHIP_STRIPE_SECRET_KEY` / `MWA_MEMBERSHIP_STRIPE_WEBHOOK_SECRET` resources are absent. Existing donation sandbox secret resources are present; their values were not read or reused. Membership needs reviewed test-only credentials/bindings and its own correctly signed webhook configuration. Keep all secret values out of chat, source and logs. Native Google Cloud CLI credentials need reauthentication; the separate Firebase CLI login can perform metadata reads. These facts are deployment/test prerequisites, not a completed hosted test.

**Synthetic renewal billing (added 14 December 2026).** A synthetic test member is always `test-payment-only`, so ordinary renewal billing holds them. An officer-reviewed renewal bill (preview/issue, never automatic issuance) may still be issued to one when all of these hold:
- the underlying current-year period is verified and fully paid (`paidCurrentPeriod`);
- the member's own account is on the pre-launch UID allowlist (or the run is a local test/emulator project);
- a live, unchanged synthetic fixture binds that account, person and membership (`renewalBillable`).

The bill decision, the new period and the audit record carry permanent `syntheticTestBilling` provenance, and such periods never generate member reminders. Payment then uses the existing renewal-target permit.

**Reinstatement cannot be tested this way.** It needs a verified nonpayment cessation produced by the standing automation after real dates, and dues are assessed from real period dates. A hosted synthetic cessation would need back-dated periods (fabricated history), so reinstatement stays covered by emulator tests until real dates allow, or until a separate isolated project exists.

**Replay after a test window closes.** An exact redelivery of an already-verified test payment (same attempt, session and verified reference) returns a replay result instead of creating a `test-payment-cannot-*` exception or flagging the checkout or period. Renewal and reinstatement replays report `test-authorisation-required`, because any delayed rollover or reinstatement still needs current authority.

#### Hosted synthetic-test deployment inventory (prepared 13 December 2026, not executed)

Taken from the source difference between this branch and `main` `028d110`. Nothing below has been deployed, created, granted or configured. Every action still needs its own approval at the moment it is taken.

- **New Website functions (codebase `mwa-website`, `australia-southeast1`):** `membershipPaymentApi` and `membershipStripeWebhook` (from `membership-payment-runtime.js`), `communityPasswordApi`, `membershipExportApi`, `membershipImportApi`, `membershipImportCleanup`, `membershipNotificationPreparation`, `membershipNotificationWorker`, `membershipRenewalBillPreparation`, `membershipRenewalRollover` and `membershipStandingPreparation`. The existing `websiteCmsApi` also changes. The new Calendar function is `sendConfiguredBookingNotices`, and existing Calendar functions change too. Scheduled functions create Cloud Scheduler jobs; their flags keep them inert until enabled.
- **New secrets (absent at the last inventory):** `MWA_MEMBERSHIP_STRIPE_SECRET_KEY` (bound to the payment API and webhook) and `MWA_MEMBERSHIP_STRIPE_WEBHOOK_SECRET` (webhook only). Use a dedicated restricted Stripe **test-mode** key and the signing secret of a test webhook endpoint pointed at `/api/membership/stripe-webhook`. Never reuse the donation sandbox key. The Firebase CLI stops or asks for a value when a bound secret is missing, so leave those two functions out of any slice deployed before the secrets exist.
- **Membership Stripe restricted test key (from the code's actual Stripe calls):** Create it in **Test mode** with **Custom permissions**. Write: Checkout Sessions (`checkout.sessions.create`/`expire`). Read: PaymentIntents (expanded `payment_intent`), Charges (`charges.retrieve`, expanded `latest_charge`), Refunds (`refunds.list`) and Disputes (`disputes.retrieve`). Leave everything else as None. Checkout uses inline `price_data`/`product_data`, so no Products/Prices permission is expected; if the first test checkout is refused for a product/price permission, add only that one and record it. Webhook signature checking (`webhooks.constructEvent`) is local and needs no API permission. The test webhook endpoint should send exactly `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`, `checkout.session.expired`, `charge.refunded`, `charge.dispute.created` and `charge.dispute.closed`. Endpoint settings: scope **Your account** (no Connect), payload **Snapshot**, because the handler uses v1 `webhooks.constructEvent`, which cannot parse thin events. Set the API version to `2026-10-28.endive`, the version the code pins in `membership-payment-runtime.js`; if the dashboard does not list it, use the newest version it offers. The handler reads only the event type, `livemode` and the object ID from the payload, then re-reads the object through the API with the pinned version, so the payload version does not change its results.
- **Password gateway identity:** `communityPasswordApi` returns 503 unless `MWA_COMMUNITY_AUTH_SERVICE_ACCOUNT` names its runtime service account. It calls `createCustomToken` and `updateUser` and reads Firestore. The proposed least-privilege identity is a new dedicated service account with Service Account Token Creator **on itself only** (for token signing), Firebase Authentication Admin, and Cloud Datastore User. IAM cannot narrow Datastore User below the whole project database, so the narrowing comes from code and private collection rules. Do not attach these roles to the shared CMS runtime `178942309467-compute@developer.gserviceaccount.com`. `MWA_FIREBASE_WEB_API_KEY` is the public web API key, not a secret.
- **Server flags (all default-off, absent means off):** community `MWA_COMMUNITY_{PASSWORD_GATEWAY,MOBILE_PASSWORD,EMAIL_CONTACT,MERGE,OWNED_TARGET_MERGE,PROFILE_CORRECTIONS,SOURCE_REVIEW}_ENABLED`; Membership `MWA_MEMBERSHIP_{BENEFITS,BENEFITS_CONFIG,BULK_PROFILE_CORRECTIONS,CARD,DAILY_FEES,DRIVE,ELIGIBILITY_REVIEW,EXCESS_RETURNS,EXPORT,FEES_CONFIG,FEE_ROLLOVER,HISTORICAL_ADMISSION,HISTORICAL_LATE_SETTLEMENT,IMPORT_COMMIT,IMPORT_STAGING,MANUAL_PAYMENTS,NOTIFICATIONS,OWN_ACTIVITY,OWN_HISTORY,REINSTATEMENT,RENEWALS,RENEWAL_AUTOMATION,RENEWAL_PAYMENTS,STANDING_AUTOMATION,STRIPE,STRIPE_EXCESS_RECORDS,STRIPE_EXCESS_REVIEW}_ENABLED`; `MWA_NOTIFICATION_SETTINGS_ENABLED`; and the three `MWA_MEMBERSHIP_PRELAUNCH_TEST_*` settings above. Enable only what each acceptance case needs. Keep notifications, import commit, renewal/standing automation and rollover off unless the case under test needs them.
- **Client build flags:** `VITE_MWA_MOBILE_REGISTRATION_ENABLED`, `VITE_MWA_EMAIL_CONTACT_ENABLED`, `VITE_MWA_MEMBERSHIP_CARD_ENABLED`, `VITE_MWA_OWN_HISTORY_ENABLED` and `VITE_MWA_OWN_ACTIVITY_ENABLED`. They are built into Hosting assets, so changing one needs a Hosting rebuild and redeploy.
- **Rules, indexes and Hosting:** `Centralised Calendar/firestore.rules` (+79 lines of private-collection denies and owner rules) and `firestore.indexes.json` (+9 lines) must be deployed before the functions that rely on them. `Website/firebase.json` adds 19 `/api/membership/**` and `/api/my-mwa/**` rewrites to the functions above. A Hosting release before those functions exist would route those paths to missing services.
- **Order of a later approved slice:** confirm the target project and capture rollback artifacts; create the secrets and the dedicated identity; deploy rules and indexes; deploy the reviewed functions with flags off; deploy Hosting; enable only the flags for one case; record the synthetic fixture inventory; run the case; then turn the flags off again.

#### First hosted deployment from the branch — runbook (user-approved 13 December 2026; executed 14 December 2026, see the handover stage log)

The user approved deploying this unmerged branch to `project-7a4fb531-414f-4ade-88e`. Their reason: the whole site is still a tester-only pre-launch site. Everything is deployed with **every Membership/community flag off**; enabling any acceptance case is a separate step. Run these steps from the machine that holds the Firebase/Google Cloud credentials, in a clean checkout of `feature/123-membership-completion` at its latest pushed commit. Stop at the first unexpected result. **Never** add `--force`: without it Firebase refuses to delete live functions or indexes missing from this branch instead of silently removing them.

0. **Read-only checks first.**
   - `git status` clean and `git log -1` equals `origin/feature/123-membership-completion`.
   - The live function settings must be copied, because a deploy replaces each function's environment with the local `.env.<project>` file. Read them with `gcloud functions describe websiteCmsApi --gen2 --region=australia-southeast1 --project=project-7a4fb531-414f-4ade-88e --format="yaml(serviceConfig.environmentVariables)"`, and do the same for one Calendar function such as `submitBooking`. Make `Website/functions/.env.project-7a4fb531-414f-4ade-88e` and `Centralised Calendar/functions/.env.project-7a4fb531-414f-4ade-88e` contain exactly those live values. These files are Git-ignored and are not copied into a new worktree. Secrets are bound separately and must not be put in these files.
   - Add `MWA_COMMUNITY_AUTH_SERVICE_ACCOUNT=mwa-community-auth@project-7a4fb531-414f-4ade-88e.iam.gserviceaccount.com` to the Website file only. Leave every `MWA_MEMBERSHIP_*`, `MWA_COMMUNITY_*_ENABLED`, `MWA_NOTIFICATION_SETTINGS_ENABLED` and `MWA_MEMBERSHIP_PRELAUNCH_*` setting absent (off).
   - The deploying identity needs Service Account User (`actAs`) on `mwa-community-auth`; otherwise `communityPasswordApi` fails to deploy. Check before asking for a grant.
1. **Rules and indexes** (from `Centralised Calendar`): `firebase deploy --only firestore:rules,firestore:indexes --project project-7a4fb531-414f-4ade-88e`.
   - This removes the competition branch's rule blocks, which were all `allow read, write: if false`. With no catch-all rule, those collections stay denied by default.
   - Two competition indexes (`ballots`, `competitionNotificationOutbox`) are absent locally and are kept, because there is no `--force`.
2. **Website functions** (from `Website`): `npm run setup-env -- --env=prod` (`setup-env:prod` exists only at the repository root), then `firebase deploy --only functions:mwa-website --project project-7a4fb531-414f-4ade-88e`. This deploys the existing 16 plus 12 new functions; the 12th, `membershipPaymentWorker`, is a 2-minute Stripe event worker that is inert while `MWA_MEMBERSHIP_STRIPE_ENABLED` is off. The deployer needs Secret Manager `setIamPolicy` on the two Membership secrets, or an admin must first grant the runtime account `roles/secretmanager.secretAccessor` on those two secrets (done 14 December 2026). Both Membership Stripe secrets now exist. Flags off keep the new APIs disabled and the schedulers inert.
3. **Calendar functions** (from `Centralised Calendar`): `firebase deploy --only functions --project project-7a4fb531-414f-4ade-88e`. This also ships `main`'s Issue `#54` callable-origin and `updateBooking` validation changes. They were merged to `main` but recorded as not yet deployed.
4. **Hosting** (from `Website`): `npm run build`, then `firebase deploy --only hosting:website --project project-7a4fb531-414f-4ade-88e`. This adds the `/api/membership/**` and `/api/my-mwa/**` rewrites and the Membership UI. Client `VITE_MWA_*` flags stay off.
5. **Read-only verification:**
   - `firebase functions:list --project project-7a4fb531-414f-4ade-88e`, confirming the 11 new functions are present.
   - `communityPasswordApi` runs as `mwa-community-auth`.
   - The home page, `/calendar/` and `/admin-login` return HTTP 200.
   - `POST /api/membership/stripe-webhook` without a signature returns 503 while `MWA_MEMBERSHIP_STRIPE_ENABLED` is off.
   - Record the results, Hosting release ID and function revisions in the handover.

#### Synthetic fixture operator tool

`scripts/membership-test-fixture.mjs` writes the private evidence described in "Synthetic payment activation controls". It uses Application Default Credentials. It accepts only `--project project-7a4fb531-414f-4ade-88e`, or that project ID against a loopback Firestore emulator.

- **Dry run by default:** it prints a redacted plan (IDs and windows only, never profile or contact values) and writes only with `--commit`.
- **`fixture`:** reads the current person, account link, owner and membership, checks the same bindings as the server guard, and creates `_membershipTestFixtures/{fixtureId}`. The window is at most 7 days. It never overwrites; a changed identity needs a new reviewed fixture.
- **`permit`:** binds to the persisted **open** test-mode checkout (pay only after this step) and its exact application, renewal or reinstatement source. It creates the permit and its immutable history snapshot in one transaction. The window is at most 24 hours and never beyond the fixture.
- **`revoke`:** sets `active:false` on a fixture or permit head only; the history snapshot is unchanged. **`show`** prints a redacted fixture.
- **Tests:** `scripts/membership-test-fixture.test.mjs` checks that the written evidence passes `membership-test-activation.check()`, that an unapproved account is refused, and that duplicates, unsafe windows, non-open or non-test checkouts, wrong bindings, revocation and identity changes all hold. A local emulator rehearsal also passed.

`approvedBy` records a pseudonymous operator ID, such as `mwa-infra-op-1`, not a name or email. The operator approves the fixture inventory before any `--commit`.

#### Hosted synthetic payment-activation smoke test — draft plan (14 December 2026, awaiting user approval)

Goal: on the canonical pre-launch project, prove MWA-V2-064/066 for the ordinary-application target. An approved synthetic applicant's Stripe test payment must activate exactly once, and an unapproved synthetic account must not activate. All records are synthetic and clearly named. Live payments, real imports and member notifications stay off throughout.

1. **Inventory and approval.** Record the synthetic identities in the handover before creating them: applicant A (approved), applicant B (unapproved control) and two synthetic referee members R1 and R2. Record the operator ID and the flag window. Nothing is created until the user approves this inventory.
2. **Referees.** `memberships/{id}` must be `approved` or `active`, with verified admission evidence, before a person can be a referee (`membership-review.js`). The database has none.
   - **Recommended:** certify R1 and R2 through the reviewed historical-import path, using a two-row synthetic workbook with import staging, commit and historical admission enabled only for that step.
   - **Alternative:** operator-seeded referee records. This is not recommended because it bypasses the reviewed flow.
3. **Applicant accounts.** A and B register through My MWA. That needs the gateway and mobile/email flags, `MWA_FIREBASE_WEB_API_KEY`, and the client registration flag, which means a Hosting rebuild.
   - **Recommended:** two Firebase fictional test phone numbers. This is a Firebase Auth setting change; no SMS is sent.
   - **Alternative:** approved test email inboxes.
4. **Officer steps.** For the first run, the owner Super Admin performs the Secretary meeting, the two referee verifications and EC approval, using its documented exception. Separate synthetic officers and the role-separation tests belong to later H items.
5. **Flags for the payment window only.** `MWA_MEMBERSHIP_STRIPE_ENABLED=true` (mode stays test); `MWA_MEMBERSHIP_PRELAUNCH_TEST_ACTIVATION_ENABLED=true`; `..._PROJECT` set to the canonical ID; `..._UIDS=["<uid of A>"]`. Apply by redeploying `mwa-website` with the edited `.env`.
6. **Sequence:**
   - Run `fixture` for A (dry run, then `--commit` after operator approval).
   - A opens an unpaid checkout.
   - Run `permit --application <key>` (dry run, then `--commit`).
   - Pay with a Stripe test card.
   - Verify the webhook, a single activation (`syntheticTestActivation` set, `test-payment-only` projection) and that a replayed webhook adds nothing.
   - For B, open a checkout and pay with a test card. B is not on the UID allowlist and has no fixture, so it must be held, not activated.
7. **Close down.** Revoke the permit and fixture heads, restore the `.env` (all flags off) and redeploy. Record checkouts, results and any held payment. Synthetic records stay classified as test-only; cleanup is a separately reviewed step.

| Gate | Pre-launch evidence required before release |
| --- | --- |
| Shared-project protection and rollback | Explicit canonical target, synthetic fixture inventory, preserved existing data, approved deployment scope/service identities/secret bindings/rules/indexes, rollback artifacts and restricted test operators. No collection reset, shared restore or new IAM grant inferred. |
| Auth and App Check | Actual hosted-origin/App Check proof; verified email and SMS through approved test destinations; same UID/password across identifiers, collisions/assisted holds, recent reauthentication, revoked sessions and disabled identities. No private alias/contact enumeration. |
| Module authority | Super Admin and separately assigned office/module roles; ordinary Membership and Tools users denied finance; revoked grants remove already-open private details; direct raw clients denied. |
| Application and admission | Zero/one/two nominees, Secretary meeting and two current eligibility attestations, replacement invalidation, separate final approval and no premature activation or nonmember benefits. |
| Payments | Explicit synthetic-account test-activation eligibility and signed test webhooks with retries, mismatches/refunds/disputes held; independently verified synthetic manual receipt budgets; no live charge/refund, principal waiver or automatic eligibility from imported flags. |
| Annual lifecycle | Sydney financial-year boundaries, 1 April renewal opening, July grace, 1 August suspension and 1 October cessation, principal-first receipts, zero initial daily fee, six-month notice, EC late-fee waiver, past-debt-only reconciliation and separate reinstatement approval. Preserve original history and election review holds. |
| Import and source preservation | Versioned synthetic workbook at representative migration size, conflict preview, text IDs/leading zeros, reviewed source permissions, repeat-upload stability and unchanged original records. Verify actual import staging-file expiry/deletion monitoring; do not extend retention on retry. |
| Private exports and portal | Complete authorised source-count reconciliation, literal XLSX cells, own-record boundaries, public QR status only, nonmember privacy and current authority after encoding/download preparation. Oversized or uncertain data must fail explicitly. |
| Notifications | Scoped compact editing and configured milestone calculations, paid/suppressed recipients excluded. Validate preview/queue evidence with delivery disabled; actual sending needs separate approval. |
| Recovery | Local native drill plus separately approved isolated managed-data/Auth/object/configuration restore, post-cutoff revocation/consent/payment reconciliation, tested rollback and approved backup custody/retention. XLSX and emulator evidence alone do not pass this gate. |

A held unsupported source, disputed identity, multiple active Auth accounts or uncertain constitutional history remains assisted review; do not bypass it to pass acceptance. Further adapters, financial exceptions and larger export jobs remain tracked implementation work. After pre-launch test evidence, reconcile the approved existing-member workbook through preview and independent review, then obtain the required release/merge/deployment approvals. This plan performs none of those actions.

Remaining implementation includes further source adapters and live donation/receipt history, further historical/financial correction and recovery flows, safe account-bound duplicate handling, further protected financial exception adjudication, larger export jobs and complete disaster-recovery acceptance. Constitutional review holds remain explicit. Existing ExcelJS-tree dependency advisories and Firebase transitive Node-engine warnings are documented in the handover; a passing build/CodeQL is not a clean dependency audit. Real hosted provider/IAM checks, approved ~250-record migration, source reconciliation, release review and production deployment remain external gates. Venue payment/Stripe integration is deferred: later configured public/member rates and authoritative totals must preserve booking selections, public checkout and separate hire/extras/refundable security with a pricing snapshot.

Source discovery in Community Database browses 25 original records per page, limited to currently assigned native scopes plus Community (and protected Finance for sandbox donations). It reuses the reviewed adapters and displays conservative contact-based candidates; name alone never proposes identity. It refuses incomplete canonical inventories above5,000 and hides candidate lists above20 with an assisted-review hold. Staff explicitly select an existing canonical person, then perform the fresh sealed independent source review. No automatic account/person creation, reassignment, import, financial verification or consent. Original source records remain untouched.

Own activity in My MWA: default-off `MWA_MEMBERSHIP_OWN_ACTIVITY_ENABLED` / `VITE_MWA_OWN_ACTIVITY_ENABLED`. The rules are under "My MWA activity" below (#294).

Narrow owned community target assistance is separately gated by default-off `MWA_COMMUNITY_OWNED_TARGET_MERGE_ENABLED`, in addition to the merge gate. The duplicate must have no account/member/application/claim. A retained community-only account requires exactly one current owner, verified managed-password setup, matching profile/contact/login indexes, no protected administrator and no membership/period/application/claim history. Existing source contacts must match retained values; no extra identifier or blank profile fill. UID/Auth/password/account/login/member/financial/consent records are untouched. Private binding snapshots and exact before/after evidence block recovery after changes or later membership/application. Native source scopes still apply; moved sources need person-bound rereview before private portal details. Member-bound and multiple-account identities remain assisted holds.


## Reviewed bulk profile corrections

Use Import & review → Reviewed profile corrections → Download profile correction template. Version `membership-profile-corrections-v1` uses a separate Profile Corrections worksheet and preserves the historical-v2 import flow. All eight columns are text: correctionReference, personId, expectedRevision, field, action, value, reason, sourceReference. Repeat one stable reference, existing person ID, current revision and independent evidence across each person's distinct field rows. The Community Database shows the current profile revision. Up to500 physical rows; no new people. `set` requires a value; optional `clear` requires a blank value cell; required names cannot clear. Identifiers, membership/admission/financial/credential fields are excluded.

Stage privately under the existing seven-day uploader-only policy, select up to20 people, review actual before/after differences and source evidence, then explicitly confirm the atomic batch. Same-profile duplicate references, stale revisions, merged profiles, verified/account-linked/shared/assigned contacts and same-batch contact collisions are held. Current complete canonical contact inventory and generation fences also catch missing-index legacy conflicts; inventories above5000 fail explicitly. A held profile prevents the whole selected batch from applying. Existing manual correction checks and private before/after history are reused; no account/Auth/UID/password/member/finance/consent or original module record is changed.

Dedicated secret-free membershipImportApi routes handle preview/commit; CMS brokering returns404. Both `MWA_MEMBERSHIP_BULK_PROFILE_CORRECTIONS_ENABLED` and `MWA_COMMUNITY_PROFILE_CORRECTIONS_ENABLED` must be true; they remain subject to release approval and default-off. Current explicit Community+Membership Admin grants and uploader/job/chunk integrity/expiry are rechecked inside the same transaction. All contexts and collisions are read before any write. Each profile and its history update atomically with job results and one identity-generation fence. Stable batch and person operations prevent lost-response repeats. Completed retries return minimal result metadata after file expiry/discard without rereading personal rows; the original staging clock is never extended. Reuploading stale/already-matching values cannot silently repeat changes. Applied canonical profile history persists as necessary audit while uploaded files/rows expire.

Correction diagnostics include every original physical worksheet row in held groups with static field-group reasons, not raw references, values or personal evidence. Detailed live review may add holds beyond preliminary workbook validation. Public/member benefits and protected financial rules remain independent.


Historical native person bindings after controlled merge: fresh source review may resolve exactly one retained-person alias only from current private confirmed merge evidence, an unchanged source tombstone and no recovery, inbound alias chain or source account/member/application/claim. Native source IDs and personId fields remain untouched. Projected evidence excludes large recovery link/contact tables. Source ownership, protected/shared contacts and current native permissions still apply. Moved links require fresh independent person-bound evidence before own activity exposes details; every later own activity read rechecks alias validity. Arbitrary mergedInto values and stale/private proof mismatches never establish ownership.


Recruitment contact privacy: every eligibility/list/report/outreach transaction uses a complete canonical contact view, including people with no recruitment case or legacy contact index. Shared/protected/foreign assigned contacts suppress contact details and progress; existing consent/history and verified conversion checks remain mandatory. Above5000 canonical people the contact review fails explicitly, without a partial recipient list; opt-outs/declines can still be recorded. Protected outreach exports re-evaluate the exact current consenting recipient projection in the final transaction after XLSX encoding. Consent/contact/identity/conversion changes block delivery of the stale workbook. No provider queue or message is sent, and finance permissions are unchanged.


## Policy decisions recorded 14 December 2026 (MWA-V2-098/099)

The user confirmed **no scope change** and answered the open decisions (workbook `Project Documentation/2. Tech Docs/Membership V2 Decisions - 2026-12-14.xlsx`, kept locally). These are settled; do not re-interview them.

- **Delivery and testing**
  - **D01:** merge the newer `main` commits (#55–#57) into the Membership branch without force, re-run all suites, and record conflict choices.
  - **D02:** standing approval for synthetic test windows on the prelaunch project only, with synthetic data and Stripe test mode. No live payments, real imports or member messages. Each window is closed and logged.
  - **D03:** real test emails go only to inboxes the user owns, supplied when the email tests start and recorded by role only.
  - **D04:** role-matrix tests use the existing admin accounts with temporary role changes, restored after each window.
- **Identity**
  - **D05:** self-registration for My MWA after contact verification is confirmed. A new profile is created only when nothing collides; shared or ambiguous matches go to assisted review.
  - **D06:** all modules feed the Community Database and My MWA activity: donations, event registrations/attendees, venue requests, volunteers, reciters, EC/former EC, other EOIs.
  - **D07:** historical and EC lists come in by staged spreadsheet upload, reviewed before commit.
  - **D08:** new activity is auto-linked only on a unique exact match of verified contact + name; everything else is queued for review, and people are never merged automatically.
  - **D09:** conflicting/bound duplicates are quarantined and resolved by the Secretary with Super Admin approval. Logins are never deleted or auto-merged.
  - **D10:** scale target is up to 5,000 people; imports above 500 rows still need batched, resumable jobs.
- **Accounts and security**
  - **D11:** lost-mobile replacement is approved by the Secretary or Super Admin after confirmation from the verified email. Without one, an in-person ID check is recorded with the date and officer.
  - **D12:** MFA is required for President, Secretary, Treasurer and Super Admin (Google 2-Step Verification).
  - **D16:** minimum age is 18, per the constitution (`membership-policy.json`).
  - **D17:** shared email/mobile between people is **not allowed**; each person needs their own contact.
  - **D18:** a community profile requires first name, last name, suburb and one verified email or mobile. An application adds date of birth, full address and a privacy acknowledgement.
- **Recruitment and privacy**
  - **D13:** the eight brief stages are adopted.
  - **D14:** invitations are email only; the Secretary prepares them, and the Secretary or President confirms each send after seeing the count. SMS stays deferred.
  - **D15:** recruitment needs express opt-in, an unsubscribe link in every message, and suppression of under-18s and do-not-contact.
  - **D30:** the Secretary signs off the privacy/Spam Act review before bulk sending.
- **Applications**
  - **D19:** drafts are kept 90 days; withdrawal is allowed before the EC decision; withdrawn applications are kept 2 years.
  - **D20:** the Secretary assigns assistance cases, with first follow-up due within **7 days** and weekly overdue reminders.
  - **D33:** for uncertain historical continuity, the Secretary assembles the evidence (old registers, receipts, EC minutes) and the EC rules; the ruling is recorded.
- **Finance**
  - **D21:** exceptions need two people: the Treasurer proposes and the President or Secretary approves.
  - **D22:** bank transfers are accepted. The Treasurer imports the CBA statement CSV; the reference format is `MWA-<membership number>-<year>`, and ambiguous lines go to manual review.
  - **D23:** MWA is not a DGR and has no accounting software. The module issues uniquely numbered PDF receipts with a receipt register and no tax-deductible wording.
  - **D24:** Stripe refunds are made in the Stripe dashboard. The app records and reconciles them from the webhook, with two-person approval.
  - **D25:** the system of record for donations is the website Stripe donations plus manual cash/bank entry in the Treasurer's Dashboard. There is no parallel ledger.
  - **D26:** anonymous donor names are visible to finance admins only; annual statements are issued each July.
- **Reports, email and operations**
  - **D27:** reports come as XLSX and CSV; the annual EC summary, receipts and statements also come as PDF.
  - **D28:** the full set of member emails is sent from `info@muhammadiwelfare.org.au`. Template wording is approved by the Secretary by default.
  - **D29:** retention periods go to the committee; they are built as changeable settings with the recommended defaults (financial/audit 7 years, rejected/withdrawn applications 2 years, uploads 7 days).
  - **D31:** backups are owned by the Super Admin: daily exports kept 35 days plus monthly copies kept 12 months, RPO 24 hours, RTO 48 hours, and a quarterly restore test in a separate Firebase project.
  - **D32:** alerts are emailed to the Super Admin, and payment alerts also to the Treasurer.

## Approved excess return policy

Application payments follow EC approval; rejected applications do not normally have a payment to return. Constitution5.4(b) remains relevant if money was actually collected before rejection. Verified duplicates/overpayments are returned only to the extent settled funds exceed actual authorised dues, after accounting for prior returns/chargebacks. Preserve the valid annual fee, membership standing and original receipt, with separate return evidence and recorded payment authority. No automatic donation, future-year credit or processing-fee deduction. General valid annual-fee refunds remain outside this policy.

The initial implementation records completed independently verified cash/EFTPOS excess returns under protected Membership Finance (President/Secretary/Treasurer or Super Admin), not a funds-transfer service. MWA_MEMBERSHIP_EXCESS_RETURNS_ENABLED is default-off. Preview reconstructs source allocations, prior returns, immutable audit/payout references and settled current membership dues; changed evidence/grants hold the record. Original payer/actual return/payment authority attestations are mandatory, including reconciliation that the returned excess is not committed to any other MWA charge or purpose. Stable operations and globally unique payout references prevent duplicate recording; returned funds cannot be allocated to another fee later. Fees/benefits/own history/reports use source budgets including returned excess, without reducing principal or changing membership status. Complete protected exports include return metadata; necessary financial/audit records are separate from seven-day staging retention and must be retained for applicable recordkeeping periods (NSW guidance generally at least five years). Unresolved/reinstatement/historical exceptions require further source review; allocation-free manual duplicates require separate certification below. Stripe uses its provider-only inspection/record flow; manual receipt attestations cannot certify Stripe payments.

Policy research references: [NSW incorporated-association records and payment controls](https://www.nsw.gov.au/business-and-economy/incorporated-associations/running-an-incorporated-association/keeping-minutes-records-and-registers), [Legal Aid NSW mistaken payments](https://www.legalaid.nsw.gov.au/my-problem-is-about/my-money/mistaken-and-authorised-payments), and the provided MWA-New-Constitution-2026.pdf clauses22/50 (SHA25637f22ad08398df743eeafd0de27606e469d1a5176b2ee989e8c04a89027108b5). These support verification, repayment of genuine mistaken funds and proper records; they do not create a blanket annual-fee refund entitlement.


Separately received manual duplicates: protected Finance may certify an actual second cash/EFTPOS receipt using the existing paid receipt method/reference plus independent actual-funds/original-payer evidence and verification authority, with explicit confirmation the duplicate is not committed to another MWA charge or purpose. Both manual-payment and excess-return flags are required. Preview rechecks the original current source-verified dues; certification creates only an allocation-free receipt and immutable original-source link. It creates no payment, fee, donation, membership or future-year credit. Existing/normalized duplicate references cannot be overwritten or re-created. These funds are reserved for return: ordinary manual fee allocation rejects them. The return service accepts zero-allocation receipts only with exact private certification, one non-duplicate original paid source and current source/dues evidence; altered proof, chains, uncertainty or new unpaid dues remain held. Completed returns still use their independent payout review. Lost certification retries return current verified unused balances. Stripe sources remain provider-only.

Read-only completed Stripe duplicate-return inspection: `MWA_MEMBERSHIP_STRIPE_EXCESS_REVIEW_ENABLED` plus the existing Stripe enable/mode gates are required. Protected Finance reviews a retained original application checkout only when a different actual manual receipt already fully funded the approved fee and current dues. Fresh native session/intent/charge and every refund must match, including the full captured amount and a direct account without Connect transfer/application-fee arrangements; pending, failed, disputed, overflow, altered-fee, unsupported or allocated Stripe sources remain held. Current office authority, checkout and original fees are rechecked after provider retrieval. Results distinguish test/live evidence and contain no customer/card details. Inspection writes only audit metadata; it does not create a refund, financial return record, exception clearance or membership change. Fully completed duplicate returns may use the separately protected recording flow below.

Completed native duplicate returns can be recorded only with `MWA_MEMBERSHIP_STRIPE_EXCESS_RECORDS_ENABLED`, excess-return/review flags and configured Stripe enabled, all default-off. All duplicate funds must already have been returned in successful native refunds; partial/pending returns stay in provider reconciliation. Recording re-fetches provider evidence, matches an actor-bound review seal and independent accounts/authority/original-payer attestations, then creates only an allocation-free fully returned receipt, per-native refund metadata and immutable private proof in existing collections. Current Finance/office authority is required on writes/replays. Global native refund IDs prevent duplicate records; exact proof and budgets are checked on future reads. Valid original fees, membership standing, UID and exceptions are preserved. The screen never requests a Stripe refund or moves money. Test evidence remains explicitly labelled.

Historical late-only reconciliation uses `MWA_MEMBERSHIP_HISTORICAL_LATE_SETTLEMENT_ENABLED` plus the existing daily-fee/manual-payment gates, all default-off. The existing daily-dues section offers it only for past source-bound renewals whose full annual principal was received by30September. Protected Finance rechecks original admission, identity, billing, six-month-noticed rate, receipt/waiver evidence, unused source funds, card conflicts and an actor-bound sealed preview. It records actual cash/EFTPOS late-fee allocations or finalises an already paid/EC-waived past balance. Only original financial period/receipt/audit records change; annual principal/date, member status/current period/admission, standing history, tenure and UID stay preserved. It never activates an expired membership or grants current-year benefits; current-year renewal/reinstatement requires separate review. Original receipts may fund further reviewed late-only allocations within their actual remaining balance, with new immutable allocation IDs and stable operations; duplicates, returns/reserved funds or inconsistent histories are held.
