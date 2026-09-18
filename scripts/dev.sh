#!/usr/bin/env bash
set -euo pipefail

SERVER_PORT="${PORT:-4321}"
DEV_PROXY_PORT="${DEV_PROXY_PORT:-3000}"
DEV_TUNNEL="${DECKHAND_DEV_TUNNEL:-false}"

if [[ "$DEV_TUNNEL" == "true" ]]; then
  if ! command -v cloudflared >/dev/null 2>&1; then
    echo "cloudflared is required for npm run dev:tunnel." >&2
    exit 1
  fi

  if [[ "$(node --input-type=module --eval "import dotenv from 'dotenv'; dotenv.config({ path: '.env', quiet: true }); if (process.env.SKIP_ENV_LOCAL !== 'true') dotenv.config({ path: '.env.local', override: true, quiet: true }); process.stdout.write(process.env.AUTH_BYPASS === 'true' ? 'true' : 'false');")" == "true" ]]; then
    echo "Refusing to create a public tunnel while AUTH_BYPASS=true." >&2
    exit 1
  fi
fi

echo "==> Building server and web before starting dev..."
npm run build:server
npm run build:web

commands=(
  "nodemon --watch apps/server/src --ext ts --exec 'npm run build:server && node apps/server/dist/index.js'"
  "vite build --watch --config apps/web/vite.config.js"
  "sleep 3 && npx browser-sync start --proxy 'http://127.0.0.1:${SERVER_PORT}' --port '${DEV_PROXY_PORT}' --files 'apps/web/dist/**' --no-open --no-ui"
)
names="server,web,sync"
colors="cyan,green,magenta"

if [[ "$DEV_TUNNEL" == "true" ]]; then
  echo "==> Starting a Cloudflare Quick Tunnel for http://127.0.0.1:${DEV_PROXY_PORT}"
  echo "==> The public trycloudflare.com URL will appear in the tunnel output."
  commands+=("sleep 4 && cloudflared tunnel --no-autoupdate --url 'http://127.0.0.1:${DEV_PROXY_PORT}'")
  names+=",tunnel"
  colors+=",yellow"
fi

exec npx concurrently -k \
  -n "$names" \
  -c "$colors" \
  "${commands[@]}"
