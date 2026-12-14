# Job Reply Tracker

A self-hosted [n8n](https://n8n.io) workflow that watches Gmail for replies to job applications. It has an AI CLI sort and summarise each reply, logs it to a Google Sheet next to the application it answers, and sends a push notification to your phone. Every morning at 8 it pushes a digest of the replies you haven't handled yet. Everything else in the inbox is ignored.

![The n8n workflow: Gmail Trigger → Normalize + filter → Classify (bridge) → Job replies only → Collect reply → Get applications → Match application → Append to Sheet → Push to phone (ntfy)](docs/workflow.png)

![The Replies tab with six made-up replies (interview, screening question, test task, rejection, offer, other), each with its matched application and application_id; the offer from Northpeak has none](docs/sheet.png)

![The Applications tab, filled from the Google Form: company, role, where, job link, contact email and notes, plus the formula columns id, replies and last_reply](docs/applications.png)

![The morning digest workflow: Every day at 08:00 (or Run now from the CLI) → Read replies → Open replies → Push digest (ntfy)](docs/digest.png)

*All screenshots use made-up data from [`samples/`](samples/) in a demo copy of the Sheet.*

## How it works

1. **Gmail Trigger** checks the inbox every minute (search `in:inbox -category:promotions -category:social -category:forums`, read and unread).
2. **Normalize + filter** (Code node) pulls out sender, Reply-To, subject and the plain-text body (trimmed to 4,000 characters). It drops onlinejobs.ph mail unless it's an employer message relayed through the site's contact form.
3. **Classify (bridge)** sends that to a small HTTP service on the host, [`scripts/classify_bridge.py`](scripts/classify_bridge.py). The service runs headless `claude -p` (Claude Code) or `agy -p` (Antigravity CLI) and returns JSON with a fixed schema: `category`, `confidence`, `employer`, `summary` and `next_step`.
4. **Job replies only** drops `not_job_related` (newsletters, job alerts, receipts, everything else).
5. **Collect reply** (Code node) puts the email fields and the bridge's verdict into one record.
6. **Get applications** reads the Sheet's **Applications** tab once per run, and **Match application** (Code node) links each reply to the application it answers. The first rule that hits wins:
   1. the sender's address (Reply-To for onlinejobs.ph) is the application's contact email;
   2. the sender's company domain matches the contact email's or the job link's (free mail and job boards don't count);
   3. the company name matches the employer the bridge found, or appears in the subject;
   4. the role appears in the subject (onlinejobs.ph subjects are `<job title> - <your name>`).
   Rules 3 and 4 only count when exactly one application fits. No match leaves the application empty.
7. **Append to Sheet** adds a row to the **Replies** tab: received_at, from, employer, subject, category, confidence, summary, next_step, gmail_link, status (`new`), application ("Company – Role") and application_id.
8. **Push to phone (ntfy)** sends a notification titled, for example, "interview: Brightloop Labs", with the summary, the next step and the matched application. Tapping it opens the email in Gmail.

A second workflow, **morning digest**, runs at 08:00 (Asia/Manila). It reads the Replies tab and pushes one notification listing every reply still at status `new`, oldest first, with its age, next step and "(no application)" where none matched; tapping it opens the Sheet. Change a reply's status (to `done`, for example) to drop it from the digest. Nothing open means no push.

You log applications with a Google Form ("Job application log") whose answers land in the **Applications** tab. Formulas there show each application's `id`, how many `replies` it has and its `last_reply`. n8n only reads that tab, never writes to it.

Categories: `interview`, `screening_question`, `test_task`, `rejection`, `offer`, `other_job_reply`.

### Why a bridge instead of an n8n AI node

The classification runs on your existing Claude or Google subscription through the logged-in CLI, so there's no API key and no per-call cost. n8n runs in Docker and can't use the CLI logins on the host, so the bridge sits on the host, listens on `127.0.0.1:8765` and n8n calls it at `http://host.docker.internal:8765/classify`.

To use an API key instead, replace the **Classify (bridge)** node with n8n's **Text Classifier** (or **Information Extractor**) node and a chat-model sub-node (Anthropic, OpenAI, Gemini…). Downstream nodes only need `category`, `employer`, `summary` and `next_step`.

### Accuracy

On the 10 made-up emails in [`samples/`](samples/) (one per category, plus 4 that aren't job replies, two of them onlinejobs.ph mail), both CLIs scored **10/10**. `claude` took about 6 s per email and `agy` about 21 s ([results](samples/RESULTS.md)). `claude` is the default.

## Requirements

- macOS with **Docker Desktop**. The bridge is installed as a macOS launch agent. On Linux, run `python3 scripts/classify_bridge.py serve` under systemd instead.
- **Python 3.9+** (standard library only).
- **Claude Code** (`claude`), logged in with a Claude subscription, **or** **Antigravity CLI** (`agy`), logged in with a Google account.
- A **Google account** (Gmail and Sheets) and a Google Cloud project (free) for the OAuth client.
- The **ntfy** app on your phone (free, no account).

## Setup

### 1. Configure

```sh
git clone <this repo> && cd Job-Reply-Tracker
cp .env.example .env
# Give the push topic a hard-to-guess name: anyone who knows it can send you notifications or read them.
sed -i '' "s/^NTFY_TOPIC=.*/NTFY_TOPIC=jrt-$(openssl rand -hex 12)/" .env
```

`AI_CLI` in `.env` picks `claude` (default) or `agy`.

### 2. Start the classify bridge

```sh
claude -p "say ok"                  # or: agy login --status
scripts/install_bridge_agent.sh     # launch agent: starts at login, restarts if it stops
curl -s localhost:8765/health
python3 scripts/classify_bridge.py classify samples/*.txt   # optional accuracy check
```

The log is `~/Library/Logs/job-reply-bridge.log` (request lines only, never email text). After changing `.env`, run the install script again. `scripts/install_bridge_agent.sh uninstall` removes the agent.

With `agy`, log in from the same kind of session that runs the bridge. From a local Terminal `agy` stores its login in the Keychain; over SSH it uses a file (`agy login --no-browser`). Each login is invisible to the other kind of session.

### 3. Start n8n

```sh
docker compose up -d
```

Open http://localhost:5678 and create the owner account. It's a local login only. The first time, n8n shows a short survey and offers a free license key: both are optional.

### 4. Create the Google OAuth client

In the [Google Cloud console](https://console.cloud.google.com):

1. Create a project, for example `job-reply-tracker`.
2. **APIs & Services → Library:** enable the **Gmail API**, the **Google Sheets API** and the **Google Drive API**. Sheets needs Drive.
3. **Google Auth Platform:**
   - Set up the consent screen with Audience **External**.
   - Leave it in **Testing**.
   - Add your own Gmail address as a **test user**.
4. **Clients → Create client**, type **Web application**, authorized redirect URI `http://localhost:5678/rest/oauth2-credential/callback`. Keep the client ID and secret for the next step, and out of the repo.

### 5. Add the credentials in n8n

Do this twice in n8n (**Overview → Credentials → Create credential**), once for **Gmail OAuth2 API** and once for **Google Sheets OAuth2 API**:

1. Paste the client ID and secret.
2. **Gmail only:** turn on **Custom Scopes** and replace **Enabled Scopes** with `https://www.googleapis.com/auth/gmail.readonly`. The workflow only reads mail, so n8n doesn't need n8n's default full access (read, send, delete).
3. Click **Sign in with Google**.
4. On "Google hasn't verified this app", click **Continue**. That's expected for your own app in Testing. For Gmail, the access list should only mention reading your email.

### 6. Create the Sheet and the application Form

1. Create a Google Sheet, for example "Job replies", and rename its first tab to **Replies**.
2. Copy this line and paste it into cell A1 of **Replies** (pasting splits it into 12 columns; typing it doesn't):

   ```
   received_at	from	employer	subject	category	confidence	summary	next_step	gmail_link	status	application	application_id
   ```

3. Create a Google Form, for example "Job application log", with these questions. Their titles become the column headers, so keep them exact:
   - **Company** (short answer, required)
   - **Role** (short answer, required)
   - **Where** (dropdown, for example: onlinejobs.ph, LinkedIn, Indeed, JobStreet, Company site, Referral, Other)
   - **Job link** (short answer)
   - **Contact email** (short answer)
   - **Notes** (paragraph)
4. In the Form: **Responses → Link to Sheets → Select existing spreadsheet**, and pick your Sheet. This adds a tab "Form Responses 1".
5. In the Sheet, rename that tab to **Applications**. If it shows up as a table (coloured header with a table name), open the table menu and choose **Revert to unformatted data**: header formulas don't work inside a table.
6. Paste these into **Applications**. They use whole columns on purpose: the Form inserts each answer as a new row, which would shift `B2:B`-style references.
   - H1: `=ARRAYFORMULA(IF(ROW(B:B)=1,"id",IF(B:B="",,IF(A:A="","R"&ROW(B:B),"A"&TEXT(A:A,"yymmddhhmmss")))))`
   - I1: `=ARRAYFORMULA(IF(ROW(H:H)=1,"replies",IF(H:H="",,COUNTIF(Replies!L:L,H:H))))`
   - J1: `=ARRAYFORMULA(IF(ROW(H:H)=1,"last_reply",IF(H:H="",,IFERROR(VLOOKUP(H:H,SORT({Replies!L2:L,Replies!E2:E&" ("&TEXT(Replies!A2:A,"yyyy-mm-dd")&")",ROW(Replies!L2:L)},3,FALSE),2,FALSE),""))))`
   - K1: `status` (yours to fill in by hand)
7. **Publish** the Form. Under **Manage**, set **Responder view** to **Restricted** if only you should be able to fill it in. Add the responder link to your phone's home screen.
8. Copy the Sheet's ID from its URL (between `/d/` and `/edit`) into `JRT_SHEET_ID=` in `.env`.
9. Restart n8n so it picks up the ID: `docker compose up -d`.

### 7. Import and publish the workflows

```sh
docker exec -u node n8n n8n import:workflow --separate --input=/home/node/workflows/
```

This imports **Job Reply Tracker** and **Job Reply Tracker – morning digest**. In each, pick your credentials (the IDs in the JSON are from the original install), then save and **Publish**:

- **Job Reply Tracker:** Gmail in **Gmail Trigger**; Google Sheets in **Get applications** and **Append to Sheet**.
- **Morning digest:** Google Sheets in **Read replies**.

### 8. Subscribe on your phone

In the ntfy app, tap **+** and subscribe to the topic from `.env` (`grep NTFY_TOPIC .env`) on the default server, `ntfy.sh`.

### 9. Test

Send yourself a made-up interview invite, for example:

> Subject: JRT test. Hi, thanks for applying for the Automation Specialist role at Brightloop Labs. Could you join a 30-minute video call on Thursday at 10am? Please confirm by Wednesday.

Within about a minute you should get one new Sheet row and one notification ("interview: Brightloop Labs"). An unrelated email should produce neither. Runs show under the workflow's **Executions** tab.

To test the matching, first submit a made-up application through the Form (company "Brightloop Labs"): the reply's row then gets its `application_id`, and the application's `replies` goes to 1. To see the digest without waiting for 8:00:

```sh
docker exec -e N8N_RUNNERS_BROKER_PORT=5690 -u node n8n n8n execute --id=jrtMorningDigest1
```

(The separate broker port avoids clashing with the running n8n.)

The matching and digest code is also tested offline, straight from the workflow JSON: `node scripts/test_workflows.mjs` (Node 18+, no packages).

## Running it

- It works while the Mac is awake and Docker Desktop is open. The bridge starts at login.
- Mail that arrives while n8n is stopped, read or not, is picked up once when it starts again (up to 10 per poll). Restarts don't re-send old mail: the trigger remembers the time of the last message it handled.
- **Google logins expire every 7 days** while the OAuth app is in Testing. When runs fail with an auth error, open each credential in n8n and sign in again. Publishing the app would avoid this, but Gmail scopes then need Google's verification.
- Times are written in `Asia/Manila`. Change `GENERIC_TIMEZONE` and `TZ` in `docker-compose.yml`, the zone in the **Append to Sheet** `received_at` expression, both workflows' timezone setting, and the `+08:00` offset in the digest's **Open replies** node.
- After editing a workflow in n8n, run `node scripts/test_workflows.mjs` and `scripts/export.sh` and commit `workflows/`. The script strips the owner block, timestamps and version IDs. It refuses to export if any test data is pinned, or if the file contains a gmail/yahoo/icloud/outlook address.

## Privacy and security

- **What leaves your machine:** for each email that passes the inbox search and the filter, the sender, the subject and up to 4,000 characters of body text go to Anthropic (`claude`) or Google (`agy`) under your account. `claude` runs with `--no-session-persistence`. `agy` keeps each call as a conversation under `~/.gemini/antigravity-cli/`. Only job replies reach the Sheet and ntfy.sh. The digest push carries the employer names and next steps of open replies, and a link to the (private) Sheet.
- **Gmail access:** the Gmail credential is limited to `gmail.readonly` (setup step 5), so n8n's token can read mail but not send, label, archive or delete it. The workflow has no mail-changing node either. n8n's default for this credential is full Gmail access; leave Custom Scopes on.
- **Prompt injection:** email text is untrusted.
  - The bridge runs `claude` with all tools disabled (`--tools ""`) and `agy` in plan mode, each in an empty temporary folder.
  - The prompt treats the email as data.
  - Only JSON matching a fixed schema comes back, and n8n never executes it.
- **Secrets stay in `.env`** (git-ignored): the ntfy topic and the Sheet ID. The workflow reads them with `$env`, so they never appear in the exported JSON. OAuth secrets live only in n8n's encrypted credential store.
- **Test data is synthetic:** `samples/` uses made-up people and `example.com` domains.

## Repository layout

| Path | What |
|---|---|
| `workflows/jrtGmailReplies1.json` | The reply workflow (source of truth) |
| `workflows/jrtMorningDigest1.json` | The 08:00 digest workflow |
| `scripts/test_workflows.mjs` | Runs the Code nodes from the JSON on synthetic data |
| `scripts/classify_bridge.py` | Host-side classifier: HTTP `POST /classify`, plus `classify FILE...` for tests |
| `scripts/install_bridge_agent.sh` | Installs or removes the bridge's macOS launch agent |
| `scripts/export.sh` | Exports the workflows from n8n and cleans them |
| `samples/` | 10 synthetic emails and the accuracy results |
| `docker-compose.yml`, `.env.example` | n8n container and settings |
| `PLAN.md` | Design notes, verified n8n facts, gotchas, milestones |

## Tools and licences

- n8n: Sustainable Use License (self-hosting for your own use is allowed).
- Claude Code (`claude`) and Antigravity CLI (`agy`): used under your own subscription's terms.
- ntfy: Apache-2.0 / GPLv2.
