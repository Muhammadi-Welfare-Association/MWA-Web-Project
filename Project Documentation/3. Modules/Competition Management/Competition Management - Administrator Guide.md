# Competition Management — administrator guide

Status: updated 30 November 2026. The draft configuration workspace is deployed. The broader competition lifecycle, including entry review described below, is being developed on `feature/competition-management-completion` and is **not deployed**. The Logo competition remains an unpublished draft; no public entries, payments, votes or results are active.

## Draft configuration workflow

An administrator with the Competition Management module grant opens Admin Console → Competition Management. The current workspace lists drafts, creates a draft, edits common settings, duplicates an existing configuration, and saves a reusable template. Saving a draft does not make it public. A separate Super Admin Publish action can publish only an approved, ready competition in its configured first stage; do not use it for the Logo competition until MWA authorises launch. A revision conflict means another administrator saved first; reopen the latest draft before applying changes.

To load the initial logo configuration, use **Import draft configuration** and select `Website/functions/fixtures/logo-design-2026-2027.draft.json`. Review the configuration, then choose **Create draft**. Import loads the file locally; it does not write to Firebase until Create draft is selected. The imported file has no public URL or launch effect. Configuration data must still be reviewed for accuracy and approved by MWA before any later publish action is enabled.

The current editor exposes general information, schedule, eligibility, categories, AI/fee settings, judging criteria, voting configuration, workflow stages, prizes and winner deliverables. Use the shared Form Builder to create the single form linked to an available competition; the form is prepared for either registration or entry submission stage. Historical form definitions in a competition configuration are not edited here. Some advanced requirements, such as category-specific judging and fee overrides, question banks, file format enforcement, winner agreements, are not yet editable or operational. Age and guardian email checks are implemented on the feature branch but still require acceptance testing before release. Do not use the workspace for an actual competition until the remaining lifecycle is built and tested.

## Logo draft review items

- Confirm the actual launch and registration/submission opening dates; only the proposed announcement, submission closing and winner target dates are in the draft file.
- Confirm whether the proposed 28 February 2027 winner announcement should be tied to Laylatul Qadr A’maal; the draft does not assume these dates coincide.
- Approve exact public terms, privacy/retention wording, guardian consent, AI disclosure, conflict rules, judges, EC endorsement and copyright assignment with the appropriate MWA decision makers.
- Approve private file storage, preview and moderation policy before any submission window opens.
- Confirm the prize funding and Treasurer workflow before activation.

## Access and current limits

The new `competitions` permission is not in the legacy admin grant list. A Super Admin will have module access when deployed; other administrators need an explicit grant through Admin Team. Assigned competition administrators can access their competition drafts; competition-specific judge and coordinator grants do not exist yet. The feature branch includes a public competition listing/detail projection, but only explicitly published competitions appear there. MWA Khadim does not have a competition-specific action workflow yet.

## Entry review on the feature branch

After a competition has a linked form and submissions, open **Entry review**. Select the form, choose a reference, inspect the answers and verified contact, then record Eligible, Ineligible, Needs information or Pending. Supply a reason for every status except Eligible. Each decision creates an audit entry and uses a revision check; reload if another administrator changed it first. The screen does **not** send an email. Use the configured workflow stage to move from Submission Closed to Eligibility Review. Assessment, voting and results remain disabled until their separate workflows are implemented.

This review screen is local to the feature branch and must not be used for production decisions until deployed and accepted. The submitted answers are private. Do not copy them to public competition pages or judging previews.

## Visitor form preview on the feature branch

In the competition’s **Forms** tab, an administrator with Form Builder access can choose **Preview visitor form** for a linked form. The preview uses the saved shared form fields, including conditional questions, but never sends a verification code or submits an entry. The public flow, once released, will ask an unsigned visitor to verify email or mobile first, then show the questions. The verified contact is prefilled in the matching field. Signed-in users with a verified contact skip the code screen. Submission ends with a reference number.

For a visual example, open `Competition Form - Visitor Preview.html` in this folder. Its buttons switch between verification, form and confirmation mock screens. `Competition Form - Visitor Preview.png` and `Competition Form - Visitor Preview Mobile.png` are screenshots. This is an illustrative Logo draft preview; it is not a published competition and does not accept entries. The actual linked form can differ because administrators choose its questions in Form Builder. The feature branch now has a built-in date of birth and guardian email code step when competition rules require it. Guardian consent is recorded privately with the exact entry. The older Logo draft and any already-created shared form must be reviewed to remove duplicate guardian questions before launch. This is email control and consent evidence, not legal identity verification.


## Judging setup on the feature branch

Open **Judging setup** within a saved competition. Enter the judge's email and choose **Invite judge**; the coordinator cannot appoint their own account. The connected MWA admin mailbox sends an email with a competition-specific registration link. The link expires after 14 days and grants no access by itself. The judge requests a one-time email sign-in link for that exact invited email, opens the link, and may then set a password for future sign-ins and submits a conflict-of-interest declaration. A no-conflict declaration changes the appointment to Registered. A declared conflict changes it to Conflict review and holds judging access. The coordinator can read the declaration privately and revoke the appointment; an expired invitation can be reissued. If the mailbox cannot confirm delivery, the roster shows Email needs attention, and MWA must reconcile it before any manual retry.

Once an entry has an **Eligible** review decision, select it from the linked form's list. The coordinator can inspect the private response and download its image. Write a judge-facing title and summary, choose an image only after reviewing it, confirm the packet contains no identifying details, then approve it. Nothing from the original response is copied automatically into the packet. The approval is audited and can be withdrawn. The packet remains private and is not yet served to judges. The coordinator's check is manual; it does not guarantee that a person is unidentifiable in an image or free-text summary.

Judge registration and conflict declarations are implemented on the feature branch, but no judge can yet open a packet or submit a score. One-time email-link sign-in is now the first judge verification step on the feature branch; optional password setup follows successful link sign-in. Firebase Email/Password and Email link providers, the authorised website domain, the connected admin mailbox and App Check must be confirmed in the MWA project before release. Never add a judge to the Admin Team merely to let them register. A judge who discovers a later conflict can report it from the same page; their appointment goes on hold. Formal coordinator clearance of a declared conflict, private reviewed-image previews, score entry and results calculation from stored assessments are still to build. Do not advance the Logo competition to judging. The Logo competition remains unpublished.


## Flyer-linked competition portal

The public competition route is intended as a focused MWA-branded page reached through the flyer or direct invitation link. It does not add a Competitions item to the main website navigation and does not show the regular website header, donation strip, footer or MWA Khadim. Each published competition page has a small **Judge sign-in** link for people specifically invited to judge that competition. The invitation email still links directly to the same competition's judge registration page. A published competition URL remains public and can be forwarded; omitting it from menus is not an access restriction. Drafts are not publicly projected.
