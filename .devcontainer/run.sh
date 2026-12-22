#!/usr/bin/env bash
# Starts Case Discovery inside a GitHub Codespace. Secrets (GATEWAY_KEY, SF_CLIENT_ID, ...) come from Codespaces secrets.
cd "$(dirname "$0")/.."
export HOST=0.0.0.0
if [ -n "$CODESPACE_NAME" ]; then
  export APP_URL="https://${CODESPACE_NAME}-3000.${GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN:-app.github.dev}"
fi
exec node server.js
