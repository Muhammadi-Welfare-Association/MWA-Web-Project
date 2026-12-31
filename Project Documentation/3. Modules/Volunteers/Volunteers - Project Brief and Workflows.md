# Volunteers: Project Brief and Workflows

**Version:** 1, agreed · **Updated:** 31 December 2026 · **Issues:** #471 (brief), #473 (stage 1), #482 (stage 2)

## Summary

The Volunteer Module replaces WhatsApp job polls with one shared link per volunteer call. People pick a job and are on the list straight away, with no approval step.

- **Every call has a purpose.** It is linked to calendar events, or to a specific activity such as cleaning the shed or gardening.
- **Ladies and gents have separate calls.** Each is labelled, and its link is shared in its own WhatsApp group.
- **A Volunteer Lead runs the call.** The Lead does not need to be on the Executive Committee (EC) or have an admin account.
- **Open calls also appear in My MWA**, for people who miss the WhatsApp message.

Stage 1 is built and merged, and stage 2 is built and waiting for review. Nothing is live yet. Stage 3 is a suggestion until building is approved.

## What changes from today

| Step | WhatsApp polls today | Volunteer Module |
| --- | --- | --- |
| Asking for help | A poll with a list of jobs | A call with jobs, times and numbers needed, shared as one link |
| Signing up | Vote in the poll | Enter a mobile, tick jobs, done |
| Enough people? | Someone counts the votes | Each job shows how many are needed and how many have signed up |
| Dropping out | Change the vote or send a message | Press **Can't make it**; the numbers update and the Lead is told |
| Reminders | Sent by hand | Sent automatically the day before |
| Event record | Names typed in by hand | Names and jobs appear on the event |

The module can reuse much of what was built for reciters: event links, mobile lookup, reminders, event-change messages, My MWA and exports. The main differences are instant sign-up, jobs with numbers needed, ladies' and gents' calls, activity calls with no calendar event, and Leads from outside the EC.

## People and access

Once appointed, a Volunteer Lead creates and runs calls without the EC, and sees only their own calls.

| Person | Can do |
| --- | --- |
| Volunteer | Sign up, change jobs or drop out, by private link or in My MWA. No account needed. |
| Volunteer Lead (EC or not) | Create calls, share links, see names and mobiles for their own calls, add or remove people, close the call |
| Volunteer Coordinator (Volunteer Administration access) | Everything a Lead can do, on all calls. Appoints and removes Leads, as can the Super Admin. |
| Events officer | See the volunteer names and jobs on an event |
| Super Admin | Everything |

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
  D --> F[Signed up at once, no approval]
  E --> F
```

### Create the call

1. The Lead chooses the type: **Event** or **Activity**.
   - **Event:** pick one or more calendar events. Date, time and venue come from the calendar.
   - **Activity:** enter a title, date, time, place and what to bring.
2. They label the call **Ladies** or **Gents**. If both are needed, the call can be copied to make the second one, with its own link and jobs.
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

## Rules

The number needed is a guide, not a limit. Nobody is turned away, and there is no standby list. These rules are agreed with the owner.

- **Job with enough people:** it stays open and shows, for example, "5 signed up, 4 needed". The Lead can ask people to move to a job that is short.
- **Ladies or Gents label:** shown clearly at the top of the call. Nobody is asked their gender or blocked; the Lead can remove a mistaken sign-up.
- **Names:** people who have signed up see first names and last initials for that call, never mobiles. Everyone else sees numbers only.
- **Dropping out:** allowed until the job starts, only through the private link or My MWA. The Lead is told straight away. Typing a mobile number into the public form never shows or cancels a sign-up.
- **Removing someone:** the Lead can remove a mistaken or duplicate sign-up, and chooses each time whether to tell the person.
- **Event date or time changed:** everyone signed up is told and asked whether they can still come. They stay on the list and still count, marked **not confirmed**, until they answer. A new place or finish time is told without a question.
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

### Risks to accept or reduce

- **Signing up someone else.** A person who knows another's already verified mobile could sign them up. With no approval step, the safeguards are the confirmation message and the Lead's power to remove people.
- **Wrong age choice.** The module relies on people answering honestly. A Lead who knows better can correct it.

## Messages and links to other modules

Messages go by email at first, because SMS is built but switched off. While it is off, a volunteer with no email gets no messages, so the Lead's screen marks them **please call**.

Once SMS is on for volunteers, someone with no email gets every message below as a short SMS with a private link. Someone with an email gets an SMS only when it is urgent: a reminder or change within 24 hours of the start, and any cancellation. The Super Admin can change these choices in the Admin Console: Tools & Automation, Notification Settings, Volunteers.

| Message | Sent to | When |
| --- | --- | --- |
| You are signed up, with a private link to change or drop out | Volunteer, and the parent or guardian if under 18 | Straight away |
| Reminder with job, time, place and what to bring | Volunteer | 5 pm the day before |
| Date, time or venue changed, or cancelled | Volunteer | Soon after the change |
| Someone dropped out | Lead | When it happens |
| Event moved, changed or cancelled on the calendar | Lead | Soon after the change |
| Jobs still short | Lead | 9 am two days before, and the day before |

| Module | Link |
| --- | --- |
| Events & Bookings | Supplies the events. Names and jobs from both calls fill the event's existing Volunteers list, marked Ladies or Gents, without mobiles; names typed by hand are kept. |
| Community Database | Finds people by mobile, records new people and adds a Volunteer tag |
| My MWA | Lists open calls with their label. Volunteers see upcoming and past jobs. Leads run their calls. |
| Expenses | No link at first. Signing up does not give anyone the right to claim expenses. |
| Help Centre and Khadim | Guides for volunteers and Leads |

Mobiles are visible only to the call's Leads, Coordinators and the Super Admin. Calls are not listed on the public website.

## Scope and stages

Share the first real link once stages 1 and 2 are live, so volunteers get reminders and hear about event changes.

1. **Calls and sign-up:** event and activity calls, Ladies and Gents labels, copying a call, jobs and numbers, the age choice and under-18 handling, instant sign-up, dropping out, Lead access, names on the event.
2. **Reminders and changes:** day-before reminders, alerts for short jobs, event changes and cancellations, open calls listed in My MWA.
3. **History and reuse:** My MWA history, Volunteer tag, PDF and Excel lists, guides.

**Later, if wanted:** a Lead writing to everyone on a call, calls that repeat automatically, ticking who attended, thank-you messages, hours and certificates.

**Out of scope:** jobs looking after children, automatic posting to WhatsApp, payments, and a general register of skills or availability.

## Decisions agreed

Agreed with the owner on 28 December 2026.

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
