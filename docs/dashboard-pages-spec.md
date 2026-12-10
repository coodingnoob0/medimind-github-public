# MediMind — Dashboard & Page Guide

Plain-language description of every screen: what's on it, how it's laid
out (what sits where, not colors or pixels), and how it behaves.

## App shell (applies to every logged-in page)

Every logged-in page shares the same frame, so this is described once
rather than repeated on every page below.

**Header bar (top, full width):**
- Left: MediMind logo/name, links back to the person's own home page for
  their current role
- Right, in order: a notifications bell (only shown if there's something
  pending, like an incoming link request), the person's name/avatar with
  a dropdown (Profile & notification preferences, Log out). The bell's
  panel has "Mark all read", "Clear all", and a clear button on each
  notification; a cleared notification doesn't come back.
- If the logged-in account holds more than one relationship (e.g., is a
  patient AND a caretaker for someone else), the header also shows a
  **context switcher** dropdown, defaulting to "My Dashboard," listing
  each additional context ("Caretaker for [Patient Name]"). Switching
  changes the entire nav and content below it to that context. This is
  the visible surface of the relationship-based access model, not a
  fixed per-account role.

**Left sidebar (or a bottom tab bar on mobile widths), items depend on
current context:**
- *Patient context*: Dashboard, Medications, Adherence Reports,
  Caretakers, Care Providers, Notification Settings
- *Caretaker context, no patient selected yet*: just "My Patients"
  (this is the Caretaker home)
- *Caretaker context, viewing one patient*: Dashboard, Medications,
  Adherence Reports, plus a "Back to My Patients" link at the top of the
  sidebar, and Notification Settings (their own, not the patient's)
- *Care Provider context*: My Patients (their dashboard), Alert Rules,
  Account Settings
- *Admin context*: Pending Requests

**Main content area:** everything described page by page below, renders
to the right of the sidebar (or below the tab bar on mobile).

---

## Page inventory

| Page | Who sees it |
|---|---|
| Landing / login | Everyone |
| Patient signup + verification | New patients |
| Caretaker signup + verification | New caretakers |
| Care Provider access request | Prospective providers (public, no login) |
| Provider request status check | Prospective providers |
| Channel verification | Reused component, all roles |
| Patient dashboard (home) | Patient |
| Medication list | Patient, and caretakers/providers viewing a patient |
| Add / edit medication | Patient, Care Provider, Caretaker with edit access |
| Medication detail | Patient, Caretaker, Care Provider |
| Caretaker management | Patient |
| Care Provider management | Patient |
| Notification preferences | Every role, each their own |
| Adherence history / reports | Patient, Caretaker (read), Care Provider |
| Caretaker home ("My Patients") | Caretaker |
| Add a patient (caretaker-initiated) | Caretaker |
| Care Provider dashboard ("My Patients") | Care Provider |
| Add a patient (provider-initiated) | Care Provider |
| Custom alert rule configuration | Care Provider |
| Admin: pending provider requests | Admin |

---

## Entry pages (no app shell — these come before login)

### Landing / login
**Layout:** centered card on an otherwise plain background, no sidebar.
**Contains:** MediMind logo/name above the card; email + password fields
stacked vertically; a "Log in" button; below the card, "New to MediMind?
Create an account" and, set apart from it, "Are you a care provider?
Request access." These lead to genuinely different flows: one normal
signup for everyone, and a request (not an account) for care providers.
Nobody picks patient or caregiver: one account can be both.

### Signup + verification (everyone except care providers)
**Layout:** same centered-card pattern as login, single column form top
to bottom.
**Contains:** name, email, phone number, password fields. On submit, the
card is replaced (same position) by a two-item checklist: "Verify your
email" and "Verify your phone," each with its own "Send code" /
"Enter code" mini-flow inline (see Channel verification below). Neither
checklist item is skippable, the "Continue to dashboard" button stays
disabled until both are checked off. An invite link's "Create an
account to accept" uses the same form (the old caregiver signup URL
redirects here).

### Get started
Where a new account lands after verification, before it has any
medications or links. Two cards: **Track my medications** (goes to Add
medication) and **Help someone I care for** (goes to Caretaker home's
empty state). Choosing one shows that section in the sidebar right away;
doing both is fine. Pending invitations and link requests appear at the
top. The sidebar offers whichever half an account isn't using yet
("Help someone you care for" / "Track my own medications").

### Care Provider access request
**Layout:** centered card, single column form, public page (reachable
without logging in, and with no password field, since this does not
create an account).
**Contains:** name, email, practice/organization name, a professional
identifier field (license number if they have one, optional, not
validated automatically). One submit button, labeled "Submit request,"
deliberately not "Sign up" or "Create account," the wording should make
clear nothing exists yet.
**Behavior:** on submit, the card is replaced with a confirmation
message and a link to the status-check page below.

### Provider request status check
**Layout:** centered card, read-only.
**Contains:** the status of one request (Pending / Approved / Rejected),
looked up via the link sent in the confirmation email. If rejected and a
reason was given, show it here.

### Channel verification (reusable component)
Not a standalone page, a small inline unit that appears wherever a
contact method is entered: signup, adding a second phone number, a
caretaker setting up their own channels.
**Layout:** the contact method's value, a status pill next to it
(**Unverified**, grey, or **Verified**, green), and, while unverified, a
"Send code" button that becomes a small code-entry field once tapped.
**Behavior:** anywhere else in the app that lists this channel as a
possible delivery destination (e.g., choosing which number gets SMS
reminders) shows it greyed out with "Verify this number first" if it's
still unverified, never silently excluded without explanation.

---

## Patient pages

### Patient dashboard (home)
**Layout:** single main column, three stacked sections, ordered by
urgency top to bottom rather than by category.
**Contains, top to bottom:**
1. An alerts strip, only rendered if there's something to show (e.g.,
   "1 missed dose today," "No caretaker linked yet"), empty and
   collapsed otherwise, not a permanent empty box.
2. "Today" card: today's remaining doses in time order, medication name
   and time, each with its current state (upcoming / confirmed / missed)
   shown as a small icon or badge, not a separate page.
3. A compact adherence snapshot ("18 of 20 doses on time this month")
   with a "View full report" link into the Adherence history page,
   rather than the full chart living here.

### Medication list
**Layout:** a header row (page title left, "Add medication" button
right, prominent), then a vertical list of medication cards below, one
per medication, not a dense multi-column table.
**Each card contains:** medication name + dosage, schedule summary
("8:00 AM daily" or "As needed"), a status badge (on track / missed
recently / PRN). Tapping a card opens Medication detail.
**When viewed by a caretaker or provider instead of the patient:** a
banner sits above the header row, full width, visually distinct from the
page content ("Viewing: [Patient name]'s medications"), so whose data
this is can never be missed by glancing past it.

### Add / edit medication
**Layout:** single-column form, grouped into visually distinct sections
in this order, not one long undifferentiated list:
1. **Identity**: medication name search box (autocomplete against the
   cached DPD data) with a microphone icon inline at its right edge for
   optional voice entry. Speaking transcribes via Groq Whisper and
   re-runs the same search, it never fills the field directly, the
   person still picks a result from the dropdown. Selecting a result can
   auto-fill dosage form and pulls in a plain-language side-effects
   panel that appears directly below this section once a medication is
   selected, with a small disclaimer line under it.
2. **Dosage**: strength/amount field.
3. **Schedule**: a Scheduled/As-needed toggle at the top of this
   section, changing everything below it. Scheduled shows time
   picker(s) and frequency; As-needed replaces all of that with a single
   "take as needed for ___" text field, and removes this medication from
   the reminder system entirely once saved.
4. **Urgency**: a plain-language choice ("How urgent is it if a dose is
   missed?": Standard / Critical), not framed as a technical setting.
5. **Extras**: refill reminder threshold (optional), free-text notes.
**Editing rules, shown by disabling fields, not hiding them:** if this
medication's source is a care provider, every field in sections 1–4 is
read-only with a note ("Set by Dr. [name], contact them to request a
change") for the patient and for caretakers, who can still update supply
and notes; any linked care provider can edit it. For medications the
patient (or an edit-access caretaker) added, a caretaker with edit access
has the same full edit as the patient (final technology plan, FR-03).

### Medication detail
**Layout:** a summary card at the top (name, dosage, schedule, urgency,
status), then a short adherence history section below it specific to
this one medication (a small list or sparkline, not the full chart),
then action buttons (Edit / Discontinue) at the bottom, gated by the
same source/owner rule as the edit form. Discontinuing opens a
confirmation step, since it affects already-scheduled reminders.

### Caretaker management
**Layout:** a header ("Your Caretakers") with an "Add caretaker" button,
then two sections below it: **Pending requests** (only shown if
non-empty, incoming caretaker-initiated link requests waiting on this
patient's approval, each with Approve/Decline buttons) and **Linked
caretakers**, a list of rows below that.
**Each linked-caretaker row contains:** name, an editable relationship
label ("Son"), an access-level toggle (Read-only / Edit), a
primary/secondary toggle, and a Remove action. The primary toggle
disables itself with a short inline note once 2 are already marked
primary, rather than failing silently on click.
**"Add caretaker" button:** opens a small form (email or phone), sends
an invite. Disables itself with an explanation once 3 caretakers are
linked ("Maximum of 3. Remove one to add another.").

### Care Provider management
**Layout:** same two-section pattern as Caretaker management, **Pending
requests** (incoming provider-initiated link requests to approve or
decline) above **Linked providers** (a simple list, name, practice,
Unlink action). No "Add provider" button here, patients never initiate
this link, providers do.
**Unlink behavior:** a confirmation step explains that medications this
provider prescribed stay intact, only their future edit rights are
removed.

### Notification preferences
**Layout:** a vertical list of channel cards (one per phone number/email
on file), each showing its verified/unverified status and a toggle for
whether it's active for reminders, followed by a separate Quiet Hours
section (a time range picker) with a note underneath that a
critical-medication escalation can override it. A short note explains
that texts and calls name each medication, and that a private "name in
texts" can be set per medication on its form.

### Adherence history / reports
**Layout:** a date-range selector at the top, the main Chart.js trend
chart below it, a per-medication breakdown (small table or set of bars)
under that, and an Export button (PDF/CSV) in the top-right corner.
When viewed by a caretaker or provider, identical layout, with the same
"Viewing: [Patient name]" banner used elsewhere.

---

## Caretaker pages

### Caretaker home ("My Patients")
**Layout:** a header with an "Add a patient" button, then a grid or list
of patient cards below.
**Each patient card contains:** patient name, a quick adherence
indicator, and opens into that patient's scoped dashboard on tap.
**Empty state** (right after signup, before any link is approved): no
cards, instead a centered message explaining the two ways to get linked
("Wait for a patient to invite you, or add one yourself") with the "Add
a patient" button emphasized as the primary action here, this is the
page's main job in this state, not a dead end.

### Add a patient (caretaker-initiated)
**Layout:** a simple form, one field (patient's email or phone), a
"Send request" button, and below it a list of this caretaker's currently
pending outgoing requests with their status.
**Behavior:** submitting never creates a link. It creates a pending
request that shows up on the target patient's Caretaker management page
for them to approve or decline.

### Patient view (scoped)
This reuses the same Patient dashboard, Medication list, Add/edit
medication, Medication detail, and Adherence history layouts described
above, entered via a patient card on Caretaker home. The only additions:
a persistent "Viewing: [Patient name]" banner at the top of every one of
these pages, and no access at all to that patient's Caretaker
management, Care Provider management, or account settings pages, those
don't appear in the sidebar in this context.

### Caretaker's own notification preferences
Same layout as the patient version: channel cards with verification
status, plus which channels this caretaker wants used specifically for
escalation alerts (SMS, voice, or both).

---

## Care Provider pages

### Care Provider dashboard ("My Patients")
**Layout:** a search/filter bar at the top, an "Add a patient" button
next to it, then a table or list below, one row per linked patient.
**Each row contains:** patient name, a status indicator (on track /
recent missed dose / unacknowledged issue), sortable so a provider
managing many patients can surface who needs attention first rather than
scrolling through everyone. Clicking a row opens that patient's scoped
management view (same components as Patient view above, with full edit
rights).

### Add a patient (provider-initiated)
**Layout:** a simple form (patient email or phone), "Send request"
button, and a pending-requests list below showing outgoing invites and
their status.
**Behavior:** identical consent pattern to caretaker-initiated linking,
the patient must approve from their own Care Provider management page
before any access exists.

### Custom alert rule configuration
**Layout:** a list of existing rule cards (per patient, or marked as a
provider-wide default) with an "Add rule" button above them.
**Each rule, when adding/editing, is a small form:** a condition
dropdown ("missed for 24 continuous hours," "3 missed doses in a week,"
etc.), a channel selector (in-app / SMS / voice, multi-select), and a
short helper line clarifying this is separate from the patient's
caretaker escalation chain ("This is your own alert, not a replacement
for the patient's caretaker notifications.").

### Provider's own account/notification settings
Standard layout: channel cards with verification status, password
change, same pattern as every other role's settings page.

---

## Admin pages

### Pending provider requests
**Layout:** a plain table, one row per request: requester name, email,
practice, submitted date, professional identifier (if given), and
Approve/Reject buttons in the last column.
**Behavior:** Reject opens a small optional-reason field before
confirming, the reason (if given) is emailed to the requester. Approve
triggers account creation and the setup email immediately, no further
action needed on this page once that happens.
This page has no other purpose, no patient data, no broader admin
tooling, just this one queue.

---

## Cross-cutting notes for whoever builds these

- **Whose data am I looking at** should never be ambiguous. Any page
  showing a patient's data from a caretaker's or provider's account
  carries a visible banner naming that patient, not just a URL or
  breadcrumb someone could miss.
- **Disabled, not hidden.** Wherever a cap or permission (3 caretakers, 2
  primary, provider-locked fields) prevents an action, show the control
  disabled with a short inline explanation, rather than removing it.
  Hiding it reads as a bug; explaining it reads as a deliberate rule.
- **Verification status is always visible**, right next to the channel
  itself, never buried in a settings page someone has to remember to
  check separately.
- **Pending states get their own visible section**, not a silent queue.
  Every page that can have an incoming request (Caretaker management,
  Care Provider management) shows a Pending section above the main list
  whenever it's non-empty, so approvals don't get missed.
