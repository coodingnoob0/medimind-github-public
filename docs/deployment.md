# Deployment runbook

How MediMind runs in production, following the final technology plan:
**one EC2 instance, reachable only through Cloudflare Tunnel
at medimind.medimap.online.**

```
Browser / Twilio ──HTTPS──▶ Cloudflare edge (TLS, WAF, DDoS) ──tunnel──▶ cloudflared (outbound only)
                                                                              │ http://localhost:4000
EC2 t3.micro, ca-central-1, encrypted EBS                                     ▼
  ┌─ PM2 ─ Node/Express: REST API + built React app + Agenda jobs ────────────────┐
  │        ├─▶ MongoDB 7  (container, 127.0.0.1:27017, single-node replica set,  │
  │        │              SCRAM auth, TLS required)                              │
  │        └─▶ Meilisearch (container, 127.0.0.1:7700, master key)               │
  └─ nightly mongodump ─▶ S3 (same region, SSE)     CloudWatch agent ─▶ metrics/logs ┘
```

No inbound port is open for the web: there is no Nginx, and the security
group allows nothing on 80/443. Files live in `deploy/`:

| File | Purpose |
|---|---|
| `docker-compose.prod.yml` | MongoDB, Meilisearch, cloudflared (email goes out through Resend) |
| `compose.sh` | `docker compose` with the secrets (`deploy/compose.sh ps`) |
| `make-secrets.sh` | Generates passwords, the replica-set key and the MongoDB TLS certificates in `deploy/secrets/` (gitignored) |
| `setup-server.sh` | One-time install on a fresh instance |
| `env.production.example` | Template for `backend/.env` |
| `ecosystem.config.cjs` | PM2 process definition |
| `deploy.sh` | Pull, build, reload, health-check, roll back on failure (run by GitHub Actions) |
| `aws/` | SSM deploy document and IAM policies (GitHub deploy role, instance backups) |
| `healthcheck.sh` | Local and public health check (database up **and** TLS) |
| `backup.sh` | Encrypted MongoDB backup to S3 |
| `cloudwatch-agent.json` | Memory, swap, disk metrics; app and backup logs |

## 1–4. First-time setup

AWS, Cloudflare, Resend, GitHub and the first install on the server are
in **[setup-guide.md](setup-guide.md)**, step by step and in order.

Notes that apply after setup:

- **Before Twilio is set up**, `backend/.env` contains
  `ALLOW_CONSOLE_DRIVERS=true`. The app runs, but no text or call is sent,
  and verification codes appear in `pm2 logs medimind`. Remove the line
  once the `TWILIO_*` values are filled in; production refuses to start
  with console drivers otherwise.
- **Test outbox.** With `ENABLE_TEST_TOOLS=true` as well, admins get
  **Admin → Test outbox**: every verification code, captured emails,
  "reply as this phone", and "run all jobs now". It shows every account's
  codes, so use test accounts only. It turns itself off once Twilio sends
  for real (the log says `ENABLE_TEST_TOOLS ignored`); remove the line
  then.
- **Demo controls.** With `ENABLE_DEMO_CONTROLS=true`, admins get
  **Admin → Demo controls**: every waiting dose group and caretaker alert
  with its next step, and **Skip ahead** to make that step happen now
  (the real engine runs it). It works with Twilio on, so skips send real
  texts and calls: test accounts only, and remove the line after a demo.
  Every skip is in the admin activity log.
- At startup the log shows `Email ready (resend, from ...)`, or `Email
  transport check failed` if the key is wrong. Mail to reserved test
  domains (`.test`, `.example`, `.local`, ...) is never sent.

## 5. Deploying a change (GitHub Actions)

```
pull request ──▶ ci.yml: lint, tests, build, npm audit
merge to main ──▶ deploy.yml: ci.yml again ──▶ OIDC sign-in to AWS ──▶ SSM "MediMind-Deploy"
                                                                       └─▶ on the instance: deploy/deploy.sh
```

`deploy.sh` pulls `main`, installs, builds the frontend, reloads PM2, then
calls `/api/health` locally and at `https://medimind.medimap.online/api/health`. If
either fails it checks out the previous commit, rebuilds and reloads it,
and the workflow run fails with the server's output. PM2 runs one process
(memory), so a reload is a restart of about 2–3 seconds.

Why Systems Manager rather than SSH: the plan keeps every inbound port
closed, and GitHub's runners have no fixed IP to allow on port 22. The
instance's SSM agent connects out to AWS, and the workflow signs in with a
short-lived GitHub OIDC token, so there's no AWS access key or SSH key to
leak. (AWS Free plan accounts can't add the OIDC provider; there the
workflow uses a deploy-only IAM access key kept as a GitHub environment
secret, with the same single permission. See setup-guide.md B9.) The role it gets can run one thing, the `MediMind-Deploy` document,
on one instance.

**If the instance is off** when `main` is pushed, the checks still run and
the deploy is skipped with a warning. After starting the instance, run
**Actions → Deploy → Run workflow**.

Setting this up (SSM document, GitHub OIDC provider, deploy role, the
`production` environment and branch rules): [setup-guide.md](setup-guide.md)
parts B7–B9 and E.

### By hand

Still works, e.g. while GitHub is down:

```bash
aws ssm start-session --target i-...   # or ssh ubuntu@<instance> from an allowed IP
sudo -iu ubuntu bash -c 'cd /opt/medimind && deploy/deploy.sh'
```

## 6. Powering on and off (plan NFR-08)

- **Before stopping**: run `deploy/backup.sh`.
- **After starting**: Docker restarts the containers and PM2 restarts the
  app on boot. Check `deploy/healthcheck.sh`.
- While the instance is off, nothing runs: no reminders, no escalations.
  Doses that came due during that time are recorded as **"reminder not
  delivered (not sent)"**, are not counted against adherence, and produce
  one ops alert email. That's expected for test windows.

## 7. Restoring a backup

```bash
source <(grep -E '^(MONGO_ROOT_PASSWORD|MONGO_PORT)=' deploy/secrets/compose.env)
aws s3 cp s3://medimind-backups-ca/medimind/2026/10/<file>.archive.gz - \
  | deploy/compose.sh exec -T mongo mongorestore --archive --gzip --drop \
    --uri "mongodb://root:${MONGO_ROOT_PASSWORD}@localhost:${MONGO_PORT:-27017}/?authSource=admin&tls=true&tlsCAFile=/etc/mongo/tls/ca.pem&directConnection=true"
pm2 reload medimind
```

## 8. Walking skeleton (plan §6.2)

| Step | Pass |
|---|---|
| `curl https://medimind.medimap.online/api/health` | `"db":"up","dbTls":true` |
| From outside: `curl -m 5 http://<public-ip>/` and `https://<public-ip>/` | Both time out or are refused: the tunnel is the only way in |
| Sign up a patient, verify the phone | Code arrives by text (Twilio Verify) |
| Add a medication via autocomplete, 2 minutes ahead, misspelled | Found |
| Reminder arrives, status callback marks it delivered; reply 1 | Dose shows as taken |
| `pm2 restart medimind` between scheduling and reminder time | Exactly one reminder |

## 9. Twilio

Live since December 2026. To set it up again (new account or number): buy
the Canadian number and complete carrier registration, create the Verify service (SMS and voice; email codes don't
use Verify, they're sent by MediMind through Resend), fill the `TWILIO_*` values,
remove `ALLOW_CONSOLE_DRIVERS`, and set the number's webhooks:

| Twilio setting | URL |
|---|---|
| Messaging: a message comes in | `https://medimind.medimap.online/api/webhooks/twilio/sms/inbound` |
| Status callbacks | set by the app per message/call (`PUBLIC_BASE_URL`) |

## Troubleshooting

| Symptom | Look at |
|---|---|
| medimind.medimap.online shows a Cloudflare 1033/502 page | `deploy/compose.sh logs cloudflared`, `pm2 status` |
| App won't start | `pm2 logs medimind --lines 100` |
| `dbTls:false` or database down | `deploy/compose.sh ps`, `deploy/compose.sh logs mongo` |
| Out of memory | `free -h`, swap on? `pm2 monit` |
| Ops alert "tunnel_unreachable" | The watchdog couldn't reach `PUBLIC_HEALTHCHECK_URL` from outside |
| Deploy: `The security token included in the request is invalid` | The access key secrets are wrong or the key was deleted: create a new key, update both secrets |
| Deploy: `Not authorized to perform sts:AssumeRoleWithWebIdentity` | The `sub` in `github-oidc-trust.json` must be `repo:<owner>/<repo>:environment:production`, matching case |
| Deploy: instance not `Online` | Instance stopped, or the SSM agent can't register: `sudo snap services amazon-ssm-agent`, instance role attached? |
| Deploy: `Permission denied (publickey)` in the server output | The deploy key (setup-guide.md D2) isn't added on GitHub, or `~/.ssh/config` is missing |
| Deploy: `Working tree has local changes` | Someone edited files on the server: `git status` in `/opt/medimind`, then `git stash` or `git checkout -- .` |
