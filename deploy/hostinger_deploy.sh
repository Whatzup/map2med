#!/usr/bin/env bash
set -euo pipefail

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
BACKEND_DIR="$APP_DIR/backend"
VENV_DIR="$BACKEND_DIR/.venv"
SERVICE_NAME="${SERVICE_NAME:-map2medic}"
HEALTH_URL="${HEALTH_URL:-http://127.0.0.1:8001/api/health}"

echo "[deploy] Deploying Map2Medic in $APP_DIR"

mkdir -p "$BACKEND_DIR/uploads/prescriptions"
chmod 755 "$BACKEND_DIR/uploads" "$BACKEND_DIR/uploads/prescriptions" || true

# Build frontend only if dist is missing and Node.js is available on server
if [ ! -f "$APP_DIR/frontend/dist/index.html" ] || [ ! -f "$APP_DIR/frontend/dist/admin.html" ]; then
  if command -v npm >/dev/null 2>&1; then
    echo "[deploy] Building frontend bundles..."
    cd "$APP_DIR"
    npm ci || npm install --no-audit
    npm run build
  else
    echo "[deploy] ERROR: frontend/dist not found and npm is not installed on server." >&2
    exit 1
  fi
fi

# Create or update Python virtualenv for backend
if [ ! -x "$VENV_DIR/bin/python" ]; then
  echo "[deploy] Creating Python virtual environment at $VENV_DIR..."
  python3 -m venv "$VENV_DIR"
fi

echo "[deploy] Installing Python dependencies..."
"$VENV_DIR/bin/pip" install --upgrade pip --no-cache-dir >/dev/null
"$VENV_DIR/bin/pip" install -r "$BACKEND_DIR/requirements.txt" --no-cache-dir

# Restart service: systemd (Hostinger VPS) or Passenger (Hostinger Shared Hosting)
if command -v systemctl >/dev/null 2>&1 && systemctl list-unit-files | grep -q "^${SERVICE_NAME}\.service"; then
  echo "[deploy] Restarting systemd service: $SERVICE_NAME"
  sudo systemctl restart "$SERVICE_NAME"
  sleep 2
  if command -v curl >/dev/null 2>&1; then
    curl -fsS "$HEALTH_URL" >/dev/null
    echo "[deploy] Health check passed at $HEALTH_URL"
  fi
else
  echo "[deploy] systemd service '$SERVICE_NAME' not found; triggering Passenger restart if applicable..."
  mkdir -p "$BACKEND_DIR/tmp" "$APP_DIR/tmp"
  touch "$BACKEND_DIR/tmp/restart.txt" "$APP_DIR/tmp/restart.txt"
fi

echo "[deploy] Deployment completed successfully."
