# Hosting on a Personal Windows PC (WSL2 + Docker Compose + Cloudflare Tunnel)

This setup runs the Nicosia Digital Twin inside **WSL2 (Ubuntu)** behind a **Named Cloudflare Tunnel** (`cloudflared`) so your employer can access it over HTTPS from anywhere without router port forwarding, a static IP, or paying for a cloud VM.

Because Cloudflare terminates HTTPS at its edge, [`compose.tunnel.yaml`](../compose.tunnel.yaml) replaces Caddy with a `cloudflared` container and binds the app locally on `127.0.0.1:8000`.

---

## Quick setup with Claude Code (in WSL2)

If you have Claude Code installed inside Ubuntu WSL2 on the Windows PC, clone this repo into `~/smart-nicosia` (`git clone -b deploy/wsl-cloudflare https://github.com/CYENS/smart-nicosia-api-exploration.git ~/smart-nicosia`, or `main` once merged), launch `claude` there, and paste:

> Read `deploy/wsl-cloudflare.md` and `.env.tunnel.example` and follow the **Agent Setup Procedure** to configure `.env` and start the Nicosia Digital Twin in WSL2 behind my Named Cloudflare Tunnel. Ask me only for values you cannot generate yourself.

### Agent Setup Procedure

1. **Check environment & filesystem:** Confirm the repo lives on the WSL2 Linux filesystem (`~/...`, not `/mnt/c/...`), `docker info` and `docker compose version` succeed, `/etc/wsl.conf` has `[boot]\nsystemd=true`, and RAM (`free -h`) is sufficient (recommend >= 8 GB via Windows `%UserProfile%\.wslconfig`).
2. **Collect only user-supplied secrets:** Ask the user for `ANTHROPIC_API_KEY`, `CLOUDFLARE_TUNNEL_TOKEN`, optional `GOOGLE_MAPS_API_KEY`, and desired colleague usernames for `CHATBOT_USERS` (e.g. `cyens`).
3. **Create `.env` securely:** Copy [`.env.tunnel.example`](../.env.tunnel.example) to `.env` (`chmod 600 .env`). Generate `CHATBOT_SESSION_SECRET` (`openssl rand -hex 32`), a strong random `CHATBOT_ADMIN_PASSWORD`, and salted `scrypt` password hashes for each requested username (`uv run python -m chatbot.auth hash <user> --password <pw>` or `docker run --rm ghcr.io/cyens/smart-nicosia-chatbot:latest /app/.venv/bin/python -m chatbot.auth hash <user> --password <pw>`). Write `.env`, print the generated plaintext passwords once for the user to save, and never commit `.env`.
4. **Verify Cloudflare Tunnel route:** Confirm with the user that their Cloudflare Zero Trust Public Hostname service points to **`HTTP -> chatbot:8000`** (not `localhost:8000`).
5. **Start & verify:** Run `bash deploy/setup-wsl.sh`, then verify `curl -fsS http://127.0.0.1:8000/healthz`, `docker compose ps`, and `docker compose logs --tail=30 cloudflared` (confirming tunnel connection registered).
6. **Offer persistence helpers:** Offer to print or set up the Windows Task Scheduler command (`wsl.exe -d <distro> --exec /bin/true`) for reboot auto-start and a nightly cron entry for `bash deploy/backup.sh`.

---

## 1. Prepare Windows & WSL2

1. **Install WSL2 (Ubuntu) if needed** (PowerShell as Administrator):
   ```powershell
   wsl --install -d Ubuntu-24.04
   ```
2. **Allocate enough RAM/CPU to WSL2** by creating `C:\Users\<YourWindowsUser>\.wslconfig`:
   ```ini
   [wsl2]
   memory=8GB
   processors=4
   ```
   Apply with `wsl --shutdown` in PowerShell, then reopen Ubuntu.
3. **Enable systemd inside WSL2** (`/etc/wsl.conf` in Ubuntu):
   ```bash
   sudo tee /etc/wsl.conf >/dev/null <<'EOF'
   [boot]
   systemd=true
   EOF
   ```
   Run `wsl --shutdown` from PowerShell once more so systemd boots.
4. **Install Docker:**
   - **Docker Desktop for Windows (easiest):** Enable **Settings -> General -> Use the WSL 2 based engine** and **Settings -> Resources -> WSL Integration -> Ubuntu-24.04**. Also enable **Start Docker Desktop when you sign in to your computer**.
   - **Or Docker Engine directly inside WSL2:** `curl -fsSL https://get.docker.com | sudo sh && sudo usermod -aG docker "$USER"`, then log out/in of WSL2.
5. **Prevent Windows from sleeping while plugged in:**
   In **Settings -> System -> Power & battery -> Screen and sleep**, set **When plugged in, put my device to sleep after** to **Never**.

---

## 2. Create the Named Cloudflare Tunnel

1. Sign in to [Cloudflare Zero Trust](https://one.dash.cloudflare.com/) (free tier) with a domain whose DNS is managed on Cloudflare.
2. Go to **Networks -> Tunnels -> Create a tunnel -> Cloudflared**, give it a name (e.g. `nicosia-twin`), and copy the **Tunnel Token** (starts with `eyJ...`).
3. Under the tunnel's **Public Hostname** tab, add a route:
   - **Subdomain / Domain:** e.g. `nicosia.yourdomain.com`
   - **Service Type:** `HTTP`
   - **URL:** `chatbot:8000`

> [!IMPORTANT]
> Set the Public Hostname URL to `chatbot:8000` (the Docker Compose service name), **not** `localhost:8000` or `127.0.0.1:8000`. Because `cloudflared` runs inside its own container, `localhost` inside that container would point to `cloudflared` itself instead of the `chatbot` container.

*(Optional extra layer: under **Zero Trust -> Access -> Applications**, put a Self-hosted Access policy with One-Time PIN emails in front of `nicosia.yourdomain.com` so only approved email addresses even reach the `/login` page.)*

---

## 3. Clone, Configure `.env`, and Launch

Clone the repository inside the **WSL2 Linux filesystem** (`~/smart-nicosia`), **not** under `/mnt/c/...` (DuckDB and Docker builds are much slower and can hit file-locking issues across the Windows/Linux boundary):

```bash
git clone https://github.com/CYENS/smart-nicosia-api-exploration.git ~/smart-nicosia
cd ~/smart-nicosia
bash deploy/setup-wsl.sh
```

On the first run, [`setup-wsl.sh`](setup-wsl.sh) creates `.env` (or copy [`.env.tunnel.example`](../.env.tunnel.example) with `cp .env.tunnel.example .env && chmod 600 .env`) with `COMPOSE_FILE=compose.tunnel.yaml`, a fresh `CHATBOT_SESSION_SECRET`, `CHATBOT_COLLECT=1`, and `CHATBOT_TRUST_PROXY=1`. Edit `~/smart-nicosia/.env` to fill in:

- `ANTHROPIC_API_KEY` (set a monthly spend cap in the Anthropic Console)
- `GOOGLE_MAPS_API_KEY` (optional, for the Street View backdrop in camera projections)
- `CHATBOT_USERS` (comma-separated `username:scrypt$...` hashes; generate with `uv run python -m chatbot.auth hash <username>` or Docker)
- `CHATBOT_ADMIN_PASSWORD` (separate password to unlock changes on `/admin`)
- `CLOUDFLARE_TUNNEL_TOKEN` (the token copied in Step 2)

Then re-run the setup script to build and start the stack:

```bash
bash ~/smart-nicosia/deploy/setup-wsl.sh
```

---

## 4. Keep It Running After Windows Reboots

`restart: unless-stopped` in [`compose.tunnel.yaml`](../compose.tunnel.yaml) restarts the containers automatically whenever Docker starts, **provided WSL2 is woken up on boot**:

1. Ensure Docker Desktop is set to **Start Docker Desktop when you sign in**.
2. Open Windows **Task Scheduler -> Create Basic Task** (e.g. `Start WSL2 for Nicosia Twin`):
   - **Trigger:** When the computer starts (or At log on)
   - **Action:** Start a program
   - **Program/script:** `wsl.exe`
   - **Add arguments:** `-d Ubuntu-24.04 --exec /bin/true` *(replace `Ubuntu-24.04` with the exact name from `wsl -l -q`)*

---

## 5. Verification Checklist

1. **Local liveness:** `curl http://127.0.0.1:8000/healthz` returns `{"ok":true}`.
2. **External HTTPS:** Open `https://<your-hostname>/` in a browser (from a phone on mobile data or incognito window). You should be redirected to `/login`.
3. **Sign in & chat:** Log in with a `CHATBOT_USERS` account, check the map loads, and ask a live question (e.g. "How busy is parking right now?") to verify SSE streaming and Anthropic API connectivity.
4. **Admin guard:** Visit `https://<your-hostname>/admin` — it should load read-only until unlocked with `CHATBOT_ADMIN_PASSWORD`.

---

## 6. Backups & Migrating Local DuckDB History

Because `.env` sets `COMPOSE_FILE=compose.tunnel.yaml`, standard `docker compose` commands and [`backup.sh`](backup.sh) target the tunnel stack automatically:

```bash
cd ~/smart-nicosia
docker compose ps
docker compose logs -f chatbot cloudflared
bash deploy/backup.sh
```

If you already collected historical data locally in `data/smart_nicosia.duckdb` on another machine and want to seed the `twin_memory` Docker volume:

```bash
docker compose stop chatbot
docker run --rm -v nicosia_twin_memory:/target -v "$PWD/data":/src:ro alpine \
  cp /src/smart_nicosia.duckdb /target/smart_nicosia.duckdb
docker compose up -d
```
