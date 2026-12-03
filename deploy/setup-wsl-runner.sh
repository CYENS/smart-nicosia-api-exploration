#!/usr/bin/env bash
# Provisions Ubuntu WSL2 as a native GitHub Actions preview runner with systemd --user + cloudflared.
set -euo pipefail

export PATH="$HOME/.local/bin:/usr/local/bin:/usr/bin:/bin:$PATH"

REPO_URL="${REPO_URL:-https://github.com/CYENS/smart-nicosia-api-exploration}"
RUNNER_NAME="${RUNNER_NAME:-wsl-work-pc}"
RUNNER_LABELS="${RUNNER_LABELS:-wsl-preview}"
RUNNER_TOKEN="${RUNNER_TOKEN:-}"
PREVIEW_ROOT="${NICOSIA_PREVIEW_ROOT:-$HOME/nicosia-previews}"

while [ $# -gt 0 ]; do
  case "$1" in
    --token)
      RUNNER_TOKEN="${2:-}"
      shift 2
      ;;
    --name)
      RUNNER_NAME="${2:-}"
      shift 2
      ;;
    --labels)
      RUNNER_LABELS="${2:-}"
      shift 2
      ;;
    *)
      echo "Unknown argument: $1" >&2
      exit 1
      ;;
  esac
done

if [ "$(uname -s)" != "Linux" ]; then
  echo "Error: this script must run inside WSL2 Ubuntu Linux." >&2
  exit 1
fi

if [ "$(id -u)" -eq 0 ]; then
  echo "Error: run as your normal WSL user (not root); sudo will be used where needed." >&2
  exit 1
fi

SCRIPT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
REPO_DIR=$(cd "$SCRIPT_DIR/.." && pwd)

echo "==> Installing apt prerequisites..."
sudo apt-get update -qq
sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq \
  curl jq rsync lsof iproute2 ca-certificates gnupg openssl

need_node=0
node_bin=$(command -v node || true)
if [ -z "$node_bin" ] || [[ "$node_bin" == /mnt/* ]]; then
  need_node=1
else
  node_major=$(node -v | sed -E 's/^v([0-9]+).*/\1/' || echo 0)
  if [ "${node_major:-0}" -lt 24 ]; then
    need_node=1
  fi
fi

if [ "$need_node" = "1" ]; then
  echo "==> Installing Linux-native Node.js 24..."
  curl -fsSL https://deb.nodesource.com/setup_24.x | sudo -E bash -
  sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq nodejs
fi
echo "    node: $(command -v node) ($(node -v))"

if [ ! -x "$HOME/.local/bin/uv" ]; then
  echo "==> Installing Linux-native uv..."
  curl -LsSf https://astral.sh/uv/install.sh | sh
fi
echo "    uv: $(command -v uv) ($(uv --version))"

cloudflared_bin=$(command -v cloudflared || true)
if [ -z "$cloudflared_bin" ] || [[ "$cloudflared_bin" == /mnt/* ]]; then
  echo "==> Installing Linux-native cloudflared..."
  arch=$(dpkg --print-architecture)
  tmp_deb=$(mktemp /tmp/cloudflared-XXXXXX.deb)
  curl -fsSL "https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-${arch}.deb" -o "$tmp_deb"
  sudo dpkg -i "$tmp_deb"
  rm -f "$tmp_deb"
  cloudflared_bin=$(command -v cloudflared)
fi
echo "    cloudflared: $cloudflared_bin ($(cloudflared --version))"

echo "==> Enabling systemd linger for $USER..."
sudo loginctl enable-linger "$USER"
export XDG_RUNTIME_DIR="/run/user/$(id -u)"
export DBUS_SESSION_BUS_ADDRESS="unix:path=${XDG_RUNTIME_DIR}/bus"
systemctl --user status >/dev/null 2>&1 || true

echo "==> Installing preview manager to $PREVIEW_ROOT/bin/preview-wsl.sh..."
mkdir -p "$PREVIEW_ROOT/bin" "$PREVIEW_ROOT/apps" "$PREVIEW_ROOT/state" "$HOME/.config/systemd/user"
tr -d '\r' < "$SCRIPT_DIR/preview-wsl.sh" > "$PREVIEW_ROOT/bin/preview-wsl.sh"
chmod +x "$PREVIEW_ROOT/bin/preview-wsl.sh"

echo "==> Writing systemd --user template units..."
cat > "$HOME/.config/systemd/user/nicosia-preview-app@.service" <<'EOF'
[Unit]
Description=Nicosia Preview App (%i)
After=network-online.target

[Service]
Type=simple
WorkingDirectory=%h/nicosia-previews/apps/%i
Environment=PATH=%h/.local/bin:/usr/local/bin:/usr/bin:/bin
EnvironmentFile=-%h/nicosia-previews/preview.env
EnvironmentFile=%h/nicosia-previews/state/%i/env
ExecStart=%h/nicosia-previews/apps/%i/.venv/bin/chatbot
Restart=on-failure
RestartSec=3
TimeoutStopSec=25

[Install]
WantedBy=default.target
EOF

cat > "$HOME/.config/systemd/user/nicosia-preview-tunnel@.service" <<EOF
[Unit]
Description=Nicosia Preview Cloudflare Quick Tunnel (%i)
After=network-online.target nicosia-preview-app@%i.service
Wants=nicosia-preview-app@%i.service

[Service]
Type=simple
Environment=PATH=/usr/local/bin:/usr/bin:/bin
EnvironmentFile=%h/nicosia-previews/state/%i/env
ExecStart=/bin/bash -lc 'exec ${cloudflared_bin} tunnel --no-autoupdate --url "http://127.0.0.1:\${CHATBOT_PORT}"'
StandardOutput=append:%h/nicosia-previews/state/%i/tunnel.log
StandardError=append:%h/nicosia-previews/state/%i/tunnel.log
Restart=on-failure
RestartSec=5

[Install]
WantedBy=default.target
EOF

systemctl --user daemon-reload

PREVIEW_ENV="$PREVIEW_ROOT/preview.env"
if [ ! -f "$PREVIEW_ENV" ]; then
  echo "==> Initializing $PREVIEW_ENV..."
  (
    umask 077
    if [ -f "$REPO_DIR/.env" ]; then
      tr -d '\r' < "$REPO_DIR/.env" > "$PREVIEW_ENV"
      echo "    Copied base configuration silently from repo .env."
    elif [ -f "$REPO_DIR/.env.example" ]; then
      tr -d '\r' < "$REPO_DIR/.env.example" > "$PREVIEW_ENV"
      echo "    Copied template from .env.example."
    else
      : > "$PREVIEW_ENV"
    fi
  )
fi
chmod 600 "$PREVIEW_ENV"

has_auth=0
if grep -qE '^[[:space:]]*(CHATBOT_USERS|CHATBOT_PASSWORD)=[^[:space:]#]+' "$PREVIEW_ENV"; then
  has_auth=1
fi

if [ "$has_auth" = "0" ]; then
  echo "==> No CHATBOT_USERS or CHATBOT_PASSWORD found in $PREVIEW_ENV; generating preview login credentials..."
  gen_pw=$(openssl rand -base64 15 | tr -d '/+=' | cut -c1-16)
  gen_secret=$(openssl rand -hex 32)
  gen_hash=$(python3 - "$gen_pw" <<'PY'
import base64, hashlib, secrets, sys

pw = sys.argv[1].encode("utf-8")
salt = secrets.token_bytes(16)
dk = hashlib.scrypt(pw, salt=salt, n=16384, r=8, p=1, dklen=32)
b64 = lambda b: base64.urlsafe_b64encode(b).rstrip(b"=").decode("ascii")
print(f"scrypt$16384$8$1${b64(salt)}${b64(dk)}")
PY
)
  {
    echo ""
    echo "# Auto-generated preview auth gate (protects public trycloudflare.com URLs)"
    echo "CHATBOT_USERS=preview:${gen_hash}"
    if ! grep -qE '^[[:space:]]*CHATBOT_SESSION_SECRET=[^[:space:]#]+' "$PREVIEW_ENV"; then
      echo "CHATBOT_SESSION_SECRET=${gen_secret}"
    fi
  } >> "$PREVIEW_ENV"
  chmod 600 "$PREVIEW_ENV"
  echo "    Generated preview login account (save this password):"
  echo "      Username: preview"
  echo "      Password: ${gen_pw}"
fi

RUNNER_DIR="$HOME/actions-runner"
if [ ! -f "$RUNNER_DIR/config.sh" ]; then
  echo "==> Downloading latest GitHub Actions runner into $RUNNER_DIR..."
  mkdir -p "$RUNNER_DIR"
  runner_arch="x64"
  case "$(uname -m)" in
    aarch64|arm64) runner_arch="arm64" ;;
  esac
  runner_url=$(curl -fsSL https://api.github.com/repos/actions/runner/releases/latest \
    | jq -r --arg arch "$runner_arch" '.assets[] | select(.name | test("^actions-runner-linux-" + $arch + "-[0-9.]+\\.tar\\.gz$")) | .browser_download_url' \
    | head -n 1)
  if [ -z "$runner_url" ]; then
    echo "Error: could not resolve GitHub Actions runner download URL" >&2
    exit 1
  fi
  tmp_tgz=$(mktemp /tmp/actions-runner-XXXXXX.tar.gz)
  curl -fsSL "$runner_url" -o "$tmp_tgz"
  tar xzf "$tmp_tgz" -C "$RUNNER_DIR"
  rm -f "$tmp_tgz"
  sudo "$RUNNER_DIR/bin/installdependencies.sh" >/dev/null || true
fi

if [ -n "$RUNNER_TOKEN" ]; then
  echo "==> Registering GitHub Actions runner ($RUNNER_NAME, labels: $RUNNER_LABELS)..."
  (
    cd "$RUNNER_DIR"
    ./config.sh \
      --url "$REPO_URL" \
      --token "$RUNNER_TOKEN" \
      --name "$RUNNER_NAME" \
      --labels "$RUNNER_LABELS" \
      --unattended \
      --replace
    sudo ./svc.sh install "$USER" || true
    sudo ./svc.sh start
  )
  echo "    Runner registered and started as a systemd service."
else
  echo
  echo "==> Setup complete. Runner binaries are ready at $RUNNER_DIR."
  echo "    To register and start the runner, get a token from:"
  echo "      ${REPO_URL}/settings/actions/runners/new"
  echo "    Then run inside WSL:"
  echo "      cd $RUNNER_DIR && ./config.sh --url $REPO_URL --token <YOUR_TOKEN> --name $RUNNER_NAME --labels $RUNNER_LABELS --unattended --replace && sudo ./svc.sh install $USER && sudo ./svc.sh start"
fi
