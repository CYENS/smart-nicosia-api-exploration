# Hosting the Nicosia Digital Twin

The application runs as two containers on a single EU Linux VM behind [Caddy](https://caddyserver.com) (automatic Let's Encrypt HTTPS and SSE streaming):

- **`chatbot`**: FastAPI backend, built React control-room UI, Claude agent, in-process data collector (`CHATBOT_COLLECT=1`), and `/admin` control plane.
- **`caddy`**: TLS termination, security headers, 2 MB request body limit, and `X-Real-IP` forwarding.

Running the collector inside the `chatbot` container avoids cross-process DuckDB locking conflicts and keeps `/admin` (`Run now`, pause/resume, cadence overrides, and backfill) instantaneous.

Files: [`compose.yaml`](../compose.yaml), [`chatbot.Dockerfile`](chatbot.Dockerfile) (multi-stage Node + Python), [`Caddyfile`](Caddyfile), [`setup-server.sh`](setup-server.sh), [`backup.sh`](backup.sh), and [`.github/workflows/deploy.yml`](../.github/workflows/deploy.yml).

> [!TIP]
> **Hosting on a personal Windows PC (WSL2) instead of a cloud VM?** Use [`compose.tunnel.yaml`](../compose.tunnel.yaml), [`.env.tunnel.example`](../.env.tunnel.example), and [`setup-wsl.sh`](setup-wsl.sh) with a Named Cloudflare Tunnel — see [`wsl-cloudflare.md`](wsl-cloudflare.md).

---

## 1. Provision the VM (Oracle Cloud Always Free, ARM64)

Oracle's Always Free tier includes Ampere ARM (`VM.Standard.A1.Flex`) capacity up to 4 OCPUs, 24 GB RAM, and 200 GB block storage total at €0/mo.

1. **Create your account in an EU home region:** Sign up at https://www.oracle.com/cloud/free/. The home region is permanent and free VMs only run there; pick **Frankfurt**, **Milan**, **Marseille**, or **Amsterdam** for low latency to Cyprus.
2. **Upgrade to Pay As You Go (strongly recommended):** Go to **Billing & Cost Management -> Upgrade**. Always Free resources remain €0, and upgrading stops Oracle from reclaiming low-CPU VMs as "idle" and gives much better Ampere capacity availability. Add a **$1 monthly budget alert** under **Billing -> Budgets**.
3. **Create the instance (`Compute -> Instances -> Create instance`):**
   - **Image:** Canonical Ubuntu **24.04**.
   - **Shape:** **Ampere -> `VM.Standard.A1.Flex`**, **2 OCPUs and 12 GB RAM** (or 4 OCPUs / 24 GB RAM if you want extra headroom; both fit in Always Free). If capacity is temporarily full, try another availability domain or retry after upgrading to PAYG.
   - **Boot volume:** 100 GB (Always Free allows up to 200 GB total).
   - **Networking:** Create a new VCN with a public subnet and assign a **Reserved Public IPv4** address (so a stop/start never changes the IP or breaks DNS).
   - **SSH key:** Paste your public key (and generate a separate keypair for GitHub Actions `DEPLOY_SSH_KEY`).
   - **Default SSH user:** `ubuntu`.
4. **Open web ports in the VCN Security List:** Go to **Networking -> Virtual cloud networks -> your VCN -> public subnet -> Default Security List -> Add Ingress Rules**:
   - Source `0.0.0.0/0`, IP protocol **TCP**, destination port **`80`**
   - Source `0.0.0.0/0`, IP protocol **TCP**, destination port **`443`**
   - Source `0.0.0.0/0`, IP protocol **UDP**, destination port **`443`** (optional, HTTP/3)
   - Restrict the existing TCP `22` rule to your IP / GitHub Actions if desired.
5. **Pre-flight check from the VM:** SSH in (`ssh ubuntu@<public-ip>`) and confirm the city/national upstreams are reachable from Oracle's IP range:
   ```bash
   curl -sI https://nokia.smartnicosia.eu/api-docs | head -n 1
   curl -sI https://traffic4cyprus.org.cy | head -n 1
   curl -sI https://ndlgo.org.cy/en/hazardousbldsmap/ | head -n 1
   ```

*(Alternative: any Ubuntu 24.04 / Debian 12 VM with >= 8 GB RAM works, such as Hetzner Cloud `CAX21` ARM or `CX32` x86 at ~€6.50-€7.50/mo; the same `setup-server.sh`, `compose.yaml`, and multi-arch GHCR images apply.)*

---

## 2. Two-Tier Authentication & API Key Protection

The site enforces three independent layers around `ANTHROPIC_API_KEY`:

1. **Colleague cookie gate (`CHATBOT_USERS` + `/login`):**
   Unauthenticated browsers redirect to `/login`; `/api/*` returns `401`; `/healthz` stays open for Docker and uptime monitors. Failed logins are rate-limited (`5` attempts / `15 min` per IP).

   Generate salted `scrypt` password hashes (never commit `.env`):

   ```bash
   uv run python -m chatbot.auth hash colleague1
   # Output: colleague1:scrypt$16384$8$1$...
   ```

   Seed one or multiple comma-separated accounts in `.env`:

   ```dotenv
   CHATBOT_USERS=colleague1:scrypt$16384$8$1$...,colleague2:scrypt$16384$8$1$...
   CHATBOT_SESSION_SECRET=<64-hex-chars from: uv run python -m chatbot.auth secret>
   ```

   Colleagues can sign out at `/login`. Removing a user from `CHATBOT_USERS` and restarting invalidates their cookie immediately.

2. **Admin-only mutations (`CHATBOT_ADMIN_PASSWORD`):**
   Keep a separate password for `/admin` (`Start`/`Pause`, cadences, `Run now`, `Backfill`). Colleagues can inspect `/admin` read-only without changing polling budgets.

3. **Chat rate limits & Anthropic monthly spend cap:**
   - `POST /api/chat` defaults to `30` turns/hour per `user:ip` (`CHATBOT_CHAT_RATE_LIMIT`) and `3` concurrent Claude streams (`CHATBOT_MAX_CONCURRENT_CHATS`).
   - Create a dedicated Anthropic API key with a **hard monthly spend cap** (e.g. $25–$50) in the Anthropic Console.

4. **Talking (`ELEVENLABS_API_KEY`):**
   - Put the ElevenLabs key in `.env` only; it never reaches the page. Live listening streams the microphone from the browser to ElevenLabs with a single-use token the server mints (`POST /api/voice/listen`).
   - The microphone needs HTTPS (Caddy provides it) or `localhost`.
   - Spend is capped per request (30 s a clip, 600 characters a piece), per person per hour, and per day for the whole server (`CHATBOT_VOICE_CHARS_PER_DAY`, `CHATBOT_VOICE_SECONDS_PER_DAY`); at a cap the conversation carries on as text. Admins switch talking off, choose how it listens, its voice and models, and change the caps on `/admin` (Talking); the spend so far today shows there too.
   - Set a monthly usage limit on the ElevenLabs key as well. A typical spoken exchange costs about $0.05, about 70% of it Claude ([docs/voice-conversation.md](../docs/voice-conversation.md)).

---

## 3. Initial Server Setup

On the VM:

```bash
curl -fsSL https://raw.githubusercontent.com/CYENS/smart-nicosia-api-exploration/main/deploy/setup-server.sh | bash
```

Edit `~/smart-nicosia/.env` to set `ANTHROPIC_API_KEY`, `CHATBOT_USERS`, `CHATBOT_ADMIN_PASSWORD`, and `DOMAIN` (leave `<public-ip>.sslip.io` until your DNS `A` record points to the VM; in Cloudflare use "DNS only" grey cloud so Caddy handles TLS). Then run:

```bash
bash ~/smart-nicosia/deploy/setup-server.sh
```

---

## 4. Automated CI/CD (GHCR + Push-to-Main)

[`.github/workflows/deploy.yml`](../.github/workflows/deploy.yml) runs tests + frontend lint/typecheck, builds a multi-arch (`linux/amd64`, `linux/arm64`) image with `CHATBOT_COMMIT` baked in, pushes to GHCR, and deploys to your VM.

Add these **GitHub Repository Secrets** (Settings → Secrets and variables → Actions):

| Secret | Value |
|---|---|
| `DEPLOY_HOST` | VM public IP or hostname |
| `DEPLOY_USER` | SSH username (e.g. `ubuntu` or `deploy`) |
| `DEPLOY_SSH_KEY` | Private SSH key authorized on the VM |
| `DEPLOY_PORT` | Optional SSH port (defaults to `22`) |
| `DEPLOY_DIR` | Optional repo path on VM (defaults to `~/smart-nicosia`) |

If the GHCR package is private, also set `GHCR_USERNAME` and a `read:packages` PAT in `GHCR_TOKEN`.

**Rollbacks:** If `/healthz` fails after deploy, the workflow automatically reverts to the previous `.deploy-current` tag. You can also trigger **Actions → Build and Deploy → Run workflow** with a specific `image_tag` (e.g. `sha-abc123def456`).

---

## 5. Backups & Monitoring

### Safe DuckDB + Controls Backups
Never `cp` a live DuckDB file directly. [`backup.sh`](backup.sh) runs `CHECKPOINT` + `COPY FROM DATABASE` via [`collector/backup.py`](../collector/backup.py), archives `smart_nicosia.duckdb` + `collector_controls.json`, prunes local archives older than 14 days, and optionally uploads to **Cloudflare R2** (10 GB/mo free) via `rclone`.

Example nightly cron (`crontab -e`, `03:00` UTC):

```cron
0 3 * * * BACKUP_REMOTE=r2:nicosia-backups HEALTHCHECK_BACKUP_URL=https://hc-ping.com/<uuid> bash $HOME/smart-nicosia/deploy/backup.sh >> $HOME/backups/backup.log 2>&1
```

### Uptime & Dead-Man's-Switch Alerts
- **UptimeRobot / Better Stack (free):** Poll `https://<DOMAIN>/healthz` every 5 minutes.
- **Healthchecks.io (free):** Ping `HEALTHCHECK_BACKUP_URL` from `backup.sh` so missed backups alert immediately.

---

## 6. Day-to-Day Operations

On the VM, in `~/smart-nicosia`:

| Task | Command |
|---|---|
| Pull latest image & restart | `sudo docker compose pull && sudo docker compose up -d` |
| Follow logs | `sudo docker compose logs -f chatbot` |
| Run hot backup manually | `bash deploy/backup.sh` |
| Check collector status | `sudo docker compose exec chatbot /app/.venv/bin/collector status` |
| Apply `.env` changes | `sudo docker compose up -d` |

---

## 7. Local Dev & Feature Previews (WSL2 / Docker)

Use [`compose.preview.yaml`](../compose.preview.yaml) with [`preview.sh`](preview.sh) (or [`preview.ps1`](preview.ps1) from PowerShell) to run isolated `dev` (`127.0.0.1:8110`) and `feat` (`127.0.0.1:8120`) previews alongside production without touching prod's DuckDB volume or API budget (`CHATBOT_COLLECT=0`, `CHATBOT_RECORD=0`):

```powershell
.\deploy\preview.ps1 up feat          # build & start feature preview + https://*.trycloudflare.com link
.\deploy\preview.ps1 up dev --no-tunnel  # localhost-only dev preview on http://127.0.0.1:8110
.\deploy\preview.ps1 url feat         # reprint the local and public URLs
.\deploy\preview.ps1 ls               # list running preview containers
.\deploy\preview.ps1 down feat        # stop and remove the feat preview stack
```

Public quick-tunnel previews require `CHATBOT_USERS` or `CHATBOT_PASSWORD` in the selected env file (falling back automatically to `~/projects/smart-nicosia-api-exploration/.env` in WSL when the checkout's `.env` has no auth configured).
