# Reciters: Project Brief and Workflows

**Version:** 2, as built · **Updated:** 28 December 2026 · **Issues:** Epic #457, first brief #451, this update #469

## 1. Where things stand

**The module is live since 27 December 2026, with SMS off.** Messages to reciters go by email for now.

| Part | State |
|---|---|
| Invitations, form, approval, Going / Not going, final list | Live |
| Closing times, reminders and event changes | Live |
| My MWA, Reciter tag, fair sharing, standby and exports | Live |
| Guides for reciters and coordinators, in the Help Centre and Khadim | Live |
| SMS | Built, but off. The DataFlows key is not connected to the live site. |

**Not yet tried on the live site:** a real offer from start to finish, a real email to a reciter, and any SMS. Automated tests with sample data cover these steps. Share the link in WhatsApp groups only after a live test has worked (section 13).

## 2. Purpose

Reciters tell MWA which programmes they can recite at, and what they would recite, through one shared link. The reciter coordinator chooses, each chosen reciter answers Going or Not going, and the final list appears on the event.

An expression of interest is called an **EOI** below. All times are Sydney time.

**Out of scope for now:** speakers, payments to reciters, automatic approval, and sending by WhatsApp. The link is shared in WhatsApp groups by hand.

## 3. Decisions agreed with the owner

| Topic | Decision |
|---|---|
| Invitation | One link can cover one event, a month of events or more. |
| Choices | A reciter can choose several events and several recitations. An EOI is recorded for each event. |
| Identification | Search by mobile number only. A number already in the Community Database needs no code. |
| New people | They verify the mobile with a one-time code and give their name, once. |
| Who sees details | Coordinators see names and mobiles. The event's reciter list shows names only. |
| Rejections | No email or SMS is ever sent. |
| Wording | Reciters are never told approved, selected, accepted or rejected. They see "submitted", "please confirm if you can recite", or that places were not available. |
| Closing time | EOIs close two days before each event. The coordinator is reminded to finalise then, and to check the list the day before. |
| Late call | An event invited late stays open until 12 noon the day before. |
| Ladies' coordinator | Has a separate account with the same access. Both see all events and EOIs. |
| Postponed events | No Postponed status is added to the calendar. |
| SMS | Uses the owner's DataFlows account, through one service that other modules can use later. |

## 4. People and access

| Person | Can do |
|---|---|
| Reciter | Send EOIs, and answer Going or Not going by link or in My MWA. No account is needed. |
| Reciter coordinator and ladies' reciter coordinator (Speakers & Reciters access) | Create invitations, see all EOIs with mobiles, approve, reject, add people, record phone replies, finalise and export |
| Events officer (Events & Bookings access) | See the final list on an event, and edit it by hand |
| Super Admin | Everything, plus the SMS settings |

- Each coordinator uses their own account, so the audit log shows who made each decision.
- Alerts go by email to every admin given Speakers & Reciters access by name, or to the Super Admin if there are none. To change who gets them, change that access in Admin Team.
- The owner reviewed who holds this access before release.

## 5. Main workflow

```mermaid
flowchart TD
  A[Coordinator picks events and shares one link] --> B[Reciter enters full mobile number]
  B --> C{In Community Database?}
  C -- Yes --> D[Selects the number]
  C -- No --> E[One-time code, then first and last name]
  D --> G[Chooses events and recitations]
  E --> G
  G --> H[EOI pending. Reciter is told: submitted]
  H --> I{Coordinator decides}
  I -- Reject --> J[No message sent]
  I -- Approve --> K[Message: please confirm if you can recite]
  K -- Going --> L[Coordinator finalises the list]
  K -- Not going --> M[Coordinator alerted, arranges a replacement]
  M --> L
  L --> P[Names shown on the event]
```

### 5.1 Create an invitation

1. In **Speakers & Reciters**, the coordinator sets the dates, opens **Invitations** and gives the link a title. A message is optional.
2. They tick events, or a whole repeat series, up to 60. Only upcoming, confirmed MWA Programs events can be chosen.
3. They copy the link or share it to WhatsApp. A link can be closed and reopened at any time.
4. For each event they can set how many reciters are needed, in total or by recitation, and an earlier closing time of up to 30 days before.

### 5.2 Send an EOI

1. The reciter types their mobile. A match appears **only when the whole number is entered**, and never shows a name. Someone signed in to My MWA with a mobile on record skips this step.
2. If several people share the number, the form asks for the full name. The coordinator is asked to check anyone who cannot be matched.
3. The reciter ticks events, then chooses one or more recitations **for each event**. **Copy to all selected events** saves repeating the same choices.
4. Recitations: Soz, Salam, Marsiya, Noha, Manqabat, Naat, Quran Recitation, Hadis-e-Kisa, Dua e Kumail, Dua e Tawassul, Dua e Nudba, Other. "Other" needs a short description.
5. The page says the offer **has been submitted**, and: *"We'll send you a message if a place is available. If you don't hear from us before the event, places were not available this time."*

Sending again for the same event updates a pending EOI. If it is already decided, the decision stays and only the coordinator sees the new choices. The reciter always sees the same page, so the form never reveals a decision.

### 5.3 Approve and confirm

1. The coordinator approves everything offered, approves only some recitations, rejects, or marks an EOI as withdrawn. Several can be decided at once.
2. Decisions made close together go out as one message, usually within 20 minutes. Until it goes, the coordinator can still change an approval to a rejection.
3. The message asks the reciter to confirm. Its link lists their programmes, with **Going** and **Not going** for each. Opening the link saves nothing until a button is pressed.
4. The reciter can change their answer until the event starts. Coordinators are emailed about drop-outs.
5. A reciter who has been asked to confirm can no longer be rejected on screen. The coordinator calls them and records **Not going**.

### 5.4 Finalise

1. The coordinator puts those who are going in order and presses **Finalise list**.
2. Names and recitations appear on the event. Mobiles are not copied, and names typed there by hand are kept.
3. If someone drops out later, the event shows them as *Not going* and the coordinator is asked to finalise again.
4. The list is for officers. It is not public.

The coordinator can add a reciter by hand until the event starts, even after EOIs close, and mark them *Going* after a phone call.

## 6. Statuses

| Coordinator sees | Meaning | What the reciter is told |
|---|---|---|
| EOI pending | Waiting for a decision | The offer was submitted |
| Approved, awaiting reply | Chosen, no answer yet | Please confirm if you can recite |
| Going | Reciter confirmed | Shown on screen, then a reminder the day before |
| Not going | Reciter cannot come | Shown on screen |
| Rejected | Not chosen | **Nothing** |
| Withdrawn | Reciter asked to be removed | Nothing |
| Event cancelled | The event will not take place | The programme is cancelled, if they were pending, awaiting reply or going |

A rejected, withdrawn or cancelled EOI can still be approved later if the event is going ahead. The reciter then gets the normal request to confirm.

## 7. Timeline for each event

Example: a programme on Friday evening.

| When | What happens |
|---|---|
| Any time | The link is shared. The coordinator can approve EOIs as they arrive. |
| Wednesday, 12 noon | EOIs close. Coordinators are reminded to **finalise the reciters**, with who is going, who has not replied, who is pending, and what is still needed. |
| Thursday, 9 am | Reciters who have not replied are reminded. |
| Thursday, 12 noon | Coordinators are reminded to **check the final list**, with the same details. |
| Thursday, 5 pm | Reciters who are going are reminded of the time and venue. |

- Each event closes separately, so a month-long form stays open for its later events.
- Coordinator reminders are sent for any event with an invitation or a reciter, even if nobody has responded.
- **Late call:** an event invited less than 24 hours before its closing time, or after it, stays open until 12 noon the day before. The form marks it "Urgent: closes soon", and coordinators get one reminder instead of two. After that, reciters are added by hand.
- A reminder that is hours late, for example after a fault, is dropped rather than sent at the wrong time.

## 8. When an event changes in the calendar

| Change | Result |
|---|---|
| Cancelled or deleted | Everyone pending, awaiting reply or going is told. EOIs become *Event cancelled*. |
| Date or time changed | The same people are told. Those awaiting reply or going are asked to confirm again. Closing time and reminders move. |
| Venue changed | The same people are told. Their answer stays. |
| Two events merged | EOIs move to the event that is kept, and duplicates for one person are combined. Links already sent still work. |
| Set back to waiting for approval | Everything pauses and nobody is told. |

- People who were rejected, withdrew or said Not going are not told. A "time changed" message could suggest they had been chosen.
- A change is announced only after it has stayed the same for 15 minutes, so a quick correction sends nothing. If the event is within 24 hours, it is announced in about 5 minutes.
- **Postponed events:** if the new date is known, change the date. If not, cancel the event and send a new invitation later.
- Replacing events with a new series deletes the old ones, so their reciters are told they are cancelled.

## 9. Messages

| Message | Now, with SMS off | When SMS is on |
|---|---|---|
| Offer submitted | Email | Email |
| Please confirm, with Going / Not going link | Email | SMS and email |
| New date, time or venue, or cancelled | Email | SMS and email |
| Reminder to reply | Email | SMS; email only if the SMS fails |
| Reminder to those going | Email | SMS; email only if the SMS fails |
| Rejected | Nothing | Nothing |
| Coordinator: finalise, and check the list | Email | Email, plus SMS if reciters are short |
| Coordinator: a reciter drops out | Email | Email, plus SMS within 48 hours of the event |

- **Night time:** with SMS on, messages about decisions and event changes wait from 9 pm until 8 am, unless the event is within a day. The email waits too, so both arrive together. With SMS off, emails go at any hour.
- **Please call:** the coordinator's screen shows how the last message went, and says "please call" when it may not have reached the reciter. A reciter with no email on record hears nothing while SMS is off, so this call matters.

Example SMS:

> MWA: Ali, please confirm reciting at Majlis, Fri 15 Jan 7:30pm: [link]

## 10. Coordinator screen

- **By event:** each event with its reciters, numbers needed and what is still needed.
- **By reciter:** each person with everything they have offered.
- **Invitations:** create, copy, share, close and reopen links.
- **Filters:** dates, event, status, recitation, and name or mobile.
- **Fair sharing:** how often each person recited in the last 12 months, and when last.
- **Same time as:** a warning when the person is already approved for another event at that time.
- **Standby:** when someone drops out, the screen shows who else offered the same recitation.
- **PDF:** approved reciters only, without mobiles, so it can be shared.
- **Excel:** everyone on the screen, with mobiles and statuses. Keep it private.

## 11. Links with other modules

| Module | Link |
|---|---|
| Events & Bookings | Source of the events. Shows the final list. Changes, cancellations and merges update EOIs. |
| Community Database | Mobile lookup, new people recorded, and a Reciter tag. A new person who looks like an existing one goes to the review queue. The tag shows only to officers who also have Speakers & Reciters access. |
| My MWA | A **Reciting** button lists programmes to confirm and past recitations. Pending and rejected EOIs are never shown. |
| Notification Settings | The SMS settings, for the Super Admin only |
| Audit log | Who approved, rejected, finalised or changed what |
| Help Centre and Khadim | How to offer to recite, and the coordinators' guide |

## 12. SMS service

The settings are in **Tools & Automation, Notification Settings**. They hold the sender name, monthly limit, up to four coordinator mobiles, a switch for each module, this month's use, and a test SMS button.

- Nothing can be turned on until a sender name and a monthly limit are saved.
- SMS stops at the monthly limit and emails continue. The Super Admin is emailed at 80% and at the limit. The limit counts SMS, not dollars, and a long message counts as two or more.
- The same message is never sent twice. If it is unclear whether one went, it is not repeated and the coordinator is asked to call.
- Only Australian mobiles get SMS.
- "Accepted by the phone company" does not prove that a message reached the phone.

**Before SMS can be turned on:**

- [x] DataFlows account ready, and its key saved in secure storage by the owner
- [ ] The website is given access to the key in Google Cloud (owner)
- [ ] Final price confirmed, including long messages and Urdu script (DataFlows)
- [ ] Sender name registered on the ACMA SMS Sender ID Register (DataFlows). Unregistered names may show as "Unverified".
- [ ] Monthly limit chosen (owner)
- [ ] A small release to connect the key (needs the owner's approval)
- [ ] One real test SMS, checking that the delivery status shows correctly (needs the owner's approval)

## 13. Live test before sharing the link

- [ ] Create a confirmed test event at least a week away, and an invitation for it.
- [ ] Open the link on a phone, find a known mobile, and send an offer. An email says it was submitted.
- [ ] Approve it. An email asking to confirm arrives within about 20 minutes.
- [ ] Choose Going, then finalise the list. The name shows on the event without a mobile.
- [ ] Reject a second offer. No message arrives.
- [ ] Try a number that is new to MWA. It needs the one-time code.

Reciter records cannot yet be cleared from the test-data page, so test offers stay in the module.

## 14. Privacy and security

- Reciter and SMS records can be read only through the server. The browser has no direct access.
- Mobile lookups need the whole number, are limited in number, and never return a name.
- The confirm link holds a long random code, stored only in scrambled form. It stops taking answers for an event when that event starts.
- SMS records keep neither the number nor the words of a message.

**Risk accepted by the owner:** someone who knows another person's mobile could send an EOI for them. The coordinator's approval limits this, and messages go only to the contact already on record. The form cannot change an existing person's name, email or mobile.

## 15. What changed from the first plan

| First plan | As built |
|---|---|
| Reciters told "approved" or "not selected" | Gentler wording: submitted, please confirm, places were not available |
| Reminders by SMS only | By email while SMS is off |
| Coordinator alerts changed in Notification Settings | They follow Speakers & Reciters access in Admin Team |
| Messages combined after 15 minutes | The same, but allow up to about 20 minutes for sending |
| The first request was to tell everyone about event changes, whatever their status | Rejected, withdrawn and Not going reciters are not told |

## 16. Still open

1. The live test in section 13.
2. The SMS steps in section 12.
3. Clearing test reciter records from the test-data page (not built).
4. Officers with Events & Bookings access can edit an event's reciter list by hand. Decide whether finalised lists should be limited to the coordinators.

## 17. Build record

| Stage | Issue | Pull request | State |
|---|---|---|---|
| First brief | #451 | 452 | Merged |
| 1. Invitations, form, approval, final list | #453 | 461 | Live |
| 2. SMS service and gentler wording | #454 | 465 | Live, SMS off |
| 3. Closing times, reminders, event changes | #456 | 462 | Live |
| 4. My MWA, tag, fair sharing, exports, guides | #455 | 464 | Live |
