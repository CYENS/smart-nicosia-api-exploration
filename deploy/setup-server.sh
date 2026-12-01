#!/usr/bin/env bash
# Sets up an Ubuntu/Debian Linux VM to host the Nicosia digital twin; see deploy/README.md.
# Run on the VM as a sudo-capable user. Safe to re-run: skips completed steps.
set -euo pipefail

REPO=${REPO:-https://github.com/CYENS/smart-nicosia-api-exploration.git}
BRANCH=${BRANCH:-main}
DIR=${DIR:-$HOME/smart-nicosia}

# Open HTTP/HTTPS in ufw or iptables if present.
if command -v ufw >/dev/null && sudo ufw status | grep -q "Status: active"; then
  sudo ufw allow 80/tcp
  sudo ufw allow 443/tcp
  sudo ufw allow 443/udp
elif command -v iptables >/dev/null; then
  added=0
  for rule in "tcp 80" "tcp 443" "udp 443"; do
    set -- $rule
    if ! sudo iptables -C INPUT -p "$1" --dport "$2" -j ACCEPT 2>/dev/null; then
      sudo iptables -I INPUT 1 -p "$1" --dport "$2" -j ACCEPT
      added=1
    fi
  done
  if [ "$added" = 1 ] && command -v netfilter-persistent >/dev/null; then
    sudo netfilter-persistent save
  fi
fi

if ! command -v docker >/dev/null; then
  curl -fsSL https://get.docker.com | sudo sh
  sudo usermod -aG docker "$USER"
fi

if [ ! -d "$DIR/.git" ]; then
  git clone --branch "$BRANCH" "$REPO" "$DIR"
fi
cd "$DIR"
git pull --ff-only

# Create .env with a generated session secret and default collection enabled.
if [ ! -f .env ]; then
  ip=$(curl -fsS https://api.ipify.org || true)
  session_secret=$(openssl rand -hex 32)
  (umask 077 && cat > .env <<EOF
ANTHROPIC_API_KEY=
CHATBOT_USERS=
CHATBOT_SESSION_SECRET=${session_secret}
CHATBOT_ADMIN_PASSWORD=
CHATBOT_COLLECT=1
DOMAIN=${ip:+$ip.sslip.io}
EOF
  )
fi

if grep -qE '^(ANTHROPIC_API_KEY|CHATBOT_USERS|CHATBOT_ADMIN_PASSWORD|DOMAIN)=[[:space:]]*$' .env; then
  echo
  echo "Next: configure $DIR/.env before starting:"
  echo "  1. Set ANTHROPIC_API_KEY, CHATBOT_ADMIN_PASSWORD, and DOMAIN"
  echo "  2. Generate a colleague login hash for CHATBOT_USERS:"
  echo "       docker run --rm ghcr.io/cyens/smart-nicosia-chatbot:latest /app/.venv/bin/python -m chatbot.auth hash cyens"
  echo "     (or locally: uv run python -m chatbot.auth hash cyens)"
  echo "  3. Re-run: bash $DIR/deploy/setup-server.sh"
  exit 0
fi

sudo docker compose pull || true
sudo docker compose up -d --build </dev/null
echo
echo "Up at https://$(sed -n 's/^DOMAIN=//p' .env) (TLS certificate can take a minute)."
echo "Logs: cd $DIR && sudo docker compose logs -f chatbot"
