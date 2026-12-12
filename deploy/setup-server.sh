#!/usr/bin/env bash
# One-time setup of a fresh Ubuntu 24.04 server for the TransPo API (docs/SERVER.md).
# Paste into the server's console (DigitalOcean: Droplet > Access > Launch Droplet Console):
#
#   curl -fsSL https://raw.githubusercontent.com/georgeskoz/TransPo/main/deploy/setup-server.sh | sudo bash
#
# Safe to run again. It installs Docker, opens only ports 22, 80 and 443, adds swap, puts the code
# in /opt/transpo, creates deploy/.env.production with fresh secrets, and installs the `transpo`
# command (start, update, status, logs...). It starts nothing: fill in the settings, then `transpo start`.
set -euo pipefail

REPO="${REPO:-https://github.com/georgeskoz/TransPo.git}"
DIR="${TRANSPO_DIR:-/opt/transpo}"
BRANCH="${BRANCH:-main}"

[ "$(id -u)" = 0 ] || { echo "Run it as root: add sudo in front."; exit 1; }
export DEBIAN_FRONTEND=noninteractive

echo "==> System packages"
apt-get update -qq
apt-get install -y -qq git curl ufw openssl nano ca-certificates >/dev/null

echo "==> Docker"
command -v docker >/dev/null || curl -fsSL https://get.docker.com | sh
systemctl enable --now docker >/dev/null

echo "==> Firewall: SSH, HTTP, HTTPS only"
ufw allow OpenSSH >/dev/null
ufw allow 80/tcp >/dev/null
ufw allow 443/tcp >/dev/null
ufw allow 443/udp >/dev/null
ufw --force enable >/dev/null

# Building the API image needs more memory than a small server has: 2 GB of swap avoids out-of-memory kills.
if ! swapon --show | grep -q .; then
  echo "==> Swap (2 GB)"
  fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap /swapfile >/dev/null && swapon /swapfile
  grep -q '^/swapfile' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi

echo "==> Code in $DIR"
if [ -d "$DIR/.git" ]; then
  git -C "$DIR" pull --ff-only
else
  git clone --branch "$BRANCH" "$REPO" "$DIR"
fi

ENV="$DIR/deploy/.env.production"
if [ ! -f "$ENV" ]; then
  echo "==> Settings file with fresh secrets: $ENV"
  cp "$DIR/deploy/.env.production.example" "$ENV"
  sed -i "s|^AUTH_SECRET=.*|AUTH_SECRET=$(openssl rand -base64 48 | tr -d '\n')|" "$ENV"
  sed -i "s|^OPS_TOKEN=.*|OPS_TOKEN=$(openssl rand -hex 24)|" "$ENV"
fi
chmod 600 "$ENV"

install -m 755 "$DIR/deploy/transpo.sh" /usr/local/bin/transpo
mkdir -p /var/backups/transpo

echo
echo "Done. Next:"
echo "  transpo edit     fill in the settings (docs/SERVER.md says where each one comes from)"
echo "  transpo check    lists what is still missing"
echo "  transpo start    builds and starts the API with HTTPS"
