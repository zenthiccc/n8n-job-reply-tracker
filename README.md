# Job Reply Tracker

**An AI-assisted inbox triage pipeline for a job search.** A self-hosted [n8n](https://n8n.io) workflow watches Gmail for replies to job applications, has an LLM classify and summarise each one, links it to the application it answers, logs it to Google Sheets and pushes it to my phone. Every morning at 8 it sends a digest of the replies I haven't dealt with yet.

> **In daily use since December 2026.** 10/10 on the labelled sample set · read-only Gmail access · no API keys or per-call AI costs · 33 offline tests.

**Jump to:** [Architecture](#architecture) · [Setup](#setup) · [Day-to-day use](#day-to-day-use) · [Troubleshooting](#troubleshooting) · [Privacy and security](#privacy-and-security)

![The n8n workflow: Gmail Trigger → Normalize + filter → Classify (bridge) → Job replies only → Collect reply → Get applications → Match application → Append to Sheet → Push to phone (ntfy)](docs/workflow.png)

## At a glance

| | |
|---|---|
| **Problem** | Replies to applications (interview invites, screening questions, test tasks, rejections, offers) arrive mixed in with newsletters, job alerts and receipts, some relayed through onlinejobs.ph. Deadlines in them are easy to miss. |
| **Solution** | An event-driven pipeline: Gmail → filter → LLM classification with a fixed JSON schema → deterministic matching to an applications log → Google Sheet + phone notification, plus a scheduled daily digest. |
| **What it shows** | Workflow automation in n8n · LLM integration with structured output and prompt-injection hardening · OAuth scope minimisation · data modelling in Google Sheets and Forms · testing low-code logic outside the tool · privacy-first handling of real personal data. |

## Tech stack

| Layer | Technology | Role |
|---|---|---|
| Orchestration | **n8n 3.5** (self-hosted), **Docker Compose** | Two workflows: the reply pipeline (Gmail Trigger, polling every minute) and the 08:00 digest (Schedule Trigger) |
| AI classification | **Antigravity CLI** (`agy -p`, headless, default) or **Claude Code CLI** (`claude -p`) | Sorts each email into 7 categories and extracts employer, summary and next step as JSON |
| AI bridge | **Python 3** (standard library only), **macOS launchd** | A local HTTP service (`127.0.0.1:8765`) that n8n calls, so the CLI can use the host's subscription login |
| Data | **Google Sheets** (Replies, Applications), **Google Forms** | Reply log, application log, `ARRAYFORMULA` columns for ids, reply counts and last reply |
| Email | **Gmail API** via OAuth 2.0, `gmail.readonly` scope only | Source of replies; the workflow can't send, label or delete mail |
| Notifications | **ntfy** (ntfy.sh + phone app) | Per-reply push and the morning digest |
| Logic and tests | **JavaScript** (n8n Code nodes), **Node.js** (`node:assert`, no packages), **Python `unittest`**, **Bash** | Normalising, matching and digest code, run offline against synthetic data straight from the workflow JSON |

## Architecture

```mermaid
flowchart TB
    subgraph Google["Google · OAuth 2.0"]
        direction LR
        Form["Google Form"]
        Sheet[("Google Sheet")]
        Gmail[("Gmail")]
    end

    subgraph Mac["Host machine · macOS"]
        direction LR
        subgraph Docker["Docker · n8n"]
            Reply["Reply workflow"]
            Digest["Digest workflow"]
        end
        Bridge["Classify bridge<br/>Python"]
        CLI["agy -p"]
    end

    LLM(["LLM"])
    Ntfy(["ntfy.sh"])
    Phone["Phone"]

    Form -- "applications" --> Sheet
    Gmail -- "new mail<br/>(read-only)" --> Reply
    Reply -- "POST /classify" --> Bridge
    Bridge --> CLI
    CLI --> LLM
    Sheet -- "applications" --> Reply
    Reply -- "new row" --> Sheet
    Sheet -- "open replies<br/>08:00" --> Digest
    Gmail -- "your replies?<br/>(read-only)" --> Digest
    Digest -- "mark replied" --> Sheet
    Reply -- "push" --> Ntfy
    Digest -- "digest" --> Ntfy
    Ntfy --> Phone
```

**One email, end to end:**

```mermaid
sequenceDiagram
    autonumber
    participant G as Gmail
    participant N as n8n
    participant B as Bridge
    participant L as agy -p
    participant S as Sheet
    participant P as Phone

    N->>G: Poll: new inbox mail since the last cursor
    G-->>N: Message (headers + raw body)
    N->>N: Normalize + filter (plain text, 4,000 chars, onlinejobs.ph rules)
    N->>B: POST /classify {sender, subject, body}
    B->>L: Prompt (email as data, JSON schema, tools disabled)
    L-->>B: {category, confidence, employer, summary, next_step}
    B-->>N: Validated JSON
    alt not_job_related
        N->>N: Drop
    else job reply
        N->>S: Read Applications (once per run)
        N->>N: Match application (email → domain → company → role)
        N->>S: Append row to Replies
        N->>P: Push "interview: Brightloop Labs"
    end
```

## Key design decisions

- **LLM through a local bridge instead of an API node.** The headless CLI runs on an existing Claude (or Google) subscription, so there are no API keys and no per-call cost. n8n runs in Docker and can't use the host's CLI login, so a small standard-library Python service on the host does the call. Swapping in n8n's Text Classifier node with an API key is a one-node change (see below).
- **Structured output, untrusted input.** Email text is treated as data: the CLI runs with all tools disabled (`claude --tools ""`) or in plan mode (`agy`), in an empty temporary folder, and the bridge only passes on JSON that matches a fixed schema. n8n never executes model output.
- **Deterministic matching, not AI matching.** Replies are linked to applications by ordered, explainable rules (contact email, company domain, company name, role in the subject). Ambiguous matches are left empty rather than guessed, and the digest flags them.
- **Least privilege.** Gmail access is limited to `gmail.readonly`; the Google client runs in Google's Personal mode (one account, no unverified-app screen, no 7-day token expiry). Secrets (ntfy topic, Sheet ID) live in `.env` and reach the workflow through `$env`, so the exported JSON is safe to commit.
- **Fail-safe defaults.** If classification fails, the reply is still logged and pushed as `unclassified`; if the Applications tab can't be read, replies are logged unmatched. Restarts never re-send old mail: the trigger keeps a cursor of the last message it handled.
- **Testable low-code.** `scripts/test_workflows.mjs` pulls the JavaScript out of the workflow JSON and runs it against synthetic replies and applications, so the matching, fallback and digest logic is tested without n8n running. `scripts/test_bridge.py` covers the bridge's parsing, prompt fencing, retry and HTTP errors without calling a CLI.

## Screenshots

![The Replies tab with six made-up replies (interview, screening question, test task, rejection, offer, other), each with its matched application and application_id; the offer from Northpeak has none](docs/sheet.png)

![The Applications tab, filled from the Google Form: company, role, where, job link, contact email and notes, plus the formula columns id, replies and last_reply](docs/applications.png)

![The morning digest workflow: Every day at 08:00 (or Run now from the CLI) → Read replies → Open replies → Push digest (ntfy)](docs/digest.png)

*All screenshots use made-up data from [`samples/`](samples/) in a demo copy of the Sheet.*

## How it works in detail

1. **Gmail Trigger** checks the inbox every minute (search `in:inbox -category:promotions -category:social -category:forums`, read and unread).
2. **Normalize + filter** (Code node) pulls out sender, Reply-To, subject and the plain-text body (trimmed to 4,000 characters). It drops onlinejobs.ph mail unless it's an employer message relayed through the site's contact form.
3. **Classify (bridge)** sends that to a small HTTP service on the host, [`scripts/classify_bridge.py`](scripts/classify_bridge.py). The service runs headless `agy -p` (Antigravity CLI) or `claude -p` (Claude Code) and returns JSON with a fixed schema: `category`, `confidence`, `employer`, `summary` and `next_step`.
   If the call fails (bridge down, CLI logged out, rate limit), the bridge has already retried once; the node then continues instead of failing, and the reply goes on as `unclassified` with the error in its summary. Nothing is lost: the Gmail Trigger never offers the same email twice.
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

A second workflow, **morning digest**, runs at 08:00 (Asia/Manila). It reads the Replies tab, looks up each reply still at status `new` in Gmail to check whether you've already answered in the same thread, updates answered rows in the Sheet (`status` → `replied`, plus `replied_at` and your quote-stripped `my_reply`), and pushes one notification listing the unanswered ones, oldest first, with their age, next step and "(no application)" where none matched; tapping it opens the Sheet. You can still change a reply's `status` by hand (`done`, `waiting`…) to drop it from the digest. Nothing open means no push (answered rows are still updated in the Sheet).

You log applications with a Google Form ("Job application log") whose answers land in the **Applications** tab. Formulas there show each application's `id`, how many `replies` it has and its `last_reply`. n8n only reads that tab, never writes to it.

Categories: `interview`, `screening_question`, `test_task`, `rejection`, `offer`, `other_job_reply`, plus `unclassified` when classification failed.

### Why a bridge instead of an n8n AI node

The classification runs on your existing Claude or Google subscription through the logged-in CLI, so there's no API key and no per-call cost. n8n runs in Docker and can't use the CLI logins on the host, so the bridge sits on the host, listens on `127.0.0.1:8765` and n8n calls it at `http://host.docker.internal:8765/classify`.

To use an API key instead, replace the **Classify (bridge)** node with n8n's **Text Classifier** (or **Information Extractor**) node and a chat-model sub-node (Anthropic, OpenAI, Gemini…). Downstream nodes only need `category`, `employer`, `summary` and `next_step`.

### Accuracy

On the 10 made-up emails in [`samples/`](samples/) (one per category, plus 4 that aren't job replies, two of them onlinejobs.ph mail), both CLIs scored **10/10**. `agy` took about 21 s per email and `claude` about 6 s ([results](samples/RESULTS.md)). `agy` is the default.

## Requirements

- macOS with **Docker Desktop**. The bridge is installed as a macOS launch agent. On Linux, run `python3 scripts/classify_bridge.py serve` under systemd instead.
- **Python 3.9+** (standard library only).
- **Antigravity CLI** (`agy`), logged in with a Google account, **or** **Claude Code** (`claude`), logged in with a Claude subscription.
- A **Google account** (Gmail, Sheets, Forms) and a free Google Cloud project for the OAuth client (created in step 4).
- The **ntfy** app on your phone (free, no account).

## Setup

### 1. Configure

```sh
git clone <this repo> && cd Job-Reply-Tracker
cp .env.example .env
# Give the push topic a hard-to-guess name: anyone who knows it can send you notifications or read them.
sed -i '' "s/^NTFY_TOPIC=.*/NTFY_TOPIC=jrt-$(openssl rand -hex 12)/" .env
```

`AI_CLI` in `.env` picks `agy` (default) or `claude`.

### 2. Start the classify bridge

```sh
agy login --status                  # or: claude -p "say ok"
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

### 4. Create the Google OAuth client (Personal mode)

In the [Google Cloud console](https://console.cloud.google.com):

1. Open **Google Auth Platform → Personal mode onboarding** ([direct link](https://console.cloud.google.com/auth/overview/personal)). It creates a new project and an OAuth client that only your own Google account can use. Such a client needs no verification, shows no "unverified app" screen, and its logins don't expire after 7 days.
2. Choose **Web application**, give it a name, and add the authorized redirect URI `http://localhost:5678/rest/oauth2-credential/callback`. Tick the User Data Policy box and click **Continue**.
3. Copy the client ID and secret from the dialog. Google shows the secret only once; **Download JSON** keeps a copy. Keep both out of the repo.
4. In the new project (Google names it `personal-mode-app`), **APIs & Services → Library**: enable the **Gmail API**, the **Google Sheets API** and the **Google Drive API**. Sheets needs Drive.

*Alternative:* a classic **External** app in **Testing** with yourself as a test user also works, but its logins expire every 7 days, and moving it to production needs a public home page and privacy policy.

### 5. Add the credentials in n8n

Do this twice in n8n (**Overview → Credentials → Create credential**), once for **Gmail OAuth2 API** and once for **Google Sheets OAuth2 API**:

1. Paste the client ID and secret.
2. **Gmail only:** turn on **Custom Scopes** and replace **Enabled Scopes** with `https://www.googleapis.com/auth/gmail.readonly`. The workflow only reads mail, so n8n doesn't need n8n's default full access (read, send, delete).
3. Click **Sign in with Google**.
4. Allow access. For Gmail, the list should only mention reading your email. (With a Testing-mode app instead of Personal mode, click **Continue** on "Google hasn't verified this app" first.)

### 6. Create the Sheet and the application Form

1. Create a Google Sheet, for example "Job replies", and rename its first tab to **Replies**.
2. Copy this line and paste it into cell A1 of **Replies** (pasting splits it into 14 columns; typing it doesn't):

   ```
   received_at	from	employer	subject	category	confidence	summary	next_step	gmail_link	status	application	application_id	replied_at	my_reply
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
- **Morning digest:** Google Sheets in **Read replies** and **Mark replied in Sheet**; Gmail in **Gmail: find thread**, **Gmail: thread messages** and **Gmail: get my reply**.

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

Offline tests, no packages needed: `node scripts/test_workflows.mjs` (Node 18+) runs the Code nodes straight from the workflow JSON; `python3 scripts/test_bridge.py` tests the bridge without calling a CLI.

## Day-to-day use

### 1. Log each application

Right after you apply, fill in the **Job application log** Form (add its link to your phone's home screen):

| Field | Why it matters |
|---|---|
| **Company**, **Role** | Required. Shown in pushes and the digest; the fallback for matching (company name or role in the reply's subject). |
| **Contact email** | The strongest match: a reply from this exact address, or from the same company domain, is linked for certain. Use the recruiter's or hiring manager's address when you have it. |
| **Job link** | A link on the company's own site also matches by domain. Job-board links (LinkedIn, Indeed, onlinejobs.ph…) don't. |
| **Where**, **Notes** | For you; not used for matching. |

The **Applications** tab then shows each application's `id`, how many `replies` it got and its `last_reply`. Its `status` column is yours (for example *applied*, *interviewing*, *closed*).

### 2. When a reply arrives

Within about a minute you get a push, for example:

> **interview: Brightloop Labs**
> Brightloop Labs invites you to a 30-minute video call.
> Next: Reply with a time for Wed 16 Dec
> Application: Brightloop Labs – Automation Specialist

- **Tap it** to open the email in Gmail. Interviews, offers, test tasks, screening questions and `unclassified` replies come at high priority; rejections and other replies at normal priority.
- The same reply is a new row in the **Replies** tab with status `new`.
- **"No matching application"** means the application wasn't logged, or two applications fit equally well. To link it yourself, copy the application's `id` into the row's `application_id`; its `replies` count updates and the morning digest stops flagging it "(no application)".
- **`unclassified`** means the AI step failed (the reason is in the summary). Open the email and set the `category` by hand; see troubleshooting below if it keeps happening.
- Newsletters, job alerts, receipts and "we received your application" confirmations never reach the Sheet or your phone.

### 3. The morning digest

At 08:00 one push lists every reply still at status `new`, oldest first, with its age and next step, for example `• test task – Quillstack (3d): Send the Loom walkthrough by Fri (no application)`. Tapping it opens the Sheet. Any reply you've already answered from this Gmail account in the same thread is automatically updated in the Sheet (`status` → `replied`, `replied_at`, and `my_reply` with the quoted previous email stripped), left out of the open list, and counted on a last line such as `+2 marked "replied" in the Sheet`. A reply sent from another address or in a new thread isn't detected. You can still change `status` by hand (`done`, `waiting`…) at any time. No open replies, no push.

### 4. Keep it running

- It works while the Mac is awake and Docker Desktop is open. The bridge starts at login.
- Mail that arrives while n8n is stopped, read or not, is picked up once when it starts again (up to 10 per poll). Restarts don't re-send old mail: the trigger remembers the time of the last message it handled.
- **Google logins:** with a Personal-mode client they don't expire on a schedule. With a Testing-mode app they expire every 7 days: when runs fail with an auth error, open each credential in n8n and sign in again.
- Times are written in `Asia/Manila`. Change `GENERIC_TIMEZONE` and `TZ` in `docker-compose.yml`, the zone in the **Append to Sheet** `received_at` expression, both workflows' timezone setting, and the `+08:00` offset in the digest's **Open replies** node.
- After editing a workflow in n8n, run the two test scripts and `scripts/export.sh` and commit `workflows/`. The script strips the owner block, timestamps and version IDs. It refuses to export if any test data is pinned, or if the file contains a gmail/yahoo/icloud/outlook/hotmail address.

Quick health check:

```sh
docker ps --filter name=n8n --format '{{.Status}}'   # "Up …"
curl -s localhost:8765/health                         # {"ok": true, "cli": "agy"}
```

Every run is listed under each workflow's **Executions** tab in n8n (http://localhost:5678).

### Troubleshooting

| Symptom | Likely cause | Fix |
|---|---|---|
| No pushes and no new rows | Docker Desktop closed or the Mac was asleep | Open Docker Desktop. n8n restarts by itself and picks up the mail it missed, once. |
| Pushes say `unclassified` with "ECONNREFUSED" | The bridge isn't running | `scripts/install_bridge_agent.sh`, then check `~/Library/Logs/job-reply-bridge.log` |
| `unclassified` with "agy exited…" or a login message | The CLI's login expired or hit a limit | Run `agy login --status` in Terminal (or `claude -p "say ok"`) and sign in again |
| Failed runs mentioning Google auth | The Google sign-in was revoked or expired | In n8n, open the Gmail or Google Sheets credential and click **Sign in with Google** |
| Rows appear but the phone stays quiet | The ntfy app isn't subscribed to the topic | Subscribe to the `NTFY_TOPIC` from `.env` on `ntfy.sh` |
| Replies land with no application | The application wasn't logged, or the contact email is missing | Log it in the Form (with the contact email if you have it) and fill in `application_id` on the existing row |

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
| `scripts/test_bridge.py` | Offline tests for the bridge (parsing, prompt fencing, retry, HTTP errors) |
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
