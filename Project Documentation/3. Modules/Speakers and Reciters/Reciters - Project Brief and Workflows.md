# Reciters: Project Brief and Workflows

**Version:** 3, as built · **Updated:** 31 December 2026 · **Issues:** Epic #457, first brief #451, this update #469

## 1. Where things stand

**The module has been live since 27 December 2026, with SMS off.** Messages to reciters go by email for now. On 31 December, verified contacts, one-credit SMS and the message choices were added.

| Part | State |
|---|---|
| Invitations, form, approval, Going / Not going, final list | Live |
| Closing times, reminders and event changes | Live |
| My MWA, Reciter tag, fair sharing, standby and exports | Live |
| Guides for reciters and coordinators, in the Help Centre and Khadim | Live |
| Verified mobile and email before an offer | Live since 31 December |
| Email and SMS choices for each message, in the Admin Console | Live since 31 December |
| SMS | Built, but off. No SMS has ever been sent. The DataFlows key is not connected to the live site. |

**Not yet tried on the live site:** a real code, a real offer from start to finish, a real email to a reciter, and any SMS. Automated tests with sample data cover these steps. Share the link in WhatsApp groups only after a live test has worked (section 13).

## 2. Purpose

Reciters tell MWA which programmes they can recite at, and what they would recite, through one shared link. The reciter coordinator chooses, each chosen reciter answers Going or Not going, and the final list appears on the event.

An expression of interest is called an **EOI** below. All times are Sydney time.

**Out of scope for now:** speakers, payments to reciters, automatic approval, and sending by WhatsApp. The link is shared in WhatsApp groups by hand.

## 3. Decisions agreed with the owner

| Topic | Decision |
|---|---|
| Invitation | One link can cover one event, a month of events or more. |
| Choices | A reciter can choose several events and several recitations. An EOI is recorded for each event. |
| Mobile | Everyone needs their own mobile, verified once with a code. A number on more than one record is stopped until the office sorts it out. |
| Email | Verified once with a code, or the person ticks **I don't have an email**. The tick is asked for again at every visit. |
| New people | They verify their contacts and give their name, once. This creates a community record. |
| Who sees details | Coordinators see names and mobiles. The event's reciter list shows names only. |
| Rejections | No email or SMS is ever sent. |
| Wording | Reciters are never told approved, selected, accepted or rejected. They see "submitted", "please confirm if you can recite", or that places were not available. |
| Closing time | EOIs close two days before each event. The coordinator is reminded to finalise then, and to check the list the day before. |
| Late call | An event invited late stays open until 12 noon the day before. |
| Ladies' coordinator | Has a separate account with the same access. Both see all events and EOIs. |
| Postponed events | No Postponed status is added to the calendar. |
| SMS | A short alert of one credit at most, in plain English letters. Email carries the details. |
| SMS service | The owner's DataFlows account, through one service that other modules can use later. |

## 4. People and access

| Person | Can do |
|---|---|
| Reciter | Send EOIs, and answer Going or Not going by link or in My MWA. No account is needed. |
| Reciter coordinator and ladies' reciter coordinator (Speakers & Reciters access) | Create invitations, see all EOIs with mobiles, approve, reject, add people, record phone replies, finalise and export |
| Events officer (Events & Bookings access) | See the final list on an event, and edit it by hand |
| Super Admin | Everything, plus the SMS settings and the message choices |

- Each coordinator uses their own account, so the audit log shows who made each decision.
- Alerts go by email to every admin given Speakers & Reciters access by name, or to the Super Admin if there are none. To change who gets them, change that access in Admin Team.
- The owner reviewed who holds this access before both releases.

## 5. Main workflow

```mermaid
flowchart TD
  A[Coordinator picks events and shares one link] --> B[Reciter enters full mobile number]
  B --> C{Mobile and email already verified?}
  C -- Yes --> G[Chooses events and recitations]
  C -- No --> E[Mobile code, then email code or: I don't have an email]
  E --> F[New people give first and last name]
  F --> G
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

1. The reciter types their whole mobile. If it has never been verified, they enter a code sent to it. Until then, the page does not say whether MWA knows the number.
2. If more than one record has the number, the form stops politely and names nobody. The number goes to the Community Database review list for the office.
3. If there is no verified email, they verify one with an emailed code, or tick **I don't have an email**. An email MWA already holds is shown partly hidden. An email on someone else's record cannot be used.
4. Someone new gives their first and last name. Someone signed in to My MWA uses the contacts already verified there.
5. The reciter ticks events, then chooses one or more recitations **for each event**. **Copy to all selected events** saves repeating the same choices.
6. Recitations: Soz, Salam, Marsiya, Noha, Manqabat, Naat, Quran Recitation, Hadis-e-Kisa, Dua e Kumail, Dua e Tawassul, Dua e Nudba, Other. "Other" needs a short description.
7. The page says the offer **has been submitted**, and: *"We'll send you a message if a place is available. If you don't hear from us before the event, places were not available this time."*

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

Email carries the details. An SMS is a short alert, and goes only as this table says. While SMS is off, only the Email column is in use.

| Message | Email | SMS if they have an email | SMS if they have no email |
|---|---|---|---|
| Offer to recite received | Yes | No | Yes |
| Please confirm, with Going / Not going link | Yes | Late only | Yes |
| Not replied yet, day before | Yes | Yes | Yes |
| Reminder, day before | Yes | No | Yes |
| New date or time | Yes | Late only | Yes |
| New venue | Yes | Late only | Yes |
| Cancelled | Yes | Yes | Yes |
| Rejected | Never | Never | Never |
| Coordinators: someone drops out | Yes | Late only | – |
| Coordinators: final list, and reciters still needed | Yes | Day before only, when short | – |

- **Late only** means the event starts within 24 hours.
- **Changing it:** the Super Admin can change these choices in **Tools & Automation, Notification Settings, Speakers & Reciters**. Every change is recorded. Rejected is not on that screen, because no message exists for it.
- **Night time:** with SMS on, messages about decisions and event changes wait from 9 pm until 8 am, unless the event is within a day. The email waits too, so both arrive together. With SMS off, emails go at any hour.
- **Please call:** the coordinator's screen shows how the last message went, and says "please call" when it may not have reached the reciter. Anyone who ticked "I don't have an email" is marked **No email**. They hear nothing while SMS is off, so this call matters.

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
| Community Database | Mobile lookup, new people recorded, and a Reciter tag. Verified mobiles and emails are marked on the list. Shared numbers, and new people who look like existing ones, go to the review list. The tag shows only to officers who also have Speakers & Reciters access. |
| My MWA | A **Reciting** button lists programmes to confirm and past recitations. Pending and rejected EOIs are never shown. |
| Notification Settings | The email and SMS choices for each message, and the SMS settings. Only the Super Admin can change them. |
| Audit log | Who approved, rejected, finalised or changed what |
| Help Centre and Khadim | How to offer to recite, and the coordinators' guide |

## 12. SMS service

The settings are in **Tools & Automation, Notification Settings**. They hold the sender name, monthly limit, up to four coordinator mobiles, a switch for each module, this month's use, and a test SMS button.

- Nothing can be turned on until a sender name and a monthly limit are saved.
- Every SMS is one credit: at most 160 plain characters, with no Urdu script or emoji. The service refuses a longer one. Several programmes become a count, never a list.
- SMS stops at the monthly limit and emails continue. The Super Admin is emailed at 80% and at the limit. The limit counts SMS, not dollars.
- The same message is never sent twice. If it is unclear whether one went, it is not repeated and the coordinator is asked to call.
- Only Australian mobiles get SMS.
- "Accepted by the phone company" does not prove that a message reached the phone.

**Before SMS can be turned on:**

- [x] DataFlows account ready, and its key saved in secure storage by the owner
- [ ] Sender name registered (DataFlows, after 4 January 2027). Unregistered names may show as "Unverified".
- [ ] The website is given access to the key in Google Cloud (owner)
- [ ] Price for each SMS confirmed (DataFlows), and a monthly limit chosen (owner)
- [ ] A small release to connect the key (needs the owner's approval)
- [ ] One real test SMS, checking that the delivery status shows correctly (needs the owner's approval)

## 13. Live test before sharing the link

- [ ] Create a confirmed test event at least a week away, and an invitation for it.
- [ ] Open the link on a phone. Verify the mobile and email with the codes, and send an offer. An email says it was submitted.
- [ ] Approve it. An email asking to confirm arrives within about 20 minutes.
- [ ] Choose Going, then finalise the list. The name shows on the event without a mobile.
- [ ] Reject a second offer. No message arrives.
- [ ] Open the link again with the same mobile. No code is needed this time.
- [ ] Try a number that is new to MWA, and tick **I don't have an email**. The coordinator sees **No email**.

Reciter records cannot yet be cleared from the test-data page, so test offers stay in the module.

## 14. Privacy and security

- Reciter and SMS records can be read only through the server. The browser has no direct access.
- Mobile lookups need the whole number, are limited in number, and never return a name. Before the code is entered, they say nothing about the record.
- Codes expire and the number of attempts is limited.
- The confirm link holds a long random code, stored only in scrambled form. It stops taking answers for an event when that event starts.
- SMS records keep neither the number nor the words of a message.

**Risk accepted by the owner:** someone who knows another person's already verified mobile could send an EOI for them. The coordinator's approval limits this, and messages go only to that person's own contacts. The form cannot change an existing person's name or mobile. It can add a missing email only after a mobile code, an email code and the right name.

## 15. What changed from the first plan

| First plan | As built |
|---|---|
| A mobile in the Community Database needed no code | Every mobile is verified once with a code |
| Email optional | Verified, or "I don't have an email" ticked at every visit |
| A shared number was matched by full name | It is stopped until the office sorts it out |
| Long SMS listing every programme | One credit, with details by email |
| Reciters told "approved" or "not selected" | Gentler wording: submitted, please confirm, places were not available |
| Reminders by SMS only | By email, with SMS as the table in section 9 says |
| Coordinator alerts changed in Notification Settings | Who gets them follows Speakers & Reciters access in Admin Team. How they are sent is set in Notification Settings. |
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
| 5. Verified contacts, one-credit SMS, message choices | #490 | 495 | Live since 31 December, SMS off |
| Release and live test | #499 | – | Released 31 December, live test to do |
