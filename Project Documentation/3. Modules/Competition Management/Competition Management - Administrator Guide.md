# Competition Management — administrator guide

Status: release candidate for Issue #324. The workflows below apply to the integrated candidate in PR #326. The official Logo Competition has not been published. Use a separate synthetic competition for the hosted rehearsal and obtain launch approval before using the official draft.

## Draft configuration workflow

An administrator with the Competition Management module grant opens Admin Console → Competition Management. The current workspace lists drafts, creates a draft, edits common settings, duplicates an existing configuration, and saves a reusable template. Saving a draft does not make it public. A separate Super Admin Publish action can publish only an approved, ready competition in its configured first stage; do not use it for the Logo competition until MWA authorises launch. A revision conflict means another administrator saved first; reopen the latest draft before applying changes.

To load the initial logo configuration, use **Import draft configuration** and select `Website/functions/fixtures/logo-design-2026-2027.draft.json`. Review the configuration, then choose **Create draft**. Import loads the file locally; it does not write to Firebase until Create draft is selected. The imported file has no public URL or launch effect. Configuration data must still be reviewed for accuracy and approved by MWA before any later publish action is enabled.

The current editor exposes general information, schedule, eligibility, categories, AI/fee settings, judging criteria, voting configuration, workflow stages, prizes and winner deliverables. Use the shared Form Builder to create the single form linked to an available competition; the form is prepared for either registration or entry submission stage. Historical form definitions in a competition configuration are not edited here. Paid entries, members-only entries and teams are outside the Logo launch. Check the configured entry window and the linked form's expiry before publishing. Any entry or voting stage selected in the workflow needs opening and closing dates.

## Logo draft review items

- The opening date is 23 December 2026. The repository draft proposes 9:00 am Sydney time, a 15 February 2027 entry close at 11:59 pm, and a 28 February 2027 result announcement at 6:00 pm. Check those times against the approved schedule on the actual saved draft.
- Use 100% judging and leave Community Voting out of the Logo workflow. Keep the option for the Super Admin to approve a no-award outcome with the committee's reason.
- Use one judging round: Eligibility Review → Initial Judging → Awaiting Approval. Remove Shortlisting and Final Judging from the saved draft's workflow stages before publishing; they have no shortlist or second-round scoring behaviour, and the stage list cannot be changed after publication. Every approved entry needs a final score from at least the minimum number of judges before results can be calculated.
- Confirm whether the proposed 28 February 2027 winner announcement should be tied to Laylatul Qadr A’maal; the draft does not assume these dates coincide.
- Approve exact public terms, privacy/retention wording, guardian consent, AI disclosure, conflict rules, judges, EC endorsement and copyright assignment with the appropriate MWA decision makers.
- Approve private file storage, preview and moderation policy before any submission window opens.
- Confirm the prize funding and Treasurer workflow before activation.

## Access and current limits

The new `competitions` permission is not in the legacy admin grant list. A Super Admin will have module access when deployed; other administrators need an explicit grant through Admin Team. Assigned competition administrators manage their competitions. Judges are invited to an individual competition and use the separate Judge sign-in. The feature branch includes a public competition listing/detail projection, but only explicitly published competitions appear there. MWA Khadim does not have a competition-specific action workflow yet.

## Entry review on the feature branch

After a competition has a linked form and submissions, open **Entry review**. Select the form, choose a reference, inspect the answers and verified contact, then record Eligible, Ineligible, Needs information or Pending. Supply a reason for every status except Eligible. Each decision creates an audit entry and uses a revision check; reload if another administrator changed it first. Use the configured workflow stage to move from Submission Closed to Eligibility Review. Keep email notices disabled for the initial synthetic rehearsal unless delivery is the check being run.

This review screen is local to the feature branch and must not be used for production decisions until deployed and accepted. The submitted answers are private. Do not copy them to public competition pages or judging previews.

## Visitor form preview on the feature branch

In the competition’s **Forms** tab, an administrator with Form Builder access can choose **Preview visitor form** for a linked form. The preview uses the saved shared form fields, including conditional questions, but never sends a verification code or submits an entry. The public flow, once released, will ask an unsigned visitor to verify email or mobile first, then show the questions. The verified contact is prefilled in the matching field. Signed-in users with a verified contact skip the code screen. Submission ends with a reference number.

For a visual example, open `Competition Form - Visitor Preview.html` in this folder. Its buttons switch between verification, form and confirmation mock screens. `Competition Form - Visitor Preview.png` and `Competition Form - Visitor Preview Mobile.png` are screenshots. This is an illustrative Logo draft preview; it is not a published competition and does not accept entries. The actual linked form can differ because administrators choose its questions in Form Builder. The feature branch now has a built-in date of birth and guardian email code step when competition rules require it. Guardian consent is recorded privately with the exact entry. The older Logo draft and any already-created shared form must be reviewed to remove duplicate guardian questions before launch. This is email control and consent evidence, not legal identity verification.


## Judging setup on the feature branch

Open **Judging setup** within a saved competition. Enter the judge's email and choose **Invite judge**; the coordinator cannot appoint their own account. The connected MWA admin mailbox sends an email with a competition-specific registration link. The link expires after 14 days and grants no access by itself. The judge requests a one-time email sign-in link for that exact invited email, opens the link, and may then set a password for future sign-ins and submits a conflict-of-interest declaration. A no-conflict declaration changes the appointment to Registered. A declared conflict changes it to Conflict review and holds judging access. The coordinator can read the declaration privately and revoke the appointment; an expired invitation can be reissued. If the mailbox cannot confirm delivery, the roster shows Email needs attention, and MWA must reconcile it before any manual retry.

Once an entry has an **Eligible** review decision, select it from the linked form's list. The coordinator can inspect the private response and download its image. Write a judge-facing title and summary, choose an image only after reviewing it, confirm the packet contains no identifying details, then approve it. Nothing from the original response is copied automatically into the packet. The approval is audited and can be withdrawn. Only accepted judges with access to the competition can see the approved packet during judging. The coordinator's check is manual; it does not guarantee that a person is unidentifiable in an image or free-text summary.

After a judge registers, open the assigned judging stage. The judge can score approved anonymised packets and submit final scores. A judge who reports a conflict goes on hold. Confirm the hosted email link, App Check and assigned judge access during rehearsal. Give judges access by invitation to that competition.

## Approve and publish a result

1. After judging, advance to **Awaiting approval** and use **Calculate or refresh results**.
2. Review the entrant ranking and record the EC endorsement. The Super Admin approves the saved result, then explicitly advances to **Results Published**. For a configured no-award outcome, enter the committee's reason and choose **Approve no award**. The public page shows that no award was made. The internal decision note stays in the audit record.
3. If a winner is selected, review the required technical files and signed IP assignment before recording prize clearance. Coordinate any payment separately with the Treasurer.

## Flyer-linked competition portal

The public directory at `/competitions/` lists published competitions. On the homepage, **Today → Registrations & Competitions** highlights a currently open competition. Open its public page and copy the address when preparing a flyer or sharing its link. It does not add a Competitions item to the main website navigation and does not show the regular website header, donation strip, footer or MWA Khadim. Each published competition page has a small **Judge sign-in** link for people specifically invited to judge that competition. The invitation email still links directly to the same competition's judge registration page. A published competition URL remains public and can be forwarded; omitting it from menus is not an access restriction. Drafts are not publicly projected.
