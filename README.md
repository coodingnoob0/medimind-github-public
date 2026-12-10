# MediMind

Medication reminders over SMS and voice, adherence tracking, and
caretaker/care-provider alerts. INFO 4290, Group 10.

- Project rules, roles and stack: [projectRules.md](projectRules.md)
- Reminder engine: [docs/reminder-workflow-spec.md](docs/reminder-workflow-spec.md)
- Pages: [docs/dashboard-pages-spec.md](docs/dashboard-pages-spec.md)
- Production: [docs/deployment.md](docs/deployment.md), [docs/setup-guide.md](docs/setup-guide.md)

![Architecture](docs/architecture.png)

## Layout

```
backend/    Express 5 + Mongoose API (ESM), Jest + Supertest
  src/models       users, links, medications, dose occurrences, message log,
                   alert rules, drug cache, ops alerts, ...
  src/middleware   requireAuth, requirePatientAccess (relationship re-checked
                   and access logged on every request), Twilio signature, Joi
  src/routes       auth, me, patients/:id/*, caretaking, provider,
                   provider-requests, invites, drugs, admin,
                   webhooks/twilio, dev (non-production only)
  src/services     linking, verification, medications, scheduler/*
                   (occurrences, engine, sender, inbound, watchdog),
                   provider rules, adherence, export, drug sync + search
  src/jobs         Agenda job registration
frontend/   React 19 + Vite + Tailwind v4 + React Router + Chart.js
e2e/        Playwright flows against the running stack
deploy/     Production scripts (EC2, PM2, MongoDB, Meilisearch, Cloudflare Tunnel)
docker-compose.yml  mongo:7 (single-node replica set), meilisearch,
                    backend (:4000), frontend (:5173), e2e (opt-in profile)
```
## In the Github folder, all .yml files are changed with extension .change. This is to prevent auto deploy actions. Remove the .change from the end of the file if you want to clone it.
## Running locally

Needs Docker with Compose.

```bash
cp backend/.env.example backend/.env   # then set the secrets
docker compose up --build
```

| What | Where |
|---|---|
| App | http://localhost:5173 |
| API health | http://localhost:4000/api/health |
| Test outbox (simulated SMS, calls and email; "act as the phone") | http://localhost:5173/dev/outbox (admin account) |

The admin account is created on first start from `ADMIN_EMAIL` /
`ADMIN_PASSWORD` in `backend/.env`. The Health Canada drug database
(about 14,600 products) downloads on first start, which takes about 30
seconds.

Without Twilio credentials, verification codes, reminders and escalations
go to the test outbox and delivery is simulated. Fill in the `TWILIO_*`
variables to send real texts and calls; Twilio also needs a public URL
for callbacks (`PUBLIC_BASE_URL`). Email is sent through Resend when
`RESEND_API_KEY` is set; mail to test addresses (`.test`, `.local`, ...)
is never sent. `REMINDER_TIME_SCALE=0.05` plays a full
reminder → missed → escalation ladder in a few minutes.

## Tests

```bash
docker compose up -d
scripts/check.sh          # lint, 131 backend tests, frontend build, npm audit
scripts/check.sh --e2e    # ...plus the Playwright end-to-end flows
```

Backend tests cover signup, verification and token refresh, no provider
self-signup, both link directions and consent, the 3 / 2-primary
caretaker caps, provider request approval, medication edit rules, the
reminder → follow-up → missed → escalation ladder, `delivery_failed` vs
missed, retries, grouping, every text-reply path, the keypad call flow,
daylight saving, two-step login, and the security cases (IDOR, webhook
spoofing and redelivery, revocation).

Playwright covers the signup checklist, caretaker invite and accept,
read-only restrictions, revocation cutting off a live session,
reminder → SMS → reply 1 → dose shown as taken, and the care provider
path (request → admin approval → setup → patient link → alert rule).

## Deployment

One EC2 instance in ca-central-1, reachable only through Cloudflare
Tunnel. Express under PM2 serves the API and the React build; MongoDB
(single-node replica set, authentication and TLS) and Meilisearch run as
localhost-only containers. Backups go nightly to S3, encrypted.

GitHub Actions runs lint, tests, build and `npm audit` on every pull
request ([ci.yml](.github/workflows/ci.yml)). A push to `main` runs them
again and deploys through AWS Systems Manager
([deploy.yml](.github/workflows/deploy.yml)), with no inbound port open.

## Known limitations

Third-party penetration test, formal PIPA compliance certification and
automated care provider licence verification are out of scope. More in
[docs/reminder-workflow-spec.md](docs/reminder-workflow-spec.md#known-limitations).
