# Reminder workflow spec

How doses are scheduled, grouped, reminded, confirmed, missed and
escalated, and how replies by text and phone are understood.

Timings live in one place: `backend/src/services/scheduler/timing.js`.
Change them there and here together.

## Principles

1. **One rule for replies: a reply answers the last question MediMind
   asked you.** Texting works like a conversation, one question at a time.
   Nobody has to remember a code.
2. **Never guess.** If a reply can't be read, the question is asked again
   with its options. No free-text or AI interpretation of replies, for the
   same reason voice medication entry never auto-submits: a wrong match
   records a dose nobody took.
3. **Every reply says exactly what was recorded**, by medication name, and
   can be undone for 10 minutes.
4. **"Missed" means the patient was reached and didn't confirm.** If the
   reminder never reached them, that's a system fault (`delivery_failed`),
   never counted against them and never escalated as if they ignored it.
5. **Every change to a dose is conditional.** It only applies if the dose
   is still in the state it was read in, so a reply and the scheduler can
   never overwrite each other.
6. **Caretakers get one alert thread per patient, not one per dose.**

## Pieces

| Piece | File | Runs |
|---|---|---|
| Occurrence generator | `services/scheduler/occurrences.js` | every 15 min (Agenda `generate-occurrences`), and on medication create/edit |
| Dose engine (state machine, grouping) | `services/scheduler/engine.js`, `grouping.js` | every 20 s (`process-doses`) |
| Caretaker alerts (one per patient, the ladder) | `services/caretakerAlerts.js` | same job, after the doses |
| Replies by text and call keypresses | `services/replies.js`, `prompts.js` | on webhook |
| Conditional dose writes | `services/doseWrites.js`, `doses.js` | every dose change |
| Sender worker | `services/scheduler/sender.js` | every 15 s (`send-messages`) |
| Inbound: status callbacks, SMS replies, keypresses | `services/scheduler/inbound.js`, `routes/webhooks.js` | on webhook |
| Watchdog | `services/scheduler/watchdog.js` | every 5 min |
| Provider alert rules (separate system) | `services/providerRules.js` | every 15 min |

Agenda keeps its jobs in Mongo, so they survive a restart. All state lives
in our own collections, and every job can safely run twice.

## Schedules

- A medication is **scheduled** (clock times) or **as needed** (no
  reminders; the patient logs it in the app).
- Times are plain clock times the patient picks (8:00, 12:00, 14:00), in
  the **patient's own timezone**, with optional days of the week and start
  and end dates. There are no fixed "Morning" or "Evening" routines.
- `DoseOccurrence` rows are created 48 hours ahead with a deterministic ID
  (`medicationId:localDate:localTime`) under a unique index.
- Editing a schedule deletes future doses that haven't started and
  regenerates them. A time that passed less than 15 minutes ago still gets
  today's dose, reminded right away.
- The UTC fire time is recomputed from the local time every time the
  engine touches a dose, so DST and timezone changes can't shift it.

### Medication settings that affect reminders

| Setting | Default | Meaning |
|---|---|---|
| `urgency` | standard | `critical` uses shorter timings (below). |
| `exactTime` | on for critical, off otherwise | "Take at exactly this time, don't combine with other reminders." For medications that must be spaced from others (some thyroid, antibiotic and osteoporosis medications). Set by the patient, an edit-access caretaker or a provider; the drug database has no spacing rules, so the system can't know. |
| `textLabel` | empty | What texts and calls call this medication, e.g. "heart pill". Empty means name and strength ("Metformin 500 mg"). |

## Grouping

Doses close together share one reminder, so 8:00 and 8:15 don't send two
texts.

- When the engine reaches a patient's earliest due dose (the **anchor**),
  it builds a **reminder group** from that patient's not-yet-started doses:
  - every dose at exactly the anchor's time, and
  - if neither dose is `exactTime`: every dose due **within 30 minutes
    after** the anchor.
- The next dose outside the window starts its own group. Example: 8:00,
  8:15, 8:25 → one reminder at 8:00; 8:45 → its own reminder.
- `exactTime` doses are only grouped with doses at the identical time.
  Since critical medications are `exactTime` by default, a critical dose
  is never moved earlier.
- A group is fixed once its first reminder is queued (`groupKey` on each
  dose). The schedule page and the in-app "due soon" notice use the same
  grouping function, so what patients see matches what is sent.
- **Each dose keeps its own scheduled time** for adherence. The group's
  deadline counts from its **latest** dose, so grouping never makes a dose
  late.
- If any dose in a group is critical, the group uses critical timing.

## Dose states

```
scheduled ──first reminder──▶ reminded ──1 / YES──▶ confirmed
    │                         │  ▲  │
    │ no verified phone       │  │  ├─answered "not taken"──▶ skipped
    ▼                         │  │  └─2 / SNOOZE──▶ snoozed ──snooze reminder──┘
delivery_failed ◀─not reached─┤
                              │ deadline, reached
                              ▼
                           missed ──1 / YES before late window ends──▶ confirmed (late)
```

`cancelled` covers a discontinued medication or a changed schedule.

A patient who answers "not taken" for a dose that is already `missed`
leaves it `missed`; the answer is recorded on the dose
(`patientReport: not_taken`) and in the activity trail, and the caretaker
alert carries on.

## Timing

| | Standard | Critical |
|---|---|---|
| Can be confirmed in the app from | 1 h before its own time | 1 h before its own time |
| First reminder (patient's choice of channel, SMS by default) | at the group's anchor time | at its exact time |
| Follow-up if no reply (patient's choice, voice by default) | anchor + 20 min | + 10 min |
| **Deadline** (on time if confirmed before) | latest dose in the group + 60 min | + 30 min |
| Snooze | 10 min each, at most 2; the deadline moves to snooze end + 20 min | + 10 min |
| **Late window** (can still be confirmed, as late) | until 12 h after its own time **or the next dose of the same medication, whichever is first** | same |
| Stale | if the engine first reaches a dose more than 30 min after its time (outage), nothing stale is sent; `delivery_failed (not_sent)` | same |

Example: Metformin 8:00 and Lisinopril 8:25, both standard, share a
reminder at 8:00. Follow-up 8:20. Deadline 9:25. A "1" at 9:10 is on time
for both. Nothing by 9:25: missed, caretaker alerted. A "1" at 14:00:
taken late. For a twice-daily medication at 8:00 and 20:00, the 8:00 dose
can be confirmed late only until 20:00.

## Reached, unknown, not reached

At the deadline the engine checks every message sent for the group.

| Evidence | Counts as |
|---|---|
| SMS `delivered`; a keypress on a call; any reply from the patient since the group's first reminder | **reached** |
| SMS `sent` with no final report (some Canadian carriers never send one); a call answered with no keypress (`in-progress`, `completed`), `no-answer` or `busy` | **unknown**, treated as reached |
| Every message `failed`, `undelivered` or `canceled`, or nothing could be sent | **not reached** |

- Reached or unknown: the open doses become `missed`.
- Not reached: `delivery_failed (send_failed)`. Excluded from adherence,
  never escalated, ops alert to the team, and the patient sees "We
  couldn't reach you" in the app.
- No verified phone with reminders turned on: `delivery_failed
  (no_channel)`, shown on the patient's dashboard, no ops alert (it's
  configuration, not a pipeline fault).

Treating "unknown" as reached is a deliberate trade-off: requiring a
delivery report would mark patients on carriers without reports as never
reached, and their caretakers would never be alerted.

## Text replies

### Two vocabularies

| For | Words |
|---|---|
| A person's **own doses** | yes: `1` `YES` `Y` `TAKEN` `TOOK` `DONE` · snooze: `2` `SNOOZE` `LATER` · some or skipped: `3` `SOME` `SKIP` · no (yes/no questions only): `2` `NO` `N` |
| **Caretaker alerts** | `OK` / `ACK`. Digits never acknowledge an alert by text. |
| Either | `UNDO`: reverses the last change from this phone (10 min) |
| Ignored (Twilio's opt-out handling) | `STOP` `START` `UNSTOP` `HELP` `INFO` and the other Twilio keywords: recorded, no reply |

`NO` on a reminder ("1 took all, 2 snooze, 3 some") is not read as
anything: the question is asked again.

Keeping alerts on `OK` stops a crossed reply: someone who is both a
patient and a caretaker who types `1` for their own medication can never
acknowledge their mother's alert by mistake.

### Which question a reply answers

Every question MediMind sends is stored as a **prompt** (the doses it
covers, its options, when it expires). A reply answers the **most recent
prompt of its vocabulary sent to that phone that hasn't failed, been
answered or expired.**

| Prompt | Expires |
|---|---|
| Reminder for a group (first, follow-up, snooze reminder) | when the group's late window ends |
| One-medication question; numbered list question | 15 min after it was sent |
| Earlier-dose check | 15 min after it was sent |
| Caretaker alert | when the alert is acknowledged, resolved or exhausted |

No matching prompt: "There's nothing waiting for a reply right now. You
can update older doses in the MediMind app." A question whose text is
still queued or failed doesn't count: a reply can't answer a text that
never arrived. Answering any question about a group closes that group's
older reminder questions, so a later "1" can't land on them.

### Reminder text

> MediMind: Time for your 8:00 AM medications: Metformin 500 mg,
> Lisinopril 10 mg. Reply 1 if you took all, 2 to remind you in 10 min,
> 3 if you skipped or took only some.

Follow-up: "Reminder: your 8:00 AM medications…" with the same options.

| Reply | Effect |
|---|---|
| **1** | Every open dose in the group is confirmed (late if past the deadline). |
| **2** | Every `reminded` dose in the group is snoozed 10 min (at most 2 times). Past the deadline: "That dose is past its time. Reply 1 if you took it." |
| **3** | Per-medication questions (below). For a single medication, it's recorded as not taken straight away. |
| anything else | The question again with its options. |

### Per-medication questions (reply 3)

One question at a time, in schedule order:

> Did you take Metformin 500 mg (8:00 AM)? Reply 1 = yes, 2 = no.

- `1` confirms that dose; `2` records it as not taken (`skipped` if still
  open; `missed` stays `missed` with `patientReport: not_taken`).
- After the last one, a summary:
  > Recorded: Metformin taken, Lisinopril not taken. Reply UNDO within
  > 10 min to change this.
- **More than 4 medications:** one numbered list instead of 5+ questions:
  > Which did you take? Reply with the numbers, e.g. 1 3, or NO if none.
  > 1 Metformin 500 mg · 2 Lisinopril 10 mg · 3 …
- Stops answering: after 15 minutes the questions end. Answers already
  given are kept; unanswered doses follow the normal deadline.

### Holding reminders during questions

While a per-medication question or list question is open (asked less than
10 minutes ago), a new group reminder to the same person waits until the
questions finish or expire, at most 10 minutes. **Critical reminders are
never held**: they close the open questions (unanswered doses stay as
they were) and go out on time.

### Late replies and earlier doses

A reply goes to the latest reminder. After recording it, MediMind asks
about earlier doses still waiting:

> MediMind: Recorded as taken: Metformin 500 mg (12:00 PM).
> Your 8:00 AM Lisinopril 10 mg is still not confirmed. Did you take it
> earlier today? Reply 1 = yes, 2 = no.
> Not sure what to do about a missed dose? Ask your pharmacist.

- Covers doses that are `missed` or `delivery_failed` and still inside
  their late window, not in the group just answered.
- Newest group first, **at most 2 earlier groups**, each asked once
  (`lateCheckAskedAt`). Older ones: "please update it in the app".
- The wording always asks about the past ("earlier today"). MediMind never
  tells anyone to take a dose now.
- An earlier group with several doses gets the group form ("1 = all,
  2 = none, 3 = some").

### UNDO

- Reverses **the last change made from this phone** (all the doses that
  one answer changed) within 10 minutes of that answer, and says what it
  undid: "Undone: Metformin is back to not confirmed."
- Each answer is stored as a change record with every dose's state before
  and after. UNDO only restores a dose that is still in its "after"
  state; a dose changed since is left alone and named in the reply.
- Supply is put back for any dose un-confirmed.
- After 10 minutes, changes are made in the app.

### Other texts

| Sender | Text | Result |
|---|---|---|
| Unknown or unverified number | anything | "This number isn't linked to a MediMind account." At most once per number per 24 h, then no reply. Nothing changes. |
| Known person | unrecognised text with no open prompt | Short help text. |
| Any number | more than 20 texts in an hour | Further texts ignored for that hour; one ops alert. |
| Any number | STOP / START / HELP | Handled by Twilio's opt-out handling. Sends to an opted-out number fail with 21610, which is permanent (no retries). |

Every inbound text is stored as an `InboundMessage`: sender, matched
account, how it was read, which prompt it answered, which doses changed,
the reply sent. It is kept 90 days and shown on the patient's Activity
page with MediMind's reply.

## Phone calls

A call is a live session, so it has no ambiguity: every keypress belongs
to that call.

1. "Hello, this is MediMind with your medication reminder. Press 1 to hear
   it." No medication names before a keypress, so an answering machine
   never hears them, and no answering-machine detection is needed. No
   keypress: "Please check your text messages or the MediMind app.
   Goodbye." (counts as unknown).
2. After 1: "It's time for your 8 o'clock medications: Metformin 500
   milligrams, Lisinopril 10 milligrams. Press 1 if you took all of them.
   Press 2 to be reminded in 10 minutes. Press 3 if you skipped or took
   only some. Press 9 to hear this again."
3. After 3, one medication at a time: "Metformin, 500 milligrams. Press 1
   if you took it, 2 if you did not."
4. Summary: "Thank you. Metformin recorded as taken. Lisinopril recorded
   as not taken. To change this, reply UNDO to our text within 10 minutes
   or use the app. Goodbye."

Caretaker alert calls follow the same pattern ("press 1 to hear it", then
"press 1 to let others know you're handling it"). On a call, a digit can
acknowledge: the call is only about that alert. Each question on a call
has its own number in the gather URL, so the same key pressed at two
questions isn't mistaken for Twilio redelivering a webhook.

Drug names are read by text-to-speech; check pronunciation of each name
during testing, and use the text label if a name sounds wrong.

## Medication names in messages

Texts and calls name each medication (or its text label), because the
per-medication questions need them. This replaces the old opt-in
`smsIncludeMedicationNames` setting.

- The patient is told at sign-up and on the medication form that
  reminders show medication names on their phone, and that they can set a
  text label instead.
- Texts carry no other health detail (no condition, no instructions).
- Voicemail and the part of a call before a keypress never include names.
- In-app notifications name medications as before.

## Caretaker alerts

When doses become `missed` and the patient has approved caretakers, they
join the patient's **caretaker alert** (`CaretakerAlert`), one open thread
per patient.

- **No open alert:** a new one starts the ladder.
- **Open alert (not yet acknowledged):** the new doses are added and
  everyone already notified gets an update ("Alex has now also missed the
  12:00 PM dose, Metformin 500 mg"). The ladder is not restarted.
- **Latest alert already acknowledged:** an acknowledgement covers the
  misses up to then; a new miss starts a new alert.

Ladder (unchanged): tier 1 is every primary caretaker together, tier 2 the
non-primary caretaker (first if nobody is primary). Each tier gets SMS,
then a call 15 minutes later, then the next tier. Steps that would reach
nobody are skipped. Escalations override quiet hours. Times are shown in
each caretaker's own timezone.

> MediMind: Alex hasn't confirmed the 8:00 AM dose (11:00 AM your time):
> Lisinopril 10 mg. Reply OK to let others know you're handling it.

- **Acknowledge** (OK, 1 on the alert call, or the app): the ladder stops,
  and every other notified caretaker gets "Jordan is handling Alex's
  missed dose. No action needed." The reply to the person acknowledging
  names whose alert it was, which matters for someone caring for two
  people. A caretaker who replies OK after someone else already did is
  told who is handling it.
- **Patient confirms every dose in the alert late:** resolved; notified
  caretakers get "Alex has now confirmed. No action needed." This text
  waits out the patient's 10-minute UNDO window first, and is cancelled if
  the confirmation is undone (the alert goes back to where it was). The
  in-app "taken after all" notice is immediate and is withdrawn on UNDO.
- **Ladder runs out:** `exhausted`, in-app notice stays on the caretaker
  dashboards.
- Every approved caretaker also gets the in-app "missed dose" notice,
  whether or not they're on the SMS/voice ladder.

Care providers are never part of this ladder. They have their own rules
(`services/providerRules.js`): dashboard first, with opt-in SMS/voice for
conditions they define, respecting the provider's quiet hours.

## Quiet hours

Interpreted in the recipient's own timezone.

- **Delayed until quiet hours end:** refill reminders, provider alerts.
- **Always sent:** dose reminders (the patient chose the time) and
  caretaker escalations.

## Concurrency and data integrity

- Every write to a `DoseOccurrence` is conditional on the `version` it was
  read with (`updateOne({ _id, version }, { …, $inc: { version: 1 } })`).
  On a conflict the caller re-reads and decides again.
- The engine's group save only updates doses still in the state it read;
  a dose confirmed by a reply mid-step is left alone and never escalated.
- Side effects (supply count, caretaker "resolved" messages, audit
  entries) run only when this caller's write succeeded, so two "1" replies
  at the same moment record one confirmation and take one pill off supply.
- Inbound webhooks are deduplicated by Twilio SID in `WebhookEvent`
  (TTL 30 days), and every webhook's signature is verified.

## Sending

- The engine and reply handler only write `queued` records to
  `MessageLog`. The sender worker is the only code that calls Twilio.
- Unique indexes on `(occurrence, tier, channel, to)` and `dedupKey` block
  duplicate sends.
- Transient failures retry with backoff of 30 s × 2ⁿ, capped at 10 min,
  for at most 5 attempts. Permanent Twilio codes fail immediately (21211
  invalid number, 21610 opted out, …).
- A message stuck in `sending` for more than 5 minutes is marked failed by
  the watchdog and raises an ops alert instead of being resent.
- Status callbacks never move a message's status backwards.

## In-app notifications

| Notice | Who | When |
|---|---|---|
| Due soon | patient | 15 min before each group |
| Missed dose | patient + every approved caretaker | at the deadline |
| Taken after all | caretakers who were alerted | late confirmation (withdrawn if undone) |
| Someone is handling it | the patient's other caretakers | on acknowledgement |
| Reminder not delivered | patient | on `delivery_failed` |
| Running low | patient | supply crosses the refill threshold |
| Link requests / confirmations / accepted | whoever has to act | on the linking event |
| Provider alert | provider | rule triggers |

Notifications can be cleared one at a time or all at once from the bell.
A cleared notification is kept (marked cleared) rather than deleted, so a
job creating the same notice again hits its dedup key instead of bringing
it back. Notifications are deleted after 60 days either way.

## Activity trail

Every change to a patient's record is an `AuditEvent` (who, relation,
channel, summary). The Activity page merges these with `MessageLog` (every
text and call sent about the patient), `InboundMessage` (every reply and
how it was read) and `AccessLog` (views by other people). Only the
patient can read it.

## Data model changes

| Model | Change |
|---|---|
| `Medication` | `exactTime` (bool), `textLabel` (string, max 40) |
| `DoseOccurrence` | `groupKey` and `groupTime` (replace `slotKey`), `exactTime`, `lateUntil`, `version`, `patientReport`, `lateCheckAskedAt`, `caretakerAlert` (ref). The embedded `escalation` stays as a per-dose summary mirrored from the alert, because dashboards read it. |
| `MessageLog` | `doses` (every dose a reminder covers), `caretakerAlert`, `call` (step in the keypad menu), `keypressAt` |
| `Notification` | `clearedAt` |
| `Prompt` (new) | user, phone, vocabulary (`dose` / `alert`), kind (`group`, `item`, `list`, `late_check`, `alert`), doses, queue, laterGroups, change, message (ref), expiresAt, answeredAt, closedAt |
| `InboundMessage` (new) | from, user, patient, body, parsed intent, prompt, outcome, reply text, change record (TTL 90 days) |
| `DoseChange` (new) | actor, channel, prompt, per-dose before/after state, undoneAt; source for UNDO |
| `CaretakerAlert` (new) | patient, doses, status (`open`, `acknowledged`, `resolved`, `exhausted`), ladder step, nextActionAt, notified, acknowledgedBy/At, version; at most one `open` per patient (unique index) |
| `User` | `smsIncludeMedicationNames` removed |

On start, `services/scheduler/migrate.js` carries doses already being
reminded over from `slotKey` to `groupKey`; doses not started yet are
grouped when they come due.

## Known limitations

- **A "1" is the patient's own report**, not proof the medication was
  taken. No messaging design changes that.
- **SMS has no reply threading.** "Last question asked" is a rule, not
  certainty: a reply typed for an older text can land on a newer one. Each
  reply names what it recorded, asks about earlier doses, and offers UNDO,
  so the mistake is visible and fixable.
- **Delivery reports are incomplete on some carriers**, so "unknown"
  counts as reached (see above).
- **One SMS/voice provider.** A Twilio outage stops texts and calls
  together; the watchdog alerts the team. In-app and email backups are
  future work.
- **English only** for texts and calls.
- **One phone per account.** Two patients sharing a landline can't both
  use it yet (household phones are future work).
- **Medication names appear on lock screens.** Mitigated by text labels,
  the sign-up notice and name-free voicemail.

## Future work

- Patient opt-in, for critical medications only, to tell caretakers "We
  couldn't reach Alex about the 8:00 Lisinopril" when a reminder never
  reached them (differently worded from "missed").
- Caretaker setting "overnight: text only, no calls".
- Schedule page notice when a reminder group changes ("Your 8:00 reminder
  now comes at 7:45").
- Language setting for texts and calls; household phones; push/email as
  backup channels.

## Dev tooling

- Without Twilio credentials, the console drivers take over. Messages
  appear in the admin-only Test outbox, and delivery is simulated.
- From the Test outbox you can act as the phone: reply by SMS, press keys
  on a call, or make a delivery fail.
- `REMINDER_TIME_SCALE=0.05` makes every interval 20× shorter, so the full
  ladder plays out in a few minutes (local dev only).
- **Admin → Demo controls** (`ENABLE_DEMO_CONTROLS=true` in production):
  lists each waiting dose group and caretaker alert with its next step;
  **Skip ahead** moves that one timeline so the step is due now and runs
  the jobs. Only timestamps move (`groupTime`, `deadlineAt`,
  `snoozedUntil`, the alert's `nextActionAt`); the engine decides what
  happens. Doses are shown by count and time, never by medication.

## Implementation status

Everything above is built. Tests:
`backend/tests/replies.test.js` covers grouping, the late window, every
reply path (1/2/3, per-medication and list questions, earlier-dose checks,
UNDO), simultaneous replies, the engine/reply race, holding, unknown
numbers and rate limits, caretaker alerts (update instead of a second
ladder, OK, "handling it", delayed "resolved" and its cancellation), the
keypad call flow and notification clearing. `engine.test.js` covers the
ladder, `delivery_failed`, retries and DST; `e2e/tests/flows.spec.js`
runs reminder → text → reply 1 in a browser.

Not built: the items under "Future work".
