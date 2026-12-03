# Nicosia Digital Twin — Agent Instructions

Read [`CLAUDE.md`](CLAUDE.md) for codebase architecture, commands, UX rules, design tokens, and stacked PR conventions.

## Automated Full-Stack Testing & Phone Previews

Every agent working in this repository must automate testing and phone preview delivery end-to-end so the owner never has to manually run setup commands or look up URLs:

1. **GitHub Actions preview (pushed branches / same-repo PRs):**
   - This repo has an always-on self-hosted WSL2 runner (`StudioPCCyens`, labels `[self-hosted, linux, x64]`) running inside `Ubuntu-26.04` as a `systemd` service (`actions.runner.CYENS-smart-nicosia-api-exploration.StudioPCCyens.service`).
   - Trigger [`.github/workflows/preview.yml`](.github/workflows/preview.yml) after pushing a branch or opening a PR:
     ```bash
     gh workflow run preview.yml -f action=start -f ref=<branch>
     ```
     *(Or comment `/preview` on a same-repo PR; `/preview stop` or closing the PR cleans it up automatically.)*
   - The workflow runs Python + web tests on `ubuntu-latest`, builds and launches the isolated full-stack preview on `StudioPCCyens`, and outputs/comments a live `https://<random>.trycloudflare.com` link for testing on mobile.

2. **Direct WSL2 native preview (uncommitted local changes or fast iteration):**
   - Start or update an isolated preview (ports `8100..8299`, `systemd --user`, Cloudflare Quick Tunnel):
     ```bash
     wsl -d Ubuntu-26.04 -- ~/nicosia-previews/bin/preview-wsl.sh deploy-dir <slug> /mnt/c/Users/ChrysostomosChadjimi/projects/smart-nicosia-api-exploration
     ```
   - List active previews:
     ```bash
     wsl -d Ubuntu-26.04 -- ~/nicosia-previews/bin/preview-wsl.sh list
     ```
   - Stop and clean up a preview when done:
     ```bash
     wsl -d Ubuntu-26.04 -- ~/nicosia-previews/bin/preview-wsl.sh stop <slug>
     ```
   - *(Docker Compose alternative on Windows/WSL: `.\deploy\preview.ps1 up <slug>` / `down <slug>` via [`compose.preview.yaml`](compose.preview.yaml).)*

3. **Verification & Git Hygiene:**
   - Previews run with `CHATBOT_COLLECT=0`, `CHATBOT_TRUST_PROXY=1`, an isolated DuckDB, and `/login` cookie auth configured in `/home/tom/nicosia-previews/preview.env`.
   - Always verify `/healthz` returns `{"ok":true}` before handing the HTTPS link to the user.
   - Run `uv run pytest` (use `uv run --no-sync pytest` if a local `chatbot.exe` process locks `.venv`) and `cd chatbot/web && npm run typecheck && npm run lint && npm test` before committing or merging.
   - Never commit auto-discovered runtime rows appended to `data/camera_locations.csv`; keep `data/camera_locations.csv` unstaged unless intentionally editing camera coordinates.

4. **Production Auto-Deploy (`main`):**
   - Pushing to `main` (skipping docs-only `*.md`/`docs/**` changes) automatically builds, tests, and deploys `https://inicosia.chrysostomos-chadjiminas.com/` locally in parallel on `StudioPCCyens` via [`.github/workflows/deploy.yml`](.github/workflows/deploy.yml) and [`deploy/deploy-wsl-prod.sh`](deploy/deploy-wsl-prod.sh) (`nicosia-chatbot:sha-<12>`, atomic swap of `nicosia-chatbot-1`, `/healthz` check, and auto-rollback).
   - Manual rollback / optional GHCR push: `gh workflow run deploy.yml -f image_tag=sha-<12>` (or `-f push_ghcr=true` to also publish multi-arch GHCR images).
