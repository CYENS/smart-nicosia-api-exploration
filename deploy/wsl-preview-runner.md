# WSL2 Native Preview Runner & Cloudflare Quick Tunnels

This setup runs a **self-hosted GitHub Actions runner inside `Ubuntu-26.04` (WSL2)** on your always-on work PC. When triggered from a PR, GitHub Mobile, or an agent, it builds the React frontend and FastAPI backend in an isolated preview directory (`~/nicosia-previews/apps/<id>`), starts `chatbot` + a `cloudflared` Quick Tunnel (`https://<random>.trycloudflare.com`) as `systemd --user` services, and posts the clickable HTTPS link to test on your phone.

Files:
- [`preview-wsl.sh`](preview-wsl.sh) — manages isolated preview deployments (`deploy-dir`, `stop`, `list`, `gc`, `logs`) on ports `8100..8299`
- [`setup-wsl-runner.sh`](setup-wsl-runner.sh) — provisions Linux-native Node 24, `uv`, `cloudflared`, `systemd --user` units, `preview.env`, and the GitHub Actions runner binary
- [`.github/workflows/preview.yml`](../.github/workflows/preview.yml) — GitHub Actions workflow with strict authorization and PR comment updates

---

## 1. Provision WSL2 & Register the Runner

Inside **Ubuntu-26.04** (or from PowerShell with `wsl -d Ubuntu-26.04 -- bash -lc ...`):

```bash
bash /mnt/c/Users/ChrysostomosChadjimi/projects/smart-nicosia-api-exploration/deploy/setup-wsl-runner.sh
```

Then grab a registration token from **GitHub → Repo Settings → Actions → Runners → New self-hosted runner** and run inside WSL:

```bash
cd ~/actions-runner
./config.sh \
  --url https://github.com/CYENS/smart-nicosia-api-exploration \
  --token <YOUR_RUNNER_TOKEN> \
  --name wsl-work-pc \
  --labels wsl-preview \
  --unattended \
  --replace
sudo ./svc.sh install "$USER"
sudo ./svc.sh start
```

---

## 2. Keep WSL2 Online After Windows Reboots

1. In Windows **Settings → System → Power & battery → Screen and sleep**, set **When plugged in, put my device to sleep after** to **Never**.
2. Create a Windows **Task Scheduler** task (run at startup, whether user is logged on or not) so WSL2 and `systemd` wake up automatically after Windows Update reboots:
   - **Program/script:** `wsl.exe`
   - **Arguments:** `-d Ubuntu-26.04 --exec /bin/sleep infinity`

Or create it from an elevated PowerShell prompt:

```powershell
$action = New-ScheduledTaskAction -Execute "wsl.exe" -Argument "-d Ubuntu-26.04 --exec /bin/sleep infinity"
$trigger = New-ScheduledTaskTrigger -AtStartup
$principal = New-ScheduledTaskPrincipal -UserId "$env:USERNAME" -LogonType S4U -RunLevel Highest
Register-ScheduledTask -TaskName "WSL-Preview-Runner-Keepalive" -Action $action -Trigger $trigger -Principal $principal -Force
```

---

## 3. Triggering & Managing Previews

### From a PR (including GitHub Mobile on your phone)
- Comment **`/preview`** on any same-repo PR to run tests on GitHub's cloud runner, build & start the preview on your PC, and post/update the `trycloudflare.com` link in the PR comments.
- Comment **`/preview stop`** to tear down early (closing or merging the PR also cleans up automatically).
- Comment **`/preview list`** to print active previews in the workflow summary.

### From GitHub Mobile or Coding Agents (`workflow_dispatch`)
In GitHub Mobile (**Actions → PR Preview (WSL Runner) → Run workflow**) or from an agent CLI:

```bash
gh workflow run preview.yml -f action=start -f ref=<branch-name>
gh workflow run preview.yml -f action=stop -f preview_id=<id>
gh workflow run preview.yml -f action=list
```

### Directly inside WSL2 (local uncommitted work)
You can also launch a phone link directly for any local folder without pushing to GitHub:

```bash
~/nicosia-previews/bin/preview-wsl.sh deploy-dir local /mnt/c/Users/ChrysostomosChadjimi/projects/smart-nicosia-api-exploration
~/nicosia-previews/bin/preview-wsl.sh list
~/nicosia-previews/bin/preview-wsl.sh stop local
~/nicosia-previews/bin/preview-wsl.sh gc 48   # clean up previews older than 48h
```

---

## 4. Security Notes (Public Repository)

- **Fork PRs are blocked:** `.github/workflows/preview.yml` checks `author_association` (`OWNER`/`MEMBER`/`COLLABORATOR`) and rejects any PR whose head repository is not `CYENS/smart-nicosia-api-exploration` before the self-hosted job can run.
- **Always-on `/login` gate:** `trycloudflare.com` URLs are publicly reachable on the internet. `setup-wsl-runner.sh` ensures `~/nicosia-previews/preview.env` (`chmod 600`) has `CHATBOT_USERS` or `CHATBOT_PASSWORD` configured (auto-generating a `preview` account if missing) so unauthenticated visitors cannot use your `ANTHROPIC_API_KEY`.
- **Background collection off by default:** Each preview sets `CHATBOT_COLLECT=0` and uses an isolated DuckDB under `~/nicosia-previews/apps/<id>/data/smart_nicosia.duckdb`.
