# Setup guide: GitHub → AWS EC2 through Cloudflare

Every click and command needed to go from an empty AWS account to
"merge a pull request and it's live at https://medimind.medimap.online". Do the
parts in order: later steps need values from earlier ones.

```
GitHub ──merge to main──▶ Actions: checks ──▶ AWS sign-in (OIDC, or a deploy-only key)
                                                  │
                                                  ▼ Systems Manager runs "MediMind-Deploy"
EC2 (REGION, no inbound ports) ──▶ deploy/deploy.sh: git pull, build, PM2 reload, health check
       ▲
Browser ──HTTPS──▶ Cloudflare ──tunnel (outbound from EC2)──┘
```

## Values to write down as you go

| Name | Example | From step |
|---|---|---|
| `GITHUB_OWNER` / `GITHUB_REPO` | `your-account` / `medimind` | A1 |
| `REGION` | `ca-central-1` | B1 |
| `ACCOUNT_ID` | `123456789012` (top right of the AWS console) | B1 |
| `BACKUP_BUCKET` | `medimind-backups-ca-g10` | B3 |
| `INSTANCE_ID` | `i-0abc123...` | B5 |
| Deploy role ARN, or an access key on the Free plan | `arn:aws:iam::123456789012:role/medimind-github-deploy` | B9 |
| Tunnel token | long `eyJ...` string | C2 |

The files in `deploy/aws/` contain these names as placeholders.
Replace them before pasting a file anywhere.

---

## Part A — GitHub repository

**A1. Create the repository.** github.com → **New repository**:
- Name: e.g. `medimind`. Don't add a README, .gitignore or license (the
  code already has them).
- **Public or private?** GitHub Free gives deployment environments and
  branch protection to **public** repositories only. For a **private**
  repository you need GitHub Pro, which comes free with the
  [GitHub Student Developer Pack](https://education.github.com/pack).
  The workflow relies on both features. The code holds no secrets, so
  either choice is safe.

**A2. Add teammates.** Settings → Collaborators → **Add people**.

**A3. Push the code.** From the clean folder:

```bash
cd medimind && git init -b main && git add -A && git commit -m "MediMind: initial import"
```

```bash
git remote add origin git@github.com:GITHUB_OWNER/GITHUB_REPO.git && git push -u origin main
```

The **Deploy** run this push starts ends with "Set AWS_DEPLOY_ROLE_ARN…".
That's expected until Part E is done. The checks jobs in that run should
pass.

---

## Part B — AWS

Put everything in **one region, ca-central-1 (Canada Central)**, and choose
it in the region menu (top right) before each step. S3 and IAM pages say
"Global" there; that's normal.

**B1. Budget alerts.** Billing and Cost Management → Budgets → **Create
budget** → Monthly cost budget, $100, alerts at 50% and 100% to the team's
email. Note your 12-digit **Account ID** from the account menu.

**B2. EBS encryption by default.** EC2 → Settings (left menu, bottom) →
**Data protection and security** → EBS encryption → Manage → **Enable**.
Every new volume in the region is then encrypted.

**B3. Backup bucket.** S3 → **Create bucket**:
- Name: globally unique, e.g. `medimind-backups-ca-g10`. Region: `REGION`.
- Block *all* public access: **on**. Encryption: SSE-S3.
- After creating it: bucket → Management → **Create lifecycle rule** →
  name `expire-30d`, apply to all objects, *Expire current versions of
  objects* after **30** days.

**B4. Instance role.** IAM → Roles → **Create role**:
1. Trusted entity: **AWS service**, use case **EC2** → Next.
2. Attach `AmazonSSMManagedInstanceCore` and `CloudWatchAgentServerPolicy`
   → Next → name `medimind-ec2` → Create role.
3. Open the role → Add permissions → **Create inline policy** → JSON →
   paste `deploy/aws/instance-backup-policy.json` with `BACKUP_BUCKET`
   replaced → name `backups` → Create.

**B5. Launch the instance.** EC2 → Instances → **Launch instances**:

| Setting | Value |
|---|---|
| Name | `medimind` |
| AMI | **Ubuntu Server 24.04 LTS**, 64-bit (x86) |
| Instance type | `t3.micro` |
| Key pair | **Proceed without a key pair**. You'll connect through Session Manager, so no SSH key exists to lose. |
| Network settings → Edit | default VPC, **Auto-assign public IP: Enable**. It's needed for *outbound* traffic only; inbound stays blocked. |
| Firewall | **Create security group** `medimind-sg`. **Remove the SSH rule** so it has **no inbound rules at all**. |
| Storage | 20 GiB **gp3**, Encrypted (on, because of B2) |
| Advanced → IAM instance profile | `medimind-ec2` |
| Advanced → Metadata version | **V2 only (token required)** |

Launch, then copy the **Instance ID**.

**B6. Check Session Manager.** Wait about 5 minutes, then Systems Manager
→ **Fleet Manager**: the instance shows **Online**. Or EC2 → select the
instance → **Connect** → *Session Manager* tab → **Connect**. A shell in
the browser means it's working. If it isn't Online after 10 minutes:
EC2 → Actions → Security → **Modify IAM role** → confirm `medimind-ec2`,
then reboot the instance.

**B7. Deploy document.** Systems Manager → Documents (under *Shared
resources* or *Change management*) → **Create document → Command or
Session**:
- Name: `MediMind-Deploy` (exactly; the workflow uses it)
- Target type: `/AWS::EC2::Instance`
- Document type: Command. Content: **YAML**, paste
  `deploy/aws/ssm-deploy-document.yaml` → Create document.

**B8. Let GitHub sign in to AWS.** IAM → Identity providers → **Add
provider**:
- OpenID Connect, Provider URL `https://token.actions.githubusercontent.com`
- Audience `sts.amazonaws.com` → Add provider.

This is done once per AWS account.

**B9. Deploy role.** IAM → Roles → **Create role**:
1. Trusted entity: **Custom trust policy** → paste
   `deploy/aws/github-oidc-trust.json` with `ACCOUNT_ID`, `GITHUB_OWNER`
   and `GITHUB_REPO` replaced (exact case, as in the GitHub URL) → Next.
2. Skip *Add permissions* → Next → name `medimind-github-deploy` → Create.
3. Open the role → Add permissions → **Create inline policy** → JSON →
   paste `deploy/aws/github-deploy-policy.json` with `ACCOUNT_ID` and
   `REGION` and `INSTANCE_ID` replaced → name `deploy` → Create.
4. Copy the role's **ARN**.

This role can run one document on one instance, and only from your
repository's `production` environment.

**B8–B9 on an AWS Free plan account.** Accounts on the AWS Free plan can't
add an identity provider ("Feature unavailable … activate advanced
features"). Either upgrade the account to the paid plan (Billing and Cost
Management → upgrade plan; unused credits carry over) and do B8–B9 as
written, or skip B8–B9 and use a deploy-only access key instead:

1. IAM → Users → **Create user** → name `medimind-github-deploy`. Leave
   *Provide user access to the AWS Management Console* **unchecked** →
   Next → *Attach policies directly*, select none → Next → Create user.
2. Open the user → Permissions → Add permissions → **Create inline
   policy** → JSON → paste `deploy/aws/github-deploy-policy.json` with
   `ACCOUNT_ID` and `REGION` and `INSTANCE_ID` replaced → name `deploy` → Create.
3. Security credentials → Access keys → **Create access key** → use case
   *Third-party service* (or *Application running outside AWS*) → Create.
   Copy the **Access key ID** and **Secret access key** now; the secret is
   shown only once. They go into GitHub in E1, nowhere else: not in the
   repository, chat or email.

The key can do exactly what the OIDC role could, so the risk if it leaks
is limited to "someone triggers a deploy of `main`". Still, it doesn't
expire: rotate it every few months (create a new key, update the GitHub
secrets, delete the old key), and delete it right away if it's ever
exposed. If you upgrade the account later, do B8–B9, add
`AWS_DEPLOY_ROLE_ARN`, and delete the access key and the two secrets;
the workflow switches to OIDC by itself.

---

## Part C — Cloudflare

**C1. Domain.** Cloudflare dashboard → medimap.online shows **Active**.
If it isn't added yet: **Add a domain** → Free plan → set the two
Cloudflare nameservers at your registrar → wait for Active.
- SSL/TLS → Edge Certificates: **Always Use HTTPS** on, Minimum TLS
  version **1.2**.
- Security → Bots: **Bot Fight Mode off**. It challenges non-browser
  clients, which would block Twilio's webhooks later.
- DNS → Records: if an old `A` or `CNAME` record exists for
  `medimind.medimap.online`, delete it. The tunnel creates its own.

**C2. Tunnel.** Zero Trust (one.dash.cloudflare.com) → Networks →
**Tunnels** (some accounts show it under *Networks → Connectors*) →
**Create a tunnel**:
1. Type **Cloudflared**, name `medimind` → Save.
2. On *Install and run a connector* pick **Docker** and copy only the
   token: the long string after `--token`. Don't run the command shown;
   the server's docker compose runs cloudflared. Next.
3. **Public hostname**:
   - Subdomain `medimind`, Domain `medimap.online`, Path empty
   - Service **HTTP**, URL `localhost:4000`
   - Save tunnel
   - The app's address is then **https://medimind.medimap.online**. It's also what
     `CLIENT_ORIGIN`, `APP_BASE_URL`, `PUBLIC_BASE_URL` and
     `PUBLIC_HEALTHCHECK_URL` in `backend/.env` must say (the template
     already does).

The tunnel shows **Inactive** until Part D starts cloudflared.

**C3. Email DNS for Resend.** Resend → Domains → **Add domain** →
`medimap.online`. For each record Resend shows (an MX and an SPF TXT on
`send`, a DKIM TXT on `resend._domainkey`, and an optional DMARC TXT on
`_dmarc`):
1. Cloudflare → DNS → **Add record**, same type, name and value.
2. Set Proxy status to **DNS only** (grey cloud).

Back in Resend, click **Verify** and wait for Verified. Then Resend →
API Keys → **Create**, permission *Sending access*. Use a new key rather
than the one shared in chat earlier, and delete that old key.

---

## Part D — First install on the server

**D1. Open a shell.** EC2 → instance → Connect → Session Manager →
Connect. Session Manager logs in as `ssm-user`; switch to the app user:

```bash
sudo -iu ubuntu
```

**D2. Read-only deploy key** (private repository only; for a public one,
clone with `https://github.com/GITHUB_OWNER/GITHUB_REPO.git` and skip
this):

```bash
ssh-keygen -t ed25519 -N '' -C medimind-server -f ~/.ssh/medimind_deploy && printf 'Host github.com\n  IdentityFile ~/.ssh/medimind_deploy\n  IdentitiesOnly yes\n' >> ~/.ssh/config && ssh-keyscan github.com >> ~/.ssh/known_hosts && cat ~/.ssh/medimind_deploy.pub
```

GitHub → repo → Settings → **Deploy keys** → Add deploy key → title
`medimind-server`, paste the key, leave **Allow write access unchecked**.
Test with `ssh -T git@github.com` ("successfully authenticated").

**D3. Clone and install:**

```bash
sudo mkdir -p /opt/medimind && sudo chown ubuntu:ubuntu /opt/medimind && git clone git@github.com:GITHUB_OWNER/GITHUB_REPO.git /opt/medimind
```

```bash
cd /opt/medimind && deploy/setup-server.sh
```

The script stops twice. Each time, fill something in and run
`deploy/setup-server.sh` again:

1. **Tunnel token.** `nano deploy/secrets/compose.env`, paste the token
   from C2 after `TUNNEL_TOKEN=`.
2. **Email and the rest of `backend/.env`.** The script has just created
   the file (database URI, JWT secrets, admin password are already
   generated). Run `nano backend/.env` and fill in:

| Variable | Value |
|---|---|
| `RESEND_API_KEY` | the new key from C3 (required: production won't start without email) |
| `MAIL_FROM` | `MediMind <no-reply@medimap.online>` |
| `OPS_ALERT_EMAIL` | the team's email |
| `BACKUP_BUCKET` | from B3 |
| `ADMIN_EMAIL` | the admin login; the password is generated (`grep ADMIN_PASSWORD backend/.env`) |
| `GROQ_API_KEY` | optional, for voice medication entry |

Don't create `backend/.env` yourself before the script does: it only
writes the file when there isn't one. If you already did, it stops and
tells you to move yours aside. `ls` hides files starting with a dot; use
`ls -a`. Leave `ALLOW_CONSOLE_DRIVERS=true` and `ENABLE_TEST_TOOLS=true` until
Twilio is set up. With them, verification codes show up in **Admin →
Test outbox**.

The full run takes about 10 minutes on a t3.micro. It:
- installs Docker, Node 24, PM2 and the AWS CLI
- generates the passwords and the MongoDB TLS certificates
- writes `backend/.env`
- starts MongoDB, Meilisearch and cloudflared
- builds and starts the app

It ends with `local health ok` and `public health ok`. Cloudflare now
shows the tunnel **Healthy**, and https://medimind.medimap.online loads. After
editing `backend/.env` later, run
`pm2 reload medimind --update-env && deploy/healthcheck.sh`.

**D4. Backups and monitoring:**

```bash
sudo touch /var/log/medimind-backup.log && sudo chown ubuntu /var/log/medimind-backup.log && ( crontab -l 2>/dev/null; echo '15 3 * * * /opt/medimind/deploy/backup.sh >> /var/log/medimind-backup.log 2>&1' ) | crontab - && deploy/backup.sh
```

```bash
cd /tmp && curl -fsSLO https://amazoncloudwatch-agent.s3.amazonaws.com/ubuntu/amd64/latest/amazon-cloudwatch-agent.deb && sudo dpkg -i amazon-cloudwatch-agent.deb && sudo /opt/aws/amazon-cloudwatch-agent/bin/amazon-cloudwatch-agent-ctl -a fetch-config -m ec2 -s -c file:/opt/medimind/deploy/cloudwatch-agent.json
```

Then, in CloudWatch → Alarms, add alarms on `MediMind` →
`disk_used_percent > 80` and `mem_used_percent > 90`, and on the EC2
`StatusCheckFailed` metric. Send them to the team's email through SNS.

---

## Part E — Connect GitHub to the server

**E1. Environment.** Repo → Settings → Environments → **New environment**
→ `production`:
- Deployment branches and tags: **Selected branches and tags** → add
  `main`.
- Optional: **Required reviewers**. Each deploy then waits for one
  teammate to click Approve.
- Environment variables → **Add variable** (these are variables, not
  secrets; neither value is sensitive):

| Variable | Value |
|---|---|
| `EC2_INSTANCE_ID` | Instance ID from B5 |
| `AWS_REGION` | optional; defaults to `ca-central-1`. |
| `AWS_DEPLOY_ROLE_ARN` | ARN from B9 (OIDC). Leave unset if you use an access key. |

- Only if you used the access key (Free plan): **Environment secrets** →
  Add secret `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY` with the
  values from the Free-plan steps under B9. Environment secrets are only
  given to jobs that pass the `main`-only rule above.

**E2. Protect `main`.** Settings → Rules → Rulesets → **New branch
ruleset**: name `main`, Enforcement **Active**, target **Include default
branch**, and turn on:
- Restrict deletions
- Block force pushes
- Require a pull request before merging
- Require status checks to pass: add `checks / backend` and
  `checks / frontend`

Whoever can merge to `main` can deploy, so this ruleset is the real
access control.

**E3. Security features.** Settings → Advanced Security (or *Code
security*): turn on **Dependabot alerts** and **Dependabot security
updates**. `.github/dependabot.yml` already schedules weekly update pull
requests.

---

## Part F — First deploy and daily use

**F1. First deploy.** Repo → Actions → **Deploy** → Run workflow →
branch `main` → Run. Expect:
- `checks / backend` and `checks / frontend` pass.
- In `deploy`, *Is the instance on?* says `Online`. *Deploy* shows the
  server output ending in `Deployed abc1234.`, and *Public health check*
  prints `"db":"up"…"dbTls":true`.

If something fails, see the deploy rows in the Troubleshooting table of
[deployment.md](deployment.md).

**F2. Day to day.**

| You want to | Do this |
|---|---|
| Ship a change | Branch → pull request (CI runs) → merge → it deploys |
| Redeploy, e.g. after starting the instance | Actions → Deploy → Run workflow |
| Undo a bad release | On the merged PR click **Revert** → merge the revert PR → it deploys the previous code. A failed health check already rolls back by itself. |
| See what's live | Repo home → **Deployments** (production), or the run summary |
| Power on/off for a test window | EC2 → Instance state → Start / Stop. Run `deploy/backup.sh` before stopping. |
| Server logs | Session Manager → `sudo -iu ubuntu` → `pm2 logs medimind`, or CloudWatch → Log groups → `/medimind/app` |
