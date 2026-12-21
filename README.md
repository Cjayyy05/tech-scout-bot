# Tech Scout Bot

Tech Scout AI finds GitHub projects and Hacker News stories for short tech videos. Each morning, Gemini ranks fresh sources and the bot sends up to three pitches to a private Discord channel.

Choose **Write Script** on a pitch or use `/script` with a public URL. The bot turns the source into three opening hooks, a 45-second narration, B-roll suggestions, and tags. It saves the brief to Google Sheets and posts a Markdown copy in Discord.

The repository includes workflow templates and a blank [configuration example](.env.example). To run your own instance, use your own API keys and Discord application. Keep your filled-in `.env`, service account files, and n8n credential exports out of Git.

**Stack** · self-hosted n8n Community Edition · TypeScript · Node.js · discord.js · Fastify · Gemini · Zod · better-sqlite3 · Google Sheets · Docker Compose

## Architecture

```mermaid
flowchart LR
  D[Discord commands] --> B[Bot service]
  B -->|Authenticated POST| S[01 Daily Tech Scout]
  T[09:00 Kuala Lumpur] --> S
  S --> G[GitHub Search + HN]
  G --> S
  S -->|Check, score, validate, reserve| B
  B <--> DB[(SQLite)]
  B <--> AI[Gemini]
  S -->|Up to three separate runs| A{Discord approval}
  A -->|Write Script| W[02 Script Writer]
  A -->|Skip or 24 hours| DB
  B -->|/script| W
  U[Authenticated webhook] --> W
  W -->|Read, generate, validate| B
  W --> L[Google Sheets]
  L --> P[Bot posts preview + brief.md]
  S -. failure .-> E[03 Error Handler]
  W -. failure .-> E
  E --> DB
  E --> H[Discord bot-health]
```

### How a day runs

1. [Daily Tech Scout](workflows/01_daily_tech_scout.json) runs at **09:00 Asia/Kuala_Lumpur** or on `/scout`. It joins the [GitHub Search API](https://docs.github.com/en/rest/search/search#search-repositories) with the first 15 [Hacker News top stories](https://github.com/HackerNews/API). It considers 20 new repositories created since the seven-day cutoff, plus 60 recently pushed repositories with 100–50,000 stars. The GitHub branch excludes forks, archives and missing or unrecognized license IDs. Verify license terms before using project assets.
2. SQLite keeps the first observed star count per UTC day for each recently pushed project. A rising candidate needs at least ten new stars versus its earliest observation in the trailing week. Growth starts at zero on the first run. This sample cannot identify every trending repository.
3. The bot canonicalizes GitHub deep links, removes tracking parameters, and checks SQLite. Up to ten unseen candidates across the three lists get scored individually. Scores below four are discarded. Ties favor stronger demo potential. A transaction reserves up to three URLs in rank order. Discarded and unselected candidates remain eligible later.
4. Each pitch uses native Discord buttons. The companion checks the owner ID, server and channel. SQLite allows one decision per message within 24 hours. **Write Script** calls the authenticated script webhook. **Skip** closes the pitch.
5. [Script Writer](workflows/02_script_writer.json) reads a public README or article, asks Gemini for a grounded brief, and validates it. Sheets receives one raw row. Discord receives a preview, three hooks, visual cues, tags and the complete `brief.md`. Manual requests may intentionally revisit a URL.
6. [Error Handler](workflows/03_error_handler.json) records production failures and sends a red embed with the workflow, failed node, sanitized message and execution link when available. A database logging failure still allows the native Discord alert to run.

## Local quickstart

Use Docker Engine with Compose v2 or Docker Desktop in Linux container mode. Native tests use Node.js 22.19+ and npm. Run commands from the repository root.

### 1. Prepare secrets

Copy `.env.example` to `.env` once. In PowerShell use `Copy-Item .env.example .env`. On Linux use `cp .env.example .env && chmod 600 .env`. Generate three separate values for `N8N_ENCRYPTION_KEY`, `INTERNAL_SECRET` and `WEBHOOK_SECRET`. Run this once per value.

```sh
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

Back up the encryption key separately. Losing it can make stored n8n credentials unreadable. Keep the two request secrets distinct. The Compose file passes a limited set of variables to each container. Expressions use [n8n environment access](https://docs.n8n.io/hosting/configuration/environment-variables/security/), so grant editor access only to trusted operators.

### 2. Connect Discord

1. Create an application in the [Discord Developer Portal](https://discord.com/developers/applications). Under **Bot**, generate a token and put the raw value in `DISCORD_BOT_TOKEN`. Leave the Interactions Endpoint URL empty. The companion receives commands over the Gateway.
2. The client requests only the [Guilds intent](https://docs.discord.com/developers/events/gateway#gateway-intents). Leave privileged Message Content, Server Members and Presence intents off.
3. Under **Installation**, enable Guild Install with `bot` and `applications.commands`. Grant View Channel, Send Messages, Embed Links and Attach Files. Install the app in your server. Use a private editorial channel and a separate private `#bot-health`. Verify the bot's effective channel permissions.
4. Enable Developer Mode in Discord settings. Copy the server ID into `DISCORD_GUILD_ID`, the editorial channel ID into `DISCORD_CHANNEL_ID`, and the health channel ID into `DISCORD_HEALTH_CHANNEL_ID`. Keep IDs as strings. Set `DISCORD_OWNER_ID` to the personal user ID of the server owner. Set Install Link to None and turn Public Bot off after installation. Commands default to administrators, and the bot rejects every ID except the owner, including other administrators. `/script` and `/scout` have a combined limit of three requests per minute per bot process.

### 3. Connect Gemini, GitHub and Sheets

- Create a key in [Google AI Studio](https://aistudio.google.com/apikey). Set `GEMINI_API_KEY`. The default is [Gemini 3.1 Flash-Lite](https://ai.google.dev/gemini-api/docs/models/gemini-3.1-flash-lite). Override `GEMINI_MODEL` with a compatible GenerateContent model supporting JSON Schema. Check project quotas and billing before enabling the schedule. Submitted public content goes to Gemini.
- A public-repository, read-only `GITHUB_TOKEN` is recommended for shared IPs. Both Search nodes and the README reader use it. Anonymous GitHub Search is particularly easy to rate-limit.
- Create a Google spreadsheet with a tab named `Briefs`. Copy the document ID between `/d/` and `/edit` into `SHEETS_DOCUMENT_ID`. Set `SHEETS_TAB` if you rename the tab. Paste this tab-separated header line into A1.

```text
created_at	title	source_url	summary	hooks	script_45s	visual_cues	tags
```

- In Google Cloud, enable **Google Sheets API** and **Google Drive API**. Configure the OAuth consent screen, add your Google account as a test user if needed, and create a **Web application** OAuth client. The next step provides its redirect URL. For unattended use, check your consent screen's publishing status and token expiry. See [n8n's Google OAuth instructions](https://docs.n8n.io/integrations/builtin/credentials/google/oauth-single-service/).

### 4. Start the services

```sh
docker compose config --quiet
docker compose up -d
docker compose ps
docker compose logs --tail=80 bot-service
```

Open [local n8n](http://localhost:5678) and create the owner account. The editor binds to loopback only. The companion has no published host port. Both services share a private bridge with outbound internet access. Named volumes retain n8n state and SQLite across restarts.

Approval buttons work in Discord without public access to n8n. Keep the local editor on loopback and create its owner login before sharing this computer.

### 5. Import, bind and publish

For a **fresh instance**, import all three mounted files with the CLI after creating the owner account. These imports preserve IDs. Back up existing workflows before reimporting because matching IDs can be overwritten.

```sh
docker compose exec -u node n8n n8n import:workflow --separate --input=/imports/
docker compose restart n8n
```

Alternatively, use **Import from File** in the UI for each JSON file. Keep the workflows under the same owner. The bot invokes the writer through its authenticated webhook for both manual requests and approved pitches.

| Credential in n8n | Configuration | Nodes |
| --- | --- | --- |
| Header Auth | Name `X-Tech-Key`, value exactly `WEBHOOK_SECRET` from your local file | Scout request in 01 and Script request in 02 |
| Discord Bot API | Same raw bot token as the companion | Every native Discord node in 01, 02 and 03, including invalid-output alerts |
| Google Sheets OAuth2 API | Add n8n's displayed redirect URL to your Google OAuth client. Enter its client ID and secret in n8n and connect the account with edit access | Append script to Sheets in 02 |

**Service account option for Sheets.** For an unattended installation, enable the Sheets and Drive APIs and share just the tracker with a dedicated service account as an editor. It needs no project roles. In **Append script to Sheets**, change **Authentication** to **Service Account** and select a Google Service Account API credential containing the service account email and private key. Skip the OAuth client and redirect steps for this option. Keep the key in n8n's encrypted credential store. If using an [uploaded public certificate](https://cloud.google.com/iam/docs/keys-upload), rotate the key before its listed expiration. Reimporting the repository template resets the node to OAuth2.

If the tracker already contains a brief and only **Discord preview and Markdown** failed, check the channel for delivery first. Retry just the failed step with the validated brief. Running the full workflow again generates another brief and appends another row.

**Publish in dependency order.** Publish 03 first. In **Settings → Error workflow** on both 02 and 01 select 03 and save. Publish 02, then 01. Keep **Start independent approval** pointed at `$workflow.id` with waiting off. Confirm the production webhook paths match the two suffixes in `.env`. The companion always calls the production paths.

## Verify the installation

### Standalone smoke test

Before importing anything, you can exercise the same client and formatters locally. The standalone script reads the repository-root `.env` through the npm launcher. The full run makes two billable Gemini requests, prints the score and embed, and sends nothing to Discord or Sheets.

```sh
npm --prefix bot-service ci --ignore-scripts
npm --prefix bot-service run typecheck
npm --prefix bot-service test
npm --prefix bot-service run build
npm --prefix bot-service run smoke -- --github-only
npm --prefix bot-service run smoke -- https://github.com/n8n-io/n8n
```

The locked SQLite package ships native binaries. The Docker build verifies that the runtime can open an in-memory database. Vitest exercises source normalization, destination checks, mocked downloads, persistent claims, star history, Zod contracts, Gemini payloads, Discord limits, HTTP authentication, failure handling and workflow wiring.

### End-to-end checks

| Action | Expected result |
| --- | --- |
| Run `/status` in the editorial channel | Ephemeral Discord, n8n and SQLite health plus distinct seen and scripted counts |
| Run `/script` with a public repository or article | Acknowledgment, then one tracker row and one public-to-channel preview with the full attachment |
| Run `/scout` | Up to three independent pitch cards. Click Skip on one and Write Script on another |
| Run `/scout` again | Already reserved URLs stay excluded, including skipped pitches |
| In a test instance, submit `file:///invalid` via the authenticated writer webhook | Production execution fails at the reader and 03 reports the failure to the health channel |

For a manual webhook call, export the matching variables from your secret manager into the shell. This Bash example uses the public origin with its trailing slash. Replace the sample source as needed.

```sh
curl --fail-with-body -X POST "${N8N_WEBHOOK_URL}webhook/${SCRIPT_WEBHOOK_PATH}" \
  -H "X-Tech-Key: ${WEBHOOK_SECRET}" -H 'Content-Type: application/json' \
  --data '{"url":"https://github.com/n8n-io/n8n"}'
```

The webhook acknowledges immediately. The brief arrives in the configured channel. A success response means the request was accepted. Check the n8n execution for completion. For scouting, use `SCOUT_WEBHOOK_PATH` with an empty JSON object.

## Companion API

Only Docker peers should reach `BOT_SERVICE_URL`. Every route except `GET /healthz` requires the `X-Internal-Key` header matching `INTERNAL_SECRET`. The public webhook uses a separate secret. Request and response bodies are JSON.

| Route | Purpose |
| --- | --- |
| `GET /healthz` | SQLite access and Discord command readiness |
| `POST /api/trends` | Save `repos` entries with URL and star count, return measured growth |
| `POST /api/dedupe/check` | Accept `urls` for the unseen list or `candidates` for the normalized scoring batch |
| `POST /api/dedupe/mark` | Reserve ranked `urls` in one transaction, with optional `limit` and `run`. Return `claimed` |
| `GET /api/readme?url=…` | Extract public GitHub raw README, stars and language, or readable HTML/plain text |
| `POST /api/generate/scout`, `POST /api/generate/script` | Call Gemini with a candidate or extracted source and return `raw` plus the input URL |
| `POST /api/validate/scout`, `POST /api/validate/script` | Parse `raw` as an object or JSON string. Pass the trusted `url` to pin the source. Return `ok` with `data` or a recoverable `error` |
| `POST /api/publish` | Send `brief` to the configured channel and count a successful delivery |
| `POST /api/log` | Record a bounded event, execution ID and detail in SQLite |

[The Zod definitions](bot-service/src/gemini.ts) drive both the Gemini wire schemas and final validation. Scout output contains an integer score from 1 to 10, category, relevance, pitch and high/medium/low demo potential. Scripts require exactly three hooks, a summary, narration, visual cues, tags, title and source URL. The prompt targets 95–115 words. Read aloud to check timing and fact-check before recording.

## Deploy on an e2-micro with HTTPS

1. Create an Ubuntu LTS **e2-micro** VM with a standard persistent disk. Check [Compute Engine Free Tier eligibility](https://cloud.google.com/free/docs/free-cloud-features) in `us-west1`, `us-central1` or `us-east1`. Set budget alerts. External IPv4, network traffic, disk selection, snapshots and Gemini use may incur charges. A small VM has limited memory. Monitor it and move to a larger machine if it swaps heavily or processes are killed.
2. Give the VM a stable public address. Point a DNS A record such as `n8n.your-domain.tld` at it. Allow inbound TCP 80 and 443, limit SSH to trusted sources or IAP, and keep 3000 and 5678 closed. Install [Docker Engine and the Compose plugin](https://docs.docker.com/engine/install/ubuntu/) and [Caddy as a host service](https://caddyserver.com/docs/install#debian-ubuntu-raspbian).
3. Transfer the repository without local databases, dependencies or secrets. Create a protected `.env` on the VM. If RAM is tight, build on another Linux amd64 Docker host and transfer the image or configure swap before building. Start only one copy of the bot per guild. Stop the local deployment before switching over.
4. Set the following overrides, replacing the example hostname. Leave `N8N_INTERNAL_URL` and `BOT_SERVICE_URL` on Docker DNS. Use one proxy hop for Caddy directly in front of n8n. See [n8n reverse proxy configuration](https://docs.n8n.io/hosting/configuration/configuration-examples/webhook-url/).

```dotenv
N8N_WEBHOOK_URL=https://n8n.your-domain.tld/
N8N_EDITOR_BASE_URL=https://n8n.your-domain.tld/
N8N_PROXY_HOPS=1
N8N_SECURE_COOKIE=true
```

5. Start Compose. On a fresh public installation, create the n8n owner over an SSH tunnel before exposing the editor. For example, temporarily use the local defaults, connect with `ssh -L 5678:127.0.0.1:5678 user@vm`, create the account at localhost, then apply the HTTPS overrides and rerun `docker compose up -d`. Enable two-factor authentication. Keep the owner account private.
6. Configure Caddy with the supplied [Caddyfile](deploy/Caddyfile). These commands assume a dedicated, fresh Caddy installation. If the server already hosts other sites, merge the site block into its existing configuration.

```sh
export N8N_DOMAIN=n8n.your-domain.tld
sed "s/{\$N8N_DOMAIN}/$N8N_DOMAIN/g" deploy/Caddyfile | sudo tee /etc/caddy/Caddyfile >/dev/null
sudo caddy validate --config /etc/caddy/Caddyfile
sudo systemctl enable --now caddy
sudo systemctl reload caddy
docker compose up -d
curl -fsS "https://$N8N_DOMAIN/healthz"
```

7. [Caddy](https://caddyserver.com/docs/quick-starts/reverse-proxy) obtains and renews certificates when DNS and inbound ports are working. Update the Google OAuth redirect URI to the HTTPS callback shown by n8n. Reconnect the credential, publish the workflows and verify an approval button from a second device. Run `docker stats --no-stream` during a full scout. Compose restarts services after reboots when Docker is enabled.

## Operations and recovery

- **Persistence** — `bot_data` contains `/data/tech.sqlite` with `sources`, `stars`, `pending_pitches` and `runs`. `n8n_data` contains workflows, credentials and waiting executions. Stop both services for consistent volume snapshots. Keep encrypted backups of both volumes and the matching environment secrets. Restore together and test before upgrading. Avoid `docker compose down -v` unless permanently discarding data.
- **Deduplication** — URLs are reserved before sending. If Discord delivery fails, the URL stays reserved to avoid duplicate pitches. Use `/script` with that source to recover. A failed Discord send after the Sheets append can leave a saved row without a posted message. Check the tracker before replaying. Manual repeats append new rows, while `/status` counts unique scripted URLs.
- **Quotas** — Each scout normally makes at most ten scoring calls, plus one generation per approved pitch. Gemini retries transient HTTP failures with backoff. Model output is parsed, repaired if possible and regenerated once if invalid. Remaining invalid items are logged and excluded. An entirely invalid score batch or brief alerts the health channel. Adjust the HTTP batching interval in **Gemini relevance** for lower quotas.
- **Source limits** — The reader accepts public HTTP(S) destinations on default ports. It checks literal IPs, DNS results at connection time and redirects, caps downloads at 2 MB and extracts up to 32,000 characters. It cannot render JavaScript-only pages or read private repositories, paywalls or PDFs. Keep secrets and private URLs out of requests.
- **Monitoring** — Inspect `docker compose logs --tail=100 n8n bot-service` and the n8n Executions view. Production error workflows do not cover editor-only tests, a stopped n8n process or a Discord outage. Use external uptime checks if needed. n8n prunes completed execution history after seven days or 1,000 records. SQLite run history remains local. Protect logs, webhook headers and stored execution data.
- **Configuration changes** — Run `docker compose up -d --build` after source or environment changes. If webhooks return 401, check the Header Auth credential against `WEBHOOK_SECRET`. For 404, check the published paths. For missing commands, check guild installation, scopes and the companion startup logs.
