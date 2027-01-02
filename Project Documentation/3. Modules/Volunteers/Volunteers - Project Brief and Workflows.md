# Volunteers: Project Brief and Workflows

**Version:** 2, as built · **Updated:** 31 December 2026 · **Issues:** Epic #457, first brief #471, this update #469

## Summary

The Volunteer Module replaces WhatsApp job polls with one shared link per volunteer call. People pick a job and are on the list straight away, with no approval step.

- **Every call has a purpose.** It is linked to calendar events, or to a specific activity such as cleaning the shed or gardening.
- **Ladies and gents have separate calls.** Each is labelled, and its link is shared in its own WhatsApp group.
- **A Volunteer Lead runs the call.** The Lead does not need to be on the Executive Committee (EC) or have an admin account.
- **Open calls also appear in My MWA**, for people who miss the WhatsApp message.

## Where things stand

**The module has been live since 31 December 2026, with SMS off.** Messages go by email for now.

| Part | State |
| --- | --- |
| Calls, jobs, sign-up, dropping out, under-18s, Volunteer Leads, names on the event | Live |
| Reminders, short-job alerts, event changes, open calls in My MWA | Live |
| Verified mobile and email before a sign-up | Live |
| Email and SMS choices for each message, in the Admin Console | Live |
| SMS | Built, but off. No SMS has ever been sent. |
| Stage 3: history, Volunteer tag, PDF and Excel lists, guides | Not built. Needs the owner's approval. |

**Not yet tried on the live site:** a real code, a real sign-up, the emails, and the signed-in screens. Automated tests with sample data cover these steps. Share a link in WhatsApp groups only after the live test below has worked.

## What changes from today

| Step | WhatsApp polls today | Volunteer Module |
| --- | --- | --- |
| Asking for help | A poll with a list of jobs | A call with jobs, times and numbers needed, shared as one link |
| Signing up | Vote in the poll | Enter a mobile, tick jobs, done. The first time also needs a code. |
| Enough people? | Someone counts the votes | Each job shows how many are needed and how many have signed up |
| Dropping out | Change the vote or send a message | Press **Can't make it**; the numbers update and the Lead is told |
| Reminders | Sent by hand | Sent automatically the day before |
| Event record | Names typed in by hand | Names and jobs appear on the event |

The module reuses much of what was built for reciters: contact checks, event links, mobile lookup, reminders, event-change messages and My MWA. The main differences are instant sign-up, jobs with numbers needed, ladies' and gents' calls, activity calls with no calendar event, and Leads from outside the EC.

## People and access

Once appointed, a Volunteer Lead creates and runs calls without the EC, and sees only their own calls.

| Person | Can do |
| --- | --- |
| Volunteer | Sign up, change jobs or drop out, by private link or in My MWA. No account needed. |
| Volunteer Lead (EC or not) | Create calls, share links, see names and mobiles for their own calls, add or remove people, close the call |
| Volunteer Coordinator (Volunteer Administration access) | Everything a Lead can do, on all calls. Appoints and removes Leads, as can the Super Admin. |
| Events officer | See the volunteer names and jobs on an event |
| Super Admin | Everything, plus the SMS settings and the message choices |

- A Lead needs a My MWA account before they can be appointed. The Coordinator finds them by their full mobile number.
- A Lead signs in through My MWA and sees a **Volunteer calls** area. They get no access to the admin console, the Community Database or other modules.
- A call can have more than one Lead, so someone can cover. Ladies' and gents' calls can have different Leads.
- Removing a Lead ends their access at once. Their calls pass to the Coordinator.
- The audit log records who created, changed or closed a call, and who added or removed a volunteer.

## How a volunteer call works

```mermaid
flowchart LR
  A[Event or activity] --> B[Ladies' call]
  A --> C[Gents' call]
  B --> D[Link in ladies' group]
  C --> E[Link in gents' group]
  D --> F[Mobile verified. Email verified, or: I don't have an email]
  E --> F
  F --> G[Picks jobs: signed up at once, no approval]
  G --> H[Names and jobs shown on the event]
```

### Create the call

1. The Lead chooses the type: **Event** or **Activity**.
   - **Event:** pick up to 12 upcoming, confirmed MWA Programs events. Date, time and venue come from the calendar.
   - **Activity:** enter a title, date, time, place and what to bring.
2. They label the call **Ladies** or **Gents**. If both are needed, the call can be copied to make the second one, with its own link and jobs. The label cannot change once people have signed up.
3. They add jobs. Each has a name, the number of people needed, and optionally its own start and finish time and a short note. Every job is for 18 or over unless the Lead opens it to under-18s.
4. They set a closing time, or leave it open until the start.
5. They share the link in the ladies' or gents' WhatsApp group. The call also appears in My MWA with its label.

Example jobs for an event: setting up, parking, serving Niaz, kitchen, cleaning up. Jobs looking after children are not offered through volunteer calls; MWA arranges those separately with people already checked. The page reminds the Lead of this.

### Sign up

1. The volunteer opens the link and enters their own mobile. It is verified once with a code; next time the number is enough. A number on more than one record stops the form, and goes to the office to sort out (#490).
2. They verify an email once, or tick **I don't have an email**, which is asked for again at every visit. Someone new gives their name. Everyone chooses "18 or over" or "Under 18". A mobile already registered to an adult is not asked again.
3. They tick one or more jobs. The page shows how many are needed and signed up, lists short jobs first, and warns if two chosen jobs overlap.
4. The page says they are signed up, and a confirmation goes to the contact on record. They can now see who else has signed up for that call.

### Run the call

The Lead sees each job with its names, who is under 18, and whether it has enough people. They can add someone who replied by phone or WhatsApp, move a person to another job, change the number needed, or share the link again for jobs still short.

They can close a call and open it again. A cancelled call cannot be reopened, but it can be copied to make a new one.

## Rules

The number needed is a guide, not a limit. Nobody is turned away, and there is no standby list. These rules are agreed with the owner.

- **Job with enough people:** it stays open and shows, for example, "5 signed up, 4 needed". The Lead can ask people to move to a job that is short.
- **Ladies or Gents label:** shown clearly at the top of the call. Nobody is asked their gender or blocked; the Lead can remove a mistaken sign-up.
- **Names:** people who have signed up see first names and last initials for that call, never mobiles. Everyone else sees numbers only.
- **Dropping out:** allowed until the job starts, only through the private link or My MWA. The Lead is told straight away. Typing a mobile number into the public form never shows or cancels a sign-up.
- **Removing someone:** the Lead can remove a mistaken or duplicate sign-up, and chooses each time whether to tell the person.
- **Event date or time changed:** everyone signed up is told and asked whether they can still come. They stay on the list and still count, marked **not confirmed**, until they answer with **I can still come** or **Can't make it**. The Lead can also record a phone answer. A new place or finish time is told without a question.
- **Quick corrections:** a change is announced only after it has stayed the same for 15 minutes. If the start is within 24 hours, messages go within about 5 minutes.
- **Reminders:** volunteers at 5 pm the day before. The Lead hears at 9 am which jobs are short two days before, and again the day before.
- **Event or activity cancelled:** everyone signed up is told.
- **Two events merged:** sign-ups move to the event that is kept.

### Under-18s

Under-18s can volunteer for jobs the Lead has opened to them, using their own mobile. All of this is agreed with the owner.

- **Own mobile:** the mobile number identifies the person. A number registered to an adult cannot be used to sign up a child.
- **No mobile of their own:** the child does not sign up. They come along with a parent who has signed up and stays with them.
- **Parent or guardian:** their name and mobile are required, and the mobile must be different from the young person's. Their email is optional.
- **Confirmation:** goes to both the young person and the parent. Either can drop out using the link in it, and the Lead is told.
- **Later messages:** reminders and changes go to the young person only.
- **No email:** while SMS is off, or when an SMS could not be sent, the Lead's list says **please call** for a young person or parent with no email.
- **Lead's list:** shows the full name, marked **Under 18**, with the parent's contact beside it.
- **Other volunteers:** see "Young volunteer" instead of a name.
- **Jobs:** every job is for 18 or over unless the Lead opens it. Under-18s see the other jobs but cannot choose them.
- **Age record:** no date of birth is stored. "18 or over" is remembered, and under-18s are asked on every call.

### Known risks

- **Signing up someone else.** A person who knows another's already verified mobile could sign them up. With no approval step, the safeguards are the confirmation message and the Lead's power to remove people.
- **Wrong age choice.** The module relies on people answering honestly. A Lead who knows better can correct it.

## Messages and links to other modules

Email carries the details. An SMS is a short alert of one credit: at most 160 plain characters, with no Urdu script or emoji. While SMS is off, only the Email column is in use, and a volunteer with no email gets no messages. The Lead's screen then marks them **please call**.

| Message | Sent to | When | Email | SMS if they have an email | SMS if they have no email |
| --- | --- | --- | --- | --- | --- |
| Signed up, with a private link to change or drop out | Volunteer | Straight away | Yes | No | Yes |
| Their child has signed up | Parent or guardian | Straight away | Yes | No | Yes |
| Jobs changed by the Lead | Volunteer | If the Lead chooses to tell them | Yes | No | Yes |
| Taken off the list | Volunteer | If the Lead chooses to tell them | Yes | No | Yes |
| Reminder, with job, time, place and what to bring | Volunteer | 5 pm the day before | Yes | Late only | Yes |
| New date or time | Volunteer | Soon after the change | Yes | Late only | Yes |
| New venue or finish time | Volunteer | Soon after the change | Yes | Late only | Yes |
| Cancelled | Volunteer | Soon after the change | Yes | Yes | Yes |
| Someone drops out | Leads | When it happens | Yes | Late only | – |
| Jobs still short | Leads | 9 am two days before, and the day before | Yes | Day before only | – |
| Event changed or cancelled | Leads | Soon after the change | Yes | Late only | – |

- **Late only** means it starts within 24 hours. The reminder goes at 5 pm the day before, so "Late only" sends an SMS only when the start is by 5 pm.
- **Changing it:** the Super Admin can change these choices in **Tools & Automation, Notification Settings, Volunteers**. Every change is recorded.
- **No Lead with an email:** the Coordinators get the Leads' emails instead.
- **Night time:** with SMS on, messages that include an SMS wait from 9 pm until 8 am, unless the start is within a day.

| Module | Link |
| --- | --- |
| Events & Bookings | Supplies the events. Names and jobs from both calls fill the event's existing Volunteers list, marked Ladies or Gents, without mobiles; names typed by hand are kept. |
| Community Database | Finds people by mobile and records new adults. Under-18s stay in this module only. Shared numbers go to the review list. A Volunteer tag is planned for stage 3. |
| My MWA | Lists open calls with their label. Volunteers see and change their upcoming jobs. Leads run their calls. Past jobs are planned for stage 3. |
| Expenses | No link at first. Signing up does not give anyone the right to claim expenses. |
| Notification Settings | The email and SMS choices, and the switch for volunteers' SMS, which is off |
| Help Centre and Khadim | Guides for volunteers and Leads are planned for stage 3 |

Mobiles are visible only to the call's Leads, Coordinators and the Super Admin. Calls are not listed on the public website.

## Scope and stages

1. **Calls and sign-up (live):** event and activity calls, Ladies and Gents labels, copying a call, jobs and numbers, the age choice and under-18 handling, instant sign-up, dropping out, Lead access, names on the event.
2. **Reminders and changes (live):** day-before reminders, alerts for short jobs, event changes, cancellations and merges, open calls listed in My MWA.
3. **History and reuse (not built):** My MWA history, Volunteer tag, PDF and Excel lists, guides.

**Later, if wanted:** a Lead writing to everyone on a call, calls that repeat automatically, ticking who attended, thank-you messages, hours and certificates.

**Out of scope:** jobs looking after children, automatic posting to WhatsApp, payments, and a general register of skills or availability.

## Decisions agreed

Numbers 1 to 8 were agreed with the owner on 28 December 2026, and 9 to 13 on 31 December.

| # | Topic | Decision |
| --- | --- | --- |
| 1 | What a Lead can do | Create and run calls alone, once appointed |
| 2 | Who appoints Leads | A Volunteer Coordinator or the Super Admin |
| 3 | Job with enough people | Keep accepting people; the number is a guide |
| 4 | Who sees names | Only people who have signed up for that call; others see numbers |
| 5 | Ladies and gents | Separate, labelled calls, each link shared in its own group |
| 6 | Under-18s | Can sign up for jobs the Lead opens to them, with a parent or guardian's name and mobile. Details are under Rules. |
| 7 | Jobs looking after children | Kept out of volunteer calls |
| 8 | Where calls appear | By link and in My MWA, not on the public website |
| 9 | Mobile | Everyone needs their own verified mobile, under-18s included. Shared numbers are sorted out by the office first. |
| 10 | Email | Verified, or **I don't have an email** ticked at every visit |
| 11 | SMS | Short alerts of one credit. Details and personal information go by email. |
| 12 | Not confirmed after a change | They still count as signed up, with the number shown beside it |
| 13 | Writing to everyone on a call | Left out for now. Leads can see mobiles and can call. |

## Live test before sharing a link

- [ ] Create a confirmed test event at least three days away, and a call for it with one or two jobs.
- [ ] Open the link on a phone. Verify the mobile and email with the codes, and sign up.
- [ ] The confirmation email arrives. Drop out with its link, and the Lead is told.
- [ ] A Lead from outside the EC signs in to My MWA and sees only their own call.
- [ ] Sign up again and move the event. An email asks if they can still come.
- [ ] Cancel the event. The cancellation email arrives.
- [ ] Remove the test records. An event with a volunteer call cannot be cleared from the test-data page.

## Still open

1. The live test above.
2. Turning SMS on: sender name registered with DataFlows after 4 January 2027, access to the key, a monthly limit, a small release and one real test SMS. Each needs the owner's approval.
3. Stage 3, which needs its own issue and approval.

## Build record

| Stage | Issue | Pull request | State |
| --- | --- | --- | --- |
| First brief | #471 | 472 | Merged |
| 1. Calls and sign-up | #473 | 474 | Live |
| 2. Reminders, changes and open calls | #482 | 485 | Live |
| Verified contacts, one-credit SMS, message choices | #490 | 495 | Live, SMS off |
| Release and live test | #499 | – | Released 31 December, live test to do |
