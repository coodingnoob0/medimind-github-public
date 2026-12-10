# MediMind — Project Rules

MediMind is a web-based medication reminder, adherence tracking and
caretaker/care-provider alert system. It sends scheduled SMS and voice
reminders, accepts replies to confirm doses, tracks adherence over time,
escalates missed doses to linked caretakers, and shows them to linked
care providers.

INFO 4290, Group 10, Section S50:

- Harman Singh — Project Manager & Backend Developer
- Rav Brar — Frontend & UI/UX
- Lovepreet Sidhu — Database, DevOps & QA

## User roles

Roles are relationships, not a single `role` field on the user. One person
can be a patient and someone else's caretaker at the same time. Everyone
except care providers uses the same signup; what an account can do follows
from what it has (its own medications, caretakers or providers make it a
patient; people it cares for make it a caretaker). A new account with
nothing yet lands on a "Get started" page.

1. **Patient** — owns their dashboard and medications. Can link up to
   **3 caretakers, at most 2 of them primary**, and gives each one
   read-only or edit access.
2. **Caretaker** — same signup and verification as a patient. An account
   with no linked patients is valid. Linking can start from either side,
   and the other party always has to accept:
   - the patient invites a caretaker by email or phone (someone without
     an account creates one while accepting), or
   - the caretaker sends a request to a patient, who approves it on their
     Caretakers page.
   The patient always decides access (read-only or edit) and primary or
   secondary. Approved links start as **read-only**. Edit access covers
   confirming doses, changing reminder times and contact details, and
   adding, changing or stopping medications.
3. **Care Provider** — **cannot self-register.** A public "Request Care
   Provider Access" form creates a `ProviderAccessRequest` (no account).
   An admin approves or rejects it. Approval creates the account and
   emails a setup link; rejection emails the requester and creates
   nothing. An active provider has a multi-patient dashboard, invites
   patients (the patient must accept), and can edit all of a linked
   patient's medications. A provider can't change a patient's own
   notification settings.
4. **Admin** — reviews provider requests and manages accounts: sees each
   account's identity and relationships (never medications or health
   data; phone masked), disables/enables, removes provider access, or
   deletes an account (typed-email confirmation, removes that person's
   own data). Sees scheduled job health with "Run now" and ops alerts.
   The main admin comes from `ADMIN_EMAIL` / `ADMIN_PASSWORD`; any admin
   can add more admins, and only the main admin can disable, delete or
   reset other admins. Nobody acts on their own account. Every admin
   action goes to the admin activity log. Admins can't open patient pages.

## Rules the system follows

- **Every account and every contact channel is verified before use**
  (phones through Twilio Verify, email through a MediMind code sent by
  Resend). An unverified channel receives nothing. Added admin accounts
  are the one exception, since nothing is sent to them.
- **Care provider accounts come only from the request → admin approval
  flow.**
- **Read-only caretakers can't change anything.** Medications a provider
  prescribed (`source`/`owner`) are changed only by care providers; the
  patient and caretakers with edit access can update supply and notes.
- **Voice medication entry never saves on its own.** Speech (Groq
  Whisper, up to 20 s) is turned into a search against the Health Canada
  drug database and a rule-based fill of time, days, supply and amount;
  the user picks the drug and ticks "I've checked" before saving.
- **One phone number per account**, except care providers. A new number
  is added as pending and replaces the old one once verified, so
  reminders don't stop in between. The only verified phone can't be
  deleted.

## Tech stack

| Area | Choice |
|---|---|
| Frontend | React (Vite), React Router, Axios, React Hook Form, Context API, Tailwind CSS, Chart.js |
| Backend | Node.js / Express, Mongoose, Joi, JWT (short-lived access token + rotating refresh token), bcrypt |
| Jobs | Agenda (stored in MongoDB, survives restarts) |
| SMS, voice, verification | Twilio Programmable Messaging and Voice, Twilio Verify |
| Email | Resend over SMTP (nodemailer); mail to test domains is only kept in the dev outbox |
| Database | Self-managed MongoDB, single-member replica set (needed for transactions) |
| Search | Health Canada Drug Product Database cached in MongoDB, searched through Meilisearch |
| Export | PDFKit, json2csv |
| Logging | Morgan, Winston, and a message/delivery log |
| Testing | Jest + Supertest, Playwright |
| Hosting | One AWS EC2 instance in ca-central-1; PM2 runs Express, which serves the API and the React build; MongoDB and Meilisearch in localhost-only containers; public access only through Cloudflare Tunnel (no inbound ports) |
| CI/CD | GitHub Actions: lint, tests, build and `npm audit` on every pull request; deploy on push to `main` through AWS Systems Manager; Dependabot |
| Local development | Docker Compose |

## Reminders and escalation

Full detail: [docs/reminder-workflow-spec.md](docs/reminder-workflow-spec.md).

- Schedules are clock times the patient picks. Doses within **30
  minutes** of the earliest due dose share one reminder. A medication
  marked `exactTime` (default for critical ones) only groups with doses at
  the same time.
- **A reply answers the last question MediMind asked that person.** `1`
  took all, `2` remind me in 10 minutes, `3` skipped or took some (then
  one question per medication). Unclear replies are asked again, never
  guessed. Every reply says what was recorded, and `UNDO` reverses it
  within 10 minutes.
- Caretakers acknowledge alerts with `OK`, never a digit, so a person who
  is both patient and caretaker can't answer one with the other.
- A late reply is recorded, then MediMind asks about earlier unconfirmed
  doses. The late window ends 12 hours after the dose or at the next dose
  of the same medication.
- Missed doses go to **all primary caretakers at once**, then to the
  secondary caretaker, text first and then a call. There is one alert per
  patient; when one caretaker acknowledges, the others are told.
- Care providers are **not** in this ladder. They set their own rules
  (for example "notify me if a dose is missed for 24 hours") and see
  everything on their dashboard.

### Reliability

- Every send is a record keyed on (dose, tier, channel) with a unique
  index, so a job that runs twice can't send twice.
- Scheduling and sending are separate: a `queued` record is written
  first and a worker sends it, with capped exponential backoff on
  temporary Twilio errors.
- Delivery is confirmed by Twilio status callbacks.
- **`delivery_failed` is not `missed`.** A reminder that never arrived is
  a system fault: it is logged and the team is alerted, and it doesn't
  count against adherence or go to caretakers.
- Every Twilio webhook is signature-checked and de-duplicated by Twilio's
  message/call SID.
- A watchdog checks that recent doses were actually reminded and alerts
  the team if the pipeline stalls.
- Every send is logged with dose, tier, channel, Twilio SID, status
  history and Twilio's error code.
- Changes to a dose are conditional on the version that was read, so
  replies, app actions and the scheduler never overwrite each other.
- Every inbound text is recorded. Unknown numbers get at most one reply
  per 24 hours, and inbound texts are rate-limited per number.

### Time zones

- Every account stores an IANA time zone (for example
  `America/Vancouver`).
- Doses fire in the **patient's** local time. Caretakers and providers
  see times converted to **their own** time zone.
- All timing math is in UTC. Each dose's fire time is computed fresh, so
  daylight-saving changes don't shift reminders.
- A missed-dose escalation goes out even during quiet hours.

## Security

- **Authorization is checked on the server on every request** against the
  caller's actual link and access level; a client-supplied role or
  patient ID is never trusted.
- **Removing a link takes effect on the next request.**
- **Viewing is logged as well as editing.**
- Optional **two-step login** for every account: authenticator app, a
  code by text, or a code by email, with 10 single-use recovery codes.
  Changing it needs the password; five wrong codes lock it for 15
  minutes; an admin can turn it off for a locked-out user. Authenticator
  keys are encrypted at rest.
- Texts and calls name the medication (or the patient's own label for
  it, such as "heart pill") and nothing else health-related. Voicemail
  never names a medication.
- EBS volumes are encrypted, and MongoDB requires authentication and TLS.
- Secrets live only in environment variables and are never committed.

Tests cover: IDOR (one patient fetching another's data), webhook spoofing
(no valid signature), revocation (a removed caretaker's live token is
refused), plus `npm audit` and Dependabot.

**Out of scope (known limitations):** third-party penetration test,
formal PIPA compliance certification, automated care provider licence
verification.

## Data model

Beyond users and medications:

- `PatientCaretakerLink` — `status` (pending/approved/declined),
  `initiatedBy` (patient/caretaker), `isPrimary` (up to 2 per patient),
  access level; at most 3 links per patient.
- `PatientProviderLink`, `ProviderAccessRequest`, `AlertRule`,
  `ProviderAlert`.
- `Medication` — `source`/`owner` (patient-added or provider-prescribed),
  `exactTime`, `textLabel`.
- `DoseOccurrence` — one dose, with `version` for conditional writes.
- `MessageLog` (every send and its delivery history), `WebhookEvent`
  (TTL index), `Prompt`, `InboundMessage`, `DoseChange` (for UNDO),
  `CaretakerAlert`.
- `AccessLog`, `AuditEvent`, `AdminLog`, `OpsAlert`, `Notification`.
- Verification status on every contact method.

## Scaling MongoDB

| Stage | What | When |
|---|---|---|
| 1. Now | Single-member replica set; indexes on (patientId, scheduledTime), unique occurrence keys, TTL on webhook events; nightly encrypted backups to S3 | Current |
| 2. Replica set | 3 nodes on separate instances; dashboards can read from secondaries | When usage grows past one server |
| 3. Archiving | Old dose history moved to S3 | When history bloats the working set |
| 4. Sharding | By patientId | Well beyond this project's scale |

## Related documents

- [docs/reminder-workflow-spec.md](docs/reminder-workflow-spec.md) — dose
  lifecycle, grouping, replies, escalation
- [docs/dashboard-pages-spec.md](docs/dashboard-pages-spec.md) — every
  page and how it behaves
- [docs/deployment.md](docs/deployment.md) — how production runs
- [docs/setup-guide.md](docs/setup-guide.md) — AWS, Cloudflare and GitHub
  setup, step by step
