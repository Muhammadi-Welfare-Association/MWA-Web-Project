# Membership module test checklist

Prepared 31 December 2026

Membership is built and on the live site, but its switches were last recorded as off, so most of this list needs an approved test window first. Tick a line when the result matches. If it does not, leave it unticked and write what you saw under the line.

## Testing steps, in order

Steps 3 to 5 matter most: if joining, approval and payment work from start to finish, the core of the module works.

1. **Look around (section 2).** Open the public Membership page and every officer page, on a computer and a phone. This needs no switches.
2. **Set up (section 1).** Line up the four officer sign-ins and the made-up people, then have the switches turned on.
3. **Join as a member (section 3).** Create an account, verify the email and mobile, and apply with two referees.
4. **Approve as an officer (section 4).** Check the referees, then record the committee’s decision.
5. **Pay (section 3).** Pay $140 with a Stripe test card, then check the active status and the receipt.
6. **Try the other paths (sections 3 and 4).** Apply with no referees, get refused, withdraw, and connect an existing member.
7. **Finance (section 4).** Record cash and bank payments, then test refunds, payments on hold and fee follow-up.
8. **Records (section 4).** Test the register, corrections, merges, and importing a small made-up list.
9. **Engagement and reports (section 4).** Test benefits, the Membership Drive, reports and downloads.
10. **Access (section 5).** Confirm that people cannot see or do what they should not.
11. **Finalise (sections 6 and 7).** Decide on the date-based parts, get the sign-offs, then go live.

## 1. Before you start

Use made-up people only, Stripe in test mode, and email inboxes you own. Do not import the real member list until section 7.

- [ ] Agree the test window: start, end, and who switches things on and off.
- [ ] Line up four sign-ins: Super Admin, Secretary, Treasurer and President. Some steps refuse to let one person do both halves.
- [ ] Write down each officer’s current access, so it can be put back afterwards.
- [ ] Prepare four test people, each with their own email and mobile: **A** names two referees, **B** names none, **C** will be refused, **D** is already on the member list.
- [ ] Have two test members ready to act as referees, one of them an Ordinary Member.
- [ ] Set up test approval for A’s card payment. Without it, the live project puts test payments on hold.
- [ ] Turn on only the switches for the part being tested.

| Part being tested | Switches (server names start with MWA\_, website build names with VITE\_MWA\_) |
| --- | --- |
| Mobile sign-up | COMMUNITY\_PASSWORD\_GATEWAY, COMMUNITY\_MOBILE\_PASSWORD; website MOBILE\_REGISTRATION |
| Email codes, adding and changing contacts | COMMUNITY\_EMAIL\_CODE, COMMUNITY\_EMAIL\_CONTACT, COMMUNITY\_CONTACT\_CHANGE; website EMAIL\_CODE, EMAIL\_CONTACT, CONTACT\_CHANGE |
| Connecting and inviting existing members | COMMUNITY\_MEMBERSHIP\_CLAIM, MEMBERSHIP\_INVITATIONS; website MEMBERSHIP\_CLAIM |
| Application emails | MEMBERSHIP\_NOTIFICATIONS (this also starts renewal reminders) |
| Card payments and holds | MEMBERSHIP\_STRIPE, MEMBERSHIP\_PAYMENT\_HOLDS, MEMBERSHIP\_PRELAUNCH\_TEST\_ACTIVATION |
| Cash, EFTPOS and bank transfer | MEMBERSHIP\_MANUAL\_PAYMENTS |
| Receipts and own history | MEMBERSHIP\_RECEIPTS, MEMBERSHIP\_OWN\_HISTORY, MEMBERSHIP\_OWN\_ACTIVITY; website OWN\_HISTORY, OWN\_ACTIVITY |
| Fees, renewals and paying without an account | MEMBERSHIP\_FEES\_CONFIG, MEMBERSHIP\_RENEWALS, MEMBERSHIP\_RENEWAL\_PAYMENTS, MEMBERSHIP\_GUEST\_PAYMENTS, MEMBERSHIP\_FEE\_FOLLOW\_UP; website MEMBERSHIP\_FEE |
| Import and corrections | MEMBERSHIP\_IMPORT\_STAGING, MEMBERSHIP\_IMPORT\_COMMIT, MEMBERSHIP\_HISTORICAL\_ADMISSION, COMMUNITY\_PROFILE\_CORRECTIONS |
| Community recording and merges | COMMUNITY\_RECORDING, COMMUNITY\_MERGE, COMMUNITY\_ACCOUNT\_MERGE |
| Benefits, card, Drive and exports | MEMBERSHIP\_BENEFITS\_CONFIG, MEMBERSHIP\_BENEFITS, MEMBERSHIP\_CARD, MEMBERSHIP\_CONSENT, MEMBERSHIP\_DRIVE, MEMBERSHIP\_DRIVE\_SENDING, MEMBERSHIP\_EXPORT; website MEMBERSHIP\_CARD |

Each name also ends in \_ENABLED.

## 2. Check now, with no switches on

- [ ] Open [the Membership page](https://refreshed.muhammadiwelfare.org.au/membership) signed out. It shows who can join, how to join, $140 a year, and 1 July to 30 June. No joining fee is mentioned.
- [ ] **Become a member** on the home page and in the footer both open that page. **Apply** opens My MWA.
- [ ] Sign in to the Admin Console and open **Membership Management**. The Dashboard opens first.
- [ ] Open every page under People, Admissions, Finance, Standing, Engagement and Reports. None shows a blank screen. A page whose switch is off says so clearly.
- [ ] Repeat on a phone. Nothing slides sideways and no button is cut off.
- [ ] Repeat in dark mode and at the largest text size.

## 3. As a member

### Account and sign-in

- [ ] Create an account with email. A 6-digit code arrives, a wrong code is refused, and the password must have at least 12 characters.
- [ ] Create an account with a mobile number, and another with Google.
- [ ] Sign out, then sign in by email, mobile and Google. Each opens the same person’s page.
- [ ] **Forgot password?** sends an email, and the new password works.
- [ ] Add the second contact and verify it. Before that, applying for membership is not allowed.
- [ ] Change the email. You must confirm who you are, a notice is emailed, and the mobile is then locked for 7 days.

### Connect a membership (test person D)

- [ ] Sign up with the email, mobile and name on the record. **Is this your membership?** appears, and connecting keeps the number, join date and standing.
- [ ] Try with details that only partly match. Nothing private is shown, and a request goes to the Secretary.

### Apply

- [ ] Person A finds and selects two different referees, completes the form and submits it.
- [ ] The form refuses an applicant under 18, missing answers, an unticked privacy notice and the same referee twice.
- [ ] **Save and finish later**, then open it on another device. The answers are there and the privacy box is unticked.
- [ ] Person B applies with no referees. The status asks them to meet the Secretary.
- [ ] Withdraw an application before the decision. A confirmation email arrives and a new application can be started.
- [ ] The “application received” email arrives, with wording that fits the number of referees named.

### Pay and use My MWA

- [ ] After approval, person A sees $140 and pays with a Stripe test card. My MWA then says the membership is active.
- [ ] Cancel a payment halfway. Nothing is recorded and payment can be started again.
- [ ] Refresh or press Back after paying. A second payment is not offered.
- [ ] The receipt arrives by email and downloads as a PDF. The number starts MWA-TEST- and the name and amount are right.
- [ ] Payments, Activity and Email show only this person’s own records.
- [ ] The three voting and office badges open on tap and on hover, with a clear reason.

### Pay without signing in

This needs a member with a yearly fee already issued.

- [ ] On the Donate form choose **Membership Fee**, then find the member by contact and surname. Only a first name, surname initial, year and amount show.
- [ ] A wrong surname gives the same “contact the Membership Secretary” answer as any other failed search.
- [ ] A private payment link opens one bill only, and stops working once it is paid.

## 4. As an officer

### Dashboard and applications

- [ ] **Needs action** numbers match the real lists, and each line opens the right page.
- [ ] Secretary verifies A’s two referees. The application becomes ready for the Executive Committee (EC) with no meeting needed.
- [ ] Mark one referee **Not verified**. A meeting is now required, earlier checks are cleared, and the applicant is emailed without the referee’s name.
- [ ] Record B’s meeting and add two referees. Approval is impossible until both are verified.
- [ ] Sort by **Needs referees, longest waiting first**. **No answer? Send an email** works once a day only.
- [ ] Record EC approval for A. The next MWA number is given, the email arrives, and the member is not active until paid.
- [ ] Record a refusal for C. The email gives no internal reason, and My MWA shows a date 12 months later to apply again.
- [ ] Publish a new privacy notice. New applicants see it, and earlier applications keep the old version. Then publish the approved wording again.

### Finance

- [ ] Verify a cash, an EFTPOS and a bank transfer payment. Each needs a reference, date and the full amount, and creates one receipt. Use separate test people, because these count as real in the totals.
- [ ] Use a receipt again after its full amount has been used. It is refused.
- [ ] Record a future year’s fee with an approval reference. This year’s fee does not change. Then restore $140.
- [ ] **Payments on hold:** the Treasurer proposes, and the President or Secretary approves or refuses. Nobody can approve their own proposal, and the Super Admin can only view.
- [ ] Refund a test payment in Stripe. It goes on hold, and after approval the fee is unpaid again and the receipt is no longer valid.
- [ ] Record an extra payment and its return. The membership and original receipt stay as they were.
- [ ] **Fee follow-up:** only the Secretary can record a call. There is no free-text box, and a member leaves the phone list once paid.
- [ ] Issue next year’s bill to a test member and pay it. The current year does not change.

### People and records

- [ ] Search the Register by name, number and old member ID, then combine filters. The total is right.
- [ ] Open a member. Joining, receipts, contact history, changes and notes are correct. Notes cannot be edited.
- [ ] Correct a name, checking the preview first. The change appears in the history.
- [ ] Add a person to the Community Database, then filter by tag, suburb and last activity.
- [ ] **Community review:** link one item, add one as new, dismiss one and reopen it.
- [ ] **Identity help:** link D’s request, and reject another. The rejected person can ask again.
- [ ] Merge two test records: Secretary prepares, Treasurer decides extra fees, Super Admin approves. One record remains with all receipts. Then undo it.
- [ ] Import a small made-up register containing one duplicate and one shared phone. Both are raised as conflicts, and nothing is saved before you confirm.
- [ ] Upload the same file again. No duplicate members are created.
- [ ] Invite one test member to My MWA. The list of names matches who is emailed.

### Engagement and reports

- [ ] Add a benefit with start and end dates. It shows on the public page only if marked for promotion.
- [ ] Check **Election eligibility & history** against the rules: Ordinary, 12 months, nothing owing.
- [ ] Run a Membership Drive to your own inboxes. People without consent, and current members, are left out.
- [ ] Press **Unsubscribe** in that email. It works without signing in and the person becomes Do not contact.
- [ ] Open each report and check a few rows by hand. Test members and test receipts are left out.
- [ ] Download each format and the full export. A reason is required, and phone numbers keep their leading zeros.

## 5. Access and safety

- [ ] An admin with no Membership access cannot open the module, even by typing its address.
- [ ] An officer without Finance access sees no amounts or receipts anywhere, including reports.
- [ ] Finance and Export access cannot be given to someone with no recorded office.
- [ ] Remove an officer’s access while they have a member open. Their next action is refused.
- [ ] Two officers act on the same application at once. The second is told that it changed.
- [ ] Signed in as one member, nothing about another member can be seen.
- [ ] After sign-out, the Back button shows no private details.

## 6. What you cannot test by hand yet

These depend on real dates or real members. Automated tests cover them, so finalising means accepting that evidence or waiting for the date.

| Area | Why | First real chance |
| --- | --- | --- |
| Automatic renewal bills and reminders | Renewals open 90 days before 30 June | 1 April 2027 |
| July grace, then suspension | Runs on the real date | 1 August 2027 |
| Membership ending for non-payment | Runs on the real date | 1 October 2027 |
| Return after a membership ended | Needs a genuine ending first | After 1 October 2027 |
| Benefits, digital card, voting and acting as a referee, for a member who paid by test card | Test payments never count as real | First real paid member |

- [ ] Accept the automated test evidence for these five areas, or name the ones to hold back from launch.

## 7. Finalise

### Decisions and approvals

- [ ] Every unticked line above has a GitHub issue, marked “before launch” or “after launch”.
- [ ] The Secretary approves the suspension and ending email wording. Those emails stay off until then.
- [ ] The Secretary reads and approves the application privacy notice.
- [ ] The Secretary signs off the privacy and spam review before any bulk email.
- [ ] The committee confirms how long records are kept. The settings for this can follow launch (issue #295).
- [ ] The officers’ and members’ guides match what you saw.

### Technical readiness

- [ ] Practise restoring a backup, and record the result.
- [ ] Google 2-Step Verification is on for the President, Secretary, Treasurer and Super Admin.
- [ ] The daily alert email is on and has arrived once.
- [ ] The held payments left from December’s tests are cleared or listed as test records.

### Go live, each step with your approval

- [ ] Test approvals are switched off, temporary officer access is put back, and test people are listed for clean-up.
- [ ] Stripe is changed to live mode, and one real $140 payment is checked from card to receipt.
- [ ] The real member list is previewed, every conflict is decided, then it is imported.
- [ ] Totals after the import match the old register.
- [ ] Invitations go to 15 members or fewer first, then to the rest.
- [ ] The final switch settings are written in the project handover, and Membership is signed off.
