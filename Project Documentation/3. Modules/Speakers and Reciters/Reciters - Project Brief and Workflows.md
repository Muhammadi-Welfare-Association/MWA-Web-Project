# Reciters: Project Brief and Workflows

**Issue:** #451 · **Date:** 27 December 2026 · **Status:** decisions agreed with the owner. Nothing here is built.

## 1. Purpose

Reciters tell MWA which programmes they can recite at, and what they would recite, through one shared link. The reciter coordinator approves them, each approved reciter confirms Going or Not going, and the final list appears on the event.

An expression of interest is called an **EOI** below. All times are Sydney time.

**In scope:** invitations, the public form, approval, confirmation, reminders, event changes, final lists, the shared SMS service, and links with other MWA modules.

**Out of scope for now:** speakers, payments to reciters, automatic approval, and sending by WhatsApp. The invitation link is shared in WhatsApp groups by hand.

## 2. Decisions agreed with the owner

| Topic | Decision |
|---|---|
| Invitation | One link can cover one event, a month of events or more. It is shared in community WhatsApp groups. |
| Choices | A reciter can choose several events and several recitations. An EOI is recorded for each event. |
| Identification | By the person's own mobile number, verified once with a code. A number on more than one record is stopped until the office sorts it out (#490). |
| New people | They verify the mobile, then verify an email or tick **I don't have an email**, and give their name. This creates a community record. The tick is asked for again at every visit. |
| Who sees details | The coordinator sees names and mobile numbers. The event's reciter list shows names. |
| Rejections | No email or SMS is ever sent. |
| Wording | Reciters are never told approved, selected, accepted or rejected. They see "submitted", "please confirm if you can recite", or that places were not available. Approve and Reject appear only on the coordinator's screen. |
| Channels | Email and SMS, using the owner's DataFlows account. Other modules will use the same SMS service once pricing is settled. |
| Closing time | EOIs for each event close two days before it. The coordinator is reminded then to finalise, and again the day before to check the list. |
| Late call | An EOI sent late stays open until 12 noon the day before the event. |
| Ladies' coordinator | Has a separate account with the same access as the reciter coordinator. Both see all events and EOIs. |
| Postponed events | No Postponed status is added to the calendar. |

## 3. People and access

| Person | Can do |
|---|---|
| Reciter | Submit EOIs, answer Going or Not going, and see approved events in My MWA |
| Reciter coordinator (`speakers-reciters` access) | Send invitations, see all EOIs with names and mobiles, approve, reject, add people manually, finalise and export |
| Ladies' reciter coordinator (own account, `speakers-reciters` access) | Exactly the same as the reciter coordinator |
| Events officer (`events-bookings` access) | See the final reciter list on an event |
| Super Admin | Everything, plus SMS switches and the spending limit |

Each coordinator signs in with their own account, so the audit log shows who made each decision. Coordinator reminders and alerts go to both accounts unless the recipients are changed in Notification Settings.

**Before release:** admins whose record has no explicit module list already receive `speakers-reciters` automatically. Review who holds it, because this module shows mobile numbers.

## 4. Main workflow

```mermaid
flowchart TD
  A[Coordinator picks events and shares one link] --> B[Reciter enters full mobile number]
  B --> C{Mobile and email already verified?}
  C -- Yes --> D[Selects the number]
  C -- No --> E[Code for the mobile, then an email code or 'I don't have an email']
  E --> F[Record completed, or created with first and last name]
  F --> G[Chooses events and recitations]
  D --> G
  G --> H[One EOI per event: EOI pending]
  H --> I{Coordinator decides}
  I -- Reject --> J[Rejected: no message sent]
  I -- Approve --> K[SMS and email with Going / Not going link]
  K -- Going --> L[Going]
  K -- Not going --> M[Not going: coordinator alerted]
  L --> N[Coordinator finalises the list]
  M --> O[Coordinator arranges a replacement]
  O --> N
  N --> P[List shown on the event]
```

### 4.1 Send an invitation

1. The coordinator filters calendar events by date, then selects one, several or a whole repeat series. Only confirmed MWA Programs events can be selected.
2. For each event they may set how many reciters are needed, in total or by recitation (for example 1 Marsiya, 2 Noha).
3. They may set an earlier closing time for an event, as a number of days before it (always 12 noon).
4. They copy the link or share it to WhatsApp.

### 4.2 Submit an EOI

1. The reciter types their whole mobile. If it has never been verified, they enter a code sent by SMS. Until then the page says nothing about the number, not even whether MWA knows it.
2. If more than one person has the number, the form stops politely and names nobody. The number goes to the Community Database review list for the office.
3. If there is no verified email, they add one with an emailed code, or tick **I don't have an email**. An email MWA already holds is shown partly hidden.
4. The reciter selects events, then one or more recitations **for each event**. "Copy to all selected events" saves repeating the same choices.
5. Recitations: Soz, Salam, Marsiya, Noha, Manqabat, Naat, Quran Recitation, Hadis-e-Kisa, Dua e Kumail, Dua e Tawassul, Dua e Nudba, Other. "Other" needs a short description.
6. The thank-you page says: *"We'll contact you if you're selected. If you don't hear from us before the event, you haven't been selected this time."*

Submitting again for the same event updates a pending EOI instead of adding a second one. If that event is already decided, the decision stays and the coordinator sees the new choices. The reciter always gets the same thank-you page, so the form never reveals someone's status.

### 4.3 Approve and confirm

1. The coordinator approves or rejects, singly or in bulk. They choose which offered recitations are approved.
2. Approvals made close together are combined into one SMS and one email.
3. The link opens a page listing the approved events, with **Going** and **Not going** for each. An answer counts only when a button is tapped, so link previews and email scanners cannot answer by accident.
4. The reciter can change their answer until the event starts. The coordinator is told about every drop-out.

### 4.4 Finalise

1. The coordinator reviews who is going, puts them in order and selects **Finalise list**.
2. Names and recitations are written to the event's existing Reciters list. Mobile numbers are not copied, and reciters already entered there by hand are kept.
3. If someone drops out later, the event shows them as *Not going* and the coordinator is asked to finalise again.
4. The list is visible to officers with events access. It is not public.

The coordinator can add a reciter manually at any time, even after closing, and mark them *Going* after a phone call.

## 5. Statuses

| Status | Meaning | Reciter told? |
|---|---|---|
| EOI pending | Waiting for the coordinator | Thank-you page; email if on record |
| Approved, awaiting reply | Approved, no answer yet | SMS and email |
| Going | Reciter confirmed | On-screen confirmation |
| Not going | Reciter declined | On-screen confirmation |
| Rejected | Not selected | **No message** |
| Withdrawn | Reciter asked the coordinator to remove a pending EOI | No message |
| Event cancelled | The event will not take place | SMS and email if they were pending, awaiting reply or going |

A rejection can be reversed by approving the EOI, which then sends the normal approval message.

## 6. Timeline for each event

Example: a programme on Friday evening.

| When | What happens |
|---|---|
| Any time | Invitation shared. The coordinator can approve EOIs as they arrive. |
| Wednesday, 12 noon | EOIs close. Coordinator reminded to **finalise the reciters**, with numbers pending, approved and going, and any shortage. |
| Thursday, 9 am | One SMS to approved reciters who have not replied. |
| Thursday, 12 noon | Coordinator reminded to **check the final list**: who is going, who has not replied, and what is short. |
| Thursday, 5 pm | SMS reminder to reciters who are going, with time and venue. |

- Each event closes separately. A month-long form stays open for its later events.
- Coordinator reminders are sent even if nobody has responded.
- **Late call:** if an invitation is sent after the normal closing time, or less than 24 hours before it, the event stays open until 12 noon the day before. The form marks it "Urgent: closes soon", and the two coordinator reminders become one at noon. After that, reciters are added manually.

## 7. When an event changes

| Change in the calendar | Result |
|---|---|
| Cancelled | Everyone pending, awaiting reply or going is told. EOIs become *Event cancelled*. |
| Date or time changed | The same people are told. Approved and going reciters are asked to confirm again. Closing time and reminders move. |
| Venue changed | The same people are told. No new confirmation is needed. |
| Two events merged | EOIs move to the event that is kept. Duplicates for one person are combined. |

**Postponed events:** if the new date is known, change the event's date and the date-change rule applies. If it isn't, cancel the event; the coordinator sends a new invitation once a new date is in the calendar.

People who were rejected, withdrew or said Not going are not told. A "time changed" message could make a rejected reciter think they had been selected.

## 8. Messages

The Super Admin can change this table in the Admin Console: Tools & Automation, Notification Settings, Speakers & Reciters. These are the original choices (#490).

| Message | Email | SMS if they have an email | SMS if they have no email |
|---|---|---|---|
| Offer to recite received | Yes | No | Yes |
| Please confirm | Yes | Late only | Yes |
| Not replied yet, day before | Yes | Yes | Yes |
| Reminder, day before | Yes | No | Yes |
| New date or time | Yes | Late only | Yes |
| New venue | Yes | Late only | Yes |
| Cancelled | Yes | Yes | Yes |
| Rejected | – | – | – |
| Coordinators: someone drops out | Yes | Late only | – |
| Coordinators: final list, and reciters still needed | Yes | Day before only, when short | – |

**Late only** means the event starts within 24 hours.

**Email carries the details; an SMS is a short alert.** While SMS is off, only the Email column is in use. A calendar change is announced only after it has stayed the same for 15 minutes, or within about 5 minutes if the event is within 24 hours, so a quick correction does not send a wrong message.

Example approval SMS:

> MWA: Ali, please confirm reciting at Majlis, Fri 15 Jan 7:30pm: [link]

Every SMS is one credit: at most 160 plain characters. Several programmes become a count, never a list, and a longer message is refused.

The table flags anyone with no email or a failed SMS, so the coordinator can call them.

## 9. Coordinator screen

- **By event:** each event with its reciters, statuses, numbers needed and shortage.
- **By reciter:** each person with all their events and statuses.
- **Filters:** event, date, reciter, recitation and status.
- **Actions:** approve, reject, add manually, record a phone reply, finalise, and export. The PDF lists selected reciters without mobiles, so it can be shared; the Excel sheet has everyone, with mobiles, for the coordinator only.
- **Helpful warnings:** the same person approved for overlapping events, and how often and how recently each person has recited, so opportunities are shared fairly.
- **Standby:** when someone drops out, show others who offered the same recitation for that event.

## 10. Links with other modules

| Module | Link |
|---|---|
| Events & Bookings | Source of events; shows the final list; changes, cancellations and merges update EOIs |
| Community Database | Mobile lookup; new people recorded; Reciter tag. A new person who looks like an existing one goes to the review queue. |
| My MWA | Signed-in people skip the mobile step. They see approved events, answer Going or Not going, and see past recitations. Pending and rejected EOIs are not shown, so nobody finds a rejection there. |
| Notification Settings | Switches and timing for each message; delivery results |
| Audit log | Who approved, rejected, finalised or changed what |
| Khadim and guides | Tell people how to offer to recite, and explain the screens to officers |

## 11. Technical outline

- **Reuse:** the Niaz EOI pattern (transactions, revision checks, message queue and event-change trigger), booking mobile verification, and the event's `reciters` list.
- **Mobile lookup:** a server check of the exact number against the existing contact index. Requests are rate limited and app-checked, and numbers are never placed in web addresses or logs.
- **New records (server-only, no direct browser access):** invitations, one EOI per person per event, message queue and SMS delivery results.
- **SMS service:** one shared service for all modules, with a switch for each module, a monthly spending limit with an alert, protection against duplicate sending, and delivery status. The DataFlows key is entered by the owner into secure secret storage, never into code, chat or documents.
- **Going link:** a long random code, stored only in scrambled form, that stops working when the event starts.
- **Permissions:** shared module list, database rules, server checks and screens must agree. Editing an event's reciters is currently open to any admin; decide whether finalised lists should be limited to the coordinator.

### Known risk accepted by the owner

Someone who knows another person's already verified mobile could submit an EOI for them. Coordinator approval limits this, and approval messages go only to the contact already on record. The form cannot change an existing person's name or mobile. It can add a missing email only after a mobile code, an email code and the right name.

## 12. Build stages

| Stage | Delivers | Depends on |
|---|---|---|
| 1. Core (#453) | Invitations, form, coordinator table, approval, Going link by email, final list on the event | This brief approved |
| 2. SMS (#454) | Shared SMS service, used first by this module | DataFlows account details and sender name |
| 3. Timeline and changes (#456) | Closing times, late call, reminders, event changes and merges | Stage 1; SMS for full effect |
| 4. Integration (#455) | My MWA, Reciter tag, fairness, standby, clash warnings, exports and guides | Stage 1 |

**Recommendation:** share the link with the community only after stages 1 to 3 are live. Until SMS works, approved reciters with no email would hear nothing and think they were not selected.

### Main acceptance tests

- [ ] A known mobile is found only when complete, and no name is shown.
- [ ] An unverified mobile cannot submit without the one-time code; the next visit needs only the mobile.
- [ ] Without a verified email, **I don't have an email** must be ticked at every visit.
- [ ] One submission for three events creates three EOIs, each with its own recitations.
- [ ] Approving sends one email, and an SMS when the choices in Notification Settings say so; rejecting sends nothing.
- [ ] A rejection cannot be discovered from the form or My MWA.
- [ ] Opening the Going link changes nothing until a button is tapped.
- [ ] Each event closes at its own time, and the late call works as described.
- [ ] Both coordinator reminders arrive with correct numbers.
- [ ] A changed time asks approved reciters to confirm again; a cancellation reaches the right people only.
- [ ] The final list shows on the event without mobile numbers, and is not public.
- [ ] Retries never send the same message twice, and SMS stops at the spending limit.

## 13. Still to confirm

**Assumptions to check.** These were filled in or suggested while designing. They stand unless the owner changes them.

1. Rejected, withdrawn and Not going reciters receive no event-change messages. The first request was to tell everyone regardless of status.
2. Approvals made within 15 minutes are combined into one message.
3. When SMS is on, messages about decisions and event changes are sent between 8 am and 9 pm, unless the event is within 24 hours. The email waits too, so both arrive together.
4. An EOI can still be approved after closing.

**Question for the owner** (needed for stage 2)

1. What monthly SMS limit should apply?

**Needed from DataFlows**

1. ~~API documentation, including delivery reports.~~ Public at docs.dataflows.com.au. "Delivered" there means the phone company accepted the SMS, not that it reached the phone.
2. Whether the sender name (for example "MWA") is on the ACMA SMS Sender ID Register. Unregistered names may show as "Unverified".
3. Final price per SMS, including long messages and Urdu script.

## 14. Next step

Build the stages in order from Epic #457, each on its own branch and pull request.
